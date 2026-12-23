// Shared QR payload fixtures for Detox journey tests.
// Keep payloads in sync with the QR format parsed by QRScannerScreen.

export const VALID_PET_QR_PAYLOAD = JSON.stringify({
  type: 'pet',
  petId: 'pet-12345',
  name: 'Buddy',
  species: 'dog',
  blockchainVerified: true,
});

export const INVALID_QR_PAYLOAD = 'not-a-valid-pet-qr-code';

export const QR_PAYLOADS = {
  valid: VALID_PET_QR_PAYLOAD,
  invalid: INVALID_QR_PAYLOAD,
} as const;
