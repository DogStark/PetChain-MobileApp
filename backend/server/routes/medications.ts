/* eslint-disable @typescript-eslint/no-non-null-assertion */
import express from 'express';

import { logAuditTrail } from '../../middleware/auditLogger';
import { authenticateJWT, authorizeRoles, type AuthenticatedRequest } from '../../middleware/auth';
import { UserRole } from '../../models/UserRole';
import { ok, sendError } from '../response';
import { store, type StoredMedication } from '../store';

const router = express.Router();

// All medication routes require authentication
router.use(authenticateJWT);

// ── Offline dose log sync + conflict resolution (#1425) ─────────────────────

type DoseLogState = 'pending' | 'taken' | 'missed' | 'skipped' | 'snoozed';
interface StoredDoseLog {
  id: string;
  idempotencyKey: string;
  medicationId: string;
  petId: string;
  scheduledFor: string;
  takenAt: string;
  state: DoseLogState;
  deviceId?: string;
  notes?: string;
  createdAt: string;
}

interface DoseLogConflict {
  id: string;
  medicationId: string;
  petId: string;
  scheduledFor: string;
  idempotencyKey: string;
  local: StoredDoseLog;
  remote: StoredDoseLog;
  status: 'open' | 'resolved';
  resolution?: 'keep_local' | 'keep_remote';
  resolvedAt?: string;
  resolvedByDeviceId?: string;
}

const doseLogsByKey = new Map<string, StoredDoseLog>();
const doseLogConflicts = new Map<string, DoseLogConflict>();

function doseConflictId(medicationId: string, scheduledFor: string) {
  return `doseconflict:${medicationId}:${scheduledFor}`;
}

router.post('/dose-logs/sync', (req: AuthenticatedRequest, res) => {
  const body = req.body as { doseLogs?: Array<Partial<StoredDoseLog> & { idempotencyKey: string }> };
  const incoming = Array.isArray(body?.doseLogs) ? body.doseLogs : [];
  const results: Array<{ idempotencyKey: string; status: 'duplicate' | 'created' | 'conflict'; doseLog?: StoredDoseLog; conflict?: DoseLogConflict }> = [];

  for (const item of incoming) {
    const key = String(item.idempotencyKey || '').trim();
    if (!key) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Each dose log requires idempotencyKey');
    }

    const existing = doseLogsByKey.get(key);
    if (existing) {
      results.push({ idempotencyKey: key, status: 'duplicate', doseLog: existing });
      continue;
    }

    // True conflict: same medication+scheduledFor already logged with different key
    // and different device/time (different write). Surface for user resolution.
    const conflicting = [...doseLogsByKey.values()].find(
      (d) =>
        d.medicationId === item.medicationId &&
        d.scheduledFor === item.scheduledFor &&
        d.idempotencyKey !== key,
    );

    const record: StoredDoseLog = {
      id: store.newId(),
      idempotencyKey: key,
      medicationId: String(item.medicationId || ''),
      petId: String(item.petId || ''),
      scheduledFor: String(item.scheduledFor || ''),
      takenAt: String(item.takenAt || ''),
      state: (item.state as DoseLogState) || 'taken',
      deviceId: item.deviceId ? String(item.deviceId) : undefined,
      notes: item.notes ? String(item.notes) : undefined,
      createdAt: new Date().toISOString(),
    };

    if (conflicting && (conflicting.takenAt !== record.takenAt || conflicting.deviceId !== record.deviceId)) {
      const conflictKey = doseConflictId(record.medicationId, record.scheduledFor);
      const existingConflict = doseLogConflicts.get(conflictKey);
      if (existingConflict) {
        // Resolution already exists/synced; do not create a duplicate conflict card.
        if (existingConflict.status === 'resolved') {
          results.push({ idempotencyKey: key, status: 'duplicate', doseLog: existingConflict.resolution === 'keep_local' ? existingConflict.local : existingConflict.remote, conflict: existingConflict });
          // keep idempotency mapping to resolved winner to make retries safe
          doseLogsByKey.set(key, existingConflict.resolution === 'keep_local' ? existingConflict.local : existingConflict.remote);
          continue;
        }
        results.push({ idempotencyKey: key, status: 'conflict', conflict: existingConflict });
        continue;
      }

      const conflict: DoseLogConflict = {
        id: conflictKey,
        medicationId: record.medicationId,
        petId: record.petId,
        scheduledFor: record.scheduledFor,
        idempotencyKey: key,
        local: record,
        remote: conflicting,
        status: 'open',
      };
      doseLogConflicts.set(conflict.id, conflict);
      // Store local record under key so retries are deduped but don't create more conflicts.
      doseLogsByKey.set(key, record);
      results.push({ idempotencyKey: key, status: 'conflict', doseLog: record, conflict });
      continue;
    }

    doseLogsByKey.set(key, record);
    results.push({ idempotencyKey: key, status: 'created', doseLog: record });
  }

  return res.json(ok({ results }));
});

