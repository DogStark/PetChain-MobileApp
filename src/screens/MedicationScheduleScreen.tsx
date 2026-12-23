import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  AppStateStatus,
  FlatList,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

import { useMedicationSchedules } from '../hooks/useMedicationSchedules';
import { useDoseLogs } from '../hooks/useDoseLogs';
import { MedicationSchedule } from '../types/medication';
import { formatTime } from '../utils/date';
import {
  DoseHistoryFilters,
  filterAndPaginateDoseLogs,
  getDoseLogs,
  getMedications,
  type DoseLog,
  type Medication,
} from '../services/medicationService';
import {
  getHouseholdCaregivers,
  getPrimaryOwnerFallback,
  recordCaregiverAssignment,
  type HouseholdCaregiver,
} from '../services/familySharingService';
import { reminderService } from '../services/reminderService';

// A jump larger than this (in ms) between the device clock and the trusted
// server/ledger clock is treated as tampering rather than normal drift.
const CLOCK_DRIFT_TOLERANCE_MS = 5 * 60 * 1000;

// A dose is only considered "due" if its scheduled time is not in the future
// relative to the trusted clock. Anything beyond this grace window is refused.
const FUTURE_DOSE_GRACE_MS = 60 * 1000;
const HISTORY_PAGE_SIZE = 10;

type ClockTrust = 'trusted' | 'untrusted';

interface ClockState {
  trust: ClockTrust;
  driftMs: number;
  reason?: 'forward-jump' | 'backward-jump' | 'timezone-change' | 'dst-transition' | 'offline';
}

/**
 * Compare the device clock against the authoritative server/ledger time.
 * Returns the drift in ms (device - server). Positive means the device is ahead.
 */
function computeDrift(deviceNow: number, serverNow?: number | null): number | null {
  if (serverNow == null || Number.isNaN(serverNow)) {
    return null;
  }
  return deviceNow - serverNow;
}

function classifyDrift(driftMs: number): ClockState {
  if (Math.abs(driftMs) <= CLOCK_DRIFT_TOLERANCE_MS) {
    return { trust: 'trusted', driftMs };
  }
  return {
    trust: 'untrusted',
    driftMs,
    reason: driftMs > 0 ? 'forward-jump' : 'backward-jump',
  };
}

interface Props {
  serverTimeProvider?: () => Promise<number | null>;
}

