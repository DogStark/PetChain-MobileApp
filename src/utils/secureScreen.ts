import * as ScreenCapture from 'expo-screen-capture';
import { useEffect } from 'react';

// Stack navigators keep the previous screen mounted, so more than one protected
// screen can be mounted at once. Capture is only re-allowed when the last one unmounts.
let activeSecureScreens = 0;

/**
 * Prevents screenshots and screen recording while the calling component is mounted.
 * Call it at the top of any screen component that displays sensitive data.
 *
 * Platform differences (expo-screen-capture):
 * - Android: sets FLAG_SECURE on the window. Screenshots and recordings come out
 *   black, and the app preview in the recents list is blanked.
 * - iOS: apps cannot block screenshots outright. The library instead covers the
 *   screen with a blur/overlay while capture is in progress or the app is inactive.
 *   Confirm the exact iOS behaviour against the installed expo-screen-capture version
 *   before relying on it for data that must never be captured.
 */
export function useSecureScreen(): void {
  useEffect(() => {
    activeSecureScreens += 1;
    void ScreenCapture.preventScreenCaptureAsync();
    return () => {
      activeSecureScreens -= 1;
      if (activeSecureScreens === 0) {
        void ScreenCapture.allowScreenCaptureAsync();
      }
    };
  }, []);
}
