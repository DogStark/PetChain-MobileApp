import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  Share,
  Platform,
} from 'react-native';

import HealthScoreChart, {
  type HealthScoreDataPoint,
  type MedicalEvent,
} from '../components/HealthScoreChart';
import WeightChart, { type WeightDataPoint } from '../components/WeightChart';
import type { Appointment } from '../models/Appointment';
import { AppointmentStatus } from '../models/Appointment';
import type { HealthMetricEntry } from '../models/HealthMetric';
import type { Medication } from '../models/Medication';
import { getUpcomingAppointments } from '../services/appointmentService';
import { getHealthMetrics, activityLevelToScore } from '../services/healthMetricService';
import healthScoringServiceV2 from '../services/healthScoringServiceV2';
import type { MedicalRecord } from '../services/medicalRecordService';
import { getMedicalRecords } from '../services/medicalRecordService';
import { getMedications, isMedicationActive } from '../services/medicationService';
import { useSecureScreen } from '../utils/secureScreen';

// ─── Types ─────────────────────────────────────────────────────────────────

interface Props {
  petId: string;
  petName: string;
  onBack: () => void;
  onOpenMetrics: () => void;
  onOpenThresholds?: () => void;
  onBookScreening?: (screeningType: string) => void;
}

interface DashboardData {
  recentRecords: MedicalRecord[];
  activeMedications: Medication[];
  upcomingAppointments: Appointment[];
  latestMetric: HealthMetricEntry | null;
  healthScore: number | null;
  weightHistory: WeightDataPoint[];
  healthScoreHistory: HealthScoreDataPoint[];
  medicalEvents: MedicalEvent[];
}

// ─── Breed Insights ─────────────────────────────────────────────────────────

type RiskLevel = 'low' | 'medium' | 'high';

interface BreedInsight {
  condition: string;
  screeningAge: string;
  riskLevel: RiskLevel;
  screeningType: string;
}

const BREED_INSIGHTS: Record<string, BreedInsight[]> = {
  labrador: [
    { condition: 'Hip Dysplasia', screeningAge: '12 months', riskLevel: 'high', screeningType: 'hip_screening' },
    { condition: 'Elbow Dysplasia', screeningAge: '12 months', riskLevel: 'medium', screeningType: 'elbow_screening' },
    { condition: 'Obesity', screeningAge: '24 months', riskLevel: 'medium', screeningType: 'weight_check' },
  ],
  german_shepherd: [
    { condition: 'Hip Dysplasia', screeningAge: '12 months', riskLevel: 'high', screeningType: 'hip_screening' },
    { condition: 'Degenerative Myelopathy', screeningAge: '36 months', riskLevel: 'medium', screeningType: 'neurological_screening' },
  ],
  golden_retriever: [
    { condition: 'Hip Dysplasia', screeningAge: '12 months', riskLevel: 'high', screeningType: 'hip_screening' },
    { condition: 'Cancer (Lymphoma)', screeningAge: '48 months', riskLevel: 'medium', screeningType: 'cancer_screening' },
  ],
  persian: [
    { condition: 'Polycystic Kidney Disease', screeningAge: '12 months', riskLevel: 'high', screeningType: 'kidney_screening' },
    { condition: 'Respiratory Issues', screeningAge: '6 months', riskLevel: 'medium', screeningType: 'respiratory_screening' },
  ],
  siamese: [
    { condition: 'Dental Disease', screeningAge: '12 months', riskLevel: 'medium', screeningType: 'dental_screening' },
    { condition: 'Amyloidosis', screeningAge: '24 months', riskLevel: 'low', screeningType: 'liver_screening' },
  ],
};

function getBreedInsights(breedCode: string): BreedInsight[] {
  const key = breedCode.trim().toLowerCase().replace(/\s+/g, '_');
  return BREED_INSIGHTS[key] ?? [];
}

const RISK_COLORS: Record<RiskLevel, string> = {
  low: '#2e7d32',
  medium: '#f57f17',
  high: '#c62828',
};

// ─── Health Score Calculation ──────────────────────────────────────────────

/**
 * Computes a 0–100 health score based on:
 *  - Latest temperature proximity to healthy range (38.0–39.2 °C)
 *  - Latest activity level (high = best)
 *  - Whether there are active medications (reduces score slightly)
 */