router.get('/dose-logs/conflicts', (req: AuthenticatedRequest, res) => {
  const petId = (req.query as Record<string, string | undefined>).petId;
  let list = [...doseLogConflicts.values()];
  if (petId) list = list.filter((c) => c.petId === petId);
  return res.json(ok(list));
});

router.post('/dose-logs/conflicts/:id/resolve', (req: AuthenticatedRequest, res) => {
  const conflict = doseLogConflicts.get(req.params.id);
  if (!conflict) return sendError(res, 404, 'NOT_FOUND', 'Dose log conflict not found');

  if (conflict.status === 'resolved') {
    // Idempotent: resolution choice synced once across devices.
    return res.json(ok(conflict, 'Conflict already resolved'));
  }

  const body = req.body as { resolution?: 'keep_local' | 'keep_remote'; deviceId?: string };
  if (body.resolution !== 'keep_local' && body.resolution !== 'keep_remote') {
    return sendError(res, 400, 'VALIDATION_ERROR', 'resolution must be keep_local or keep_remote');
  }

  conflict.status = 'resolved';
  conflict.resolution = body.resolution;
  conflict.resolvedAt = new Date().toISOString();
  conflict.resolvedByDeviceId = body.deviceId;
  doseLogConflicts.set(conflict.id, conflict);

  const winner = body.resolution === 'keep_local' ? conflict.local : conflict.remote;
  doseLogsByKey.set(conflict.local.idempotencyKey, winner);
  doseLogsByKey.set(conflict.remote.idempotencyKey, winner);

  void logAuditTrail({
    req,
    entityType: 'medication_dose_log_conflict',
    entityId: conflict.id,
    action: 'UPDATE',
    before: null,
    after: conflict,
  });

  return res.json(ok(conflict, 'Conflict resolved'));
});

router.get('/', (req: AuthenticatedRequest, res) => {
  const petId = (req.query as Record<string, string | undefined>).petId;

  // Owners must provide petId
  if (req.user!.role === UserRole.OWNER && !petId) {
    return sendError(res, 403, 'FORBIDDEN', 'PetId parameter is required for pet owners');
  }

  if (petId) {
    const pet = store.pets.get(petId);
    if (pet && req.user!.role === UserRole.OWNER && req.user!.id !== pet.ownerId) {
      return sendError(
        res,
        403,
        'FORBIDDEN',
        'You do not have permission to view these medications',
      );
    }
  }

  let list = [...store.medications.values()];
  if (petId) list = list.filter((m) => m.petId === petId);
  return res.json(ok(list));
});

router.get('/:id', (req: AuthenticatedRequest, res) => {
  const row = store.medications.get(req.params.id);
  if (!row) return sendError(res, 404, 'NOT_FOUND', 'Medication not found');

  const pet = store.pets.get(row.petId);
  if (pet && req.user!.role === UserRole.OWNER && req.user!.id !== pet.ownerId) {
    return sendError(res, 403, 'FORBIDDEN', 'You do not have permission to view this medication');
  }

  return res.json(ok(row));
});

