import { by, device, element, expect, waitFor } from 'detox';
import {
  INVALID_QR_STRING,
  VALID_QR_PAYLOAD,
  VALID_QR_STRING,
} from './fixtures/qrPayloads';

describe('QR scan journey', () => {
  beforeAll(async () => {
    await device.launchApp({ newInstance: true });
  });

  beforeEach(async () => {
    await device.reloadReactNative();
  });

  it('scans a valid QR code, loads the pet profile, and shows the blockchain verification badge', async () => {
    await element(by.id('open-qr-scanner-button')).tap();
    await waitFor(element(by.id('qr-scanner-screen')))
      .toBeVisible()
      .withTimeout(10000);

    // Simulate a successful scan with the shared valid payload.
    await element(by.id('qr-scanner-mock-input')).replaceText(VALID_QR_STRING);
    await element(by.id('qr-scanner-submit-button')).tap();

    await waitFor(element(by.id('pet-profile-screen')))
      .toBeVisible()
      .withTimeout(10000);

    await expect(element(by.text(VALID_QR_PAYLOAD.name))).toBeVisible();
    await expect(element(by.id('blockchain-verification-badge'))).toBeVisible();
  });

  it('shows an error state for an invalid QR code', async () => {
    await element(by.id('open-qr-scanner-button')).tap();
    await waitFor(element(by.id('qr-scanner-screen')))
      .toBeVisible()
      .withTimeout(10000);

    await element(by.id('qr-scanner-mock-input')).replaceText(INVALID_QR_STRING);
    await element(by.id('qr-scanner-submit-button')).tap();

    await waitFor(element(by.id('qr-scanner-error')))
      .toBeVisible()
      .withTimeout(10000);
    await expect(element(by.id('qr-scanner-error'))).toBeVisible();
  });
});
