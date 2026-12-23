import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

import { HeaderOfflineStatus, useOfflineStatus } from '../components/OfflineIndicator';
import {
  searchIndexedMedicalRecords,
  type MedicalRecordSearchFilters,
  type MedicalRecordSearchHit,
} from '../services/medicalRecordSearchIndex';
import {
  addRecentSearch,
  getRecentSearches,
  removeRecentSearch,
} from '../services/searchSuggestionsService';

interface Props {
  petId: string;
  onBack: () => void;
}

const DEBOUNCE_MS = 300;
const MAX_RECENT = 10;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const TYPE_FILTERS: Array<{ label: string; value: MedicalRecordSearchFilters['type'] }> = [
  { label: 'All', value: undefined },
  { label: 'Vaccination', value: 'vaccination' },
  { label: 'Treatment', value: 'treatment' },
  { label: 'Diagnosis', value: 'diagnosis' },
];

/** Highlight every query word within a string. */
function HighlightedText({ text, query, style }: { text: string; query: string; style?: object }) {
  const terms = query.trim().split(/\s+/).filter(Boolean);
  if (terms.length === 0 || !text) return <Text style={style}>{text}</Text>;

  // Splitting on a capture group puts matches at odd indices.
  const pattern = new RegExp(
    `(${terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`,
    'gi',
  );
  const parts = text.split(pattern);
  return (
    <Text style={style}>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <Text key={i} style={styles.highlight}>
            {part}
          </Text>
        ) : (
          part
        ),
      )}
    </Text>
  );
}

