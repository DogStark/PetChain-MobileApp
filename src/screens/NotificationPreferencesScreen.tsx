import * as Notifications from 'expo-notifications';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

import PermissionRationaleModal from '../components/PermissionRationaleModal';
import { CURRENT_NOTIFICATION_CHANNELS } from '../notifications/channelRegistry';
import { migrateNotificationChannels } from '../notifications/channelMigration';
import {
  getPreferences,
  savePreferences,
  sendAlertNotification,
  type NotificationPreferences,
} from '../services/notificationService';
import petService, { type Pet } from '../services/petService';

interface Props {
  onBack: () => void;
  onOpenTroubleshooting?: () => void;
}

type TemplateType = 'medication' | 'appointment' | 'healthCheckin';

const TEMPLATE_TYPES: { key: TemplateType; label: string }[] = [
  { key: 'medication', label: 'Medication Reminder' },
  { key: 'appointment', label: 'Appointment Reminder' },
  { key: 'healthCheckin', label: 'Health Check-in' },
];

const DEFAULT_TEMPLATES: Record<TemplateType, string> = {
  medication: 'Time to give {petName} their {medicationName}.',
  appointment: 'Reminder: {petName} has an appointment with {vetName} at {appointmentTime}.',
  healthCheckin: 'How is {petName} doing today? Check in with {vetName}.',
};

const SUPPORTED_VARIABLES = ['petName', 'medicationName', 'appointmentTime', 'vetName'] as const;

const SAMPLE_VALUES: Record<string, string> = {
  petName: 'Buddy',
  medicationName: 'Apoquel',
  appointmentTime: 'Tomorrow at 10:00 AM',
  vetName: 'Dr. Smith',
};

const TEMPLATE_STORAGE_KEY = 'notificationTemplates';

function validateTemplate(template: string): string | null {
  const matches = template.match(/\{([^}]*)\}/g) ?? [];
  for (const match of matches) {
    const name = match.slice(1, -1).trim();
    if (!(SUPPORTED_VARIABLES as readonly string[]).includes(name)) {
      return `Unsupported variable "{${name}}". Supported variables: ${SUPPORTED_VARIABLES.map((v) => `{${v}}`).join(', ')}.`;
    }
  }
  return null;
}

function renderTemplate(template: string, values: Record<string, string> = SAMPLE_VALUES): string {
  return template.replace(/\{([^}]*)\}/g, (full, rawName: string) => {
    const name = rawName.trim();
    return Object.prototype.hasOwnProperty.call(values, name) ? values[name] : full;
  });
}

