/**
 * Share-sheet redaction for medical record exports (#1284).
 *
 * Mirrors backend `SUPPORT_BUNDLE_REDACTION.forbiddenKeys` (backend/config/index.ts):
 * those keys are always dropped, matched case-insensitively at any depth. Owner PII
 * (email, phone, address) is additionally stripped unless the user opts in per field.
 */

export const SHARE_FORBIDDEN_KEYS: readonly string[] = [
  'authorization',
  'auth',
  'token',
  'accesstoken',
  'refreshtoken',
  'jwt',
  'secret',
  'password',
  'apikey',
  'cookie',
  'set-cookie',
];

export type OptInPiiField = 'ownerEmail' | 'ownerPhone' | 'ownerAddress';

export const OPT_IN_PII_FIELDS: ReadonlyArray<{ key: OptInPiiField; label: string }> = [
  { key: 'ownerEmail', label: 'Owner email' },
  { key: 'ownerPhone', label: 'Owner phone' },
  { key: 'ownerAddress', label: 'Owner address' },
];

const PII_KEY_ALIASES: Record<OptInPiiField, string[]> = {
  ownerEmail: ['owneremail', 'email'],
  ownerPhone: ['ownerphone', 'phone', 'phonenumber'],
  ownerAddress: ['owneraddress', 'address'],
};

const REDACTED = '[REDACTED]';

function piiFieldFor(key: string): OptInPiiField | null {
  const k = key.toLowerCase();
  for (const field of Object.keys(PII_KEY_ALIASES) as OptInPiiField[]) {
    if (PII_KEY_ALIASES[field].includes(k)) return field;
  }
  return null;
}

/** Returns a deep copy with forbidden keys dropped and non-opted-in PII removed. */
export function redactSharePayload<T>(value: T, includePii: ReadonlySet<OptInPiiField> = new Set()): T {
  if (Array.isArray(value)) {
    return value.map((v) => redactSharePayload(v, includePii)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (SHARE_FORBIDDEN_KEYS.includes(key.toLowerCase())) continue;
      const pii = piiFieldFor(key);
      if (pii && !includePii.has(pii)) continue;
      out[key] = redactSharePayload(v, includePii);
    }
    return out as T;
  }
  return value;
}

/** Field list shown to the user before sharing: what will be included or withheld. */
export function describeShareFields(
  payload: Record<string, unknown>,
  includePii: ReadonlySet<OptInPiiField>,
): Array<{ key: string; included: boolean }> {
  return Object.keys(payload)
    .filter((k) => !SHARE_FORBIDDEN_KEYS.includes(k.toLowerCase()))
    .map((key) => {
      const pii = piiFieldFor(key);
      return { key, included: !pii || includePii.has(pii) };
    });
}

export { REDACTED as SHARE_REDACTION_PLACEHOLDER };
