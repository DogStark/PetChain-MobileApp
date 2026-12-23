import AsyncStorage from '@react-native-async-storage/async-storage';

export type WaitlistStatus = 'WAITING' | 'NOTIFIED' | 'ACCEPTED' | 'EXPIRED' | 'CANCELLED';

export interface WaitlistEntry {
  id: string;
  userId: string;
  vetId: string;
  petId: string;
  preferredDateStart: string;
  preferredDateEnd: string;
  status: WaitlistStatus;
  position: number;
  estimatedWaitMinutes: number;
  notifiedAt: string | null;
  acceptanceDeadline: string | null;
  appointmentId: string | null;
  createdAt: string;
  updatedAt: string;
}

const WAITLIST_KEY = '@waitlist_entries';
const AVG_SLOT_DURATION_MINUTES = 30;

async function readAll(): Promise<WaitlistEntry[]> {
  const raw = await AsyncStorage.getItem(WAITLIST_KEY);
  return raw ? (JSON.parse(raw) as WaitlistEntry[]) : [];
}

async function writeAll(entries: WaitlistEntry[]): Promise<void> {
  await AsyncStorage.setItem(WAITLIST_KEY, JSON.stringify(entries));
}

function recalculatePositions(entries: WaitlistEntry[], vetId: string): void {
  const queue = entries
    .filter((e) => e.vetId === vetId && e.status === 'WAITING')
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  queue.forEach((entry, idx) => {
    entry.position = idx + 1;
    entry.estimatedWaitMinutes = (idx + 1) * AVG_SLOT_DURATION_MINUTES;
    entry.updatedAt = new Date().toISOString();
  });
}

export async function joinWaitlist(input: {
  userId: string;
  vetId: string;
  petId: string;
  preferredDateStart: string;
  preferredDateEnd: string;
}): Promise<WaitlistEntry> {
  const entries = await readAll();
  const existing = entries.find(
    (e) =>
      e.userId === input.userId &&
      e.vetId === input.vetId &&
      (e.status === 'WAITING' || e.status === 'NOTIFIED'),
  );
  if (existing) return existing;

  const now = new Date().toISOString();
  const entry: WaitlistEntry = {
    id: `wl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    ...input,
    status: 'WAITING',
    position: 0,
    estimatedWaitMinutes: 0,
    notifiedAt: null,
    acceptanceDeadline: null,
    appointmentId: null,
    createdAt: now,
    updatedAt: now,
  };
  entries.push(entry);
  recalculatePositions(entries, input.vetId);
  await writeAll(entries);
  return entries.find((e) => e.id === entry.id)!;
}

export async function getMyWaitlistEntries(userId: string): Promise<WaitlistEntry[]> {
  const entries = await readAll();
  return entries
    .filter((e) => e.userId === userId && (e.status === 'WAITING' || e.status === 'NOTIFIED'))
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
}

export async function leaveWaitlist(entryId: string): Promise<void> {
  const entries = await readAll();
  const entry = entries.find((e) => e.id === entryId);
  if (!entry) return;
  const vetId = entry.vetId;
  entry.status = 'CANCELLED';
  entry.updatedAt = new Date().toISOString();
  recalculatePositions(entries, vetId);
  await writeAll(entries);
}
