const express = require('express');
const pool = require('../db');
const { authenticateToken } = require('../middleware/auth');

const router = express.Router();

// ============================================
// GET OWN PROFILE
// Any authenticated user — Student, Rep, Lecturer, HOD, Advisor, Admin.
// ============================================
router.get('/me', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.full_name, u.matric_number, u.email, u.phone, u.role_id,
              u.faculty_id, u.department_id, u.level, u.profile_photo_url,
              u.advisor_department_id, u.advisor_level, u.created_at,
              d.name AS department_name,
              f.name AS faculty_name
       FROM users u
       LEFT JOIN departments d ON d.id = u.department_id
       LEFT JOIN faculties f ON f.id = u.faculty_id
       WHERE u.id = $1`,
      [req.user.userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json({ user: result.rows[0] });
  } catch (err) {
    console.error('Get own profile error:', err.message);
    res.status(500).json({ error: 'Server error fetching profile' });
  }
});

// ============================================
// UPDATE OWN PROFILE
// ============================================
router.put('/me', authenticateToken, async (req, res) => {
  const { fullName, phone, email } = req.body;
  const userId = req.user.userId;

  if (!fullName && !phone && !email) {
    return res.status(400).json({ error: 'Provide at least one field to update' });
  }

  try {
    if (email) {
      const existing = await pool.query(
        'SELECT id FROM users WHERE email = $1 AND id != $2',
        [email, userId]
      );
      if (existing.rows.length > 0) {
        return res.status(409).json({ error: 'That email is already in use' });
      }
    }

    const result = await pool.query(
      `UPDATE users
       SET full_name = COALESCE($1, full_name),
           phone = COALESCE($2, phone),
           email = COALESCE($3, email),
           updated_at = NOW()
       WHERE id = $4
       RETURNING id, full_name, matric_number, email, phone, role_id`,
      [fullName, phone, email, userId]
    );

    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, $2, $3)`,
      [userId, 'SELF_EDIT_PROFILE', JSON.stringify({ fullName, phone, email })]
    );

    res.json({ message: 'Profile updated successfully', user: result.rows[0] });
  } catch (err) {
    console.error('Self edit profile error:', err.message);
    res.status(500).json({ error: 'Server error updating profile' });
  }
});

module.exports = router;