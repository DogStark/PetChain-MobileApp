/**
 * Stellar SEP-24 Interactive Deposit (Fiat On-Ramp)
 *
 * Flow:
 *  1. Client calls initiateDeposit → backend fetches SEP-24 interactive URL from anchor
 *  2. Client opens the URL in a WebView; user completes KYC / bank transfer
 *  3. Client polls getDepositStatus until status is 'completed' or 'error'
 *
 * Supported anchors (configured via env):
 *   ANCHOR_HOME_DOMAIN  – e.g. "testanchor.stellar.org"
 *   ANCHOR_ASSET_CODE   – e.g. "USDC"
 *   ANCHOR_ASSET_ISSUER – Stellar public key of the asset issuer
 *
 * References:
 *   https://stellar.org/protocol/sep-24
 *   https://stellar.org/protocol/sep-10  (auth)
 */

import { EventEmitter } from 'events';

import * as StellarSdk from '@stellar/stellar-sdk';

const NETWORK_PASSPHRASE =
  process.env.STELLAR_NETWORK === 'mainnet'
    ? StellarSdk.Networks.PUBLIC
    : StellarSdk.Networks.TESTNET;

const ANCHOR_HOME_DOMAIN = process.env.ANCHOR_HOME_DOMAIN ?? 'testanchor.stellar.org';
const ANCHOR_ASSET_CODE = process.env.ANCHOR_ASSET_CODE ?? 'SRT';
const ANCHOR_ASSET_ISSUER =
  process.env.ANCHOR_ASSET_ISSUER ?? 'GCDNJUBQSX7AJWLJACMJ7I4BC3Z47BQUTMHEICZLE6MU4KQBRYG5JY6';

export type DepositStatus =
  | 'pending_user_transfer_start'
  | 'pending_external'
  | 'pending_anchor'
  | 'pending_stellar'
  | 'completed'
  | 'error'
  | 'refunded';

export type AnchorFlowKind = 'deposit' | 'withdrawal';

export interface DepositRecord {
  id: string;
  userId: string;
  walletAddress: string;
  assetCode: string;
  currency: string;
  flowKind?: AnchorFlowKind;
  amount?: string;
  amountIn?: string;
  amountOut?: string;
  interactiveUrl: string;
  status: DepositStatus;
  message?: string;
  reason?: string;
  stellarTxId?: string;
  anchorTransactionId?: string;
  webAuthEndpoint?: string;
  authKeypair?: StellarSdk.Keypair;
  createdAt: Date;
  updatedAt: Date;
}

export interface InitiateDepositResult {
  depositId: string;
  interactiveUrl: string;
  assetCode: string;
  currency: string;
}

// ─── Batch medical record verification ───────────────────────────────────────

export const MAX_BATCH_VERIFY_RECORDS = 100;

export type BatchVerifyRecordStatus = 'verified' | 'failed';

export interface BatchVerifyProgressEvent {
  id: string;
  status: BatchVerifyRecordStatus;
  timestamp: string;
  error?: string;
}

export interface BatchVerifyResult {
  total: number;
  verified: number;
  failed: number;
  results: BatchVerifyProgressEvent[];
}

export type RecordVerifier = (recordId: string) => Promise<boolean> | boolean;

// ─── SEP-1 / TOML helpers ────────────────────────────────────────────────────

interface StellarToml {
  TRANSFER_SERVER_SEP0024?: string;
  WEB_AUTH_ENDPOINT?: string;
}

interface Sep10AuthContext {
  webAuthEndpoint: string;
  accountId: string;
}

interface TransactionPayload {
  status: DepositStatus;
  amount_in?: string;
  amount_out?: string;
  message?: string;
  reason?: string;
  stellar_transaction_id?: string;
}

const PENDING_EXTERNAL_TIMEOUT_MS = 10 * 60 * 1000;

