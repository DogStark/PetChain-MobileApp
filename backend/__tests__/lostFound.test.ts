import {
  calculateDistanceKm,
  scoreMatchConfidence,
  findMatches,
  DEFAULT_BROADCAST_RADIUS_KM,
  EXPIRY_DAYS,
  REMINDER_DAYS,
  type LostPetReport,
  type FoundPetReport,
} from '../src/services/lostFoundService';

describe('lostFoundService geo-proximity matching and confidence scoring', () => {
  const baseLost: LostPetReport = {
    id: 'lost-1',
    ownerId: 'owner-1',
    species: 'dog',
    breed: 'labrador',
    colour: 'golden',
    lastKnownLocation: { latitude: 51.5074, longitude: -0.1278 },
    status: 'active',
    createdAt: new Date('2024-01-01T00:00:00Z'),
  };

  it('uses a default broadcast radius of 5km and 90-day expiry with 80-day reminder', () => {
    expect(DEFAULT_BROADCAST_RADIUS_KM).toBe(5);
    expect(EXPIRY_DAYS).toBe(90);
    expect(REMINDER_DAYS).toBe(80);
  });

  it('calculates distance between two coordinates in kilometres', () => {
    const distance = calculateDistanceKm(
      { latitude: 51.5074, longitude: -0.1278 },
      { latitude: 51.5155, longitude: -0.0922 },
    );
    expect(distance).toBeGreaterThan(2);
    expect(distance).toBeLessThan(4);
  });

  it('scores a high-confidence match for identical attributes and close proximity', () => {
    const found: FoundPetReport = {
      id: 'found-1',
      reporterId: 'finder-1',
      species: 'dog',
      breed: 'labrador',
      colour: 'golden',
      location: { latitude: 51.508, longitude: -0.128 },
      createdAt: new Date('2024-01-02T00:00:00Z'),
    };

    const result = scoreMatchConfidence(baseLost, found);
    expect(result.confidence).toBe('high');
    expect(result.score).toBeGreaterThanOrEqual(0.8);
  });

  it('scores a medium-confidence match when some attributes differ', () => {
    const found: FoundPetReport = {
      id: 'found-2',
      reporterId: 'finder-2',
      species: 'dog',
      breed: 'labrador',
      colour: 'black',
      location: { latitude: 51.52, longitude: -0.14 },
      createdAt: new Date('2024-01-02T00:00:00Z'),
    };

    const result = scoreMatchConfidence(baseLost, found);
    expect(result.confidence).toBe('medium');
  });

  it('scores a low-confidence match when attributes and location are far apart', () => {
    const found: FoundPetReport = {
      id: 'found-3',
      reporterId: 'finder-3',
      species: 'dog',
      breed: 'poodle',
      colour: 'white',
      location: { latitude: 51.6, longitude: -0.3 },
      createdAt: new Date('2024-01-02T00:00:00Z'),
    };

    const result = scoreMatchConfidence(baseLost, found);
    expect(result.confidence).toBe('low');
  });

  it('auto-matches found reports against active lost reports within radius', () => {
    const found: FoundPetReport = {
      id: 'found-4',
      reporterId: 'finder-4',
      species: 'dog',
      breed: 'labrador',
      colour: 'golden',
      location: { latitude: 51.508, longitude: -0.128 },
      createdAt: new Date('2024-01-02T00:00:00Z'),
    };

    const matches = findMatches(found, [baseLost], DEFAULT_BROADCAST_RADIUS_KM);
    expect(matches).toHaveLength(1);
    expect(matches[0].lostReportId).toBe('lost-1');
    expect(matches[0].confidence).toBe('high');
  });

  it('excludes lost reports outside the configured radius', () => {
    const found: FoundPetReport = {
      id: 'found-5',
      reporterId: 'finder-5',
      species: 'dog',
      breed: 'labrador',
      colour: 'golden',
      location: { latitude: 52.0, longitude: -0.5 },
      createdAt: new Date('2024-01-02T00:00:00Z'),
    };

    const matches = findMatches(found, [baseLost], DEFAULT_BROADCAST_RADIUS_KM);
    expect(matches).toHaveLength(0);
  });
});
