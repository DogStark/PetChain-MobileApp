-- Post-visit care plan tasks captured on appointment completion.
-- Extends appointments with care-plan completion metadata and stores discrete tasks.

ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS care_plan_completed_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS care_plan_summary TEXT NULL;

CREATE TABLE IF NOT EXISTS care_plan_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  appointment_id UUID NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  pet_id UUID NULL,
  description TEXT NOT NULL,
  due_date TIMESTAMPTZ NULL,
  assigned_caregiver TEXT NULL,
  reminder_at TIMESTAMPTZ NULL,
  completed_at TIMESTAMPTZ NULL,
  archived_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_care_plan_tasks_appointment_id
  ON care_plan_tasks (appointment_id);

CREATE INDEX IF NOT EXISTS idx_care_plan_tasks_due_date
  ON care_plan_tasks (due_date);

CREATE INDEX IF NOT EXISTS idx_care_plan_tasks_completed_at
  ON care_plan_tasks (completed_at);
