import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  FlatList,
  RefreshControl,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';

import { EmptyState } from '../components/EmptyState';
import { HeaderOfflineStatus, useOfflineStatus } from '../components/OfflineIndicator';
import { OptimizedImage } from '../components/OptimizedImage';
import PaywallModal from '../components/PaywallModal';
import PetAggregateView from '../components/PetAggregateView';
import PetSelectorBar from '../components/PetSelectorBar';
import { RetryError } from '../components/RetryError';
import { SkeletonCard } from '../components/SkeletonCard';
import SOSButton from '../components/SOSButton';
import { usePetContext } from '../context/PetContext';
import { useTheme } from '../context/ThemeContext';
import { useToast } from '../context/ToastContext';
import { useMinimumLoadingTime } from '../hooks/useMinimumLoadingTime';
import petService, { type Pet } from '../services/petService';
import subscriptionService, { type SubscriptionStatus } from '../services/subscriptionService';
import { evaluateFreshness } from '../utils/freshness';
import { directionalValue } from '../utils/rtl';
import { useRetry } from '../utils/useRetry';

interface Props {
  onSelectPet: (pet: Pet) => void;
  onAddPet: () => void;
  onAdoptPet: () => void;
}

const PetListScreen: React.FC<Props> = ({ onSelectPet, onAddPet, onAdoptPet }) => {
  const [pets, setPets] = useState<Pet[]>([]);
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const offlineStatus = useOfflineStatus();
  const { refreshPets } = usePetContext();
  const { colors } = useTheme();
  const { show: showToast } = useToast();
  const [subscriptionStatus, setSubscriptionStatus] = useState<SubscriptionStatus>({
    isPremium: false,
    plan: 'free',
    expiresAt: null,
  });
  const [showPaywall, setShowPaywall] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [selectedPetIds, setSelectedPetIds] = useState<string[]>([]);
  const [isBulkBusy, setIsBulkBusy] = useState(false);

  const isSelectionMode = selectedPetIds.length > 0;

  const loadPets = useCallback(async () => {
    const data = await petService.getAllPets();
    setPets(data);
    // Cache timestamp only moves on a server-confirmed fetch, so a fallback to
    // cached data keeps the older time and the row below can flag it as stale.
    setCachedAt(await petService.getPetsCachedAt().catch(() => null));
    return data;
  }, []);

  const [retryState, execute, reset] = useRetry(loadPets, {
    maxRetries: 3,
    autoRetry: false,
  });

  // Enforce minimum 300ms display for skeleton
  const displayLoading = useMinimumLoadingTime(retryState.loading, { minLoadingTime: 300 });

  useEffect(() => {
    void execute();
  }, [execute]);

  useEffect(() => {
    subscriptionService
      .fetchBackendStatus()
      .then(setSubscriptionStatus)
      .catch(() => {
        /* keep free default */
      });
  }, []);

  const hasData = pets.length > 0;

  const freshness = evaluateFreshness({ lastVerifiedAt: cachedAt });
  const freshnessText =
    freshness.state === 'fresh' ? freshness.label : `${freshness.label} · may be outdated`;

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    const result = await execute();
    void refreshPets();

    // If the refresh failed but we already had data on screen, don't let
    // the inline RetryError replace the list — surface a toast instead and
    // keep showing the cached pets.
    if (result === undefined && hasData) {
      showToast("Couldn't refresh — showing cached data", { variant: 'error' });
    }
    setIsRefreshing(false);
  }, [execute, refreshPets, hasData, showToast]);

  const handleAddPet = useCallback(() => {
    const atLimit =
      !subscriptionStatus.isPremium && pets.length >= subscriptionService.FREE_PET_LIMIT;
    if (atLimit) {
      setShowPaywall(true);
    } else {
      onAddPet();
    }
  }, [subscriptionStatus.isPremium, pets.length, onAddPet]);

  // ─── Multi-select / bulk actions ───────────────────────────────────────────

  const exitSelectionMode = useCallback(() => {
    setSelectedPetIds([]);
  }, []);

  const togglePetSelection = useCallback((petId: string) => {
    setSelectedPetIds((current) =>
      current.includes(petId) ? current.filter((id) => id !== petId) : [...current, petId],
    );
  }, []);

  const handlePetPress = useCallback(
    (pet: Pet) => {
      if (isSelectionMode) {
        togglePetSelection(pet.id);
        return;
      }
      onSelectPet(pet);
    },
    [isSelectionMode, togglePetSelection, onSelectPet],
  );

  const handlePetLongPress = useCallback((pet: Pet) => {
    setSelectedPetIds((current) => (current.includes(pet.id) ? current : [...current, pet.id]));
  }, []);

  const handleBulkExport = useCallback(async () => {
    if (isBulkBusy) return;
    setIsBulkBusy(true);
    try {
      const { json, fileName, petCount } = await petService.exportPetsBulk(selectedPetIds);
      const fileUri = `${FileSystem.cacheDirectory}${fileName}`;
      await FileSystem.writeAsStringAsync(fileUri, json, {
        encoding: FileSystem.EncodingType.UTF8,
      });

      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(fileUri, {
          mimeType: 'application/json',
          dialogTitle: `Export ${petCount} pet record${petCount === 1 ? '' : 's'}`,
        });
      } else {
        Alert.alert('Export Ready', 'Sharing is not available on this device.');
      }
      exitSelectionMode();
    } catch {
      showToast('Could not export the selected pets', { variant: 'error' });
    } finally {
      setIsBulkBusy(false);
    }
  }, [isBulkBusy, selectedPetIds, exitSelectionMode, showToast]);

  const handleBulkShare = useCallback(async () => {
    if (isBulkBusy) return;
    setIsBulkBusy(true);
    try {
      const message = await petService.buildPetsShareMessage(selectedPetIds);
      await Share.share({ message, title: 'PetChain pet profiles' });
      exitSelectionMode();
    } catch {
      showToast('Could not share the selected pets', { variant: 'error' });
    } finally {
      setIsBulkBusy(false);
    }
  }, [isBulkBusy, selectedPetIds, exitSelectionMode, showToast]);

  const handleBulkArchive = useCallback(() => {
    if (isBulkBusy) return;
    const count = selectedPetIds.length;
    Alert.alert('Archive pets', `Archive ${count} selected pet${count === 1 ? '' : 's'}?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Archive',
        style: 'destructive',
        onPress: () => {
          setIsBulkBusy(true);
          petService
            .archivePetsBulk(selectedPetIds)
            .then(async (result) => {
              if (result.failed.length > 0) {
                showToast(`Archived ${result.succeeded.length}, failed ${result.failed.length}`, {
                  variant: 'error',
                });
              } else {
                showToast(`Archived ${result.succeeded.length} pet(s)`);
              }
              exitSelectionMode();
              await execute();
              void refreshPets();
            })
            .catch(() => showToast('Could not archive the selected pets', { variant: 'error' }))
            .finally(() => setIsBulkBusy(false));
        },
      },
    ]);
  }, [isBulkBusy, selectedPetIds, exitSelectionMode, showToast, execute, refreshPets]);

  const selectedCount = selectedPetIds.length;

  // card: padding 12 top + 12 bottom + avatar 56 + marginBottom 10 = 90
  const ITEM_HEIGHT = 90;
  const getItemLayout = useCallback(
    (_: ArrayLike<Pet> | null | undefined, index: number) => ({
      length: ITEM_HEIGHT,
      offset: ITEM_HEIGHT * index,
      index,
    }),
    [],
  );

  const renderItem = useCallback(
    ({ item, index }: { item: Pet; index: number }) => {
      const isSelected = selectedPetIds.includes(item.id);
      return (
        <TouchableOpacity
          style={[styles.card, isSelected && styles.cardSelected]}
          onPress={() => handlePetPress(item)}
          onLongPress={() => handlePetLongPress(item)}
          delayLongPress={400}
          accessibilityRole="button"
          accessibilityLabel={`${item.name}, ${item.species}`}
          accessibilityHint={
            isSelectionMode ? 'Toggles selection' : 'Opens pet details. Long press to select.'
          }
          accessibilityState={{ selected: isSelected }}
          testID={`pet-list-item-${index}`}
        >
          {isSelectionMode ? (
            <View
              style={[styles.checkbox, isSelected && styles.checkboxChecked]}
              testID={`pet-list-checkbox-${index}`}
            >
              {isSelected ? <Text style={styles.checkboxMark}>✓</Text> : null}
            </View>
          ) : null}
          {item.photoUrl || item.thumbnailUrl ? (
            <OptimizedImage
              uri={item.thumbnailUrl || item.photoUrl || ''}
              thumbnailUri={item.thumbnailUrl}
              blurhash={item.blurhash}
              style={styles.avatar}
              accessibilityLabel={`${item.name} photo`}
            />
          ) : (
            <View style={[styles.avatar, styles.avatarPlaceholder]}>
              <Text style={styles.avatarEmoji}>🐾</Text>
            </View>
          )}
          <View style={styles.cardInfo}>
            <Text style={styles.petName}>{item.name}</Text>
            <Text style={styles.petMeta}>
              {item.species}
              {item.breed ? ` · ${item.breed}` : ''}
            </Text>
            {item.dateOfBirth && (
              <Text style={styles.petMeta}>
                Born: {new Date(item.dateOfBirth).toLocaleDateString()}
              </Text>
            )}
            {!offlineStatus?.isOnline ? <Text style={
          )}
          <View style={styles.cardInfo}>
            <Text style={styles.petName}>{item.name}</Text>
            <Text style={styles.petMeta}>
              {item.species}
              {item.breed ? ` · ${item.breed}` : ''}
            </Text>
            {item.dateOfBirth && (
              <Text style={styles.petMeta}>
                Born: {new Date(item.dateOfBirth).toLocaleDateString()}
              </Text>
            )}
            {!offlineStatus?.isOnline ? <Text style={styles.cachedChip}>Cached</Text> : null}
          </View>
          {!isSelectionMode ? (
            <Text style={styles.chevron}>{directionalValue('›', '‹')}</Text>
          ) : null}
        </TouchableOpacity>
      );
    },
    [
      offlineStatus?.isOnline,
      selectedPetIds,
      isSelectionMode,
      handlePetPress,
      handlePetLongPress,
    ],
  );

  return (
    <View style={styles.container} testID="pet-list-screen">
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <Text style={styles.title}>{isSelectionMode ? `${selectedCount} selected` : 'My Pets'}</Text>
          <HeaderOfflineStatus />
        </View>
        {isSelectionMode ? (
          <TouchableOpacity
            style={styles.cancelBtn}
            onPress={exitSelectionMode}
            accessibilityRole="button"
            accessibilityLabel="Cancel selection"
            accessibilityHint="Exits multi-select without performing an action"
            testID="pet-list-cancel-selection"
          >
            <Text style={styles.cancelBtnText}>Cancel</Text>
          </TouchableOpacity>
        ) : (
          <>
            <TouchableOpacity
              style={styles.addBtn}
              onPress={handleAddPet}
              accessibilityRole="button"
              accessibilityLabel="Add pet"
              accessibilityHint="Adds a new pet"
              testID="add-pet-button"
            >
              <Text style={styles.addBtnText}>+ Add</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.adoptBtn}
              onPress={onAdoptPet}
              accessibilityRole="button"
              accessibilityLabel="Adopt pet"
              accessibilityHint="Browse shelter pets"
            >
              <Text style={styles.adoptBtnText}>Adopt</Text>
            </TouchableOpacity>
          </>
        )}
      </View>

      {isSelectionMode ? (
        <View style={styles.bulkBar} testID="pet-list-bulk-actions">
          <TouchableOpacity
            style={styles.bulkBtn}
            onPress={() => void handleBulkExport()}
            disabled={isBulkBusy}
            accessibilityRole="button"
            accessibilityLabel="Export selected pet records"
            accessibilityState={{ disabled: isBulkBusy }}
            testID="pet-list-bulk-export"
          >
            <Text style={styles.bulkBtnText}>Export</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.bulkBtn}
            onPress={() => void handleBulkShare()}
            disabled={isBulkBusy}
            accessibilityRole="button"
            accessibilityLabel="Share selected pet profiles"
            accessibilityState={{ disabled: isBulkBusy }}
            testID="pet-list-bulk-share"
          >
            <Text style={styles.bulkBtnText}>Share</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.bulkBtn, styles.bulkBtnDanger]}
            onPress={handleBulkArchive}
            disabled={isBulkBusy}
            accessibilityRole="button"
            accessibilityLabel="Archive selected pets"
            accessibilityState={{ disabled: isBulkBusy }}
            testID="pet-list-bulk-archive"
          >
            <Text style={styles.bulkBtnText}>Archive</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {/* Pet selector bar — Issue #151/#82 */}
      <PetSelectorBar onAddPet={handleAddPet} />

      {!offlineStatus?.isOnline ? (
        <View style={styles.cachedBanner}>
          <Text style={styles.cachedBannerText}>Showing cached pets while offline.</Text>
        </View>
      ) : null}

      {hasData ? (
        <View style={styles.freshnessRow}>
          <Text
            style={styles.freshnessText}
            accessibilityLiveRegion="polite"
            testID="pet-list-freshness"
          >
            {freshnessText}
          </Text>
          <TouchableOpacity
            onPress={() => void handleRefresh()}
            disabled={isRefreshing}
            style={styles.refreshBtn}
            accessibilityRole="button"
            accessibilityLabel="Refresh pet list"
            accessibilityHint="Fetches the latest pet records from the server"
            accessibilityState={{ disabled: isRefreshing, busy: isRefreshing }}
            testID="pet-list-refresh"
          >
            <Text style={styles.refreshBtnText}>{isRefreshing ? 'Refreshing…' : 'Refresh'}</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {/* Aggregate view — Issue #151/#82 */}
      <PetAggregateView onSelectPet={onSelectPet} />

      {retryState.error && !hasData ? (
        <RetryError
          error={retryState.error}
          onRetry={() => {
            reset();
            void execute();
          }}
          retryCount={retryState.retryCount}
          maxRetries={3}
        />
      ) : displayLoading ? (
        <View style={styles.list}>
          {Array.from({ length: 5 }).map((_, index) => (
            <SkeletonCard key={`skeleton-${index}`} />
          ))}
        </View>
      ) : (
        <FlatList
          data={pets}
          keyExtractor={(p) => p.id}
          renderItem={renderItem}
          getItemLayout={getItemLayout}
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            <EmptyState
              icon="paw"
              title="No Pets Yet"
              description="Get started by adding your first pet's profile to PetChain."
              buttonText="Add your first pet"
              onPress={handleAddPet}
            />
          }
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={handleRefresh}
              colors={[colors.primary]}
              tintColor={colors.primary}
            />
          }
          removeClippedSubviews
          maxToRenderPerBatch={10}
          windowSize={5}
          initialNumToRender={10}
        />
      )}

      <SOSButton style={styles.floatingSOS} />

      <PaywallModal
        visible={showPaywall}
        onClose={() => setShowPaywall(false)}
        onSubscribed={(status) => {
          setSubscriptionStatus(status);
          setShowPaywall(false);
          onAddPet();
        }}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f5f5f5' },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderBottomColor: '#e0e0e0',
  },
  title: { fontSize: 20, fontWeight: '700', color: '#1a1a1a' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  addBtn: {
    backgroundColor: '#4CAF50',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  addBtnText: { color: '#fff', fontWeight: '600' },
  adoptBtn: {
    marginLeft: 10,
    backgroundColor: '#12372a',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  adoptBtnText: { color: '#fff', fontWeight: '600' },
  cancelBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#12372a',
  },
  cancelBtnText: { color: '#12372a', fontWeight: '600' },
  bulkBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderBottomColor: '#e0e0e0',
  },
  bulkBtn: {
    flex: 1,
    backgroundColor: '#12372a',
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: 'center',
  },
  bulkBtnDanger: { backgroundColor: '#b3261e' },
  bulkBtnText: { color: '#fff', fontWeight: '600' },
  cardSelected: { borderWidth: 2, borderColor: '#12372a', backgroundColor: '#eef5f1' },
  checkbox: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: '#12372a',
    marginRight: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxChecked: { backgroundColor: '#12372a' },
  checkboxMark: { color: '#fff', fontSize: 14, fontWeight: '700' },
  loader: { marginTop: 40 },
  list: { padding: 12 },
  cachedBanner: {
    backgroundColor: '#fff3e0',
    borderBottomWidth: 1,
    borderBottomColor: '#ffe0b2',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  cachedBannerText: { color: '#a54900', fontSize: 12, fontWeight: '600' },
  freshnessRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 8,
  },
  freshnessText: { flex: 1, color: '#666', fontSize: 12 },
  refreshBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    minHeight: 32,
    justifyContent: 'center',
  },
  refreshBtnText: { color: '#12372a', fontSize: 13, fontWeight: '600' },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fff',
    borderRadius: 10,
    padding: 12,
    marginBottom: 10,
    shadowColor: '#000',
    shadowOpacity: 0.06,
    shadowRadius: 4,
    elevation: 2,
  },
  avatar: { width: 56, height: 56, borderRadius: 28, marginRight: 12 },
  avatarPlaceholder: { backgroundColor: '#e8f5e9', justifyContent: 'center', alignItems: 'center' },
  avatarEmoji: { fontSize: 24 },
  cardInfo: { flex: 1 },
  petName: { fontSize: 16, fontWeight: '700', color: '#1a1a1a' },
  petMeta: { fontSize: 13, color: '#666', marginTop: 2 },
  cachedChip: {
    alignSelf: 'flex-start',
    marginTop: 6,
    fontSize: 11,
    fontWeight: '700',
    color: '#a54900',
    backgroundColor: '#fff3e0',
    borderColor: '#ed6c02',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  chevron: { fontSize: 22, color: '#bbb' },
  empty: { textAlign: 'center', color: '#999', marginTop: 40, fontSize: 15 },
  floatingSOS: {
    position: 'absolute',
    bottom: 20,
    left: 20,
    right: 20,
    margin: 0,
    zIndex: 10,
  },
});

export default PetListScreen;
