jest.mock('../../services/localDB', () => {
  const ledger = new Map<string, { nonce: string; requestId: string; expiresAt: number }>();
  return {
    executeSql: async (sql: string, params: unknown[] = []) => {
      const statement = sql.replace(/\s+/g, ' ').trim().toLowerCase();
      if (statement.startsWith('delete from co_sign_replay_guard where expires_at <=')) {
        const now = Number(params[0]);
        for (const [nonce, row] of ledger) {
          if (row.expiresAt <= now) ledger.delete(nonce);
        }
        return { changes: 0 };
      }
      if (statement.startsWith('insert or ignore into co_sign_replay_guard')) {
        const [nonce, requestId, expiresAt] = params as [string, string, number];
        if (ledger.has(nonce)) return { changes: 0 };
        ledger.set(nonce, { nonce, requestId, expiresAt });
        return { changes: 1 };
      }
      if (statement.startsWith('delete from co_sign_replay_guard where nonce =')) {
        return { changes: Number(ledger.delete(String(params[0]))) };
      }
      if (statement.startsWith('delete from co_sign_replay_guard')) {
        const changes = ledger.size;
        ledger.clear();
        return { changes };
      }
      return { changes: 0 };
    },
    queryAll: async (_sql: string, params: unknown[] = []) => {
      const [now, requestId, nonce] = params as [number, string, string];
      return [...ledger.values()].filter(
        (row) => row.expiresAt > now && (row.requestId === requestId || row.nonce === nonce),
      );
    },
    __ledger: ledger,
  };
});

/**
 * #953 — a captured co-sign link / push payload must not let a completed or
 * in-flight request be signed again.
 */
import {
  coSignNonce,
  evaluateCoSignEligibility,
  markCoSignConsumed,
  releaseCoSignClaim,
  isCoSignConsumed,
  __resetCoSignReplayGuard,
  hasCoSignReplayBeenDetected,
  CO_SIGN_REJECT_MESSAGE,
} from '../coSignReplayGuard';
import type { PendingTransactionResponse } from '../../../backend/types/api';

const mockLedger = (
  jest.requireMock('../../services/localDB') as {
    __ledger: Map<string, { nonce: string; requestId: string; expiresAt: number }>;
  }
).__ledger;

const ME = 'GME';

const tx = (over: Partial<PendingTransactionResponse> = {}): PendingTransactionResponse => ({
  id: 'tx-1',
  multisigAccountId: 'acc-1',
  operationType: 'ownership_transfer',
  description: 'Transfer Rex to co-owner',
  requiredSignatures: 2,
  currentSignatureCount: 0,
  signers: [
    { publicKey: ME, name: 'Me', hasSigned: false },
    { publicKey: 'GOTHER', name: 'Other', hasSigned: false },
  ],
  status: 'pending',
  createdBy: 'GOTHER',
  expiresAt: '2999-01-01T00:00:00.000Z',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

beforeEach(async () => {
  mockLedger.clear();
  await __resetCoSignReplayGuard();
});

describe('coSignNonce', () => {
  it('prefers an explicit server nonce', () => {
    expect(coSignNonce(tx({ metadata: { nonce: 'srv-nonce-9' } }))).toBe('srv-nonce-9');
  });
  it('falls back to id + createdAt', () => {
    expect(coSignNonce(tx())).toBe('tx-1:2026-01-01T00:00:00.000Z');
  });
});

describe('evaluateCoSignEligibility', () => {
  it('allows a designated, unsigned signer on a pending request', () => {
    expect(evaluateCoSignEligibility(tx(), ME)).toEqual({ canSign: true });
  });

  it.each([
    ['approved', 'not-pending'],
    ['rejected', 'not-pending'],
    ['expired', 'not-pending'],
  ] as const)('blocks a terminal (%s) request', (status, reason) => {
    const res = evaluateCoSignEligibility(tx({ status }), ME);
    expect(res).toEqual({ canSign: false, reason });
  });

  it('blocks an expired request even while still marked pending', () => {
    const res = evaluateCoSignEligibility(
      tx({ expiresAt: '2020-01-01T00:00:00.000Z' }),
      ME,
      new Date('2026-08-26T00:00:00.000Z'),
    );
    expect(res).toEqual({ canSign: false, reason: 'expired' });
  });

  it('blocks a non-signer', () => {
    expect(evaluateCoSignEligibility(tx(), 'GSTRANGER')).toEqual({
      canSign: false,
      reason: 'not-a-signer',
    });
  });

  it('blocks a signer who already signed', () => {
    const t = tx({
      signers: [
        { publicKey: ME, hasSigned: true },
        { publicKey: 'GOTHER', hasSigned: false },
      ],
    });
    expect(evaluateCoSignEligibility(t, ME)).toEqual({ canSign: false, reason: 'already-signed' });
  });

  it('blocks replay once the nonce has been consumed on this device', async () => {
    const t = tx();
    await markCoSignConsumed(t);
    expect(evaluateCoSignEligibility(t, ME)).toEqual({ canSign: false, reason: 'nonce-consumed' });
  });
});

describe('markCoSignConsumed', () => {
  it('is atomic — only the first caller wins', async () => {
    const t = tx();
    expect(await markCoSignConsumed(t)).toBe(true);
    expect(await markCoSignConsumed(t)).toBe(false);
    expect(isCoSignConsumed(t)).toBe(true);
  });

  it('treats a re-created request with the same id but new createdAt as distinct', async () => {
    await markCoSignConsumed(tx());
    expect(isCoSignConsumed(tx({ createdAt: '2026-02-02T00:00:00.000Z' }))).toBe(false);
  });

  it('releaseCoSignClaim re-opens a request after a confirmed failed submit', async () => {
    const t = tx();
    await markCoSignConsumed(t);
    await releaseCoSignClaim(t);
    expect(isCoSignConsumed(t)).toBe(false);
    expect(evaluateCoSignEligibility(t, ME)).toEqual({ canSign: true });
  });

  it('persists consumed requests and expires their nonces after 24 hours', async () => {
    const t = tx();
    const consumedAt = 1_000;
    await markCoSignConsumed(t, consumedAt);
    expect(await hasCoSignReplayBeenDetected(t.id, coSignNonce(t), consumedAt + 1)).toBe(true);
    expect(
      await hasCoSignReplayBeenDetected(t.id, coSignNonce(t), consumedAt + 24 * 60 * 60 * 1000 + 1),
    ).toBe(false);
    expect(await markCoSignConsumed(t, consumedAt + 24 * 60 * 60 * 1000 + 1)).toBe(true);
  });
});

describe('CO_SIGN_REJECT_MESSAGE', () => {
  it('has copy for every reason', () => {
    for (const reason of [
      'not-pending',
      'expired',
      'not-a-signer',
      'already-signed',
      'nonce-consumed',
    ] as const) {
      expect(typeof CO_SIGN_REJECT_MESSAGE[reason]).toBe('string');
    }
  });
});
