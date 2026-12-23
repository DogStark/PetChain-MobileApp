import AsyncStorage from '@react-native-async-storage/async-storage';
import { useRoute } from '@react-navigation/native';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  Alert,
} from 'react-native';
// @ts-expect-error: Swipeable subpath does not declare types in react-native-gesture-handler
import Swipeable from 'react-native-gesture-handler/Swipeable';
import { v4 as uuid } from 'uuid';

import CalendarExportSheet from '../components/CalendarExportSheet';
import { EmptyState } from '../components/EmptyState';
import MultiStepFormHeader from '../components/MultiStepFormHeader';
import { SkeletonCard } from '../components/SkeletonCard';
import { useTheme } from '../context/ThemeContext';
import { useToast } from '../context/ToastContext';
import { useMinimumLoadingTime } from '../hooks/useMinimumLoadingTime';
import { useMultiStepFormFocus } from '../hooks/useMultiStepFormFocus';
import type { Medication } from '../models/Medication';
import type { MainTabParamList } from '../navigation/types';
import {
  AppointmentStatus,
  type Appointment,
  bookAppointmentWithConflictHandling,
  cancelAppointmentReminder,
  cancelAllAppointmentReminders,
  cancelAppointmentById,
  rescheduleAppointment,
  detectConflicts,
  getAppointments,
  getPast,
  getUpcoming,
  saveAppointment,
  scheduleAppointmentReminders,
  type ConflictCheckResponse,
  type ConflictDetectionResult,
} from '../services/appointmentService';
import {
  syncAppointmentToCalendar,
  removeAppointmentFromCalendar,
} from '../services/calendarSyncService';
import { getMedications } from '../services/medicationService';
import { reviewService } from '../services/reviewService';
import { formatLocalDate, formatLocalTime } from '../utils/dateLocale';
import { useSecureScreen } from '../utils/secureScreen';
import {
  getMyWaitlistEntries,
  joinWaitlist,
  leaveWaitlist,
  type WaitlistEntry,
} from '../services/waitlistService';

// ─── Types ────────────────────────────────────────────────────────────────────

type Tab = 'upcoming' | 'past';

const ARCHIVED_IDS_KEY = 'appointment_archived_ids';
const PAST_THRESHOLD_MS = 24 * 60 * 60 * 1000;

const EMPTY_FORM = {
  petId: '',
  petName: '',
  title: '',
  date: '',
  location: '',
  vetName: '',
  notes: '',
};

const BOOKING_STEPS = [
  { title: 'Pet details' },
  { title: 'Appointment time' },
  { title: 'Vet & location' },
  { title: 'Notes & confirm' },
];

/** Local calendar date as `YYYY-MM-DD` (the format the booking API expects). */
function toLocalIsoDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ─── Component ────────────────────────────────────────────────────────────────

