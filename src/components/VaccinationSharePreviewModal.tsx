import React from 'react';
import { Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import type { CertificateSharedField } from '../services/vaccinationService';

interface Props {
  visible: boolean;
  certificateId: string;
  fileName: string;
  fields: CertificateSharedField[];
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Full-screen preview shown before the share sheet opens. It is rendered by
 * VaccinationScreen, which already holds useSecureScreen() (screen-capture
 * prevention) for as long as the screen is mounted.
 */
const VaccinationSharePreviewModal: React.FC<Props> = ({
  visible,
  certificateId,
  fileName,
  fields,
  onConfirm,
  onCancel,
}) => (
  <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onCancel}>
    <View style={styles.container}>
      <Text style={styles.title}>Preview certificate</Text>
      <ScrollView contentContainerStyle={styles.body}>
        <Text style={styles.meta}>File: {fileName}</Text>
        <Text style={styles.meta}>Certificate ID: {certificateId}</Text>
        <Text style={styles.heading}>Data that will be shared</Text>
        {fields.map((f) => (
          <View key={f.label} style={styles.row}>
            <Text style={styles.label}>{f.label}</Text>
            <Text style={styles.value}>{f.value}</Text>
          </View>
        ))}
      </ScrollView>
      <View style={styles.actions}>
        <TouchableOpacity onPress={onCancel} accessibilityRole="button">
          <Text style={styles.cancel}>Cancel</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.confirmBtn} onPress={onConfirm} accessibilityRole="button">
          <Text style={styles.confirm}>Confirm and share</Text>
        </TouchableOpacity>
      </View>
    </View>
  </Modal>
);

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff', paddingTop: 48 },
  title: { fontSize: 20, fontWeight: '700', paddingHorizontal: 16, marginBottom: 12 },
  body: { padding: 16 },
  meta: { color: '#555', marginBottom: 4 },
  heading: { fontWeight: '600', marginTop: 16, marginBottom: 8 },
  row: { marginBottom: 10 },
  label: { color: '#666', fontSize: 12 },
  value: { fontSize: 15 },
  actions: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 16 },
  cancel: { color: '#B00020', fontWeight: '600' },
  confirmBtn: { backgroundColor: '#0A66C2', paddingVertical: 10, paddingHorizontal: 16, borderRadius: 8 },
  confirm: { color: '#fff', fontWeight: '600' },
});

export default VaccinationSharePreviewModal;
