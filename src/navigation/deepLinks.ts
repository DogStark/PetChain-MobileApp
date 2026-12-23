import * as Linking from 'expo-linking';
import { getSession } from '../services/authService';

export type DeepLinkRouteName =
  | keyof import('./types').RootStackParamList
  | keyof import('./types').PetStackParamList
  | keyof import('./types').MainTabParamList;

export type ParsedDeepLink =
  | { route: 'PetDetail'; params: { petId: string } }
  | { route: 'Appointments'; params: { appointmentId: string; reschedule?: boolean } }
  | { route: 'Emergency'; params: { sosId: string } }
  | { route: 'DoseConfirmation'; params: { petId: string; medicationId: string } }
  | { route: 'PetCareTask'; params: { petId: string; taskId: string } };

const TRUSTED_HTTPS_HOST = 'petchain.app';
const APP_SCHEMES = new Set(['petchain', 'petchainapp']);
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
let pendingAuthenticatedLink: ParsedDeepLink | null = null;

type ParamKind = 'id' | 'string' | 'boolean';
type RouteParamSchema = {
  required?: Record<string, ParamKind>;
  optional?: Record<string, ParamKind>;
};

const ROUTE_PARAM_SCHEMAS: Record<string, RouteParamSchema> = {
  // RootStackParamList
  DoseConfirmation: { required: { petId: 'id', medicationId: 'id' } },
  InvalidLink: {},
  Payment: { optional: { planId: 'string' } },
  // MainTabParamList
  Medications: { optional: { medicationId: 'id' } },
  Appointments: {
    optional: {
      appointmentId: 'id',
      initialVetId: 'string',
      initialVetName: 'string',
      initialDate: 'string',
      initialTime: 'string',
      openBooking: 'boolean',
      reschedule: 'boolean',
    },
  },
  Vaccinations: { optional: { vaccinationId: 'id', petId: 'id', dueDate: 'string' } },
  Emergency: { optional: { sosId: 'id' } },
  // PetStackParamList
  PetDetail: { required: { petId: 'id' } },
  AuditHistory: { required: { entityType: 'string', entityId: 'id' }, optional: { title: 'string' } },
  PetProfile: { required: { petId: 'id' } },
  PetHealthDashboard: { required: { petId: 'id' }, optional: { petName: 'string' } },
  PetHealthMetrics: { required: { petId: 'id' }, optional: { petName: 'string' } },
  ExpenseExport: { required: { petId: 'id' }, optional: { petName: 'string' } },
  MedicalRecordSearch: { required: { petId: 'id' } },
  MedicalRecordViewer: { required: { petId: 'id' }, optional: { petName: 'string' } },
  PetShare: { required: { petId: 'id', petName: 'string' } },
  PetCareCard: { required: { petId: 'id', petName: 'string' } },
  TravelCertificate: { required: { petId: 'id' }, optional: { petName: 'string' } },
  TravelPackingChecklist: { required: { petId: 'id' }, optional: { tripId: 'id', tripName: 'string' } },
  DosageCalculator: { optional: { petId: 'id', species: 'string', weightKg: 'string' } },
  ReconciliationReport: { optional: { reportId: 'id' } },
  SyncRetryDetail: { optional: { recordId: 'id' } },
  ClinicalNotes: { required: { petId: 'id' }, optional: { vetId: 'id' } },
  RoutineStreak: { required: { petId: 'id' }, optional: { petName: 'string' } },
  FosterHandover: { required: { petId: 'id' }, optional: { petName: 'string' } },
  LostPetReport: { required: { petId: 'id' }, optional: { petName: 'string' } },
  PetCareTask: { required: { petId: 'id', taskId: 'id' } },
};

function isValidParamValue(value: unknown, kind: ParamKind): boolean {
  if (kind === 'boolean') return typeof value === 'boolean';
  if (typeof value !== 'string' || value.length === 0) return false;
  if (kind === 'id') return SAFE_ID.test(value);
  return true;
}

/**
 * Validates deep-link params for routes in RootStackParamList, PetStackParamList,
 * and MainTabParamList. Unknown routes are rejected.
 */
