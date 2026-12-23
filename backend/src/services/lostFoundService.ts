import { randomUUID } from 'crypto';

export type PetSpecies = 'dog' | 'cat' | 'bird' | 'rabbit' | 'other';
export type MatchConfidence = 'high' | 'medium' | 'low';
export type ReportStatus = 'active' | 'found' | 'expired';

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

export interface LostPetReport {
  id: string;
  ownerId: string;
  petName: string;
  species: PetSpecies;
  breed?: string;
  colour?: string;
  lastKnownLocation: GeoPoint;
  description?: string;
  status: ReportStatus;
  createdAt: Date;
  expiresAt: Date;
  reminderSentAt?: Date;
  matchedReportIds: string[];
  responderIds: string[];
}

export interface FoundPetReport {
  id: string;
  reporterId: string;
  species: PetSpecies;
  breed?: string;
  colour?: string;
  location: GeoPoint;
  description?: string;
  createdAt: Date;
  matchedLostReportIds: string[];
}

export interface MatchResult {
  lostReportId: string;
  foundReportId: string;
  confidence: MatchConfidence;
  score: number;
  distanceKm: number;
}

export interface NearbyUser {
  userId: string;
  location: GeoPoint;
}

export interface PushNotification {
  userId: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
}

export interface LostFoundDeps {
  getNearbyUsers: (location: GeoPoint, radiusKm: number) => Promise<NearbyUser[]>;
  sendPushNotification: (notification: PushNotification) => Promise<void>;
  now?: () => Date;
}

export interface LostFoundConfig {
  broadcastRadiusKm: number;
  expiryDays: number;
  reminderDays: number;
  highConfidenceKm: number;
  mediumConfidenceKm: number;
}

export const DEFAULT_CONFIG: LostFoundConfig = {
  broadcastRadiusKm: 5,
  expiryDays: 90,
  reminderDays: 80,
  highConfidenceKm: 2,
  mediumConfidenceKm: 10,
};

