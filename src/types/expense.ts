export type ExpenseCategory =
  | 'consultation'
  | 'medication'
  | 'diagnostics'
  | 'surgery'
  | 'other';

export type ExpenseExportFormat = 'pdf' | 'csv';

export interface ExpenseRecord {
  id: string;
  date: string;
  category: ExpenseCategory;
  description: string;
  amount: number;
  currency?: string;
  vendor?: string;
  medicalRecordId?: string;
  prescriptionId?: string;
  petId?: string;
  petName?: string;
  soapNoteReference?: string;
}

export interface ExpenseCategoryGroup {
  category: ExpenseCategory;
  items: ExpenseRecord[];
  total: number;
}

export interface ReimbursementSummary {
  policyHolderName?: string;
  petName?: string;
  policyNumber?: string;
  claimPeriodStart: string;
  claimPeriodEnd: string;
  totalClaimed: number;
  categoryTotals: Record<ExpenseCategory, number>;
  currency: string;
}

export interface ExpenseExportOptions {
  format: ExpenseExportFormat;
  startDate: string;
  endDate: string;
  includeReimbursementSummary?: boolean;
}

export interface ExpenseExportResult {
  format: ExpenseExportFormat;
  startDate: string;
  endDate: string;
  groups: ExpenseCategoryGroup[];
  total: number;
  reimbursementSummary: ReimbursementSummary;
  generatedAt: string;
}
