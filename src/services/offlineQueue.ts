import { setItem, getItem } from './localDB';
import apiClient from './apiClient';
import { networkMonitor } from '../utils/networkMonitor';

export type OfflineMutationType =
  | 'appointment'
  | 'medicalRecord'
  | 'payment'
  | 'sos'
  | 'medication'
  | string;

export type OfflineMutationAction = 'create' | 'update' | 'delete' | string;

export interface OfflineMutation {
  id: string;
  type: OfflineMutationType;
  action: OfflineMutationAction;
  data: Record<string, unknown>;
  createdAt: number;
  attempts: number;
}

export interface OfflineQueueStatus {
  pendingCount: number;
  failedCount: number;
}

const QUEUE_STORAGE_KEY = '@offline_queue';
const DEAD_LETTER_STORAGE_KEY = '@offline_queue:dead-letter';

/** Default maximum number of entries retained in the offline queue. */
export const DEFAULT_MAX_QUEUE_SIZE = 500;

/** Entry types that must never be evicted when the queue is bounded. */
const PROTECTED_TYPES = new Set<string>(['sos', 'medication']);

let maxQueueSize = DEFAULT_MAX_QUEUE_SIZE;

/** Configure the maximum number of entries the offline queue may hold. */
export function setMaxQueueSize(size: number): void {
  if (Number.isFinite(size) && size > 0) {
    maxQueueSize = Math.floor(size);
  }
}

export function getMaxQueueSize(): number {
  return maxQueueSize;
}

function isProtected(mutation: OfflineMutation): boolean {
  return PROTECTED_TYPES.has(mutation.type);
}

/**
 * Enforce the configured maximum entry count by evicting the oldest
 * non-critical entries. SOS and medication entries are never evicted.
 */
export function boundQueue(queue: OfflineMutation[]): OfflineMutation[] {
  if (queue.length <= maxQueueSize) {
    return queue;
  }

  const result = [...queue];
  let excess = result.length - maxQueueSize;

  // Evict oldest non-critical entries first (queue is ordered oldest -> newest).
  for (let i = 0; i < result.length && excess > 0; ) {
    if (!isProtected(result[i])) {
      result.splice(i, 1);
      excess--;
    } else {
      i++;
    }
  }

  return result;
}

async function loadQueue(): Promise<OfflineMutation[]> {
  const raw = await getItem(QUEUE_STORAGE_KEY);
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OfflineMutation[]) : [];
  } catch {
    return [];
  }
}

async function saveQueue(queue: OfflineMutation[]): Promise<void> {
  await setItem(QUEUE_STORAGE_KEY, JSON.stringify(queue));
}

async function loadDeadLetter(): Promise<OfflineMutation[]> {
  const raw = await getItem(DEAD_LETTER_STORAGE_KEY);
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OfflineMutation[]) : [];
  } catch {
    return [];
  }
}

async function saveDeadLetter(queue: OfflineMutation[]): Promise<void> {
  await setItem(DEAD_LETTER_STORAGE_KEY, JSON.stringify(queue));
}

export const offlineQueue = {
  async enqueue(
    type: OfflineMutationType,
    action: OfflineMutationAction,
    data: Record<string, unknown>,
  ): Promise<OfflineMutation> {
    const queue = await loadQueue();
    const mutation: OfflineMutation = {
      id: `${type}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      type,
      action,
      data,
      createdAt: Date.now(),
      attempts: 0,
    };
    queue.push(mutation);
    await saveQueue(boundQueue(queue));
    return mutation;
  },

  async processQueue(): Promise<void> {
    const queue = await loadQueue();
    if (queue.length === 0) {
      return;
    }

    const online = await networkMonitor.isOnline();
    if (!online) {
      return;
    }

    const remaining: OfflineMutation[] = [];
    const deadLetter = await loadDeadLetter();

    for (const mutation of queue) {
      try {
        await apiClient.put(`/sync/${mutation.type}`, mutation.data);
      } catch {
        mutation.attempts += 1;
        if (mutation.attempts >= 5) {
          deadLetter.push(mutation);
        } else {
          remaining.push(mutation);
        }
      }
    }

    await saveQueue(boundQueue(remaining));
    if (deadLetter.length > 0) {
      await saveDeadLetter(deadLetter);
    }
  },

  async getStatus(): Promise<OfflineQueueStatus> {
    const queue = await loadQueue();
    const deadLetter = await loadDeadLetter();
    return {
      pendingCount: queue.length,
      failedCount: deadLetter.length,
    };
  },
};

export default offlineQueue;
