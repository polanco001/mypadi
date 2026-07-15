const express = require('express');
const pool = require('../db');
const { authenticateToken, authorizeRoles } = require('../middleware/auth');

const router = express.Router();

const COURSE_ADVISOR = 7;

// ============================================
// Helper: load the logged-in advisor's own scope
// Every route below calls this first. An advisor can NEVER read, edit,
// or delete a student outside their own advisor_department_id +
// advisor_level, even if they know the student's ID.
// ============================================
async function getAdvisorScope(req, res, next) {
  try {
    const result = await pool.query(
      'SELECT advisor_department_id, advisor_level FROM users WHERE id = $1',
      [req.user.userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Advisor account not found' });
    }

    const { advisor_department_id, advisor_level } = result.rows[0];

    if (!advisor_department_id || !advisor_level) {
      return res.status(403).json({
        error: 'This advisor account has no department/level assigned yet. Contact an admin.',
      });
    }

    req.advisorDepartmentId = advisor_department_id;
    req.advisorLevel = advisor_level;
    next();
  } catch (err) {
    console.error('Advisor scope error:', err.message);
    res.status(500).json({ error: 'Server error checking advisor scope' });
  }
}

// ============================================
// GET STUDENTS IN ADVISOR'S DEPARTMENT + LEVEL
// Also serves as the class list.
// ============================================
router.get('/students', authenticateToken, authorizeRoles(COURSE_ADVISOR), getAdvisorScope, async (req, res) => {
  const departmentId = req.advisorDepartmentId;
  const level = req.advisorLevel;

  try {
    const result = await pool.query(
      `SELECT id, full_name, matric_number, email, phone,
              profile_photo_url, device_fingerprint, is_active, created_at
       FROM users
       WHERE department_id = $1 AND level = $2 AND role_id = 1
       ORDER BY full_name`,
      [departmentId, level]
    );

    res.json({
      students: result.rows,
      total: result.rows.length,
      departmentId,
      level,
    });
  } catch (err) {
    console.error('Advisor get students error:', err.message);
    res.status(500).json({ error: 'Server error fetching students' });
  }
});

// ============================================
// EDIT A STUDENT RECORD (scoped to advisor's dept+level)
// ============================================
router.put('/students/:studentId', authenticateToken, authorizeRoles(COURSE_ADVISOR), getAdvisorScope, async (req, res) => {
  const { studentId } = req.params;
  const { fullName, phone, email, matricNumber } = req.body;
  const departmentId = req.advisorDepartmentId;
  const level = req.advisorLevel;

  try {
    const check = await pool.query(
      'SELECT id FROM users WHERE id = $1 AND department_id = $2 AND level = $3',
      [studentId, departmentId, level]
    );

    if (check.rows.length === 0) {
      return res.status(404).json({ error: 'Student not found in your assigned level' });
    }

    const result = await pool.query(
      `UPDATE users
       SET full_name = COALESCE($1, full_name),
           phone = COALESCE($2, phone),
           email = COALESCE($3, email),
           matric_number = COALESCE($4, matric_number),
           updated_at = NOW()
       WHERE id = $5
       RETURNING id, full_name, matric_number, email, phone`,
      [fullName, phone, email, matricNumber, studentId]
    );

    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, $2, $3)`,
      [req.user.userId, 'ADVISOR_EDIT_STUDENT', JSON.stringify({ studentId })]
    );

    res.json({ message: 'Student updated successfully', student: result.rows[0] });
  } catch (err) {
    console.error('Advisor edit student error:', err.message);
    res.status(500).json({ error: 'Server error updating student' });
  }
});

// ============================================
// DELETE A STUDENT RECORD (scoped to advisor's dept+level)
// ============================================
router.delete('/students/:studentId', authenticateToken, authorizeRoles(COURSE_ADVISOR), getAdvisorScope, async (req, res) => {
  const { studentId } = req.params;
  const departmentId = req.advisorDepartmentId;
  const level = req.advisorLevel;

  try {
    const check = await pool.query(
      'SELECT id FROM users WHERE id = $1 AND department_id = $2 AND level = $3',
      [studentId, departmentId, level]
    );

    if (check.rows.length === 0) {
      return res.status(404).json({ error: 'Student not found in your assigned level' });
    }

    await pool.query('DELETE FROM users WHERE id = $1', [studentId]);

    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, $2, $3)`,
      [req.user.userId, 'ADVISOR_DELETE_STUDENT', JSON.stringify({ studentId })]
    );

    res.json({ message: 'Student removed successfully' });
  } catch (err) {
    console.error('Advisor delete student error:', err.message);
    res.status(500).json({ error: 'Server error deleting student' });
  }
});