async function fetchStellarToml(homeDomain: string): Promise<StellarToml> {
  const url = `https://${homeDomain}/.well-known/stellar.toml`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch stellar.toml from ${homeDomain}`);
  const text = await res.text();
  return parseStellarToml(text);
}

function parseStellarToml(toml: string): StellarToml {
  const result: Record<string, string> = {};
  for (const line of toml.split('\n')) {
    const match = line.match(/^([A-Z0-9_]+)\s*=\s*"([^"]+)"/);
    if (match) result[match[1]] = match[2];
  }
  return result as StellarToml;
}

// ─── SEP-10 Web Auth ─────────────────────────────────────────────────────────

async function getSep10Token(webAuthEndpoint: string, accountId: string): Promise<string> {
  // Step 1: GET challenge
  const challengeRes = await fetch(`${webAuthEndpoint}?account=${accountId}`);
  if (!challengeRes.ok) throw new Error('SEP-10 challenge request failed');
  const { transaction: challengeXdr } = (await challengeRes.json()) as {
    transaction: string;
  };

  // Step 2: Exchange the challenge for a token
  const tokenRes = await fetch(webAuthEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ transaction: challengeXdr }),
  });
  if (!tokenRes.ok) throw new Error('SEP-10 token request failed');
  const { token } = (await tokenRes.json()) as { token: string };
  return token;
}

// ─── In-memory deposit store (replace with DB in production) ─────────────────

const transactions = new Map<string, DepositRecord>();
const deposits = transactions;

function generateId(): string {
  return `dep_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

function isTerminalStatus(status: DepositStatus): boolean {
  return status === 'completed' || status === 'error' || status === 'refunded';
}

// ─── Public API ──────────────────────────────────────────────────────────────

export class StellarAnchorService extends EventEmitter {
  private readonly homeDomain: string;
  private readonly assetCode: string;
  private readonly assetIssuer: string;

  constructor(
    homeDomain = ANCHOR_HOME_DOMAIN,
    assetCode = ANCHOR_ASSET_CODE,
    assetIssuer = ANCHOR_ASSET_ISSUER,
  ) {
    super();
    this.homeDomain = homeDomain;
    this.assetCode = assetCode;
    this.assetIssuer = assetIssuer;
  }

  /**
   * Verify a batch of medical records, emitting a `batch-verify:progress`
   * event for each record as it completes. Partial failures are reported
   * via the event and do not abort the batch.
   *
   * @param recordIds  Record IDs to verify (capped at MAX_BATCH_VERIFY_RECORDS)
   * @param verifier   Per-record verification function
   */
  async batchVerifyRecords(
    recordIds: string[],
    verifier: RecordVerifier,
  ): Promise<BatchVerifyResult> {
    if (recordIds.length > MAX_BATCH_VERIFY_RECORDS) {
      throw new Error(
        `Batch verification is capped at ${MAX_BATCH_VERIFY_RECORDS} records per request`,
      );
    }

    const results: BatchVerifyProgressEvent[] = [];
    let verified = 0;
    let failed = 0;

    for (const id of recordIds) {
      let event: BatchVerifyProgressEvent;
      try {
        const ok = await verifier(id);
        if (ok) {
          verified += 1;
          event = { id, status: 'verified', timestamp: new Date().toISOString() };
        } else {
          failed += 1;
          event = {
            id,
            status: 'failed',
            timestamp: new Date().toISOString(),
            error: 'Verification returned false',
          };
        }
      } catch (err) {
        failed += 1;
        event = {
          id,
          status: 'failed',
          timestamp: new Date().toISOString(),
          error: err instanceof Error ? err.message : String(err),
        };
      }

      results.push(event);
      this.emit('batch-verify:progress', event);
    }

    return { total: recordIds.length, verified, failed, results };
  }

  /**
   * Initiate a SEP-24 interactive deposit.
   *
   * @param userId       Internal user ID (for record-keeping)
   * @param walletAddress  User's Stellar public key
   * @param currency     Fiat currency code, e.g. "USD" or "EUR"
   * @param userSecret   Optional: user's Stellar secret for SEP-10 auth.
   *                     If omitted, a temporary keypair is used (anchor may
   *                     still require the user to authenticate in the WebView).
   */
  async initiateDeposit(
    userId: string,
    walletAddress: string,
    currency: string,
    userSecret?: string,
  ): Promise<InitiateDepositResult> {
    const record = await this.initiateInteractiveTransaction({
      flowKind: 'deposit',
      userId,
      walletAddress,
      currency,
      userSecret,
      amount: undefined,
    });

    return {
      depositId: record.id,
      interactiveUrl: record.interactiveUrl,
      assetCode: this.assetCode,
      currency,
    };
  }

  /**
   * Initiate a SEP-24 interactive withdrawal.
   */
  async initiateWithdrawal(
    userId: string,
    walletAddress: string,
    currency: string,
    amount: string,
    userSecret?: string,
  ): Promise<InitiateDepositResult> {
    const record = await this.initiateInteractiveTransaction({
      flowKind: 'withdrawal',
      userId,
      walletAddress,
      currency,
      amount,
      userSecret,
    });

    return {
      depositId: record.id,
      interactiveUrl: record.interactiveUrl,
      assetCode: this.assetCode,
      currency,
    };
  }

  /**
   * Poll the anchor for the current transaction status.
   * The anchor transaction ID is stored in record.message.
   */
  async getDepositStatus(depositId: string): Promise<DepositRecord> {
    return this.pollTransactionStatus(depositId);
  }

  async pollTransactionStatus(transactionId: string): Promise<DepositRecord> {
    const record = transactions.get(transactionId);
    if (!record) throw new Error(`Deposit ${transactionId} not found`);

    // If already terminal, return cached state
    if (isTerminalStatus(record.status)) {
      return record;
    }

    const anchorTxId = record.anchorTransactionId ?? record.message;
    if (!anchorTxId) return record;

    const ageBeforePollMs = Date.now() - record.updatedAt.getTime();

    try {
      const toml = await fetchStellarToml(this.homeDomain);
      const transferServer = toml.TRANSFER_SERVER_SEP0024;
      if (!transferServer) return record;

      const transaction = await this.fetchAnchorTransaction(
        transferServer,
        anchorTxId,
        record.webAuthEndpoint
          ? { webAuthEndpoint: record.webAuthEndpoint, accountId: record.walletAddress }
          : undefined,
      );
      if (!transaction) return record;

      record.status = transaction.status;
      record.amountIn = transaction.amount_in;
      record.amountOut = transaction.amount_out;
      record.reason = transaction.reason ?? transaction.message ?? record.reason;
      record.stellarTxId = transaction.stellar_transaction_id;
      if (transaction.message) record.message = transaction.message;
      record.updatedAt = new Date()
/* … truncated 4779 chars — edit only what you need near the top … */
