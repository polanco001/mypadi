-- ============================================
-- MIGRATION: Add Course Advisor role
-- ============================================
-- Safe to run against the existing MY PADI database.
-- Does NOT touch existing tables/data other than adding new
-- nullable columns and one new role row.
--
-- HOW TO RUN:
--   psql -U postgres -d mypadi -f migration_add_course_advisor.sql
-- or paste this into your Postgres client of choice.

BEGIN;

-- 1. Add the new role. Uses ON CONFLICT so this is safe to re-run.
INSERT INTO roles (name)
VALUES ('course_advisor')
ON CONFLICT (name) DO NOTHING;

-- 2. Add a level column to access_codes so a single code can pre-assign
--    BOTH department AND level to a new Course Advisor at signup time.
--    Nullable — existing codes for other roles (lecturer, hod, etc.) are
--    unaffected and simply leave this null.
ALTER TABLE access_codes
  ADD COLUMN IF NOT EXISTS level VARCHAR(10);

-- 3. Add advisor scoping columns to users.
--    Both are nullable — only populated for users with role_id = course_advisor.
--    advisor_department_id + advisor_level together define exactly which
--    department+level this advisor has read/edit/delete power over.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS advisor_department_id INTEGER REFERENCES departments(id),
  ADD COLUMN IF NOT EXISTS advisor_level VARCHAR(10);

-- 4. Optional but recommended: prevent two advisors from being assigned to
--    the exact same department+level by accident. Only enforced when both
--    columns are actually set (i.e. only applies to course_advisor rows).
CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_advisor_scope
  ON users (advisor_department_id, advisor_level)
  WHERE advisor_department_id IS NOT NULL AND advisor_level IS NOT NULL;

COMMIT;

-- ============================================
-- VERIFY (run these manually after migrating)
-- ============================================
-- SELECT * FROM roles WHERE name = 'course_advisor';
-- SELECT column_name, data_type FROM information_schema.columns
--   WHERE table_name = 'users' AND column_name LIKE 'advisor_%';