import api from './api';
import {
  NoteConcurrencyError,
  assertUpdatable,
  type SoapBody,
  type VersionVector,
} from './clinicalNoteConcurrency';
import { deleteSoapDraft, getSoapDraft, upsertSoapDraft, type SoapNoteDraft } from './localDB';

export type { SoapNoteDraft };

export type {
  ConflictResolutionChoice,
  ConflictResolutionLog,
  FieldConflict,
  SoapBody,
  SoapField,
  VersionVector,
} from './clinicalNoteConcurrency';
export {
  applyConflictResolution,
  buildConflictResolutionLog,
  incrementVersionVector,
  mergeVersionVectors,
} from './clinicalNoteConcurrency';

// ─── Types ────────────────────────────────────────────────────────────────────

/** Attachment as stored locally (includes a UI-only `id` for keying list items). */
export interface ClinicalNoteAttachment {
  id: string;
  type: 'measurement' | 'photo';
  label: string;
  value: string;
}

export interface ClinicalNoteAccessControl {
  role: 'owner' | 'vet' | 'clinic' | 'guest';
  entityId: string;
  permission: 'read' | 'comment' | 'edit';
}

/** Shape sent to POST /api/notes — no local `id` on attachments. */
export interface CreateNotePayload {
  vetId: string;
  petId: string;
  subjective: string;
  objective: string;
  assessment: string;
  plan: string;
  attachments: Omit<ClinicalNoteAttachment, 'id'>[];
  accessControls: ClinicalNoteAccessControl[];
}

export interface ClinicalNoteRecord {
  id: string;
  vetId: string;
  petId: string;
  subjective: string;
  objective: string;
  assessment: string;
  plan: string;
  attachments: Omit<ClinicalNoteAttachment, 'id'>[];
  accessControls: ClinicalNoteAccessControl[];
  stellar_tx_hash?: string | null;
  status: 'draft' | 'anchored';
  created_at: string;
  updated_at: string;
}

// ─── API ──────────────────────────────────────────────────────────────────────

/** POST /api/notes — creates and anchors a clinical note on Stellar. */
export async function createNote(payload: CreateNotePayload): Promise<ClinicalNoteRecord> {
  const response = await api.post<{ data: ClinicalNoteRecord }>('/notes', payload);
  return response.data.data;
}

type ServerNote = ClinicalNoteRecord & { version?: number };

export interface UpdateNotePayload extends CreateNotePayload {
  /** Version the editor started from. */
  baseVersion: number;
  /** The note body as it was when editing began — used to compute per-field conflicts. */
  previousBody?: SoapBody;
  /** Client-generated version vector tagging an offline edit (issue #1367). */
  versionVector?: VersionVector;
}

/**
 * PATCH /api/notes/:id — optimistic-concurrency update (issue #967).
 *
 * If the server has advanced past `baseVersion` it responds 409; we then raise a
 * {@link NoteConcurrencyError} (with per-field conflicts when the server echoes
 * the current note) so the UI can show a conflict-review step instead of
 * silently overwriting another clinician's edit.
 */
export async function updateNote(
  id: string,
  payload: UpdateNotePayload,
): Promise<ClinicalNoteRecord> {
  try {
    const response = await api.patch<{ data: ClinicalNoteRecord }>(`/notes/${id}`, payload, {
      headers: { 'If-Match': String(payload.baseVersion) },
    });
    return response.data.data;
  } catch (err) {
    const status = (err as { response?: { status?: number } })?.response?.status;
    if (status !== 409) throw err;

    const server = (err as { response?: { data?: { data?: ServerNote } } })?.response?.data?.data;
    const mine: SoapBody = {
      subjective: payload.subjective,
      objective: payload.objective,
      assessment: payload.assessment,
      plan: payload.plan,
    };
    const serverVersion = server?.version ?? payload.baseVersion + 1;

    if (server) {
      // Throws NoteConcurrencyError carrying per-field conflicts for the review UI.
      assertUpdatable(
        payload.baseVersion,
        {
          id,
          version: serverVersion,
          updatedAt: server.updated_at,
          updatedBy: server.vetId,
          subjective: server.subjective,
          objective: server.objective,
          assessment: server.assessment,
          plan: server.plan,
        },
        mine,
        payload.previousBody ?? mine,
      );
    }
    throw new NoteConcurrencyError(payload.baseVersion, serverVersion, []);
  }
}

