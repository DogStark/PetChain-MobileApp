export type IceConnectionStateLike =
  | 'new'
  | 'checking'
  | 'connected'
  | 'completed'
  | 'failed'
  | 'disconnected'
  | 'closed';

type RestartCapablePeerConnection = {
  restartIce?: () => void;
  // react-native-webrtc / browsers support restartIce; createOffer fallback kept for safety.
  createOffer?: (options?: Record<string, unknown>) => Promise<any>;
  setLocalDescription?: (desc: any) => Promise<void>;
};

export type IceRestartControllerOptions = {
  pc: RestartCapablePeerConnection;
  onReconnecting: (attempt: number) => void;
  onRecovered: () => void;
  onExhausted: () => void;
  sendOffer?: (offer: any) => void;
  delayMs?: number;
  maxAttempts?: number;
  schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clear?: (id: ReturnType<typeof setTimeout>) => void;
};

/**
 * Handles ICE restart with a delay and bounded retry attempts.
 * Extracted for deterministic unit testing of state transitions.
 */
export function createIceRestartController(options: IceRestartControllerOptions) {
  const delayMs = options.delayMs ?? 3000;
  const maxAttempts = options.maxAttempts ?? 3;
  const schedule = options.schedule ?? setTimeout;
  const clear = options.clear ?? clearTimeout;

  let attempts = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let ended = false;

  const cancelTimer = () => {
    if (timer) {
      clear(timer);
      timer = null;
    }
  };

  const restart = async () => {
    attempts += 1;
    options.onReconnecting(attempts);
    try {
      if (typeof options.pc.restartIce === 'function') {
        options.pc.restartIce();
      } else if (options.pc.createOffer && options.pc.setLocalDescription) {
        const offer = await options.pc.createOffer({ iceRestart: true });
        await options.pc.setLocalDescription(offer);
        options.sendOffer?.(offer);
      }
    } catch {
      // The next state transition / attempt will handle persistent failure.
    }
  };

  return {
    getAttempts: () => attempts,
    handleState(state: IceConnectionStateLike) {
      if (ended) return;

      if (state === 'connected' || state === 'completed') {
        attempts = 0;
        cancelTimer();
        options.onRecovered();
        return;
      }

      if (state === 'failed' || state === 'disconnected') {
        if (timer) return; // restart already scheduled
        if (attempts >= maxAttempts) {
          ended = true;
          options.onExhausted();
          return;
        }
        timer = schedule(() => {
          timer = null;
          if (ended) return;
          if (attempts >= maxAttempts) {
            ended = true;
            options.onExhausted();
            return;
          }
          void restart();
        }, delayMs);
      }

      if (state === 'closed') {
        cancelTimer();
      }
    },
    dispose() {
      ended = true;
      cancelTimer();
    },
  };
}
