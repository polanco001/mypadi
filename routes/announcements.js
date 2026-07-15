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
// CREATE ANNOUNCEMENT
// Lecturer, Course Rep, HOD, Super Admin
//
// For Course Rep / Assistant Rep, departmentId and level are looked up
// from their OWN account server-side and used no matter what the
// request body sends — same pattern as course creation — so a Rep can
// never broadcast outside their own class, whether by mistake or on
// purpose. Lecturer/HOD/Super Admin keep the existing behavior of
// specifying departmentId/level explicitly (or leaving both null for a
// school-wide announcement).
// ============================================
router.post('/', authenticateToken, authorizeRoles(LECTURER, COURSE_REP, ASSISTANT_REP, HOD, SUPER_ADMIN), async (req, res) => {
  const { title, body } = req.body;
  let { departmentId, level } = req.body;
  const createdBy = req.user.userId;
  const roleId = req.user.roleId;

  if (!title || !body) {
    return res.status(400).json({ error: 'title and body are required' });
  }

  try {
    if (roleId === COURSE_REP || roleId === ASSISTANT_REP) {
      const repResult = await pool.query(
        'SELECT department_id, level FROM users WHERE id = $1',
        [createdBy]
      );
      if (repResult.rows.length === 0) {
        return res.status(404).json({ error: 'User not found' });
      }
      departmentId = repResult.rows[0].department_id;
      level = repResult.rows[0].level;

      if (!departmentId || !level) {
        return res.status(403).json({
          error: 'Your account has no department/level assigned yet. Contact an admin.',
        });
      }
    }

    const result = await pool.query(
      `INSERT INTO announcements (created_by, department_id, level, title, body)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, title, body, department_id, level, created_at`,
      [createdBy, departmentId || null, level || null, title, body]
    );

    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, $2, $3)`,
      [createdBy, 'CREATE_ANNOUNCEMENT', JSON.stringify({ title, departmentId, level })]
    );

    res.status(201).json({
      message: 'Announcement created successfully',
      announcement: result.rows[0],
    });
  } catch (err) {
    console.error('Create announcement error:', err.message);
    res.status(500).json({ error: 'Server error creating announcement' });
  }
});

// ============================================
// GET ANNOUNCEMENTS FOR STUDENT
// Shows announcements for their dept and level
// ============================================
router.get('/my-announcements', authenticateToken, async (req, res) => {
  const userId = req.user.userId;

  try {
    // Get student's department and level
    const userResult = await pool.query(
      'SELECT department_id, level FROM users WHERE id = $1',
      [userId]
    );

    const user = userResult.rows[0];

    const result = await pool.query(
      `SELECT a.id, a.title, a.body, a.level, a.created_at,
              a.created_by,
              u.full_name as created_by_name,
              d.name as department_name
       FROM announcements a
       JOIN users u ON u.id = a.created_by
       LEFT JOIN departments d ON d.id = a.department_id
       WHERE 
         a.department_id IS NULL
         OR a.department_id = $1
         AND (a.level IS NULL OR a.level = $2)
       ORDER BY a.created_at DESC`,
      [user.department_id, user.level]
    );

    res.json({ announcements: result.rows });
  } catch (err) {
    console.error('Get announcements error:', err.message);
    res.status(500).json({ error: 'Server error fetching announcements' });
  }
});

// ============================================
// GET ALL ANNOUNCEMENTS (HOD/Admin)
// ============================================
router.get('/', authenticateToken, authorizeRoles(HOD, SUPER_ADMIN, LECTURER), async (req, res) => {
  const { departmentId, level } = req.query;

  try {
    const result = await pool.query(
      `SELECT a.id, a.title, a.body, a.level, a.created_at,
              u.full_name as created_by_name,
              d.name as department_name
       FROM announcements a
       JOIN users u ON u.id = a.created_by
       LEFT JOIN departments d ON d.id = a.department_id
       WHERE ($1::int IS NULL OR a.department_id = $1)
         AND ($2::text IS NULL OR a.level = $2)
       ORDER BY a.created_at DESC`,
      [departmentId || null, level || null]
    );

    res.json({ announcements: result.rows });
  } catch (err) {
    console.error('Get all announcements error:', err.message);
    res.status(500).json({ error: 'Server error fetching announcements' });
  }
});

// ============================================
// EDIT ANNOUNCEMENT
// ============================================
router.put('/:announcementId', authenticateToken, authorizeRoles(LECTURER, COURSE_REP, ASSISTANT_REP, HOD, SUPER_ADMIN), async (req, res) => {
  const { announcementId } = req.params;
  const { title, body } = req.body;
  const userId = req.user.userId;

  if (!title || !body) {
    return res.status(400).json({ error: 'title and body are required' });
  }

  try {
    const result = await pool.query(
      `UPDATE announcements 
       SET title = $1, body = $2
       WHERE id = $3 AND created_by = $4
       RETURNING id, title, body, created_at`,
      [title, body, announcementId, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Announcement not found or you did not create it' });
    }

    res.json({
      message: 'Announcement updated successfully',
      announcement: result.rows[0],
    });
  } catch (err) {
    console.error('Edit announcement error:', err.message);
    res.status(500).json({ error: 'Server error updating announcement' });
  }
});

// ============================================
// DELETE ANNOUNCEMENT
// Left exactly as it was: Lecturer, Course Rep, HOD, Super Admin.
// Assistant Rep intentionally NOT included, per your decision — an
// Assistant Rep can post and edit, but not delete.
// ============================================
router.delete('/:announcementId', authenticateToken, authorizeRoles(LECTURER, COURSE_REP, HOD, SUPER_ADMIN), async (req, res) => {
  const { announcementId } = req.params;
  const userId = req.user.userId;
  const roleId = req.user.roleId;

  try {
    // HOD and Super Admin can delete any announcement
    // Others can only delete their own
    let result;
    if (roleId === HOD || roleId === SUPER_ADMIN) {
      result = await pool.query(
        'DELETE FROM announcements WHERE id = $1 RETURNING id',
        [announcementId]
      );
    } else {
      result = await pool.query(
        'DELETE FROM announcements WHERE id = $1 AND created_by = $2 RETURNING id',
        [announcementId, userId]
      );
    }

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Announcement not found or you did not create it' });
    }

    res.json({ message: 'Announcement deleted successfully' });
  } catch (err) {
    console.error('Delete announcement error:', err.message);
    res.status(500).json({ error: 'Server error deleting announcement' });
  }
});

module.exports = router;