// ─── Local draft helpers ──────────────────────────────────────────────────────

/** Persist a SOAP draft to encrypted local SQLite. */
export async function saveDraftLocally(draft: SoapNoteDraft): Promise<void> {
  await upsertSoapDraft({ ...draft, savedAt: new Date().toISOString() });
}

/** Load the draft for a given petId + vetId pair. */
export async function loadDraft(petId: string, vetId: string): Promise<SoapNoteDraft | null> {
  return getSoapDraft(petId, vetId);
}

/** Remove the local draft after submit or explicit discard. */
export async function clearDraft(petId: string, vetId: string): Promise<void> {
  await deleteSoapDraft(petId, vetId);
}

// ─── Conflict resolution logging (issue #1367) ───────────────────────────────

/**
 * POST /api/notes/:id/conflict-resolutions — records who resolved a save
 * conflict, which side won and the version vector of the accepted edit.
 */
export async function logConflictResolution(log: ConflictResolutionLog): Promise<void> {
  await api.post(`/notes/${log.noteId}/conflict-resolutions`, log);
}

// ─── Symptom observation journal (#1290) ─────────────────────────────────────

export interface SymptomJournalEntry {
  id: string;
  petId: string;
  appointmentId?: string;
  observedAt: string; // ISO
  severity: 1 | 2 | 3 | 4 | 5;
  symptomTags: string[];
  notes: string;
  photoUris: string[];
  createdAt: string;
}

export interface SymptomJournalInput {
  petId: string;
  appointmentId?: string;
  observedAt?: string;
  severity: number;
  symptomTags: string[];
  notes: string;
  photoUris?: string[];
}

const symptomJournalStore: SymptomJournalEntry[] = [];

function normalizeSeverity(value: number): 1 | 2 | 3 | 4 | 5 {
  const n = Math.round(value);
  if (n <= 1) return 1;
  if (n >= 5) return 5;
  return n as 2 | 3 | 4;
}

export async function createSymptomJournalEntry(
  input: SymptomJournalInput,
): Promise<SymptomJournalEntry> {
  const entry: SymptomJournalEntry = {
    id: `symptom-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    petId: input.petId,
    appointmentId: input.appointmentId?.trim() || undefined,
    observedAt: input.observedAt ?? new Date().toISOString(),
    severity: normalizeSeverity(input.severity),
    symptomTags: input.symptomTags.map((t) => t.trim()).filter(Boolean),
    notes: input.notes.trim(),
    photoUris: (input.photoUris ?? []).map((u) => u.trim()).filter(Boolean),
    createdAt: new Date().toISOString(),
  };

  try {
    const response = await api.post<{ data: SymptomJournalEntry }>('/symptom-journal', entry);
    const saved = response.data?.data ?? entry;
    symptomJournalStore.unshift(saved);
    return saved;
  } catch {
    // Local fallback keeps the journal usable offline.
    symptomJournalStore.unshift(entry);
    return entry;
  }
}

export async function getSymptomJournalEntries(petId: string): Promise<SymptomJournalEntry[]> {
  try {
    const response = await api.get<{ data: SymptomJournalEntry[] }>(`/symptom-journal`, {
      params: { petId },
    });
    const rows = response.data?.data;
    if (Array.isArray(rows)) return rows;
  } catch {
    // Fall back to local session entries.
  }
  return symptomJournalStore
    .filter((e) => e.petId === petId)
    .sort((a, b) => new Date(b.observedAt).getTime() - new Date(a.observedAt).getTime());
}

export function getSymptomTrendIndicator(
  entries: SymptomJournalEntry[],
): 'improving' | 'worsening' | 'stable' | 'insufficient_data' {
  if (entries.length < 2) return 'insufficient_data';
  const [latest, previous] = [...entries].sort(
    (a, b) => new Date(b.observedAt).getTime() - new Date(a.observedAt).getTime(),
  );
  if (latest.severity < previous.severity) return 'improving';
  if (latest.severity > previous.severity) return 'worsening';
  return 'stable';
}

/** Include symptom journal data in medical record exports. */
export async function getSymptomJournalForExport(petId: string): Promise<{
  entries: SymptomJournalEntry[];
  trend: ReturnType<typeof getSymptomTrendIndicator>;
}> {
  const entries = await getSymptomJournalEntries(petId);
  return { entries, trend: getSymptomTrendIndicator(entries) };
}
