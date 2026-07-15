const express = require('express');
const pool = require('../db');

const router = express.Router();

// ============================================
// GET ALL DEPARTMENTS WITH FACULTY INFO
// (static route – must come before :facultyId)
// ============================================
router.get('/all-departments', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT d.id, d.name, d.faculty_id, f.name AS faculty_name
       FROM departments d
       JOIN faculties f ON f.id = d.faculty_id
       ORDER BY f.name, d.name`
    );
    res.json(result.rows);
  } catch (err) {
    console.error('Get all departments error:', err.message);
    res.status(500).json({ error: 'Server error fetching departments' });
  }
});

// Get all faculties
router.get('/', async (req, res) => {
  try {
    const result = await pool.query('SELECT id, name FROM faculties ORDER BY name');
    res.json(result.rows);
  } catch (err) {
    console.error('Get faculties error:', err.message);
    res.status(500).json({ error: 'Server error fetching faculties' });
  }
});

// Get departments for a specific faculty
router.get('/:facultyId/departments', async (req, res) => {
  const { facultyId } = req.params;

  try {
    const result = await pool.query(
      'SELECT id, name FROM departments WHERE faculty_id = $1 ORDER BY name',
      [facultyId]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('Get departments error:', err.message);
    res.status(500).json({ error: 'Server error fetching departments' });
  }
});

module.exports = router;