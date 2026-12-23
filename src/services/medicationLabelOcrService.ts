export interface OcrField<T = string> {
  value: T;
  confidence: number; // 0-100
}

export interface MedicationLabelFields {
  name: OcrField;
  dosage: OcrField;
  frequency: OcrField;
}

export interface TesseractRecognizeResultLike {
  data?: {
    text?: string;
    confidence?: number;
    words?: Array<{ text?: string; confidence?: number }>;
  };
}

const CONFIDENCE_THRESHOLD = 80;

export function isLowConfidence(field: OcrField): boolean {
  return field.confidence < CONFIDENCE_THRESHOLD;
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function confidenceForMatch(text: string, words: Array<{ text?: string; confidence?: number }>, fallback: number): number {
  if (!text) return 0;
  const parts = text.toLowerCase().split(/[^a-z0-9.]+/).filter(Boolean);
  if (parts.length === 0) return fallback;
  const matched = words.filter((w) => {
    const token = (w.text || '').toLowerCase().replace(/[^a-z0-9.]+/g, '');
    return token && parts.some((p) => token.includes(p) || p.includes(token));
  });
  if (matched.length === 0) return fallback;
  return Math.round(matched.reduce((sum, w) => sum + (Number(w.confidence) || 0), 0) / matched.length);
}

export function parseMedicationLabel(result: TesseractRecognizeResultLike): MedicationLabelFields {
  const text = normalizeText(result.data?.text || '');
  const words = result.data?.words || [];
  const fallback = Number(result.data?.confidence ?? 0);

  const dosageMatch = text.match(/(\d+(?:\.\d+)?\s?(?:mg|ml|mcg|g|iu|tablet(?:s)?|capsule(?:s)?))/i);
  const frequencyMatch = text.match(/((?:once|twice|three times|every)\s+(?:daily|day|week|month|hours?|hrs?)|(?:every\s+\d+\s+(?:hours?|hrs?|days?))|(?:\d+\s*x\s*(?:daily|day))|(?:q\d+h))/i);

  const lines = text
    .split(/\n|,/)
    .map((l) => l.trim())
    .filter(Boolean);
  const nameCandidate =
    lines.find((l) => !dosageMatch || !l.toLowerCase().includes(dosageMatch[0].toLowerCase()))?.replace(/[^a-zA-Z0-9\s\-]/g, '').trim() ||
    words.slice(0, 2).map((w) => w.text || '').join(' ').trim();

  const name = normalizeText(nameCandidate);
  const dosage = normalizeText(dosageMatch?.[0] || '');
  const frequency = normalizeText(frequencyMatch?.[0] || '');

  return {
    name: { value: name, confidence: name ? confidenceForMatch(name, words, fallback) : 0 },
    dosage: { value: dosage, confidence: dosage ? confidenceForMatch(dosage, words, fallback) : 0 },
    frequency: { value: frequency, confidence: frequency ? confidenceForMatch(frequency, words, fallback) : 0 },
  };
}

export async function scanMedicationLabel(imageUri: string): Promise<MedicationLabelFields> {
  // Lazy require so tests can mock without loading native OCR.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Tesseract = require('tesseract.js');
  const result = await Tesseract.recognize(imageUri, 'eng');
  return parseMedicationLabel(result as TesseractRecognizeResultLike);
}
