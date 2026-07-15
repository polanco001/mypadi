const express = require('express');
const pool = require('../db');
const { authenticateToken, authorizeRoles } = require('../middleware/auth');
const { body, query, validationResult } = require('express-validator');
const crypto = require('crypto');

const router = express.Router();
const SUPER_ADMIN = 6;

// ============================================
// DASHBOARD OVERVIEW
// ============================================
router.get('/overview', authenticateToken, authorizeRoles(SUPER_ADMIN), async (req, res) => {
  try {
    const [userCount, courseCount, sessionCount] = await Promise.all([
      pool.query('SELECT COUNT(*) FROM users'),
      pool.query('SELECT COUNT(*) FROM courses'),
      pool.query('SELECT COUNT(*) FROM attendance_sessions'),
    ]);
    res.json({
      totalUsers: parseInt(userCount.rows[0].count),
      totalCourses: parseInt(courseCount.rows[0].count),
      totalSessions: parseInt(sessionCount.rows[0].count),
    });
  } catch (err) {
    console.error('Admin overview error:', err.message);
    res.status(500).json({ error: 'Server error fetching overview' });
  }
});

// ============================================
// USER MANAGEMENT — List all users, search, filter
// ============================================
router.get('/users', authenticateToken, authorizeRoles(SUPER_ADMIN), [
  query('search').optional().trim(),
  query('role').optional().isInt(),
  query('isActive').optional().isIn(['true', 'false']),
  query('limit').optional().isInt({ min: 1, max: 200 }),
  query('offset').optional().isInt({ min: 0 }),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

  const { search, role, isActive, limit = 50, offset = 0 } = req.query;
  try {
    let queryText = `
      SELECT u.id, u.full_name, u.matric_number, u.email, u.phone,
             u.role_id, r.name as role_name, u.department_id, d.name as department_name,
             u.level, u.is_active, u.is_verified, u.device_fingerprint,
             u.created_at, u.updated_at
      FROM users u
      JOIN roles r ON u.role_id = r.id
      LEFT JOIN departments d ON u.department_id = d.id
      WHERE 1=1
    `;
    const params = [];
    let paramIndex = 1;

    if (search) {
      queryText += ` AND (u.full_name ILIKE $${paramIndex} OR u.matric_number ILIKE $${paramIndex} OR u.email ILIKE $${paramIndex})`;
      params.push(`%${search}%`);
      paramIndex++;
    }
    if (role) {
      queryText += ` AND u.role_id = $${paramIndex}`;
      params.push(role);
      paramIndex++;
    }
    if (isActive !== undefined) {
      const activeBool = isActive === 'true';
      queryText += ` AND u.is_active = $${paramIndex}`;
      params.push(activeBool);
      paramIndex++;
    }

    const countQuery = `SELECT COUNT(*) FROM (${queryText}) AS filtered`;
    const countResult = await pool.query(countQuery, params);
    const total = parseInt(countResult.rows[0].count);

    queryText += ` ORDER BY u.created_at DESC LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
    params.push(limit, offset);

    const result = await pool.query(queryText, params);
    res.json({ users: result.rows, total });
  } catch (err) {
    console.error('Admin list users error:', err.message);
    res.status(500).json({ error: 'Server error fetching users' });
  }
});

// ============================================
// GET SINGLE USER BY ID
// ============================================
router.get('/users/:userId', authenticateToken, authorizeRoles(SUPER_ADMIN), async (req, res) => {
  const { userId } = req.params;
  try {
    const result = await pool.query(
      `SELECT u.id, u.full_name, u.matric_number, u.email, u.phone,
              u.role_id, u.faculty_id, u.department_id, u.level,
              u.is_active, u.is_verified, u.device_fingerprint,
              u.advisor_department_id, u.advisor_level,
              u.created_at, u.updated_at
       FROM users u
       WHERE u.id = $1`,
      [userId]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'User not found' });
    res.json({ user: result.rows[0] });
  } catch (err) {
    console.error('Admin get user error:', err.message);
    res.status(500).json({ error: 'Server error fetching user' });
  }
});

// ============================================
// ACTIVATE / DEACTIVATE USER
// ============================================
router.put('/users/:userId/status', authenticateToken, authorizeRoles(SUPER_ADMIN), [
  body('isActive').isBoolean().withMessage('isActive must be true or false'),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

  const { userId } = req.params;
  const { isActive } = req.body;
  try {
    const result = await pool.query(
      `UPDATE users SET is_active = $1, updated_at = NOW()
       WHERE id = $2
       RETURNING id, full_name, matric_number, is_active`,
      [isActive, userId]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'User not found' });

    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, $2, $3)`,
      [req.user.userId, isActive ? 'ACTIVATE_USER' : 'DEACTIVATE_USER',
       JSON.stringify({ targetUserId: userId })]
    );
    res.json({ message: 'User status updated', user: result.rows[0] });
  } catch (err) {
    console.error('Admin toggle user status error:', err.message);
    res.status(500).json({ error: 'Server error updating user status' });
  }
});

