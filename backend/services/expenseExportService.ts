import PDFDocument from 'pdfkit';

export type ExpenseCategory =
  | 'consultation'
  | 'medication'
  | 'diagnostics'
  | 'surgery'
  | 'other';

export interface ExpenseRecord {
  id: string;
  date: string;
  category: ExpenseCategory;
  description: string;
  amount: number;
  currency?: string;
  medicalRecordId?: string;
  prescriptionId?: string;
  vetName?: string;
  petName?: string;
}

export interface CategoryTotal {
  category: ExpenseCategory;
  total: number;
  count: number;
}

export interface ExpenseExportResult {
  dateRange: { start: string; end: string };
  categoryTotals: CategoryTotal[];
  grandTotal: number;
  expenses: ExpenseRecord[];
  reimbursementSummary: {
    totalClaimed: number;
    currency: string;
    byCategory: CategoryTotal[];
    generatedAt: string;
  };
}

const CATEGORY_LABELS: Record<ExpenseCategory, string> = {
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

function normalizeCategory(category: string): ExpenseCategory {
  const key = category.toLowerCase() as ExpenseCategory;
  return CATEGORY_ORDER.includes(key) ? key : 'other';
}

function defaultDateRange(): { start: string; end: string } {
  const now = new Date();
  const start = new Date(now.getFullYear(), 0, 1);
  const end = new Date(now.getFullYear(), 11, 31);
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

export function filterExpensesByDateRange(
  expenses: ExpenseRecord[],
  start?: string,
  end?: string
): ExpenseRecord[] {
  const range = start && end ? { start, end } : defaultDateRange();
  const startTime = new Date(range.start).getTime();
  const endTime = new Date(range.end).getTime();
  return expenses.filter((expense) => {
    const time = new Date(expense.date).getTime();
    return time >= startTime && time <= endTime;
  });
}

export function buildExpenseExport(
  expenses: ExpenseRecord[],
  start?: string,
  end?: string
): ExpenseExportResult {
  const range = start && end ? { start, end } : defaultDateRange();
  const filtered = filterExpensesByDateRange(expenses, range.start, range.end);

  const totalsMap = new Map<ExpenseCategory, CategoryTotal>();
  for (const category of CATEGORY_ORDER) {
    totalsMap.set(category, { category, total: 0, count: 0 });
  }

  let grandTotal = 0;
  for (const expense of filtered) {
    const category = normalizeCategory(expense.category);
    const entry = totalsMap.get(category)!;
    entry.total += expense.amount;
    entry.count += 1;
    grandTotal += expense.amount;
  }

  const categoryTotals = CATEGORY_ORDER.map((category) => totalsMap.get(category)!).filter(
    (entry) => entry.count > 0
  );

  const currency = filtered.find((expense) => expense.currency)?.currency ?? 'USD';

  return {
    dateRange: range,
    categoryTotals,
    grandTotal,
    expenses: filtered,
    reimbursementSummary: {
      totalClaimed: grandTotal,
      currency,
      byCategory: categoryTotals,
      generatedAt: new Date().toISOString(),
    },
  };
}

function escapeCsv(value: string | number | undefined): string {
  const str = value === undefined ? '' : String(value);
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function generateExpenseCsv(result: ExpenseExportResult): string {
  const header = [
    'Date',
    'Category',
    'Description',
    'Amount',
    'Currency',
    'Medical Record ID',
    'Prescription ID',
    'Vet',
    'Pet',
  ];
  const rows = result.expenses.map((expense) =>
    [
      expense.date,
      normalizeCategory(expense.category),
      expense.description,
      expense.amount,
      expense.currency ?? result.reimbursementSummary.currency,
      expense.medicalRecordId ?? '',
      expense.prescriptionId ?? '',
      expense.vetName ?? '',
      expense.petName ?? '',
    ]
      .map(escapeCsv)
      .join(',')
  );

  const summaryRows = result.categoryTotals.map((entry) =>
    ['TOTAL', entry.category, `${entry.count} item(s)`, entry.total, result.reimbursementSummary.currency, '', '', '', '']
      .map(escapeCsv)
      .join(',')
  );

  return [header.join(','), ...rows, ...summaryRows].join('\n');
}

export function generateExpensePdf(result: ExpenseExportResult): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(18).text('Veterinary Expense Report', { align: 'center' });
    doc.moveDown(0.5);
    doc
      .fontSize(10)
      .text(`Period: ${result.dateRange.start} to ${result.dateRange.end}`, { align: 'center' });
    doc.moveDown(1);

    doc.fontSize(14).text('Cost Breakdown by Category');
    doc.moveDown(0.5);
    for (const entry of result.categoryTotals) {
      doc
        .fontSize(11)
        .text(
          `${CATEGORY_LABELS[entry.category]}: ${entry.count} item(s) - ${result.reimbursementSummary.currency} ${entry.total.toFixed(2)}`
        );
    }
    doc.moveDown(0.5);
    doc
      .fontSize(12)
      .text(`Grand Total: ${result.reimbursementSummary.currency} ${result.grandTotal.toFixed(2)}`);
    doc.moveDown(1);

    doc.fontSize(14).text('Expense Details');
    doc.moveDown(0.5);
    for (const expense of result.expenses) {
      const link = expense.medicalRecordId
        ? `Medical Record: ${expense.medicalRecordId}`
        : expense.prescriptionId
        ? `Prescription: ${expense.prescriptionId}`
        : 'No linked record';
      doc
        .fontSize(10)
        .text(
          `${expense.date} | ${CATEGORY_LABELS[normalizeCategory(expense.category)]} | ${expense.description} | ${result.reimbursementSummary.currency} ${expense.amount.toFixed(2)} | ${link}`
        );
    }
    doc.moveDown(1);

    doc.fontSize(14).text('Insurance Reimbursement Summary');
    doc.moveDown(0.5);
    doc.fontSize(11).text(`Total Claimed: ${result.reimbursementSummary.currency} ${result.reimbursementSummary.totalClaimed.toFixed(2)}`);
    for (const entry of result.reimbursementSummary.byCategory) {
      doc.text(`${CATEGORY_LABELS[entry.category]}: ${result.reimbursementSummary.currency} ${entry.total.toFixed(2)}`);
    }
    doc.moveDown(0.5);
    doc.fontSize(9).text(`Generated: ${result.reimbursementSummary.generatedAt}`);

    doc.end();
  });
}
