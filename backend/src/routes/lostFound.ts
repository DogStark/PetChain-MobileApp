import { randomUUID } from 'crypto';

import express from 'express';

import { authenticateJWT, type AuthenticatedRequest } from '../../middleware/auth';
import { ok, sendError } from '../../server/response';
import {
  findNearbyMatches,
  isFoundReportExpired,
  type LostFoundLocation,
  type LostFoundReport,
} from '../../services/matchingService';
import { sendNotification } from '../../services/notificationTemplateService';

const router = express.Router();
router.use(authenticateJWT);

const REPORT_EXPIRY_DAYS = 90;
const REPORT_REMINDER_DAYS = 80;
const DEFAULT_ALERT_RADIUS_KM = 5;
const USER_LOCATION_STALE_MS = 24 * 60 * 60 * 1000;
/** Accuracy in meters above which a sighting is considered low-confidence. */
const LAWQ_CONFIDENCE_ACCURACY_METERS = 500;
/** Sightings older than this are considered stale. */
const STALE_SIGHTING_MS = 7 * 24 * 60 * 60 * 1000;

interface StoredLostFoundReport extends LostFoundReport {
  ownerId: string;
  expiresAt?: string;
  /** ISO timestamp of when the location was recorded on the device. */
  locationTimestamp?: string;
  /** Reported GPS accuracy in meters. */
  accuracy?: number;
  /** Users who responded to this report (e.g. reported a sighting). */
  responderIds?: string[];
  /** Whether the 80-day expiry reminder has been sent to the owner. */
  reminderSent?: boolean;
  /** Whether the report has been closed (pet marked as found). */
  closed?: boolean;
}

interface StoredUserLocation extends LostFoundLocation {
  updatedAt: string;
  accuracy?: number;
}

const reports = new Map<string, StoredLostFoundReport>();
const userLocations = new Map<string, StoredUserLocation>();

function cleanupExpiredReports(): void {
  const now = Date.now();
  for (const [id, report] of reports.entries()) {
    if (report.expiresAt && Date.parse(report.expiresAt) < now) {
      reports.delete(id);
    }
  }
}

function normalizeReportType(value: unknown): 'lost' | 'found' | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.toLowerCase().trim();
  return normalized === 'lost' || normalized === 'found' ? normalized : undefined;
}

function parseLocation(value: unknown): LostFoundLocation | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const payload = value as { latitude?: unknown; longitude?: unknown };
  const latitude =
    typeof payload.latitude === 'number' ? payload.latitude : Number(payload.latitude);
  const longitude =
    typeof payload.longitude === 'number' ? payload.longitude : Number(payload.longitude);
  if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
    return { latitude, longitude };
  }
  return undefined;
}

/** Parse an optional non-negative numeric accuracy value (meters). */
function parseAccuracy(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) return undefined;
  return num;
}

/** Parse an optional ISO timestamp, rejecting invalid or future values. */
function parseTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return undefined;
  // Tolerate small clock skew (5 minutes) but reject clearly future timestamps.
  if (parsed > Date.now() + 5 * 60 * 1000) return undefined;
  return new Date(parsed).toISOString();
}

function isStaleSighting(report: StoredLostFoundReport): boolean {
  const reference = report.locationTimestamp ?? report.createdAt;
  const parsed = Date.parse(reference);
  if (!Number.isFinite(parsed)) return true;
  return Date.now() - parsed > STALE_SIGHTING_MS;
}

function isLowConfidence(report: StoredLostFoundReport): boolean {
  return typeof report.accuracy === 'number' && report.accuracy > LAWQ_CONFIDENCE_ACCURACY_METERS;
}

function reportResponse(report: StoredLostFoundReport) {
  const stale = isStaleSighting(report);
  const lowConfidence = isLowConfidence(report);
  return {
    id: report.id,
    type: report.type,
    title: report.title,
    description: report.description,
    species: report.species,
    breed: report.breed,
    photoUrl: report.photoUrl,
    location: report.location,
    // Accuracy and timestamp are surfaced so the mobile map can render confidence.
    accuracy: report.accuracy,
    locationTimestamp: report.locationTimestamp ?? report.createdAt,
    stale,
    lowConfidence,
    ownerId: report.ownerId,
    createdAt: report.createdAt,
    updatedAt: report.updatedAt,
    expiresAt: report.expiresAt,
    closed: report.closed ?? false,
  };
}

