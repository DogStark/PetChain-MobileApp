import { createIceRestartController } from '../telemedicineReconnect';

describe('createIceRestartController', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const setup = (overrides: Partial<Parameters<typeof createIceRestartController>[0]> = {}) => {
    const pc = {
      restartIce: jest.fn(),
      createOffer: jest.fn().mockResolvedValue({ type: 'offer', sdp: 'x' }),
      setLocalDescription: jest.fn().mockResolvedValue(undefined),
    };
    const onReconnecting = jest.fn();
    const onRecovered = jest.fn();
    const onExhausted = jest.fn();
    const sendOffer = jest.fn();

    const controller = createIceRestartController({
      pc,
      onReconnecting,
      onRecovered,
      onExhausted,
      sendOffer,
      delayMs: 3000,
      maxAttempts: 3,
      ...overrides,
    });

    return { pc, onReconnecting, onRecovered, onExhausted, sendOffer, controller };
  };

  it('restarts ICE after 3 seconds on disconnected', async () => {
    const { pc, onReconnecting, controller } = setup();

    controller.handleState('disconnected');
    expect(onReconnecting).not.toHaveBeenCalled();
    expect(pc.restartIce).not.toHaveBeenCalled();

    jest.advanceTimersByTime(3000);
    await Promise.resolve();

    expect(onReconnecting).toHaveBeenCalledTimes(1);
    expect(onReconnecting).toHaveBeenCalledWith(1);
    expect(pc.restartIce).toHaveBeenCalledTimes(1);
  });

  it('restarts ICE after 3 seconds on failed', async () => {
    const { pc, onReconnecting, controller } = setup();

    controller.handleState('failed');
    jest.advanceTimersByTime(2999);
    expect(pc.restartIce).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1);
    await Promise.resolve();

    expect(onReconnecting).toHaveBeenCalledWith(1);
    expect(pc.restartIce).toHaveBeenCalledTimes(1);
  });

  it('ends session gracefully after 3 failed restart attempts', async () => {
    const { onReconnecting, onExhausted, controller } = setup();

    controller.handleState('disconnected'); // schedules attempt 1
    jest.advanceTimersByTime(3000);
    await Promise.resolve();
    expect(onReconnecting).toHaveBeenCalledTimes(1);

    controller.handleState('failed'); // schedules attempt 2
    jest.advanceTimersByTime(3000);
    await Promise.resolve();
    expect(onReconnecting).toHaveBeenCalledTimes(2);

    controller.handleState('failed'); // schedules attempt 3
    jest.advanceTimersByTime(3000);
    await Promise.resolve();
    expect(onReconnecting).toHaveBeenCalledTimes(3);

    // 4th failure exceeds max attempts -> graceful end
    controller.handleState('failed');
    expect(onExhausted).toHaveBeenCalledTimes(1);
  });

  it('clears reconnecting state when connection recovers', async () => {
    const { onRecovered, onReconnecting, controller } = setup();

    controller.handleState('disconnected');
    jest.advanceTimersByTime(3000);
    await Promise.resolve();
    expect(onReconnecting).toHaveBeenCalledTimes(1);

    controller.handleState('connected');
    expect(onRecovered).toHaveBeenCalledTimes(1);
  });

  it('does not schedule duplicate restarts while one is pending', () => {
    const { controller, onReconnecting } = setup();

    controller.handleState('disconnected');
    controller.handleState('disconnected');
    controller.handleState('failed');

    jest.advanceTimersByTime(3000);
    expect(onReconnecting).toHaveBeenCalledTimes(1);
  });
});