const AppointmentScreen: React.FC = () => {
  useSecureScreen();

  const { colors } = useTheme();
  const { show: showToast } = useToast();

  const route = useRoute<{
    key: string;
    name: string;
    params?: MainTabParamList['Appointments'];
  }>();
  const routeParams = route.params;

  const prefillApplied = useRef(false);

  const [tab, setTab] = useState<Tab>('upcoming');
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [medications, setMedications] = useState<Medication[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [bookingVisible, setBookingVisible] = useState(false);
  const [detailAppt, setDetailAppt] = useState<Appointment | null>(null);
  const [rescheduleVisible, setRescheduleVisible] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [rescheduleDate, setRescheduleDate] = useState('');
  const [bookingLoading, setBookingLoading] = useState(false);
  const [waitlistEntries, setWaitlistEntries] = useState<WaitlistEntry[]>([]);
  const [waitlistLoading, setWaitlistLoading] = useState(false);
  const [conflictState, setConflictState] = useState<ConflictCheckResponse | null>(null);
  const [archivedIds, setArchivedIds] = useState<Set<string>>(new Set());
  const [showArchived, setShowArchived] = useState(false);
  const [pastExpanded, setPastExpanded] = useState(false);
  const [undoSnackbar, setUndoSnackbar] = useState<{ id: string } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Issue #1186 — appointment → device calendar export sheet.
  const [calendarSheetVisible, setCalendarSheetVisible] = useState(false);
  const calendarSheetTriggerRef = useRef<View>(null);

  // ── Conflict modal state ────────────────────────────────────────────────────
  const [conflictResult, setConflictResult] = useState<ConflictDetectionResult | null>(null);
  const [pendingAppointment, setPendingAppointment] = useState<Appointment | null>(null);
  const [conflictModalVisible, setConflictModalVisible] = useState(false);
  const [isCheckingConflicts, setIsCheckingConflicts] = useState(false);

  // ── Slot conflict state (server 409) ────────────────────────────────────────
  const [slotConflict, setSlotConflict] = useState<{
    message: string;
    date: string;
    alternatives: string[];
  } | null>(null);
  // Blocks double taps: a second confirm while one is in flight is ignored.
  const submitLock = useRef(false);
  // Idempotency key for the current booking intent. Reused while the request
  // payload is unchanged so a retry after a timeout reconciles server-side.
  const attemptRef = useRef<{ signature: string; key: string } | null>(null);

  const {
    currentStep: bookingStep,
    totalSteps: bookingTotalSteps,
    stepHeadingRef: bookingHeadingRef,
    stepAnnouncement: bookingStepAnnouncement,
    registerFirstInteractive: registerBookingFirstInteractive,
    registerFieldRef: registerBookingFieldRef,
    goNext: goBookingNext,
    goBack: goBookingBack,
    goToStep: goBookingToStep,
    resetSteps: resetBookingSteps,
    focusFirstError: focusBookingError,
    isFirstStep: isBookingFirstStep,
    isLastStep: isBookingLastStep,
  } = useMultiStepFormFocus(BOOKING_STEPS);

  // Enforce minimum 300ms display for skeleton
  const displayLoading = useMinimumLoadingTime(isLoading, { minLoadingTime: 300 });

  const hasData = appointments.length > 0;

  const loadWaitlist = useCallback(async () => {
    try {
      setWaitlistLoading(true);
      const entries = await getMyWaitlistEntries('current-user');
      setWaitlistEntries(entries);
    } finally {
      setWaitlistLoading(false);
    }
  }, []);

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      const [appts, meds] = await Promise.all([getAppointments(), getMedications()]);
      setAppointments(appts);
      setMedications(meds);
      await loadWaitlist();
    } catch (err) {
      // Only surface a toast if we already have cached data on screen — an
      // initial-load failure with no data falls through to the empty state.
      if (hasData) {
        showToast("Couldn't refresh — showing cached data", { variant: 'error' });
      }
    } finally {
      setIsLoading(false);
    }
  }, [hasData, showToast, loadWaitlist]);

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    await load();
    setIsRefreshing(false);
  }, [load]);

  const handleJoinWaitlist = useCallback(async () => {
    if (!form.petId || !form.date) {
      Alert.alert('Waitlist', 'Select a pet and preferred date before joining the waitlist.');
      return;
    }
    try {
      setWaitlistLoading(true);
      await joinWaitlist({
        userId: 'current-user',
        vetId: form.vetName || 'default-clinic',
        petId: form.petId,
        preferredDateStart: form.date.slice(0, 10),
        preferredDateEnd: form.date.slice(0, 10),
      });
      await loadWaitlist();
      showToast('You were added to the waitlist.', { variant: 'success' });
    } catch {
      Alert.alert('Waitlist', 'Could not join the waitlist.');
    } finally {
      setWaitlistLoading(false);
    }
  }, [form.petId, form.date, form.vetName, loadWaitlist, showToast]);

  const handleLeaveWaitlist = useCallback(async (entryId: string) => {
    try {
      setWaitlistLoading(true);
      await leaveWaitlist(entryId);
      await loadWaitlist();
      showToast('You left the waitlist.', { variant: 'success' });
    } catch {
      Alert.alert('Waitlist', 'Could not leave the waitlist.');
    } finally {
      setWaitlistLoading(false);
    }
  }, [loadWaitlist, showToast]);

  // Pre-fill booking form when navigated from VetMapScreen
  useEffect(() => {
    if (prefillApplied.current) return;
    if (!routeParams?.openBooking) return;
    prefillApplied.current = true;

    const { initialVetName, initialDate, initialTime } = routeParams;
    const dateTimeStr =
      initialDate && initialTime
        ? `${initialDate}T${initialTime}`
        : initialDate
          ? `${initialDate}T09:00`
          : '';

    setForm((prev) => ({
      ...prev,
      vetName: initialVetName ?? prev.vetName,
      title: initialVetName ? `Appointment at ${initialVetName}` : prev.title,
      date: dateTimeStr || prev.date,
    }));
    setBookingVisible(true);
  }, [routeParams]);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    AsyncStorage.getItem(ARCHIVED_IDS_KEY)
      .then((raw) => {
        if (raw) setArchivedIds(new Set(JSON.parse(raw) as string[]));
      })
      .catch(() => {});
  }, []);

  const persistArchivedIds = async (ids: Set<string>) => {
    await AsyncStorage.setItem(ARCHIVED_IDS_KEY, JSON.stringify(Array.from(ids))).catch(() => {});
  };

  // ─── Archive / unarchive ──────────────────────────────────────────────────────

  const archiveAppointment = async (appt: Appointment) => {
    const next = new Set(archivedIds);
    next.add(appt.id);
    setArchivedIds(next);
    await persistArchivedIds(next);
    // Best-effort sync to backend; UI state already reflects the archive locally.
    await saveAppointment({ ...appt, archived: true } as Appointment & { archived: boolean }).catch(
      () => {},
    );

    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndoSnackbar({ id: appt.id });
    undoTimer.current = setTimeout(() => setUndoSnackbar(null), 3000);
  };

  const undoArchive = async (id: string) => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndoSnackbar(null);
    const next = new Set(archivedIds);
    next.delete(id);
    setArchivedIds(next);
    await persistArchivedIds(next);
  };

  const displayed = tab === 'upcoming' ? getUpcoming(appointments) : getPast(appointments);
  const pastTab = displayed.filter(
    (a) => Date.now() - new Date(a.date).getTime() > PAST_THRESHOLD_MS,
  );
  const recentTab = displayed.filter(
    (a) => Date.now() - new Date(a.date).getTime() <= PAST_THRESHOLD_MS,
  );
  const visiblePast = showArchived ? pastTab : pastTab.filter((a) => !archivedIds.has(a.id));
  const visibleRecent = showArchived ? recentTab : recentTab.filter((a) => !archivedIds.has(a.id));

  // ─── Build appointment object from form ──────────────────────────────────────

  const openBookingModal = () => {
    resetBookingSteps();
    setSlotConflict(null);
    attemptRef.current = null;
    setBookingVisible(true);
  };

  const closeBookingModal = () => {
    setBookingVisible(false);
    setConflictState(null);
    setSlotConflict(null);
    attemptRef.current = null;
    resetBookingSteps();
  };

  const validateBookingStep = (): boolean => {
    if (bookingStep === 0) {
      if (!form.petName.trim()) {
        focusBookingError('petName', 'Pet name is required.', 0);
        return false;
      }
      if (!form.title.trim()) {
        focusBookingError('title', 'Title is required.', 0);
        return false;
      }
    }
    if (bookingStep === 1 && !form.date.trim()) {
      focusBookingError('date', 'Date and time are required.', 1);
      return false;
    }
    return true;
  };

  const buildAppointment = (): Appointment | null => {
    if (!form.petName.trim()) {
      focusBookingError('petName', 'Pet name is required.', 0);
      return null;
    }
    if (!form.title.trim()) {
      focusBookingError('title', 'Title is required.', 0);
      return null;
    }
    if (!form.date.trim()) {
      focusBookingError('date', 'Date and time are required.', 1);
      return null;
    }
    const dateObj = new Date(form.date);
    if (isNaN(dateObj.getTime())) {
      Alert.alert('Invalid date', 'Use format YYYY-MM-DDTHH:MM (e.g. 2026-05-10T09:00)');
      return null;
    }
    return {
      id: uuid(),
      petId: form.petId.trim() || uuid(),
      vetId: 'temp-vet-id',
      petName: form.petName.trim(),
      title: form.title.trim(),
      date: dateObj.toISOString(),
      time: dateObj.toTimeString().slice(0, 5),
      type: 'ROUTINE_CHECKUP' as Appointment['type'],
      durationMinutes: 30,
      location: form.location.trim() || undefined,
      vetName: form.vetName.trim() || undefined,
      notes: form.notes.trim() || undefined,
      status: AppointmentStatus.PENDING,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  };

  // ─── Persist a confirmed appointment ─────────────────────────────────────────

  /** Runs one submit at a time; repeat taps while in flight are dropped. */
  const withSubmitLock = async (run: () => Promise<void>) => {
    if (submitLock.current) return;
    submitLock.current = true;
    setIsCheckingConflicts(true);
    try {
      await run();
    } finally {
      submitLock.current = false;
      setIsCheckingConflicts(false);
    }
  };

  const persistAppointment = async (appt: Appointment, resolutionNote?: string) => {
    const notes = resolutionNote
      ? [appt.notes, `[Conflict resolution]: ${resolutionNote}`].filter(Boolean).join('\n\n')
      : appt.notes;
    const payload = {
      petId: appt.petId,
      vetId: appt.vetId,
      date: toLocalIsoDate(new Date(appt.date)),
      time: appt.time,
      durationMinutes: appt.durationMinutes,
      title: appt.title,
      location: appt.location,
      vetName: appt.vetName,
      notes,
    };

    const signature = JSON.stringify(payload);
    const attempt =
      attemptRef.current?.signature === signature
        ? attemptRef.current
        : { signature, key: uuid() };
    attemptRef.current = attempt;

    try {
      const result = await bookAppointmentWithConflictHandling({
        ...payload,
        idempotencyKey: attempt.key,
      });

      if (result.status === 'conflict') {
        // The slot is gone: keep every typed field, clear only the date, and
        // send the user back to pick a new slot.
        attemptRef.current = null;
        setConflictModalVisible(false);
        setPendingAppointment(null);
        setConflictResult(null);
        setSlotConflict({
          message: result.message,
          date: payload.date,
          alternatives: result.alternatives,
        });
        setForm((f) => ({ ...f, date: '' }));
        goBookingToStep(1);
        await load();
        return;
      }

      const saved = result.appointment;
      attemptRef.current = null;
      reviewService.notifyPositiveAction('appointment_booked');
      // Schedule 24h and 1h reminders
      await scheduleAppointmentReminders(saved).catch(() => {});
      // Sync to device calendar
      await syncAppointmentToCalendar(saved).catch(() => {});
      setForm(EMPTY_FORM);
      setConflictState(null);
      closeBookingModal();
      setConflictModalVisible(false);
      setPendingAppointment(null);
      setConflictResult(null);
      await load();
    } catch {
      // Not confirmed: the form and idempotency key are kept, so Confirm can be retried safely.
      Alert.alert(
        'Booking not confirmed',
        'We could not confirm this appointment. Your details are still here — tap Confirm Booking to try again.',
      );
    }
  };

  // ─── Book: validate → conflict check → persist ───────────────────────────────

  const handleBook = () =>
    withSubmitLock(async () => {
      const appt = buildAppointment();
      if (!appt) return;

      const petMeds = medications.filter((m) => m.petId === appt.petId);
      const result = await detectConflicts(appt.petId, new Date(appt.date), petMeds);

      if (result.hasConflicts) {
        setPendingAppointment(appt);
        setConflictResult(result);
        setConflictModalVisible(true);
      } else {
        await persistAppointment(appt);
      }
    });

  // ─── Conflict modal actions ───────────────────────────────────────────────────

  /** User chooses to proceed despite conflicts */
  const handleProceedAnyway = () => {
    if (!pendingAppointment) return;
    return withSubmitLock(() =>
      persistAppointment(pendingAppointment, 'User chose to proceed despite scheduling conflicts.'),
    );
  };

  /** User accepts the suggested conflict-free slot */
  const handleUseSuggestedTime = () => {
    if (!pendingAppointment || !conflictResult?.suggestedTime) return;
    const suggested = conflictResult.suggestedTime;
    const updated: Appointment = {
      ...pendingAppointment,
      date: suggested.toISOString(),
      time: suggested.toTimeString().slice(0, 5),
    };
    return withSubmitLock(() =>
      persistAppointment(
        updated,
        `Rescheduled to conflict-free slot: ${suggested.toLocaleString()}.`,
      ),
    );
  };

  /** User dismisses modal to pick a different time manually */
  const handleCancelConflict = () => {
    setConflictModalVisible(false);
    setPendingAppointment(null);
    setConflictResult(null);
  };

  // ─── Cancel appointment ────────────────────────────────────────────────────

  const handleCancel = (appt: Appointment) => {
    Alert.alert('Cancel appointment', `Cancel "${appt.title}"?`, [
      { text: 'No', style: 'cancel' },
      {
        text: 'Yes, cancel',
        style: 'destructive',
        onPress: async () => {
          await cancelAllAppointmentReminders(appt.id).catch(() => {});
          await cancelAppointmentById(appt.id).catch(() =>
            saveAppointment({ ...appt, status: AppointmentStatus.CANCELLED }),
          );
          await removeAppointmentFromCalendar(appt.id).catch(() => {});
          setDetailAppt(null);
          await load();
        },
      },
    ]);
  };

  // ─── Reschedule ──────────────────────────────────────────────────────────────

  const handleReschedule = async () => {
    if (!detailAppt) return;
    const dateObj = new Date(rescheduleDate);
    if (isNaN(dateObj.getTime())) {
      Alert.alert('Invalid date', 'Use format YYYY-MM-DDTHH:MM');
      return;
    }

    setIsCheckingConflicts(true);
    try {
      const petMeds = medications.filter((m) => m.petId === detailAppt.petId);
      const result = await detectConflicts(
        detailAppt.petId,
        dateObj,
        petMeds,
        detailAppt.id, // exclude self
      );

      if (result.hasConflicts) {
        // Build a provisional updated appointment and show conflict modal
        const provisional: Appointment = {
          ...detailAppt,
          date: dateObj.toISOString(),
          status: AppointmentStatus.PENDING,
          notificationId: undefined,
        };
        setPendingAppointment(provisional);
        setConflictResult(result);
        setRescheduleVisible(false);
        setConflictModalVisible(true);
      } else {
        await doReschedule(dateObj);
      }
    } finally {
      setIsCheckingConflicts(false);
    }
  };

  const doReschedule = async (dateObj: Date, resolutionNote?: string) => {
    if (!detailAppt) return;
    // Cancel old reminders and calendar event
    await cancelAllAppointmentReminders(detailAppt.id).catch(() => {});
    await removeAppointmentFromCalendar(detailAppt.id).catch(() => {});

    const date = dateObj.toISOString().slice(0, 10);
    const time = dateObj.toTimeString().slice(0, 5);

    const updated = await rescheduleAppointment(detailAppt.id, date, time).catch(async () => {
      // Offline fallback
      const fallback: Appointment = {
        ...detailAppt,
        date: dateObj.toISOString(),
        time,
        status: AppointmentStatus.RESCHEDULED,
        notificationId: undefined,
      };
      await saveAppointment(fallback, resolutionNote);
      return fallback;
    });

    // Schedule new reminders and sync calendar
    await scheduleAppointmentReminders(updated).catch(() => {});
    await syncAppointmentToCalendar(updated).catch(() => {});

    setRescheduleVisible(false);
    setConflictModalVisible(false);
    setPendingAppointment(null);
    setConflictResult(null);
    setDetailAppt(updated);
    await load();
  };

  // ─── Render helpers ──────────────────────────────────────────────────────────

  const renderItem = useCallback(
    ({ item }: { item: Appointment }) => (
      <TouchableOpacity style={styles.card} onPress={() => setDetailAppt(item)}>
        <View style={styles.cardLeft}>
          <Text style={styles.cardTitle}>{item.title}</Text>
          <Text style={styles.cardSub}>{item.petName}</Text>
          {item.vetName ? <Text style={styles.cardMeta}>Dr. {item.vetName}</Text> : null}
          {item.location ? <Text style={styles.cardMeta}>📍 {item.location}</Text> : null}
        </View>
        <View style={styles.cardRight}>
          <Text style={styles.cardDate}>{formatLocalDate(item.date)}</Text>
          <Text style={styles.cardTime}>{formatLocalTime(item.date)}</Text>
          <View
            style={[
              styles.badge,
              item.status === AppointmentStatus.CANCELLED && styles.badgeCancelled,
            ]}
          >
            <Text style={styles.badgeText}>{item.status}</Text>
          </View>
        </View>
      </TouchableOpacity>
    ),
    [],
  );

  const renderArchiveAction = () => (
    <View style={styles.archiveAction}>
      <Text style={styles.archiveActionText}>Archive</Text>
    </View>
  );

  const renderSwipeableItem = useCallback(
    (item: Appointment) => (
      <Swipeable
        key={item.id}
        renderRightActions={renderArchiveAction}
        onSwipeableOpen={() => void archiveAppointment(item)}
        overshootRight={false}
      >
        {renderItem({ item })}
      </Swipeable>
    ),
    [renderItem, archivedIds],
  );

  // ─── Render ──────────────────────────────────────────────────────────────────

  return (
    <View style={styles.container}>
      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Appointments</Text>
        <View style={styles.headerActions}>
          {/* Issue #1186: export is opt-in and selected appointment by appointment. */}
          <View ref={calendarSheetTriggerRef}>
            <TouchableOpacity
              style={styles.calendarBtn}
              onPress={() => setCalendarSheetVisible(true)}
              accessibilityRole="button"
              accessibilityLabel="Export appointments to your calendar"
            >
              <Text style={styles.calendarBtnText}>Export</Text>
            </TouchableOpacity>
          </View>
          <TouchableOpacity style={styles.addBtn} onPress={openBookingModal}>
            <Text style={styles.addBtnText}>+ Book</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Tabs */}
      <View style={styles.tabs}>
        {(['upcoming', 'past'] as Tab[]).map((t) => (
          <TouchableOpacity
            key={t}
            style={[styles.tab, tab === t && styles.tabActive]}
            onPress={() => setTab(t)}
          >
            <Text style={[styles.tabText, tab === t && styles.tabTextActive]}>
              {t.charAt(0).toUpperCase() + t.slice(1)}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* Waitlist (active positions) */}
      <View style={styles.waitlistCard}>
        <View style={styles.waitlistHeader}>
          <Text style={styles.waitlistTitle}>Clinic waitlist</Text>
          <TouchableOpacity onPress={() => setBookingVisible(true)} accessibilityRole="button">
            <Text style={styles.waitlistJoinLink}>Join waitlist</Text>
          </TouchableOpacity>
        </View>
        {waitlistLoading ? (
          <Text style={styles.waitlistMeta}>Loading waitlist…</Text>
        ) : waitlistEntries.length === 0 ? (
          <Text style={styles.waitlistMeta}>No active waitlist positions.</Text>
        ) : (
          waitlistEntries.map((entry) => (
            <View key={entry.id} style={styles.waitlistRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.waitlistRowTitle}>
                  {entry.vetId || 'Clinic'} · {entry.preferredDateStart}
                </Text>
                <Text style={styles.waitlistMeta}>
                  Status: {entry.status} · Position: {entry.position || 1}
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => void handleLeaveWaitlist(entry.id)}
                accessibilityRole="button"
                accessibilityLabel={`Leave waitlist for ${entry.vetId || 'clinic'}`}
              >
                <Text style={styles.waitlistLeave}>Leave</Text>
              </TouchableOpacity>
            </View>
          ))
        )}
      </View>

      {/* List */}
      {displayLoading ? (
        <View style={styles.list}>
          {Array.from({ length: 5 }).map((_, index) => (
            <SkeletonCard key={`skeleton-${index}`} />
          ))}
        </View>
      ) : tab === 'upcoming' ? (
        <FlatList
          data={displayed}
          keyExtractor={(a) => a.id}
          renderItem={renderItem}
          contentContainerStyle={displayed.length === 0 && styles.empty}
          ListEmptyComponent={
            <EmptyState
              icon="calendar"
              title={tab === 'upcoming' ? 'No Upcoming Appointments' : 'No Past Appointments'}
              description={
                tab === 'upcoming'
                  ? 'Schedule your next vet visit or grooming session.'
                  : 'You have no past appointment records.'
              }
              buttonText="Book appointment"
              onPress={() => setBookingVisible(true)}
            />
          }
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={() => void handleRefresh()}
              colors={[colors.primary]}
              tintColor={colors.primary}
            />
          }
          removeClippedSubviews
          maxToRenderPerBatch={10}
          windowSize={5}
          initialNumToRender={10}
        />
      ) : (
        <ScrollView contentContainerStyle={styles.list}>
          <TouchableOpacity
            style={styles.showArchivedRow}
            onPress={() => setShowArchived((v) => !v)}
            accessibilityLabel="Toggle show archived appointments"
          >
            <Text style={styles.showArchivedText}>{showArchived ? '☑' : '☐'} Show archived</Text>
          </TouchableOpacity>

          {visibleRecent.map((item) => renderSwipeableItem(item))}

          {visiblePast.length > 0 && (
            <>
              <TouchableOpacity
                style={styles.pastHeader}
                onPress={() => setPastExpanded((v) => !v)}
                accessibilityLabel="Toggle past appointments section"
              >
                <Text style={styles.pastHeaderText}>
                  {pastExpanded ? '▾' : '▸'} Past Appointments ({visiblePast.length})
                </Text>
              </TouchableOpacity>
              {pastExpanded && visiblePast.map((item) => renderSwipeableItem(item))}
            </>
          )}

          {visibleRecent.length === 0 && visiblePast.length === 0 && (
            <Text style={styles.emptyText}>No past appointments.</Text>
          )}
        </ScrollView>
      )}

      {/* ── Undo archive snackbar ── */}
      {undoSnackbar && (
        <View style={styles.snackbar}>
          <Text style={styles.snackbarText}>Appointment archived</Text>
          <TouchableOpacity onPress={() => void undoArchive(undoSnackbar.id)}>
            <Text style={styles.snackbarAction}>UNDO</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* ── Book Modal ── */}
      <Modal visible={bookingVisible} animationType="slide" onRequestClose={closeBookingModal}>
        <View style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>Book Appointment</Text>
            <TouchableOpacity
              onPress={closeBookingModal}
              accessibilityRole="button"
              accessibilityLabel="Close booking form"
            >
              <Text style={styles.modalClose}>✕</Text>
            </TouchableOpacity>
          </View>
          <ScrollView contentContainerStyle={styles.modalBody}>
            <MultiStepFormHeader
              stepHeadingRef={bookingHeadingRef}
              announcement={bookingStepAnnouncement}
              currentStep={bookingStep}
              totalSteps={bookingTotalSteps}
            />
            {bookingStep === 0 && (
              <>
                {(
                  [
                    { key: 'petName', label: 'Pet Name *', placeholder: 'Buddy' },
                    { key: 'title', label: 'Title *', placeholder: 'Annual checkup' },
                  ] as { key: keyof typeof EMPTY_FORM; label: string; placeholder: string }[]
                ).map(({ key, label, placeholder }, index) => (
                  <View key={key} style={styles.field}>
                    <Text style={styles.label}>{label}</Text>
                    <TextInput
                      ref={(ref) => {
                        registerBookingFieldRef(key, ref);
                        if (index === 0) registerBookingFirstInteractive(0, ref);
                      }}
                      style={styles.input}
                      value={form[key]}
                      onChangeText={(v) => setForm((f) => ({ ...f, [key]: v }))}
                      placeholder={placeholder}
                      placeholderTextColor="#9CA3AF"
                      accessibilityLabel={label.replace('*', '').trim()}
                    />
                  </View>
                ))}
              </>
            )}
            {bookingStep === 1 && (
              <View style={styles.field}>
                {slotConflict && (
                  <View style={styles.slotConflictBox} accessibilityRole="alert">
                    <Text style={styles.slotConflictText}>{slotConflict.message}</Text>
                    {slotConflict.alternatives.length > 0 && (
                      <View style={styles.slotChipRow}>
                        {slotConflict.alternatives.map((slot) => (
                          <TouchableOpacity
                            key={slot}
                            style={styles.slotChip}
                            onPress={() => {
                              setForm((f) => ({ ...f, date: `${slotConflict.date}T${slot}` }));
                              setSlotConflict(null);
                            }}
                            accessibilityRole="button"
                            accessibilityLabel={`Use ${slot}`}
                          >
                            <Text style={styles.slotChipText}>{slot}</Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                    )}
                  </View>
                )}
                <Text style={styles.label}>Date & Time *</Text>
                <TextInput
                  ref={(ref) => {
                    registerBookingFieldRef('date', ref);
                    registerBookingFirstInteractive(1, ref);
                  }}
                  style={styles.input}
                  value={form.date}
                  onChangeText={(v) => setForm((f) => ({ ...f, date: v }))}
                  placeholder="2026-05-10T09:00"
                  placeholderTextColor="#9CA3AF"
                  accessibilityLabel="Date and time"
                />
              </View>
            )}
            {bookingStep === 2 && (
              <>
                {(
                  [
                    { key: 'vetName', label: 'Vet Name', placeholder: 'Dr. Smith' },
                    { key: 'location', label: 'Location', placeholder: 'City Vet Clinic' },
                  ] as { key: keyof typeof EMPTY_FORM; label: string; placeholder: string }[]
                ).map(({ key, label, placeholder }, index) => (
                  <View key={key} style={styles.field}>
                    <Text style={styles.label}>{label}</Text>
                    <TextInput
                      ref={(ref) => {
                        registerBookingFieldRef(key, ref);
                        if (index === 0) registerBookingFirstInteractive(2, ref);
                      }}
                      style={styles.input}
                      value={form[key]}
                      onChangeText={(v) => setForm((f) => ({ ...f, [key]: v }))}
                      placeholder={placeholder}
                      placeholderTextColor="#9CA3AF"
                      accessibilityLabel={label}
                    />
                  </View>
                ))}
              </>
            )}
            {bookingStep === 3 && (
              <View style={styles.field}>
                <Text style={styles.label}>Notes</Text>
                <TextInput
                  ref={(ref) => {
                    registerBookingFieldRef('notes', ref);
                    registerBookingFirstInteractive(3, ref);
                  }}
                  style={styles.input}
                  value={form.notes}
                  onChangeText={(v) => setForm((f) => ({ ...f, notes: v }))}
                  placeholder="Bring vaccination records"
                  placeholderTextColor="#9CA3AF"
                  multiline
                  accessibilityLabel="Notes"
                />
              </View>
            )}
            <View style={styles.stepActions}>
              {!isBookingFirstStep && (
                <TouchableOpacity
                  style={styles.bookingSecondaryBtn}
                  onPress={goBookingBack}
                  accessibilityRole="button"
                  accessibilityLabel="Go to previous step"
                >
                  <Text style={styles.secondaryBtnText}>Back</Text>
                </TouchableOpacity>
              )}
              {!isBookingLastStep ? (
                <TouchableOpacity
                  style={styles.primaryBtn}
                  onPress={() => {
                    if (validateBookingStep()) goBookingNext();
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Go to next step"
                >
                  <Text style={styles.primaryBtnText}>Next</Text>
                </TouchableOpacity>
              ) : (
                <View style={{ gap: 10 }}>
                  <TouchableOpacity
                    style={[styles.primaryBtn, isCheckingConflicts && styles.btnDisabled]}
                    onPress={() => void handleBook()}
                    disabled={isCheckingConflicts}
                    accessibilityRole="button"
                    accessibilityLabel="Confirm booking"
                  >
                    {isCheckingConflicts ? (
                      <ActivityIndicator color="#fff" />
                    ) : (
                      <Text style={styles.primaryBtnText}>Confirm Booking</Text>
                    )}
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.bookingSecondaryBtn}
                    onPress={() => void handleJoinWaitlist()}
                    disabled={waitlistLoading}
                    accessibilityRole="button"
                    accessibilityLabel="Join waitlist when no slots are available"
                  >
                    <Text style={styles.secondaryBtnText}>
                      {waitlistLoading ? 'Joining waitlist…' : 'No slots available? Join waitlist'}
                    </Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          </ScrollView>
        </View>
      </Modal>

      {/* ── Conflict Warning Modal ── */}
      <Modal
        visible={conflictModalVisible}
        transparent
        animationType="fade"
        onRequestClose={handleCancelConflict}
      >
        <View style={styles.overlay}>
          <View style={styles.conflictCard}>
            {/* Icon + title */}
            <View style={styles.conflictHeader}>
              <Text style={styles.conflictIcon}>⚠️</Text>
              <Text style={styles.conflictTitle}>Scheduling Conflict</Text>
            </View>

            <Text style={styles.conflictSubtitle}>
              The selected time conflicts with the following:
            </Text>

            {/* Conflict list */}
            <ScrollView style={styles.conflictList} nestedScrollEnabled>
              {(conflictResult?.conflicts ?? []).map((c, i) => (
                <View key={i} style={styles.conflictItem}>
                  <Text style={styles.conflictBullet}>
                    {c.type === 'appointment' ? '📅' : '💊'}
                  </Text>
                  <Text style={styles.conflictDesc}>{c.description}</Text>
                </View>
              ))}
            </ScrollView>

            {/* Suggested time */}
            {conflictResult?.suggestedTime && (
              <View style={styles.suggestionBox}>
                <Text style={styles.suggestionLabel}>💡 Next available slot:</Text>
                <Text style={styles.suggestionTime}>
                  {conflictResult.suggestedTime.toLocaleString([], {
                    weekday: 'short',
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </Text>
              </View>
            )}

            {/* Actions */}
            {conflictResult?.suggestedTime && (
              <TouchableOpacity
                style={styles.primaryBtn}
                onPress={() => void handleUseSuggestedTime()}
              >
                <Text style={styles.primaryBtnText}>Use Suggested Time</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity style={styles.warningBtn} onPress={() => void handleProceedAnyway()}>
              <Text style={styles.warningBtnText}>Proceed Anyway</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.secondaryBtn} onPress={handleCancelConflict}>
              <Text style={styles.secondaryBtnText}>Pick a Different Time</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* ── Detail Modal ── */}
      {detailAppt && (
        <Modal visible animationType="slide" onRequestClose={() => setDetailAppt(null)}>
          <View style={styles.modalContainer}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Appointment Details</Text>
              <TouchableOpacity onPress={() => setDetailAppt(null)}>
                <Text style={styles.modalClose}>✕</Text>
              </TouchableOpacity>
            </View>
            <ScrollView contentContainerStyle={styles.modalBody}>
              <DetailRow label="Title" value={detailAppt.title ?? '—'} />
              <DetailRow label="Pet" value={detailAppt.petName ?? '—'} />
              <DetailRow label="Date" value={formatLocalDate(detailAppt.date)} />
              <DetailRow label="Time" value={formatLocalTime(detailAppt.date)} />
              {detailAppt.vetName && <DetailRow label="Vet" value={`Dr. ${detailAppt.vetName}`} />}
              {detailAppt.location && <DetailRow label="Location" value={detailAppt.location} />}
              {detailAppt.notes && <DetailRow label="Notes" value={detailAppt.notes} />}
              <DetailRow label="Status" value={detailAppt.status} />

              {detailAppt.status === AppointmentStatus.PENDING && (
                <>
                  <TouchableOpacity
                    style={styles.primaryBtn}
                    onPress={() => {
                      setRescheduleDate('');
                      setRescheduleVisible(true);
                    }}
                  >
                    <Text style={styles.primaryBtnText}>Reschedule</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.dangerBtn}
                    onPress={() => handleCancel(detailAppt)}
                  >
                    <Text style={styles.dangerBtnText}>Cancel Appointment</Text>
                  </TouchableOpacity>
                </>
              )}
            </ScrollView>
          </View>

          {/* ── Reschedule sub-modal ── */}
          <Modal
            visible={rescheduleVisible}
            transparent
            animationType="fade"
            onRequestClose={() => setRescheduleVisible(false)}
          >
            <View style={styles.overlay}>
              <View style={styles.overlayCard}>
                <Text style={styles.modalTitle}>Reschedule</Text>
                <Text style={styles.label}>New Date & Time</Text>
                <TextInput
                  style={styles.input}
                  value={rescheduleDate}
                  onChangeText={setRescheduleDate}
                  placeholder="2026-06-01T10:00"
                  placeholderTextColor="#9CA3AF"
                />
                <TouchableOpacity
                  style={[styles.primaryBtn, isCheckingConflicts && styles.btnDisabled]}
                  onPress={() => void handleReschedule()}
                  disabled={isCheckingConflicts}
                >
                  {isCheckingConflicts ? (
                    <ActivityIndicator color="#fff" />
                  ) : (
                    <Text style={styles.primaryBtnText}>Confirm</Text>
                  )}
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.secondaryBtn}
                  onPress={() => setRescheduleVisible(false)}
                >
                  <Text style={styles.secondaryBtnText}>Cancel</Text>
                </TouchableOpacity>
              </View>
            </View>
          </Modal>
        </Modal>
      )}

      {/* ── Calendar export sheet (#1186) ── */}
      <CalendarExportSheet
        visible={calendarSheetVisible}
        onClose={() => setCalendarSheetVisible(false)}
        appointments={appointments}
        returnFocusRef={calendarSheetTriggerRef}
      />
    </View>
  );
};

// ─── Detail row helper ────────────────────────────────────────────────────────

const DetailRow = ({ label, value }: { label: string; value: string }) => (
  <View style={styles.detailRow}>
    <Text style={styles.detailLabel}>{label}</Text>
    <Text style={styles.detailValue}>{value}</Text>
  </View>
);

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F9FAFB' },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#1F2937',
    paddingHorizontal: 20,
    paddingVertical: 16,
  },
  headerTitle: { color: '#fff', fontSize: 20, fontWeight: '700' },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  calendarBtn: {
    borderWidth: 1,
    borderColor: '#10B981',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    minHeight: 44,
    justifyContent: 'center',
  },
  calendarBtnText: { color: '#10B981', fontWeight: '600', fontSize: 14 },
  addBtn: {
    backgroundColor: '#10B981',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  addBtnText: { color: '#fff', fontWeight: '600', fontSize: 14 },
  tabs: {
    flexDirection: 'row',
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
  },
  tab: { flex: 1, paddingVertical: 12, alignItems: 'center' },
  tabActive: { borderBottomWidth: 2, borderBottomColor: '#10B981' },
  tabText: { fontSize: 14, color: '#6B7280' },
  tabTextActive: { color: '#10B981', fontWeight: '600' },
  card: {
    flexDirection: 'row',
    backgroundColor: '#fff',
    marginHorizontal: 16,
    marginTop: 12,
    borderRadius: 12,
    padding: 14,
    shadowColor: '#000',
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 2,
  },
  cardLeft: { flex: 1 },
  cardTitle: { fontSize: 15, fontWeight: '600', color: '#111827' },
  cardSub: { fontSize: 13, color: '#6B7280', marginTop: 2 },
  cardMeta: { fontSize: 12, color: '#9CA3AF', marginTop: 2 },
  cardRight: { alignItems: 'flex-end', justifyContent: 'space-between' },
  cardDate: { fontSize: 12, color: '#374151', fontWeight: '500' },
  cardTime: { fontSize: 12, color: '#6B7280' },
  badge: {
    backgroundColor: '#D1FAE5',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    marginTop: 4,
  },
  badgeCancelled: { backgroundColor: '#FEE2E2' },
  badgeText: { fontSize: 11, color: '#065F46', fontWeight: '600' },
  empty: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingTop: 80 },
  emptyText: { color: '#9CA3AF', fontSize: 15 },
  // Modal
  modalContainer: { flex: 1, backgroundColor: '#F9FAFB' },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#1F2937',
    paddingHorizontal: 20,
    paddingVertical: 16,
  },
  modalTitle: { color: '#fff', fontSize: 18, fontWeight: '700' },
  modalClose: { color: '#fff', fontSize: 20, fontWeight: '600' },
  modalBody: { padding: 20, paddingBottom: 40 },
  field: { marginBottom: 16 },
  label: { fontSize: 13, fontWeight: '600', color: '#374151', marginBottom: 6 },
  input: {
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    backgroundColor: '#fff',
    color: '#111827',
  },
  primaryBtn: {
    backgroundColor: '#10B981',
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 16,
  },
  btnDisabled: { opacity: 0.6 },
  primaryBtnText: { color: '#fff', fontWeight: '700', fontSize: 15 },
  primaryBtnDisabled: { backgroundColor: '#9CA3AF', opacity: 0.6 },
  dangerBtn: {
    borderWidth: 1,
    borderColor: '#EF4444',
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 10,
  },
  dangerBtnText: { color: '#EF4444', fontWeight: '600', fontSize: 15 },
  warningBtn: {
    borderWidth: 1,
    borderColor: '#F59E0B',
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 10,
  },
  warningBtnText: { color: '#B45309', fontWeight: '600', fontSize: 15 },
  secondaryBtn: { paddingVertical: 12, alignItems: 'center', marginTop: 8 },
  secondaryBtnText: { color: '#6B7280', fontSize: 14 },
  stepActions: { flexDirection: 'row', gap: 10, marginTop: 8 },
  bookingSecondaryBtn: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
    backgroundColor: '#fff',
  },
  // Warning banner
  warningBanner: { borderRadius: 10, padding: 14, marginBottom: 16 },
  warningBannerRed: { backgroundColor: '#FEE2E2', borderLeftWidth: 4, borderLeftColor: '#EF4444' },
  warningBannerYellow: {
    backgroundColor: '#FEF3C7',
    borderLeftWidth: 4,
    borderLeftColor: '#F59E0B',
  },
  warningBannerTitle: { fontWeight: '700', fontSize: 14, marginBottom: 6 },
  warningBannerTitleRed: { color: '#991B1B' },
  warningBannerTitleYellow: { color: '#92400E' },
  warningBannerText: { fontSize: 13, color: '#6B7280', marginBottom: 8 },
  conflictDetail: {
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: 'rgba(0,0,0,0.1)',
  },
  conflictDetailLabel: { fontSize: 12, fontWeight: '600', color: '#374151', marginBottom: 4 },
  conflictDetailValue: { fontSize: 12, color: '#6B7280' },
  detailRow: {
    flexDirection: 'row',
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#F3F4F6',
  },
  detailLabel: { width: 90, fontSize: 13, color: '#6B7280', fontWeight: '600' },
  detailValue: { flex: 1, fontSize: 14, color: '#111827' },
  // Reschedule / conflict overlays
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
    justifyContent: 'center',
    padding: 24,
  },
  overlayCard: { backgroundColor: '#fff', borderRadius: 16, padding: 24 },
  // Conflict modal specifics
  conflictCard: {
    backgroundColor: '#fff',
    borderRadius: 20,
    padding: 24,
    maxHeight: '85%',
  },
  conflictHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
    gap: 8,
  },
  conflictIcon: { fontSize: 24 },
  conflictTitle: { fontSize: 18, fontWeight: '700', color: '#92400E' },
  conflictSubtitle: { fontSize: 13, color: '#6B7280', marginBottom: 12 },
  conflictList: { maxHeight: 160, marginBottom: 8 },
  conflictItem: {
    flexDirection: 'row',
    gap: 8,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#FEF3C7',
  },
  conflictBullet: { fontSize: 16 },
  conflictDesc: { flex: 1, fontSize: 13, color: '#374151', lineHeight: 18 },
  suggestionBox: {
    backgroundColor: '#ECFDF5',
    borderRadius: 10,
    padding: 12,
    marginTop: 12,
    marginBottom: 4,
  },
  suggestionLabel: { fontSize: 12, color: '#065F46', fontWeight: '600', marginBottom: 4 },
  suggestionTime: { fontSize: 14, color: '#047857', fontWeight: '700' },
  slotConflictBox: {
    backgroundColor: '#FEF3C7',
    borderRadius: 8,
    padding: 12,
    marginBottom: 12,
  },
  slotConflictText: { fontSize: 13, color: '#92400E', fontWeight: '600' },
  slotChipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  slotChip: {
    borderWidth: 1,
    borderColor: '#10B981',
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  slotChipText: { fontSize: 13, color: '#047857', fontWeight: '600' },
  list: { padding: 16 },
  showArchivedRow: { paddingVertical: 8, paddingHorizontal: 4 },
  showArchivedText: { fontSize: 13, color: '#374151', fontWeight: '600' },
  waitlistCard: {
    marginHorizontal: 16,
    marginBottom: 8,
    padding: 12,
    borderRadius: 10,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e5e7eb',
  },
  waitlistHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  waitlistTitle: { fontSize: 15, fontWeight: '700', color: '#111' },
  waitlistJoinLink: { color: '#2563eb', fontWeight: '600' },
  waitlistMeta: { fontSize: 12, color: '#666', marginTop: 4 },
  waitlistRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#e5e7eb',
  },
  waitlistRowTitle: { fontSize: 13, fontWeight: '600', color: '#222' },
  waitlistLeave: { color: '#dc2626', fontWeight: '600' },
  pastHeader: {
    backgroundColor: '#F3F4F6',
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    marginTop: 8,
    marginBottom: 4,
  },
  pastHeaderText: { fontSize: 14, fontWeight: '700', color: '#374151' },
  archiveAction: {
    backgroundColor: '#EF4444',
    justifyContent: 'center',
    alignItems: 'center',
    width: 90,
    marginVertical: 4,
    borderRadius: 12,
  },
  archiveActionText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  snackbar: {
    position: 'absolute',
    bottom: 20,
    left: 16,
    right: 16,
    backgroundColor: '#1F2937',
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 16,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  snackbarText: { color: '#fff', fontSize: 14 },
  snackbarAction: { color: '#10B981', fontWeight: '700', fontSize: 14 },
});

export default AppointmentScreen;