async function broadcastLostReport(report: StoredLostFoundReport, radiusKm: number): Promise<void> {
  const now = Date.now();
  const nearbyUsers = [...userLocations.entries()]
    .filter(([userId, location]) => {
      if (userId === report.ownerId) return false;
      if (now - Date.parse(location.updatedAt) > USER_LOCATION_STALE_MS) return false;
      const latDelta = location.latitude - report.location.latitude;
      const lonDelta = location.longitude - report.location.longitude;
      const approxkm = Math.sqrt(latDelta * latDelta + lonDelta * lonDelta) * 111;
      return approxkm <= radiusKm;
    })
    .map(([userId]) => userId);

  await Promise.all(
    nearbyUsers.map((userId) =>
      sendNotification(
        userId,
        'lost_pet_alert',
        { reportId: report.id },
        {
          topic: 'sos_notifications',
          data: { reportId: report.id, route: 'LostFound' },
        },
      ),
    ),
  );
}

/**
 * Send the 80-day expiry reminder to owners of active reports that are about to
 * expire, and expire reports that have passed their 90-day window.
 */
async function processReportLifecycle(): Promise<void> {
  const now = Date.now();
  const reminderThreshold = REPORT_REMINDER_DAYS * 24 * 60 * 60 * 1000;
  const expiryThreshold = REPORT_EXPIRY_DAYS * 24 * 60 * 60 * 1000;

  for (const [id, report] of reports.entries()) {
    if (report.closed) continue;
    const created = Date.parse(report.createdAt);
    if (!Number.isFinite(created)) continue;
    const age = now - created;

    if (age >= expiryThreshold) {
      reports.delete(id);
      continue;
    }

    if (age >= reminderThreshold && !report.reminderSent) {
      report.reminderSent = true;
      await sendNotification(
        report.ownerId,
        'lost_pet_expiry_reminder',
        { reportId: report.id, daysRemaining: REPORT_EXPIRY_DAYS - REPORT_REMINDER_DAYS },
        {
          topic: 'sos_notifications',
          data: { reportId: report.id, route: 'LostFound' },
        },
      );
    }
  }
}

router.get('/reports', async (req, res) => {
  await processReportLifecycle();
  cleanupExpiredReports();

  const type = normalizeReportType(req.query.type) ?? 'lost';
  const species =
    typeof req.query.species === 'string' ? req.query.species.trim().toLowerCase() : undefined;
  const breed =
    typeof req.query.breed === 'string' ? req.query.breed.trim().toLowerCase() : undefined;
  const radiusKm = Number(req.query.radiusKm) || DEFAULT_ALERT_RADIUS_KM;
  const latitude = Number(req.query.latitude);
  const longitude = Number(req.query.longitude);
  const hasLocation = Number.isFinite(latitude) && Number.isFinite(longitude);

  let result = [...reports.values()].filter((report) => report.type === type && !report.closed);
  if (type === 'found') {
    result = result.filter((report) => !isFoundReportExpired(report));
  }

  if (species) {
    result = result.filter((report) => report.species.toLowerCase() === species);
  }

  if (breed) {
    result = result.filter((report) => report.breed?.toLowerCase() === breed);
  }

  if (hasLocation) {
    result = result.filter((report) => {
      const latDelta = report.location.latitude - latitude;
      const lonDelta = report.location.longitude - longitude;
      const approxkm = Math.sqrt(latDelta * latDelta + lonDelta * lonDelta) * 111;
      return approxkm <= radiusKm;
    });
  }

  result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return res.json(ok({ data: result.map(reportResponse), total: result.length }));
});

router.get('/reports/:id', async (req, res) => {
  await processReportLifecycle();
  cleanupExpiredReports();
  const report = reports.get(req.params.id);
  if (!report || (report.type === 'found' && isFoundReportExpired(report))) {
    return sendError(res, 404, 'NOT_FOUND', 'Report not found');
  }
  return res.json(ok(reportResponse(report)));
});

router.get('/reports/:id/matches', async (req, res) => {
  await processReportLifecycle();
  cleanupExpiredReports();
  const report = reports.get(req.params.id);
  if (!report || (report.type === 'found' && isFoundReportExpired(report))) {
    return sendError(res, 404, 'NOT_FOUND', 'Report not found');
  }

  const candidates = [...reports.values()].filter(
    (candidate) => candidate.id !== report.id && !candidate.closed,
  );
  const matches = await findNearbyMatches(
    report,
    candidates,
    Number(req.query.radiusKm) || DEFAULT_ALERT_RADIUS_KM,
  );
  return res.json(ok({ data: matches.map(reportResponse), total: matches.length }));
});

