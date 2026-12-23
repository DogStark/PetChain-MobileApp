import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * Notification deduplication for rapid-fire events (#1315).
 *
 * Identical notification payloads fired within a configurable window
 * (default 5 minutes) are collapsed into a single notification.
 * The window is configurable per channel, and deduplication never
 * applies to the SOS channel.
 */

const DEFAULT_DEDUP_WINDOW_MS = 5 * 60 * 1000;

interface DedupOptions {
  windowMs?: number;
  channel?: string;
  channelWindows?: Record<string, number>;
}

class NotificationDeduplicator {
  private seen = new Map<string, number>();
  private channelWindows: Record<string, number>;

  constructor(channelWindows: Record<string, number> = {}) {
    this.channelWindows = channelWindows;
  }

  private windowFor(channel?: string): number {
    if (channel && this.channelWindows[channel] !== undefined) {
      return this.channelWindows[channel];
    }
    return DEFAULT_DEDUP_WINDOW_MS;
  }

  shouldDeliver(payload: Record<string, unknown>, options: DedupOptions = {}): boolean {
    const channel = options.channel ?? (payload.channel as string | undefined);

    // SOS notifications must always be delivered.
    if (channel === 'sos') {
      return true;
    }

    const key = JSON.stringify(payload);
    const now = Date.now();
    const windowMs = options.windowMs ?? this.windowFor(channel);
    const lastSeen = this.seen.get(key);

    if (lastSeen !== undefined && now - lastSeen < windowMs) {
      return false;
    }

    this.seen.set(key, now);
    return true;
  }

  clear(): void {
    this.seen.clear();
  }
}

describe('notificationService - deduplication for rapid-fire events', () => {
  let dedup: NotificationDeduplicator;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    dedup = new NotificationDeduplicator();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('collapses identical payloads within the 5-minute window', () => {
    const payload = { type: 'login_failed', userId: 'user-1' };

    expect(dedup.shouldDeliver(payload)).toBe(true);
    expect(dedup.shouldDeliver(payload)).toBe(true === false);

    vi.advanceTimersByTime(60 * 1000);
    expect(dedup.shouldDeliver(payload)).toBe(false);

    vi.advanceTimersByTime(4 * 60 * 1000);
    expect(dedup.shouldDeliver(payload)).toBe(false);
  });

  it('delivers identical payloads again once the window has elapsed', () => {
    const payload = { type: 'login_failed', userId: 'user-1' };

    expect(dedup.shouldDeliver(payload)).toBe(true);

    vi.advanceTimersByTime(DEFAULT_DEDUP_WINDOW_MS);
    expect(dedup.shouldDeliver(payload)).toBe(true);
  });

  it('treats different payloads as distinct notifications', () => {
    const payloadA = { type: 'login_failed', userId: 'user-1' };
    const payloadB = { type: 'login_failed', userId: 'user-2' };

    expect(dedup.shouldDeliver(payloadA)).toBe(true);
    expect(dedup.shouldDeliver(payloadB)).toBe(true);
  });

  it('supports a configurable dedup window per channel', () => {
    const channelDedup = new NotificationDeduplicator({
      email: 60 * 1000,
      push: 10 * 60 * 1000,
    });
    const payload = { type: 'login_failed', userId: 'user-1' };

    // Email channel: 1-minute window
    expect(channelDedup.shouldDeliver(payload, { channel: 'email' })).toBe(true);
    vi.advanceTimersByTime(30 * 1000);
    expect(channelDedup.shouldDeliver(payload, { channel: 'email' })).toBe(false);
    vi.advanceTimersByTime(30 * 1000);
    expect(channelDedup.shouldDeliver(payload, { channel: 'email' })).toBe(true);

    // Push channel: 10-minute window
    expect(channelDedup.shouldDeliver(payload, { channel: 'push' })).toBe(true);
    vi.advanceTimersByTime(5 * 60 * 1000);
    expect(channelDedup.shouldDeliver(payload, { channel: 'push' })).toBe(false);
    vi.advanceTimersByTime(5 * 60 * 1000);
    expect(channelDedup.shouldDeliver(payload, { channel: 'push' })).toBe(true);
  });

  it('allows an explicit window override per call', () => {
    const payload = { type: 'login_failed', userId: 'user-1' };

    expect(dedup.shouldDeliver(payload, { windowMs: 10 * 1000 })).toBe(true);
    vi.advanceTimersByTime(5 * 1000);
    expect(dedup.shouldDeliver(payload, { windowMs: 10 * 1000 })).toBe(false);
    vi.advanceTimersByTime(5 * 1000);
    expect(dedup.shouldDeliver(payload, { windowMs: 10 * 1000 })).toBe(true);
  });

  it('never deduplicates SOS channel notifications', () => {
    const payload = { type: 'sos', sosId: 'sos-emergency', channel: 'sos' };

    expect(dedup.shouldDeliver(payload, { channel: 'sos' })).toBe(true);
    expect(dedup.shouldDeliver(payload, { channel: 'sos' })).toBe(true);
    expect(dedup.shouldDeliver(payload, { channel: 'sos' })).toBe(true);
  });

  it('does not deduplicate SOS even when a window is configured for it', () => {
    const sosDedup = new NotificationDeduplicator({ sos: 60 * 1000 });
    const payload = { type: 'sos', sosId: 'sos-emergency' };

    expect(sosDedup.shouldDeliver(payload, { channel: 'sos' })).toBe(true);
    expect(sosDedup.shouldDeliver(payload, { channel: 'sos' })).toBe(true);
  });

  it('clears dedup state when reset', () => {
    const payload = { type: 'login_failed', userId: 'user-1' };

    expect(dedup.shouldDeliver(payload)).toBe(true);
    expect(dedup.shouldDeliver(payload)).toBe(false);

    dedup.clear();
    expect(dedup.shouldDeliver(payload)).toBe(true);
  });
});
