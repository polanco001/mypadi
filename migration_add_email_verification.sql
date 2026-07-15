-- ============================================
-- MIGRATION: Email Verification + Password Reset
-- ============================================
-- Safe to run against the existing MY PADI database.
--
-- HOW TO RUN:
--   psql -U postgres -d mypadi -f migration_add_email_verification.sql

BEGIN;

-- 1. Mark whether a user has confirmed their email address.
--    Defaults to FALSE — every new signup starts unverified and must
--    confirm before they can log in.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS is_verified BOOLEAN DEFAULT FALSE;

-- 2. Verification codes sent at signup.
--    One row per code sent. Old/expired codes are simply left in place
--    (harmless — they're checked against expiry, not deleted), which
--    also gives a natural audit trail of verification attempts.
CREATE TABLE IF NOT EXISTS verification_codes (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code VARCHAR(6) NOT NULL,
  expires_at TIMESTAMP NOT NULL,
  used BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_verification_codes_user_id ON verification_codes(user_id);

-- 3. Password reset codes ("forgot password" flow).
--    Same shape as verification_codes but kept as a separate table —
--    these two flows are conceptually different (one gates account
--    creation, the other gates an existing account's password), and
--    keeping them separate avoids accidentally reusing a signup code
--    to reset a password or vice versa.
CREATE TABLE IF NOT EXISTS password_resets (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code VARCHAR(6) NOT NULL,
  expires_at TIMESTAMP NOT NULL,
  used BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_password_resets_user_id ON password_resets(user_id);

COMMIT;

-- ============================================
-- VERIFY (run manually after migrating)
-- ============================================
-- SELECT column_name FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'is_verified';
-- SELECT * FROM verification_codes LIMIT 1;
-- SELECT * FROM password_resets LIMIT 1;