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
const COURSE_ADVISOR = 7;

// ============================================
// GET ALL COURSES FOR A DEPARTMENT AND LEVEL
// ============================================
router.get('/', authenticateToken, async (req, res) => {
  const { departmentId, level } = req.query;

  if (!departmentId || !level) {
    return res.status(400).json({ error: 'departmentId and level are required' });
  }

  try {
    const result = await pool.query(
      `SELECT c.id, c.code, c.title, c.unit, c.level,
              u.full_name as lecturer_name
       FROM courses c
       LEFT JOIN users u ON u.id = c.lecturer_id
       WHERE c.department_id = $1 AND c.level = $2
       ORDER BY c.code`,
      [departmentId, level]
    );

    res.json({ courses: result.rows });
  } catch (err) {
    console.error('Get courses error:', err.message);
    res.status(500).json({ error: 'Server error fetching courses' });
  }
});

// ============================================
// GET MY REGISTERED COURSES (Student)
// ============================================
router.get('/my-courses', authenticateToken, authorizeRoles(STUDENT), async (req, res) => {
  const studentId = req.user.userId;

  try {
    const result = await pool.query(
      `SELECT c.id, c.code, c.title, c.unit, c.level,
              u.full_name as lecturer_name,
              sc.semester, sc.session, sc.registered_at
       FROM student_courses sc
       JOIN courses c ON c.id = sc.course_id
       LEFT JOIN users u ON u.id = c.lecturer_id
       WHERE sc.student_id = $1
       ORDER BY c.code`,
      [studentId]
    );

    res.json({ courses: result.rows });
  } catch (err) {
    console.error('Get my courses error:', err.message);
    res.status(500).json({ error: 'Server error fetching registered courses' });
  }
});

// ============================================
// REGISTER FOR A COURSE (Student)
// ============================================
router.post('/register', authenticateToken, authorizeRoles(STUDENT), async (req, res) => {
  const { courseId, semester, session } = req.body;
  const studentId = req.user.userId;

  if (!courseId || !semester || !session) {
    return res.status(400).json({ error: 'courseId, semester and session are required' });
  }

  try {
    const courseResult = await pool.query(
      'SELECT * FROM courses WHERE id = $1',
      [courseId]
    );

    if (courseResult.rows.length === 0) {
      return res.status(404).json({ error: 'Course not found' });
    }

    const course = courseResult.rows[0];

    const studentResult = await pool.query(
      'SELECT department_id, level FROM users WHERE id = $1',
      [studentId]
    );

    const student = studentResult.rows[0];

    if (course.department_id !== student.department_id) {
      return res.status(403).json({ error: 'This course is not in your department' });
    }

    if (course.level !== student.level) {
      return res.status(403).json({ error: 'This course is not for your level' });
    }

    const existing = await pool.query(
      'SELECT id FROM student_courses WHERE student_id = $1 AND course_id = $2 AND semester = $3 AND session = $4',
      [studentId, courseId, semester, session]
    );

    if (existing.rows.length > 0) {
      return res.status(409).json({ error: 'You are already registered for this course' });
    }

    await pool.query(
      'INSERT INTO student_courses (student_id, course_id, semester, session) VALUES ($1, $2, $3, $4)',
      [studentId, courseId, semester, session]
    );

    res.status(201).json({
      message: 'Course registration successful',
      course: {
        code: course.code,
        title: course.title,
        unit: course.unit,
        level: course.level,
      },
    });
  } catch (err) {
    console.error('Register course error:', err.message);
    res.status(500).json({ error: 'Server error registering for course' });
  }
});