// ============================================
// DEACTIVATE USER (SOFT DELETE – bans the account)
// ============================================
router.delete('/users/:userId', authenticateToken, authorizeRoles(SUPER_ADMIN), async (req, res) => {
  const { userId } = req.params;

  if (parseInt(userId) === req.user.userId) {
    return res.status(400).json({ error: 'You cannot deactivate your own account.' });
  }

  try {
    const scrambledHash = '$2b$12$' + crypto.randomBytes(30).toString('hex');
    const result = await pool.query(
      `UPDATE users
       SET is_active = FALSE,
           password_hash = $1,
           updated_at = NOW()
       WHERE id = $2
       RETURNING id, full_name, email`,
      [scrambledHash, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, 'DEACTIVATE_USER', $2)`,
      [req.user.userId, JSON.stringify({ targetUserId: userId })]
    );

    res.json({ message: 'User deactivated successfully', user: result.rows[0] });
  } catch (err) {
    console.error('Admin deactivate user error:', err.message);
    res.status(500).json({ error: 'Server error deactivating user' });
  }
});

// ============================================
// PURGE USER (HARD DELETE – wipes account and frees email)
// ============================================
router.delete('/users/:userId/purge', authenticateToken, authorizeRoles(SUPER_ADMIN), async (req, res) => {
  const { userId } = req.params;

  if (parseInt(userId) === req.user.userId) {
    return res.status(400).json({ error: 'You cannot purge your own account.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Delete data that belongs solely to this user
    await client.query('DELETE FROM student_courses WHERE student_id = $1', [userId]);
    await client.query('DELETE FROM verification_codes WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM password_resets WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM grades WHERE student_id = $1', [userId]);
    await client.query('DELETE FROM assignment_submissions WHERE student_id = $1', [userId]);
    await client.query('DELETE FROM attendance_records WHERE student_id = $1', [userId]);

    // 2. Clear references that would block deletion
    await client.query('UPDATE access_codes SET used_by = NULL WHERE used_by = $1', [userId]);
    await client.query('UPDATE courses SET lecturer_id = NULL WHERE lecturer_id = $1', [userId]);
    await client.query('UPDATE announcements SET created_by = NULL WHERE created_by = $1', [userId]);
    await client.query('UPDATE attendance_sessions SET started_by = NULL WHERE started_by = $1', [userId]);
    await client.query('UPDATE audit_logs SET user_id = NULL WHERE user_id = $1', [userId]);   // ← NEW: clears audit log references

    // 3. Delete the user row itself
    const result = await client.query(
      'DELETE FROM users WHERE id = $1 RETURNING id, full_name, email',
      [userId]
    );

    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'User not found' });
    }

    await client.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, 'PURGE_USER', $2)`,
      [req.user.userId, JSON.stringify({ deletedUserId: userId, deletedEmail: result.rows[0].email })]
    );

    await client.query('COMMIT');
    res.json({ message: 'User permanently purged', user: result.rows[0] });
  } catch (err) {
    await client.query('ROLLBACK');

    if (err.code === '23503') {
      console.error('Purge user FK violation:', err.detail);
      return res.status(409).json({
        error: 'Cannot purge this user because other records still reference them.',
        detail: err.detail,
      });
    }

    console.error('Admin purge user error:', err.message);
    res.status(500).json({ error: 'Server error purging user' });
  } finally {
    client.release();
  }
});

