import { query } from '../src/db';

export type VitalMetric = 'weight' | 'temperature' | 'heart_rate' | 'activity_level';

export interface VitalReadingInput {
  petId: string;
  vitalId?: string;
  vitalType: string;
  value: number;
  recordedAt?: string | Date;
}

export interface ThresholdBreach {
  metric: VitalMetric;
  direction: 'below_min' | 'above_max';
  value: number;
  thresholdValue: number;
  thresholdId: string;
  title: string;
  body: string;
}

interface ThresholdRow {
  id: string;
  pet_id: string;
  weight_min: number | null;
  weight_max: number | null;
  temperature_min: number | null;
  temperature_max: number | null;
  heart_rate_min: number | null;
  heart_rate_max: number | null;
  activity_min: number | null;
  activity_max: number | null;
}

const METRIC_MAP: Record<string, { metric: VitalMetric; minKey: keyof ThresholdRow; maxKey: keyof ThresholdRow; label: string; unit: string }> = {
  weight: { metric: 'weight', minKey: 'weight_min', maxKey: 'weight_max', label: 'Weight', unit: 'kg' },
  temperature: { metric: 'temperature', minKey: 'temperature_min', maxKey: 'temperature_max', label: 'Temperature', unit: '°C' },
  heart_rate: { metric: 'heart_rate', minKey: 'heart_rate_min', maxKey: 'heart_rate_max', label: 'Heart rate', unit: 'bpm' },
  activity_level: { metric: 'activity_level', minKey: 'activity_min', maxKey: 'activity_max', label: 'Activity level', unit: 'pts' },
};

export function evaluateThresholds(
  reading: Pick<VitalReadingInput, 'vitalType' | 'value'>,
  threshold: ThresholdRow,
): ThresholdBreach[] {
  const config = METRIC_MAP[reading.vitalType];
  if (!config) return [];

  const min = threshold[config.minKey] as number | null;
  const max = threshold[config.maxKey] as number | null;
  const value = Number(reading.value);
  if (!Number.isFinite(value)) return [];

  const breaches: ThresholdBreach[] = [];
  if (min !== null && min !== undefined && value < Number(min)) {
    breaches.push({
      metric: config.metric,
      direction: 'below_min',
      value,
      thresholdValue: Number(min),
      thresholdId: threshold.id,
      title: `${config.label} below threshold`,
      body: `${config.label} was ${value} ${config.unit}, below the minimum of ${Number(min)} ${config.unit}.`,
    });
  }
  if (max !== null && max !== undefined && value > Number(max)) {
    breaches.push({
      metric: config.metric,
      direction: 'above_max',
      value,
      thresholdValue: Number(max),
      thresholdId: threshold.id,
      title: `${config.label} above threshold`,
      body: `${config.label} was ${value} ${config.unit}, above the maximum of ${Number(max)} ${config.unit}.`,
    });
  }
  return breaches;
}

async function enqueueBreachNotification(petId: string, breach: ThresholdBreach): Promise<void> {
  try {
    // Lazy import to avoid hard dependency when notification service is unavailable in tests.
    const mod = await import('./notificationService');
    const fn = (mod as any).enqueuePushNotification || (mod as any).sendPushNotification;
    if (typeof fn === 'function') {
      await fn({
        petId,
        title: breach.title,
        body: breach.body,
        topic: 'health_alerts',
        data: { type: 'health_threshold_breach', metric: breach.metric, direction: breach.direction },
      });
    }
  } catch {
    // Notification delivery is best-effort; breach record is the source of truth.
  }
}

export async function evaluateVitalReading(reading: VitalReadingInput): Promise<ThresholdBreach[]> {
  const config = METRIC_MAP[reading.vitalType];
  if (!config) return [];

  const thresholdRes = await query('SELECT * FROM health_thresholds WHERE pet_id = $1 LIMIT 1', [reading.petId]);
  const threshold = thresholdRes.rows[0] as ThresholdRow | undefined;
  if (!threshold) return [];

  const breaches = evaluateThresholds(reading, threshold);
  if (breaches.length === 0) return [];

  const ownerRes = await query('SELECT owner_id FROM pets WHERE id = $1 LIMIT 1', [reading.petId]);
  const ownerId = (ownerRes.rows[0] as { owner_id?: string } | undefined)?.owner_id;
  if (!ownerId) return breaches;

  for (const breach of breaches) {
    await query(
      `INSERT INTO health_threshold_alerts
        (pet_id, owner_id, threshold_id, metric, direction, value, threshold_value, vital_id, title, body)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (pet_id, metric, direction, date_trunc('hour', created_at)) DO NOTHING`,
      [
        reading.petId,
        ownerId,
        breach.thresholdId,
        breach.metric,
        breach.direction,
        breach.value,
        breach.thresholdValue,
        reading.vitalId ?? null,
        breach.title,
        breach.body,
      ],
    );
    await enqueueBreachNotification(reading.petId, breach);
  }

  return breaches;
}

export async function getHealthThresholdAlerts(ownerId: string, petId?: string) {
  const params: unknown[] = [ownerId];
  let where = 'owner_id = $1';
  if (petId) {
    params.push(petId);
    where += ` AND pet_id = $${params.length}`;
  }
  const res = await query(
    `SELECT * FROM health_threshold_alerts WHERE ${where} ORDER BY created_at DESC LIMIT 100`,
    params,
  );
  return res.rows;
}
