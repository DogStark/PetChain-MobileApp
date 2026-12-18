/**
 * FiatOnRampScreen — Stellar SEP-24 Interactive Deposit
 *
 * Flow:
 *  1. User picks currency (USD / EUR) and enters their Stellar wallet address
 *  2. App checks anchor KYC status; if incomplete, shows actionable instructions
 *  3. App calls POST /api/anchor/deposit → receives interactiveUrl
 *  4. App opens the URL in a WebView; user completes KYC / bank transfer
 *  5. App polls GET /api/anchor/deposit/:id every 5 s while the webview is open
 *     until a terminal status is reached
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { WebView } from 'react-native-webview';

import apiClient from '../services/apiClient';
import stellarAccountService from '../services/stellarAccountService';
import { recordFiatOnRampTransaction } from '../services/stellarTransactionRegistry';

// ─── Types ───────────────────────────────────────────────────────────────────

type DepositStatus =
  | 'pending_user_transfer_start'
  | 'pending_external'
  | 'pending_anchor'
  | 'pending_stellar'
  | 'completed'
  | 'error'
  | 'refunded';

interface DepositRecord {
  id: string;
  assetCode: string;
  currency: string;
  amountIn?: string;
  amountOut?: string;
  status: DepositStatus;
  stellarTxId?: string;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

interface InitiateDepositResponse {
  depositId: string;
  interactiveUrl: string;
  assetCode: string;
  currency: string;
}

interface KycStatusResponse {
  status: 'accepted' | 'pending' | 'needs_info' | 'rejected' | 'unknown';
  message?: string;
  instructions?: string;
  kycUrl?: string;
}

// ─── Constants ───────────────────────────────────────────────────────────────

const SUPPORTED_CURRENCIES = ['USD', 'EUR'] as const;
type Currency = (typeof SUPPORTED_CURRENCIES)[number];

const POLL_INTERVAL_MS = 5_000;

/** Rough per-status estimate shown while a deposit is still in flight. */
const ESTIMATED_COMPLETION_MS: Record<DepositStatus, number> = {
  pending_user_transfer_start: 15 * 60_000,
  pending_external: 10 * 60_000,
  pending_anchor: 5 * 60_000,
  pending_stellar: 60_000,
  completed: 0,
  error: 0,
  refunded: 0,
};

function formatEta(ms: number): string {
  if (ms <= 0) return 'less than a minute';
  const minutes = Math.ceil(ms / 60_000);
  return minutes === 1 ? 'about 1 minute' : `about ${minutes} minutes`;
}

const STATUS_LABELS: Record<DepositStatus, string> = {
  pending_user_transfer_start: 'Waiting for your bank transfer…',
  pending_external: 'Processing your bank transfer…',
  pending_anchor: 'Anchor is processing…',
  pending_stellar: 'Sending to your Stellar wallet…',
  completed: 'Deposit complete!',
  error: 'Deposit failed',
  refunded: 'Deposit refunded',
};

const TERMINAL_STATUSES: DepositStatus[] = ['completed', 'error', 'refunded'];

// ─── Component ───────────────────────────────────────────────────────────────