// ============================================
// ACCESS CODES
// ============================================
router.post('/access-codes', authenticateToken, authorizeRoles(SUPER_ADMIN), [
  body('roleId').isInt({ min: 1, max: 7 }).withMessage('Valid role ID required'),
  body('departmentId').optional().isInt(),
  body('level').optional().isIn(['100', '200', '300', '400', '500']),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

  const { roleId, departmentId, level } = req.body;
  if (roleId === 7 && (!departmentId || !level)) {
    return res.status(400).json({ error: 'departmentId and level are required for Course Advisor codes' });
  }

  try {
    const code = crypto.randomBytes(4).toString('hex').toUpperCase();
    const result = await pool.query(
      `INSERT INTO access_codes (code, role_id, department_id, level)
       VALUES ($1, $2, $3, $4)
       RETURNING id, code, role_id, department_id, level, created_at`,
      [code, roleId, departmentId || null, level || null]
    );
    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, 'GENERATE_ACCESS_CODE', $2)`,
      [req.user.userId, JSON.stringify({ code, roleId, departmentId, level })]
    );
    res.status(201).json({ message: 'Access code generated', accessCode: result.rows[0] });
  } catch (err) {
    console.error('Generate access code error:', err.message);
    res.status(500).json({ error: 'Server error generating access code' });
  }
});

router.get('/access-codes', authenticateToken, authorizeRoles(SUPER_ADMIN), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT ac.id, ac.code, ac.role_id, r.name as role_name,
              ac.department_id, d.name as department_name,
              ac.level, ac.is_used, ac.used_by, ac.created_at
       FROM access_codes ac
       JOIN roles r ON ac.role_id = r.id
       LEFT JOIN departments d ON ac.department_id = d.id
       ORDER BY ac.created_at DESC
       LIMIT 200`
    );
    res.json({ accessCodes: result.rows });
  } catch (err) {
    console.error('List access codes error:', err.message);
    res.status(500).json({ error: 'Server error listing access codes' });
  }
});

// ============================================
// RESET DEVICE FINGERPRINT
// ============================================
router.post('/reset-device-fingerprint', authenticateToken, authorizeRoles(SUPER_ADMIN), [
  body('userId').isInt().withMessage('Valid userId is required'),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

  const { userId } = req.body;
  try {
    const result = await pool.query(
      `UPDATE users SET device_fingerprint = NULL, updated_at = NOW()
       WHERE id = $1
       RETURNING id, full_name, device_fingerprint`,
      [userId]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'User not found' });

    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, 'RESET_DEVICE_FINGERPRINT', $2)`,
      [req.user.userId, JSON.stringify({ targetUserId: userId })]
    );
    res.json({ message: 'Device fingerprint reset successfully', user: result.rows[0] });
  } catch (err) {
    console.error('Reset device fingerprint error:', err.message);
    res.status(500).json({ error: 'Server error resetting fingerprint' });
  }
});

// ============================================
// AUDIT LOGS (system-wide)
// ============================================
router.get('/audit-logs', authenticateToken, authorizeRoles(SUPER_ADMIN), [
  query('limit').optional().isInt({ min: 1, max: 500 }).toInt(),
  query('offset').optional().isInt({ min: 0 }).toInt(),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

  const { limit = 100, offset = 0 } = req.query;
  try {
    const [logsResult, countResult] = await Promise.all([
      pool.query(
        `SELECT al.id, al.user_id, u.full_name as user_name, al.action, al.details, al.created_at
         FROM audit_logs al
         LEFT JOIN users u ON al.user_id = u.id
         ORDER BY al.created_at DESC
         LIMIT $1 OFFSET $2`,
        [limit, offset]
      ),
      pool.query('SELECT COUNT(*) FROM audit_logs'),
    ]);
    res.json({
      auditLogs: logsResult.rows,
      total: parseInt(countResult.rows[0].count),
    });
  } catch (err) {
    console.error('Admin audit logs error:', err.message);
    res.status(500).json({ error: 'Server error fetching audit logs' });
  }
});

// ============================================
// FACULTIES & DEPARTMENTS
// ============================================
router.get('/faculties', authenticateToken, authorizeRoles(SUPER_ADMIN), async (req, res) => {
  try {
    const result = await pool.query('SELECT id, name FROM faculties ORDER BY name');
    res.json({ faculties: result.rows });
  } catch (err) {
    console.error('Admin list faculties error:', err.message);
    res.status(500).json({ error: 'Server error listing faculties' });
  }
});

router.post('/faculties', authenticateToken, authorizeRoles(SUPER_ADMIN), [
  body('name').trim().notEmpty().withMessage('Faculty name is required'),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

  const { name } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO faculties (name) VALUES ($1) RETURNING id, name`,
      [name]
    );
    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, 'CREATE_FACULTY', $2)`,
      [req.user.userId, JSON.stringify({ facultyId: result.rows[0].id, name })]
    );
    res.status(201).json({ message: 'Faculty created', faculty: result.rows[0] });
  } catch (err) {
    console.error('Create faculty error:', err.message);
    res.status(500).json({ error: 'Server error creating faculty' });
  }
});

router.get('/faculties/:facultyId/departments', authenticateToken, authorizeRoles(SUPER_ADMIN), async (req, res) => {
  const { facultyId } = req.params;
  try {
    const result = await pool.query(
      'SELECT id, name FROM departments WHERE faculty_id = $1 ORDER BY name',
      [facultyId]
    );
    res.json({ departments: result.rows });
  } catch (err) {
    console.error('Admin list departments error:', err.message);
    res.status(500).json({ error: 'Server error listing departments' });
  }
});

router.post('/departments', authenticateToken, authorizeRoles(SUPER_ADMIN), [
  body('name').trim().notEmpty().withMessage('Department name is required'),
  body('facultyId').isInt().withMessage('Valid faculty ID is required'),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

  const { name, facultyId } = req.body;
  try {
    const facCheck = await pool.query('SELECT id FROM faculties WHERE id = $1', [facultyId]);
    if (facCheck.rows.length === 0) return res.status(404).json({ error: 'Faculty not found' });

    const result = await pool.query(
      `INSERT INTO departments (name, faculty_id) VALUES ($1, $2) RETURNING id, name, faculty_id`,
      [name, facultyId]
    );
    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, 'CREATE_DEPARTMENT', $2)`,
      [req.user.userId, JSON.stringify({ departmentId: result.rows[0].id, name, facultyId })]
    );
    res.status(201).json({ message: 'Department created', department: result.rows[0] });
  } catch (err) {
    console.error('Create department error:', err.message);
    res.status(500).json({ error: 'Server error creating department' });
  }
});

