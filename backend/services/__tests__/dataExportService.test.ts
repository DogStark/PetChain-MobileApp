jest.mock('../pushService', () => ({
  enqueue: jest.fn().mockResolvedValue(true),
  getTokens: jest.fn().mockResolvedValue(['ExponentPushToken[test]']),
}));

jest.mock('../../server/store', () => ({
  store: {
    users: new Map([
      [
        'user-1',
        {
          id: 'user-1',
          email: 'user@example.com',
          passwordHash: 'secret-hash',
          jwt: 'jwt-token',
          refreshToken: 'refresh-token',
        },
      ],
    ]),
    pets: new Map([['pet-1', { id: 'pet-1', ownerId: 'user-1', name: 'Rex' }]]),
    medicalRecords: new Map([
      ['rec-1', { id: 'rec-1', petId: 'pet-1', type: 'checkup', notes: 'ok' }],
    ]),
    appointments: new Map([
      ['apt-1', { id: 'apt-1', petId: 'pet-1', date: '2026-01-01' }],
    ]),
    medications: new Map([
      ['med-1', { id: 'med-1', petId: 'pet-1', name: 'Amoxicillin' }],
    ]),
    notifications: new Map([
      ['n-1', { id: 'n-1', userId: 'user-1', message: 'Reminder', privateKey: '0xabc' }],
    ]),
    payments: new Map([
      [
        'pay-1',
        {
          id: 'pay-1',
          userId: 'user-1',
          amount: 10,
          cardNumber: '4242424242424242',
          cvv: '123',
          paymentCardDetails: { pan: '4111111111111111' },
        },
      ],
    ]),
    familySharing: new Map([
      ['fam-1', { id: 'fam-1', ownerId: 'user-1', sharedWithUserId: 'user-2' }],
    ]),
  },
}));

import { exportUserData, redactSensitiveFields } from '../dataExportService';

describe('dataExportService GDPR redaction', () => {
  it('excludes blockchain private keys, JWT tokens, and payment card details from export payload', () => {
    const payload = exportUserData('user-1');

    const serialized = JSON.stringify(payload);

    // Must include expected export sections
    expect(payload.pets).toHaveLength(1);
    expect(payload.records).toHaveLength(1);
    expect(payload.appointments).toHaveLength(1);
    expect(payload.medications).toHaveLength(1);
    expect(payload.notifications).toHaveLength(1);

    // Sensitive values must never appear
    expect(serialized).not.toContain('secret-hash');
    expect(serialized).not.toContain('jwt-token');
    expect(serialized).not.toContain('refresh-token');
    expect(serialized).not.toContain('4242424242424242');
    expect(serialized).not.toContain('4111111111111111');
    expect(serialized).not.toContain('"cvv"');
    expect(serialized).not.toContain('0xabc');
    expect(serialized.toLowerCase()).not.toContain('privatekey');
    expect(serialized.toLowerCase()).not.toContain('passwordhash');

    // Non-sensitive fields remain
    expect(serialized).toContain('user@example.com');
    expect(serialized).toContain('Rex');
    expect(serialized).toContain('Amoxicillin');
  });

  it('redacts sensitive keys recursively', () => {
    const redacted = redactSensitiveFields({
      safe: 'ok',
      token: 'abc',
      nested: { privateKey: '0x1', keep: true, cardNumber: '4242' },
      list: [{ jwt: 'x' }, { value: 1 }],
    });

    expect(redacted).toEqual({
      safe: 'ok',
      nested: { keep: true },
      list: [{}, { value: 1 }],
    });
  });
});