export default function FiatOnRampScreen() {
  const [walletAddress, setWalletAddress] = useState('');
  const [currency, setCurrency] = useState<Currency>('USD');
  const [step, setStep] = useState<'form' | 'webview' | 'polling' | 'done'>('form');
  const [loading, setLoading] = useState(false);
  const [deposit, setDeposit] = useState<DepositRecord | null>(null);
  const [interactiveUrl, setInteractiveUrl] = useState('');
  const [webviewVisible, setWebviewVisible] = useState(false);
  const [pollError, setPollError] = useState<string | null>(null);
  const [kyc, setKyc] = useState<KycStatusResponse | null>(null);
  const [kycLoading, setKycLoading] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const walletAddressRef = useRef(walletAddress);
  walletAddressRef.current = walletAddress;

  // ── Cleanup on unmount ──────────────────────────────────────────────────
  useEffect(() => {
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, []);

  // ── Registry + wallet balance ───────────────────────────────────────────
  const recordOnRamp = useCallback(async (record: DepositRecord) => {
    await recordFiatOnRampTransaction({
      depositId: record.id,
      walletAddress: walletAddressRef.current.trim(),
      currency: record.currency,
      assetCode: record.assetCode,
      status: record.status,
      amountIn: record.amountIn,
      amountOut: record.amountOut,
      stellarTxId: record.stellarTxId,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    });
  }, []);

  const refreshWalletBalance = useCallback(async (address: string) => {
    // Re-reads Horizon so the wallet reflects the deposit immediately.
    await stellarAccountService.getBalance(address);
  }, []);

  // ── KYC status ──────────────────────────────────────────────────────────
  const fetchKycStatus = useCallback(async (address: string) => {
    if (!address.trim()) return;
    setKycLoading(true);
    try {
      const res = await apiClient.get<KycStatusResponse>('/anchor/kyc', {
        params: { walletAddress: address.trim() },
      });
      setKyc(res.data);
    } catch (err: unknown) {
      setKyc({
        status: 'unknown',
        message: err instanceof Error ? err.message : 'Could not retrieve KYC status',
      });
    } finally {
      setKycLoading(false);
    }
  }, []);

  // ── Polling ─────────────────────────────────────────────────────────────
  const startPolling = useCallback(
    (depositId: string) => {
      if (pollRef.current) clearInterval(pollRef.current);
      setPollError(null);

      const poll = async () => {
        try {
          const res = await apiClient.get<DepositRecord>(`/anchor/deposit/${depositId}`);
          const record = res.data;
          setDeposit(record);
          setPollError(null);
          await recordOnRamp(record);

          if (TERMINAL_STATUSES.includes(record.status)) {
            if (pollRef.current) clearInterval(pollRef.current);
            pollRef.current = null;
            if (record.status === 'completed') {
              await refreshWalletBalance(walletAddressRef.current.trim());
              setSuccessMessage('Deposit complete — your wallet balance has been updated.');
            }
            setStep('done');
          }
        } catch (err: unknown) {
          // Transient network errors keep polling; surface the last failure so
          // the user can retry manually if it persists.
          setPollError(err instanceof Error ? err.message : 'Could not check deposit status');
        }
      };

      poll();
      pollRef.current = setInterval(poll, POLL_INTERVAL_MS);
    },
    [recordOnRamp, refreshWalletBalance],
  );

  const handleRetryPolling = useCallback(() => {
    if (!deposit) return;
    setStep('polling');
    startPolling(deposit.id);
  }, [deposit, startPolling]);

  // ── Initiate deposit ────────────────────────────────────────────────────
  const handleInitiate = useCallback(async () => {
    if (!walletAddress.trim()) {
      Alert.alert('Missing field', 'Please enter your Stellar wallet address.');
      return;
    }

    setLoading(true);
    try {
      const res = await apiClient.post<InitiateDepositResponse>('/anchor/deposit', {
        walletAddress: walletAddress.trim(),
        currency,
      });

      const { depositId, interactiveUrl: url } = res.data;
      setInteractiveUrl(url);
      const now = new Date().toISOString();
      const initialRecord: DepositRecord = {
        id: depositId,
        assetCode: res.data.assetCode,
        currency: res.data.currency,
        status: 'pending_user_transfer_start',
        createdAt: now,
        updatedAt: now,
      };
      setDeposit(initialRecord);
      await recordOnRamp(initialRecord);
      setStep('webview');
      setWebviewVisible(true);
      // Poll every 5 s while the SEP-24 webview is open.
      startPolling(depositId);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to start deposit';
      Alert.alert('Error', message);
    } finally {
      setLoading(false);
    }
  }, [walletAddress, currency, recordOnRamp, startPolling]);

  // ── WebView closed → keep polling until terminal ────────────────────────
  const handleWebviewClose = useCallback(() => {
    setWebviewVisible(false);
    if (deposit) {
      setStep('polling');
      if (!pollRef.current) startPolling(deposit.id);
    }
  }, [deposit, startPolling]);

  // ── Reset ────────────────────────────────────────────────────────────────
  const handleReset = useCallback(() => {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = null;
    setDeposit(null);
    setInteractiveUrl('');
    setPollError(null);
    setSuccessMessage(null);
    setStep('form');
  }, []);

  // ─── Render ──────────────────────────────────────────────────────────────

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={styles.title}>Fund Your Wallet</Text>
      <Text style={styles.subtitle}>
        Deposit fiat currency to your Stellar wallet via a trusted anchor.
      </Text>

      {/* ── KYC status ─────────────────────────────────────────────────── */}
      {kycLoading && <ActivityIndicator style={styles.kycSpinner} />}
      {kyc && !kycLoading && kyc.status !== 'accepted' && (
        <View style={styles.kycBanner}>
          <Text style={styles.kycTitle}>Identity verification required</Text>
          <Text style={styles.kycText}>
            {kyc.instructions ||
              kyc.message ||
              'Complete KYC with the anchor before depositing fiat.'}
          </Text>
          {kyc.kycUrl ? (
            <TouchableOpacity
              style={styles.kycButton}
              onPress={() => {
                setInteractiveUrl(kyc.kycUrl as string);
                setWebviewVisible(true);
              }}
            >
              <Text style={styles.kycButtonText}>Start verification</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      )}

      {/* ── Success toast ──────────────────────────────────────────────── */}
      {successMessage ? (
        <View style={styles.successBanner}>
          <Text style={styles.successText}>{successMessage}</Text>
        </View>
      ) : null}

      {/* ── Form ───────────────────────────────────────────────────────── */}
      <TextInput
        style={styles.input}
        placeholder="Stellar wallet address (G…)"
        value={walletAddress}
        onChangeText={setWalletAddress}
        onBlur={() => fetchKycStatus(walletAddress)}
        autoCapitalize="none"
        autoCorrect={false}
      />

      <View style={styles.currencyRow}>
        {SUPPORTED_CURRENCIES.map((c) => (
          <TouchableOpacity
            key={c}
            style={[styles.currencyChip, currency === c && styles.currencyChipActive]}
            onPress={() => setCurrency(c)}
          >
            <Text style={currency === c ? styles.currencyTextActive : styles.currencyText}>
              {c}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <TouchableOpacity
        style={styles.primaryButton}
        onPress={handleInitiate}
        disabled={loading}
      >
        {loading ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <Text style={styles.primaryButtonText}>Continue to anchor</Text>
        )}
      </TouchableOpacity>

      {/* ── Polling / status ───────────────────────────────────────────── */}
      {step === 'polling' && deposit ? (
        <View style={styles.statusBox}>
          <Text style={styles.statusText}>{STATUS_LABELS[deposit.status]}</Text>
          <Text style={styles.etaText}>
            Estimated: {formatEta(ESTIMATED_COMPLETION_MS[deposit.status])}
          </Text>
          {pollError ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{pollError}</Text>
              <TouchableOpacity style={styles.retryButton} onPress={handleRetryPolling}>
                <Text style={styles.retryButtonText}>Retry</Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* ── Failure ────────────────────────────────────────────────────── */}
      {step === 'done' && deposit?.status === 'error' ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>
            {deposit.errorMessage || 'The anchor reported a failure.'}
          </Text>
          <TouchableOpacity style={styles.retryButton} onPress={handleReset}>
            <Text style={styles.retryButtonText}>Try again</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {step === 'done' && deposit?.status === 'completed' ? (
        <TouchableOpacity style={styles.primaryButton} onPress={handleReset}>
          <Text style={styles.primaryButtonText}>Done</Text>
        </TouchableOpacity>
      ) : null}

      {/* ── SEP-24 interactive webview ─────────────────────────────────── */}
      <Modal visible={webviewVisible} animationType="slide">
        <View style={styles.webviewContainer}>
          <TouchableOpacity style={styles.webviewClose} onPress={handleWebviewClose}>
            <Text style={styles.webviewCloseText}>Close</Text>
          </TouchableOpacity>
          {interactiveUrl ? (
            <WebView source={{ uri: interactiveUrl }} style={styles.webview} />
          ) : null}
        </View>
      </Modal>
    </ScrollView>
  );
}

// ─── Styles ──────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },
  content: { padding: 20 },
  title: { fontSize: 24, fontWeight: '700', marginBottom: 8 },
  subtitle: { fontSize: 14, color: '#666', marginBottom: 20 },
  input: {
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 8,
    padding: 12,
    marginBottom: 16,
  },
  currencyRow: { flexDirection: 'row', marginBottom: 20 },
  currencyChip: {
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 20,
    paddingVertical: 8,
    paddingHorizontal: 16,
    marginRight: 10,
  },
  currencyChipActive: { backgroundColor: '#1a1a1a', borderColor: '#1a1a1a' },
  currencyText: { color: '#333' },
  currencyTextActive: { color: '#fff' },
  primaryButton: {
    backgroundColor: '#1a1a1a',
    borderRadius: 8,
    padding: 14,
    alignItems: 'center',
  },
  primaryButtonText: { color: '#fff', fontWeight: '600' },
  statusBox: { marginTop: 20 },
  statusText: { fontSize: 16, fontWeight: '600' },
  etaText: { fontSize: 13, color: '#666', marginTop: 4 },
  errorBox: { marginTop: 12, padding: 12, backgroundColor: '#fdecea', borderRadius: 8 },
  errorText: { color: '#b00020' },
  retryButton: { marginTop: 8, alignSelf: 'flex-start' },
  retryButtonText: { color: '#1a1a1a', fontWeight: '600' },
  kycSpinner: { marginBottom: 12 },
  kycBanner: {
    padding: 12,
    backgroundColor: '#fff8e1',
    borderRadius: 8,
    marginBottom: 16,
  },
  kycTitle: { fontWeight: '700', marginBottom: 4 },
  kycText: { color: '#555' },
  kycButton: { marginTop: 8, alignSelf: 'flex-start' },
  kycButtonText: { color: '#1a1a1a', fontWeight: '600' },
  successBanner: {
    padding: 12,
    backgroundColor: '#e8f5e9',
    borderRadius: 8,
    marginBottom: 16,
  },
  successText: { color: '#1b5e20' },
  webviewContainer: { flex: 1 },
  webviewClose: { padding: 16, alignItems: 'flex-end' },
  webviewCloseText: { color: '#1a1a1a', fontWeight: '600' },
  webview: { flex: 1 },
});
