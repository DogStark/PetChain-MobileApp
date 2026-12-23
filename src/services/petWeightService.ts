import { Platform } from 'react-native';

export interface WeightEntry {
  id: string;
  petId: string;
  weightKg: number;
  recordedAt: string;
  recordedBy?: string;
  vetName?: string;
}

export interface WeightGoal {
  petId: string;
  targetWeightKg: number;
  updatedAt: string;
}

export interface WeightChartPoint {
  x: number;
  y: number;
  date: string;
  weightKg: number;
  vetName?: string;
  isAnomaly: boolean;
}

export interface WeightChartData {
  points: WeightChartPoint[];
  goalLine: { y: number; label: string } | null;
  anomalies: WeightChartPoint[];
  minWeight: number;
  maxWeight: number;
}

export type WeightRangeDays = 30 | 90 | 365;

export const WEIGHT_RANGES: WeightRangeDays[] = [30, 90, 365];

export const DEFAULT_WEIGHT_RANGE: WeightRangeDays = 90;

export const ANOMALY_THRESHOLD_PERCENT = 10;

/**
 * Species-specific reasonable weight bounds (kg). Entries outside these
 * bounds are rejected with a validation error.
 */
export const SPECIES_WEIGHT_BOUNDS: Record<string, { min: number; max: number }> = {
  cat: { min: 0.5, max: 15 },
  dog: { min: 0.5, max: 120 },
  rabbit: { min: 0.3, max: 10 },
  bird: { min: 0.01, max: 5 },
  hamster: { min: 0.01, max: 1 },
  default: { min: 0.01, max: 200 },
};

export class WeightValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WeightValidationError';
  }
}

export function getWeightBounds(species?: string): { min: number; max: number } {
  if (!species) return SPECIES_WEIGHT_BOUNDS.default;
  return SPECIES_WEIGHT_BOUNDS[species.toLowerCase()] ?? SPECIES_WEIGHT_BOUNDS.default;
}

export function validateWeight(weightKg: number, species?: string): void {
  if (!Number.isFinite(weightKg) || weightKg <= 0) {
    throw new WeightValidationError('Weight must be a positive number.');
  }
  const { min, max } = getWeightBounds(species);
  if (weightKg < min || weightKg > max) {
    const label = species ? species.toLowerCase() : 'this species';
    throw new WeightValidationError(
      `Weight ${weightKg}kg is outside the reasonable range (${min}–${max}kg) for ${label}.`,
    );
  }
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function filterEntriesByRange(
  entries: WeightEntry[],
  rangeDays: WeightRangeDays,
  now: Date = new Date(),
): WeightEntry[] {
  const cutoff = now.getTime() - rangeDays * MS_PER_DAY;
  return entries
    .filter((e) => new Date(e.recordedAt).getTime() >= cutoff)
    .sort((a, b) => new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime());
}

/**
 * Marks a point as an anomaly when the weight moved more than 10% relative to
 * the previous recorded entry.
 */
export function detectAnomalies(entries: WeightEntry[]): Set<string> {
  const anomalies = new Set<string>();
  for (let i = 1; i < entries.length; i++) {
    const prev = entries[i - 1].weightKg;
    const curr = entries[i].weightKg;
    if (prev <= 0) continue;
    const changePercent = Math.abs((curr - prev) / prev) * 100;
    if (changePercent > ANOMALY_THRESHOLD_PERCENT) {
      anomalies.add(entries[i].id);
    }
  }
  return anomalies;
}

export function buildWeightChartData(
  entries: WeightEntry[],
  rangeDays: WeightRangeDays,
  goal?: WeightGoal | null,
  now: Date = new Date(),
): WeightChartData {
  const filtered = filterEntriesByRange(entries, rangeDays, now);
  const anomalyIds = detectAnomalies(filtered);

  const points: WeightChartPoint[] = filtered.map((entry, index) => ({
    x: index,
    y: entry.weightKg,
    date: entry.recordedAt,
    weightKg: entry.weightKg,
    vetName: entry.vetName ?? entry.recordedBy,
    isAnomaly: anomalyIds.has(entry.id),
  }));

  const weights = points.map((p) => p.y);
  const goalWeight = goal?.targetWeightKg;
  const allValues = goalWeight != null ? [...weights, goalWeight] : weights;

  const minWeight = allValues.length ? Math.min(...allValues) : 0;
  const maxWeight = allValues.length ? Math.max(...allValues) : 0;

  return {
    points,
    goalLine:
      goalWeight != null
        ? { y: goalWeight, label: `Goal ${goalWeight}kg` }
        : null,
    anomalies: points.filter((p) => p.isAnomaly),
    minWeight,
    maxWeight,
  };
}

export function formatWeightDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(Platform.OS === 'ios' ? 'en-US' : undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}
