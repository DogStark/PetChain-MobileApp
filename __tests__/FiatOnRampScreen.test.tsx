import React from 'react';
import { render, fireEvent, waitFor, act } from '@testing-library/react-native';
import FiatOnRampScreen from '../src/screens/FiatOnRampScreen';

jest.mock('react-native-webview', () => {
  const React = require('react');
  const { View } = require('react-native');
  const WebView = (props: any) => <View testID="anchor-webview" {...props} />;
  return { WebView };
});

jest.mock('../src/services/anchorService', () => ({
  getAnchorToml: jest.fn(),
  getKycStatus: jest.fn(),
  initiateDeposit: jest.fn(),
  getTransactionStatus: jest.fn(),
}));

jest.mock('../src/services/walletService', () => ({
  refreshBalance: jest.fn(),
}));

jest.mock('../src/components/Toast', () => ({
  showToast: jest.fn(),
}));

import * as anchorService from '../src/services/anchorService';
import * as walletService from '../src/services/walletService';
import { showToast } from '../src/components/Toast';

const mockedAnchor = anchorService as jest.Mocked<typeof anchorService>;
const mockedWallet = walletService as jest.Mocked<typeof walletService>;
const mockedToast = showToast as jest.Mock;

describe('FiatOnRampScreen SEP-24 flow', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    mockedAnchor.getAnchorToml.mockResolvedValue({
      transferServer: 'https://anchor.example.com/sep24',
      webAuthEndpoint: 'https://anchor.example.com/auth',
    });
    mockedAnchor.getKycStatus.mockResolvedValue({ status: 'accepted' });
    mockedAnchor.initiateDeposit.mockResolvedValue({
      id: 'tx-123',
      url: 'https://anchor.example.com/interactive?token=abc',
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('opens the anchor webview and polls transaction status every 5 seconds until completion', async () => {
    mockedAnchor.getTransactionStatus
      .mockResolvedValueOnce({ status: 'pending_anchor' })
      .mockResolvedValueOnce({ status: 'pending_anchor' })
      .mockResolvedValueOnce({ status: 'completed', amount: '100' });

    const { getByTestId, getByText } = render(<FiatOnRampScreen />);

    await waitFor(() => expect(mockedAnchor.getAnchorToml).toHaveBeenCalled());
    await waitFor(() => expect(mockedAnchor.getKycStatus).toHaveBeenCalled());

    fireEvent.press(getByText(/deposit/i));

    await waitFor(() => expect(mockedAnchor.initiateDeposit).toHaveBeenCalled());
    await waitFor(() => expect(getByTestId('anchor-webview')).toBeTruthy());

    // First poll after 5s
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    await waitFor(() => expect(mockedAnchor.getTransactionStatus).toHaveBeenCalledTimes(1));

    // Second poll after another 5s
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    await waitFor(() => expect(mockedAnchor.getTransactionStatus).toHaveBeenCalledTimes(2));

    // Third poll completes the transaction
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    await waitFor(() => expect(mockedAnchor.getTransactionStatus).toHaveBeenCalledTimes(3));

    await waitFor(() => expect(mockedWallet.refreshBalance).toHaveBeenCalled());
    expect(mockedToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
  });

  it('displays actionable KYC instructions when KYC is incomplete', async () => {
    mockedAnchor.getKycStatus.mockResolvedValue({ status: 'needs_info' });

    const { getByText } = render(<FiatOnRampScreen />);

    await waitFor(() => expect(mockedAnchor.getKycStatus).toHaveBeenCalled());
    await waitFor(() => expect(getByText(/complete.*kyc|verify.*identity/i)).toBeTruthy());
  });

  it('shows anchor error with retry option on failure', async () => {
    mockedAnchor.getTransactionStatus.mockResolvedValue({
      status: 'error',
      error: 'Anchor rejected deposit',
    });

    const { getByText } = render(<FiatOnRampScreen />);

    await waitFor(() => expect(mockedAnchor.getAnchorToml).toHaveBeenCalled());
    fireEvent.press(getByText(/deposit/i));

    await waitFor(() => expect(mockedAnchor.initiateDeposit).toHaveBeenCalled());

    await act(async () => {
      jest.advanceTimersByTime(5000);
    });

    await waitFor(() => expect(getByText(/Anchor rejected deposit/)).toBeTruthy());
    expect(getByText(/retry/i)).toBeTruthy();
  });
});