// ============================================
// ADD A COURSE
// ============================================
router.post('/', authenticateToken, authorizeRoles(HOD, SUPER_ADMIN, COURSE_REP, ASSISTANT_REP, COURSE_ADVISOR, LECTURER), async (req, res) => {
  const { code, title, unit, lecturerId } = req.body;
  let { departmentId, level, departmentIds, levels } = req.body;
  const roleId = req.user.roleId;

  if (!code || !title || !unit) {
    return res.status(400).json({ error: 'code, title and unit are required' });
  }

  try {
    // ---- LECTURER: multi-department x multi-level combo path ----
    if (roleId === LECTURER) {
      if (!Array.isArray(departmentIds) || departmentIds.length === 0) {
        return res.status(400).json({ error: 'departmentIds must be a non-empty array' });
      }
      if (!Array.isArray(levels) || levels.length === 0) {
        return res.status(400).json({ error: 'levels must be a non-empty array' });
      }

      const uniqueDepartmentIds = [...new Set(departmentIds)];
      const uniqueLevels = [...new Set(levels)];

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const createdCourses = [];

        for (const deptId of uniqueDepartmentIds) {
          for (const lvl of uniqueLevels) {
            const result = await client.query(
              `INSERT INTO courses (code, title, department_id, level, unit, lecturer_id)
               VALUES ($1, $2, $3, $4, $5, $6)
               RETURNING id, code, title, level, unit, department_id`,
              [code, title, deptId, lvl, unit, req.user.userId]
            );
            createdCourses.push(result.rows[0]);
          }
        }

        await client.query('COMMIT');

        res.status(201).json({
          message: `Course created successfully for ${createdCourses.length} department/level combination(s)`,
          courses: createdCourses,
        });
      } catch (err) {
        await client.query('ROLLBACK');

        if (err.code === '23505') {
          return res.status(409).json({
            error: 'One of these department/level combinations already has a course with this code. No courses were created — adjust your selection and try again.',
          });
        }
        throw err;
      } finally {
        client.release();
      }

      return;
    }

    // ---- Everyone else: single department/level path ----
    if (roleId === COURSE_REP || roleId === ASSISTANT_REP) {
      const repResult = await pool.query(
        'SELECT department_id, level FROM users WHERE id = $1',
        [req.user.userId]
      );
      if (repResult.rows.length === 0) {
        return res.status(404).json({ error: 'User not found' });
      }
      departmentId = repResult.rows[0].department_id;
      level = repResult.rows[0].level;
    } else if (roleId === COURSE_ADVISOR) {
      const advisorResult = await pool.query(
        'SELECT advisor_department_id, advisor_level FROM users WHERE id = $1',
        [req.user.userId]
      );
      if (advisorResult.rows.length === 0) {
        return res.status(404).json({ error: 'User not found' });
      }
      departmentId = advisorResult.rows[0].advisor_department_id;
      level = advisorResult.rows[0].advisor_level;

      if (!departmentId || !level) {
        return res.status(403).json({
          error: 'This advisor account has no department/level assigned yet. Contact an admin.',
        });
      }
    } else {
      // HOD/Super Admin path
      if (!departmentId || !level) {
        return res.status(400).json({ error: 'departmentId and level are required' });
      }
    }

    const result = await pool.query(
      `INSERT INTO courses (code, title, department_id, level, unit, lecturer_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, code, title, level, unit, department_id`,
      [code, title, departmentId, level, unit, lecturerId || null]
    );

    res.status(201).json({
      message: 'Course created successfully',
      course: result.rows[0],
    });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'A course with this code already exists for this department and level' });
    }
    console.error('Add course error:', err.message);
    res.status(500).json({ error: 'Server error creating course' });
  }
});

// ============================================
// GET COURSES FOR LECTURER
// ============================================
router.get('/my-teaching', authenticateToken, authorizeRoles(LECTURER), async (req, res) => {
  const lecturerId = req.user.userId;

  try {
    const result = await pool.query(
      `SELECT c.id, c.code, c.title, c.unit, c.level,
              d.name as department_name,
              COUNT(sc.id) as registered_students
       FROM courses c
       LEFT JOIN departments d ON d.id = c.department_id
       LEFT JOIN student_courses sc ON sc.course_id = c.id
       WHERE c.lecturer_id = $1
       GROUP BY c.id, d.name
       ORDER BY c.code`,
      [lecturerId]
    );

    res.json({ courses: result.rows });
  } catch (err) {
    console.error('Get teaching courses error:', err.message);
    res.status(500).json({ error: 'Server error fetching teaching courses' });
  }
});

