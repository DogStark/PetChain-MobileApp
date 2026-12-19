import AsyncStorage from '@react-native-async-storage/async-storage';

import apiClient from '../apiClient';
import {
  flushDoseLogQueue,
  getDoseLogConflicts,
  getQueuedDoseLogs,
  queueDoseLogForSync,
} from '../doseLogSyncService';

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
}));

jest.mock('../apiClient', () => ({
  post: jest.fn(),
}));

describe('doseLogSyncService', () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    (AsyncStorage.getItem as jest.Mock).mockImplementation(async (key: string) => store.get(key) ?? null);
    (AsyncStorage.setItem as jest.Mock).mockImplementation(async (key: string, value: string) => {
      store.set(key, value);
    });
    (apiClient.post as jest.Mock).mockReset();
  });

  it('queues offline dose writes with a client-generated idempotency key and dedupes queue entries', async () => {
    const baseLog = {
      medicationId: 'med-1',
      petId: 'pet-1',
      scheduledFor: '2026-12-19T08:00:00.000Z',
      takenAt: '2026-12-19T08:05:00.000Z',
      state: 'taken' as const,
      scheduledDoseId: 'dose:med-1:2026-12-19T08:00:00.000Z',
      notes: 'morning',
    };

    await queueDoseLogForSync(baseLog);
    await queueDoseLogForSync(baseLog);

    const queue = await getQueuedDoseLogs();
    expect(queue).toHaveLength(1);
    expect(queue[0].idempotencyKey).toBe('dose:med-1:2026-12-19T08:00:00.000Z');
  });

  it('flushes queued dose logs and stores server-reported conflicts for resolution', async () => {
    store.set(
      '@petchain/dose-log-sync-queue',
      JSON.stringify([
        {
          idempotencyKey: 'dose:med-1:2026-12-19T08:00:00.000Z',
          medicationId: 'med-1',
          petId: 'pet-1',
          scheduledFor: '2026-12-19T08:00:00.000Z',
          takenAt: '2026-12-19T08:05:00.000Z',
          state: 'taken',
          deviceId: 'device-a',
        },
      ]),
    );

    (apiClient.post as jest.Mock).mockResolvedValue({
      data: {
        data: {
          results: [
            {
              idempotencyKey: 'dose:med-1:2026-12-19T08:00:00.000Z',
              status: 'conflict',
              conflict: {
                id: 'doseconflict:med-1:2026-12-19T08:00:00.000Z',
                medicationId: 'med-1',
                petId: 'pet-1',
                scheduledFor: '2026-12-19T08:00:00.000Z',
                idempotencyKey: 'dose:med-1:2026-12-19T08:00:00.000Z',
                local: {
                  idempotencyKey: 'dose:med-1:2026-12-19T08:00:00.000Z',
                  medicationId: 'med-1',
                  petId: 'pet-1',
                  scheduledFor: '2026-12-19T08:00:00.000Z',
                  takenAt: '2026-12-19T08:05:00.000Z',
                  state: 'taken',
                  deviceId: 'device-a',
                },
                remote: {
                  idempotencyKey: 'dose:med-1:2026-12-19T08:00:00.000Z',
                  medicationId: 'med-1',
                  petId: 'pet-1',
                  scheduledFor: '2026-12-19T08:00:00.000Z',
                  takenAt: '2026-12-19T08:15:00.000Z',
                  state: 'taken',
                  deviceId: 'device-b',
                },
                status: 'open',
              },
            },
          ],
        },
      },
    });

    const result = await flushDoseLogQueue();

    expect(apiClient.post).toHaveBeenCalledWith('/medications/dose-logs/sync', expect.any(Object));
    expect(result.remaining).toBe(0);
    expect(result.conflicts).toHaveLength(1);
    expect((await getDoseLogConflicts())).toHaveLength(1);
  });
});