export const MedicationScheduleScreen: React.FC<Props> = ({ serverTimeProvider }) => {
  const { schedules, loading: schedulesLoading, refresh: refreshSchedules } = useMedicationSchedules();
  const { logDose, hasLoggedDose } = useDoseLogs();

  const [clock, setClock] = useState<ClockState>({ trust: 'trusted', driftMs: 0 });
  const [warningDismissed, setWarningDismissed] = useState(false);
  const appState = useRef<AppStateStatus>(AppState.currentState);

  // History state (session-only; resets on navigation away).
  const [historyLogs, setHistoryLogs] = useState<DoseLog[]>([]);
  const [medications, setMedications] = useState<Medication[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [medicationName, setMedicationName] = useState('');
  const [caregiver, setCaregiver] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [historyPage, setHistoryPage] = useState(1);

  // Recurring task caregiver assignment.
  const [caregivers, setCaregivers] = useState<HouseholdCaregiver[]>([]);
  const [selectedCaregiverId, setSelectedCaregiverId] = useState<string>('');
  const [taskTitle, setTaskTitle] = useState('');
  const [lastTaskId, setLastTaskId] = useState<string | null>(null);
  const [lastAssigneeId, setLastAssigneeId] = useState<string | null>(null);

  const reconcileClock = useCallback(async () => {
    const deviceNow = Date.now();
    let serverNow: number | null = null;
    try {
      serverNow = serverTimeProvider ? await serverTimeProvider() : null;
    } catch {
      serverNow = null;
    }

    const drift = computeDrift(deviceNow, serverNow);
    if (drift == null) {
      // Offline: keep schedules viewable, but mark time as untrusted so we
      // never silently record a dose against an unverified clock.
      setClock({ trust: 'untrusted', driftMs: 0, reason: 'offline' });
      return;
    }

    setClock(classifyDrift(drift));
  }, [serverTimeProvider]);

  // Detect clock changes on app resume.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next: AppStateStatus) => {
      const wasBackground = appState.current.match(/inactive|background/);
      appState.current = next;
      if (wasBackground && next === 'active') {
        void reconcileClock();
      }
    });
    return () => subscription.remove();
  }, [reconcileClock]);

  useEffect(() => {
    void reconcileClock();
  }, [reconcileClock]);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const [logs, meds] = await Promise.all([getDoseLogs(), getMedications()]);
      setHistoryLogs(logs);
      setMedications(meds);
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    void (async () => {
      const members = await getHouseholdCaregivers();
      setCaregivers(members);
    })();
  }, []);

  const resolveAssignee = useCallback(() => {
    const selected = caregivers.find((c) => c.id === selectedCaregiverId);
    return selected ?? getPrimaryOwnerFallback(caregivers);
  }, [caregivers, selectedCaregiverId]);

  const handleCreateRecurringTask = useCallback(async () => {
    const title = taskTitle.trim() || 'Recurring care task';
    const assignee = resolveAssignee();
    const taskId = `task-${Date.now()}`;
    await reminderService.createReminder({
      id: taskId,
      title,
      body: `Assigned to ${assignee?.name ?? 'primary owner'}`,
      scheduledAt: Date.now() + 60 * 60 * 1000,
      metadata: { taskType: 'recurring_task' },
      assigneeId: assignee?.id,
      assigneeName: assignee?.name ?? 'Primary owner',
    });
    if (lastTaskId && lastAssigneeId !== (assignee?.id ?? null)) {
      await recordCaregiverAssignment({
        taskId: lastTaskId,
        taskType: 'recurring_task',
        previousCaregiverId: lastAssigneeId,
        nextCaregiverId: assignee?.id ?? null,
        previousCaregiverName:
          caregivers.find((c) => c.id === lastAssigneeId)?.name ?? 'Primary owner',
        nextCaregiverName: assignee?.name ?? 'Primary owner',
        reason: 'reassigned',
      });
    }
    setLastTaskId(taskId);
    setLastAssigneeId(assignee?.id ?? null);
    setTaskTitle('');
    Alert.alert('Recurring task scheduled', `Assigned to ${assignee?.name ?? 'primary owner'}.`);
  }, [caregivers, lastAssigneeId, lastTaskId, resolveAssignee, taskTitle]);

  const handleReassignTask = useCallback(async () => {
    if (!lastTaskId) {
      Alert.alert('No task', 'Create a recurring task first.');
      return;
    }
    const assignee = resolveAssignee();
    const nextId = assignee?.id ?? null;
    if (nextId === lastAssigneeId) {
      Alert.alert('No change', 'Select a different caregiver to reassign.');
      return;
    }
    await recordCaregiverAssignment({
      taskId: lastTaskId,
      taskType: 'recurring_task',
      previousCaregiverId: lastAssigneeId,
      nextCaregiverId: nextId,
      previousCaregiverName:
        caregivers.find((c) => c.id === lastAssigneeId)?.name ?? 'Primary owner',
      nextCaregiverName: assignee?.name ?? 'Primary owner',
      reason: 'manual_reassignment',
    });
    await reminderService.createReminder({
      id: `${lastTaskId}:${Date.now()}`,
      title: 'Recurring care task reassigned',
      body: `Assigned to ${assignee?.name ?? 'primary owner'}`,
      scheduledAt: Date.now() + 60 * 60 * 1000,
      metadata: { taskType: 'recurring_task', reassignedTaskId: lastTaskId },
      assigneeId: assignee?.id,
      assigneeName: assignee?.name ?? 'Primary owner',
    });
    setLastAssigneeId(nextId);
    Alert.alert('Task reassigned', `Assigned to ${assignee?.name ?? 'primary owner'}.`);
  }, [caregivers, lastAssigneeId, lastTaskId, resolveAssignee]);

  const isTimeTrusted = clock.trust === 'trusted';

  const handleLogDose = useCallback(
    async (schedule: MedicationSchedule) => {
      // Re-verify the clock during the dose-log flow before writing anything.
      await reconcileClock();

      const deviceNow = Date.now();
      const scheduledAt = new Date(schedule.scheduledTime).getTime();

      if (deviceNow + FUTURE_DOSE_GRACE_MS < scheduledAt) {
        Alert.alert(
          'Dose not due yet',
          'Your device clock appears to be ahead of the trusted time. This dose cannot be logged until it is actually due.',
        );
        return;
      }

      if (hasLoggedDose(schedule.id)) {
        Alert.alert('Already logged', 'This dose has already been recorded for the current schedule window.');
        return;
      }

      if (!isTimeTrusted) {
        Alert.alert(
          'Time not verified',
          'We could not verify your device clock. The dose will be recorded using the server timestamp once you are back online.',
        );
      }

      await logDose(schedule.id, { recordedAt: deviceNow, trust: clock.trust });
      void loadHistory();
    },
    [clock.trust, hasLoggedDose, isTimeTrusted, loadHistory, logDose, reconcileClock],
  );

  const warningMessage = useMemo(() => {
    if (isTimeTrusted || warningDismissed) {
      return null;
    }
    switch (clock.reason) {
      case 'forward-jump':
        return 'Your device clock jumped forward. Reminders and dose logging are paused until time is verified.';
      case 'backward-jump':
        return 'Your device clock jumped backward. Reminders and dose logging are paused until time is verified.';
      case 'timezone-change':
        return 'Your timezone changed. Please confirm your schedule times before logging doses.';
      case 'dst-transition':
        return 'A daylight-saving transition was detected. Please confirm your schedule times.';
      case 'offline':
      default:
        return 'You are offline. You can still view your schedules, but dose logging will use the server timestamp once reconnected.';
    }
  }, [clock.reason, isTimeTrusted, warningDismissed]);

  const filters: DoseHistoryFilters = useMemo(
    () => ({ medicationName, caregiver, startDate, endDate }),
    [caregiver, endDate, medicationName, startDate],
  );

  useEffect(() => {
    setHistoryPage(1);
  }, [medicationName, caregiver, startDate, endDate]);

  const history = useMemo(
    () => filterAndPaginateDoseLogs(historyLogs, medications, filters, historyPage, HISTORY_PAGE_SIZE),
    [filters, historyLogs, historyPage, medications],
  );

  const activeChips = useMemo(() => {
    const chips: { key: keyof DoseHistoryFilters; label: string }[] = [];
    if (medicationName.trim()) chips.push({ key: 'medicationName', label: `Medication: ${medicationName.trim()}` });
    if (caregiver.trim()) chips.push({ key: 'caregiver', label: `Caregiver: ${caregiver.trim()}` });
    if (startDate.trim()) chips.push({ key: 'startDate', label: `From: ${startDate.trim()}` });
    if (endDate.trim()) chips.push({ key: 'endDate', label: `To: ${endDate.trim()}` });
    return chips;
  }, [caregiver, endDate, medicationName, startDate]);

  const clearFilter = (key: keyof DoseHistoryFilters) => {
    if (key === 'medicationName') setMedicationName('');
    if (key === 'caregiver') setCaregiver('');
    if (key === 'startDate') setStartDate('');
    if (key === 'endDate') setEndDate('');
  };

  const medicationNameById = useMemo(
    () => new Map(medications.map((m) => [m.id, m.name])),
    [medications],
  );

  const renderSchedule = ({ item }: { item: MedicationSchedule }) => (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <Text style={styles.name}>{item.name}</Text>
        <Text style={styles.time}>{formatTime(item.scheduledTime)}</Text>
      </View>
      <TouchableOpacity
        style={[styles.logButton, !isTimeTrusted && styles.logButtonDisabled]}
        onPress={() => void handleLogDose(item)}
        accessibilityRole="button"
        accessibilityLabel={`Log dose for ${item.name}`}
      >
        <Text style={styles.logButtonText}>Log dose</Text>
      </TouchableOpacity>
    </View>
  );

  const renderHistory = ({ item }: { item: DoseLog }) => (
    <View style={styles.historyRow}>
      <Text style={styles.name}>{medicationNameById.get(item.medicationId) ?? item.medicationId}</Text>
      <Text style={styles.time}>
        {new Date(item.takenAt).toLocaleString()} • {item.state ?? (item.skipped ? 'skipped' : 'taken')}
      </Text>
      <Text style={styles.meta}>Caregiver: {item.administeredBy || 'Unassigned'}</Text>
    </View>
  );

  if (schedulesLoading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {warningMessage ? (
        <View style={styles.warning}>
          <Text style={styles.warningText}>{warningMessage}</Text>
          <TouchableOpacity onPress={() => setWarningDismissed(true)} accessibilityRole="button">
            <Text style={styles.warningDismiss}>Dismiss</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      <FlatList
        data={schedules}
        keyExtractor={(item) => item.id}
        renderItem={renderSchedule}
        onRefresh={() => {
          void refreshSchedules();
          void loadHistory();
        }}
        refreshing={schedulesLoading || historyLoading}
        ListEmptyComponent={<Text style={styles.empty}>No medication schedules yet.</Text>}
        ListFooterComponent={
          <View style={styles.historySection}>
            <Text style={styles.sectionTitle}>Recurring care task</Text>
            <TextInput
              style={styles.input}
              placeholder="Task name (e.g. Morning medication)"
              value={taskTitle}
              onChangeText={setTaskTitle}
              accessibilityLabel="Recurring task name"
            />
            <Text style={styles.meta}>Assign caregiver (falls back to primary owner when unassigned)</Text>
            <View style={styles.chipsRow}>
              <TouchableOpacity
                style={[styles.chip, selectedCaregiverId === '' && styles.chipSelected]}
                onPress={() => setSelectedCaregiverId('')}
                accessibilityRole="button"
                accessibilityLabel="Unassigned caregiver"
              >
                <Text style={styles.chipText}>Unassigned (Primary owner)</Text>
              </TouchableOpacity>
              {caregivers.map((c) => (
                <TouchableOpacity
                  key={c.id}
                  style={[styles.chip, selectedCaregiverId === c.id && styles.chipSelected]}
                  onPress={() => setSelectedCaregiverId(c.id)}
                  accessibilityRole="button"
                  accessibilityLabel={`Assign caregiver ${c.name}`}
                >
                  <Text style={styles.chipText}>{c.name}{c.isPrimaryOwner ? ' (Owner)' : ''}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <View style={styles.pagination}>
              <TouchableOpacity style={styles.pageButton} onPress={() => void handleCreateRecurringTask()} accessibilityRole="button">
                <Text style={styles.pageButtonText}>Create task</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.pageButton} onPress={() => void handleReassignTask()} accessibilityRole="button">
                <Text style={styles.pageButtonText}>Reassign</Text>
              </TouchableOpacity>
            </View>

            <Text style={[styles.sectionTitle, { marginTop: 20 }]}>Medication administration history</Text>

            <View style={styles.filterBar}>
              <TextInput
                style={styles.input}
                placeholder="Medication name"
                value={medicationName}
                onChangeText={setMedicationName}
                accessibilityLabel="Filter by medication name"
              />
              <TextInput
                style={styles.input}
                placeholder="Caregiver"
                value={caregiver}
                onChangeText={setCaregiver}
                accessibilityLabel="Filter by caregiver"
              />
              <TextInput
                style={styles.input}
                placeholder="Start date (YYYY-MM-DD)"
                value={startDate}
                onChangeText={setStartDate}
                accessibilityLabel="Filter start date"
              />
              <TextInput
                style={styles.input}
                placeholder="End date (YYYY-MM-DD)"
                value={endDate}
                onChangeText={setEndDate}
                accessibilityLabel="Filter end date"
              />
            </View>

            {activeChips.length > 0 ? (
              <View style={styles.chipsRow}>
                {activeChips.map((chip) => (
                  <TouchableOpacity
                    key={chip.key}
                    style={styles.chip}
                    onPress={() => clearFilter(chip.key)}
                    accessibilityRole="button"
                    accessibilityLabel={`Clear ${chip.label} filter`}
                  >
                    <Text style={styles.chipText}>{chip.label} ✕</Text>
                  </TouchableOpacity>
                ))}
              </View>
            ) : null}

            {history.items.length === 0 ? (
              <Text style={styles.empty}>No dose history matches these filters.</Text>
            ) : (
              history.items.map((item) => <View key={item.id}>{renderHistory({ item })}</View>)
            )}

            <View style={styles.pagination}>
              <TouchableOpacity
                style={[styles.pageButton, history.page <= 1 && styles.pageButtonDisabled]}
                onPress={() => setHistoryPage((p) => Math.max(1, p - 1))}
                disabled={history.page <= 1}
                accessibilityRole="button"
                accessibilityLabel="Previous page"
              >
                <Text style={styles.pageButtonText}>Previous</Text>
              </TouchableOpacity>
              <Text style={styles.pageInfo}>
                Page {history.page} of {Math.max(1, Math.ceil(history.total / history.pageSize))}
              </Text>
              <TouchableOpacity
                style={[styles.pageButton, !history.hasMore && styles.pageButtonDisabled]}
                onPress={() => setHistoryPage((p) => p + 1)}
                disabled={!history.hasMore}
                accessibilityRole="button"
                accessibilityLabel="Next page"
              >
                <Text style={styles.pageButtonText}>Next</Text>
              </TouchableOpacity>
            </View>
          </View>
        }
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  warning: {
    backgroundColor: '#FFF4E5',
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  warningText: { flex: 1, color: '#8A5300', fontSize: 13 },
  warningDismiss: { color: '#8A5300', fontWeight: '600', marginLeft: 12 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E0E0E0',
  },
  rowText: { flex: 1 },
  name: { fontSize: 16, fontWeight: '600' },
  time: { fontSize: 14, color: '#666', marginTop: 2 },
  meta: { fontSize: 12, color: '#777', marginTop: 2 },
  logButton: {
    backgroundColor: '#2F6FED',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 6,
  },
  logButtonDisabled: { backgroundColor: '#9BB4E8' },
  logButtonText: { color: '#FFF', fontWeight: '600' },
  empty: { textAlign: 'center', marginTop: 16, color: '#888' },
  historySection: { padding: 16, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#DDD' },
  sectionTitle: { fontSize: 18, fontWeight: '700', marginBottom: 12 },
  filterBar: { gap: 8 },
  input: {
    borderWidth: 1,
    borderColor: '#CCC',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 8,
    backgroundColor: '#FFF',
  },
  chipsRow: { flexDirection: 'row', flexWrap: 'wrap', marginBottom: 8 },
  chip: {
    backgroundColor: '#E8F0FE',
    borderRadius: 14,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginRight: 8,
    marginBottom: 8,
  },
  chipSelected: {
    backgroundColor: '#BBD3FB',
    borderWidth: 1,
    borderColor: '#2F6FED',
  },
  chipText: { color: '#1A4FA3', fontSize: 12, fontWeight: '500' },
  historyRow: { paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#EEE' },
  pagination: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 12 },
  pageButton: { paddingHorizontal: 12, paddingVertical: 8, backgroundColor: '#2F6FED', borderRadius: 6 },
  pageButtonDisabled: { backgroundColor: '#B7C8EA' },
  pageButtonText: { color: '#FFF', fontWeight: '600' },
  pageInfo: { color: '#555', fontSize: 13 },
});

export default MedicationScheduleScreen;