const NotificationPreferencesScreen: React.FC<Props> = ({
  onBack,
  onOpenTroubleshooting,
}) => {
  const [prefs, setPrefs] = useState<NotificationPreferences | null>(null);
  const [pets, setPets] = useState<Pet[]>([]);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [showRationale, setShowRationale] = useState(false);
  const [notifPermissionDenied, setNotifPermissionDenied] = useState(false);
  const [templates, setTemplates] = useState<Record<TemplateType, string>>(DEFAULT_TEMPLATES);
  const [templateErrors, setTemplateErrors] = useState<Partial<Record<TemplateType, string>>>({});
  const medicationSwitchRef = useRef<View>(null);

  useEffect(() => {
    void (async () => {
      // Enforce channel retirement/migration policy on upgrade (Android no-ops elsewhere).
      await migrateNotificationChannels().catch(() => {});

      const [loaded, petList] = await Promise.all([
        getPreferences(),
        petService.getAllPets().catch(() => [] as Pet[]),
      ]);
      setPrefs(loaded);
      setPets(petList);
      try {
        const stored = (loaded as unknown as Record<string, unknown>)[TEMPLATE_STORAGE_KEY];
        if (stored && typeof stored === 'object') {
          setTemplates({ ...DEFAULT_TEMPLATES, ...(stored as Partial<Record<TemplateType, string>>) });
        }
      } catch {
        // fall back to defaults
      }
    })();
  }, []);

  const update = useCallback(
    <K extends keyof NotificationPreferences>(key: K, value: NotificationPreferences[K]) => {
      setPrefs((prev) => (prev ? { ...prev, [key]: value } : prev));
    },
    [],
  );

  const updateTemplate = (type: TemplateType, value: string) => {
    setTemplates((prev) => ({ ...prev, [type]: value }));
    const error = validateTemplate(value);
    setTemplateErrors((prev) => ({ ...prev, [type]: error ?? undefined }));
  };

  const requestNotificationPermission = async (): Promise<boolean> => {
    const permission = await Notifications.requestPermissionsAsync();
    return (permission as { granted?: boolean; status?: string }).granted === true;
  };

  const handleToggleMedicationReminders = async (value: boolean) => {
    if (value) {
      const permission = await Notifications.getPermissionsAsync();
      const status = permission as { granted?: boolean; status?: string; canAskAgain?: boolean };
      if (!status.granted) {
        setNotifPermissionDenied(status.canAskAgain === false || status.status === 'denied');
        setShowRationale(true);
        return;
      }
    }
    update('medicationReminders', value);
    if (value) {
      void sendAlertNotification(
        'Medication Reminders On',
        'You will receive medication reminders.',
      );
    }
  };

  const getPetOverride = (petId: string) =>
    prefs?.petOverrides?.find((o) => o.petId === petId) ?? { petId };

  const updatePetOverride = (
    petId: string,
    field: 'medicationReminders' | 'appointmentReminders' | 'vaccinationAlerts',
    value: boolean,
  ) => {
    setPrefs((prev) => {
      if (!prev) return prev;
      const overrides = prev.petOverrides ? [...prev.petOverrides] : [];
      const idx = overrides.findIndex((o) => o.petId === petId);
      if (idx >= 0) {
        overrides[idx] = { ...overrides[idx], [field]: value };
      } else {
        overrides.push({ petId, [field]: value });
      }
      return { ...prev, petOverrides: overrides };
    });
  };

  const handleSave = async () => {
    if (!prefs) return;

    const startValid = /^\d{2}:\d{2}$/.test(prefs.quietHoursStart);
    const endValid = /^\d{2}:\d{2}$/.test(prefs.quietHoursEnd);
    if (prefs.quietHoursEnabled && (!startValid || !endValid)) {
      Alert.alert('Invalid Time', 'Quiet hours must be in HH:MM format (e.g. 22:00).');
      return;
    }

    const errors: Partial<Record<TemplateType, string>> = {};
    for (const { key } of TEMPLATE_TYPES) {
      const error = validateTemplate(templates[key]);
      if (error) errors[key] = error;
    }
    if (Object.keys(errors).length > 0) {
      setTemplateErrors(errors);
      Alert.alert('Invalid Template', Object.values(errors).join('\n'));
      return;
    }

    setSaving(true);
    try {
      const payload = {
        ...prefs,
        [TEMPLATE_STORAGE_KEY]: templates,
      } as NotificationPreferences;
      await savePreferences(payload);
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch {
      Alert.alert('Error', 'Failed to save notification preferences.');
    } finally {
      setSaving(false);
    }
  };

  if (!prefs) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color="#4CAF50" />
      </View>
    );
  }

  const SectionHeader = ({ title }: { title: string }) => (
    <Text style={styles.sectionHeader}>{title}</Text>
  );

  const Row = ({
    label,
    value,
    onValueChange,
    disabled,
    switchRef,
  }: {
    label: string;
    value: boolean;
    onValueChange: (v: boolean) => void;
    disabled?: boolean;
    switchRef?: React.RefObject<View | null>;
  }) => (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Switch
        ref={switchRef as never}
        value={value}
        onValueChange={onValueChange}
        trackColor={{ false: '#ddd', true: '#4CAF50' }}
        thumbColor={Platform.OS === 'android' ? '#fff' : undefined}
        disabled={disabled}
      />
    </View>
  );

  return (
    <View style={styles.container}>
      <PermissionRationaleModal
        visible={showRationale}
        permissionType="notifications"
        showSettings={notifPermissionDenied}
        returnFocusRef={medicationSwitchRef}
        onAllow={async () => {
          setShowRationale(false);
          const granted = await requestNotificationPermission();
          if (granted) {
            update('medicationReminders', true);
          } else {
            setNotifPermissionDenied(true);
            setShowRationale(true);
          }
        }}
        onDeny={() => setShowRationale(false)}
      />
      <View style={styles.header}>
        <TouchableOpacity
          onPress={onBack}
          style={styles.backBtn}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <Text style={styles.backText}>‹ Back</Text>
        </TouchableOpacity>
        <Text style={styles.title}>Notification Preferences</Text>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {onOpenTroubleshooting && (
          <View style={styles.card}>
            <TouchableOpacity
              style={styles.row}
              onPress={onOpenTroubleshooting}
              accessibilityRole="button"
              accessibilityLabel="Why am I not getting reminders? Open delivery troubleshooting"
            >
              <Text style={styles.rowLabel}>Reminders not arriving?</Text>
              <Text style={styles.backText}>›</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* ── By Type ── */}
        <SectionHeader title="By Type" />
        <View style={styles.card}>
          <Row
            label="Medication Reminders"
            value={prefs.medicationReminders}
            switchRef={medicationSwitchRef}
            onValueChange={(v) => void handleToggleMedicationReminders(v)}
          />
          <View style={styles.sep} />
          <Row
            label="Appointment Reminders"
            value={prefs.appointmentReminders}
            onValueChange={(v) => {
              update('appointmentReminders', v);
              if (v)
                void sendAlertNotification(
                  'Appointment Reminders On',
                  'You will receive appointment reminders.',
                );
            }}
          />
          <View style={styles.sep} />
          <Row
            label="Vaccination Alerts"
            value={prefs.vaccinationAlerts}
            onValueChange={(v) => {
              update('vaccinationAlerts', v);
              if (v)
                void sendAlertNotification(
                  'Vaccination Alerts On',
                  'You will receive vaccination alerts.',
                );
            }}
          />
          <View style={styles.sep} />
          <Row
            label="Marketing & Promotions"
            value={prefs.marketingNotifications}
            onValueChange={(v) => {
              update('marketingNotifications', v);
              if (v)
                void sendAlertNotification(
                  'Marketing Notifications On',
                  'You will receive offers and updates from PetChain.',
                );
            }}
          />
        </View>

        {/* ── Notification Templates ── */}
        <SectionHeader title="Notification Templates" />
        <View style={styles.card}>
          <Text style={styles.templateHint}>
            Customize reminder messages. Supported variables:{' '}
            {SUPPORTED_VARIABLES.map((v) => `{${v}}`).join(', ')}
          </Text>
          {TEMPLATE_TYPES.map(({ key, label }, index) => {
            const error = templateErrors[key];
            const preview = renderTemplate(templates[key] || DEFAULT_TEMPLATES[key]);
            return (
              <View key={key}>
                {index > 0 && <View style={styles.sep} />}
                <View style={styles.templateBlock}>
                  <Text style={styles.rowLabel}>{label}</Text>
                  <TextInput
                    style={[styles.templateInput, error ? styles.templateInputError : null]}
                    value={templates[key]}
                    onChangeText={(text) => updateTemplate(key, text)}
                    placeholder={DEFAULT_TEMPLATES[key]}
                    multiline
                    accessibilityLabel={`${label} template`}
                  />
                  {error ? <Text style={styles.templateError}>{error}</Text> : null}
                  <Text style={styles.templatePreviewLabel}>Preview</Text>
                  <Text style={styles.templatePreview}>{preview}</Text>
                </View>
              </View>
            );
          })}
        </View>

        {/* ── By Pet ── */}
        {pets.length > 0 && (
          <>
            <SectionHeader title="By Pet" />
            {pets.map((pet) => {
              const override = getPetOverride(pet.id);
              return (
                <View key={pet.id} style={styles.card}>
                  <Text style={styles.petName}>{pet.name}</Text>
                  <View style={styles.sep} />
                  <Row
                    label="Medication Reminders"
                    value={override.medicationReminders ?? prefs.medicationReminders}
                    onValueChange={(v) => updatePetOverride(pet.id, 'medicationReminders', v)}
                  />
                  <View style={styles.sep} />
                  <Row
                    label="Appointment Reminders"
                    value={override.appointmentReminders ?? prefs.appointmentReminders}
                    onValueChange={(v) => updatePetOverride(pet.id, 'appointmentReminders', v)}
                  />
                  <View style={styles.sep} />
                  <Row
                    label="Vaccination Alerts"
                    value={override.vaccinationAlerts ?? prefs.vaccinationAlerts}
                    onValueChange={(v) => updatePetOverride(pet.id, 'vaccinationAlerts', v)}
                  />
                </View>
              );
            })}
          </>
        )}

        {saved && (
          <Text style={styles.successText} accessibilityLiveRegion="polite">
            ✓ Preferences saved
          </Text>
        )}

        <SectionHeader title="Geofence Zones" />
        <View style={styles.card}>
          <Text style={styles.rowLabel}>
            Per-pet geofence zones (Home, Vet clinic, Park) and enter/exit channel settings are configured from each pet profile.
          </Text>
        </View>

        {/* ── Save ── */}
        <TouchableOpacity
          style={[styles.saveBtn, saving && styles.saveBtnDisabled]}
          onPress={() => void handleSave()}
          disabled={saving}
          accessibilityRole="button"
          accessibilityLabel="Save notification preferences"
        >
          <Text style={styles.saveBtnText}>
            {saving ? 'Saving…' : saved ? 'Saved ✓' : 'Save Preferences'}
          </Text>
        </TouchableOpacity>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f5f5f5' },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#fff',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#ddd',
  },
  backBtn: { paddingRight: 12 },
  backText: { color: '#4CAF50', fontSize: 16 },
  title: { fontSize: 18, fontWeight: '600', color: '#222' },
  content: { padding: 16, paddingBottom: 40 },
  sectionHeader: {
    fontSize: 13,
    fontWeight: '600',
    color: '#666',
    textTransform: 'uppercase',
    marginTop: 16,
    marginBottom: 8,
  },
  card: {
    backgroundColor: '#fff',
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 4,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
  },
  rowLabel: { fontSize: 15, color: '#222' },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: '#eee' },
  templateHint: { fontSize: 12, color: '#888', paddingVertical: 10 },
  templateBlock: { paddingVertical: 12 },
  templateInput: {
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 8,
    padding: 10,
    marginTop: 8,
    fontSize: 14,
    color: '#222',
    minHeight: 60,
    textAlignVertical: 'top',
  },
  hint: { fontSize: 12, color: '#aaa', paddingBottom: 6 },
  channelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
  },
  channelInfo: { flex: 1, paddingRight: 12 },
  channelDescription: { fontSize: 12, color: '#666', marginTop: 2 },
  channelVersion: { fontSize: 12, color: '#4CAF50', fontWeight: '600' },
  urgentNote: { fontSize: 12, color: '#d32f2f', paddingBottom: 10, fontWeight: '500' },
  successText: {
    color: '#4CAF50',
    fontSize: 13,
    textAlign: 'center',
    marginTop: 12,
  },
  templateInputError: { borderColor: '#d32f2f' },
  templateError: { color: '#d32f2f', fontSize: 12, marginTop: 6 },
  templatePreviewLabel: { fontSize: 12, color: '#888', marginTop: 10 },
  templatePreview: { fontSize: 14, color: '#333', marginTop: 4 },
  saveBtn: {
    backgroundColor: '#4CAF50',
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 24,
  },
  saveBtnDisabled: { opacity: 0.6 },
  saveBtnText: { color: '#fff', fontSize: 16, fontWeight: '600' },
});

export default NotificationPreferencesScreen;
