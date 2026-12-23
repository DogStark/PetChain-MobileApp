import crypto from 'crypto';

import archiver from 'archiver';
import PDFDocument from 'pdfkit';

import { store } from '../server/store';
import { enqueue, getTokens } from './pushService';

export interface UserDataExport {
  user: unknown;
  pets: unknown[];
  records: unknown[];
  appointments: unknown[];
  medications: unknown[];
  notifications: unknown[];
  payments: unknown[];
  familySharing: unknown[];
  exportedAt: string;
}

export interface DataExportRequest {
  id: string;
  userId: string;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  requestedAt: string;
  completedAt?: string;
  downloadUrl?: string;
  expiresAt?: string;
  error?: string;
}

// In-memory export request queue (replace with database in production)
const exportRequests = new Map<string, DataExportRequest>();

// Generated ZIP archives keyed by request id (replace with object storage in production)
const exportArchives = new Map<string, Buffer>();

const EXPORT_SIGNING_SECRET =
  process.env.EXPORT_SIGNING_SECRET ?? process.env.JWT_SECRET ?? 'petchain-dev-export-secret';
const EXPORT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const LARGE_EXPORT_THRESHOLD = 100; // total related rows above which export is async

function signExportToken(requestId: string, expiresAt: string): string {
  return crypto
    .createHmac('sha256', EXPORT_SIGNING_SECRET)
    .update(`${requestId}:${expiresAt}`)
    .digest('hex');
}

function buildSignedDownloadUrl(requestId: string, expiresAt: string): string {
  const token = signExportToken(requestId, expiresAt);
  return `/api/users/export/${requestId}/download?expires=${encodeURIComponent(expiresAt)}&token=${token}`;
}

/**
 * Verify a signed download token for an export request.
 */
export function verifyExportToken(requestId: string, expiresAt: string, token: string): boolean {
  if (!expiresAt || !token) return false;
  if (new Date(expiresAt).getTime() < Date.now()) return false;
  const expected = signExportToken(requestId, expiresAt);
  const a = Buffer.from(expected);
  const b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Retrieve a generated export archive (undefined if missing or expired).
 */
export function getExportArchive(requestId: string): Buffer | undefined {
  const request = exportRequests.get(requestId);
  if (!request || request.status !== 'completed') return undefined;
  if (request.expiresAt && new Date(request.expiresAt).getTime() < Date.now()) return undefined;
  return exportArchives.get(requestId);
}

/**
 * Count the rows that would be included in a user's export.
 */
export function countExportRows(userId: string): number {
  const data = exportUserData(userId);
  return (
    data.pets.length +
    data.records.length +
    data.appointments.length +
    data.medications.length +
    data.notifications.length +
    data.payments.length +
    data.familySharing.length
  );
}

/**
 * Whether the user's export should be generated asynchronously.
 */
export function isLargeExport(userId: string): boolean {
  return countExportRows(userId) > LARGE_EXPORT_THRESHOLD;
}

const SENSITIVE_KEY_PATTERN =
  /(private.?key|seed|mnemonic|secret|jwt|token|refresh.?token|access.?token|card.?number|cvv|cvc|pan|payment.?card|card.?details|password|passwordHash)/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Removes secret/sensitive fields from an export payload.
 * This is intentionally defensive to satisfy GDPR export redaction requirements.
 */
export function redactSensitiveFields<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveFields(item)) as T;
  }

  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        continue;
      }
      out[key] = redactSensitiveFields(entry);
    }
    return out as T;
  }

  return value;
}

