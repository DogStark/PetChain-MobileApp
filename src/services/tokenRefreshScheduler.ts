/**
 * Token Refresh Scheduler
 *
 * Responsible for triggering a token refresh when a session is extended.
 * Decoupled from session lifecycle so it can be tested in isolation.
 */

/**
 * Attempt to refresh the auth token by dynamically importing authService.
 * Non-fatal: refresh failures are swallowed so the caller's session
 * extension logic is not disrupted.
 */
export async function scheduleTokenRefresh(): Promise<void> {
  try {
    const { refreshToken } = await import('./authService');
    const newToken = await refreshToken();
    if (typeof newToken === 'string' && newToken) notifyTokenRotated(newToken);
  } catch {
    // Non-fatal — session extension failure must not crash the app.
  }
}

type TokenRotationListener = (newToken: string) => void;
const rotationListeners = new Set<TokenRotationListener>();

/** Subscribe to token rotations (e.g. WebSocket re-auth). Returns an unsubscribe function. */
export function onTokenRotated(listener: TokenRotationListener): () => void {
  rotationListeners.add(listener);
  return () => rotationListeners.delete(listener);
}

/** Notify subscribers that a new access token was issued. Listener errors are isolated. */
export function notifyTokenRotated(newToken: string): void {
  rotationListeners.forEach((fn) => {
    try {
      fn(newToken);
    } catch {
      // A failing subscriber must not break token refresh.
    }
  });
}
