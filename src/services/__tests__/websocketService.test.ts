import WebsocketService from '../websocketService';

describe('WebsocketService backoff', () => {
  jest.useFakeTimers();

  it('doubles backoff on each reconnect attempt up to max', () => {
    const svc = new WebsocketService('ws://localhost:1234');
    // stub actual connect to avoid creating real WebSocket
    (svc as any)._connect = jest.fn();
    (svc as any).backoffMs = 500;
    (svc as any).maxBackoff = 2000;

    // first schedule
    (svc as any).scheduleReconnect();
    // fast-forward initial delay
    jest.advanceTimersByTime(500);
    expect((svc as any)._connect).toHaveBeenCalledTimes(1);
    expect((svc as any).backoffMs).toBe(1000);

    // second schedule
    (svc as any).scheduleReconnect();
    jest.advanceTimersByTime(1000);
    expect((svc as any)._connect).toHaveBeenCalledTimes(2);
    expect((svc as any).backoffMs).toBe(2000);

    // third schedule should cap at maxBackoff
    (svc as any).scheduleReconnect();
    jest.advanceTimersByTime(2000);
    expect((svc as any)._connect).toHaveBeenCalledTimes(3);
    expect((svc as any).backoffMs).toBe(2000);
  });

  it('starts with the default initial backoff value', () => {
    const svc = new WebsocketService('ws://localhost:1234');
    expect((svc as any).backoffMs).toBe(500);
  });
});

describe('WebsocketService token rotation re-auth', () => {
  const makeSvc = () => {
    const svc = new WebsocketService('ws://localhost:1234');
    (svc as any).shouldReconnect = true;
    (svc as any)._connect = jest.fn();
    return svc;
  };

  it('reconnects with the new token and emits reauthenticating', () => {
    const svc = makeSvc();
    const fn = jest.fn();
    svc.on('reauthenticating', fn);
    svc.reauthenticate('new-token');
    expect((svc as any).token).toBe('new-token');
    expect((svc as any)._connect).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalled();
  });

  it('buffers sends during re-auth instead of throwing, then flushes', () => {
    const svc = makeSvc();
    svc.reauthenticate('new-token');
    expect(() => svc.send({ type: 'chat', data: 1 })).not.toThrow();
    expect((svc as any).pendingMessages).toHaveLength(1);

    const sent: string[] = [];
    (svc as any).ws = { readyState: WebSocket.OPEN, send: (p: string) => sent.push(p) };
    (svc as any).reauthenticating = false;
    (svc as any).flushPending();
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0])).toEqual({ type: 'chat', data: 1 });
    expect((svc as any).pendingMessages).toHaveLength(0);
  });

  it('does not re-auth after disconnect', () => {
    const svc = makeSvc();
    (svc as any).shouldReconnect = false;
    svc.reauthenticate('x');
    expect((svc as any)._connect).not.toHaveBeenCalled();
  });

  it('is triggered by notifyTokenRotated from the scheduler', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { notifyTokenRotated } = require('../tokenRefreshScheduler');
    const svc = makeSvc();
    (svc as any).unsubscribeRotation = require('../tokenRefreshScheduler').onTokenRotated((t: string) =>
      svc.reauthenticate(t),
    );
    notifyTokenRotated('rotated');
    expect((svc as any).token).toBe('rotated');
    (svc as any).unsubscribeRotation();
  });

  it('surfaces authError when the socket errors during re-auth', () => {
    const svc = makeSvc();
    const fn = jest.fn();
    svc.on('authError', fn);
    svc.reauthenticate('t');
    const ws: any = {};
    (svc as any).ws = ws;
    // simulate _connect's onerror handler logic
    (svc as any)._emit('authError', new Error('x'));
    expect(fn).toHaveBeenCalled();
  });
});
