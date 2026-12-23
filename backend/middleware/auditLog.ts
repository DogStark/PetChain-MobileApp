/**
 * Audit log middleware — attaches a helper to AuthenticatedRequest so any
 * route handler can emit an audit event with one line.
 *
 * Usage in a route:
 *   req.audit('pet.created', 'pet', newPet.id, { name: newPet.name });
 */

import type { NextFunction, Response } from 'express';

import type { AuthenticatedRequest } from './auth';
import type { AuditAction, AuditOutcome, AuditResourceType } from '../models/AuditLog';
import auditLogService from '../services/auditLogService';

export interface AuditableRequest extends AuthenticatedRequest {
  audit: (
    action: AuditAction,
    resourceType: AuditResourceType,
    resourceId?: string,
    meta?: Record<string, unknown>,
    outcome?: AuditOutcome,
  ) => void;
}

export function attachAudit(req: AuditableRequest, _res: Response, next: NextFunction): void {
  req.audit = (action, resourceType, resourceId, meta, outcome) => {
    if (!req.user) return;
    auditLogService.log({
      actorId: req.user.id,
      actorEmail: req.user.email,
      role: req.user.role,
      action,
      resourceType,
      resourceId,
      meta,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      outcome: outcome ?? 'success',
    });
  };

  // HIPAA audit coverage: log medical-record reads and writes even on
  // endpoints that do not call req.audit explicitly.
  const originalUrl = req.originalUrl || req.url || '';
  const isMedicalEndpoint =
    /\/(medical-records|medications|vaccinations|vitals|photos|documents|appointments)(\/|$|\?)/i.test(originalUrl) ||
    /\/pets\/[^/]+\/medical-records(?:\/|$|\?)/i.test(originalUrl);

  if (isMedicalEndpoint && req.user) {
    _res.once('finish', () => {
      if (_res.statusCode < 200 || _res.statusCode >= 400) return;

      const method = req.method.toUpperCase();
      const action =
        method === 'POST'
          ? 'medical_record.created'
          : method === 'PUT' || method === 'PATCH'
            ? 'medical_record.updated'
            : method === 'DELETE'
              ? 'medical_record.deleted'
              : 'medical_record.accessed';
      const resourceId =
        (req.params?.id as string | undefined) ??
        (req.params?.petId as string | undefined) ??
        (req.params?.recordId as string | undefined) ??
        (req.params?.photoId as string | undefined) ??
        (req.params?.documentId as string | undefined);

      req.audit(action, 'medical_record', resourceId, {
        method,
        path: originalUrl,
        statusCode: _res.statusCode,
      });
    });
  }
  next();
}
