import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';

import { getPetById } from '../services/petService';
import { generateAppointmentCheckinQRCode } from '../services/qrService';
import {
  completeCarePlanTask,
  createCarePlanTask,
  getCarePlanTasks,
  type CarePlanTask,
} from '../services/appointmentService';
import { recordCarePlanAcknowledgement } from '../services/auditTrailService';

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
      appointmentStatus?: string;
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
    appointmentStatus,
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

  const [tasks, setTasks] = useState<CarePlanTask[]>([]);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [showCarePlanForm, setShowCarePlanForm] = useState(appointmentStatus === 'completed');
  const [description, setDescription] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [assignedCaregiver, setAssignedCaregiver] = useState('');
  const [reminderAt, setReminderAt] = useState('');
  const [savingTask, setSavingTask] = useState(false);

  const loadTasks = useCallback(async () => {
    setTasksLoading(true);
    try {
      const data = await getCarePlanTasks(appointmentId, true);
      setTasks(data);
    } catch {
      // Keep screen usable even if task history cannot be loaded.
    } finally {
      setTasksLoading(false);
    }
  }, [appointmentId]);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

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
    } catch {
      // ignore
    }
  };

  const onAddTask = async () => {
    if (!description.trim()) {
      Alert.alert('Task description required', 'Please describe the care task.');
      return;
    }
    setSavingTask(true);
    try {
      await createCarePlanTask(appointmentId, {
        description: description.trim(),
        dueDate: dueDate.trim() || undefined,
        assignedCaregiver: assignedCaregiver.trim() || undefined,
        reminderAt: reminderAt.trim() || undefined,
      });
      setDescription('');
      setDueDate('');
      setAssignedCaregiver('');
      setReminderAt('');
      await loadTasks();
      Alert.alert('Care plan task saved', 'The task was added to this appointment.');
    } catch (err) {
      Alert.alert('Could not save task', String(err));
    } finally {
      setSavingTask(false);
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

  const activeTasks = tasks.filter((task) => !task.completedAt && !task.archivedAt);
  const archivedTasks = tasks.filter((task) => !!task.completedAt || !!task.archivedAt);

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

          <TouchableOpacity
            style={[styles.button, styles.secondaryButton]}
            onPress={() => setShowCarePlanForm((v) => !v)}
            accessibilityRole="button"
            testID="toggle-care-plan-form"
          >
            <Text style={styles.buttonText}>
              {showCarePlanForm ? 'Hide Care Plan' : 'Add Post-Visit Care Plan'}
            </Text>
          </TouchableOpacity>
        </View>

        {showCarePlanForm && (
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>Post-visit care plan</Text>
            <Text style={styles.helperText}>
              Capture care instructions as actionable tasks when the visit is completed.
            </Text>
            <TextInput
              style={styles.input}
              placeholder="Task description (e.g. Give antibiotic twice daily)"
              value={description}
              onChangeText={setDescription}
              testID="care-plan-description"
            />
            <TextInput
              style={styles.input}
              placeholder="Due date (YYYY-MM-DD)"
              value={dueDate}
              onChangeText={setDueDate}
              testID="care-plan-due-date"
            />
            <TextInput
              style={styles.input}
              placeholder="Assigned caregiver"
              value={assignedCaregiver}
              onChangeText={setAssignedCaregiver}
              testID="care-plan-caregiver"
            />
            <TextInput
              style={styles.input}
              placeholder="Reminder (ISO datetime, optional)"
              value={reminderAt}
              onChangeText={setReminderAt}
              testID="care-plan-reminder"
            />
            <TouchableOpacity style={styles.button} onPress={onAddTask} disabled={savingTask}>
              {savingTask ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>Save Task</Text>}
            </TouchableOpacity>
          </View>
        )}

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Care plan tasks</Text>
          {tasksLoading ? <ActivityIndicator /> : null}
          {!tasksLoading && activeTasks.length === 0 && archivedTasks.length === 0 ? (
            <Text style={styles.helperText}>No care plan tasks yet.</Text>
          ) : null}
          {activeTasks.map((task) => (
            <View key={task.id} style={styles.taskRow}>
              <View style={styles.taskMain}>
                <Text style={styles.taskTitle}>{task.description}</Text>
                {task.dueDate ? <Text style={styles.taskMeta}>Due: {task.dueDate}</Text> : null}
                {task.assignedCaregiver ? <Text style={styles.taskMeta}>Caregiver: {task.assignedCaregiver}</Text> : null}
                {task.reminderAt ? <Text style={styles.taskMeta}>Reminder: {task.reminderAt}</Text> : null}
              </View>
              <TouchableOpacity onPress={() => void onCompleteTask(task.id)} style={styles.completeButton}>
                <Text style={styles.completeButtonText}>Done</Text>
              </TouchableOpacity>
            </View>
          ))}

          {archivedTasks.length > 0 && (
            <View style={styles.historyBlock}>
              <Text style={styles.historyTitle}>Completed task history</Text>
              {archivedTasks.map((task) => (
                <View key={task.id} style={styles.historyRow}>
                  <Text style={styles.taskTitle}>{task.description}</Text>
                  <Text style={styles.taskMeta}>
                    Completed: {task.completedAt ?? task.archivedAt ?? 'yes'}
                  </Text>
                </View>
              ))}
            </View>
          )}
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
    minWidth: 240,
  },
  secondaryButton: { backgroundColor: '#2563EB' },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  card: {
    marginHorizontal: 16,
    marginTop: 16,
    padding: 16,
    borderRadius: 12,
    backgroundColor: '#F9FAFB',
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  sectionTitle: { fontSize: 18, fontWeight: '700', marginBottom: 8, color: '#111827' },
  helperText: { color: '#6B7280', marginBottom: 12 },
  input: {
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 8,
    padding: 12,
    marginBottom: 10,
    backgroundColor: '#fff',
  },
  taskCard: {
    borderWidth: 1,
    borderColor: '#e5e7eb',
    borderRadius: 10,
    padding: 14,
    marginBottom: 12,
    backgroundColor: '#f9fafb',
  },
  taskHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  taskRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: '#E5E7EB',
  },
  taskMain: { flex: 1, paddingRight: 12 },
  taskTitle: { fontSize: 15, fontWeight: '600', color: '#111827', flex: 1, paddingRight: 8 },
  taskDetails: { marginTop: 6, color: '#4b5563' },
  taskMeta: { color: '#6B7280', marginTop: 2, fontSize: 12 },
  badge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, fontSize: 12, overflow: 'hidden' },
  badgeDone: { backgroundColor: '#d1fae5', color: '#065f46' },
  badgePending: { backgroundColor: '#fef3c7', color: '#92400e' },
  completeButton: { backgroundColor: '#059669', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  completeButtonText: { color: '#fff', fontWeight: '600' },
  emptyText: { color: '#6b7280', marginTop: 8 },
  historyBlock: { marginTop: 16, paddingTop: 12, borderTopWidth: 1, borderTopColor: '#D1D5DB' },
  historyTitle: { fontSize: 15, fontWeight: '700', marginBottom: 8, color: '#374151' },
  historyRow: { paddingVertical: 8, borderTopWidth: 1, borderTopColor: '#E5E7EB' },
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
