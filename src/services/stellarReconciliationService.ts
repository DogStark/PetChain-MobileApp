import { AppState, type AppStateStatus } from 'react-native';
import * as StellarSdk from '@stellar/stellar-sdk';

import { getStellarNetworkProfile } from '../config/stellarNetwork';
import {
  getPendingTransactions,
  isAmbiguousFailure,
  type PendingTransaction,
  type PendingTransactionStatus,
} from './stellarTransactionRegistry';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { storageKeys } from '../config/storageKeys';

export type StellarReconciliationState = 'pending' | 'confirmed' | 'failed';

export interface StellarReconciliationItem {
  hash: string;
  status: StellarReconciliationState;
  operationKey?: string;
  createdAt: string;
  updatedAt: string;
  attempts: number;
  ledger?: number;
  resultCode?: string;
  lastError?: string;
  needsReanchor: boolean;
}

export interface StellarReconciliationReport {
  generatedAt: string;
  pending: StellarReconciliationItem[];
  confirmed: StellarReconciliationItem[];
  failed: StellarReconciliationItem[];
}

const STORAGE_KEY = storageKeys.stellar.pendingTransactions;

function toState(status: PendingTransactionStatus): StellarReconciliationState {
  if (status === 'confirmed') return 'confirmed';
  if (status === 'failed') return 'failed';
  return 'pending';
}

function needsReanchor(tx: PendingTransaction): boolean {
  if (tx.status !== 'failed') return false;
  const reason = `${tx.resultCode ?? ''} ${tx.lastError ?? ''}`.toLowerCase();
  return (
    reason.includes('expired') ||
    reason.includes('tx_too_late') ||
    reason.includes('sequence') ||
    reason.includes('tx_bad_seq') ||
    reason === ' '
  );
}

async function writeRecords(records: PendingTransaction[]): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(records.slice(0, 50)));
}

async function lookupByHash(hash: string) {
  const { horizonUrl } = getStellarNetworkProfile();
  const server = new StellarSdk.Horizon.Server(horizonUrl);
  try {
    const tx = (await server.transactions().transaction(hash).call()) as unknown as {
      successful?: boolean;
      ledger_attr?: number;
      ledger?: number;
      result_xdr?: string;
    };
    return { found: true as const, successful: tx.successful ?? true, ledger: tx.ledger_attr ?? tx.ledger };
  } catch (error) {
    const status = (error as { response?: { status?: number } }).response?.status;
    if (status === 404) return { found: false as const };
    throw error;
  }
}

export async function reconcilePendingStellarTransactions(): Promise<StellarReconciliationReport> {
  const records = await getPendingTransactions();
  let changed = false;
  const next: PendingTransaction[] = [];

  for (const record of records) {
    if (record.status === 'confirmed' || record.status === 'failed') {
      next.push(record);
      continue;
    }
    try {
      const result = await lookupByHash(record.hash);
      if (result.found) {
        next.push({
          ...record,
          status: result.successful ? 'confirmed' : 'failed',
          ledger: result.ledger ?? record.ledger,
          updatedAt: new Date().toISOString(),
          resultCode: result.successful ? record.resultCode : record.resultCode ?? 'failed',
        });
        changed = true;
      } else {
        // Not seen on Horizon: keep pending (could be expired later by caller/business logic).
        next.push({ ...record, status: 'pending', updatedAt: new Date().toISOString() });
        changed = true;
      }
    } catch (error) {
      // Ambiguous/network issues keep it pending for next pass.
      next.push({
        ...record,
        status: 'pending',
        lastError: error instanceof Error ? error.message : String(error),
        updatedAt: new Date().toISOString(),
      });
      changed = true;
    }
  }

  if (changed) await writeRecords(next);

  return buildReport(next);
}

export function buildReport(records: PendingTransaction[]): StellarReconciliationReport {
  const items = records.map((r) => ({
    hash: r.hash,
    status: toState(r.status),
    operationKey: r.operationKey,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    attempts: r.attempts,
    ledger: r.ledger,
    resultCode: r.resultCode,
    lastError: r.lastError,
    needsReanchor: needsReanchor(r),
  }));

  return {
    generatedAt: new Date().toISOString(),
    pending: items.filter((i) => i.status === 'pending'),
    confirmed: items.filter((i) => i.status === 'confirmed'),
    failed: items.filter((i) => i.status === 'failed'),
  };
}

export async function getStellarReconciliationReport(): Promise<StellarReconciliationReport> {
  return buildReport(await getPendingTransactions());
}

export function startForegroundStellarReconciliation(
  onReport?: (report: StellarReconciliationReport) => void,
): () => void {
  let current: AppStateStatus = AppState.currentState;
  const run = () => {
    void reconcilePendingStellarTransactions()
      .then((report) => onReport?.(report))
      .catch(() => {
        // Best-effort background reconciliation.
      });
  };

  // Run once when started (covers app already active).
  run();

  const sub = AppState.addEventListener('change', (next) => {
    const wasBackground = current.match(/inactive|background/);
    current = next;
    if (wasBackground && next === 'active') run();
  });

  return () => sub.remove();
}
