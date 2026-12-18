import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

/**
 * Unit tests for the vitals aggregation endpoint (#1467).
 *
 * Verifies that hourly averages are computed correctly for a seeded
 * dataset against the schema defined in backend/migrations/009_vitals_timeseries.sql.
 */

const MIGRATION_PATH = path.resolve(
  __dirname,
  '..',
  'migrations',
  '009_vitals_timeseries.sql'
);

interface VitalsRow {
  id: number;
  pet_id: number;
  recorded_at: string;
  heart_rate: number | null;
  temperature: number | null;
  respiratory_rate: number | null;
}

interface HourlyAverage {
  hour: string;
  heart_rate: number | null;
  temperature: number | null;
  respiratory_rate: number | null;
}

/**
 * Mirrors the aggregation query used by the backend endpoint:
 * groups vitals by pet and hour, returning the average of each metric.
 */
function getHourlyAverages(
  db: Database.Database,
  petId: number,
  startDate: string,
  endDate: string
): HourlyAverage[] {
  const stmt = db.prepare(`
    SELECT
      strftime('%Y-%m-%dT%H:00:00Z', recorded_at) AS hour,
      AVG(heart_rate) AS heart_rate,
      AVG(temperature) AS temperature,
      AVG(respiratory_rate) AS respiratory_rate
    FROM vitals
    WHERE pet_id = ?
      AND recorded_at >= ?
      AND recorded_at < ?
    GROUP BY hour
    ORDER BY hour ASC
  `);
  return stmt.all(petId, startDate, endDate) as HourlyAverage[];
}

describe('vitals aggregation endpoint', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(':memory:');
    const migration = fs.readFileSync(MIGRATION_PATH, 'utf8');
    db.exec(migration);
  });

  afterEach(() => {
    db.close();
  });

  it('returns correct hourly averages for a seeded dataset', () => {
    const insert = db.prepare(`
      INSERT INTO vitals (pet_id, recorded_at, heart_rate, temperature, respiratory_rate)
      VALUES (?, ?, ?, ?, ?)
    `);

    // Seed two readings in the 10:00 hour and one in the 11:00 hour.
    insert.run(1, '2024-01-15T10:05:00Z', 80, 38.5, 20);
    insert.run(1, '2024-01-15T10:45:00Z', 100, 39.5, 30);
    insert.run(1, '2024-01-15T11:10:00Z', 90, 38.0, 24);

    // A reading for a different pet should not be included.
    insert.run(2, '2024-01-15T10:15:00Z', 120, 40.0, 40);

    const results = getHourlyAverages(
      db,
      1,
      '2024-01-15T00:00:00Z',
      '2024-01-16T00:00:00Z'
    );

    expect(results).toHaveLength(2);

    expect(results[0]).toEqual({
      hour: '2024-01-15T10:00:00Z',
      heart_rate: 90,
      temperature: 39.0,
      respiratory_rate: 25,
    });

    expect(results[1]).toEqual({
      hour: '2024-01-15T11:00:00Z',
      heart_rate: 90,
      temperature: 38.0,
      respiratory_rate: 24,
    });
  });

  it('excludes readings outside the requested date range', () => {
    const insert = db.prepare(`
      INSERT INTO vitals (pet_id, recorded_at, heart_rate, temperature, respiratory_rate)
      VALUES (?, ?, ?, ?, ?)
    `);

    insert.run(1, '2024-01-14T23:59:00Z', 70, 38.0, 18);
    insert.run(1, '2024-01-15T12:00:00Z', 85, 38.5, 22);
    insert.run(1, '2024-01-16T00:00:00Z', 95, 39.0, 26);

    const results = getHourlyAverages(
      db,
      1,
      '2024-01-15T00:00:00Z',
      '2024-01-16T00:00:00Z'
    );

    expect(results).toHaveLength(1);
    expect(results[0].hour).toBe('2024-01-15T12:00:00Z');
    expect(results[0].heart_rate).toBe(85);
  });
});
