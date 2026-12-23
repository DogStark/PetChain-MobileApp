/**
 * ExpenseExportScreen — Issue #1166 / #1466
 *
 * Lets the owner request a date-filtered export of a pet's expense history.
 * Shows the server-confirmed permission, the export's generation status,
 * and when its download link expires. Nothing is cached on the device and
 * nothing is shared automatically: the link is opened only on explicit tap.
 *
 * Issue #1466 adds a structured vet-visit cost breakdown (grouped by expense
 * category with per-category totals, each line linked to its medical record or
 * prescription), an insurance reimbursement summary, and PDF/CSV format choice.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

import {
  ExpenseExportError,
  getExpenseExport,
  getExpenseExportPermission,
  isExpenseExportExpired,
  requestExpenseExport,
  validateExpenseDateRange,
  MAX_EXPORT_RANGE_DAYS,
  type ExpenseExport,
  type ExpenseExportErrorCode,
  type ExpenseExportStatus,
} from '../services/expenseExportService';

interface Props {
  petId: string;
  petName?: string;
  onBack: () => void;
}

type PermissionState = 'checking' | 'allowed' | 'denied' | 'error';

type ExportFormat = 'pdf' | 'csv';

type ExpenseCategory = 'consultation' | 'medication' | 'diagnostics' | 'surgery' | 'other';

interface ExpenseLine {
  id: string;
  date: string;
  description: string;
  amount: number;
  category: ExpenseCategory;
  /** Linked medical record or prescription id, when available. */
  recordRef?: string;
}

interface CategoryTotal {
  category: ExpenseCategory;
  total: number;
  lines: ExpenseLine[];
}

const CATEGORY_LABEL: Record<ExpenseCategory, string> = {
  consultation: 'Consultation',
  medication: 'Medication',
  diagnostics: 'Diagnostics',
  surgery: 'Surgery',
  other: 'Other',
};

const CATEGORY_ORDER: ExpenseCategory[] = [
  'consultation',
  'medication',
  'diagnostics',
  'surgery',
  'other',
];

const STATUS_LABEL: Record<ExpenseExportStatus, string> = {
  queued: 'Queued',
  generating: 'Generating',
  ready: 'Ready',
  failed: 'Failed',
};

const ERROR_MESSAGE: Record<ExpenseExportErrorCode, string> = {
  PERMISSION_DENIED: 'You do not have permission to export this pet’s expenses.',
  INVALID_DATE: 'Enter dates as YYYY-MM-DD.',
  RANGE_REVERSED: 'The start date must be on or before the end date.',
  RANGE_TOO_LARGE: `Choose a range of ${MAX_EXPORT_RANGE_DAYS} days or fewer.`,
  NETWORK: 'You appear to be offline. Try again when you are connected.',
  FAILED: 'Something went wrong. Please try again.',
};

function isoDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function messageFor(err: unknown): string {
  return err instanceof ExpenseExportError ? ERROR_MESSAGE[err.code] : ERROR_MESSAGE.FAILED;
}

/**
 * Groups expense lines by category and computes per-category totals.
 * Exported so the breakdown logic can be unit tested independently of the UI.
 */
export function groupExpensesByCategory(lines: ExpenseLine[]): CategoryTotal[] {
  const byCategory = new Map<ExpenseCategory, ExpenseLine[]>();
  for (const line of lines) {
    const bucket = byCategory.get(line.category) ?? [];
    bucket.push(line);
    byCategory.set(line.category, bucket);
  }
  return CATEGORY_ORDER.filter((c) => byCategory.has(c)).map((category) => {
    const categoryLines = byCategory.get(category) ?? [];
    const total = categoryLines.reduce((sum, l) => sum + l.amount, 0);
    return { category, total, lines: categoryLines };
  });
}

/**
 * Builds the insurance reimbursement summary section from category totals.
 * Formatted for common pet insurance claim forms (per-category subtotals +
 * grand total). Exported for unit testing.
 */
export function buildReimbursementSummary(totals: CategoryTotal[]): {
  rows: { label: string; amount: number }[];
  grandTotal: number;
} {
  const rows = totals.map((t) => ({ label: CATEGORY_LABEL[t.category], amount: t.total }));
  const grandTotal = totals.reduce((sum, t) => sum + t.total, 0);
  return { rows, grandTotal };
}

