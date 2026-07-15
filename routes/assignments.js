const express = require('express');
const pool = require('../db');
const { authenticateToken, authorizeRoles } = require('../middleware/auth');

const router = express.Router();

const STUDENT = 1;
const COURSE_REP = 2;
const ASSISTANT_REP = 3;
const LECTURER = 4;
const HOD = 5;
const SUPER_ADMIN = 6;

// ============================================
// CREATE ASSIGNMENT (Lecturer or Course Rep)
// ============================================
router.post('/', authenticateToken, authorizeRoles(LECTURER, COURSE_REP, ASSISTANT_REP), async (req, res) => {
  const { courseId, title, description, deadline } = req.body;
  const createdBy = req.user.userId;

  if (!courseId || !title || !deadline) {
    return res.status(400).json({ error: 'courseId, title and deadline are required' });
  }

  try {
    const result = await pool.query(
      `INSERT INTO assignments (course_id, created_by, title, description, deadline)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, title, description, deadline, created_at`,
      [courseId, createdBy, title, description || null, deadline]
    );

    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, $2, $3)`,
      [createdBy, 'CREATE_ASSIGNMENT', JSON.stringify({ courseId, title })]
    );

    res.status(201).json({
      message: 'Assignment created successfully',
      assignment: result.rows[0],
    });
  } catch (err) {
    console.error('Create assignment error:', err.message);
    res.status(500).json({ error: 'Server error creating assignment' });
  }
});

// ============================================
// GET ASSIGNMENTS FOR A COURSE (Student/Lecturer/Rep)
// Also returns created_by (the raw user id, not just the name), so the
// frontend can tell whether the logged-in Rep is the one who created a
// given assignment and show a delete option only for their own.
// ============================================
router.get('/course/:courseId', authenticateToken, async (req, res) => {
  const { courseId } = req.params;

  try {
    const result = await pool.query(
      `SELECT a.id, a.title, a.description, a.deadline, a.created_at,
              a.created_by,
              u.full_name as created_by_name,
              CASE WHEN a.deadline < NOW() THEN true ELSE false END as is_overdue
       FROM assignments a
       JOIN users u ON u.id = a.created_by
       WHERE a.course_id = $1
       ORDER BY a.deadline ASC`,
      [courseId]
    );

    res.json({ assignments: result.rows });
  } catch (err) {
    console.error('Get assignments error:', err.message);
    res.status(500).json({ error: 'Server error fetching assignments' });
  }
});

// ============================================
// GET MY ASSIGNMENTS (Student, Course Rep, Assistant Rep — own registered courses)
// Reps are students too, so this returns whatever THEY are personally
// registered for via student_courses, same as a Student would see.
// ============================================
router.get('/my-assignments', authenticateToken, authorizeRoles(STUDENT, COURSE_REP, ASSISTANT_REP), async (req, res) => {
  const studentId = req.user.userId;

  try {
    const result = await pool.query(
      `SELECT a.id, a.title, a.description, a.deadline,
              c.code as course_code, c.title as course_title,
              CASE WHEN a.deadline < NOW() THEN true ELSE false END as is_overdue,
              CASE WHEN sub.id IS NOT NULL THEN true ELSE false END as is_submitted,
              sub.submitted_at, sub.score, sub.feedback
       FROM assignments a
       JOIN courses c ON c.id = a.course_id
       JOIN student_courses sc ON sc.course_id = c.id AND sc.student_id = $1
       LEFT JOIN assignment_submissions sub ON sub.assignment_id = a.id AND sub.student_id = $1
       ORDER BY a.deadline ASC`,
      [studentId]
    );

    res.json({ assignments: result.rows });
  } catch (err) {
    console.error('Get my assignments error:', err.message);
    res.status(500).json({ error: 'Server error fetching assignments' });
  }
});

// ============================================
// SUBMIT ASSIGNMENT (Student)
// Left as Student-only for now — Rep submission flow is on hold since
// there's no file upload system yet.
// ============================================
router.post('/:assignmentId/submit', authenticateToken, authorizeRoles(STUDENT), async (req, res) => {
  const { assignmentId } = req.params;
  const { fileUrl } = req.body;
  const studentId = req.user.userId;

  if (!fileUrl) {
    return res.status(400).json({ error: 'fileUrl is required' });
  }

  try {
    // Check assignment exists
    const assignmentResult = await pool.query(
      'SELECT * FROM assignments WHERE id = $1',
      [assignmentId]
    );

    if (assignmentResult.rows.length === 0) {
      return res.status(404).json({ error: 'Assignment not found' });
    }

    const assignment = assignmentResult.rows[0];

    // Check if late
    const isLate = new Date() > new Date(assignment.deadline);

    // Check not already submitted
    const existing = await pool.query(
      'SELECT id FROM assignment_submissions WHERE assignment_id = $1 AND student_id = $2',
      [assignmentId, studentId]
    );

    if (existing.rows.length > 0) {
      return res.status(409).json({ error: 'You have already submitted this assignment' });
    }

    // Submit
    const result = await pool.query(
      `INSERT INTO assignment_submissions (assignment_id, student_id, file_url, is_late)
       VALUES ($1, $2, $3, $4)
       RETURNING id, submitted_at, is_late`,
      [assignmentId, studentId, fileUrl, isLate]
    );

    res.status(201).json({
      message: isLate ? 'Assignment submitted late' : 'Assignment submitted successfully',
      submission: result.rows[0],
    });
  } catch (err) {
    console.error('Submit assignment error:', err.message);
    res.status(500).json({ error: 'Server error submitting assignment' });
  }
});

// ============================================
// GET SUBMISSIONS FOR AN ASSIGNMENT (Lecturer, Course Rep, Assistant Rep, HOD)
// ============================================
router.get('/:assignmentId/submissions', authenticateToken, authorizeRoles(LECTURER, COURSE_REP, ASSISTANT_REP, HOD), async (req, res) => {
  const { assignmentId } = req.params;

  try {
    const result = await pool.query(
      `SELECT s.id, s.file_url, s.submitted_at, s.is_late, s.score, s.feedback,
              u.full_name, u.matric_number
       FROM assignment_submissions s
       JOIN users u ON u.id = s.student_id
       WHERE s.assignment_id = $1
       ORDER BY s.submitted_at ASC`,
      [assignmentId]
    );

    res.json({
      submissions: result.rows,
      total: result.rows.length,
      lateSubmissions: result.rows.filter(s => s.is_late).length,
    });
  } catch (err) {
    console.error('Get submissions error:', err.message);
    res.status(500).json({ error: 'Server error fetching submissions' });
  }
});

 // ============================================
// GRADE A SUBMISSION (Lecturer)
// ============================================
router.put('/:assignmentId/submissions/:submissionId/grade', authenticateToken, authorizeRoles(LECTURER), async (req, res) => {
  const { submissionId } = req.params;
  const { score, feedback } = req.body;
  const gradedBy = req.user.userId;

  if (score === undefined || score === null) {
    return res.status(400).json({ error: 'score is required' });
  }

  try {
    const result = await pool.query(
      `UPDATE assignment_submissions
       SET score = $1, feedback = $2, graded_at = NOW()
       WHERE id = $3
       RETURNING id, score, feedback, graded_at`,
      [score, feedback || null, submissionId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Submission not found' });
    }

    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, $2, $3)`,
      [gradedBy, 'GRADE_SUBMISSION', JSON.stringify({ submissionId, score })]
    );

    res.json({
      message: 'Submission graded successfully',
      submission: result.rows[0],
    });
  } catch (err) {
    console.error('Grade submission error:', err.message);
    res.status(500).json({ error: 'Server error grading submission' });
  }
});

// ============================================
// DELETE ASSIGNMENT (Lecturer, Course Rep, Assistant Rep — own creations only)
// ============================================
router.delete('/:assignmentId', authenticateToken, authorizeRoles(LECTURER, COURSE_REP, ASSISTANT_REP), async (req, res) => {
  const { assignmentId } = req.params;
  const deletedBy = req.user.userId;

  try {
    const result = await pool.query(
      'DELETE FROM assignments WHERE id = $1 AND created_by = $2 RETURNING id',
      [assignmentId, deletedBy]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Assignment not found or you did not create it' });
    }

    res.json({ message: 'Assignment deleted successfully' });
  } catch (err) {
    console.error('Delete assignment error:', err.message);
    res.status(500).json({ error: 'Server error deleting assignment' });
  }
});

module.exports = router;