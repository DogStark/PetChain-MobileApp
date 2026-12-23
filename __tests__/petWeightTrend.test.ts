import {
  transformWeightEntries,
  validateWeightForSpecies,
  filterEntriesByRange,
  WeightEntry,
} from '../src/utils/petWeightTrend';

describe('petWeightTrend', () => {
  const now = new Date('2024-06-01T00:00:00.000Z');
  const daysAgo = (n: number) => new Date(now.getTime() - n * 24 * 60 * 60 * 1000).toISOString();

  const entries: WeightEntry[] = [
    { id: '1', weightKg: 4.0, recordedAt: daysAgo(120), vetName: 'Dr. Old' },
    { id: '2', weightKg: 4.2, recordedAt: daysAgo(60), vetName: 'Dr. A' },
    { id: '3', weightKg: 4.3, recordedAt: daysAgo(30), vetName: 'Dr. B' },
    { id: '4', weightKg: 5.0, recordedAt: daysAgo(5), vetName: 'Dr. C' },
  ];

  it('filters entries by range and sorts chronologically', () => {
    const result = filterEntriesByRange(entries, 90, now);
    expect(result.map((e) => e.id)).toEqual(['2', '3', '4']);
  });

  it('transforms entries into chart points with vet info', () => {
    const { points } = transformWeightEntries(entries, 90, null, now);
    expect(points).toHaveLength(3);
    expect(points[0]).toMatchObject({ weightKg: 4.2, vetName: 'Dr. A' });
    expect(points[2]).toMatchObject({ weightKg: 5.0, vetName: 'Dr. C' });
  });

  it('computes goal line when target weight is provided', () => {
    const { goalLine } = transformWeightEntries(entries, 90, 4.5, now);
    expect(goalLine).toEqual({ y: 4.5, label: 'Goal: 4.5kg' });
  });

  it('returns null goal line when no target weight is set', () => {
    const { goalLine } = transformWeightEntries(entries, 90, null, now);
    expect(goalLine).toBeNull();
  });

  it('flags weeks with >10% weight change as anomalies', () => {
    const { anomalies } = transformWeightEntries(entries, 90, null, now);
    expect(anomalies).toHaveLength(1);
    expect(anomalies[0].weightKg).toBe(5.0);
  });

  it('rejects weights outside species-specific range', () => {
    expect(validateWeightForSpecies(250, 'cat').valid).toBe(false);
    expect(validateWeightForSpecies(4.5, 'cat').valid).toBe(true);
    expect(validateWeightForSpecies(0, 'dog').valid).toBe(false);
  });
});