export function validateDeepLinkParams(
  route: string,
  params: Record<string, unknown> | undefined | null,
): boolean {
  const schema = ROUTE_PARAM_SCHEMAS[route];
  if (!schema) {
    // Routes with no params schema are valid only when no params are required.
    // Unknown route names are treated as invalid for deep-link navigation.
    return false;
  }

  const source = (params ?? {}) as Record<string, unknown>;

  for (const [key, kind] of Object.entries(schema.required ?? {})) {
    if (!isValidParamValue(source[key], kind)) return false;
  }

  for (const [key, kind] of Object.entries(schema.optional ?? {})) {
    if (key in source && source[key] !== undefined && !isValidParamValue(source[key], kind)) {
      return false;
    }
  }

  return true;
}

/** Only documented, account-scoped destinations may be opened from external input. */
export function parseDeepLink(url: string): ParsedDeepLink | null {
  let authority: URL;
  let parsed: ReturnType<typeof Linking.parse>;
  try {
    authority = new URL(url);
    parsed = Linking.parse(url);
  } catch {
    return null;
  }

  const scheme = parsed.scheme?.toLowerCase();
  if (authority.username || authority.password || authority.port || authority.search || authority.hash)
    return null;
  let path = parsed.path ?? '';
  if (scheme === 'https') {
    if (parsed.hostname?.toLowerCase() !== TRUSTED_HTTPS_HOST) return null;
  } else if (scheme && APP_SCHEMES.has(scheme)) {
    if (parsed.hostname) path = `${parsed.hostname}/${path}`;
  } else {
    return null;
  }

  const segments = path.split('/').filter(Boolean);
  if (segments.length === 2 && segments[0] === 'pets' && SAFE_ID.test(segments[1])) {
    return { route: 'PetDetail', params: { petId: segments[1] } };
  }
  if (
    segments.length === 2 &&
    segments[0] === 'appointments' &&
    SAFE_ID.test(segments[1])
  ) {
    // Issue #1401: `?reschedule=true` opens the reschedule screen directly.
    const reschedule = parsed.queryParams?.reschedule === 'true';
    return {
      route: 'Appointments',
      params: reschedule
        ? { appointmentId: segments[1], reschedule: true }
        : { appointmentId: segments[1] },
    };
  }
  if (segments.length === 2 && segments[0] === 'sos' && SAFE_ID.test(segments[1])) {
    return { route: 'Emergency', params: { sosId: segments[1] } };
  }
  if (
    segments.length === 3 &&
    segments[0] === 'doses' &&
    SAFE_ID.test(segments[1]) &&
    SAFE_ID.test(segments[2])
  ) {
    return {
      route: 'DoseConfirmation',
      params: { petId: segments[1], medicationId: segments[2] },
    };
  }
  // Issue #1192: petchain://pets/:petId/tasks/:taskId
  if (
    segments.length === 4 &&
    segments[0] === 'pets' &&
    segments[2] === 'tasks' &&
    SAFE_ID.test(segments[1]) &&
    SAFE_ID.test(segments[3])
  ) {
    return { route: 'PetCareTask', params: { petId: segments[1], taskId: segments[3] } };
  }

  return null;
}

export async function gateDeepLinkURL(url: string): Promise<string> {
  const parsed = parseDeepLink(url);
  if (!parsed) {
    console.warn('[deepLinks] Rejected deep link with invalid or malformed params:', url);
    return 'petchain://invalid-link';
  }
  if (!validateDeepLinkParams(parsed.route, parsed.params)) {
    console.warn('[deepLinks] Rejected deep link with invalid params for route:', parsed.route);
    return 'petchain://invalid-link';
  }

  try {
    if (await getSession()) return url;
  } catch {
    // Treat unreadable or expired sessions as unauthenticated.
  }

  pendingAuthenticatedLink = parsed;
  return 'petchain://auth';
}

export function takePendingAuthenticatedLink(): ParsedDeepLink | null {
  const pending = pendingAuthenticatedLink;
  pendingAuthenticatedLink = null;
  return pending;
}

