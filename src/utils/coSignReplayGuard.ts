/**
 * Replay protection for multisig co-sign requests (#1310).
 */
import type { PendingTransactionResponse } from '../../backend/types/api';
import { executeSql, queryAll } from '../services/localDB';

export type CoSignRejectReason =
  | 'not-pending'
  | 'expired'
  | 'not-a-signer'
  | 'already-signed'
  | 'nonce-consumed';

export interface CoSignEligibility {
  canSign: boolean;
  reason?: CoSignRejectReason;
}

const CO_SIGN_NONCE_TTL_MS = 24 * 60 * 60 * 1000;
const CO_SIGN_REPLAY_TABLE = 'co_sign_replay_guard';
const consumedNonces = new Map<string, number>();

export class CoSignReplayDetectedError extends Error {
  constructor() {
    super('This co-sign request was already submitted from this device.');
    this.name = 'CoSignReplayDetectedError';
  }
}

/**
 * Stable identity of a co-sign request. Prefers an explicit server nonce in
 * `metadata.nonce`; falls back to the transaction id + creation time.
 */
export function coSignNonce(transaction: PendingTransactionResponse): string {
  const metaNonce = transaction.metadata?.nonce;
  if (typeof metaNonce === 'string' && metaNonce.length > 0) return metaNonce;
  if (typeof metaNonce === 'number') return String(metaNonce);
  return `${transaction.id}:${transaction.createdAt}`;
}

function createReplayTable(): Promise<unknown> {
  return executeSql(
    `CREATE TABLE IF NOT EXISTS ${CO_SIGN_REPLAY_TABLE} (
      nonce TEXT PRIMARY KEY NOT NULL,
      request_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    )`,
  );
}

/** True when this nonce is still present in the in-memory cache. */
export function isCoSignConsumed(transaction: PendingTransactionResponse): boolean {
  const nonce = coSignNonce(transaction);
  const expiresAt = consumedNonces.get(nonce);
  if (expiresAt === undefined) return false;
  if (expiresAt <= Date.now()) {
    consumedNonces.delete(nonce);
    return false;
  }
  return true;
}

/**
 * Check SQLite for a consumed request before enabling an approval action.
 * The signing service still claims the nonce atomically before submitting.
 */
export async function hasCoSignReplayBeenDetected(
  requestId: string,
  nonce: string = requestId,
  now: number = Date.now(),
): Promise<boolean> {
  await createReplayTable();
  await executeSql(`DELETE FROM ${CO_SIGN_REPLAY_TABLE} WHERE expires_at <= ?`, [now]);
  const rows = await queryAll<{ nonce: string; expires_at: number }>(
    `SELECT nonce, expires_at FROM ${CO_SIGN_REPLAY_TABLE}
     WHERE expires_at > ? AND (request_id = ? OR nonce = ?) LIMIT 1`,
    [now, requestId, nonce],
  );
  return rows.length > 0;
}

export function releaseCoSignClaim(transaction: PendingTransactionResponse): void {
  consumedNonces.delete(coSignNonce(transaction));
}

/**
 * Claim a co-sign payload by its canonical `payloadHash` before it is handed to
 * the signer. Used by the review screen, which only holds the payload (not the
 * full server transaction). Same semantics as `markCoSignConsumed`.
 * @returns `true` if this call claimed it, `false` if it was already claimed.
 */
export function claimCoSignPayload(payloadHash: string): boolean {
  const key = `payload:${payloadHash}`;
  if (consumedNonces.has(key)) return false;
  consumedNonces.add(key);
  return true;
}

/** Release a `claimCoSignPayload` claim after the approval failed. */
export function releaseCoSignPayload(payloadHash: string): void {
  consumedNonces.delete(`payload:${payloadHash}`);
}

/** Test seam — clear the on-device consumed-nonce ledger. */
export function __resetCoSignReplayGuard(): void {
  consumedNonces.clear();
}

/**
 * Atomically persist a nonce claim. SQLite's primary key makes concurrent
 * submissions converge on one winner, including across app restarts.
 */
export async function markCoSignConsumed(
  transaction: PendingTransactionResponse,
  now: number = Date.now(),
): Promise<boolean> {
  const nonce = coSignNonce(transaction);
  await createReplayTable();
  await executeSql(`DELETE FROM ${CO_SIGN_REPLAY_TABLE} WHERE expires_at <= ?`, [now]);
  const result = await executeSql(
    `INSERT OR IGNORE INTO ${CO_SIGN_REPLAY_TABLE} (nonce, request_id, expires_at)
     VALUES (?, ?, ?)`,
    [nonce, transaction.id, now + CO_SIGN_NONCE_TTL_MS],
  );
  if (result.changes === 0) return false;
  consumedNonces.set(nonce, now + CO_SIGN_NONCE_TTL_MS);
  return true;
}

/** Release a claim only when a submission is known not to have reached the server. */
export async function releaseCoSignClaim(transaction: PendingTransactionResponse): Promise<void> {
  const nonce = coSignNonce(transaction);
  await createReplayTable();
  await executeSql(`DELETE FROM ${CO_SIGN_REPLAY_TABLE} WHERE nonce = ?`, [nonce]);
  consumedNonces.delete(nonce);
}

/** Test seam — clear the on-device consumed-nonce ledger. */
export async function __resetCoSignReplayGuard(): Promise<void> {
  consumedNonces.clear();
  await createReplayTable();
  await executeSql(`DELETE FROM ${CO_SIGN_REPLAY_TABLE}`);
}

/** Pure eligibility check; persistence is handled by `markCoSignConsumed`. */
export function evaluateCoSignEligibility(
  transaction: PendingTransactionResponse,
  currentUserPublicKey: string | undefined,
  now: Date = new Date(),
): CoSignEligibility {
  if (transaction.status !== 'pending') {
    return { canSign: false, reason: 'not-pending' };
  }
  if (now.getTime() >= new Date(transaction.expiresAt).getTime()) {
    return { canSign: false, reason: 'expired' };
  }
  const signer = transaction.signers.find((s) => s.publicKey === currentUserPublicKey);
  if (!signer) {
    return { canSign: false, reason: 'not-a-signer' };
  }
  if (signer.hasSigned) {
    return { canSign: false, reason: 'already-signed' };
  }
  if (isCoSignConsumed(transaction)) {
    return { canSign: false, reason: 'nonce-consumed' };
  }
  return { canSign: true };
}

/** Human-readable copy for each rejection reason (surfaced in an alert). */
export const CO_SIGN_REJECT_MESSAGE: Record<CoSignRejectReason, string> = {
  'not-pending': 'This request has already been completed, rejected, or expired.',
  expired: 'This request has expired and can no longer be signed.',
  'not-a-signer': 'You are not a designated signer for this request.',
  'already-signed': 'You have already signed this request.',
  'nonce-consumed': 'This request was already submitted from this device.',
};