function computeHealthScore(
  latestMetric: HealthMetricEntry | null,
  activeMedCount: number,
): number | null {
  if (!latestMetric) return null;

  let score = 70; // baseline

  // Temperature component (max ±20 pts)
  if (latestMetric.temperatureC !== undefined) {
    const temp = latestMetric.temperatureC;
    if (temp >= 38.0 && temp <= 39.2) {
      score += 20; // ideal range
    } else if (temp >= 37.5 && temp < 38.0) {
      score += 10; // slightly low
    } else if (temp > 39.2 && temp <= 40.0) {
      score += 5; // slightly elevated
    } else {
      score -= 10; // outside healthy range
    }
  }

  // Activity component (max +10 pts)
  const activityScore = activityLevelToScore(latestMetric.activityLevel);
  if (activityScore !== undefined) {
    score += (activityScore - 1) * 5; // 0, 5, or 10
  }

  // Medication penalty (−3 per active medication, max −15)
  score -= Math.min(activeMedCount * 3, 15);

  return Math.max(0, Math.min(100, Math.round(score)));
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function scoreColor(score: number): string {
  if (score >= 80) return '#2e7d32';
  if (score >= 60) return '#f57f17';
  return '#c62828';
}

function scoreLabel(score: number): string {
  if (score >= 80) return 'Excellent';
  if (score >= 60) return 'Fair';
  return 'Needs Attention';
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function appointmentTypeLabel(type: string): string {
  return type.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

// ─── Sub-components ─────────────────────────────────────────────────────────

// Memoized because it receives simple scalar props and is rendered multiple times
const SectionHeader = React.memo(function SectionHeader({
  title,
  icon,
}: {
  title: string;
  icon: string;
}) {
  return (
    <View style={styles.sectionHeader}>
      <Text style={styles.sectionIcon}>{icon}</Text>
      <Text style={styles.sectionTitle}>{title}</Text>
    </View>
  );
});

// Note: Card is not memoized because it accepts React.ReactNode children, which are always new objects on parent render, making React.memo ineffective here.
function Card({ children }: { children: React.ReactNode }) {
  return <View style={styles.card}>{children}</View>;
}

// Memoized to avoid re-rendering when parent re-renders due to other state changes
const EmptyState = React.memo(function EmptyState({ message }: { message: string }) {
  return <Text style={styles.emptyText}>{message}</Text>;
});

// ─── Main Screen ─────────────────────────────────────────────────────────────

const PetHealthDashboardScreen: React.FC<Props> = ({
  petId,
  petName,
  onBack,
  onOpenMetrics,
  onOpenThresholds,
  onBookScreening,
}) => {
  useSecureScreen();

  const [data, setData] = useState<DashboardData>({
    recentRecords: [],
    activeMedications: [],
    upcomingAppointments: [],
    latestMetric: null,
    healthScore: null,
    weightHistory: [],
    healthScoreHistory: [],
    medicalEvents: [],
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const [recordsResp, medications, appointments, metrics, scoreHistory] = await Promise.all([
        getMedicalRecords(petId, { limit: 100 }).catch(() => ({
          data: [] as MedicalRecord[],
          total: 0,
          page: 1,
          limit: 100,
          totalPages: 1,
        })),
        getMedications().catch(() => [] as Medication[]),
        getUpcomingAppointments(petId).catch(() => [] as Appointment[]),
        getHealthMetrics(petId).catch(() => [] as HealthMetricEntry[]),
        healthScoringServiceV2
          .getScoreHistory(petId, 365)
          .catch(() => [] as HealthScoreDataPoint[]),
      ]);

      const activeMeds = medications.filter((m) => isMedicationActive(m));

      const sortedMetrics = [...metrics].sort(
        (a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime(),
      );
      const latestMetric = sortedMetrics[0] ?? null;

      const sortedRecords = [
        ...(Array.isArray(recordsResp.data) ? recordsResp.data : recordsResp.data?.data || []),
      ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      const healthScore = computeHealthScore(latestMetric, activeMeds.length);

      // Build weight history from metrics
      const weightHistory: WeightDataPoint[] = sortedMetrics
        .filter((m) => m.weightKg !== undefined)
        .map((m) => ({
          date: m.recordedAt,
          weightKg: m.weightKg!,
          note: m.notes,
        }));

      // Build medical events from records for chart annotations
      const medicalEvents: MedicalEvent[] = sortedRecords
        .filter((r) => r.type === 'vaccination' || r.type === 'treatment' || r.type === 'diagnosis')
        .map((r) => ({
          date: r.date,
          type: r.type as 'vaccination' | 'treatment' | 'diagnosis',
          label:
            r.type === 'vaccination'
              ? 'Vaccination'
              : r.type === 'treatment'
                ? 'Treatment'
                : 'Diagnosis',
        }));

      setData({
        recentRecords: sortedRecords.slice(0, 3),
        activeMedications: activeMeds.slice(0, 5),
        upcomingAppointments: appointments
          .filter(
            (a) =>
              a.status !== AppointmentStatus.CANCELLED && a.status !== AppointmentStatus.COMPLETED,
          )
          .slice(0, 3),
        latestMetric,
        healthScore,
        weightHistory,
        healthScoreHistory: scoreHistory,
        medicalEvents,
      });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [petId]);

  useEffect(() => {
    void load();
  }, [load]);

  const breedInsights = getBreedInsights((data as any).breed ?? '');

  const handleBookScreening = useCallback(
    (screeningType: string) => {
      onBookScreening?.(screeningType);
    },
    [onBookScreening],
  );

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color="#2e7d32" />
      </View>
    );
  }

  return (
    <ScrollView
      style={styles.container}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} />
      }
    >
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack}>
          <Text style={styles.backText}>‹ Back</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1}>
          {petName} · Dashboard
        </Text>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <TouchableOpacity
            onPress={onOpenMetrics}
            style={styles.metricsBtn}
            accessibilityRole="button"
            accessibilityLabel="Open health metrics"
          >
            <Text style={styles.metricsBtnText}>Metrics</Text>
          </TouchableOpacity>
          {onOpenThresholds ? (
            <TouchableOpacity
              onPress={onOpenThresholds}
              style={styles.metricsBtn}
              accessibilityRole="button"
              accessibilityLabel="Configure health thresholds"
            >
              <Text style={styles.metricsBtnText}>Thresholds</Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            onPress={() => void Share.share({ message: `${petName} health dashboard` })}
            style={styles.metricsBtn}
            accessibilityRole="button"
            accessibilityLabel="Share health dashboard"
          >
            <Text style={styles.metricsBtnText}>Share</Text>
          </TouchableOpacity>
        </View>
      </View>

      {data.healthScore !== null && (
        <Card>
          <Text style={styles.scoreLabel}>Health Score</Text>
          <Text style={[styles.scoreValue, { color: scoreColor(data.healthScore) }]}>
            {data.healthScore}
          </Text>
          <Text style={styles.scoreSub}>{scoreLabel(data.healthScore)}</Text>
        </Card>
      )}

      <SectionHeader title="Breed Insights" icon="🧬" />
      {breedInsights.length === 0 ? (
        <EmptyState message="No breed-specific insights available." />
      ) : (
        breedInsights.map((insight, idx) => (
          <Card key={`${insight.condition}-${idx}`}>
            <View style={styles.insightRow}>
              <Text style={styles.insightCondition}>{insight.condition}</Text>
              <View style={[styles.riskBadge, { backgroundColor: RISK_COLORS[insight.riskLevel] }]}>
                <Text style={styles.riskBadgeText}>{insight.riskLevel.toUpperCase()}</Text>
              </View>
            </View>
            <Text style={styles.insightMeta}>Recommended screening: {insight.screeningAge}</Text>
            <TouchableOpacity
              style={styles.ctaButton}
              onPress={() => handleBookScreening(insight.screeningType)}
            >
              <Text style={styles.ctaButtonText}>Book Screening</Text>
            </TouchableOpacity>
          </Card>
        ))
      )}

      <SectionHeader title="Weight" icon="⚖️" />
      {data.weightHistory.length > 0 ? (
        <WeightChart data={data.weightHistory} />
      ) : (
        <EmptyState message="No weight data yet." />
      )}

      <SectionHeader title="Health Score History" icon="📈" />
      {data.healthScoreHistory.length > 0 ? (
        <HealthScoreChart data={data.healthScoreHistory} events={data.medicalEvents} />
      ) : (
        <EmptyState message="No health score history yet." />
      )}

      <SectionHeader title="Upcoming Appointments" icon="📅" />
      {data.upcomingAppointments.length === 0 ? (
        <EmptyState message="No upcoming appointments." />
      ) : (
        data.upcomingAppointments.map((a) => (
          <Card key={a.id}>
            <Text style={styles.insightCondition}>{appointmentTypeLabel(a.type)}</Text>
            <Text style={styles.insightMeta}>{formatDate(a.date)}</Text>
          </Card>
        ))
      )}

      <TouchableOpacity style={styles.metricsButton} onPress={onOpenMetrics}>
        <Text style={styles.metricsButtonText}>View Health Metrics</Text>
      </TouchableOpacity>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f5f5f5' },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 16,
    backgroundColor: '#fff',
  },
  backText: { color: '#2e7d32', fontSize: 16 },
  title: { fontSize: 18, fontWeight: '600' },
  shareText: { color: '#2e7d32', fontSize: 16 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 16 },
  sectionIcon: { fontSize: 18, marginRight: 6 },
  sectionTitle: { fontSize: 16, fontWeight: '600' },
  card: {
    backgroundColor: '#fff',
    marginHorizontal: 16,
    marginTop: 8,
    padding: 16,
    borderRadius: 12,
  },
  scoreLabel: { fontSize: 14, color: '#666' },
  scoreValue: { fontSize: 40, fontWeight: '700' },
  scoreSub: { fontSize: 14, color: '#666' },
  emptyText: { padding: 16, color: '#888' },
  insightRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  insightCondition: { fontSize: 15, fontWeight: '600', flex: 1 },
  insightMeta: { fontSize: 13, color: '#666', marginTop: 4 },
  riskBadge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8 },
  riskBadgeText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  ctaButton: {
    marginTop: 10,
    backgroundColor: '#2e7d32',
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: 'center',
  },
  ctaButtonText: { color: '#fff', fontWeight: '600' },
  metricsButton: {
    margin: 16,
    backgroundColor: '#2e7d32',
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: 'center',
  },
  metricsButtonText: { color: '#fff', fontWeight: '600' },
});

export default PetHealthDashboardScreen;
