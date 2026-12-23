import {
  CURRENT_NOTIFICATION_CHANNELS,
  DEPRECATED_NOTIFICATION_CHANNELS,
} from '../channelRegistry';
import {
  CHANNEL_MIGRATION_VERSION,
  migrateChannelPreferences,
  migrateNotificationChannels,
} from '../channelMigration';

describe('notification channel migration (v1 -> v2)', () => {
  const createStorage = (seed: Record<string, string> = {}) => {
    const map = new Map<string, string>(Object.entries(seed));
    return {
      getItem: jest.fn(async (key: string) => map.get(key) ?? null),
      setItem: jest.fn(async (key: string, value: string) => {
        map.set(key, value);
      }),
      dump: () => Object.fromEntries(map.entries()),
    };
  };

  it('deletes deprecated v1 channels, creates v2 successors, and migrates preferences', async () => {
    const storage = createStorage({
      '@notification_preferences': JSON.stringify({
        medicationReminders: true,
        channelId: 'reminders',
        channels: { alerts: 'alerts', general: 'general' },
      }),
      '@notification_channel_preferences': JSON.stringify({
        defaultChannelId: 'general',
        marketingChannelId: 'general',
      }),
    });

    const notificationsApi = {
      deleteNotificationChannelAsync: jest.fn(async () => {}),
      setNotificationChannelAsync: jest.fn(async () => 'ok'),
    };

    const result = await migrateNotificationChannels({
      storage,
      notificationsApi,
      platform: 'android',
    });

    expect(result.migrated).toBe(true);
    expect(notificationsApi.deleteNotificationChannelAsync.mock.calls.map((c) => c[0])).toEqual(
      DEPRECATED_NOTIFICATION_CHANNELS.map((c) => c.id),
    );
    expect(notificationsApi.setNotificationChannelAsync.mock.calls.map((c) => c[0])).toEqual(
      CURRENT_NOTIFICATION_CHANNELS.map((c) => c.id),
    );

    const migratedPrefs = JSON.parse(storage.dump()['@notification_preferences']);
    expect(migratedPrefs.channelId).toBe('reminders_v2');
    expect(migratedPrefs.channels.alerts).toBe('alerts_v2');
    expect(migratedPrefs.channels.general).toBe('general_v2');

    const migratedChannelPrefs = JSON.parse(storage.dump()['@notification_channel_preferences']);
    expect(migratedChannelPrefs.defaultChannelId).toBe('general_v2');
    expect(migratedChannelPrefs.marketingChannelId).toBe('general_v2');

    expect(storage.dump()['@notification_channel_migration_version']).toBe(
      CHANNEL_MIGRATION_VERSION,
    );
  });

  it('does not rerun when migration version is current', async () => {
    const storage = createStorage({
      '@notification_channel_migration_version': CHANNEL_MIGRATION_VERSION,
    });
    const notificationsApi = {
      deleteNotificationChannelAsync: jest.fn(async () => {}),
      setNotificationChannelAsync: jest.fn(async () => 'ok'),
    };

    const result = await migrateNotificationChannels({
      storage,
      notificationsApi,
      platform: 'android',
    });

    expect(result.migrated).toBe(false);
    expect(notificationsApi.deleteNotificationChannelAsync).not.toHaveBeenCalled();
    expect(notificationsApi.setNotificationChannelAsync).not.toHaveBeenCalled();
  });

  it('maps deprecated channel ids to versioned successors', () => {
    expect(
      migrateChannelPreferences({ channelId: 'alerts', nested: { channelId: 'reminders' } }),
    ).toEqual({
      channelId: 'alerts_v2',
      nested: { channelId: 'reminders_v2' },
    });
  });
});
