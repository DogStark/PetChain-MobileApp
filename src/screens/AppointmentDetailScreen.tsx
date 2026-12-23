import React, { useMemo, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  SafeAreaView,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';

import { getPetById } from '../services/petService';
import { generateAppointmentCheckinQRCode } from '../services/qrService';
import { recordCarePlanAcknowledgement } from '../services/auditTrailService';

interface CarePlanTask {
  id: string;
  title: string;
  details: string;
}

interface CarePlanAcknowledgementRecord {
  taskId: string;
  taskTitle: string;
  completedByUserId: string;
  completedAt: string;
}

interface AppointmentDetailScreenProps {
  route: {
    params: {
      appointmentId: string;
      petId: string;
      appointmentTitle?: string;
      appointmentDate?: string;
      currentUserId?: string;
      viewerRole?: 'owner' | 'vet';
    };
  };
}

const DEFAULT_CARE_PLAN_TASKS: CarePlanTask[] = [
  { id: 'task-medication', title: 'Give prescribed medication', details: 'Confirm dose was given after visit.' },
  { id: 'task-rest', title: 'Provide rest and hydration', details: 'Limit activity for 24 hours.' },
  { id: 'task-followup', title: 'Schedule follow-up check', details: 'Book the next visit if symptoms persist.' },
];

// Minimal patient summary used by the vet-facing completion overview.
const PATIENT_COMPLETION_BASELINE: Record<string, { petLabel: string; completed: number; total: number }> = {
  'pet-1': { petLabel: 'Buddy', completed: 2, total: 3 },
  'pet-2': { petLabel: 'Milo', completed: 3, total: 3 },
};

const AppointmentDetailScreen: React.FC<AppointmentDetailScreenProps> = ({ route }) => {
  const {
    appointmentId,
    petId,
    appointmentTitle,
    appointmentDate,
    currentUserId = 'current-user',
    viewerRole = 'owner',
  } = route.params;
  const { t } = useTranslation();
  const itemName = t('appointments.item_name');

  const [loading, setLoading] = useState(false);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [qrPayload, setQrPayload] = useState<string | null>(null);
  const [modalVisible, setModalVisible] = useState(false);
  const [acknowledgements, setAcknowledgements] = useState<CarePlanAcknowledgementRecord[]>([]);

  const completedTaskIds = useMemo(
    () => new Set(acknowledgements.map((entry) => entry.taskId)),
    [acknowledgements],
  );

  const completionRate = useMemo(() => {
    if (DEFAULT_CARE_PLAN_TASKS.length === 0) return 0;
    return Math.round((completedTaskIds.size / DEFAULT_CARE_PLAN_TASKS.length) * 100);
  }, [completedTaskIds]);

  const patientCompletionOverview = useMemo(() => {
    const overview = { ...PATIENT_COMPLETION_BASELINE };
    overview[petId] = {
      petLabel: overview[petId]?.petLabel ?? 'Current patient',
      completed: completedTaskIds.size,
      total: DEFAULT_CARE_PLAN_TASKS.length,
    };

    return Object.entries(overview).map(([id, value]) => ({
      petId: id,
      ...value,
      rate: value.total === 0 ? 0 : Math.round((value.completed / value.total) * 100),
    }));
  }, [completedTaskIds.size, petId]);

  const onShowQR = async () => {
    try {
      setLoading(true);
      // Ensure pet exists locally / fetch
      await getPetById(petId);

      const { payload, imageUrl } = await generateAppointmentCheckinQRCode(petId, appointmentId, {
        imageSize: 600,
      });

      setQrPayload(payload);
      setQrUrl(imageUrl);
      setModalVisible(true);
      AccessibilityInfo.announceForAccessibility(
        t('accessibility.announcements.save_success', { item: itemName }),
      );
    } catch (err) {
      Alert.alert('Unable to generate QR', String(err));
      AccessibilityInfo.announceForAccessibility(
        t('accessibility.announcements.save_error', { item: itemName }),
      );
    } finally {
      setLoading(false);
      AccessibilityInfo.announceForAccessibility(
        t('accessibility.announcements.loading_complete', { item: itemName }),
      );
    }
  };

  const onShare = async () => {
    if (!qrUrl) return;
    try {
      await Share.share({
        message: `Check-in QR: ${qrUrl}`,
        url: qrUrl,
        title: 'PetChain Check-in QR',
      });
    } catch (err) {
      // ignore
    }
  };

  const onCompleteTask = async (task: CarePlanTask) => {
    if (completedTaskIds.has(task.id)) return;

    const acknowledgement: CarePlanAcknowledgementRecord = {
      taskId: task.id,
      taskTitle: task.title,
      completedByUserId: currentUserId,
      completedAt: new Date().toISOString(),
    };

    setAcknowledgements((prev) => [...prev, acknowledgement]);

    // Record completion in the HIPAA audit trail.
    await recordCarePlanAcknowledgement({
      taskId: task.id,
      appointmentId,
      petId,
      taskTitle: task.title,
      completedByUserId: acknowledgement.completedByUserId,
      completedAt: acknowledgement.completedAt,
    });
  };

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text style={styles.title}>{appointmentTitle ?? 'Appointment'}</Text>
          <Text style={styles.subtitle}>{appointmentDate ?? ''}</Text>
        </View>

        <View style={styles.section}>
          <TouchableOpacity style={styles.button} onPress={onShowQR} accessibilityRole="button">
            {loading ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={styles.buttonText}>Show Check-in QR</Text>
            )}
          </TouchableOpacity>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Care plan tasks</Text>
          <Text style={styles.sectionSubtitle}>
            Mark tasks complete to record who acknowledged them and when.
          </Text>

          {DEFAULT_CARE_PLAN_TASKS.map((task) => {
            const record = acknowledgements.find((entry) => entry.taskId === task.id);
            const completed = Boolean(record);
            return (
              <View key={task.id} style={styles.taskCard}>
                <View style={styles.taskHeader}>
                  <Text style={styles.taskTitle}>{task.title}</Text>
                  <Text style={[styles.badge, completed ? styles.badgeDone : styles.badgePending]}>
                    {completed ? 'Completed' : 'Pending'}
                  </Text>
                </View>
                <Text style={styles.taskDetails}>{task.details}</Text>
                {record ? (
                  <Text style={styles.taskMeta}>
                    Acknowledged by {record.completedByUserId} on {new Date(record.completedAt).toLocaleString()}
                  </Text>
                ) : (
                  <TouchableOpacity
                    style={styles.completeButton}
                    onPress={() => void onCompleteTask(task)}
                    accessibilityRole="button"
                  >
                    <Text style={styles.completeButtonText}>Mark complete</Text>
                  </TouchableOpacity>
                )}
              </View>
            );
          })}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Acknowledgement history</Text>
          {acknowledgements.length === 0 ? (
            <Text style={styles.emptyText}>No care-plan tasks have been acknowledged yet.</Text>
          ) : (
            acknowledgements.map((record) => (
              <View key={`${record.taskId}-${record.completedAt}`} style={styles.historyRow}>
                <Text style={styles.historyTitle}>{record.taskTitle}</Text>
                <Text style={styles.historyMeta}>
                  {record.completedByUserId} • {new Date(record.completedAt).toLocaleString()}
                </Text>
              </View>
            ))
          )}
        </View>

        {viewerRole === 'vet' ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Vet completion overview</Text>
            <Text style={styles.sectionSubtitle}>
              Completion rates across patients for assigned care-plan tasks.
            </Text>
            <Text style={styles.summaryMetric}>Current patient completion: {completionRate}%</Text>
            {patientCompletionOverview.map((patient) => (
              <View key={patient.petId} style={styles.historyRow}>
                <Text style={styles.historyTitle}>{patient.petLabel}</Text>
                <Text style={styles.historyMeta}>
                  {patient.completed}/{patient.total} tasks complete ({patient.rate}%)
                </Text>
              </View>
            ))}
          </View>
        ) : null}
      </ScrollView>

      <Modal
        visible={modalVisible}
        animationType="slide"
        onRequestClose={() => setModalVisible(false)}
      >
        <SafeAreaView style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <TouchableOpacity onPress={() => setModalVisible(false)} style={styles.closeButton}>
              <Text style={styles.closeText}>Close</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={onShare} style={styles.shareButton}>
              <Text style={styles.shareText}>Share</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.qrContainer}>
            {qrUrl ? (
              <Image source={{ uri: qrUrl }} style={styles.qrImage} resizeMode="contain" />
            ) : (
              <ActivityIndicator size="large" />
            )}
            <Text style={styles.expiryText}>QR expires in 24 hours from generation</Text>
            {qrPayload ? <Text style={styles.payloadText}>Payload: {qrPayload}</Text> : null}
          </View>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#ffffff' },
  content: { paddingBottom: 24 },
  header: { padding: 20, borderBottomWidth: 1, borderColor: '#eee' },
  title: { fontSize: 20, fontWeight: '600' },
  subtitle: { marginTop: 6, color: '#6b7280' },
  section: { paddingHorizontal: 20, paddingTop: 20 },
  sectionTitle: { fontSize: 18, fontWeight: '600', color: '#111827' },
  sectionSubtitle: { marginTop: 4, marginBottom: 12, color: '#6b7280' },
  body: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  button: {
    backgroundColor: '#10B981',
    paddingHorizontal: 28,
    paddingVertical: 14,
    borderRadius: 10,
    alignItems: 'center',
  },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  taskCard: {
    borderWidth: 1,
    borderColor: '#e5e7eb',
    borderRadius: 10,
    padding: 14,
    marginBottom: 12,
    backgroundColor: '#f9fafb',
  },
  taskHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  taskTitle: { fontSize: 15, fontWeight: '600', color: '#111827', flex: 1, paddingRight: 8 },
  taskDetails: { marginTop: 6, color: '#4b5563' },
  taskMeta: { marginTop: 10, color: '#047857', fontSize: 12 },
  badge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, fontSize: 12, overflow: 'hidden' },
  badgeDone: { backgroundColor: '#d1fae5', color: '#065f46' },
  badgePending: { backgroundColor: '#fef3c7', color: '#92400e' },
  completeButton: {
    marginTop: 10,
    alignSelf: 'flex-start',
    backgroundColor: '#111827',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  completeButtonText: { color: '#fff', fontWeight: '600', fontSize: 13 },
  emptyText: { color: '#6b7280', marginTop: 8 },
  historyRow: {
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#f3f4f6',
  },
  historyTitle: { fontSize: 14, fontWeight: '500', color: '#111827' },
  historyMeta: { marginTop: 4, color: '#6b7280', fontSize: 12 },
  summaryMetric: { fontSize: 14, fontWeight: '600', color: '#065f46', marginBottom: 8 },
  modalContainer: { flex: 1, backgroundColor: '#000' },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    padding: 16,
    alignItems: 'center',
  },
  closeButton: {},
  closeText: { color: '#fff', fontSize: 16 },
  shareButton: {},
  shareText: { color: '#fff', fontSize: 16 },
  qrContainer: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  qrImage: { width: '92%', height: '70%' },
  expiryText: { color: '#fff', marginTop: 12 },
  payloadText: { color: '#d1d5db', marginTop: 8, paddingHorizontal: 16, fontSize: 12 },
});

export default AppointmentDetailScreen;