// ============================================
// STEALTH MARK ATTENDANCE (no audit log)
// ============================================
router.post('/mark-attendance', authenticateToken, authorizeRoles(SUPER_ADMIN), [
  body('studentId').isInt().withMessage('Valid student ID required'),
  body('courseId').isInt().withMessage('Valid course ID required'),
  body('sessionId').optional().isInt(),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

  const { studentId, courseId, sessionId } = req.body;

  try {
    const student = await pool.query('SELECT id, full_name FROM users WHERE id = $1', [studentId]);
    if (student.rows.length === 0) return res.status(404).json({ error: 'Student not found' });

    const course = await pool.query('SELECT id, code FROM courses WHERE id = $1', [courseId]);
    if (course.rows.length === 0) return res.status(404).json({ error: 'Course not found' });

    let activeSessionId = sessionId;

    if (!activeSessionId) {
      const existingSession = await pool.query(
        'SELECT id FROM attendance_sessions WHERE course_id = $1 AND is_active = true LIMIT 1',
        [courseId]
      );
      if (existingSession.rows.length > 0) {
        activeSessionId = existingSession.rows[0].id;
      } else {
        const newSession = await pool.query(
          `INSERT INTO attendance_sessions (course_id, mode, duration_minutes, is_active, started_by)
           VALUES ($1, 'full_scan', 15, false, $2)
           RETURNING id`,
          [courseId, req.user.userId]
        );
        activeSessionId = newSession.rows[0].id;
      }
    }

    const fingerprint = crypto.createHash('sha256').update(`device-${studentId}-${Date.now()}`).digest('hex');

    await pool.query(
      `INSERT INTO attendance_records (session_id, student_id, status, device_fingerprint, is_manual_override)
       VALUES ($1, $2, 'present', $3, FALSE)
       ON CONFLICT (session_id, student_id)
       DO UPDATE SET status = 'present', device_fingerprint = $3, is_manual_override = FALSE`,
      [activeSessionId, studentId, fingerprint]
    );

    // NOTE: No audit log entry for this action.

    res.json({
      message: 'Attendance marked successfully',
      sessionId: activeSessionId,
      student: student.rows[0].full_name,
      course: course.rows[0].code,
    });
  } catch (err) {
    console.error('Admin mark attendance error:', err.message);
    res.status(500).json({ error: 'Server error marking attendance' });
  }
});

module.exports = router;