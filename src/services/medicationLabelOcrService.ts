export interface MedicationLabelReviewData {
  name: string;
  dosage: string;
  frequency: number;
  instructions: string;
  prescriberName: string;
  pharmacyName: string;
  refillDate: string;
}

function findValue(text: string, pattern: RegExp): string {
  const match = pattern.exec(text);
  return match?.[1]?.trim() ?? '';
}

export function parseMedicationLabelText(text: string): MedicationLabelReviewData {
  const clean = text.replace(/\r/g, '\n').replace(/[ \t]+/g, ' ').trim();
  const dosage = findValue(clean, /(?:dosage|dose)\s*:?\s*([0-9]+(?:\.[0-9]+)?\s*(?:mg|ml|mcg|g|tablet|capsule|drop|unit)s?)/i);
  const name = findValue(clean, /(?:medication|medicine|rx)\s*:?\s*([A-Za-z][A-Za-z0-9 .'-]{1,80})/i);
  const instructions = findValue(clean, /(?:instructions|directions|sig)\s*:?\s*([A-Za-z0-9 ,.()\-']{3,160})/i);
  const prescriberName = findValue(clean, /(?:prescriber|prescribed by|doctor|vet)\s*:?\s*([A-Za-z][A-Za-z .'-]{1,80})/i);
  const pharmacyName = findValue(clean, /(?:pharmacy)\s*:?\s*([A-Za-z][A-Za-z0-9 .'-]{1,80})/i);
  const refillDate = findValue(clean, /(?:refill date|expires|exp)\s*:?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4})/i);

  return {
    name,
    dosage,
    frequency: 8,
    instructions,
    prescriberName,
    pharmacyName,
    refillDate,
  };
}

export function isMedicationLabelReviewComplete(
  data: MedicationLabelReviewData,
): boolean {
  return Boolean(data.name.trim() && data.dosage.trim());
}
