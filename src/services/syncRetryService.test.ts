import { SyncRetryService } from './syncRetryService';

describe('SyncRetryService exponential backoff with full jitter', () => {
  const BASE_DELAY_MS = 1000;
  const MAX_DELAY_MS = 5 * 60 * 1000;

  let randomSpy: jest.SpyInstance;

  beforeEach(() => {
    randomSpy = jest.spyOn(Math, 'random');
  });

  afterEach(() => {
    randomSpy.mockRestore();
  });

  it('computes base * 2^attempt with full jitter', () => {
    const service = new SyncRetryService({ baseDelayMs: BASE_DELAY_MS, maxDelayMs: MAX_DELAY_MS });

    // With Math.random() === 1, full jitter yields the full exponential delay.
    randomSpy.mockReturnValue(1);
    expect(service.getRetryDelay(0)).toBe(BASE_DELAY_MS);
    expect(service.getRetryDelay(1)).toBe(BASE_DELAY_MS * 2);
    expect(service.getRetryDelay(2)).toBe(BASE_DELAY_MS * 4);
    expect(service.getRetryDelay(3)).toBe(BASE_DELAY_MS * 8);

    // With Math.random() === 0, full jitter yields 0.
    randomSpy.mockReturnValue(0);
    expect(service.getRetryDelay(0)).toBe(0);
    expect(service.getRetryDelay(3)).toBe(0);
  });

  it('keeps jittered delays within [0, base * 2^attempt]', () => {
    const service = new SyncRetryService({ baseDelayMs: BASE_DELAY_MS, maxDelayMs: MAX_DELAY_MS });

    randomSpy.mockReturnValue(0.5);
    for (let attempt = 0; attempt < 5; attempt++) {
      const expectedMax = BASE_DELAY_MS * Math.pow(2, attempt);
      const delay = service.getRetryDelay(attempt);
      expect(delay).toBeGreaterThanOrEqual(0);
      expect(delay).toBeLessThanOrEqual(expectedMax);
    }
  });

  it('caps the retry interval at 5 minutes', () => {
    const service = new SyncRetryService({ baseDelayMs: BASE_DELAY_MS, maxDelayMs: MAX_DELAY_MS });

    randomSpy.mockReturnValue(1);
    // 1000 * 2^20 far exceeds 5 minutes; must be capped.
    expect(service.getRetryDelay(20)).toBe(MAX_DELAY_MS);
    expect(service.getRetryDelay(30)).toBe(MAX_DELAY_MS);

    randomSpy.mockReturnValue(0.5);
    expect(service.getRetryDelay(20)).toBeLessThanOrEqual(MAX_DELAY_MS);
  });

  it('produces monotonically non-decreasing upper bounds across attempts', () => {
    const service = new SyncRetryService({ baseDelayMs: BASE_DELAY_MS, maxDelayMs: MAX_DELAY_MS });

    randomSpy.mockReturnValue(1);
    let previous = 0;
    for (let attempt = 0; attempt < 10; attempt++) {
      const delay = service.getRetryDelay(attempt);
      expect(delay).toBeGreaterThanOrEqual(previous);
      previous = delay;
    }
  });
});
