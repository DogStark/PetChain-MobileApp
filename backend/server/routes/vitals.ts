import express from 'express';

import { authenticateJWT, type AuthenticatedRequest } from '../../middleware/auth';
import { query } from '../../src/db';
import { ok, sendError } from '../response';
import { evaluateVitalReading, getHealthThresholdAlerts } from '../../services/healthThresholdService';

const router = express.Router();
router.use(authenticateJWT);

const VALID_TYPES = ['weight', 'temperature', 'heart_rate', 'activity_level'] as const;
type VitalType = (typeof VALID_TYPES)[number];

const VITAL_UNITS: Record<VitalType, string> = {
  weight: 'kg',
  temperature: 'C',
  heart_rate: 'bpm',
  activity_level: 'score',
};

function isValidType(t: unknown): t is VitalType {
  return VALID_TYPES.includes(t as VitalType);
}

/**
 * Builds a plain-text, screen-reader friendly summary of a vitals series.
 * Trends are expressed in words (not color) and values carry units and dates.
 */
function buildAccessibleSummary(
  type: VitalType,
  rows: Array<{ recorded_at: string | Date; value: number | string; unit: string }>,
) {
  if (rows.length === 0) {
    return {
      vitalType: type,
      count: 0,
      summary: `No ${type.replace('_', ' ')} readings are recorded for this period.`,
      trend: 'none' as const,
      table: [] as Array<{ date: string; value: string; unit: string }>,
    };
  }

  // Rows arrive newest-first; compute trend chronologically.
  const chronological = [...rows].sort(
    (a, b) => new Date(a.recorded_at).getTime() - new Date(b.recorded_at).getTime(),
  );
  const first = Number(chronological[0].value);
  const last = Number(chronological[chronological.length - 1].value);
  const unit = rows[0].unit;
  const label = type.replace('_', ' ');

  const delta = last - first;
  const threshold = Math.max(Math.abs(first) * 0.02, 0.0001);
  let trend: 'rising' | 'falling' | 'stable' | 'none';
  if (chronological.length < 2) trend = 'none';
  else if (delta > threshold) trend = 'rising';
  else if (delta < -threshold) trend = 'falling';
  else trend = 'stable';

  const trendText =
    trend === 'none'
      ? 'Only one reading is available, so no trend can be determined.'
      : trend === 'stable'
        ? 'The trend is stable.'
        : `The trend is ${trend}, changing by ${Math.abs(delta).toFixed(2)} ${unit} overall.`;

  const latest = rows[0];
  const latestDate = new Date(latest.recorded_at).toISOString().slice(0, 10);
  const summary =
    `${rows.length} ${label} reading${rows.length === 1 ? '' : 's'}. ` +
    `Latest is ${latest.value} ${unit} on ${latestDate}. ${trendText}`;

  return {
    vitalType: type,
    count: rows.length,
    summary,
    trend,
    table: rows.map((r) => ({
      date: new Date(r.recorded_at).toISOString().slice(0, 10),
      value: String(r.value),
      unit: r.unit,
    })),
  };
}

/** GET /api/vitals?petId=&type=&limit=&from=&to= */
router.get('/', async (req: AuthenticatedRequest, res) => {
  const { petId, type, limit = '100', from, to } = req.query as Record<string, string | undefined>;

  if (!petId) return sendError(res, 400, 'VALIDATION_ERROR', 'petId is required');

  const params: unknown[] = [petId];
  const conditions: string[] = ['pet_id = $1'];

  if (type) {
    if (!isValidType(type)) return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid vital_type');
    params.push(type);
    conditions.push(`vital_type = $${params.length}`);
  }
  if (from) {
    params.push(from);
    conditions.push(`recorded_at >= $${params.length}`);
  }
  if (to) {
    params.push(to);
    conditions.push(`recorded_at <= $${params.length}`);
  }

  const limitNum = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 1000);
  params.push(limitNum);

  const sql = `
    SELECT id, pet_id, recorded_at, vital_type, value, unit, notes
    FROM vitals
    WHERE ${conditions.join(' AND ')}
    ORDER BY recorded_at DESC
    LIMIT $${params.length}
  `;

  const result = await query(sql, params);
  return res.json(ok(result.rows));
});

