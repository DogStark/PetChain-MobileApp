import CryptoJS from 'crypto-js';
import type { SQLiteDatabase } from 'expo-sqlite';

import { initializeLocalDatabase } from './localDB';
import { getMedicalRecords, MedicalRecordError, type MedicalRecord } from './medicalRecordService';
import { deriveKey } from '../utils/encryption';

/**
 * Local full-text search over medical records (Issue #1443).
 *
 * Storage model (no plaintext search terms or record bodies are written to SQLite):
 *  - `medical_record_fts` is an FTS5 table whose `body` column holds HMAC-SHA256 "blind
 *    tokens" of each word, keyed with a device-derived key. FTS5 ranks and matches these
 *    opaque tokens exactly as it would words.
 *  - `payload` holds the record JSON encrypted with AES under a device-derived key. It is
 *    only decrypted for the handful of hits shown to the user (excerpts, display).
 *  - `record_type` and `record_date` are stored in clear so the type and date filters can run in SQL.
 *
 * Trade-off: blind tokens are exact-word matches. Prefix matching ("vomit" → "vomiting") is not supported.
 */

const TABLE = 'medical_record_fts';
const INDEX_VERSION = 1; // bump when the searchable field list or tokenizer changes
const MAX_RESULTS = 100;
const EXCERPT_BEFORE = 40;
const EXCERPT_AFTER = 100;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// Fields that make up the searchable text: title, body, diagnosis codes, medications, vet.
const SEARCH_FIELDS = [
  'title',
  'treatmentName',
  'vaccineName',
  'diagnosis',
  'diagnosisCode',
  'diagnosisCodes',
  'medication',
  'medications',
  'medicationName',
  'notes',
  'veterinarian',
] as const;

export interface MedicalRecordSearchFilters {
  type?: MedicalRecord['type'];
  /** Inclusive lower bound, YYYY-MM-DD. */
  startDate?: string;
  /** Inclusive upper bound, YYYY-MM-DD. */
  endDate?: string;
}