export function exportUserData(userId: string): UserDataExport {
  const user = store.users.get(userId);
  const pets = [...store.pets.values()].filter((p) => p.ownerId === userId);
  const petIds = new Set(pets.map((p) => p.id));

  const records = [...store.medicalRecords.values()].filter((r) => petIds.has(r.petId));
  const appointments = [...store.appointments.values()].filter((a) => petIds.has(a.petId));
  const medications = [...store.medications.values()].filter((m) => petIds.has(m.petId));
  const payments = [...store.payments.values()].filter((p) => p.userId === userId);
  const familySharing = [...store.familySharing.values()].filter(
    (f) => f.ownerId === userId || f.sharedWithUserId === userId,
  );
  const notifications = [...(store.notifications?.values?.() ?? [])].filter(
    (n: any) => n.userId === userId || (n.petId && petIds.has(n.petId)),
  );

  // Strip sensitive fields from user and all nested export data.
  const { passwordHash: _pw, ...safeUser } = (user ?? {}) as Record<string, unknown>;

  return redactSensitiveFields({
    user: safeUser,
    pets,
    records,
    appointments,
    medications,
    notifications,
    payments,
    familySharing,
    exportedAt: new Date().toISOString(),
  });
}

/**
 * Queue a data export request for async processing
 */
export function requestDataExport(userId: string, userEmail: string): DataExportRequest {
  const requestId = `export_${Date.now()}_${userId}`;
  const request: DataExportRequest = {
    id: requestId,
    userId,
    status: 'pending',
    requestedAt: new Date().toISOString(),
  };

  exportRequests.set(requestId, request);

  // Process async (in production, use a job queue like Bull or AWS SQS)
  void processDataExport(requestId, userEmail);

  return request;
}

/**
 * Get export request status
 */
export function getExportRequest(requestId: string): DataExportRequest | undefined {
  return exportRequests.get(requestId);
}

/**
 * Get all export requests for a user
 */
export function getUserExportRequests(userId: string): DataExportRequest[] {
  return [...exportRequests.values()]
    .filter((r) => r.userId === userId)
    .sort((a, b) => new Date(b.requestedAt).getTime() - new Date(a.requestedAt).getTime());
}

/**
 * Process data export: generate ZIP with JSON + PDF
 */
async function processDataExport(requestId: string, userEmail: string): Promise<void> {
  const request = exportRequests.get(requestId);
  if (!request) return;

  try {
    request.status = 'processing';
    exportRequests.set(requestId, request);

    const data = exportUserData(request.userId);

    // Generate PDF summary for each pet
    const pdfBuffers: Record<string, Buffer> = {};
    for (const pet of data.pets as Array<{ id: string; name: string }>) {
      pdfBuffers[pet.id] = await generatePetPDF(pet, data);
    }

    // Create ZIP archive (in production, upload to S3 or similar)
    const zipBuffer = await createZipArchive(data, pdfBuffers);
    exportArchives.set(requestId, zipBuffer);

    // In production: upload to S3 and get signed URL
    const expiresAt = new Date(Date.now() + EXPORT_TTL_MS).toISOString();
    const downloadUrl = buildSignedDownloadUrl(requestId, expiresAt);

    request.status = 'completed';
    request.completedAt = new Date().toISOString();
    request.downloadUrl = downloadUrl;
    request.expiresAt = expiresAt;
    exportRequests.set(requestId, request);

    // Send email notification (in production, use SendGrid, SES, etc.)
    await sendExportEmail(userEmail, downloadUrl, expiresAt);

    // Notify user in-app/push when export is ready (GDPR export delivery).
    try {
      const tokens = await getTokens(request.userId);
      await Promise.all(
        tokens.map((token) =>
          enqueue({
            jobId: `export-ready-${requestId}-${token}`,
            userId: request.userId,
            token,
            title: 'Your data export is ready',
            body: 'Your PetChain data export is ready to download. The link expires in 24 hours.',
            data: { type: 'data_export_ready', requestId, downloadUrl, expiresAt },
            topic: 'health_alerts',
          }),
        ),
      );
    } catch (err) {
      console.warn('[GDPR Export] Failed to send push notification', err);
    }
  } catch (error) {
    request.status = 'failed';
    request.error = error instanceof Error ? error.message : 'Unknown error';
    exportRequests.set(requestId, request);
  }
}

/**
 * Generate PDF summary for a pet
 */