const EARTH_RADIUS_KM = 6371;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function haversineDistanceKm(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRadians(b.latitude - a.latitude);
  const dLon = toRadians(b.longitude - a.longitude);
  const lat1 = toRadians(a.latitude);
  const lat2 = toRadians(b.latitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

function normalise(value?: string): string {
  return (value ?? '').trim().toLowerCase();
}

export function scoreMatch(
  lost: Pick<LostPetReport, 'species' | 'breed' | 'colour' | 'lastKnownLocation'>,
  found: Pick<FoundPetReport, 'species' | 'breed' | 'colour' | 'location'>,
  config: LostFoundConfig = DEFAULT_CONFIG,
): { score: number; confidence: MatchConfidence; distanceKm: number } | null {
  if (normalise(lost.species) !== normalise(found.species)) {
    return null;
  }

  const distanceKm = haversineDistanceKm(lost.lastKnownLocation, found.location);
  if (distanceKm > config.mediumConfidenceKm) {
    return null;
  }

  let score = 0;
  score += 40; // species match

  const lostBreed = normalise(lost.breed);
  const foundBreed = normalise(found.breed);
  if (lostBreed && foundBreed) {
    score += lostBreed === foundBreed ? 25 : 0;
  }

  const lostColour = normalise(lost.colour);
  const foundColour = normalise(found.colour);
  if (lostColour && foundColour) {
    score += lostColour === foundColour ? 20 : 0;
  }

  if (distanceKm <= config.highConfidenceKm) {
    score += 15;
  } else if (distanceKm <= config.mediumConfidenceKm) {
    score += 5;
  }

  let confidence: MatchConfidence;
  if (score >= 75 && distanceKm <= config.highConfidenceKm) {
    confidence = 'high';
  } else if (score >= 50) {
    confidence = 'medium';
  } else {
    confidence = 'low';
  }

  return { score, confidence, distanceKm };
}

export class LostFoundService {
  private readonly lostReports = new Map<string, LostPetReport>();
  private readonly foundReports = new Map<string, FoundPetReport>();
  private readonly config: LostFoundConfig;
  private readonly deps: LostFoundDeps;

  constructor(deps: LostFoundDeps, config: Partial<LostFoundConfig> = {}) {
    this.deps = deps;
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  async fileLostPetReport(
    input: Omit<
      LostPetReport,
      'id' | 'status' | 'createdAt' | 'expiresAt' | 'reminderSentAt' | 'matchedReportIds' | 'responderIds'
    >,
  ): Promise<LostPetReport> {
    const createdAt = this.now();
    const expiresAt = new Date(createdAt.getTime() + this.config.expiryDays * 24 * 60 * 60 * 1000);

    const report: LostPetReport = {
      ...input,
      id: randomUUID(),
      status: 'active',
      createdAt,
      expiresAt,
      matchedReportIds: [],
      responderIds: [],
    };

    this.lostReports.set(report.id, report);

    const nearbyUsers = await this.deps.getNearbyUsers(
      report.lastKnownLocation,
      this.config.broadcastRadiusKm,
    );

    await Promise.all(
      nearbyUsers
        .filter((user) => user.userId !== report.ownerId)
        .map((user) =>
          this.deps.sendPushNotification({
            userId: user.userId,
            title: `Lost ${report.species} reported nearby`,
            body: `${report.petName} was last seen near you. Can you help?`,
            data: { type: 'lost_pet_report', reportId: report.id },
          }),
        ),
    );

    return report;
  }

  async fileFoundPetReport(
    input: Omit<FoundPetReport, 'id' | 'createdAt' | 'matchedLostReportIds'>,
  ): Promise<{ report: FoundPetReport; matches: MatchResult[] }> {
    const report: FoundPetReport = {
      ...input,
      id: randomUUID(),
      createdAt: this.now(),
      matchedLostReportIds: [],
    };

    this.foundReports.set(report.id, report);

    const matches: MatchResult[] = [];
    for (const lost of this.lostReports.values()) {
      if (lost.status !== 'active') continue;
      const scored = scoreMatch(lost, report, this.config);
      if (!scored) continue;

      matches.push({
        lostReportId: lost.id,
        foundReportId: report.id,
        confidence: scored.confidence,
        score: scored.score,
        distanceKm: scored.distanceKm,
      });

      if (!lost.matchedReportIds.includes(report.id)) {
        lost.matchedReportIds.push(report.id);
      }
      if (!report.matchedLostReportIds.includes(lost.id)) {
        report.matchedLostReportIds.push(lost.id);
      }
      if (!lost.responderIds.includes(report.reporterId)) {
        lost.responderIds.push(report.reporterId);
      }

      await this.deps.sendPushNotification({
        userId: lost.ownerId,
        title: `Possible match for ${lost.petName}`,
        body: `A found ${report.species} report matches with ${scored.confidence} confidence.`,
        data: {
          type: 'found_pet_match',
          lostReportId: lost.id,
          foundReportId: report.id,
          confidence: scored.confidence,
        },
      });
    }

    if (matches.length > 0) {
      const best = matches.reduce((a, b) => (b.score > a.score ? b : a));
      await this.deps.sendPushNotification({
        userId: report.reporterId,
        title: 'Possible match for the pet you found',
        body: `We found a lost pet report with ${best.confidence} confidence.`,
        data: {
          type: 'lost_pet_match',
          foundReportId: report.id,
          lostReportId: best.lostReportId,
          confidence: best.confidence,
        },
      });
    }

    return { report, matches };
  }

  async markPetAsFound(lostReportId: string, ownerId: string): Promise<LostPetReport> {
    const report = this.lostReports.get(lostReportId);
    if (!report) {
      throw new Error(`Lost pet report ${lostReportId} not found`);
    }
    if (report.ownerId !== ownerId) {
      throw new Error('Only the owner can mark this pet as found');
    }

    report.status = 'found';

    const responders = new Set<string>(report.responderIds);
    for (const foundId of report.matchedReportIds) {
      const found = this.foundReports.get(foundId);
      if (found) responders.add(found.reporterId);
    }

    await Promise.all(
      Array.from(responders).map((userId) =>
        this.deps.sendPushNotification({
          userId,
          title: `${report.petName} has been found!`,
          body: 'Thank you for helping. The lost pet report has been closed.',
          data: { type: 'lost_pet_found', reportId: report.id },
        }),
      ),
    );

    return report;
  }

  async processExpirations(): Promise<{ reminded: string[]; expired: string[] }> {
    const now = this.now();
    const reminded: string[] = [];
    const expired: string[] = [];

    for (const report of this.lostReports.values()) {
      if (report.status !== 'active') continue;

      const ageDays = (now.getTime() - report.createdAt.getTime()) / (24 * 60 * 60 * 1000);

      if (ageDays >= this.config.expiryDays) {
        report.status = 'expired';
        expired.push(report.id);
        continue;
      }

      if (ageDays >= this.config.reminderDays && !report.reminderSentAt) {
        report.reminderSentAt = now;
        reminded.push(report.id);
        await this.deps.sendPushNotification({
          userId: report.ownerId,
          title: `Reminder: ${report.petName} report expires soon`,
          body: 'Your lost pet report will expire in 10 days. Mark as found or renew it.',
          data: { type: 'lost_pet_expiry_reminder', reportId: report.id },
        });
      }
    }

    return { reminded, expired };
  }

  getLostReport(id: string): LostPetReport | undefined {
    return this.lostReports.get(id);
  }

  getFoundReport(id: string): FoundPetReport | undefined {
    return this.foundReports.get(id);
  }
}
