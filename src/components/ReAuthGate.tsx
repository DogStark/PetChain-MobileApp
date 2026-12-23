import React from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

import { useReAuthGate } from '../hooks/useReAuthGate';

type Props = {
  gateKey: string;
  title?: string;
  promptMessage?: string;
  children: React.ReactNode;
};

export default function ReAuthGate({
  gateKey,
  title = 'Authentication required',
  promptMessage = 'Authenticate to view this sensitive information',
  children,
}: Props) {
  const { status, isUnlocked, error, pin, setPin, submitPin, retryBiometric } = useReAuthGate(
    gateKey,
    { promptMessage },
  );

  if (isUnlocked) return <>{children}</>;

  return (
    <View style={styles.container} testID="reauth-gate">
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.subtitle}>
        For your security, confirm your identity before accessing this screen.
      </Text>

      {(status === 'checking' || status === 'prompting') && (
        <View style={styles.centered}>
          <ActivityIndicator size="large" />
          <Text style={styles.hint}>Waiting for authentication…</Text>
        </View>
      )}

      {status === 'locked' && (
        <View style={styles.centered}>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <TouchableOpacity style={styles.button} onPress={retryBiometric} testID="reauth-retry">
            <Text style={styles.buttonText}>Try again</Text>
          </TouchableOpacity>
        </View>
      )}

      {status === 'pin' && (
        <View style={styles.pinBlock}>
          <Text style={styles.hint}>Enter your PIN</Text>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <TextInput
            style={styles.pinInput}
            value={pin}
            onChangeText={setPin}
            secureTextEntry
            keyboardType="number-pad"
            placeholder="PIN"
            testID="reauth-pin-input"
          />
          <TouchableOpacity style={styles.button} onPress={() => void submitPin()} testID="reauth-pin-submit">
            <Text style={styles.buttonText}>Unlock</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.secondaryButton} onPress={retryBiometric} testID="reauth-use-biometric">
            <Text style={styles.secondaryButtonText}>Use biometric</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    padding: 24,
    justifyContent: 'center',
    backgroundColor: '#fff',
  },
  centered: { alignItems: 'center', marginTop: 24 },
  title: { fontSize: 22, fontWeight: '700', color: '#111827', marginBottom: 8, textAlign: 'center' },
  subtitle: { fontSize: 14, color: '#6B7280', textAlign: 'center', marginBottom: 16 },
  hint: { fontSize: 14, color: '#374151', marginTop: 12, textAlign: 'center' },
  error: { color: '#DC2626', marginTop: 8, marginBottom: 8, textAlign: 'center' },
  pinBlock: { marginTop: 16 },
  pinInput: {
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 8,
    padding: 12,
    marginTop: 12,
    fontSize: 16,
  },
  button: {
    marginTop: 16,
    backgroundColor: '#2563EB',
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
  },
  buttonText: { color: '#fff', fontWeight: '600', fontSize: 16 },
  secondaryButton: { marginTop: 12, alignItems: 'center', paddingVertical: 8 },
  secondaryButtonText: { color: '#2563EB', fontWeight: '500' },
});
