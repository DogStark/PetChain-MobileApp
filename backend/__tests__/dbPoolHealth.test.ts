import request from 'supertest';

jest.mock('../config/database', () => ({
  getPoolStats: jest.fn(() => ({
    total: 7,
    idle: 5,
    waiting: 1,
    primaryHealthy: true,
    replicaConfigured: true,
    replica: { total: 3, idle: 2, waiting: 0 },
  })),
  startPoolStatsLogger: jest.fn(),
}));

import { createApp } from '../server/app';

describe('GET /api/admin/health/db-pool', () => {
  const originalAdminKey = process.env.ADMIN_API_KEY;

  beforeEach(() => {
    process.env.ADMIN_API_KEY = 'test-admin-key';
  });

  afterAll(() => {
    if (originalAdminKey === undefined) {
      delete process.env.ADMIN_API_KEY;
    } else {
      process.env.ADMIN_API_KEY = originalAdminKey;
    }
  });

  it('returns pool stats for a valid admin API key', async () => {
    const app = createApp();

    const res = await request(app)
      .get('/api/admin/health/db-pool')
      .set('x-admin-api-key', 'test-admin-key');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      pool: {
        total: 7,
        idle: 5,
        waiting: 1,
        active: 2,
        max: expect.any(Number),
      },
      primaryHealthy: true,
      replica: { total: 3, idle: 2, waiting: 0 },
    });
    expect(typeof res.body.timestamp).toBe('string');
  });

  it('rejects requests without a valid admin API key', async () => {
    const app = createApp();

    const res = await request(app).get('/api/admin/health/db-pool');

    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ error: 'Invalid admin API key' });
  });
});
