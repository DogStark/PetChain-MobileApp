import React, { useEffect, useState } from 'react';
import { Alert, StyleSheet, Switch, Text, TextInput, TouchableOpacity, View } from 'react-native';
import MapView, { Circle, Marker, type MapPressEvent } from 'react-native-maps';

import {
  deleteGeofenceZone,
  getGeofenceEvents,
  getGeofenceZones,
  logGeofenceEvent,
  requestBackgroundLocationWithRationale,
  saveGeofenceZone,
  type GeofenceChannel,
  type GeofenceZone,
} from '../services/geofenceService';

const CHANNELS: GeofenceChannel[] = ['sos', 'appointment', 'general'];

function emptyZone(petId: string): GeofenceZone {
  return {
    id: `gz_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    petId,
    name: 'Home',
    latitude: 37.78825,
    longitude: -122.4324,
    radiusM: 150,
    notifyOnEnter: { sos: true, appointment: false, general: true },
    notifyOnExit: { sos: true, appointment: false, general: true },
    createdAt: new Date().toISOString(),
  };
}

export function GeofenceZonesSection({ petId }: { petId: string }) {
  const [zones, setZones] = useState<GeofenceZone[]>([]);
  const [draft, setDraft] = useState<GeofenceZone>(() => emptyZone(petId));
  const [eventsCount, setEventsCount] = useState(0);

  const load = async () => {
    const [z, e] = await Promise.all([getGeofenceZones(petId), getGeofenceEvents(petId)]);
    setZones(z);
    setEventsCount(e.length);
  };

  useEffect(() => {
    void load();
  }, [petId]);

  const onMapPress = (e: MapPressEvent) => {
    const { latitude, longitude } = e.nativeEvent.coordinate;
    setDraft((d) => ({ ...d, latitude, longitude }));
  };

  const save = async () => {
    const granted = await requestBackgroundLocationWithRationale();
    if (!granted) {
      Alert.alert('Permission needed', 'Background location permission is required for geofence alerts.');
      return;
    }
    if (!draft.name.trim()) {
      Alert.alert('Missing name', 'Please name the zone (e.g. Home, Vet clinic, Park).');
      return;
    }
    await saveGeofenceZone(draft);
    await logGeofenceEvent({
      petId,
      zoneId: draft.id,
      zoneName: draft.name,
      action: 'enter',
      channelsNotified: [],
    }); // audit trail entry for zone configuration/save
    setDraft(emptyZone(petId));
    await load();
    Alert.alert('Saved', 'Geofence zone saved.');
  };

  const remove = async (zone: GeofenceZone) => {
    await deleteGeofenceZone(zone.id);
    await logGeofenceEvent({ petId, zoneId: zone.id, zoneName: zone.name, action: 'exit', channelsNotified: [] });
    await load();
  };

  const toggle = async (zone: GeofenceZone, kind: 'enter' | 'exit', channel: GeofenceChannel, value: boolean) => {
    const next: GeofenceZone = {
      ...zone,
      notifyOnEnter: kind === 'enter' ? { ...zone.notifyOnEnter, [channel]: value } : zone.notifyOnEnter,
      notifyOnExit: kind === 'exit' ? { ...zone.notifyOnExit, [channel]: value } : zone.notifyOnExit,
    };
    await saveGeofenceZone(next);
    await load();
  };

  return (
    <View style={styles.card}>
      <Text style={styles.title}>Geofence Zones</Text>
      <Text style={styles.help}>Tap the map to place a zone center. Configure enter/exit notifications per channel.</Text>

      <TextInput
        style={styles.input}
        value={draft.name}
        onChangeText={(name) => setDraft((d) => ({ ...d, name }))}
        placeholder="Zone name (Home, Vet clinic, Park)"
        accessibilityLabel="Geofence zone name"
      />
      <Text style={styles.meta}>Radius (meters): {Math.round(draft.radiusM)}</Text>
      <View style={styles.radiusRow}>
        {[100, 150, 300, 500].map((r) => (
          <TouchableOpacity key={r} style={[styles.radiusChip, draft.radiusM === r && styles.radiusChipActive]} onPress={() => setDraft((d) => ({ ...d, radiusM: r }))}>
            <Text style={[styles.radiusChipText, draft.radiusM === r && styles.radiusChipTextActive]}>{r}m</Text>
          </TouchableOpacity>
        ))}
      </View>

      <MapView
        style={styles.map}
        initialRegion={{ latitude: draft.latitude, longitude: draft.longitude, latitudeDelta: 0.02, longitudeDelta: 0.02 }}
        onPress={onMapPress}
      >
        <Marker coordinate={{ latitude: draft.latitude, longitude: draft.longitude }} title={draft.name || 'Zone'} />
        <Circle center={{ latitude: draft.latitude, longitude: draft.longitude }} radius={draft.radiusM} strokeColor="#2563eb" fillColor="rgba(37,99,235,0.15)" />
      </MapView>

      <TouchableOpacity style={styles.saveBtn} onPress={() => void save()} accessibilityRole="button">
        <Text style={styles.saveBtnText}>Save Zone</Text>
      </TouchableOpacity>

      <Text style={styles.meta}>Saved zones: {zones.length} · Local audit events: {eventsCount}</Text>

      {zones.map((zone) => (
        <View key={zone.id} style={styles.zoneCard}>
          <View style={styles.zoneHeader}>
            <Text style={styles.zoneName}>{zone.name}</Text>
            <TouchableOpacity onPress={() => void remove(zone)} accessibilityRole="button">
              <Text style={styles.remove}>Remove</Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.meta}>{zone.latitude.toFixed(4)}, {zone.longitude.toFixed(4)} · {zone.radiusM}m</Text>
          {(['enter', 'exit'] as const).map((kind) => (
            <View key={kind} style={styles.channelBlock}>
              <Text style={styles.channelTitle}>{kind === 'enter' ? 'On enter' : 'On exit'}</Text>
              {CHANNELS.map((channel) => (
                <View key={`${zone.id}-${kind}-${channel}`} style={styles.toggleRow}>
                  <Text style={styles.toggleLabel}>{channel.toUpperCase()}</Text>
                  <Switch
                    value={kind === 'enter' ? zone.notifyOnEnter[channel] : zone.notifyOnExit[channel]}
                    onValueChange={(v) => void toggle(zone, kind, channel, v)}
                  />
                </View>
              ))}
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 16, marginBottom: 12, elevation: 2 },
  title: { fontSize: 16, fontWeight: '700', color: '#1F2933', marginBottom: 8 },
  help: { fontSize: 12, color: '#6b7280', marginBottom: 10 },
  input: { borderWidth: 1, borderColor: '#e5e7eb', borderRadius: 10, padding: 10, marginBottom: 8, color: '#111827' },
  map: { height: 220, borderRadius: 12, marginVertical: 10 },
  meta: { fontSize: 12, color: '#6b7280', marginBottom: 6 },
  radiusRow: { flexDirection: 'row', gap: 8, marginBottom: 8 },
  radiusChip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, backgroundColor: '#f3f4f6' },
  radiusChipActive: { backgroundColor: '#2563eb' },
  radiusChipText: { color: '#374151', fontSize: 12, fontWeight: '600' },
  radiusChipTextActive: { color: '#fff' },
  saveBtn: { backgroundColor: '#2563eb', borderRadius: 10, paddingVertical: 10, alignItems: 'center', marginBottom: 10 },
  saveBtnText: { color: '#fff', fontWeight: '700' },
  zoneCard: { borderTopWidth: 1, borderTopColor: '#e5e7eb', paddingTop: 10, marginTop: 10 },
  zoneHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  zoneName: { fontSize: 14, fontWeight: '700', color: '#111827' },
  remove: { color: '#dc2626', fontWeight: '600' },
  channelBlock: { marginTop: 8 },
  channelTitle: { fontSize: 12, fontWeight: '700', color: '#374151', marginBottom: 4 },
  toggleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 2 },
  toggleLabel: { fontSize: 12, color: '#374151' },
});

export default GeofenceZonesSection;
