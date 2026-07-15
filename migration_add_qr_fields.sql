-- ============================================
-- MIGRATION: Add QR fields to attendance_records
-- ============================================
-- routes/attendance.js already reads/writes qr_token and qr_expires_at
-- on every submit/scan/manual-entry call, but the table was never
-- given these columns — that's why attendance submission and session
-- record lookups have been failing with "column does not exist".
--
-- HOW TO RUN:
--   psql -U postgres -d mypadi -f migration_add_qr_fields.sql

BEGIN;

ALTER TABLE attendance_records
  ADD COLUMN IF NOT EXISTS qr_token UUID,
  ADD COLUMN IF NOT EXISTS qr_expires_at TIMESTAMP;

-- qr_token should uniquely identify one pending scan at a time (it's
-- looked up directly in the manual-entry route). A unique index still
-- allows multiple NULLs, which is fine for older/absent records.
CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_records_qr_token
  ON attendance_records(qr_token)
  WHERE qr_token IS NOT NULL;

COMMIT;

-- ============================================
-- VERIFY (run manually after migrating)
-- ============================================
-- SELECT column_name FROM information_schema.columns WHERE table_name = 'attendance_records';