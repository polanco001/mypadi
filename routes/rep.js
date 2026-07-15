const express = require('express');
const pool = require('../db');
const { authenticateToken, authorizeRoles } = require('../middleware/auth');

const router = express.Router();
const COURSE_REP = 2;
const ASSISTANT_REP = 3;

// ============================================
// DASHBOARD – Overview for the Rep's class
// ============================================
router.get(
  '/dashboard',
  authenticateToken,
  authorizeRoles(COURSE_REP, ASSISTANT_REP),
  async (req, res) => {
    const userId = req.user.userId;
    try {
      // Get the rep's own department and level (server-side, no body)
      const rep = await pool.query(
        'SELECT department_id, level FROM users WHERE id = $1',
        [userId]
      );
      if (rep.rows.length === 0) return res.status(404).json({ error: 'User not found' });
      const { department_id, level } = rep.rows[0];
      if (!department_id || !level) {
        return res.status(403).json({
          error: 'Your account is not assigned to a department/level yet.',
        });
      }

      // Number of students in the same department & level
      const studentsCount = await pool.query(
        `SELECT COUNT(*) FROM users
         WHERE department_id = $1 AND level = $2 AND role_id = 1 AND is_active = true`,
        [department_id, level]
      );

      // Courses in that department & level
      const coursesCount = await pool.query(
        'SELECT COUNT(*) FROM courses WHERE department_id = $1 AND level = $2',
        [department_id, level]
      );

      // Active attendance sessions started by this rep.
      // FIX: attendance_sessions has no "created_by" column — the
      // actual column (per schema) is "started_by". This was the exact
      // cause of the "column created_by does not exist" crash.
      const activeSessions = await pool.query(
        `SELECT COUNT(*) FROM attendance_sessions
         WHERE started_by = $1 AND is_active = true`,
        [userId]
      );

      res.json({
        studentCount: parseInt(studentsCount.rows[0].count),
        courseCount: parseInt(coursesCount.rows[0].count),
        activeSessions: parseInt(activeSessions.rows[0].count),
        departmentId: department_id,
        level,
      });
    } catch (err) {
      console.error('Rep dashboard error:', err.message);
      res.status(500).json({ error: 'Server error fetching rep dashboard' });
    }
  }
);

// ============================================
// LIST STUDENTS IN REP'S CLASS
// Also returns departmentId, level, and total — several other Rep
// screens (Dashboard, Class List, Attendance's course picker,
// Assignments) call this endpoint specifically to learn the Rep's own
// scope, not just the /dashboard route, so these fields are kept here
// too rather than removed.
// ============================================
router.get(
  '/students',
  authenticateToken,
  authorizeRoles(COURSE_REP, ASSISTANT_REP),
  async (req, res) => {
    const userId = req.user.userId;
    try {
      const rep = await pool.query(
        'SELECT department_id, level FROM users WHERE id = $1',
        [userId]
      );
      if (rep.rows.length === 0) return res.status(404).json({ error: 'User not found' });
      const { department_id, level } = rep.rows[0];
      if (!department_id || !level) {
        return res.status(403).json({
          error: 'Your account is not assigned to a department/level yet.',
        });
      }

      const students = await pool.query(
        `SELECT id, full_name, matric_number, email, phone, level
         FROM users
         WHERE department_id = $1 AND level = $2 AND role_id = 1 AND is_active = true
         ORDER BY full_name`,
        [department_id, level]
      );

      res.json({
        students: students.rows,
        total: students.rows.length,
        departmentId: department_id,
        level,
      });
    } catch (err) {
      console.error('Rep students list error:', err.message);
      res.status(500).json({ error: 'Server error fetching students' });
    }
  }
);

// ============================================
// ATTENDANCE SUMMARY FOR THE CLASS
// ============================================
router.get(
  '/attendance-summary',
  authenticateToken,
  authorizeRoles(COURSE_REP, ASSISTANT_REP),
  async (req, res) => {
    const userId = req.user.userId;
    try {
      const rep = await pool.query(
        'SELECT department_id, level FROM users WHERE id = $1',
        [userId]
      );
      if (rep.rows.length === 0) return res.status(404).json({ error: 'User not found' });
      const { department_id, level } = rep.rows[0];
      if (!department_id || !level) {
        return res.status(403).json({ error: 'Department/level missing' });
      }

      // All attendance sessions created by this rep or lecturers for courses in this dept/level
      const sessions = await pool.query(
        `SELECT s.id, s.course_id, c.code as course_code, c.title as course_title,
                s.mode, s.duration_minutes, s.started_at, s.is_active
         FROM attendance_sessions s
         JOIN courses c ON s.course_id = c.id
         WHERE c.department_id = $1 AND c.level = $2
         ORDER BY s.started_at DESC
         LIMIT 50`,
        [department_id, level]
      );

      res.json({ sessions: sessions.rows });
    } catch (err) {
      console.error('Rep attendance summary error:', err.message);
      res.status(500).json({ error: 'Server error fetching attendance summary' });
    }
  }
);

module.exports = router;