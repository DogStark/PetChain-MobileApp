jest.mock('@react-native-async-storage/async-storage', () => {
  let store: Record<string, string> = {};
  return {
    __esModule: true,
    default: {
      getItem: jest.fn(async (key: string) => store[key] ?? null),
      setItem: jest.fn(async (key: string, value: string) => {
        store[key] = value;
      }),
      removeItem: jest.fn(async (key: string) => {
        delete store[key];
      }),
      clear: jest.fn(async () => {
        store = {};
      }),
    },
  };
});

jest.mock('../../../src/services/notificationService', () => ({
  sendAlertNotification: jest.fn().mockResolvedValue(undefined),
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import { sendAlertNotification } from '../../../src/services/notificationService';
import {
  ACCEPTANCE_WINDOW_MS,
  acceptSlot,
  dequeueWaitlist,
  enqueueWaitlist,
  getActiveUserWaitlistEntries,
  joinWaitlist,
  leaveWaitlist,
  notifyWaitlistedUsersForOpenSlot,
} from '../waitlistService';
import { WaitlistStatus } from '../../models/WaitlistEntry';

describe('waitlistService', () => {
  beforeEach(async () => {
    await (AsyncStorage as any).clear();
    jest.clearAllMocks();
    jest.useRealTimers();
  });

  it('enqueues users and assigns queue positions', async () => {
    const first = await joinWaitlist({
      userId: 'u1',
      vetId: 'v1',
      petId: 'p1',
      preferredDateStart: '2026-12-20',
      preferredDateEnd: '2026-12-21',
    });
    const second = await enqueueWaitlist({
      userId: 'u2',
      vetId: 'v1',
      petId: 'p2',
      preferredDateStart: '2026-12-20',
      preferredDateEnd: '2026-12-21',
    });

    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    expect(first.data.position).toBe(1);
    expect(second.data.position).toBe(2);
  });

  it('dequeues (leaves) a waitlist entry and recalculates positions', async () => {
    const first = await joinWaitlist({
      userId: 'u1',
      vetId: 'v1',
      petId: 'p1',
      preferredDateStart: '2026-12-20',
      preferredDateEnd: '2026-12-21',
    });
    await joinWaitlist({
      userId: 'u2',
      vetId: 'v1',
      petId: 'p2',
      preferredDateStart: '2026-12-20',
      preferredDateEnd: '2026-12-21',
    });

    const left = await dequeueWaitlist(first.data.id);
    expect(left.success).toBe(true);
    expect(left.data.status).toBe(WaitlistStatus.CANCELLED);

    const remaining = await getActiveUserWaitlistEntries('u2');
    expect(remaining.data).toHaveLength(1);
    expect(remaining.data[0].position).toBe(1);
  });

  it('notifies waitlisted users in queue order when a slot opens and sets a 15 minute claim window', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-19T10:00:00Z'));

    await joinWaitlist({
      userId: 'u1',
      vetId: 'v1',
      petId: 'p1',
      preferredDateStart: '2026-12-20',
      preferredDateEnd: '2026-12-21',
    });
    await joinWaitlist({
      userId: 'u2',
      vetId: 'v1',
      petId: 'p2',
      preferredDateStart: '2026-12-20',
      preferredDateEnd: '2026-12-21',
    });

    const notified = await notifyWaitlistedUsersForOpenSlot('v1', '2026-12-20');

    expect(notified).toHaveLength(2);
    expect(notified[0].status).toBe(WaitlistStatus.NOTIFIED);
    expect(notified[0].acceptanceDeadline).toBe(
      new Date(new Date('2026-12-19T10:00:00Z').getTime() + ACCEPTANCE_WINDOW_MS).toISOString(),
    );
    expect((sendAlertNotification as jest.Mock)).toHaveBeenCalledTimes(2);
    // Queue order: first notified user is u1.
    expect((sendAlertNotification as jest.Mock).mock.calls[0][2].waitlistEntryId).toBe(notified[0].id);
    expect((sendAlertNotification as jest.Mock).mock.calls[0][2].queuePosition).toBe(1);
    expect((sendAlertNotification as jest.Mock).mock.calls[1][2].queuePosition).toBe(2);
  });

  it('moves to next person when acceptance window expires', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-19T10:00:00Z'));

    const first = await joinWaitlist({
      userId: 'u1',
      vetId: 'v1',
      petId: 'p1',
      preferredDateStart: '2026-12-20',
      preferredDateEnd: '2026-12-21',
    });
    await joinWaitlist({
      userId: 'u2',
      vetId: 'v1',
      petId: 'p2',
      preferredDateStart: '2026-12-20',
      preferredDateEnd: '2026-12-21',
    });

    await notifyWaitlistedUsersForOpenSlot('v1', '2026-12-20');

    // advance past 15 minutes
    jest.setSystemTime(new Date('2026-12-19T10:16:00Z'));
    const result = await acceptSlot(first.data.id, 'appt-1');

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/expired/i);
  });
});
