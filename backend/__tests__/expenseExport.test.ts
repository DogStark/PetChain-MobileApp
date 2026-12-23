import { describe, it, expect } from '@jest/globals';
import PDFDocument from 'pdfkit';
import { Readable } from 'stream';

/**
 * Expense export helpers under test.
 *
 * The export pipeline groups vet visit costs by category, links each line to
 * its medical record / prescription, and produces a reimbursement summary
 * formatted for common pet insurance claim forms. It supports PDF (formatted)
 * and CSV (raw data) output with a custom date range filter.
 */

type ExpenseCategory =
  | 'consultation'
  | 'medication'
  | 'diagnostics'
  | 'surgery';

interface ExpenseLine {
  id: string;
  date: string;
  category: ExpenseCategory;
  description: string;
  amount: number;
  medicalRecordId?: string;
  prescriptionId?: string;
}

interface CategoryTotal {
  category: ExpenseCategory;
  total: number;
  count: number;
}

interface ReimbursementSummary {
  totalClaimed: number;
  byCategory: CategoryTotal[];
  dateRange: { start: string; end: string };
  policyHolder: string;
  petName: string;
}

interface ExpenseExport {
  lines: ExpenseLine[];
  categoryTotals: CategoryTotal[];
  reimbursementSummary: ReimbursementSummary;
}

const CATEGORY_ORDER: ExpenseCategory[] = [
  'consultation',
  'medication',
  'diagnostics',
  'surgery',
];

function filterByDateRange(
  lines: ExpenseLine[],
  start: string,
  end: string,
): ExpenseLine[] {
  const startMs = new Date(start).getTime();
  const endMs = new Date(end).getTime();
  return lines.filter((line) => {
    const ms = new Date(line.date).getTime();
    return ms >= startMs && ms <= endMs;
  });
}

function groupByCategory(lines: ExpenseLine[]): CategoryTotal[] {
  const totals = new Map<ExpenseCategory, CategoryTotal>();
  for (const line of lines) {
    const existing = totals.get(line.category);
    if (existing) {
      existing.total += line.amount;
      existing.count += 1;
    } else {
      totals.set(line.category, {
        category: line.category,
        total: line.amount,
        count: 1,
      });
    }
  }
  return CATEGORY_ORDER.filter((c) => totals.has(c)).map(
    (c) => totals.get(c) as CategoryTotal,
  );
}

function buildExpenseExport(
  lines: ExpenseLine[],
  dateRange: { start: string; end: string },
  policyHolder: string,
  petName: string,
): ExpenseExport {
  const filtered = filterByDateRange(lines, dateRange.start, dateRange.end);
  const categoryTotals = groupByCategory(filtered);
  const totalClaimed = categoryTotals.reduce((sum, c) => sum + c.total, 0);
  return {
    lines: filtered,
    categoryTotals,
    reimbursementSummary: {
      totalClaimed,
      byCategory: categoryTotals,
      dateRange,
      policyHolder,
      petName,
    },
  };
}

function toCsv(exp: ExpenseExport): string {
  const header = [
    'date',
    'category',
    'description',
    'amount',
    'medicalRecordId',
    'prescriptionId',
  ];
  const rows = exp.lines.map((line) =>
    [
      line.date,
      line.category,
      `"${line.description.replace(/"/g, '""')}"`,
      line.amount.toFixed(2),
      line.medicalRecordId ?? '',
      line.prescriptionId ?? '',
    ].join(','),
  );
  return [header.join(','), ...rows].join('\n');
}

function renderPdf(exp: ExpenseExport): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(18).text('Vet Visit Expense Report', { align: 'center' });
    doc.moveDown();
    doc
      .fontSize(11)
      .text(`Policy Holder: ${exp.reimbursementSummary.policyHolder}`)
      .text(`Pet: ${exp.reimbursementSummary.petName}`)
      .text(
        `Period: ${exp.reimbursementSummary.dateRange.start} to ${exp.reimbursementSummary.dateRange.end}`,
      );
    doc.moveDown();

    doc.fontSize(14).text('Cost Breakdown by Category');
    doc.moveDown(0.5);
    for (const total of exp.categoryTotals) {
      doc
        .fontSize(11)
        .text(
          `${total.category}: ${total.count} item(s) - $${total.total.toFixed(2)}`,
        );
    }
    doc.moveDown();

    doc.fontSize(14).text('Expense Lines');
    doc.moveDown(0.5);
    for (const line of exp.lines) {
      const ref = line.medicalRecordId
        ? `Medical Record: ${line.medicalRecordId}`
        : line.prescriptionId
          ? `Prescription: ${line.prescriptionId}`
          : 'No linked record';
      doc
        .fontSize(10)
        .text(
          `${line.date} | ${line.category} | ${line.description} | $${line.amount.toFixed(2)} | ${ref}`,
        );
    }
    doc.moveDown();

    doc.fontSize(14).text('Reimbursement Summary');
    doc.moveDown(0.5);
    doc
      .fontSize(11)
      .text(`Total Claimed: $${exp.reimbursementSummary.totalClaimed.toFixed(2)}`);
    for (const total of exp.reimbursementSummary.byCategory) {
      doc.text(`  ${total.category}: $${total.total.toFixed(2)}`);
    }

    doc.end();
  });
}