// Admin and Vet can create, update, or delete medications
router.post('/', authorizeRoles(UserRole.ADMIN, UserRole.VET), (req, res) => {
  const body = req.body as Partial<StoredMedication>;
  if (
    !body.petId?.trim() ||
    !body.name?.trim() ||
    !body.dosage?.trim() ||
    !body.frequency?.trim() ||
    !body.startDate?.trim()
  ) {
    return sendError(
      res,
      400,
      'VALIDATION_ERROR',
      'petId, name, dosage, frequency, and startDate are required',
    );
  }
  if (!store.pets.get(body.petId.trim())) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'petId must reference an existing pet');
  }
  const id = store.newId();
  const row: StoredMedication = {
    id,
    petId: body.petId.trim(),
    name: body.name.trim(),
    dosage: body.dosage.trim(),
    frequency: body.frequency.trim(),
    startDate: body.startDate.trim(),
    endDate: body.endDate?.trim(),
    active: body.active !== false,
  };
  store.medications.set(id, row);
  void logAuditTrail({
    req: req as AuthenticatedRequest,
    entityType: 'medication',
    entityId: id,
    action: 'CREATE',
    before: null,
    after: row,
  });
  return res.status(201).json(ok(row, 'Medication created'));
});

router.put('/:id', authorizeRoles(UserRole.ADMIN, UserRole.VET), (req, res) => {
  const row = store.medications.get(req.params.id);
  if (!row) return sendError(res, 404, 'NOT_FOUND', 'Medication not found');
  const b = req.body as Partial<StoredMedication>;
  const next: StoredMedication = {
    ...row,
    ...(b.name !== undefined ? { name: String(b.name) } : {}),
    ...(b.dosage !== undefined ? { dosage: String(b.dosage) } : {}),
    ...(b.frequency !== undefined ? { frequency: String(b.frequency) } : {}),
    ...(b.startDate !== undefined ? { startDate: String(b.startDate) } : {}),
    ...(b.endDate !== undefined ? { endDate: b.endDate } : {}),
    ...(b.active !== undefined ? { active: Boolean(b.active) } : {}),
    ...(b.petId !== undefined ? { petId: String(b.petId) } : {}),
  };
  store.medications.set(row.id, next);
  void logAuditTrail({
    req: req as AuthenticatedRequest,
    entityType: 'medication',
    entityId: row.id,
    action: 'UPDATE',
    before: row,
    after: next,
  });
  return res.json(ok(next, 'Medication updated'));
});

router.delete('/:id', authorizeRoles(UserRole.ADMIN, UserRole.VET), (req, res) => {
  const existing = store.medications.get(req.params.id);
  if (!existing) {
    return sendError(res, 404, 'NOT_FOUND', 'Medication not found');
  }
  store.medications.delete(req.params.id);
  void logAuditTrail({
    req: req as AuthenticatedRequest,
    entityType: 'medication',
    entityId: existing.id,
    action: 'DELETE',
    before: existing,
    after: null,
  });
  return res.json(ok(null, 'Medication deleted'));
});

// ── Dosage Approval Routes ───────────────────────────────────────────────────

interface DosageApprovalRequest {
  id: string;
  medicationId: string;
  petId: string;
  petName: string;
  petWeight: number;
  drugName: string;
  calculatedDose: string;
  calculatedDoseUnit: string;
  totalDoseMg: number;
  safetyLevel: string;
  requestedAt: string;
  requestedBy: string;
  status: 'pending' | 'approved' | 'modified' | 'rejected';
  vetId?: string;
  approvedDose?: string;
  approvedDoseUnit?: string;
  vetNotes?: string;
  approvedAt?: string;
}

// In-memory store for approval requests (in production, use database)
const approvalRequests = new Map<string, DosageApprovalRequest>();

