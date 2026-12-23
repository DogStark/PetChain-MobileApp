export type NotificationChannelDefinition = {
  id: string;
  name: string;
  description: string;
  importance: number;
  version: number;
  /** When set, this channel replaces a deprecated channel id. */
  replaces?: string;
  /** Deprecated channels are removed during migration and hidden from UI. */
  deprecated?: boolean;
  sound?: string | null;
  enableVibrate?: boolean;
};

/**
 * Registry of Android notification channels.
 *
 * Android channels are immutable for users once created; when behavior changes
 * we ship a new versioned channel id and migrate preferences to its successor.
 */
export const NOTIFICATION_CHANNEL_REGISTRY: NotificationChannelDefinition[] = [
  // v1 (deprecated) - kept for migration mapping only.
  {
    id: 'general',
    name: 'General',
    description: 'General notifications',
    importance: 3,
    version: 1,
    deprecated: true,
  },
  {
    id: 'reminders',
    name: 'Reminders',
    description: 'Medication and appointment reminders',
    importance: 4,
    version: 1,
    deprecated: true,
  },
  {
    id: 'alerts',
    name: 'Alerts',
    description: 'Health and safety alerts',
    importance: 4,
    version: 1,
    deprecated: true,
  },

  // v2 (current)
  {
    id: 'general_v2',
    name: 'General Updates',
    description: 'General app updates and activity.',
    importance: 3,
    version: 2,
    replaces: 'general',
    sound: 'default',
    enableVibrate: true,
  },
  {
    id: 'reminders_v2',
    name: 'Care Reminders',
    description: 'Medication, appointment, and vaccination reminders.',
    importance: 4,
    version: 2,
    replaces: 'reminders',
    sound: 'default',
    enableVibrate: true,
  },
  {
    id: 'alerts_v2',
    name: 'Health & Safety Alerts',
    description: 'Urgent health, safety, and SOS alerts.',
    importance: 5,
    version: 2,
    replaces: 'alerts',
    sound: 'default',
    enableVibrate: true,
  },
];

export const CURRENT_NOTIFICATION_CHANNELS = NOTIFICATION_CHANNEL_REGISTRY.filter(
  (channel) => !channel.deprecated,
);

export const DEPRECATED_NOTIFICATION_CHANNELS = NOTIFICATION_CHANNEL_REGISTRY.filter(
  (channel) => channel.deprecated === true,
);

export function getChannelSuccessorId(channelId: string): string {
  const successor = CURRENT_NOTIFICATION_CHANNELS.find((channel) => channel.replaces === channelId);
  return successor?.id ?? channelId;
}

export function getCurrentChannelIds(): string[] {
  return CURRENT_NOTIFICATION_CHANNELS.map((channel) => channel.id);
}