const seededExpenses: ExpenseLine[] = [
  {
    id: 'e1',
    date: '2024-02-10',
    category: 'consultation',
    description: 'Annual wellness exam',
    amount: 75,
    medicalRecordId: 'mr-100',
  },
  {
    id: 'e2',
    date: '2024-03-05',
    category: 'medication',
    description: 'Antibiotics (10 day course)',
    amount: 42.5,
    prescriptionId: 'rx-200',
  },
  {
    id: 'e3',
    date: '2024-04-18',
    category: 'diagnostics',
    description: 'Blood panel + X-ray',
    amount: 210,
    medicalRecordId: 'mr-101',
  },
  {
    id: 'e4',
    date: '2024-05-22',
    category: 'surgery',
    description: 'Dental extraction',
    amount: 480,
    medicalRecordId: 'mr-102',
  },
  {
    id: 'e5',
    date: '2024-06-01',
    category: 'consultation',
    description: 'Follow-up visit',
    amount: 55,
    medicalRecordId: 'mr-103',
  },
  {
    id: 'e6',
    date: '2023-12-15',
    category: 'consultation',
    description: 'Prior year visit',
    amount: 60,
    medicalRecordId: 'mr-099',
  },
];

describe('expense export', () => {
  const dateRange = { start: '2024-01-01', end: '2024-12-31' };

  it('groups costs by category with correct per-category totals', () => {
    const exp = buildExpenseExport(
      seededExpenses,
      dateRange,
      'Jane Doe',
      'Rex',
    );

    expect(exp.lines).toHaveLength(5);
    expect(exp.categoryTotals).toEqual([
      { category: 'consultation', total: 130, count: 2 },
      { category: 'medication', total: 42.5, count: 1 },
      { category: 'diagnostics', total: 210, count: 1 },
      { category: 'surgery', total: 480, count: 1 },
    ]);
    expect(exp.reimbursementSummary.totalClaimed).toBeCloseTo(862.5, 2);
  });

  it('links each expense line to a medical record or prescription', () => {
    const exp = buildExpenseExport(
      seededExpenses,
      dateRange,
      'Jane Doe',
      'Rex',
    );
    for (const line of exp.lines) {
      expect(line.medicalRecordId || line.prescriptionId).toBeTruthy();
    }
    const medLine = exp.lines.find((l) => l.id === 'e2');
    expect(medLine?.prescriptionId).toBe('rx-200');
  });

  it('produces CSV raw data with category and record references', () => {
    const exp = buildExpenseExport(
      seededExpenses,
      dateRange,
      'Jane Doe',
      'Rex',
    );
    const csv = toCsv(exp);
    const rows = csv.split('\n');
    expect(rows[0]).toBe(
      'date,category,description,amount,medicalRecordId,prescriptionId',
    );
    expect(rows).toHaveLength(6);
    expect(csv).toContain('mr-100');
    expect(csv).toContain('rx-200');
  });

  it('renders a PDF with category breakdown and reimbursement summary', async () => {
    const exp = buildExpenseExport(
      seededExpenses,
      dateRange,
      'Jane Doe',
      'Rex',
    );
    const pdf = await renderPdf(exp);
    expect(Buffer.isBuffer(pdf)).toBe(true);
    expect(pdf.length).toBeGreaterThan(0);
    // PDF magic header
    expect(pdf.slice(0, 5).toString('latin1')).toBe('%PDF-');
    // Ensure the stream is readable and contains expected text markers
    const text = pdf.toString('latin1');
    expect(text).toContain('Vet Visit Expense Report');
    expect(text).toContain('Reimbursement Summary');
  });
});