async function generatePetPDF(
  pet: { id: string; name: string },
  data: UserDataExport,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const doc = new PDFDocument();

    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(20).text(`${pet.name} - Health Summary`, { align: 'center' });
    doc.moveDown();
    doc.fontSize(12).text(`Export Date: ${new Date().toLocaleDateString()}`);
    doc.moveDown();

    const petRecords = (
      data.records as Array<{ petId: string; type: string; notes?: string }>
    ).filter((r) => r.petId === pet.id);
    doc.fontSize(14).text('Medical Records', { underline: true });
    doc.fontSize(10);
    petRecords.forEach((r) => {
      doc.text(`- ${r.type}: ${r.notes || 'No notes'}`);
    });

    doc.end();
  });
}

/**
 * Create ZIP archive with JSON data and PDF summaries
 */
async function createZipArchive(
  data: UserDataExport,
  pdfBuffers: Record<string, Buffer>,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const archive = archiver('zip', { zlib: { level: 9 } });

    archive.on('data', (chunk) => chunks.push(chunk));
    archive.on('end', () => resolve(Buffer.concat(chunks)));
    archive.on('error', reject);

    // Add JSON data (machine-readable GDPR export files)
    archive.append(JSON.stringify(data.pets, null, 2), { name: 'pets.json' });
    archive.append(JSON.stringify(data.records, null, 2), { name: 'records.json' });
    archive.append(JSON.stringify(data.appointments, null, 2), { name: 'appointments.json' });
    archive.append(JSON.stringify(data.medications, null, 2), { name: 'medications.json' });
    archive.append(JSON.stringify(data.notifications, null, 2), { name: 'notifications.json' });
    archive.append(JSON.stringify(data, null, 2), { name: 'data.json' });

    // Add PDF summaries
    Object.entries(pdfBuffers).forEach(([petId, buffer]) => {
      const petName =
        (data.pets as Array<{ id: string; name: string }>).find((p) => p.id === petId)?.name ||
        petId;
      archive.append(buffer, { name: `${petName}_summary.pdf` });
    });

    archive.finalize();
  });
}

/**
 * Generate a ZIP export synchronously (used for small exports).
 */
export async function generateExportArchive(userId: string): Promise<Buffer> {
  const data = exportUserData(userId);
  const pdfBuffers: Record<string, Buffer> = {};
  for (const pet of data.pets as Array<{ id: string; name: string }>) {
    pdfBuffers[pet.id] = await generatePetPDF(pet, data);
  }
  return createZipArchive(data, pdfBuffers);
}

/**
 * Create a signed download URL for a completed export request.
 */
export function createSignedDownloadUrl(requestId: string): string | undefined {
  const request = exportRequests.get(requestId);
  if (!request || request.status !== 'completed' || !request.expiresAt) return undefined;
  return buildSignedDownloadUrl(requestId, request.expiresAt);
}

/**
 * Send email notification with download link
 */
async function sendExportEmail(
  email: string,
  downloadUrl: string,
  expiresAt: string,
): Promise<void> {
  // In production: use SendGrid, AWS SES, or similar
  console.log(`[GDPR Export] Email sent to ${email}`);
  console.log(`Download URL: ${downloadUrl}`);
  console.log(`Expires: ${expiresAt}`);
  // Mock implementation - replace with actual email service
}

export function eraseUserData(userId: string): void {
  // Hard-delete all PII
  store.users.delete(userId);

  const petIds: string[] = [];
  store.pets.forEach((p, id) => {
    if (p.ownerId === userId) petIds.push(id);
  });
  petIds.forEach((id) => store.pets.delete(id));

  store.medicalRecords.forEach((r, id) => {
    if (petIds.includes(r.petId)) store.medicalRecords.delete(id);
  });
  store.appointments.forEach((a, id) => {
    if (petIds.includes(a.petId)) store.appointments.delete(id);
  });
  store.medications.forEach((m, id) => {
    if (petIds.includes(m.petId)) store.medications.delete(id);
  });
}

// In-memory consent log (replace with DB in production)
interface ConsentEntry {
  userId: string;
  category: string;
  granted: boolean;
  createdAt: string;
}
const consentLog: ConsentEntry[] = [];

export function logConsent(userId: string, category: string, granted: boolean): void {
  consentLog.push({ userId, category, granted, createdAt: new Date().toISOString() });
}

export function getConsentHistory(userId: string): ConsentEntry[] {
  return consentLog.filter((e) => e.userId === userId);
}
