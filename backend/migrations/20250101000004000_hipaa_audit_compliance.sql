-- HIPAA-Equivalent Audit Compliance Migration
-- Ensures audit_logs table has all required fields for access tracking
-- This migration is idempotent and safe to run on existing deployments

-- Verify audit_logs table exists with all required columns
-- If table doesn't exist, create it with full schema
CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY,
  user_id TEXT,
  actor_id TEXT,
  actor_email TEXT,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  meta JSONB,
  metadata JSONB,
  ip_address TEXT,
  user_agent TEXT,
  role TEXT,
  outcome TEXT DEFAULT 'success',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Add compatibility columns before indexes are created (for existing deployments).
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS ip_address TEXT;
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS user_agent TEXT;
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS user_id TEXT;
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_id TEXT;
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_email TEXT;
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS metadata JSONB;
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS meta JSONB;
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS role TEXT;
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS outcome TEXT DEFAULT 'success';

-- Ensure indexes exist for query performance
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_id ON audit_logs(actor_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);
CREATE INDEX IF NOT EXISTS idx_audit_logs_resource_type ON audit_logs(resource_type);
CREATE INDEX IF NOT EXISTS idx_audit_logs_resource_id ON audit_logs(resource_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);

-- Composite index for common query patterns (user + resource + action)
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_resource_action 
  ON audit_logs(actor_id, resource_type, action, created_at DESC);

-- Composite index for compliance queries (resource + date range)
CREATE INDEX IF NOT EXISTS idx_audit_logs_resource_date 
  ON audit_logs(resource_type, resource_id, created_at DESC);


-- Retention/archival tracking columns for HIPAA audit log lifecycle
-- archived_at marks rows that have been exported to cold storage
-- archived_file references the compressed archive containing the row
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS archived_file TEXT;

-- Index to efficiently find rows eligible for archival/purge
CREATE INDEX IF NOT EXISTS idx_audit_logs_archived_at ON audit_logs(archived_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at_unarchived
  ON audit_logs(created_at)
  WHERE archived_at IS NULL;

-- Create audit logs view for easier querying of access events
CREATE OR REPLACE VIEW audit_logs_medical_record_access AS
SELECT 
  id,
  actor_id,
  actor_email,
  action,
  resource_id,
  meta,
  ip_address,
  user_agent,
  created_at
FROM audit_logs
WHERE resource_type = 'medical_record' 
  AND action = 'medical_record.accessed'
ORDER BY created_at DESC;

-- Create audit logs view for all mutations (complements READ tracking)
CREATE OR REPLACE VIEW audit_logs_medical_record_mutations AS
SELECT 
  id,
  actor_id,
  actor_email,
  action,
  resource_id,
  meta,
  ip_address,
  user_agent,
  created_at
FROM audit_logs
WHERE resource_type = 'medical_record' 
  AND action IN ('medical_record.created', 'medical_record.updated', 'medical_record.deleted')
ORDER BY created_at DESC;
