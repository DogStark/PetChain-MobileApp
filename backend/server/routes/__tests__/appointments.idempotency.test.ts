import express from 'express';
import request from 'supertest';

const mockRedisStore = new Map<string, string>();
const mockRedisClient = {
  get: jest.fn(async (key: string) => mockRedisStore.get(key) ?? null),
  set: jest.fn(async (key: string, value: string) => {
    // Respect NX semantics for the idempotency key write
    if (mockRedisStore.has(key)) return null;
    mockRedisStore.set(key, value);
    return 'OK';
  }),
};

jest.mock('../../../config/redis', () => ({
  getRedisClient: () => mockRedisClient,
  isRedisReady: () => true,
  REDIS_KEY_PREFIX: 'petchain:',
}));

jest.mock('../../../middleware/auth', () => ({
  authenticateJWT: (req: any, _res: any, next: any) => {
    req.user = { id: 'owner-1', role: 'OWNER' };
    next();
  },
}));

jest.mock('../../../middleware/auditLogger', () => ({
  logAuditTrail: jest.fn(),
}));

import appointmentsRouter from '../appointments';
import { store } from '../../store';

describe('POST /appointments idempotency', () => {
  const app = express();
  app.use(express.json());
  app.use('/appointments', appointmentsRouter);

  beforeEach(() => {
    mockRedisStore.clear();
    jest.clearAllMocks();
    store.appointments.clear();
    store.pets.clear();
    store.pets.set('pet-1', { id: 'pet-1', ownerId: 'owner-1', name: 'Buddy' } as any);
  });

  it('returns the original appointment for duplicate Idempotency-Key requests within TTL window', async () => {
    const payload = {
      petId: 'pet-1',
      vetId: 'vet-1',
      date: '2026-12-20',
      time: '10:00',
      durationMinutes: 30,
    };

    const first = await request(app)
      .post('/appointments')
      .set('Idempotency-Key', 'idem-appointment-123')
      .send(payload);

    expect(first.status).toBe(201);
    expect(first.body.success).toBe(true);
    expect(first.body.data.id).toBeDefined();

    const second = await request(app)
      .post('/appointments')
      .set('Idempotency-Key', 'idem-appointment-123')
      .send(payload);

    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(store.appointments.size).toBe(1);

    // Stored in Redis with TTL
    expect(mockRedisClient.set).toHaveBeenCalled();
    const setArgs = mockRedisClient.set.mock.calls[0];
    expect(setArgs[0]).toBe('petchain:idempotency:appointments:idem-appointment-123');
    expect(setArgs[2]).toBe('EX');
    expect(setArgs[3]).toBe(60 * 60 * 24);
  });
});
