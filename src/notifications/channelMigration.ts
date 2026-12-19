import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import {
  CURRENT_NOTIFICATION_CHANNELS,
  DEPRECATED_NOTIFICATION_CHANNELS,
  getChannelSuccessorId,
} from './channelRegistry';

const CHANNEL_MIGRATION_VERSION_KEY = '@notification_channel_migration_version';
export const CHANNEL_MIGRATION_VERSION = '2';

export type ChannelStorage = Pick<typeof AsyncStorage, 'getItem' | 'setItem'>;

export type ChannelNotificationsApi = {
  deleteNotificationChannelAsync: (channelId: string) => Promise<void>;
  setNotificationChannelAsync: (
    channelId: string,
    channel: Notifications.NotificationChannelInput,
  ) => Promise<string | null>;
};

export type NotificationChannelPreferenceRecord = Record<string, unknown>;

/**
 * Migrates notification preference objects that reference deprecated channel IDs.
 * Any string value equal to a deprecated channel id is replaced with its successor.
 * Also handles a nested `channels` map shape.
 */
export function migrateChannelPreferences<T extends NotificationChannelPreferenceRecord>(
  prefs: T,
): T {
  const next: NotificationChannelPreferenceRecord = { ...prefs };

  for (const [key, value] of Object.entries(next)) {
    if (typeof value === 'string') {
      const successor = getChannelSuccessorId(value);
      if (successor !== value) {
        next[key] = successor;
      }
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      next[key] = migrateChannelPreferences(value as NotificationChannelPreferenceRecord);
    }
  }

  return next as T;
}

async function migrateStoredPreferenceChannels(storage: ChannelStorage): Promise<void> {
  const keys = ['@notification_preferences', '@notification_channel_preferences'];

  for (const key of keys) {
    const raw = await storage.getItem(key);
    if (!raw) continue;

    try {
      const parsed = JSON.parse(raw) as NotificationChannelPreferenceRecord;
      const migrated = migrateChannelPreferences(parsed);
      if (JSON.stringify(migrated) !== raw) {
        await storage.setItem(key, JSON.stringify(migrated));
      }
    } catch {
      // Ignore malformed stored preferences; migration should not block startup.
    }
  }
}

export async function migrateNotificationChannels(options?: {
  storage?: ChannelStorage;
  notificationsApi?: ChannelNotificationsApi;
  platform?: string;
}): Promise<{ migrated: boolean; deleted: string[]; created: string[] }> {
  const platform = options?.platform ?? Platform.OS;
  if (platform !== 'android') {
    return { migrated: false, deleted: [], created: [] };
  }

  const storage = options?.storage ?? AsyncStorage;
  const notificationsApi = options?.notificationsApi ?? Notifications;

  const currentVersion = await storage.getItem(CHANNEL_MIGRATION_VERSION_KEY);
  if (currentVersion === CHANNEL_MIGRATION_VERSION) {
    return { migrated: false, deleted: [], created: [] };
  }

  const deleted: string[] = [];
  const created: string[] = [];

  for (const channel of DEPRECATED_NOTIFICATION_CHANNELS) {
    await notificationsApi.deleteNotificationChannelAsync(channel.id);
    deleted.push(channel.id);
  }

  for (const channel of CURRENT_NOTIFICATION_CHANNELS) {
    await notificationsApi.setNotificationChannelAsync(channel.id, {
      name: channel.name,
      description: channel.description,
      importance: channel.importance as Notifications.AndroidImportance,
      sound: channel.sound ?? undefined,
      enableVibrate: channel.enableVibrate,
    });
    created.push(channel.id);
  }

  await migrateStoredPreferenceChannels(storage);
  await storage.setItem(CHANNEL_MIGRATION_VERSION_KEY, CHANNEL_MIGRATION_VERSION);

  return { migrated: true, deleted, created };
}