const MedicalRecordSearchScreen: React.FC<Props> = ({ petId, onBack }) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MedicalRecordSearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  const [showRecents, setShowRecents] = useState(false);
  const [filters, setFilters] = useState<MedicalRecordSearchFilters>({});
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const offlineStatus = useOfflineStatus();
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    getRecentSearches().then((recents) => setRecentSearches(recents.slice(0, MAX_RECENT)));
  }, []);

  const runSearch = useCallback(
    async (q: string, activeFilters: MedicalRecordSearchFilters = filters) => {
      if (!q.trim()) {
        setResults([]);
        setSearched(false);
        return;
      }
      setLoading(true);
      setSearched(true);
      setShowRecents(false);
      try {
        const data = await searchIndexedMedicalRecords(petId, q, activeFilters);
        setResults(data);
        await addRecentSearch(q);
        const updated = await getRecentSearches();
        setRecentSearches(updated.slice(0, MAX_RECENT));
      } catch {
        Alert.alert('Error', 'Failed to search medical records.');
      } finally {
        setLoading(false);
      }
    },
    [petId, filters],
  );

  const handleChangeText = (text: string) => {
    setQuery(text);
    setShowRecents(text.length === 0);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => runSearch(text), DEBOUNCE_MS);
  };

  const handleSelectRecent = (q: string) => {
    setQuery(q);
    setShowRecents(false);
    void runSearch(q);
  };

  const applyFilters = (next: MedicalRecordSearchFilters) => {
    setFilters(next);
    if (query.trim()) void runSearch(query, next);
  };

  const handleStartDateChange = (text: string) => {
    setStartDate(text);
    applyFilters({ ...filters, startDate: ISO_DATE.test(text) ? text : undefined });
  };

  const handleEndDateChange = (text: string) => {
    setEndDate(text);
    applyFilters({ ...filters, endDate: ISO_DATE.test(text) ? text : undefined });
  };

  const handleRemoveRecent = async (q: string) => {
    const updated = await removeRecentSearch(q);
    setRecentSearches(updated.slice(0, MAX_RECENT));
  };

  const renderItem = useCallback(
    ({ item }: { item: MedicalRecordSearchHit }) => {
      const { record } = item;
      return (
        <View style={styles.card} accessibilityRole="text">
          <View style={styles.cardRow}>
            <Text style={styles.badge}>{record.type}</Text>
            <Text style={styles.date}>{new Date(record.date).toLocaleDateString()}</Text>
          </View>
          {item.excerpt ? (
            <HighlightedText text={item.excerpt} query={query} style={styles.notes} />
          ) : null}
          {record.veterinarian ? (
            <HighlightedText
              text={`Vet: ${record.veterinarian}`}
              query={query}
              style={styles.meta}
            />
          ) : null}
          {record.documents?.length ? (
            <Text style={styles.meta}>
              {record.documents.length} attachment{record.documents.length === 1 ? '' : 's'}
            </Text>
          ) : null}
          {!offlineStatus?.isOnline ? <Text style={styles.cachedChip}>Cached</Text> : null}
        </View>
      );
    },
    [offlineStatus?.isOnline, query],
  );

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity
          onPress={onBack}
          style={styles.backBtn}
          accessibilityRole="button"
          accessibilityLabel="Back"
          testID="back-button"
        >
          <Text style={styles.backText}>‹ Back</Text>
        </TouchableOpacity>
        <View style={styles.titleRow}>
          <Text style={styles.title}>Search Records</Text>
          <HeaderOfflineStatus />
        </View>
      </View>

      {!offlineStatus?.isOnline ? (
        <View style={styles.cachedBanner}>
          <Text style={styles.cachedBannerText}>Showing cached records while offline.</Text>
        </View>
      ) : null}

      <View style={styles.searchRow}>
        <TextInput
          style={styles.input}
          placeholder="Search by diagnosis, notes, vet…"
          value={query}
          onChangeText={handleChangeText}
          onFocus={() => setShowRecents(query.length === 0)}
          onSubmitEditing={() => runSearch(query)}
          returnKeyType="search"
          accessibilityLabel="Search medical records"
          testID="search-input"
        />
        {query.length > 0 && (
          <TouchableOpacity
            style={styles.clearBtn}
            onPress={() => {
              setQuery('');
              setResults([]);
              setSearched(false);
              setShowRecents(true);
            }}
            accessibilityLabel="Clear search"
            testID="clear-button"
          >
            <Text style={styles.clearText}>✕</Text>
          </TouchableOpacity>
        )}
      </View>

      <View style={styles.filterBar}>
        <View style={styles.chipRow}>
          {TYPE_FILTERS.map((option) => {
            const active = filters.type === option.value;
            return (
              <TouchableOpacity
                key={option.label}
                style={[styles.chip, active && styles.chipActive]}
                onPress={() => applyFilters({ ...filters, type: option.value })}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                testID={`type-filter-${option.label.toLowerCase()}`}
              >
                <Text style={[styles.chipText, active && styles.chipTextActive]}>
                  {option.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
        <View style={styles.dateRow}>
          <TextInput
            style={styles.dateInput}
            placeholder="From YYYY-MM-DD"
            value={startDate}
            onChangeText={handleStartDateChange}
            autoCapitalize="none"
            accessibilityLabel="Start date"
            testID="start-date-input"
          />
          <TextInput
            style={styles.dateInput}
            placeholder="To YYYY-MM-DD"
            value={endDate}
            onChangeText={handleEndDateChange}
            autoCapitalize="none"
            accessibilityLabel="End date"
            testID="end-date-input"
          />
        </View>
      </View>

      {showRecents && recentSearches.length > 0 && (
        <View style={styles.recentsContainer}>
          <Text style={styles.recentsTitle}>Recent Searches</Text>
          {recentSearches.map((r) => (
            <View key={r} style={styles.recentRow}>
              <TouchableOpacity
                style={styles.recentItem}
                onPress={() => handleSelectRecent(r)}
                testID={`recent-${r}`}
              >
                <Text style={styles.recentText}>{r}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => handleRemoveRecent(r)}
                accessibilityLabel={`Remove ${r}`}
              >
                <Text style={styles.recentRemove}>✕</Text>
              </TouchableOpacity>
            </View>
          ))}
        </View>
      )}

      {loading ? (
        <ActivityIndicator style={styles.loader} size="large" color="#4CAF50" />
      ) : (
        <FlatList
          data={results}
          keyExtractor={(hit) => hit.record.id}
          renderItem={renderItem}
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            searched ? (
              <Text style={styles.empty} accessibilityLiveRegion="polite">
                No records found for "{query}".
              </Text>
            ) : null
          }
          removeClippedSubviews
          maxToRenderPerBatch={10}
          windowSize={5}
          initialNumToRender={10}
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f5f5f5' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderBottomColor: '#e0e0e0',
    gap: 12,
  },
  backBtn: { padding: 4 },
  backText: { fontSize: 17, color: '#4CAF50' },
  title: { fontSize: 17, fontWeight: '700', color: '#1a1a1a' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cachedBanner: {
    backgroundColor: '#fff3e0',
    borderBottomWidth: 1,
    borderBottomColor: '#ffe0b2',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  cachedBannerText: { color: '#a54900', fontSize: 12, fontWeight: '600' },
  searchRow: {
    flexDirection: 'row',
    padding: 12,
    gap: 8,
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderBottomColor: '#e0e0e0',
    alignItems: 'center',
  },
  input: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
    backgroundColor: '#fafafa',
  },
  clearBtn: { padding: 6 },
  clearText: { fontSize: 14, color: '#999' },
  recentsContainer: {
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderBottomColor: '#e0e0e0',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  recentsTitle: { fontSize: 12, fontWeight: '700', color: '#999', marginBottom: 6 },
  recentRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  recentItem: { flex: 1, paddingVertical: 6 },
  recentText: { fontSize: 14, color: '#333' },
  recentRemove: { fontSize: 12, color: '#bbb', paddingLeft: 8 },
  loader: { marginTop: 40 },
  list: { padding: 12 },
  card: {
    backgroundColor: '#fff',
    borderRadius: 10,
    padding: 14,
    marginBottom: 10,
    shadowColor: '#000',
    shadowOpacity: 0.06,
    shadowRadius: 4,
    elevation: 2,
  },
  cardRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 },
  badge: {
    fontSize: 12,
    fontWeight: '700',
    color: '#4CAF50',
    textTransform: 'capitalize',
    backgroundColor: '#e8f5e9',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 4,
  },
  date: { fontSize: 12, color: '#999' },
  notes: { fontSize: 14, color: '#333', marginBottom: 4 },
  meta: { fontSize: 12, color: '#888' },
  highlight: { backgroundColor: '#fff176', fontWeight: '700', color: '#1a1a1a' },
  cachedChip: {
    alignSelf: 'flex-start',
    marginTop: 8,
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
  filterBar: {
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderBottomColor: '#e0e0e0',
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 14,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  chipActive: { backgroundColor: '#e8f5e9', borderColor: '#4CAF50' },
  chipText: { fontSize: 12, color: '#666' },
  chipTextActive: { color: '#4CAF50', fontWeight: '700' },
  dateRow: { flexDirection: 'row', gap: 8 },
  dateInput: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 12,
    backgroundColor: '#fafafa',
  },
  empty: { textAlign: 'center', color: '#999', marginTop: 40, fontSize: 15 },
});

export default MedicalRecordSearchScreen;
