const express = require('express');
const pool = require('../db');
const { authenticateToken, authorizeRoles } = require('../middleware/auth');

const router = express.Router();

const LECTURER = 4;

// ============================================
// GET DASHBOARD OVERVIEW (updated)
// ============================================
router.get('/dashboard', authenticateToken, authorizeRoles(LECTURER), async (req, res) => {
  const lecturerId = req.user.userId;

  try {
    // Existing stats
    const coursesResult = await pool.query(
      `SELECT c.id, c.code, c.title, c.unit,
              COUNT(sc.student_id)::int AS student_count
         FROM courses c
         LEFT JOIN student_courses sc ON sc.course_id = c.id
        WHERE c.lecturer_id = $1
        GROUP BY c.id, c.code, c.title, c.unit
        ORDER BY c.code`,
      [lecturerId]
    );

    const totalStudentsResult = await pool.query(
      `SELECT COUNT(DISTINCT sc.student_id)::int AS total
         FROM student_courses sc
         JOIN courses c ON c.id = sc.course_id
        WHERE c.lecturer_id = $1`,
      [lecturerId]
    );

    const pendingGradingResult = await pool.query(
      `SELECT COUNT(*)::int AS pending
         FROM assignment_submissions s
         JOIN assignments a ON a.id = s.assignment_id
         JOIN courses c ON c.id = a.course_id
        WHERE c.lecturer_id = $1
          AND s.grade IS NULL`,
      [lecturerId]
    );

    const announcementsResult = await pool.query(
      `SELECT id, title, message, created_at
         FROM announcements
        WHERE created_by = $1
        ORDER BY created_at DESC
        LIMIT 5`,
      [lecturerId]
    );

    // ---- NEW: recent attendance sessions (any starter) for this lecturer's courses ----
    const recentSessionsResult = await pool.query(
      `SELECT s.id, s.session_code, s.mode, s.started_at, s.ended_at, s.is_active,
              c.code AS course_code, c.title AS course_title,
              COUNT(ar.id) FILTER (WHERE ar.status = 'present') AS total_present,
              COUNT(ar.id) FILTER (WHERE ar.status = 'absent') AS total_absent,
              COUNT(ar.id) FILTER (WHERE ar.status = 'pending_scan') AS total_pending,
              COUNT(ar.id) FILTER (WHERE ar.is_manual_override = TRUE) AS manual_overrides
         FROM attendance_sessions s
         JOIN courses c ON c.id = s.course_id
         LEFT JOIN attendance_records ar ON ar.session_id = s.id
        WHERE c.lecturer_id = $1
        GROUP BY s.id, c.code, c.title
        ORDER BY s.started_at DESC
        LIMIT 5`,
      [lecturerId]
    );

    res.json({
      courses: coursesResult.rows,
      courseCount: coursesResult.rows.length,
      totalStudents: totalStudentsResult.rows[0].total,
      pendingGrading: pendingGradingResult.rows[0].pending,
      recentAnnouncements: announcementsResult.rows,
      recentSessions: recentSessionsResult.rows,   // <-- added
    });
  } catch (err) {
    console.error('Lecturer dashboard error:', err.message);
    res.status(500).json({ error: 'Server error fetching dashboard' });
  }
});

module.exports = router;