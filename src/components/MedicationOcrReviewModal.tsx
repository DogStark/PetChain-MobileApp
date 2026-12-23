import React, { useEffect, useState } from 'react';
import {
  Modal,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

import type { MedicationLabelFields } from '../services/medicationLabelOcrService';
import { isLowConfidence } from '../services/medicationLabelOcrService';

export interface MedicationOcrReviewModalProps {
  visible: boolean;
  fields: MedicationLabelFields | null;
  onSave: (values: { name: string; dosage: string; frequency: string }) => void;
  onCancel: () => void;
}

export function MedicationOcrReviewModal({
  visible,
  fields,
  onSave,
  onCancel,
}: MedicationOcrReviewModalProps) {
  const [name, setName] = useState('');
  const [dosage, setDosage] = useState('');
  const [frequency, setFrequency] = useState('');

  useEffect(() => {
    if (visible && fields) {
      setName(fields.name.value);
      setDosage(fields.dosage.value);
      setFrequency(fields.frequency.value);
    }
  }, [visible, fields]);

  const renderField = (
    label: string,
    value: string,
    onChange: (v: string) => void,
    confidence: number,
    testID: string,
  ) => {
    const low = confidence < 80;
    return (
      <View style={styles.field}>
        <Text style={styles.label}>{label}</Text>
        <TextInput
          value={value}
          onChangeText={onChange}
          style={[styles.input, low && styles.inputLowConfidence]}
          placeholder={label}
          accessibilityLabel={label}
          testID={testID}
        />
        <Text style={[styles.confidence, low && styles.confidenceLow]}>
          {low ? `Low confidence (${confidence}%) - please review` : `Confidence ${confidence}%`}
        </Text>
      </View>
    );
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onCancel}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <Text style={styles.title}>Review scanned label</Text>
          <Text style={styles.subtitle}>
            OCR can misread labels. Review and correct the fields before saving.
          </Text>

          {fields ? (
            <>
              {renderField('Medication name', name, setName, fields.name.confidence, 'ocr-name-input')}
              {renderField('Dosage', dosage, setDosage, fields.dosage.confidence, 'ocr-dosage-input')}
              {renderField('Frequency', frequency, setFrequency, fields.frequency.confidence, 'ocr-frequency-input')}
            </>
          ) : null}

          <View style={styles.actions}>
            <TouchableOpacity onPress={onCancel} style={[styles.button, styles.cancelButton]} accessibilityRole="button">
              <Text style={styles.cancelText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => onSave({ name: name.trim(), dosage: dosage.trim(), frequency: frequency.trim() })}
              style={[styles.button, styles.saveButton]}
              accessibilityRole="button"
            >
              <Text style={styles.saveText}>Save</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', padding: 20 },
  card: { backgroundColor: '#fff', borderRadius: 12, padding: 16 },
  title: { fontSize: 18, fontWeight: '700', color: '#111827', marginBottom: 4 },
  subtitle: { fontSize: 13, color: '#6b7280', marginBottom: 12 },
  field: { marginBottom: 12 },
  label: { fontSize: 13, fontWeight: '600', color: '#374151', marginBottom: 4 },
  input: { borderWidth: 1, borderColor: '#d1d5db', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, color: '#111827' },
  inputLowConfidence: { borderColor: '#f59e0b', backgroundColor: '#fffbeb' },
  confidence: { marginTop: 4, fontSize: 12, color: '#16a34a' },
  confidenceLow: { color: '#b45309' },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 8 },
  button: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 8 },
  cancelButton: { backgroundColor: '#f3f4f6' },
  saveButton: { backgroundColor: '#2563eb' },
  cancelText: { color: '#374151', fontWeight: '600' },
  saveText: { color: '#fff', fontWeight: '700' },
});

export default MedicationOcrReviewModal;
