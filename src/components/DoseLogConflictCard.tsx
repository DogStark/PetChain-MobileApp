import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';

import type { DoseLogConflict, DoseLogConflictResolution } from '../services/doseLogSyncService';

type Props = {
  conflict: DoseLogConflict;
  onResolve: (conflictId: string, resolution: DoseLogConflictResolution) => void;
};

export default function DoseLogConflictCard({ conflict, onResolve }: Props) {
  return (
    <View style={styles.card} testID={`dose-conflict-${conflict.id}`}>
      <Text style={styles.title}>Dose sync conflict</Text>
      <Text style={styles.body}>
        This dose was logged on different devices at different times. Choose which record to keep.
      </Text>
      <View style={styles.option}>
        <Text style={styles.optionLabel}>This device</Text>
        <Text style={styles.meta}>Taken at: {conflict.local.takenAt}</Text>
        <Text style={styles.meta}>Device: {conflict.local.deviceId || 'local'}</Text>
      </View>
      <View style={styles.option}>
        <Text style={styles.optionLabel}>Other device</Text>
        <Text style={styles.meta}>Taken at: {conflict.remote.takenAt}</Text>
        <Text style={styles.meta}>Device: {conflict.remote.deviceId || 'remote'}</Text>
      </View>
      <View style={styles.actions}>
        <TouchableOpacity
          style={styles.button}
          onPress={() => onResolve(conflict.id, 'keep_local')}
          testID="dose-conflict-keep-local"
        >
          <Text style={styles.buttonText}>Keep this device</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.button, styles.secondary]}
          onPress={() => onResolve(conflict.id, 'keep_remote')}
          testID="dose-conflict-keep-remote"
        >
          <Text style={styles.buttonText}>Keep other device</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderColor: '#F59E0B',
    backgroundColor: '#FFFBEB',
    borderRadius: 12,
    padding: 16,
    marginVertical: 8,
  },
  title: { fontSize: 16, fontWeight: '700', color: '#92400E', marginBottom: 6 },
  body: { color: '#78350F', marginBottom: 12 },
  option: { marginBottom: 10 },
  optionLabel: { fontWeight: '600', color: '#111827' },
  meta: { color: '#374151', fontSize: 12 },
  actions: { flexDirection: 'row', gap: 8 },
  button: {
    flex: 1,
    backgroundColor: '#2563EB',
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: 'center',
  },
  secondary: { backgroundColor: '#6B7280' },
  buttonText: { color: '#fff', fontWeight: '600', fontSize: 12 },
});
