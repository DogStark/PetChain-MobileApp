import { evaluateThresholds, evaluateVitalReading } from '../services/healthThresholdService';
import { query } from '../src/db';

jest.mock('../src/db');

const mockQuery = query as jest.Mock;

describe('healthThresholdService', () => {
  beforeEach(() => {
    jest.resetAllMocks();
  });

  const threshold = {
    id: 'thr_1',
    pet_id: 'pet_1',
    weight_min: 5,
    weight_max: 10,
    temperature_min: 37,
    temperature_max: 39.5,
    heart_rate_min: 60,
    heart_rate_max: 120,
    activity_min: 20,
    activity_max: 100,
  };

  it('flags values above max', () => {
    const breaches = evaluateThresholds({ vitalType: 'weight', value: 12 }, threshold as any);
    expect(breaches).toHaveLength(1);
    expect(breaches[0]).toMatchObject({ metric: 'weight', direction: 'above_max', thresholdValue: 10, value: 12 });
  });

  it('flags values below min', () => {
    const breaches = evaluateThresholds({ vitalType: 'heart_rate', value: 42 }, threshold as any);
    expect(breaches).toHaveLength(1);
    expect(breaches[0]).toMatchObject({ metric: 'heart_rate', direction: 'below_min', thresholdValue: 60, value: 42 });
  });

  it('returns no breaches when value is within range', () => {
    const breaches = evaluateThresholds({ vitalType: 'temperature', value: 38.5 }, threshold as any);
    expect(breaches).toEqual([]);
  });

  it('evaluates on write and stores an alert for breached readings', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [threshold] }) // threshold lookup
      .mockResolvedValueOnce({ rows: [{ owner_id: 'user_1' }] }) // pet owner lookup
      .mockResolvedValueOnce({ rows: [] }); // insert alert

    const breaches = await evaluateVitalReading({
      petId: 'pet_1',
      vitalId: 'vital_1',
      vitalType: 'temperature',
      value: 41,
    });

    expect(breaches).toHaveLength(1);
    expect(breaches[0].direction).toBe('above_max');
    expect(mockQuery).toHaveBeenCalledTimes(3);
    const insertCall = mockQuery.mock.calls[2];
    expect(insertCall[0]).toContain('INSERT INTO health_threshold_alerts');
    expect(insertCall[1]).toEqual(expect.arrayContaining(['pet_1', 'user_1', 'thr_1', 'temperature', 'above_max']));
  });
});
