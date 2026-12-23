/**
 * Subscription reconciliation across the App Store and Google Play (#1437).
 *
 * For each receipt token a user has stored, asks the owning store whether the
 * subscription is still entitled, then sets the user's Premium state:
 *  - any receipt active and unexpired → premium (plan + expiry from the store)
 *  - every receipt expired/invalid    → downgrade store-granted premium to Free
 *  - store unreachable or unconfigured → no change (never downgrade on a transient failure)
 *
 * Runs on login for the logging-in user, and on a daily schedule for everyone.
 */

import { randomUUID } from 'crypto';

import { query } from '../src/db';
import logger from '../utils/logger';

export type StorePlatform = 'apple_iap' | 'google_play';
export type PremiumPlan = 'premium_monthly' | 'premium_annual';

export interface StoreReceipt {
  userId: string;
  platform: StorePlatform;
  receiptToken: string;
  productId: string;
}

export interface VerificationResult {
  /** unknown = store could not answer; treated as "no change", never as a downgrade. */
  status: 'active' | 'expired' | 'invalid' | 'unknown';
  expiresAt?: Date;
}

export interface StoreVerifier {
  verify(receipt: StoreReceipt): Promise<VerificationResult>;
}

export type ReconcileOutcome = 'premium' | 'free' | 'unchanged' | 'no_receipts';
export type RecordReceiptOutcome = 'created' | 'exists' | 'owned_by_other';

const APPLE_PRODUCTION_URL = 'https://buy.itunes.apple.com/verifyReceipt';
const APPLE_SANDBOX_URL = 'https://sandbox.itunes.apple.com/verifyReceipt';
const APPLE_STATUS_OK = 0;
const APPLE_STATUS_SANDBOX_RECEIPT = 21007;
const APPLE_STATUS_EXPIRED_SUBSCRIPTION = 21006;
const APPLE_STATUS_SERVICE_UNAVAILABLE = 21005;
const GOOGLE_PLAY_API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications';
const GOOGLE_ENTITLED_STATES = new Set([
  'SUBSCRIPTION_STATE_ACTIVE',
  'SUBSCRIPTION_STATE_IN_GRACE_PERIOD',
  'SUBSCRIPTION_STATE_CANCELED', // cancelled but still paid through expiry
]);

interface AppleReceiptInfo {
  expires_date_ms?: string;
}

interface AppleVerifyResponse {
  status: number;
  latest_receipt_info?: AppleReceiptInfo[];
}

interface GoogleSubscriptionV2 {
  subscriptionState?: string;
  lineItems?: Array<{ expiryTime?: string }>;
}

async function postAppleReceipt(url: string, body: unknown): Promise<AppleVerifyResponse> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`App Store verifyReceipt HTTP ${res.status}`);
  return (await res.json()) as AppleVerifyResponse;
}

/** Verifies an iOS receipt via the legacy verifyReceipt endpoint (production, then sandbox). */
export const appStoreVerifier: StoreVerifier = {
  async verify(receipt) {
    const secret = process.env.APPLE_IAP_SHARED_SECRET;
    if (!secret) throw new Error('APPLE_IAP_SHARED_SECRET is not configured');

    const body = {
      'receipt-data': receipt.receiptToken,
      password: secret,
      'exclude-old-transactions': true,
    };
    let data = await postAppleReceipt(APPLE_PRODUCTION_URL, body);
    if (data.status === APPLE_STATUS_SANDBOX_RECEIPT) {
      data = await postAppleReceipt(APPLE_SANDBOX_URL, body);
    }

    if (data.status === APPLE_STATUS_SERVICE_UNAVAILABLE || data.status >= 21100) {
      return { status: 'unknown' };
    }
    if (data.status !== APPLE_STATUS_OK && data.status !== APPLE_STATUS_EXPIRED_SUBSCRIPTION) {
      return { status: 'invalid' };
    }

    const expiries = (data.latest_receipt_info ?? [])
      .map((info) => Number(info.expires_date_ms))
      .filter((ms) => Number.isFinite(ms));
    if (expiries.length === 0) return { status: 'invalid' };

    const expiresAt = new Date(Math.max(...expiries));
    return { status: expiresAt.getTime() > Date.now() ? 'active' : 'expired', expiresAt };
  },
};

