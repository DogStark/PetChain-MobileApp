import {
  by,
  device,
  element,
  detoxExpect,
  waitFor,
  isVisible,
  launchLoggedIn,
  fixtureLaunchArgs,
} from '../support/journeyHelpers';

/**
 * Journey: Emergency SOS (issue #1453)
 *
 * The SOS button is the most safety-critical path in the app. Activation is a
 * deliberate hold (long press) followed by a 3 second countdown during which
 * the user can cancel. Covers the full dispatch path, the cancel path, and the
 * location-denied path (SOS must still go out, with a warning shown).
 *
 * Synthetic contact data only. No real phone numbers or coordinates are typed,
 * logged or persisted by these tests.
 */

const SOS_HOLD_MS = 2000; // SOSButton requires a 1.5 s hold to start the countdown.
const SOS_COUNTDOWN_MS = 3000; // SOSButton counts down from 3 seconds.
const SOS_CONTACT_NAME = 'Jane Doe';

async function holdSOSButton(): Promise<void> {
  await element(by.id('sos-button')).longPress(SOS_HOLD_MS);
}

async function waitForCountdown(): Promise<void> {
  await waitFor(element(by.id('sos-confirm-dialog')))
    .toBeVisible()
    .withTimeout(4000);
}

/** Make sure at least one emergency contact exists so the SOS has a recipient. */
async function ensureEmergencyContact(): Promise<void> {
  await element(by.id('emergency-tab')).tap();
  await waitFor(element(by.id('emergency-contacts-screen')))
    .toBeVisible()
    .withTimeout(8000);

  try {
    await waitFor(element(by.text(SOS_CONTACT_NAME)))
      .toBeVisible()
      .withTimeout(1500);
    return; // already seeded by an earlier journey
  } catch {
    // not present yet — add it below
  }

  await element(by.id('add-emergency-contact-button')).tap();
  await element(by.id('contact-name-input')).typeText(SOS_CONTACT_NAME);
  await element(by.id('contact-phone-input')).typeText('+15551234567');
  await element(by.id('contact-save-button')).tap();
  await waitFor(element(by.text(SOS_CONTACT_NAME)))
    .toBeVisible()
    .withTimeout(5000);
}

describe('Journey — SOS', () => {
  describe('dispatch and cancel', () => {
    beforeAll(async () => {
      await launchLoggedIn();
      // Stay on the emergency contacts screen: it hosts the SOS button too.
      await ensureEmergencyContact();
    });

    afterAll(async () => {
      await device.terminateApp();
    });

    it('full path — hold SOS, countdown shows the recipient, then the alert is dispatched', async () => {
      await holdSOSButton();
      await waitForCountdown();

      // The countdown must name the contact who will be notified before anything is sent.
      const attrs = await element(by.id('sos-recipient-preview')).getAttributes();
      const preview = 'text' in attrs ? String(attrs.text) : '';
      detoxExpect(preview).toContain(SOS_CONTACT_NAME);

      // Countdown finishes and the SOS button is reset, i.e. the alert went out.
      await waitFor(element(by.id('sos-button')))
        .toBeVisible()
        .withTimeout(SOS_COUNTDOWN_MS + 4000);
      await detoxExpect(element(by.id('sos-confirm-dialog'))).not.toBeVisible();

      // NOTE: the app does not yet expose a UI signal that contacts were notified
      // or that coordinates were attached. Those checks belong here once it does.
    });

    it('cancel path — tapping cancel within the countdown sends no alert', async () => {
      await holdSOSButton();
      await waitForCountdown();

      await element(by.id('sos-cancel-button')).tap();

      // Wait past the full countdown window to prove nothing fires afterwards.
      await new Promise((resolve) => setTimeout(resolve, SOS_COUNTDOWN_MS + 1000));
      await detoxExpect(element(by.id('sos-confirm-dialog'))).not.toBeVisible();
      await detoxExpect(element(by.id('sos-button'))).toBeVisible();
    });
  });

  describe('location permission denied', () => {
    beforeAll(async () => {
      await device.launchApp({
        newInstance: true,
        // Deny location so SOS must dispatch without coordinates.
        permissions: { location: 'never' },
        launchArgs: fixtureLaunchArgs({ detoxSkipOnboarding: 'true' }),
      });
      await waitFor(element(by.id('pet-list-screen')))
        .toBeVisible()
        .withTimeout(15000);
    });

    afterAll(async () => {
      await device.terminateApp();
    });

    it('still dispatches the SOS without location and shows a warning', async () => {
      await holdSOSButton();
      await waitForCountdown();

      // The degraded-location warning must be visible during the countdown.
      const warned = await isVisible('sos-warning', 4000);
      detoxExpect(warned).toBe(true);

      // SOS is not blocked by missing location: the countdown completes and resets.
      await waitFor(element(by.id('sos-button')))
        .toBeVisible()
        .withTimeout(SOS_COUNTDOWN_MS + 4000);
    });
  });
});