// ============================================
// GET STUDENTS REGISTERED IN A COURSE
// ============================================
router.get('/:courseId/students', authenticateToken, authorizeRoles(LECTURER, HOD, SUPER_ADMIN, COURSE_REP, ASSISTANT_REP, COURSE_ADVISOR), async (req, res) => {
  const { courseId } = req.params;

  try {
    const result = await pool.query(
      `SELECT u.id, u.full_name, u.matric_number
       FROM student_courses sc
       JOIN users u ON u.id = sc.student_id
       WHERE sc.course_id = $1
       ORDER BY u.full_name`,
      [courseId]
    );

    res.json({ students: result.rows });
  } catch (err) {
    console.error('Get course students error:', err.message);
    res.status(500).json({ error: 'Server error fetching students' });
  }
});

// ============================================
// REASSIGN LECTURER FOR A COURSE
// ============================================
router.put('/:courseId/lecturer', authenticateToken, authorizeRoles(HOD, SUPER_ADMIN), async (req, res) => {
  const { courseId } = req.params;
  const { lecturerId } = req.body;

  if (!lecturerId) {
    return res.status(400).json({ error: 'lecturerId is required' });
  }

  try {
    const courseCheck = await pool.query('SELECT id FROM courses WHERE id = $1', [courseId]);
    if (courseCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Course not found' });
    }

    const lecturerCheck = await pool.query(
      'SELECT id, full_name, role_id FROM users WHERE id = $1',
      [lecturerId]
    );
    if (lecturerCheck.rows.length === 0) {
      return res.status(404).json({ error: 'That user does not exist' });
    }
    if (lecturerCheck.rows[0].role_id !== LECTURER) {
      return res.status(400).json({ error: 'That user is not registered as a Lecturer' });
    }

    const result = await pool.query(
      `UPDATE courses SET lecturer_id = $1 WHERE id = $2
       RETURNING id, code, title, level, department_id, lecturer_id`,
      [lecturerId, courseId]
    );

    res.json({
      message: `${lecturerCheck.rows[0].full_name} assigned to this course`,
      course: result.rows[0],
    });
  } catch (err) {
    console.error('Reassign lecturer error:', err.message);
    res.status(500).json({ error: 'Server error reassigning lecturer' });
  }
});

// ============================================
// DELETE A COURSE (Lecturer / Admin)
// ============================================
router.delete('/:courseId', authenticateToken, authorizeRoles(LECTURER, SUPER_ADMIN), async (req, res) => {
  const { courseId } = req.params;
  const userId = req.user.userId;
  const roleId = req.user.roleId;

  try {
    const courseResult = await pool.query('SELECT * FROM courses WHERE id = $1', [courseId]);
    if (courseResult.rows.length === 0) {
      return res.status(404).json({ error: 'Course not found' });
    }
    const course = courseResult.rows[0];

    if (roleId !== SUPER_ADMIN && course.lecturer_id !== userId) {
      return res.status(403).json({ error: 'You can only delete courses you created' });
    }

    await pool.query('DELETE FROM courses WHERE id = $1', [courseId]);

    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, $2, $3)`,
      [userId, 'DELETE_COURSE', JSON.stringify({ courseId, code: course.code })]
    );

    res.json({ message: 'Course deleted successfully', course });
  } catch (err) {
    console.error('Delete course error:', err.message);
    res.status(500).json({ error: 'Server error deleting course' });
  }
});
// ============================================
// UNREGISTER FROM A COURSE (Student / Rep / Ass-Rep)
// Removes the current user's own registration.
// ============================================
router.delete('/unregister/:courseId', authenticateToken, authorizeRoles(STUDENT, COURSE_REP, ASSISTANT_REP), async (req, res) => {
  const { courseId } = req.params;
  const userId = req.user.userId;

  try {
    const result = await pool.query(
      'DELETE FROM student_courses WHERE course_id = $1 AND student_id = $2 RETURNING id',
      [courseId, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'You are not registered for this course.' });
    }

    res.json({ message: 'Successfully unregistered from the course.' });
  } catch (err) {
    console.error('Unregister course error:', err.message);
    res.status(500).json({ error: 'Server error unregistering from course.' });
  }
});
module.exports = router;