// ============================================
// RESET STUDENT DEVICE (scoped version of admin's reset-device)
// Lets a student who changed phones get unblocked without needing
// Super Admin — this is the "visit your course advisor" flow the
// attendance system already refers students to.
// ============================================
router.put('/students/:studentId/reset-device', authenticateToken, authorizeRoles(COURSE_ADVISOR), getAdvisorScope, async (req, res) => {
  const { studentId } = req.params;
  const departmentId = req.advisorDepartmentId;
  const level = req.advisorLevel;

  try {
    const check = await pool.query(
      'SELECT id, full_name FROM users WHERE id = $1 AND department_id = $2 AND level = $3',
      [studentId, departmentId, level]
    );

    if (check.rows.length === 0) {
      return res.status(404).json({ error: 'Student not found in your assigned level' });
    }

    const result = await pool.query(
      'UPDATE users SET device_fingerprint = NULL WHERE id = $1 RETURNING id, full_name',
      [studentId]
    );

    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, $2, $3)`,
      [req.user.userId, 'ADVISOR_RESET_DEVICE', JSON.stringify({ studentId })]
    );

    res.json({
      message: `Device reset successfully for ${result.rows[0].full_name}`,
      user: result.rows[0],
    });
  } catch (err) {
    console.error('Advisor reset device error:', err.message);
    res.status(500).json({ error: 'Server error resetting device' });
  }
});

// ============================================
// POST ANNOUNCEMENT (scoped to advisor's dept+level)
// Reuses the real announcements table columns: title, body.
// ============================================
router.post('/announcements', authenticateToken, authorizeRoles(COURSE_ADVISOR), getAdvisorScope, async (req, res) => {
  const { title, body } = req.body;
  const departmentId = req.advisorDepartmentId;
  const level = req.advisorLevel;
  const createdBy = req.user.userId;

  if (!title || !body) {
    return res.status(400).json({ error: 'title and body are required' });
  }

  try {
    const result = await pool.query(
      `INSERT INTO announcements (created_by, department_id, level, title, body)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, title, body, department_id, level, created_at`,
      [createdBy, departmentId, level, title, body]
    );

    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, $2, $3)`,
      [createdBy, 'ADVISOR_CREATE_ANNOUNCEMENT', JSON.stringify({ title, departmentId, level })]
    );

    res.status(201).json({
      message: 'Announcement created successfully',
      announcement: result.rows[0],
    });
  } catch (err) {
    console.error('Advisor create announcement error:', err.message);
    res.status(500).json({ error: 'Server error creating announcement' });
  }
});

// ============================================
// UPLOAD/UPDATE A GRADE (scoped to advisor's dept+level)
// Mirrors routes/grades.js upload logic exactly, including the
// uploaded_by column and the same grade-band calculation, but scoped
// by department+level instead of "lecturer teaches this course."
// ============================================
router.post('/grades', authenticateToken, authorizeRoles(COURSE_ADVISOR), getAdvisorScope, async (req, res) => {
  const { courseId, studentId, caScore, examScore, semester, session } = req.body;
  const departmentId = req.advisorDepartmentId;
  const level = req.advisorLevel;
  const uploadedBy = req.user.userId;

  if (!courseId || !studentId || !semester || !session) {
    return res.status(400).json({ error: 'courseId, studentId, semester and session are required' });
  }

  try {
    const check = await pool.query(
      'SELECT id FROM users WHERE id = $1 AND department_id = $2 AND level = $3',
      [studentId, departmentId, level]
    );

    if (check.rows.length === 0) {
      return res.status(404).json({ error: 'Student not found in your assigned level' });
    }

    const total = (caScore || 0) + (examScore || 0);
    let grade = 'F';
    if (total >= 70) grade = 'A';
    else if (total >= 60) grade = 'B';
    else if (total >= 50) grade = 'C';
    else if (total >= 45) grade = 'D';
    else if (total >= 40) grade = 'E';

    const result = await pool.query(
      `INSERT INTO grades
        (student_id, course_id, ca_score, exam_score, total_score, grade, semester, session, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (student_id, course_id, semester, session)
       DO UPDATE SET
         ca_score = EXCLUDED.ca_score,
         exam_score = EXCLUDED.exam_score,
         total_score = EXCLUDED.total_score,
         grade = EXCLUDED.grade,
         uploaded_by = EXCLUDED.uploaded_by
       RETURNING *`,
      [studentId, courseId, caScore || 0, examScore || 0, total, grade, semester, session, uploadedBy]
    );

    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, $2, $3)`,
      [uploadedBy, 'ADVISOR_UPLOAD_GRADE', JSON.stringify({ courseId, studentId, total, grade })]
    );

    res.status(201).json({
      message: 'Grade saved successfully',
      grade: result.rows[0],
    });
  } catch (err) {
    console.error('Advisor upload grade error:', err.message);
    res.status(500).json({ error: 'Server error saving grade' });
  }
});
// ============================================
// GET ANNOUNCEMENTS FOR ADVISOR'S SCOPE
// ============================================
router.get('/announcements', authenticateToken, authorizeRoles(COURSE_ADVISOR), getAdvisorScope, async (req, res) => {
  const departmentId = req.advisorDepartmentId;
  const level = req.advisorLevel;

  try {
    const result = await pool.query(
      `SELECT a.id, a.title, a.body, a.level, a.created_at,
              a.created_by,
              u.full_name as created_by_name,
              d.name as department_name
       FROM announcements a
       JOIN users u ON u.id = a.created_by
       LEFT JOIN departments d ON d.id = a.department_id
       WHERE a.department_id = $1 AND a.level = $2
       ORDER BY a.created_at DESC`,
      [departmentId, level]
    );

    res.json({ announcements: result.rows });
  } catch (err) {
    console.error('Advisor get announcements error:', err.message);
    res.status(500).json({ error: 'Server error fetching announcements' });
  }
});

module.exports = router;