router.post('/dosage-approvals', (req: AuthenticatedRequest, res) => {
  const body = req.body as Partial<DosageApprovalRequest>;

  if (
    !body.petId?.trim() ||
    !body.petName?.trim() ||
    !body.drugName?.trim() ||
    !body.calculatedDose?.trim() ||
    !body.vetId?.trim()
  ) {
    return sendError(
      res,
      400,
      'VALIDATION_ERROR',
      'petId, petName, drugName, calculatedDose, and vetId are required',
    );
  }

  const id = `approval_${Date.now()}_${Math.random().toString(36).substring(7)}`;
  const request: DosageApprovalRequest = {
    id,
    medicationId: body.medicationId || `med_${Date.now()}`,
    petId: body.petId.trim(),
    petName: body.petName.trim(),
    petWeight: body.petWeight || 0,
    drugName: body.drugName.trim(),
    calculatedDose: body.calculatedDose.trim(),
    calculatedDoseUnit: body.calculatedDoseUnit || 'mg',
    totalDoseMg: body.totalDoseMg || 0,
    safetyLevel: body.safetyLevel || 'unknown',
    requestedAt: new Date().toISOString(),
    requestedBy: req.user!.id,
    status: 'pending',
    vetId: body.vetId.trim(),
  };

  approvalRequests.set(id, request);

  void logAuditTrail({
    req,
    entityType: 'dosage_approval',
    entityId: id,
    action: 'CREATE',
    before: null,
    after: request,
  });

  return res.status(201).json(ok(request, 'Dosage approval request created'));
});

router.get('/dosage-approvals/:id', (req: AuthenticatedRequest, res) => {
  const request = approvalRequests.get(req.params.id);
  if (!request) {
    return sendError(res, 404, 'NOT_FOUND', 'Approval request not found');
  }

  // Owners can view their own requests, vets can view requests assigned to them
  if (req.user!.role === UserRole.OWNER && request.requestedBy !== req.user!.id) {
    return sendError(res, 403, 'FORBIDDEN', 'Not authorized to view this request');
  }

  if (req.user!.role === UserRole.VET && request.vetId !== req.user!.id) {
    return sendError(res, 403, 'FORBIDDEN', 'Not authorized to view this request');
  }

  return res.json(ok(request));
});

router.post(
  '/dosage-approvals/:id/approve',
  authorizeRoles(UserRole.VET, UserRole.ADMIN),
  (req, res) => {
    const request = approvalRequests.get(req.params.id);
    if (!request) {
      return sendError(res, 404, 'NOT_FOUND', 'Approval request not found');
    }

    if (request.status !== 'pending') {
      return sendError(res, 400, 'INVALID_STATE', 'Request has already been processed');
    }

    const body = req.body as {
      approvedDose?: string;
      approvedDoseUnit?: string;
      vetNotes?: string;
    };

    const before = { ...request };
    request.status = body.approvedDose ? 'modified' : 'approved';
    request.approvedDose = body.approvedDose;
    request.approvedDoseUnit = body.approvedDoseUnit;
    request.vetNotes = body.vetNotes;
    request.approvedAt = new Date().toISOString();

    approvalRequests.set(request.id, request);

    void logAuditTrail({
      req: req as AuthenticatedRequest,
      entityType: 'dosage_approval',
      entityId: request.id,
      action: 'UPDATE',
      before,
      after: request,
    });

    return res.json(ok(request, 'Dosage approved'));
  },
);

router.post(
  '/dosage-approvals/:id/reject',
  authorizeRoles(UserRole.VET, UserRole.ADMIN),
  (req, res) => {
    const request = approvalRequests.get(req.params.id);
    if (!request) {
      return sendError(res, 404, 'NOT_FOUND', 'Approval request not found');
    }

    if (request.status !== 'pending') {
      return sendError(res, 400, 'INVALID_STATE', 'Request has already been processed');
    }

    const body = req.body as { vetNotes?: string };

    const before = { ...request };
    request.status = 'rejected';
    request.vetNotes = body.vetNotes;
    request.approvedAt = new Date().toISOString();

    approvalRequests.set(request.id, request);

    void logAuditTrail({
      req: req as AuthenticatedRequest,
      entityType: 'dosage_approval',
      entityId: request.id,
      action: 'UPDATE',
      before,
      after: request,
    });

    return res.json(ok(request, 'Dosage rejected'));
  },
);

