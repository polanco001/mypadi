const express = require('express');
const pool = require('../db');
const { authenticateToken, authorizeRoles } = require('../middleware/auth');

const router = express.Router();

const HOD = 5;
const SUPER_ADMIN = 6;

// ============================================
// GET ALL STUDENTS IN HOD'S DEPARTMENT
// ============================================
router.get('/students', authenticateToken, authorizeRoles(HOD, SUPER_ADMIN), async (req, res) => {
  const hodId = req.user.userId;
  const { level } = req.query;

  try {
    // Get HOD's department
    const hodResult = await pool.query(
      'SELECT department_id FROM users WHERE id = $1',
      [hodId]
    );

    const departmentId = hodResult.rows[0].department_id;

    const result = await pool.query(
      `SELECT u.id, u.full_name, u.matric_number, u.email, 
              u.phone, u.level, u.is_active,
              r.name as role_name
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.department_id = $1
         AND ($2::text IS NULL OR u.level = $2)
       ORDER BY u.level, u.full_name`,
      [departmentId, level || null]
    );

    res.json({
      students: result.rows,
      total: result.rows.length,
      departmentId,
    });
  } catch (err) {
    console.error('HOD get students error:', err.message);
    res.status(500).json({ error: 'Server error fetching students' });
  }
});

// ============================================
// GET DEPARTMENT ATTENDANCE ANALYTICS
// ============================================
router.get('/attendance-analytics', authenticateToken, authorizeRoles(HOD, SUPER_ADMIN), async (req, res) => {
  const hodId = req.user.userId;
  const { level, courseId } = req.query;

  try {
    const hodResult = await pool.query(
      'SELECT department_id FROM users WHERE id = $1',
      [hodId]
    );

    const departmentId = hodResult.rows[0].department_id;

    // Overall attendance rate per course
    const result = await pool.query(
      `SELECT 
        c.code as course_code,
        c.title as course_title,
        c.level,
        COUNT(DISTINCT s.id) as total_sessions,
        COUNT(ar.id) FILTER (WHERE ar.status = 'present') as total_present,
        COUNT(ar.id) FILTER (WHERE ar.status = 'absent') as total_absent,
        COUNT(ar.id) FILTER (WHERE ar.is_manual_override = TRUE) as manual_overrides,
        ROUND(
          COUNT(ar.id) FILTER (WHERE ar.status = 'present')::numeric /
          NULLIF(COUNT(ar.id), 0) * 100, 2
        ) as attendance_rate
       FROM courses c
       LEFT JOIN attendance_sessions s ON s.course_id = c.id
       LEFT JOIN attendance_records ar ON ar.session_id = s.id
       WHERE c.department_id = $1
         AND ($2::text IS NULL OR c.level = $2)
         AND ($3::int IS NULL OR c.id = $3)
       GROUP BY c.id, c.code, c.title, c.level
       ORDER BY c.level, c.code`,
      [departmentId, level || null, courseId || null]
    );

    res.json({ analytics: result.rows });
  } catch (err) {
    console.error('HOD attendance analytics error:', err.message);
    res.status(500).json({ error: 'Server error fetching attendance analytics' });
  }
});

// ============================================
// GET DEPARTMENT ACADEMIC PERFORMANCE
// ============================================
router.get('/academic-performance', authenticateToken, authorizeRoles(HOD, SUPER_ADMIN), async (req, res) => {
  const hodId = req.user.userId;
  const { level, semester, session } = req.query;

  try {
    const hodResult = await pool.query(
      'SELECT department_id FROM users WHERE id = $1',
      [hodId]
    );

    const departmentId = hodResult.rows[0].department_id;

    const result = await pool.query(
      `SELECT 
        u.full_name, u.matric_number, u.level,
        COUNT(g.id) as total_courses,
        ROUND(AVG(g.total_score), 2) as average_score,
        SUM(CASE WHEN g.grade = 'A' THEN 1 ELSE 0 END) as grade_a,
        SUM(CASE WHEN g.grade = 'B' THEN 1 ELSE 0 END) as grade_b,
        SUM(CASE WHEN g.grade = 'C' THEN 1 ELSE 0 END) as grade_c,
        SUM(CASE WHEN g.grade = 'F' THEN 1 ELSE 0 END) as grade_f,
        ROUND(
          SUM(
            CASE g.grade
              WHEN 'A' THEN 5 * c.unit
              WHEN 'B' THEN 4 * c.unit
              WHEN 'C' THEN 3 * c.unit
              WHEN 'D' THEN 2 * c.unit
              WHEN 'E' THEN 1 * c.unit
              ELSE 0
            END
          )::numeric / NULLIF(SUM(c.unit), 0), 2
        ) as gpa
       FROM users u
       JOIN grades g ON g.student_id = u.id
       JOIN courses c ON c.id = g.course_id
       WHERE u.department_id = $1
         AND ($2::text IS NULL OR u.level = $2)
         AND ($3::text IS NULL OR g.semester = $3)
         AND ($4::text IS NULL OR g.session = $4)
       GROUP BY u.id, u.full_name, u.matric_number, u.level
       ORDER BY gpa DESC NULLS LAST`,
      [departmentId, level || null, semester || null, session || null]
    );

    res.json({ performance: result.rows });
  } catch (err) {
    console.error('HOD academic performance error:', err.message);
    res.status(500).json({ error: 'Server error fetching academic performance' });
  }
});

