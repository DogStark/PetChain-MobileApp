jest.mock('../apiClient', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    post: jest.fn(),
  },
}));

jest.mock('../../utils/coSignReplayGuard', () => {
  class CoSignReplayDetectedError extends Error {}
  return {
    CoSignReplayDetectedError,
    evaluateCoSignEligibility: jest.fn(() => ({ canSign: true })),
    markCoSignConsumed: jest.fn(),
  };
});

import apiClient from '../apiClient';
import {
  CoSignReplayDetectedError,
  evaluateCoSignEligibility,
  markCoSignConsumed,
} from '../../utils/coSignReplayGuard';
import { signTransaction } from '../multisigService';
import type { PendingTransactionResponse } from '../../../backend/types/api';

const pendingTransaction: PendingTransactionResponse = {
  id: 'tx-1',
  multisigAccountId: 'account-1',
  operationType: 'ownership_transfer',
  description: 'Transfer pet ownership',
  requiredSignatures: 2,
  currentSignatureCount: 0,
  signers: [{ publicKey: 'GME', hasSigned: false }],
  status: 'pending',
  createdBy: 'GOTHER',
  expiresAt: '2999-01-01T00:00:00.000Z',
  createdAt: '2026-01-01T00:00:00.000Z',
};

const mockApiClient = apiClient as jest.Mocked<typeof apiClient>;
const mockEvaluateCoSignEligibility = evaluateCoSignEligibility as jest.Mock;
const mockMarkCoSignConsumed = markCoSignConsumed as jest.Mock;

beforeEach(() => {
  mockEvaluateCoSignEligibility.mockReturnValue({ canSign: true });
  mockApiClient.get.mockResolvedValue({ data: [pendingTransaction] } as never);
  mockApiClient.post.mockResolvedValue({ data: pendingTransaction } as never);
  mockMarkCoSignConsumed.mockResolvedValue(true);
});

describe('signTransaction replay protection', () => {
  it('checks and persists the request nonce before submitting a signature', async () => {
    await signTransaction({
      transactionId: pendingTransaction.id,
      signerPublicKey: 'GME',
      signedTransactionXdr: 'signed-xdr',
    });

    expect(mockApiClient.get).toHaveBeenCalledWith(
      expect.stringContaining('/pending'),
      expect.anything(),
    );
    expect(mockMarkCoSignConsumed).toHaveBeenCalledWith(pendingTransaction);
    expect(mockApiClient.post).toHaveBeenCalledTimes(1);
  });

  it('rejects a replayed signature without submitting it again', async () => {
    mockMarkCoSignConsumed.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const request = {
      transactionId: pendingTransaction.id,
      signerPublicKey: 'GME',
      signedTransactionXdr: 'signed-xdr',
    };

    await signTransaction(request);
    await expect(signTransaction(request)).rejects.toBeInstanceOf(CoSignReplayDetectedError);

    expect(mockApiClient.post).toHaveBeenCalledTimes(1);
  });
});