export default function ExpenseExportScreen({ petId, petName, onBack }: Props) {
  const [permission, setPermission] = useState<PermissionState>('checking');
  const [from, setFrom] = useState(() => isoDate(new Date(new Date().getFullYear(), 0, 1)));
  const [to, setTo] = useState(() => isoDate(new Date()));
  const [format, setFormat] = useState<ExportFormat>('pdf');
  const [exportItem, setExportItem] = useState<ExpenseExport | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPermission = useCallback(async () => {
    setPermission('checking');
    setError(null);
    try {
      const res = await getExpenseExportPermission(petId);
      setPermission(res.canExport ? 'allowed' : 'denied');
    } catch (err) {
      if (err instanceof ExpenseExportError && err.code === 'PERMISSION_DENIED') {
        setPermission('denied');
      } else {
        setPermission('error');
        setError(messageFor(err));
      }
    }
  }, [petId]);

  useEffect(() => {
    loadPermission();
  }, [loadPermission]);

  const handleRequest = useCallback(async () => {
    const rangeError = validateExpenseDateRange(from, to);
    if (rangeError) {
      setError(ERROR_MESSAGE[rangeError]);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await requestExpenseExport({ petId, from, to, format });
      setExportItem(created);
      setCheckedAt(Date.now());
    } catch (err) {
      if (err instanceof ExpenseExportError && err.code === 'PERMISSION_DENIED') {
        setPermission('denied');
        setExportItem(null);
      }
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }, [from, to, petId, format]);

  const handleRefresh = useCallback(async () => {
    if (!exportItem) return;
    setBusy(true);
    setError(null);
    try {
      const latest = await getExpenseExport(petId, exportItem.id);
      setExportItem(latest);
      setCheckedAt(Date.now());
    } catch (err) {
      // Keep the last known status on screen; checkedAt shows how stale it is.
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }, [exportItem, petId]);

  const expired = exportItem ? isExpenseExportExpired(exportItem) : false;
  const canDownload = exportItem?.status === 'ready' && !!exportItem.downloadUrl && !expired;

  const handleDownload = useCallback(() => {
    if (canDownload && exportItem?.downloadUrl) {
      Linking.openURL(exportItem.downloadUrl);
    }
  }, [canDownload, exportItem]);

  const lines: ExpenseLine[] = useMemo(
    () => (exportItem && 'lines' in exportItem ? (exportItem as { lines?: ExpenseLine[] }).lines ?? [] : []),
    [exportItem],
  );
  const categoryTotals = useMemo(() => groupExpensesByCategory(lines), [lines]);
  const reimbursement = useMemo(() => buildReimbursementSummary(categoryTotals), [categoryTotals]);

  const title = petName ? `Expense export — ${petName}` : 'Expense export';

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={styles.title} accessibilityRole="header">
        {title}
      </Text>
      <Text style={styles.notice}>
        Exports contain private pet and cost records. Keep the file safe and delete it when you no
        longer need it.
      </Text>

      {permission === 'checking' && (
        <ActivityIndicator accessibilityLabel="Checking export permission" />
      )}

      {permission === 'denied' && (
        <Text style={styles.error} accessibilityRole="alert">
          {ERROR_MESSAGE.PERMISSION_DENIED}
        </Text>
      )}

      {permission === 'error' && (
        <TouchableOpacity
          style={styles.button}
          onPress={loadPermission}
          accessibilityRole="button"
          accessibilityLabel="Retry checking export permission"
        >
          <Text style={styles.buttonText}>Retry</Text>
        </TouchableOpacity>
      )}

      {permission === 'allowed' && (
        <>
          <Text style={styles.label}>Start date (YYYY-MM-DD)</Text>
          <TextInput
            style={styles.input}
            value={from}
            onChangeText={setFrom}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="numbers-and-punctuation"
            accessibilityLabel="Start date"
            accessibilityHint="Format year-month-day"
          />

          <Text style={styles.label}>End date (YYYY-MM-DD)</Text>
          <TextInput
            style={styles.input}
            value={to}
            onChangeText={setTo}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="numbers-and-punctuation"
            accessibilityLabel="End date"
            accessibilityHint="Format year-month-day"
          />

          <Text style={styles.label}>Export format</Text>
          <View style={styles.formatRow}>
            {(['pdf', 'csv'] as ExportFormat[]).map((f) => (
              <TouchableOpacity
                key={f}
                style={[styles.formatOption, format === f && styles.formatOptionActive]}
                onPress={() => setFormat(f)}
                accessibilityRole="button"
                accessibilityLabel={f === 'pdf' ? 'PDF (formatted)' : 'CSV (raw data)'}
                accessibilityState={{ selected: format === f }}
              >
                <Text style={styles.formatOptionText}>
                  {f === 'pdf' ? 'PDF (formatted)' : 'CSV (raw data)'}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <TouchableOpacity
            style={[styles.button, busy && styles.buttonDisabled]}
            onPress={handleRequest}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel="Request expense export"
            accessibilityState={{ disabled: busy, busy }}
          >
            <Text style={styles.buttonText}>Request export</Text>
          </TouchableOpacity>
        </>
      )}

      {exportItem && (
        <View style={styles.card} accessibilityLiveRegion="polite">
          <Text style={styles.cardTitle}>
            {exportItem.from} to {exportItem.to}
          </Text>
          <Text style={styles.cardText}>
            Status:{' '}
            {expired && exportItem.status === 'ready'
              ? 'Expired'
              : STATUS_LABEL[exportItem.status]}
          </Text>
          {exportItem.expiresAt && (
            <Text style={styles.cardText}>
              Download expires: {new Date(exportItem.expiresAt).toLocaleString()}
            </Text>
          )}
          {checkedAt && (
            <Text style={styles.cardText}>
              Last checked: {new Date(checkedAt).toLocaleTimeString()}
            </Text>
          )}

          {categoryTotals.length > 0 && (
            <View style={styles.breakdown}>
              <Text style={styles.sectionTitle}>Cost breakdown by category</Text>
              {categoryTotals.map((group) => (
                <View key={group.category} style={styles.categoryGroup}>
                  <Text style={styles.categoryHeader}>
                    {CATEGORY_LABEL[group.category]} — ${group.total.toFixed(2)}
                  </Text>
                  {group.lines.map((line) => (
                    <Text key={line.id} style={styles.lineItem}>
                      {line.date} · {line.description} · ${line.amount.toFixed(2)}
                      {line.recordRef ? ` · Ref: ${line.recordRef}` : ''}
                    </Text>
                  ))}
                </View>
              ))}

              <Text style={styles.sectionTitle}>Insurance reimbursement summary</Text>
              {reimbursement.rows.map((row) => (
                <Text key={row.label} style={styles.lineItem}>
                  {row.label}: ${row.amount.toFixed(2)}
                </Text>
              ))}
              <Text style={styles.categoryHeader}>
                Total claimable: ${reimbursement.grandTotal.toFixed(2)}
              </Text>
            </View>
          )}

          {exportItem.status !== 'ready' && exportItem.status !== 'failed' && (
            <TouchableOpacity
              style={[styles.button, busy && styles.buttonDisabled]}
              onPress={handleRefresh}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel="Check export status"
            >
              <Text style={styles.buttonText}>Check status</Text>
            </TouchableOpacity>
          )}

          {canDownload && (
            <TouchableOpacity
              style={styles.button}
              onPress={handleDownload}
              accessibilityRole="button"
              accessibilityLabel="Download export"
            >
              <Text style={styles.buttonText}>Download</Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      {error && (
        <Text style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      )}

      <TouchableOpacity
        style={styles.button}
        onPress={onBack}
        accessibilityRole="button"
        accessibilityLabel="Go back"
      >
        <Text style={styles.buttonText}>Back</Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 16 },
  title: { fontSize: 20, fontWeight: '600', marginBottom: 8 },
  notice: { fontSize: 13, color: '#555', marginBottom: 16 },
  label: { fontSize: 14, fontWeight: '500', marginTop: 12, marginBottom: 4 },
  input: {
    borderWidth: 1,
    borderColor: '#ccc',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 15,
  },
  formatRow: { flexDirection: 'row', gap: 8, marginBottom: 8 },
  formatOption: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#ccc',
    borderRadius: 6,
    paddingVertical: 8,
    alignItems: 'center',
  },
  formatOptionActive: { borderColor: '#2f6fed', backgroundColor: '#eaf1ff' },
  formatOptionText: { fontSize: 14 },
  button: {
    backgroundColor: '#2f6fed',
    borderRadius: 6,
    paddingVertical: 10,
    alignItems: 'center',
    marginTop: 12,
  },
  buttonDisabled: { opacity: 0.5 },
  buttonText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  card: {
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 8,
    padding: 12,
    marginTop: 16,
  },
  cardTitle: { fontSize: 16, fontWeight: '600', marginBottom: 4 },
  cardText: { fontSize: 14, color: '#333', marginBottom: 2 },
  breakdown: { marginTop: 12 },
  sectionTitle: { fontSize: 15, fontWeight: '600', marginTop: 12, marginBottom: 4 },
  categoryGroup: { marginBottom: 8 },
  categoryHeader: { fontSize: 14, fontWeight: '600', marginBottom: 2 },
  lineItem: { fontSize: 13, color: '#333', marginLeft: 8 },
  error: { color: '#c0392b', fontSize: 14, marginTop: 12 },
});