/**
 * GET /api/vitals/summary?petId=&type=&from=&to=
 * Accessible chart summary: text description, trend in words, and a data table
 * with units and dates. Does not rely on color.
 */
router.get('/summary', async (req: AuthenticatedRequest, res) => {
  const { petId, type, from, to } = req.query as Record<string, string | undefined>;

  if (!petId) return sendError(res, 400, 'VALIDATION_ERROR', 'petId is required');
  if (!type || !isValidType(type)) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'A valid type is required');
  }

  const params: unknown[] = [petId, type];
  const conditions: string[] = ['pet_id = $1', 'vital_type = $2'];
  if (from) {
    params.push(from);
    conditions.push(`recorded_at >= $${params.length}`);
  }
  if (to) {
    params.push(to);
    conditions.push(`recorded_at <= $${params.length}`);
  }

  const result = await query(
    `SELECT recorded_at, value, unit FROM vitals
     WHERE ${conditions.join(' AND ')}
     ORDER BY recorded_at DESC
     LIMIT 1000`,
    params,
  );

  const rows = result.rows as Array<{ recorded_at: string; value: number | string; unit: string }>;
  const payload = buildAccessibleSummary(type, rows);
  if (rows.length === 0) payload.table = [];
  return res.json(ok({ ...payload, defaultUnit: VITAL_UNITS[type] }));
});

/** POST /api/vitals */
router.post('/', async (req: AuthenticatedRequest, res) => {
  const { petId, vitalType, value, unit, recordedAt, notes } = req.body as Record<string, unknown>;

  if (!petId || !vitalType || value === undefined || !unit) {
    return sendError(
      res,
      400,
      'VALIDATION_ERROR',
      'petId, vitalType, value, and unit are required',
    );
  }
  if (!isValidType(vitalType)) return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid vitalType');

  const result = await query(
    `INSERT INTO vitals (pet_id, vital_type, value, unit, recorded_at, notes)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, pet_id, recorded_at, vital_type, value, unit, notes`,
    [petId, vitalType, value, unit, recordedAt ?? new Date().toISOString(), notes ?? null],
  );

  const vital = result.rows[0] as { id: string; pet_id: string; vital_type: string; value: number };
  try {
    await evaluateVitalReading({
      petId: String(petId),
      vitalId: vital.id,
      vitalType: String(vitalType),
      value: Number(value),
      recordedAt: (recordedAt as string) ?? new Date().toISOString(),
    });
  } catch {
    // Threshold evaluation should not block vital recording.
  }

  return res.status(201).json(ok(vital, 'Vital recorded'));
});

/** GET /api/vitals/alerts/thresholds?petId= */
router.get('/alerts/thresholds', async (req: AuthenticatedRequest, res) => {
  const ownerId = req.user?.id;
  if (!ownerId) return sendError(res, 401, 'UNAUTHORIZED', 'Authentication required');
  const { petId } = req.query as Record<string, string | undefined>;
  const alerts = await getHealthThresholdAlerts(ownerId, petId);
  return res.json(ok(alerts));
});

/** DELETE /api/vitals/:id */
router.delete('/:id', async (req: AuthenticatedRequest, res) => {
  const result = await query('DELETE FROM vitals WHERE id = $1 RETURNING id', [req.params.id]);
  if (result.rowCount === 0) return sendError(res, 404, 'NOT_FOUND', 'Vital not found');
  return res.json(ok(null, 'Vital deleted'));
});

/** GET /api/vitals/export/csv?petId= */
router.get('/export/csv', async (req: AuthenticatedRequest, res) => {
  const { petId } = req.query as Record<string, string | undefined>;
  if (!petId) return sendError(res, 400, 'VALIDATION_ERROR', 'petId is required');

  const result = await query(
    `SELECT recorded_at, vital_type, value, unit, notes
     FROM vitals WHERE pet_id = $1 ORDER BY recorded_at ASC`,
    [petId],
  );

  const header = 'recorded_at,vital_type,value,unit,notes\n';
  const rows = result.rows
    .map((r) =>
      [r.recorded_at, r.vital_type, r.value, r.unit, (r.notes ?? '').replace(/,/g, ';')].join(','),
    )
    .join('\n');

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="vitals-${petId}.csv"`);
  return res.send(header + rows);
});

export default router;
