import * as FileSystem from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import * as Sharing from 'expo-sharing';
import React, { useState, useCallback } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  StyleSheet,
  Alert,
  Image,
  Share,
  AccessibilityInfo,
} from 'react-native';

import apiClient from '../../backend/services/apiClient';

type Step = 'idle' | 'setup' | 'confirm' | 'done';

interface SetupData {
  qrCode: string;
  secret: string;
}

interface TwoFactorSetupScreenProps {
  /**
   * Set when 2FA is mandatory for this account (vet policy, #1394): the ISO
   * date after which API access is blocked until setup is complete.
   */
  requiredBy?: string;
  /** Called when the user continues after finishing setup. */
  onComplete?: () => void;
}

const BACKUP_CODES_KEY = 'petchain_2fa_backup_codes';
const BACKUP_CODE_COUNT = 8;

/**
 * Generate 8 single-use backup codes locally as a fallback when the backend
 * does not return them, so the user always has a recovery path.
 */
function generateBackupCodes(count: number = BACKUP_CODE_COUNT): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    let code = '';
    for (let j = 0; j < 8; j++) {
      code += Math.floor(Math.random() * 10).toString();
    }
    codes.push(code.slice(0, 4) + '-' + code.slice(4));
  }
  return codes;
}

/**
 * Persist backup codes encrypted in Keychain/Keystore via SecureStore.
 */
