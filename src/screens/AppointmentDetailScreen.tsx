import React, { useCallback, useEffect, useState } from 'react';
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

interface AppointmentDetailScreenProps {
  route: {
    params: {
      appointmentId: string;
      petId: string;
      appointmentTitle?: string;
      appointmentDate?: string;
      appointmentStatus?: string;
    };
  };
}

const AppointmentDetailScreen: React.FC<AppointmentDetailScreenProps> = ({ route }) => {
  const { appointmentId, petId, appointmentTitle, appointmentDate, appointmentStatus } = route.params;
  const { t } = useTranslation();
  const itemName = t('appointments.item_name');

  const [loading, setLoading] = useState(false);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [qrPayload, setQrPayload] = useState<string | null>(null);
  const [modalVisible, setModalVisible] = useState(false);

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

  const onCompleteTask = async (taskId: string) => {
    try {
      await completeCarePlanTask(appointmentId, taskId);
      await loadTasks();
    } catch (err) {
      Alert.alert('Could not complete task', String(err));
    }
  };

  const activeTasks = tasks.filter((task) => !task.completedAt && !task.archivedAt);
  const archivedTasks = tasks.filter((task) => !!task.completedAt || !!task.archivedAt);

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.scrollContent}>
        <View style={styles.header}>
          <Text style={styles.title}>{appointmentTitle ?? 'Appointment'}</Text>
          <Text style={styles.subtitle}>{appointmentDate ?? ''}</Text>
        </View>

        <View style={styles.body}>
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
          </View>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#ffffff' },
  scrollContent: { paddingBottom: 32 },
  header: { padding: 20, borderBottomWidth: 1, borderColor: '#eee' },
  title: { fontSize: 20, fontWeight: '600' },
  subtitle: { marginTop: 6, color: '#6b7280' },
  body: { padding: 20, alignItems: 'center', gap: 12 },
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
  taskRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: '#E5E7EB',
  },
  taskMain: { flex: 1, paddingRight: 12 },
  taskTitle: { fontSize: 15, fontWeight: '600', color: '#111827' },
  taskMeta: { color: '#6B7280', marginTop: 2, fontSize: 12 },
  completeButton: { backgroundColor: '#059669', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  completeButtonText: { color: '#fff', fontWeight: '600' },
  historyBlock: { marginTop: 16, paddingTop: 12, borderTopWidth: 1, borderTopColor: '#D1D5DB' },
  historyTitle: { fontSize: 15, fontWeight: '700', marginBottom: 8, color: '#374151' },
  historyRow: { paddingVertical: 8, borderTopWidth: 1, borderTopColor: '#E5E7EB' },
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
});

export default AppointmentDetailScreen;