router.post('/reports', async (req: AuthenticatedRequest, res) => {
  const {
    type: rawType,
    title: rawTitle,
    description: rawDescription,
    species: rawSpecies,
    breed: rawBreed,
    photoUrl: rawPhotoUrl,
    location: rawLocation,
    accuracy: rawAccuracy,
    locationTimestamp: rawLocationTimestamp,
    radiusKm: rawRadiusKm,
  } = req.body ?? {};

  const type = normalizeReportType(rawType);
  if (!type) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'type must be "lost" or "found"');
  }

  const title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
  const species = typeof rawSpecies === 'string' ? rawSpecies.trim() : '';
  if (!title || !species) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'title and species are required');
  }

  const location = parseLocation(rawLocation);
  if (!location) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'A valid location is required');
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + REPORT_EXPIRY_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const report: StoredLostFoundReport = {
    id: randomUUID(),
    type,
    title,
    description: typeof rawDescription === 'string' ? rawDescription.trim() : '',
    species,
    breed: typeof rawBreed === 'string' ? rawBreed.trim() : undefined,
    photoUrl: typeof rawPhotoUrl === 'string' ? rawPhotoUrl.trim() : undefined,
    location,
    accuracy: parseAccuracy(rawAccuracy),
    locationTimestamp: parseTimestamp(rawLocationTimestamp) ?? now.toISOString(),
    ownerId: req.user?.id ?? '',
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    expiresAt,
    responderIds: [],
    reminderSent: false,
    closed: false,
  };

  reports.set(report.id, report);

  if (type === 'lost') {
    const radiusKm = Number(rawRadiusKm) || DEFAULT_ALERT_RADIUS_KM;
    await broadcastLostReport(report, radiusKm);
  } else {
    // Auto-match found reports against active lost reports and notify both parties.
    const lostCandidates = [...reports.values()].filter(
      (candidate) => candidate.type === 'lost' && !candidate.closed,
    );
    const matches = await findNearbyMatches(report, lostCandidates, DEFAULT_ALERT_RADIUS_KM);
    await Promise.all(
      matches.map(async (match) => {
        const lostReport = reports.get(match.id);
        if (!lostReport) return;
        if (!lostReport.responderIds) lostReport.responderIds = [];
        if (!lostReport.responderIds.includes(report.ownerId)) {
          lostReport.responderIds.push(report.ownerId);
        }
        await Promise.all([
          sendNotification(
            lostReport.ownerId,
            'lost_pet_match',
            { reportId: lostReport.id, matchId: report.id },
            {
              topic: 'sos_notifications',
              data: { reportId: lostReport.id, matchId: report.id, route: 'LostFound' },
            },
          ),
          sendNotification(
            report.ownerId,
            'lost_pet_match',
            { reportId: report.id, matchId: lostReport.id },
            {
              topic: 'sos_notifications',
              data: { reportId: report.id, matchId: lostReport.id, route: 'LostFound' },
            },
          ),
        ]);
      }),
    );
  }

  return res.status(201).json(ok(reportResponse(report)));
});

router.post('/reports/:id/found', async (req: AuthenticatedRequest, res) => {
  const report = reports.get(req.params.id);
  if (!report) {
    return sendError(res, 404, 'NOT_FOUND', 'Report not found');
  }
  if (report.ownerId !== (req.user?.id ?? '')) {
    return sendError(res, 403, 'FORBIDDEN', 'Only the report owner can mark the pet as found');
  }
  if (report.closed) {
    return res.json(ok(reportResponse(report)));
  }

  report.closed = true;
  report.updatedAt = new Date().toISOString();

  const responders = report.responderIds ?? [];
  await Promise.all(
    responders.map((userId) =>
      sendNotification(
        userId,
        'lost_pet_found',
        { reportId: report.id },
        {
          topic: 'sos_notifications',
          data: { reportId: report.id, route: 'LostFound' },
        },
      ),
    ),
  );

  return res.json(ok(reportResponse(report)));
});

router.post('/reports/:id/respond', async (req: AuthenticatedRequest, res) => {
  const report = reports.get(req.params.id);
  if (!report) {
    return sendError(res, 404, 'NOT_FOUND', 'Report not found');
  }
  const userId = req.user?.id ?? '';
  if (!report.responderIds) report.responderIds = [];
  if (userId && !report.responderIds.includes(userId)) {
    report.responderIds.push(userId);
  }
  return res.json(ok(reportResponse(report)));
});

router.put('/location', (req: AuthenticatedRequest, res) => {
  const location = parseLocation(req.body?.location ?? req.body);
  if (!location) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'A valid location is required');
  }
  const userId = req.user?.id ?? '';
  userLocations.set(userId, {
    ...location,
    updatedAt: new Date().toISOString(),
    accuracy: parseAccuracy(req.body?.accuracy),
  });
  return res.json(ok({ updated: true }));
});

export default router;