/** Verifies an Android purchase token via the Play Developer API subscriptionsv2 endpoint. */
export const playStoreVerifier: StoreVerifier = {
  async verify(receipt) {
    const accessToken = process.env.GOOGLE_PLAY_ACCESS_TOKEN;
    const packageName = process.env.GOOGLE_PLAY_PACKAGE_NAME;
    if (!accessToken || !packageName) {
      throw new Error('Google Play verification is not configured');
    }

    const url = `${GOOGLE_PLAY_API}/${encodeURIComponent(packageName)}/purchases/subscriptionsv2/tokens/${encodeURIComponent(receipt.receiptToken)}`;
    const res = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` } });
    if (res.status === 400 || res.status === 404) return { status: 'invalid' };
    if (!res.ok) throw new Error(`Google Play subscriptionsv2 HTTP ${res.status}`);

    const sub = (await res.json()) as GoogleSubscriptionV2;
    const expiries = (sub.lineItems ?? [])
      .map((item) => Date.parse(item.expiryTime ?? ''))
      .filter((ms) => Number.isFinite(ms));
    if (expiries.length === 0) return { status: 'invalid' };

    const expiresAt = new Date(Math.max(...expiries));
    const entitled =
      GOOGLE_ENTITLED_STATES.has(sub.subscriptionState ?? '') && expiresAt.getTime() > Date.now();
    return { status: entitled ? 'active' : 'expired', expiresAt };
  },
};

const defaultVerifiers: Record<StorePlatform, StoreVerifier> = {
  apple_iap: appStoreVerifier,
  google_play: playStoreVerifier,
};

function planForProduct(productId: string): PremiumPlan {
  return /annual|yearly/i.test(productId) ? 'premium_annual' : 'premium_monthly';
}

/** Store a receipt token for a user. A token already linked to another account is never moved. */
export async function recordStoreReceipt(
  userId: string,
  platform: StorePlatform,
  receiptToken: string,
  productId: string,
): Promise<RecordReceiptOutcome> {
  const inserted = await query(
    `INSERT INTO store_receipts (id, user_id, platform, receipt_token, product_id)
     VALUES ($1::uuid, $2::uuid, $3::text, $4::text, $5::text)
     ON CONFLICT (platform, receipt_token) DO NOTHING
     RETURNING id`,
    [randomUUID(), userId, platform, receiptToken, productId],
  );
  if (inserted.rowCount) return 'created';

  const existing = await query(
    'SELECT user_id FROM store_receipts WHERE platform = $1::text AND receipt_token = $2::text',
    [platform, receiptToken],
  );
  return existing.rows[0]?.user_id === userId ? 'exists' : 'owned_by_other';
}

async function grantStorePremium(
  userId: string,
  platform: StorePlatform,
  plan: PremiumPlan,
  expiresAt: Date,
): Promise<void> {
  // Update the store-owned active row if there is one; otherwise insert. Rows granted
  // by another provider (e.g. Stripe) are left untouched.
  await query(
    `WITH updated AS (
       UPDATE subscriptions
          SET plan = $2::text, status = 'active', expires_at = $3::timestamptz, provider = $4::text
        WHERE user_id = $1::uuid AND status = 'active' AND provider IN ('apple_iap', 'google_play')
        RETURNING id
     )
     INSERT INTO subscriptions (id, user_id, plan, status, started_at, expires_at, provider)
     SELECT $5::uuid, $1::uuid, $2::text, 'active', NOW(), $3::timestamptz, $4::text
      WHERE NOT EXISTS (SELECT 1 FROM updated)`,
    [userId, plan, expiresAt, platform, randomUUID()],
  );
}

async function revokeStorePremium(userId: string): Promise<void> {
  await query(
    `UPDATE subscriptions SET status = 'inactive'
      WHERE user_id = $1::uuid AND status = 'active' AND provider IN ('apple_iap', 'google_play')`,
    [userId],
  );
}

/** Reconcile one user's Premium state from their stored store receipts. */
export async function reconcileUserSubscription(
  userId: string,
  verifiers: Record<StorePlatform, StoreVerifier> = defaultVerifiers,
  now: () => number = () => Date.now(),
): Promise<ReconcileOutcome> {
  const { rows } = await query(
    'SELECT platform, receipt_token, product_id FROM store_receipts WHERE user_id = $1::uuid',
    [userId],
  );
  if (rows.length === 0) return 'no_receipts';

  const results = await Promise.all(
    (rows as Array<{ platform: StorePlatform; receipt_token: string; product_id: string }>).map(
      async (row) => {
        const receipt: StoreReceipt = {
          userId,
          platform: row.platform,
          receiptToken: row.receipt_token,
          productId: row.product_id,
        };
        try {
          return { receipt, result: await verifiers[receipt.platform].verify(receipt) };
        } catch (err) {
          logger.error('[subscription-reconciliation] store verification failed', {
            userId,
            platform: receipt.platform,
            error: err instanceof Error ? err.message : String(err),
          });
          return { receipt, result: { status: 'unknown' } as VerificationResult };
        }
      },
    ),
  );

  const entitled = results
    .filter(
      ({ result }) =>
        result.status === 'active' && result.expiresAt && result.expiresAt.getTime() > now(),
    )
    .sort((a, b) => b.result.expiresAt!.getTime() - a.result.expiresAt!.getTime());

  if (entitled.length > 0) {
    const best = entitled[0];
    await grantStorePremium(
      userId,
      best.receipt.platform,
      planForProduct(best.receipt.productId),
      best.result.expiresAt!,
    );
    return 'premium';
  }

  // Never downgrade while any store could not answer.
  if (results.some(({ result }) => result.status === 'unknown')) return 'unchanged';

  await revokeStorePremium(userId);
  return 'free';
}

/** Login-safe wrapper: reconciliation problems must never fail the login itself. */
export async function reconcileOnLogin(userId: string): Promise<ReconcileOutcome> {
  try {
    return await reconcileUserSubscription(userId);
  } catch (err) {
    logger.error('[subscription-reconciliation] login reconciliation failed', {
      userId,
      error: err instanceof Error ? err.message : String(err),
    });
    return 'unchanged';
  }
}

export const SUBSCRIPTION_RECONCILIATION_INTERVAL_MS = 24 * 60 * 60 * 1000;

let isRunning = false;

/** Reconcile every user that has at least one stored store receipt. */
export async function reconcileAllSubscriptions(): Promise<void> {
  if (isRunning) return;
  isRunning = true;
  try {
    const { rows } = await query('SELECT DISTINCT user_id FROM store_receipts');
    for (const row of rows as Array<{ user_id: string }>) {
      try {
        await reconcileUserSubscription(row.user_id);
      } catch (err) {
        logger.error('[subscription-reconciliation] user reconciliation failed', {
          userId: row.user_id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  } finally {
    isRunning = false;
  }
}

/** Starts the daily reconciliation job. */
export function startSubscriptionReconciliationJob(
  intervalMs = SUBSCRIPTION_RECONCILIATION_INTERVAL_MS,
): NodeJS.Timeout {
  return setInterval(() => {
    reconcileAllSubscriptions().catch((err) =>
      logger.error('[subscription-reconciliation] scheduled run failed', {
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }, intervalMs) as unknown as NodeJS.Timeout;
}

export default {
  recordStoreReceipt,
  reconcileUserSubscription,
  reconcileOnLogin,
  reconcileAllSubscriptions,
  startSubscriptionReconciliationJob,
};
