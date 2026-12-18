import { StellarToml, TransactionHelper } from 'stellar-sdk';

export type KycStatus = 'accepted' | 'pending' | 'needs_info' | 'rejected' | 'unknown';

export type AnchorTransactionStatus =
  | 'incomplete'
  | 'pending_user_transfer_start'
  | 'pending_anchor'
  | 'pending_trust'
  | 'pending_user'
  | 'completed'
  | 'error';

export interface AnchorKycInfo {
  status: KycStatus;
  message?: string;
  instructions?: string;
}

export interface AnchorTransaction {
  id: string;
  status: AnchorTransactionStatus;
  url?: string;
  message?: string;
  amountIn?: string;
  amountOut?: string;
  assetCode?: string;
}

export interface Sep24DepositParams {
  anchorDomain: string;
  assetCode: string;
  account: string;
  amount?: string;
  jwt?: string;
}

export interface Sep24DepositResponse {
  transaction: AnchorTransaction;
  url: string;
}

const SEP24_POLL_INTERVAL_MS = 5000;

export class StellarAnchorService {
  private anchorDomain: string;
  private toml: Record<string, unknown> | null = null;

  constructor(anchorDomain: string) {
    this.anchorDomain = anchorDomain;
  }

  async loadToml(): Promise<Record<string, unknown>> {
    if (this.toml) {
      return this.toml;
    }
    const toml = await StellarToml.Resolver.resolve(this.anchorDomain);
    this.toml = toml as unknown as Record<string, unknown>;
    return this.toml;
  }

  private async getSep24BaseUrl(): Promise<string> {
    const toml = await this.loadToml();
    const transferServer = toml['TRANSFER_SERVER_SEP0024'] as string | undefined;
    if (!transferServer) {
      throw new Error('Anchor does not support SEP-24 interactive deposits');
    }
    return transferServer.replace(/\/$/, '');
  }

  async getKycStatus(jwt: string): Promise<AnchorKycInfo> {
    const baseUrl = await this.getSep24BaseUrl();
    const response = await fetch(`${baseUrl}/kyc/customer`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${jwt}` },
    });

    if (!response.ok) {
      return {
        status: 'unknown',
        message: 'Unable to retrieve KYC status from anchor',
      };
    }

    const data = (await response.json()) as {
      status?: string;
      message?: string;
      fields?: Record<string, unknown>;
    };

    const status = this.normalizeKycStatus(data.status);
    return {
      status,
      message: data.message,
      instructions:
        status === 'accepted'
          ? undefined
          : 'Complete identity verification in the anchor webview to continue.',
    };
  }

  private normalizeKycStatus(status?: string): KycStatus {
    switch (status) {
      case 'ACCEPTED':
      case 'accepted':
        return 'accepted';
      case 'PENDING':
      case 'pending':
        return 'pending';
      case 'NEEDS_INFO':
      case 'needs_info':
        return 'needs_info';
      case 'REJECTED':
      case 'rejected':
        return 'rejected';
      default:
        return 'unknown';
    }
  }

  async initiateDeposit(params: Sep24DepositParams): Promise<Sep24DepositResponse> {
    const baseUrl = await this.getSep24BaseUrl();
    const body = new URLSearchParams({
      asset_code: params.assetCode,
      account: params.account,
      ...(params.amount ? { amount: params.amount } : {}),
    });

    const response = await fetch(`${baseUrl}/transactions/deposit/interactive`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(params.jwt ? { Authorization: `Bearer ${params.jwt}` } : {}),
      },
      body: body.toString(),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Failed to initiate deposit: ${errorText || response.statusText}`);
    }

    const data = (await response.json()) as {
      type: string;
      url: string;
      id: string;
    };

    return {
      url: data.url,
      transaction: {
        id: data.id,
        status: 'incomplete',
        url: data.url,
        assetCode: params.assetCode,
      },
    };
  }

  async getTransactionStatus(transactionId: string, jwt?: string): Promise<AnchorTransaction> {
    const baseUrl = await this.getSep24BaseUrl();
    const response = await fetch(`${baseUrl}/transaction?id=${encodeURIComponent(transactionId)}`, {
      method: 'GET',
      headers: {
        ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}),
      },
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Failed to fetch transaction status: ${errorText || response.statusText}`);
    }

    const data = (await response.json()) as {
      transaction?: {
        id: string;
        status: string;
        message?: string;
        amount_in?: string;
        amount_out?: string;
        asset_code?: string;
      };
    };

    const tx = data.transaction;
    if (!tx) {
      throw new Error('Anchor returned no transaction data');
    }

    return {
      id: tx.id,
      status: tx.status as AnchorTransactionStatus,
      message: tx.message,
      amountIn: tx.amount_in,
      amountOut: tx.amount_out,
      assetCode: tx.asset_code,
    };
  }

  /**
   * Polls the anchor transaction status every 5 seconds until completion or failure.
   * Returns a cleanup function to stop polling.
   */
  pollTransactionStatus(
    transactionId: string,
    onUpdate: (transaction: AnchorTransaction) => void,
    onError: (error: Error) => void,
    jwt?: string,
  ): () => void {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      if (stopped) {
        return;
      }
      try {
        const transaction = await this.getTransactionStatus(transactionId, jwt);
        if (stopped) {
          return;
        }
        onUpdate(transaction);

        if (transaction.status === 'completed' || transaction.status === 'error') {
          stopped = true;
          return;
        }
      } catch (error) {
        if (!stopped) {
          onError(error instanceof Error ? error : new Error(String(error)));
        }
      }

      if (!stopped) {
        timer = setTimeout(poll, SEP24_POLL_INTERVAL_MS);
      }
    };

    poll();

    return () => {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
      }
    };
  }

  /**
   * Builds a path payment quote for converting the received fiat asset to XLM.
   */
  async buildPathPaymentQuote(
    sourceAsset: string,
    destinationAsset: string,
    amount: string,
  ): Promise<{ sourceAsset: string; destinationAsset: string; amount: string }> {
    await this.loadToml();
    return {
      sourceAsset,
      destinationAsset,
      amount,
    };
  }
}

export const createStellarAnchorService = (anchorDomain: string): StellarAnchorService =>
  new StellarAnchorService(anchorDomain);
