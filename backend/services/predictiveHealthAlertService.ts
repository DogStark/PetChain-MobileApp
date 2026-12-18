import { query } from '../src/db';

export type VitalType = 'weight' | 'temperature' | 'heart_rate' | 'activity_level';
export type AlertLevel = 'medium' | 'high';

export interface NewVitalReading {
  petId: string;
  ownerId: string;
  vitalType: VitalType;
  value: number;
  recordedAt: string;
}

export interface BaselineStats {
  mean: number;
  stdDev: number;
  sampleCount: number;
}

export interface EvaluatedAlert {
  petId: string;
  ownerId: string;
  vitalType: VitalType;
  value: number;
  zScore: number;
  level: AlertLevel;
  predictedIssue: string;
  riskScore: number;
  contributingFactors: string[];
  cta?: 'emergency';
}

const BASELINE_WINDOW_DAYS = 30;
const MIN_BASELINE_SAMPLES = 5;
const MEDIUM_Z = 2;
const HIGH_Z = 3;
const MODEL_VERSION = 'baseline-zscore-v1';

/**
 * Computes mean and population standard deviation of baseline values.
 */
export function computeBaseline(values: number[]): BaselineStats {
  const sampleCount = values.length;
  if (sampleCount === 0) return { mean: 0, stdDev: 0, sampleCount: 0 };

  const mean = values.reduce((sum, v) => sum + v, 0) / sampleCount;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / sampleCount;
  return { mean, stdDev: Math.sqrt(variance), sampleCount };
}

/**
 * Compares a new reading against its baseline. Returns null when the reading is
 * within 2 standard deviations, or when there is not enough baseline data to judge.
 */
export function evaluateReading(
  reading: NewVitalReading,
  baseline: BaselineStats,
): EvaluatedAlert | null {
  if (baseline.sampleCount < MIN_BASELINE_SAMPLES || baseline.stdDev === 0) return null;

  const zScore = (reading.value - baseline.mean) / baseline.stdDev;
  const absZ = Math.abs(zScore);
  if (absZ <= MEDIUM_Z) return null;

  const level: AlertLevel = absZ > HIGH_Z ? 'high' : 'medium';
  const direction = zScore > 0 ? 'above' : 'below';

  return {
    petId: reading.petId,
    ownerId: reading.ownerId,
    vitalType: reading.vitalType,
    value: reading.value,
    zScore: Number(zScore.toFixed(2)),
    level,
    predictedIssue: `${reading.vitalType}_${direction}_baseline`,
    // Maps |z| onto 0..1: 2σ -> ~0.33, 6σ and beyond -> 1.
    riskScore: Number(Math.min(1, absZ / 6).toFixed(4)),
    contributingFactors: [
      `${reading.vitalType} ${direction} 30-day baseline by ${absZ.toFixed(1)} standard deviations`,
    ],
    ...(level === 'high' ? { cta: 'emergency' as const } : {}),
  };
}

/**
 * Loads the pet's values for one vital type in the 30 days before the reading.
 */
export async function loadBaseline(
  petId: string,
  vitalType: VitalType,
  recordedAt: string,
): Promise<BaselineStats> {
  const result = await query(
    `SELECT value
     FROM vitals
     WHERE pet_id = $1
       AND vital_type = $2
       AND recorded_at < $3::timestamptz
       AND recorded_at >= $3::timestamptz - INTERVAL '${BASELINE_WINDOW_DAYS} days'`,
    [petId, vitalType, recordedAt],
  );

  return computeBaseline(result.rows.map((row) => Number(row.value)));
}

/**
 * Evaluates a new reading against the pet's 30-day baseline and stores any
 * resulting alert. Returns the alert, or null if none was generated.
 */
export async function evaluateAndStoreReading(
  reading: NewVitalReading,
): Promise<EvaluatedAlert | null> {
  const baseline = await loadBaseline(reading.petId, reading.vitalType, reading.recordedAt);
  const alert = evaluateReading(reading, baseline);
  if (!alert) return null;

  await query(
    `INSERT INTO health_prediction_alerts
       (pet_id, owner_id, predicted_issue, risk_score, risk_level, contributing_factors, model_version)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (pet_id, predicted_issue) WHERE status = 'active' DO NOTHING`,
    [
      alert.petId,
      alert.ownerId,
      alert.predictedIssue,
      alert.riskScore,
      alert.level,
      alert.contributingFactors,
      MODEL_VERSION,
    ],
  );

  return alert;
}

export default {
  computeBaseline,
  evaluateReading,
  loadBaseline,
  evaluateAndStoreReading,
};