export interface MedicalRecordSearchHit {
  record: MedicalRecord;
  /** FTS5 bm25 score; lower is more relevant. */
  score: number;
  /** Short window of the matching text. Highlight the query words within it. */
  excerpt: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Keys and primitives
// ─────────────────────────────────────────────────────────────────────────────

interface IndexKeys {
  blindKey: string;
  payloadKey: string;
}

let keysPromise: Promise<IndexKeys> | null = null;

function getKeys(): Promise<IndexKeys> {
  if (!keysPromise) {
    keysPromise = Promise.all([
      deriveKey('medical_record_search_blind'),
      deriveKey('medical_record_search_payload'),
    ])
      .then(([blindKey, payloadKey]) => ({ blindKey, payloadKey }))
      .catch((error) => {
        keysPromise = null;
        throw error;
      });
  }
  return keysPromise;
}

/** Splits text into lowercase letter/number runs (Unicode-aware). */
export function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function blindToken(blindKey: string, token: string): string {
  return CryptoJS.HmacSHA256(token, blindKey).toString(CryptoJS.enc.Hex);
}

function toText(value: unknown): string[] {
  if (typeof value === 'string') return value.trim() ? [value] : [];
  if (Array.isArray(value)) return value.flatMap(toText);
  if (value && typeof value === 'object' && typeof (value as { name?: unknown }).name === 'string') {
    return toText((value as { name: string }).name);
  }
  return [];
}

function searchableTexts(record: MedicalRecord): string[] {
  const fields = record as unknown as Record<string, unknown>;
  return SEARCH_FIELDS.flatMap((field) => toText(fields[field]));
}

function recordDateOf(record: MedicalRecord): string {
  const day = String(record.date ?? '').slice(0, 10);
  return ISO_DATE.test(day) ? day : '';
}

function fingerprintOf(blindKey: string, record: MedicalRecord): string {
  return CryptoJS.HmacSHA256(
    `v${INDEX_VERSION}::${JSON.stringify(record)}`,
    blindKey,
  ).toString(CryptoJS.enc.Hex);
}

function encryptPayload(record: MedicalRecord, payloadKey: string): string {
  return CryptoJS.AES.encrypt(JSON.stringify(record), payloadKey).toString();
}

function decryptPayload(payload: string, payloadKey: string): MedicalRecord | null {
  try {
    const json = CryptoJS.AES.decrypt(payload, payloadKey).toString(CryptoJS.enc.Utf8);
    return json ? (JSON.parse(json) as MedicalRecord) : null;
  } catch {
    return null;
  }
}

function buildExcerpt(record: MedicalRecord, terms: string[]): string {
  const texts = searchableTexts(record);
  for (const text of texts) {
    const lower = text.toLowerCase();
    const hit = terms
      .map((term) => lower.indexOf(term))
      .filter((idx) => idx >= 0)
      .sort((a, b) => a - b)[0];
    if (hit === undefined) continue;

    const start = Math.max(0, hit - EXCERPT_BEFORE);
    const end = Math.min(text.length, hit + EXCERPT_AFTER);
    return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
  }
  return texts[0] ?? '';
}

// ─────────────────────────────────────────────────────────────────────────────
// Index maintenance
// ─────────────────────────────────────────────────────────────────────────────

// Serializes index writes and reads so overlapping searches cannot open nested transactions.
let queue: Promise<unknown> = Promise.resolve();

function serialize<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

async function ensureTable(database: SQLiteDatabase): Promise<void> {
  await database.execAsync(
    `CREATE VIRTUAL TABLE IF NOT EXISTS ${TABLE} USING fts5(
      record_id UNINDEXED,
      pet_id UNINDEXED,
      record_type UNINDEXED,
      record_date UNINDEXED,
      fingerprint UNINDEXED,
      payload UNINDEXED,
      body,
      tokenize = 'unicode61'
    )`,
  );
}

/**
 * Brings the index for one pet in line with `records`. Only records whose fingerprint
 * changed are re-tokenized, so repeat searches over unchanged data do no token work.
 */
async function syncIndex(petId: string, records: MedicalRecord[]): Promise<void> {
  const database = await initializeLocalDatabase();
  await ensureTable(database);
  const { blindKey, payloadKey } = await getKeys();

  const existing = await database.getAllAsync<{ record_id: string; fingerprint: string }>(
    `SELECT record_id, fingerprint FROM ${TABLE} WHERE pet_id = ?`,
    [petId],
  );
  const known = new Map(existing.map((row) => [row.record_id, row.fingerprint]));

  const incomingIds = new Set<string>();
  const changed: Array<{ record: MedicalRecord; fingerprint: string }> = [];
  for (const record of records) {
    incomingIds.add(record.id);
    const fingerprint = fingerprintOf(blindKey, record);
    if (known.get(record.id) !== fingerprint) changed.push({ record, fingerprint });
  }
  const removedIds = [...known.keys()].filter((id) => !incomingIds.has(id));
  if (changed.length === 0 && removedIds.length === 0) return;

  const rows = changed.map(({ record, fingerprint }) => {
    const tokens = new Set<string>();
    for (const text of searchableTexts(record)) {
      for (const token of tokenize(text)) tokens.add(token);
    }
    return {
      id: record.id,
      type: record.type,
      date: recordDateOf(record),
      fingerprint,
      payload: encryptPayload(record, payloadKey),
      body: [...tokens].map((token) => blindToken(blindKey, token)).join(' '),
    };
  });

  await database.withTransactionAsync(async () => {
    for (const id of removedIds) {
      await database.runAsync(`DELETE FROM ${TABLE} WHERE pet_id = ? AND record_id = ?`, [
        petId,
        id,
      ]);
    }
    for (const row of rows) {
      await database.runAsync(`DELETE FROM ${TABLE} WHERE pet_id = ? AND record_id = ?`, [
        petId,
        row.id,
      ]);
      await database.runAsync(
        `INSERT INTO ${TABLE} (record_id, pet_id, record_type, record_date, fingerprint, payload, body)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [row.id, petId, row.type, row.date, row.fingerprint, row.payload, row.body],
      );
    }
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Query
// ─────────────────────────────────────────────────────────────────────────────

async function queryIndex(
  petId: string,
  terms: string[],
  filters: MedicalRecordSearchFilters,
): Promise<MedicalRecordSearchHit[]> {
  const database = await initializeLocalDatabase();
  await ensureTable(database);
  const { blindKey, payloadKey } = await getKeys();

  // Every query word must match (AND), mirroring multi-word search expectations.
  const match = terms.map((term) => `"${blindToken(blindKey, term)}"`).join(' AND ');
  const clauses = ['medical_record_fts MATCH ?', 'pet_id = ?'];
  const params: Array<string | number> = [match, petId];

  if (filters.type) {
    clauses.push('record_type = ?');
    params.push(filters.type);
  }
  const startDate = filters.startDate && ISO_DATE.test(filters.startDate) ? filters.startDate : '';
  const endDate = filters.endDate && ISO_DATE.test(filters.endDate) ? filters.endDate : '';
  if (startDate) {
    clauses.push('record_date >= ?');
    params.push(startDate);
  }
  if (endDate) {
    clauses.push('record_date <= ?');
    params.push(endDate);
  }

  const rows = await database.getAllAsync<{ payload: string; score: number }>(
    `SELECT payload, bm25(${TABLE}) AS score
       FROM ${TABLE}
      WHERE ${clauses.join(' AND ')}
      ORDER BY score
      LIMIT ?`,
    [...params, MAX_RESULTS],
  );

  const hits: MedicalRecordSearchHit[] = [];
  for (const row of rows) {
    const record = decryptPayload(row.payload, payloadKey);
    if (!record) continue;
    hits.push({ record, score: row.score, excerpt: buildExcerpt(record, terms) });
  }
  return hits;
}

/**
 * Searches a pet's medical records in the local encrypted index, ranked by relevance.
 *
 * Refreshes the index from the server when reachable. When offline, it searches the
 * last-synced local index.
 */
export async function searchIndexedMedicalRecords(
  petId: string,
  query: string,
  filters: MedicalRecordSearchFilters = {},
): Promise<MedicalRecordSearchHit[]> {
  if (!petId) throw new MedicalRecordError('Pet ID is required', 'INVALID_PET_ID');

  const terms = [...new Set(tokenize(query))];
  if (terms.length === 0) return [];

  try {
    const { data } = await getMedicalRecords(petId, { limit: 1000 });
    const records = data.data;
    await serialize(() => syncIndex(petId, records));
  } catch {
    // Offline or server error: fall through and search the existing local index.
  }

  return serialize(() => queryIndex(petId, terms, filters));
}
