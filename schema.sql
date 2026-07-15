-- ============================================
-- MY PADI DATABASE SCHEMA
-- ============================================

-- Faculties
CREATE TABLE faculties (
  id SERIAL PRIMARY KEY,
  name VARCHAR(150) NOT NULL UNIQUE,
  created_at TIMESTAMP DEFAULT NOW()
);

-- Departments
CREATE TABLE departments (
  id SERIAL PRIMARY KEY,
  faculty_id INTEGER NOT NULL REFERENCES faculties(id) ON DELETE CASCADE,
  name VARCHAR(150) NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  UNIQUE(faculty_id, name)
);

-- Roles
CREATE TABLE roles (
  id SERIAL PRIMARY KEY,
  name VARCHAR(50) NOT NULL UNIQUE
  -- student, course_rep, assistant_rep, lecturer, hod, super_admin
);

-- Users (students, reps, lecturers, hods, admins all live here)
CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  full_name VARCHAR(150) NOT NULL,
  matric_number VARCHAR(30) UNIQUE,
  email VARCHAR(150) NOT NULL UNIQUE,
  phone VARCHAR(20),
  password_hash TEXT NOT NULL,
  faculty_id INTEGER REFERENCES faculties(id),
  department_id INTEGER REFERENCES departments(id),
  level VARCHAR(10),
  role_id INTEGER NOT NULL REFERENCES roles(id),
  profile_photo_url TEXT,
  device_fingerprint TEXT,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

-- Access codes (for Course Rep, Lecturer, HOD registration)
CREATE TABLE access_codes (
  id SERIAL PRIMARY KEY,
  code VARCHAR(50) NOT NULL UNIQUE,
  role_id INTEGER NOT NULL REFERENCES roles(id),
  department_id INTEGER REFERENCES departments(id),
  is_used BOOLEAN DEFAULT FALSE,
  used_by INTEGER REFERENCES users(id),
  created_at TIMESTAMP DEFAULT NOW()
);

-- Courses
CREATE TABLE courses (
  id SERIAL PRIMARY KEY,
  code VARCHAR(20) NOT NULL,
  title VARCHAR(200) NOT NULL,
  department_id INTEGER NOT NULL REFERENCES departments(id),
  level VARCHAR(10) NOT NULL,
  unit INTEGER NOT NULL DEFAULT 1,
  lecturer_id INTEGER REFERENCES users(id),
  created_at TIMESTAMP DEFAULT NOW(),
  UNIQUE(code, department_id, level)
);

-- Student course registration
CREATE TABLE student_courses (
  id SERIAL PRIMARY KEY,
  student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  semester VARCHAR(20) NOT NULL,
  session VARCHAR(20) NOT NULL,
  registered_at TIMESTAMP DEFAULT NOW(),
  UNIQUE(student_id, course_id, semester, session)
);

-- Attendance sessions
CREATE TABLE attendance_sessions (
  id SERIAL PRIMARY KEY,
  course_id INTEGER NOT NULL REFERENCES courses(id),
  started_by INTEGER NOT NULL REFERENCES users(id),
  session_code VARCHAR(10) NOT NULL,
  mode VARCHAR(20) NOT NULL DEFAULT 'full_scan', -- full_scan or spot_check
  spot_check_percentage INTEGER,
  duration_minutes INTEGER NOT NULL DEFAULT 10,
  started_at TIMESTAMP DEFAULT NOW(),
  ended_at TIMESTAMP,
  is_active BOOLEAN DEFAULT TRUE
);

-- Attendance records
CREATE TABLE attendance_records (
  id SERIAL PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES attendance_sessions(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES users(id),
  status VARCHAR(20) NOT NULL DEFAULT 'present', -- present, manual_override, flagged
  device_fingerprint TEXT,
  scanned_by INTEGER REFERENCES users(id),
  scanned_at TIMESTAMP,
  is_manual_override BOOLEAN DEFAULT FALSE,
  override_reason TEXT,
  created_at TIMESTAMP DEFAULT NOW(),
  UNIQUE(session_id, student_id)
);

-- Assignments
CREATE TABLE assignments (
  id SERIAL PRIMARY KEY,
  course_id INTEGER NOT NULL REFERENCES courses(id),
  created_by INTEGER NOT NULL REFERENCES users(id),
  title VARCHAR(200) NOT NULL,
  description TEXT,
  file_url TEXT,
  deadline TIMESTAMP NOT NULL,
  created_at TIMESTAMP DEFAULT NOW()
);

-- Assignment submissions
CREATE TABLE assignment_submissions (
  id SERIAL PRIMARY KEY,
  assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES users(id),
  file_url TEXT NOT NULL,
  submitted_at TIMESTAMP DEFAULT NOW(),
  is_late BOOLEAN DEFAULT FALSE,
  score INTEGER,
  feedback TEXT,
  graded_at TIMESTAMP,
  UNIQUE(assignment_id, student_id)
);

-- Grades
CREATE TABLE grades (
  id SERIAL PRIMARY KEY,
  student_id INTEGER NOT NULL REFERENCES users(id),
  course_id INTEGER NOT NULL REFERENCES courses(id),
  ca_score NUMERIC(5,2),
  exam_score NUMERIC(5,2),
  total_score NUMERIC(5,2),
  grade VARCHAR(5),
  semester VARCHAR(20) NOT NULL,
  session VARCHAR(20) NOT NULL,