// ── Medication Administration Outcome Routes ─────────────────────────────────

type AdministrationOutcome = 'given' | 'partial' | 'refused' | 'not_given';

interface MedicationAdministrationRecord {
  id: string;
  medicationId: string;
  petId: string;
  scheduledDoseEventId: string;
  outcome: AdministrationOutcome;
  administeredDose?: string;
  reason?: string;
  actorId: string;
  recordedAt: string;
}

const administrationRecords = new Map<string, MedicationAdministrationRecord>();

const VALID_OUTCOMES: AdministrationOutcome[] = ['given', 'partial', 'refused', 'not_given'];

router.post('/:id/administrations', (req: AuthenticatedRequest, res) => {
  const medication = store.medications.get(req.params.id);
  if (!medication) {
    return sendError(res, 404, 'NOT_FOUND', 'Medication not found');
  }

  const pet = store.pets.get(medication.petId);
  if (pet && req.user!.role === UserRole.OWNER && req.user!.id !== pet.ownerId) {
    return sendError(
      res,
      403,
      'FORBIDDEN',
      'You do not have permission to record administrations for this medication',
    );
  }

  const body = req.body as {
    scheduledDoseEventId?: string;
    outcome?: string;
    administeredDose?: string;
    reason?: string;
  };

  if (!body.scheduledDoseEventId?.trim()) {
    return sendError(
      res,
      400,
      'VALIDATION_ERROR',
      'scheduledDoseEventId is required',
    );
  }

  if (!body.outcome || !VALID_OUTCOMES.includes(body.outcome as AdministrationOutcome)) {
    return sendError(
      res,
      400,
      'VALIDATION_ERROR',
      'outcome must be one of: given, partial, refused, not_given',
    );
  }

  const outcome = body.outcome as AdministrationOutcome;

  if (outcome === 'partial' && !body.administeredDose?.trim()) {
    return sendError(
      res,
      400,
      'VALIDATION_ERROR',
      'administeredDose is required for partial administrations',
    );
  }

  if (outcome !== 'given' && outcome !== 'partial' && !body.reason?.trim()) {
    return sendError(
      res,
      400,
      'VALIDATION_ERROR',
      'reason is required for refused or not_given administrations',
    );
  }

  const scheduledDoseEventId = body.scheduledDoseEventId.trim();
  const existing = [...administrationRecords.values()].find(
    (r) => r.medicationId === medication.id && r.scheduledDoseEventId === scheduledDoseEventId,
  );
  if (existing) {
    return sendError(
      res,
      409,
      'CONFLICT',
      'An administration outcome has already been recorded for this scheduled dose event',
    );
  }

  const id = store.newId();
  const record: MedicationAdministrationRecord = {
    id,
    medicationId: medication.id,
    petId: medication.petId,
    scheduledDoseEventId,
    outcome,
    ...(body.administeredDose?.trim()
      ? { administeredDose: body.administeredDose.trim() }
      : {}),
    ...(body.reason?.trim() ? { reason: body.reason.trim() } : {}),
    actorId: req.user!.id,
    recordedAt: new Date().toISOString(),
  };

  administrationRecords.set(id, record);

  void logAuditTrail({
    req,
    entityType: 'medication_administration',
    entityId: id,
    action: 'CREATE',
    before: null,
    after: record,
  });

  return res.status(201).json(ok(record, 'Administration recorded'));
});

router.get('/:id/administrations', (req: AuthenticatedRequest, res) => {
  const medication = store.medications.get(req.params.id);
  if (!medication) {
    return sendError(res, 404, 'NOT_FOUND', 'Medication not found');
  }

  const pet = store.pets.get(medication.petId);
  if (pet && req.user!.role === UserRole.OWNER && req.user!.id !== pet.ownerId) {
    return sendError(
      res,
      403,
      'FORBIDDEN',
      'You do not have permission to view administrations for this medication',
    );
  }

  const list = [...administrationRecords.values()].filter(
    (r) => r.medicationId === medication.id,
  );
  return res.json(ok(list));
});

export default router;
