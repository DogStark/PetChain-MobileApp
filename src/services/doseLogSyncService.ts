import AsyncStorage from '@react-native-async-storage/async-storage';

import apiClient from './apiClient';
import type { DoseLog } from './medicationService';

export type DoseLogConflictResolution = 'keep_local' | 'keep_remote';

export interface DoseLogSyncRecord {
  idempotencyKey: string;
  medicationId: string;
  petId: string;
  scheduledFor: string;
  takenAt: string;
  state: DoseLog['state'];
  deviceId: string;
  notes?: string;
}

export interface DoseLogConflict {
  id: string;
  medicationId: string;
  petId: string;
  scheduledFor: string;
  idempotencyKey: string;
  local: DoseLogSyncRecord;
  remote: DoseLogSyncRecord;
  status: 'open' | 'resolved';
  resolution?: DoseLogConflictResolution;
  resolvedAt?: string;
  resolvedByDeviceId?: string;
}

const QUEUE_KEY = '@petchain/dose-log-sync-queue';
const CONFLICTS_KEY = '@petchain/dose-log-sync-conflicts';
const DEVICE_ID_KEY = '@petchain/device-id';

async function getDeviceId(): Promise<string> {
  const existing = await AsyncStorage.getItem(DEVICE_ID_KEY);
  if (existing) return existing;
  const id = `device-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  await AsyncStorage.setItem(DEVICE_ID_KEY, id);
  return id;
}

export async function getQueuedDoseLogs(): Promise<DoseLogSyncRecord[]> {
  const raw = await AsyncStorage.getItem(QUEUE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as DoseLogSyncRecord[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveQueue(queue: DoseLogSyncRecord[]): Promise<void> {
  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
}

export async function getDoseLogConflicts(): Promise<DoseLogConflict[]> {
  const raw = await AsyncStorage.getItem(CONFLICTS_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as DoseLogConflict[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveConflicts(conflicts: DoseLogConflict[]): Promise<void> {
  await AsyncStorage.setItem(CONFLICTS_KEY, JSON.stringify(conflicts));
}

export function createDoseLogSyncRecord(
  log: DoseLog & { petId: string },
  deviceId: string,
): DoseLogSyncRecord {
  const idempotencyKey = log.scheduledDoseId || `dose:${log.medicationId}:${log.scheduledFor}`;
  return {
    idempotencyKey,
    medicationId: log.medicationId,
    petId: log.petId,
    scheduledFor: log.scheduledFor,
    takenAt: log.takenAt,
    state: log.state,
    deviceId,
    notes: log.notes,
  };
}

/** Queue an offline dose write with a client-generated idempotency key. */
export async function queueDoseLogForSync(log: DoseLog & { petId: string }): Promise<DoseLogSyncRecord> {
  const deviceId = await getDeviceId();
  const record = createDoseLogSyncRecord(log, deviceId);
  const queue = await getQueuedDoseLogs();
  if (!queue.some((item) => item.idempotencyKey === record.idempotencyKey)) {
    queue.push(record);
    await saveQueue(queue);
  }
  return record;
}

export interface FlushDoseLogQueueResult {
  flushed: number;
  duplicates: number;
  conflicts: DoseLogConflict[];
  remaining: number;
}

/**
 * Flush queued dose logs to the server. Deduplication happens server-side by
 * idempotency key. Conflicts are stored locally for user resolution.
 */
export async function flushDoseLogQueue(): Promise<FlushDoseLogQueueResult> {
  const queue = await getQueuedDoseLogs();
  if (queue.length === 0) {
    return { flushed: 0, duplicates: 0, conflicts: await getDoseLogConflicts(), remaining: 0 };
  }

  const response = await apiClient.post('/medications/dose-logs/sync', { doseLogs: queue });
  const results = (response.data?.data?.results ?? []) as Array<{
    idempotencyKey: string;
    status: 'duplicate' | 'created' | 'conflict';
    conflict?: DoseLogConflict;
  }>;

  const conflicts = await getDoseLogConflicts();
  const resolvedKeys = new Set<string>();
  let duplicates = 0;

  for (const result of results) {
    if (result.status === 'created' || result.status === 'duplicate') {
      resolvedKeys.add(result.idempotencyKey);
      if (result.status === 'duplicate') duplicates += 1;
    }
    if (result.status === 'conflict' && result.conflict) {
      resolvedKeys.add(result.idempotencyKey); // queued item was accepted; conflict needs user resolution
      const idx = conflicts.findIndex((c) => c.id === result.conflict!.id);
      if (idx >= 0) conflicts[idx] = result.conflict;
      else conflicts.push(result.conflict);
    }
  }

  const remainingQueue = queue.filter((item) => !resolvedKeys.has(item.idempotencyKey));
  await saveQueue(remainingQueue);
  await saveConflicts(conflicts.filter((c) => c.status === 'open'));

  return {
    flushed: results.filter((r) => r.status === 'created').length,
    duplicates,
    conflicts: conflicts.filter((c) => c.status === 'open'),
    remaining: remainingQueue.length,
  };
}

export async function resolveDoseLogConflict(
  conflictId: string,
  resolution: DoseLogConflictResolution,
): Promise<DoseLogConflict> {
  const deviceId = await getDeviceId();
  const response = await apiClient.post(`/medications/dose-logs/conflicts/${conflictId}/resolve`, {
    resolution,
    deviceId,
  });
  const resolved = (response.data?.data ?? response.data) as DoseLogConflict;

  const conflicts = await getDoseLogConflicts();
  const next = conflicts.filter((c) => c.id !== conflictId);
  await saveConflicts(next);
  return resolved;
}
