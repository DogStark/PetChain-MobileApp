/**
 * Tests for offline queue size bounding (issue #1316).
 *
 * Verifies that the queue enforces a configurable maximum entry count,
 * evicts the oldest non-critical entries when full, and never evicts
 * SOS or medication entries.
 */

import {
  offlineQueue,
  boundQueue,
  setMaxQueueSize,
  getMaxQueueSize,
  DEFAULT_MAX_QUEUE_SIZE,
  OfflineMutation,
} from '../offlineQueue';
import { setItem, getItem } from '../localDB';
import { networkMonitor } from '../../utils/networkMonitor';

jest.mock('../apiClient');
jest.mock('../localDB');
jest.mock('../../utils/networkMonitor');
jest.mock('../notificationService');
jest.mock('../syncService');

const mockLocalDB = { getItem: getItem as jest.Mock, setItem: setItem as jest.Mock };
const mockNetworkMonitor = networkMonitor as jest.Mocked<typeof networkMonitor>;

function makeMutation(
  id: string,
  type: string,
  createdAt: number,
): OfflineMutation {
  return {
    id,
    type,
    action: 'create',
    data: { id },
    createdAt,
    attempts: 0,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  setMaxQueueSize(DEFAULT_MAX_QUEUE_SIZE);
  mockNetworkMonitor.isOnline.mockResolvedValue(false);
  mockLocalDB.getItem.mockResolvedValue(JSON.stringify([]));
  mockLocalDB.setItem.mockResolvedValue(undefined);
});

describe('OfflineQueue bounding', () => {
  it('defaults to a maximum of 500 entries', () => {
    expect(DEFAULT_MAX_QUEUE_SIZE).toBe(500);
    expect(getMaxQueueSize()).toBe(500);
  });

  it('allows configuring the maximum entry count', () => {
    setMaxQueueSize(10);
    expect(getMaxQueueSize()).toBe(10);
  });

  it('evicts the oldest non-critical entries when the limit is reached', () => {
    const queue: OfflineMutation[] = [
      makeMutation('a', 'appointment', 1),
      makeMutation('b', 'appointment', 2),
      makeMutation('c', 'appointment', 3),
      makeMutation('d', 'appointment', 4),
    ];

    setMaxQueueSize(2);
    const bounded = boundQueue(queue);

    expect(bounded).toHaveLength(2);
    expect(bounded.map((m) => m.id)).toEqual(['c', 'd']);
  });

  it('never evicts SOS entries', () => {
    const queue: OfflineMutation[] = [
      makeMutation('sos-1', 'sos', 1),
      makeMutation('a', 'appointment', 2),
      makeMutation('b', 'appointment', 3),
      makeMutation('c', 'appointment', 4),
    ];

    setMaxQueueSize(2);
    const bounded = boundQueue(queue);

    expect(bounded).toHaveLength(2);
    expect(bounded.map((m) => m.id)).toEqual(['sos-1', 'c']);
  });

  it('never evicts medication entries', () => {
    const queue: OfflineMutation[] = [
      makeMutation('med-1', 'medication', 1),
      makeMutation('a', 'appointment', 2),
      makeMutation('b', 'appointment', 3),
      makeMutation('c', 'appointment', 4),
    ];

    setMaxQueueSize(2);
    const bounded = boundQueue(queue);

    expect(bounded).toHaveLength(2);
    expect(bounded.map((m) => m.id)).toEqual(['med-1', 'c']);
  });

  it('keeps all protected entries even when they exceed the limit', () => {
    const queue: OfflineMutation[] = [
      makeMutation('sos-1', 'sos', 1),
      makeMutation('med-1', 'medication', 2),
      makeMutation('sos-2', 'sos', 3),
    ];

    setMaxQueueSize(1);
    const bounded = boundQueue(queue);

    expect(bounded).toHaveLength(3);
    expect(bounded.map((m) => m.id)).toEqual(['sos-1', 'med-1', 'sos-2']);
  });

  it('bounds the queue when enqueuing beyond the configured limit', async () => {
    setMaxQueueSize(3);

    for (let i = 0; i < 5; i++) {
      await offlineQueue.enqueue('appointment', 'create', { id: `appt-${i}` });
    }

    const lastSave = mockLocalDB.setItem.mock.calls
      .filter((call) => call[0] === '@offline_queue')
      .pop();
    const stored = JSON.parse(lastSave?.[1] as string);

    expect(stored).toHaveLength(3);
  });
});
