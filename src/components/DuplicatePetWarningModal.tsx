import React from 'react';
import { Image, Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import type { Pet } from '../services/petService';

interface Props {
  visible: boolean;
  duplicates: Pet[];
  onProceed: () => void;
  onDismiss: () => void;
  onOpenExisting?: (pet: Pet) => void;
}

const DuplicatePetWarningModal: React.FC<Props> = ({
  visible,
  duplicates,
  onProceed,
  onDismiss,
  onOpenExisting,
}) => (
  <Modal visible={visible} animationType="fade" transparent onRequestClose={onDismiss}>
    <View style={styles.overlay}>
      <View style={styles.card}>
        <Text style={styles.title}>Possible duplicate pet</Text>
        <Text style={styles.message}>
          You already have a pet with the same name and species. Register anyway?
        </Text>
        <ScrollView style={styles.list}>
          {duplicates.map((pet) => (
            <View key={pet.id} style={styles.item}>
              {pet.thumbnailUrl || pet.photoUrl ? (
                <Image source={{ uri: pet.thumbnailUrl ?? pet.photoUrl }} style={styles.photo} />
              ) : (
                <View style={[styles.photo, styles.placeholder]} />
              )}
              <View style={styles.info}>
                <Text style={styles.name}>{pet.name}</Text>
                <Text style={styles.sub}>{pet.breed ? `${pet.species} · ${pet.breed}` : pet.species}</Text>
              </View>
              {onOpenExisting ? (
                <TouchableOpacity onPress={() => onOpenExisting(pet)} accessibilityRole="button">
                  <Text style={styles.link}>View</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ))}
        </ScrollView>
        <View style={styles.actions}>
          <TouchableOpacity onPress={onDismiss} accessibilityRole="button">
            <Text style={styles.link}>Cancel</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={onProceed} accessibilityRole="button">
            <Text style={styles.link}>Register anyway</Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  </Modal>
);

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: 24 },
  card: { backgroundColor: '#fff', borderRadius: 12, padding: 16, maxHeight: '80%' },
  title: { fontSize: 18, fontWeight: '700', marginBottom: 8 },
  message: { color: '#444', marginBottom: 12 },
  list: { marginBottom: 12 },
  item: { flexDirection: 'row', alignItems: 'center', marginBottom: 10 },
  photo: { width: 48, height: 48, borderRadius: 24 },
  placeholder: { backgroundColor: '#ddd' },
  info: { flex: 1, marginLeft: 12 },
  name: { fontWeight: '600' },
  sub: { color: '#666' },
  link: { color: '#0A66C2', fontWeight: '600' },
  actions: { flexDirection: 'row', justifyContent: 'space-between' },
});

export default DuplicatePetWarningModal;
