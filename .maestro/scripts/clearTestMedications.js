// Maestro teardown script: clears test medication data created by the
// medication-reminder E2E flow so repeated runs start from a clean state.
//
// Follows the same convention as clearEmergencyContacts.js: the script
// removes only records matching the test medication name prefix so real
// user data is never touched.

const TEST_MEDICATION_PREFIX = 'E2E_TEST_MED_';

function clearTestMedications() {
  const storage = typeof localStorage !== 'undefined' ? localStorage : null;
  if (!storage) {
    return { cleared: 0 };
  }

  let cleared = 0;
  const keysToRemove = [];

  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key) continue;

    if (key.startsWith('medication:') || key.startsWith('medications:')) {
      const value = storage.getItem(key) || '';
      if (value.includes(TEST_MEDICATION_PREFIX)) {
        keysToRemove.push(key);
      }
    }
  }

  keysToRemove.forEach((key) => {
    storage.removeItem(key);
    cleared += 1;
  });

  // Also clear any pending reminder notifications for test medications.
  const reminderKeys = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key) continue;
    if (key.startsWith('reminder:') || key.startsWith('notification:')) {
      const value = storage.getItem(key) || '';
      if (value.includes(TEST_MEDICATION_PREFIX)) {
        reminderKeys.push(key);
      }
    }
  }

  reminderKeys.forEach((key) => {
    storage.removeItem(key);
    cleared += 1;
  });

  return { cleared };
}

// Maestro executes the script body; invoke the teardown immediately.
clearTestMedications();
