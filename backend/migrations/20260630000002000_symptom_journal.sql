-- Migration: 20260630000002_symptom_journal
-- Description: Symptom observation journal entries for owners to log daily
-- observations (limping, lethargy, appetite, etc.) with severity, notes,
-- optional photos, and links to a pet and optionally an appointment.

-- up migration
CREATE TABLE IF NOT EXISTS symptom_journal_entries (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pet_id         UUID NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
  owner_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  appointment_id UUID REFERENCES appointments(id) ON DELETE SET NULL,
  observed_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  severity       SMALLINT NOT NULL CHECK (severity BETWEEN 1 AND 5),
  symptom_tags   TEXT[] NOT NULL DEFAULT '{}',
  notes          TEXT NOT NULL DEFAULT '',
  photo_uris     TEXT[] NOT NULL DEFAULT '{}',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_symptom_journal_pet_observed
  ON symptom_journal_entries(pet_id, observed_at DESC);

CREATE INDEX IF NOT EXISTS idx_symptom_journal_owner_observed
  ON symptom_journal_entries(owner_id, observed_at DESC);

CREATE INDEX IF NOT EXISTS idx_symptom_journal_appointment
  ON symptom_journal_entries(appointment_id)
  WHERE appointment_id IS NOT NULL;

-- down migration
DROP INDEX IF EXISTS idx_symptom_journal_appointment;
DROP INDEX IF EXISTS idx_symptom_journal_owner_observed;
DROP INDEX IF EXISTS idx_symptom_journal_pet_observed;
DROP TABLE IF EXISTS symptom_journal_entries;
