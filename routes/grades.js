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
// UPLOAD GRADES (Lecturer only)
// ============================================
router.post('/upload', authenticateToken, authorizeRoles(LECTURER), async (req, res) => {
  const { courseId, studentId, caScore, examScore, semester, session } = req.body;
  const uploadedBy = req.user.userId;

  if (!courseId || !studentId || !semester || !session) {
    return res.status(400).json({ error: 'courseId, studentId, semester and session are required' });
  }

  try {
    // Verify lecturer teaches this course
    const courseResult = await pool.query(
      'SELECT id FROM courses WHERE id = $1 AND lecturer_id = $2',
      [courseId, uploadedBy]
    );

    if (courseResult.rows.length === 0) {
      return res.status(403).json({ error: 'You are not assigned to this course' });
    }

    // Calculate total and grade
    const total = (caScore || 0) + (examScore || 0);
    let grade = 'F';
    if (total >= 70) grade = 'A';
    else if (total >= 60) grade = 'B';
    else if (total >= 50) grade = 'C';
    else if (total >= 45) grade = 'D';
    else if (total >= 40) grade = 'E';

    // Insert or update grade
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

    // Log it
    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, $2, $3)`,
      [uploadedBy, 'UPLOAD_GRADE', JSON.stringify({ courseId, studentId, total, grade })]
    );

    res.status(201).json({
      message: 'Grade uploaded successfully',
      grade: result.rows[0],
    });
  } catch (err) {
    console.error('Upload grade error:', err.message);
    res.status(500).json({ error: 'Server error uploading grade' });
  }
});

// ============================================
// GET MY GRADES (Student, Course Rep, Assistant Rep)
// Reps are students too — this just returns whoever is logged
// in's OWN grades (req.user.userId), so widening the allowed
// roles here does not expose anyone else's data.
// ============================================
router.get('/my-grades', authenticateToken, authorizeRoles(STUDENT, COURSE_REP, ASSISTANT_REP), async (req, res) => {
  const studentId = req.user.userId;

  try {
    const result = await pool.query(
      `SELECT g.id, g.ca_score, g.exam_score, g.total_score, g.grade,
              g.semester, g.session,
              c.code as course_code, c.title as course_title, c.unit
       FROM grades g
       JOIN courses c ON c.id = g.course_id
       WHERE g.student_id = $1
       ORDER BY g.session DESC, g.semester DESC, c.code`,
      [studentId]
    );

    res.json({ grades: result.rows });
  } catch (err) {
    console.error('Get my grades error:', err.message);
    res.status(500).json({ error: 'Server error fetching grades' });
  }
});

// ============================================
// GET GRADES FOR A COURSE (Lecturer/HOD)
// ============================================
router.get('/course/:courseId', authenticateToken, authorizeRoles(LECTURER, HOD, SUPER_ADMIN), async (req, res) => {
  const { courseId } = req.params;
  const { semester, session } = req.query;

  try {
    const result = await pool.query(
      `SELECT g.id, g.ca_score, g.exam_score, g.total_score, g.grade,
              g.semester, g.session,
              u.full_name, u.matric_number
       FROM grades g
       JOIN users u ON u.id = g.student_id
       WHERE g.course_id = $1
         AND ($2::text IS NULL OR g.semester = $2)
         AND ($3::text IS NULL OR g.session = $3)
       ORDER BY u.full_name`,
      [courseId, semester || null, session || null]
    );

    res.json({ grades: result.rows });
  } catch (err) {
    console.error('Get course grades error:', err.message);
    res.status(500).json({ error: 'Server error fetching course grades' });
  }
});

// ============================================
// CALCULATE CGPA (Student, Course Rep, Assistant Rep)
// Same reasoning as /my-grades above — own data only.
// ============================================
router.get('/cgpa', authenticateToken, authorizeRoles(STUDENT, COURSE_REP, ASSISTANT_REP), async (req, res) => {
  const studentId = req.user.userId;

  try {
    const result = await pool.query(
      `SELECT g.grade, g.semester, g.session, c.unit
       FROM grades g
       JOIN courses c ON c.id = g.course_id
       WHERE g.student_id = $1`,
      [studentId]
    );

    if (result.rows.length === 0) {
      return res.json({ cgpa: 0, totalUnits: 0, message: 'No grades found' });
    }

    // Grade points mapping (FUTO scale)
    const gradePoints = { A: 5, B: 4, C: 3, D: 2, E: 1, F: 0 };

    let totalWeightedPoints = 0;
    let totalUnits = 0;

    result.rows.forEach(row => {
      const points = gradePoints[row.grade] || 0;
      totalWeightedPoints += points * row.unit;
      totalUnits += parseInt(row.unit);
    });

    const cgpa = totalUnits > 0 ? (totalWeightedPoints / totalUnits).toFixed(2) : 0;

    // Determine class
    let classification = '';
    if (cgpa >= 4.50) classification = 'First Class';
    else if (cgpa >= 3.50) classification = 'Second Class Upper';
    else if (cgpa >= 2.40) classification = 'Second Class Lower';
    else if (cgpa >= 1.50) classification = 'Third Class';
    else classification = 'Fail';

    res.json({
      cgpa: parseFloat(cgpa),
      totalUnits,
      classification,
      totalCourses: result.rows.length,
    });
  } catch (err) {
    console.error('CGPA calculation error:', err.message);
    res.status(500).json({ error: 'Server error calculating CGPA' });
  }
});

module.exports = router;