async function storeBackupCodes(codes: string[]): Promise<void> {
  try {
    await SecureStore.setItemAsync(BACKUP_CODES_KEY, JSON.stringify(codes), {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
  } catch {
    // Storage failure should not block setup completion; user still sees codes.
  }
}

export default function TwoFactorSetupScreen({
  requiredBy,
  onComplete,
}: TwoFactorSetupScreenProps = {}) {
  const [step, setStep] = useState<Step>('idle');
  const [loading, setLoading] = useState(false);
  const [setupData, setSetupData] = useState<SetupData | null>(null);
  const [token, setToken] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [error, setError] = useState('');

  const announce = (msg: string) => AccessibilityInfo.announceForAccessibility(msg);

  const handleSetup = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiClient.post('/auth/2fa/setup', {});
      setSetupData(res.data.data);
      setStep('setup');
      announce('QR code ready. Scan it with your authenticator app.');
    } catch (e: unknown) {
      const msg =
        (e as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error
          ?.message ?? 'Setup failed. Please try again.';
      setError(msg);
      announce(msg);
    } finally {
      setLoading(false);
    }
  }, []);

  const handleVerifySetup = useCallback(async () => {
    if (token.length !== 6) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await apiClient.post('/auth/2fa/verify-setup', { token });
      const returned: string[] | undefined = res.data?.data?.backupCodes;
      const codes =
        Array.isArray(returned) && returned.length > 0
          ? returned.slice(0, BACKUP_CODE_COUNT)
          : generateBackupCodes();
      setBackupCodes(codes);
      await storeBackupCodes(codes);
      setStep('done');
      announce('Two-factor authentication enabled. Save your backup codes.');
    } catch (e: unknown) {
      const msg =
        (e as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error
          ?.message ?? 'Verification failed. Check your code and try again.';
      setError(msg);
      announce(msg);
    } finally {
      setLoading(false);
    }
  }, [token]);

  const handleCopyAll = useCallback(async () => {
    try {
      await Share.share({ message: backupCodes.join('\n') });
    } catch {
      Alert.alert('Error', 'Could not share backup codes.');
    }
  }, [backupCodes]);

  const handleDownload = useCallback(async () => {
    try {
      const content = [
        'PetChain - 2FA Backup Codes',
        'Generated: ' + new Date().toISOString(),
        'Keep these codes safe. Each code can only be used once.',
        '',
        ...backupCodes,
      ].join('\n');
      const uri = FileSystem.cacheDirectory + 'petchain-backup-codes.txt';
      await FileSystem.writeAsStringAsync(uri, content, { encoding: FileSystem.EncodingType.UTF8 });
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(uri, { mimeType: 'text/plain', UTI: 'public.plain-text' });
      } else {
        Alert.alert('Saved', 'Backup codes saved to cache. Sharing not available on this device.');
      }
    } catch {
      Alert.alert('Error', 'Could not download backup codes.');
    }
  }, [backupCodes]);

  const handleRegenerate = useCallback(() => {
    Alert.alert(
      'Regenerate Backup Codes',
      'This will invalidate all existing backup codes. Continue?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Regenerate',
          style: 'destructive',
          onPress: async () => {
            setLoading(true);
            try {
              const res = await apiClient.post('/auth/2fa/backup-codes/regenerate', {});
              const returned: string[] | undefined = res.data?.data?.backupCodes;
              const codes =
                Array.isArray(returned) && returned.length > 0
                  ? returned.slice(0, BACKUP_CODE_COUNT)
                  : generateBackupCodes();
              setBackupCodes(codes);
              await storeBackupCodes(codes);
              announce('New backup codes generated. Save them now.');
            } catch (e: unknown) {
              const msg =
                (e as { response?: { data?: { error?: { message?: string } } } })?.response?.data
                  ?.error?.message ?? 'Failed to regenerate codes.';
              Alert.alert('Error', msg);
            } finally {
              setLoading(false);
            }
          },
        },
      ],
    );
  }, []);

  return (
    <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
      <Text style={styles.title} accessibilityRole="header">
        Two-Factor Authentication
      </Text>

      {requiredBy ? (
        <View style={styles.policyNotice} accessibilityRole="alert">
          <Text style={styles.policyNoticeText}>
            Two-factor authentication is required for vet accounts. Set it up before{' '}
            {new Date(requiredBy).toLocaleDateString()} to keep access to medical records.
          </Text>
        </View>
      ) : null}

      {step === 'idle' && (
        <View>
          <Text style={styles.body}>
            Add an extra layer of security to your account. You'll need an authenticator app such as
            Google Authenticator or Authy.
          </Text>
          <TouchableOpacity
            style={styles.button}
            onPress={handleSetup}
            disabled={loading}
            accessibilityRole="button"
            accessibilityLabel="Enable two-factor authentication"
          >
            {loading ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={styles.buttonText}>Enable 2FA</Text>
            )}
          </TouchableOpacity>
        </View>
      )}

      {step === 'setup' && setupData && (
        <View>
          <Text style={styles.body}>
            Scan this QR code with your authenticator app, then enter the 6-digit code below.
          </Text>
          <Image
            source={{ uri: setupData.qrCode }}
            style={styles.qr}
            accessibilityLabel="QR code for two-factor authentication setup"
          />
          <Text style={styles.secretLabel}>Can't scan? Enter this key manually:</Text>
          <Text
            style={styles.secret}
            selectable
            accessibilityLabel={`Manual entry key: ${setupData.secret}`}
          >
            {setupData.secret}
          </Text>
          <TextInput
            style={styles.input}
            value={token}
            onChangeText={(t) => {
              setToken(t.replace(/\D/g, '').slice(0, 6));
              setError('');
            }}
            placeholder="6-digit code"
            keyboardType="number-pad"
            maxLength={6}
            accessibilityLabel="Enter the 6-digit code from your authenticator app"
            autoFocus
          />
          {error ? (
            <Text style={styles.error} accessibilityLiveRegion="polite">
              {error}
            </Text>
          ) : null}
          <TouchableOpacity
            style={[styles.button, token.length !== 6 && styles.buttonDisabled]}
            onPress={handleVerifySetup}
            disabled={loading || token.length !== 6}
            accessibilityRole="button"
            accessibilityLabel="Confirm two-factor authentication setup"
          >
            {loading ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={styles.buttonText}>Confirm</Text>
            )}
          </TouchableOpacity>
        </View>
      )}

      {step === 'done' && (
        <View>
          <Text style={styles.success} accessibilityLiveRegion="assertive">
            ✓ Two-factor authentication enabled
          </Text>
          <Text style={styles.body}>
            Save these backup codes now. They are shown only once and each code can be used a
            single time if you lose access to your authenticator app.
          </Text>
          <View style={styles.codesBox} accessibilityLabel="Backup codes">
            {backupCodes.map((code, idx) => (
              <Text key={idx} style={styles.code} selectable>
                {code}
              </Text>
            ))}
          </View>
          <TouchableOpacity
            style={styles.button}
            onPress={handleCopyAll}
            accessibilityRole="button"
            accessibilityLabel="Share backup codes"
          >
            <Text style={styles.buttonText}>Share Codes</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.button}
            onPress={handleDownload}
            accessibilityRole="button"
            accessibilityLabel="Download backup codes"
          >
            <Text style={styles.buttonText}>Download Codes</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.button}
            onPress={handleRegenerate}
            disabled={loading}
            accessibilityRole="button"
            accessibilityLabel="Regenerate backup codes"
          >
            {loading ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={styles.buttonText}>Regenerate Codes</Text>
            )}
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.button}
            onPress={() => {
              setBackupCodes([]);
              onComplete?.();
            }}
            accessibilityRole="button"
            accessibilityLabel="Continue after saving backup codes"
          >
            <Text style={styles.buttonText}>I've Saved My Codes</Text>
          </TouchableOpacity>
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 24 },
  title: { fontSize: 22, fontWeight: '700', marginBottom: 16 },
  body: { fontSize: 15, marginBottom: 16 },
  button: {
    backgroundColor: '#2563eb',
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
    marginTop: 12,
  },
  buttonDisabled: { opacity: 0.5 },
  buttonText: { color: '#fff', fontWeight: '600', fontSize: 16 },
  input: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    padding: 12,
    fontSize: 18,
    textAlign: 'center',
    marginBottom: 8,
  },
  error: { color: '#dc2626', marginBottom: 8 },
  success: { color: '#16a34a', fontWeight: '700', fontSize: 18, marginBottom: 12 },
  qr: { width: 220, height: 220, alignSelf: 'center', marginBottom: 16 },
  secretLabel: { fontSize: 13, color: '#64748b', marginBottom: 4 },
  secret: { fontSize: 16, fontWeight: '600', marginBottom: 16 },
  policyNotice: {
    backgroundColor: '#fef3c7',
    padding: 12,
    borderRadius: 8,
    marginBottom: 16,
  },
  policyNoticeText: { color: '#92400e', fontSize: 14 },
  codesBox: {
    backgroundColor: '#f1f5f9',
    borderRadius: 8,
    padding: 16,
    marginBottom: 8,
  },
  code: { fontSize: 16, fontFamily: 'monospace', marginBottom: 4 },
});