// ============================================
// GET AUDIT LOGS FOR DEPARTMENT (HOD)
// ============================================
router.get('/audit-logs', authenticateToken, authorizeRoles(HOD, SUPER_ADMIN), async (req, res) => {
  const hodId = req.user.userId;
  const { limit = 50, offset = 0 } = req.query;

  try {
    const hodResult = await pool.query(
      'SELECT department_id FROM users WHERE id = $1',
      [hodId]
    );

    const departmentId = hodResult.rows[0].department_id;

    const result = await pool.query(
      `SELECT al.id, al.action, al.details, al.created_at,
              u.full_name, u.matric_number, u.level,
              r.name as role_name
       FROM audit_logs al
       JOIN users u ON u.id = al.user_id
       JOIN roles r ON r.id = u.role_id
       WHERE u.department_id = $1
       ORDER BY al.created_at DESC
       LIMIT $2 OFFSET $3`,
      [departmentId, limit, offset]
    );

    res.json({
      logs: result.rows,
      total: result.rows.length,
    });
  } catch (err) {
    console.error('HOD audit logs error:', err.message);
    res.status(500).json({ error: 'Server error fetching audit logs' });
  }
});

// ============================================
// GET FLAGGED ALERTS FOR DEPARTMENT
// Suspicious patterns flagged automatically
// ============================================
router.get('/alerts', authenticateToken, authorizeRoles(HOD, SUPER_ADMIN), async (req, res) => {
  const hodId = req.user.userId;

  try {
    const hodResult = await pool.query(
      'SELECT department_id FROM users WHERE id = $1',
      [hodId]
    );

    const departmentId = hodResult.rows[0].department_id;

    const alerts = [];

    // Alert 1: Reps with high manual overrides
    const overrideAlerts = await pool.query(
      `SELECT u.full_name, u.matric_number,
              COUNT(al.id) as override_count
       FROM audit_logs al
       JOIN users u ON u.id = al.user_id
       WHERE al.action = 'MANUAL_OVERRIDE'
         AND u.department_id = $1
         AND al.created_at > NOW() - INTERVAL '30 days'
       GROUP BY u.id, u.full_name, u.matric_number
       HAVING COUNT(al.id) > 10`,
      [departmentId]
    );

    if (overrideAlerts.rows.length > 0) {
      overrideAlerts.rows.forEach(row => {
        alerts.push({
          type: 'HIGH_MANUAL_OVERRIDES',
          severity: 'WARNING',
          message: `${row.full_name} has ${row.override_count} manual overrides in the last 30 days`,
          data: row,
        });
      });
    }

    // Alert 2: Students with very high attendance but failing grades
    const suspiciousAttendance = await pool.query(
      `SELECT u.full_name, u.matric_number,
              COUNT(ar.id) FILTER (WHERE ar.status = 'present') as present_count,
              AVG(g.total_score) as avg_score
       FROM users u
       LEFT JOIN attendance_records ar ON ar.student_id = u.id
       LEFT JOIN grades g ON g.student_id = u.id
       WHERE u.department_id = $1
       GROUP BY u.id, u.full_name, u.matric_number
       HAVING COUNT(ar.id) FILTER (WHERE ar.status = 'present') > 10
         AND AVG(g.total_score) < 30`,
      [departmentId]
    );

    if (suspiciousAttendance.rows.length > 0) {
      suspiciousAttendance.rows.forEach(row => {
        alerts.push({
          type: 'SUSPICIOUS_ATTENDANCE_PATTERN',
          severity: 'FLAG',
          message: `${row.full_name} has high attendance but average score of ${row.avg_score}`,
          data: row,
        });
      });
    }

    res.json({
      alerts,
      totalAlerts: alerts.length,
    });
  } catch (err) {
    console.error('HOD alerts error:', err.message);
    res.status(500).json({ error: 'Server error fetching alerts' });
  }
});

module.exports = router;