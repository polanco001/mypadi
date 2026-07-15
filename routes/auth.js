const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { body, validationResult } = require('express-validator');
const pool = require('../db');
const { sendVerificationEmail, sendPasswordResetEmail } = require('../utils/email');

const router = express.Router();

function generateCode() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

// ============================================
// VERIFY ACCESS CODE (pre‑registration)
// ============================================
router.post(
  '/verify-access-code',
  [body('code').trim().notEmpty().withMessage('Access code is required')],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { code } = req.body;
    try {
      const result = await pool.query(
        'SELECT id, role_id, department_id, level FROM access_codes WHERE code = $1 AND is_used = FALSE',
        [code]
      );
      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Invalid or already used access code' });
      }
      const row = result.rows[0];
      res.json({
        valid: true,
        roleId: row.role_id,
        departmentId: row.department_id,
        level: row.level,
      });
    } catch (err) {
      console.error('Verify access code error:', err.message);
      res.status(500).json({ error: 'Server error verifying access code' });
    }
  }
);

// ============================================
// REGISTER
// ============================================
router.post(
  '/register',
  [
    body('fullName').trim().notEmpty().withMessage('Full name is required'),
    body('email').isEmail().withMessage('Valid email is required'),
    body('password').isLength({ min: 6 }).withMessage('Password must be at least 6 characters'),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const {
      fullName,
      matricNumber,
      email,
      phone,
      facultyId,
      departmentId,
      level,
      accessCode,
      password,
    } = req.body;

    try {
      // Email uniqueness
      const existingEmail = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
      if (existingEmail.rows.length > 0) {
        return res.status(409).json({ error: 'Email already registered' });
      }

      // Resolve role and access code
      let roleId = 1;
      let accessCodeRow = null;
      let advisorDepartmentId = null;
      let advisorLevel = null;

      if (accessCode) {
        const codeResult = await pool.query(
          'SELECT * FROM access_codes WHERE code = $1 AND is_used = FALSE',
          [accessCode]
        );
        if (codeResult.rows.length === 0) {
          return res.status(400).json({ error: 'Invalid or already used access code' });
        }
        accessCodeRow = codeResult.rows[0];
        roleId = accessCodeRow.role_id;

        // Advisor (7) must have department & level in the code
        if (roleId === 7) {
          if (!accessCodeRow.department_id || !accessCodeRow.level) {
            return res.status(400).json({
              error: 'This Course Advisor access code is missing a department or level. Contact an admin.',
            });
          }
          advisorDepartmentId = accessCodeRow.department_id;
          advisorLevel = accessCodeRow.level;
        }

        // HOD (5) must have department in the code — NOT level, since an
        // HOD oversees every level in their department, not just one.
        if (roleId === 5) {
          if (!accessCodeRow.department_id) {
            return res.status(400).json({
              error: 'This HOD access code is missing a department. Contact an admin.',
            });
          }
        }
      }

      // ---- Staff scoping lock (compute final values) ----
      let finalDepartmentId = departmentId || null;
      let finalLevel = level || null;
      let finalFacultyId = facultyId || null;

      if (accessCodeRow && [2, 3, 5, 7].includes(roleId)) {
        // Lock department from the code
        if (accessCodeRow.department_id) {
          finalDepartmentId = accessCodeRow.department_id;
          const deptFaculty = await pool.query(
            'SELECT faculty_id FROM departments WHERE id = $1',
            [accessCodeRow.department_id]
          );
          if (deptFaculty.rows.length > 0) {
            finalFacultyId = deptFaculty.rows[0].faculty_id;
          }
        }
        // Lock level from the code for Rep/Ass‑Rep/Advisor only.
        if ([2, 3, 7].includes(roleId) && accessCodeRow.level) {
          finalLevel = accessCodeRow.level;
        }
      }

      // For HOD specifically, force level to null
      if (roleId === 5) {
        finalLevel = null;
      }

      // ---- Required‑field checks against final values ----
      if ([1, 2, 3].includes(roleId)) {
        if (!matricNumber || !matricNumber.trim()) {
          return res.status(400).json({ error: 'Matric number is required' });
        }
        if (!phone || !phone.trim()) {
          return res.status(400).json({ error: 'Phone number is required' });
        }
        if (!finalFacultyId || !finalDepartmentId || !finalLevel) {
          return res.status(400).json({ error: 'Faculty, department and level are required' });
        }
      }

      if (roleId === 5) {
        if (!phone || !phone.trim()) {
          return res.status(400).json({ error: 'Phone number is required' });
        }
        if (!finalFacultyId || !finalDepartmentId) {
          return res.status(400).json({ error: 'Faculty and department are required' });
        }
      }

      if (roleId === 7) {
        if (!phone || !phone.trim()) {
          return res.status(400).json({ error: 'Phone number is required' });
        }
        if (!finalFacultyId || !finalDepartmentId || !finalLevel) {
          return res.status(400).json({ error: 'Faculty, department and level are required' });
        }
      }

      if (roleId === 4) {
        if (!phone || !phone.trim()) {
          return res.status(400).json({ error: 'Phone number is required' });
        }
      }

      // Matric uniqueness (only when present)
      if (matricNumber) {
        const existingMatric = await pool.query(
          'SELECT id FROM users WHERE matric_number = $1',
          [matricNumber]
        );
        if (existingMatric.rows.length > 0) {
          return res.status(409).json({ error: 'Matric number already registered' });
        }
      }

      // Hash password and insert
      const passwordHash = await bcrypt.hash(password, 12);

      const newUser = await pool.query(
        `INSERT INTO users 
          (full_name, matric_number, email, phone, faculty_id, department_id, level, role_id, password_hash,
           advisor_department_id, advisor_level)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id, full_name, matric_number, email, role_id`,
        [
          fullName,
          matricNumber || null,
          email,
          phone || null,
          finalFacultyId,
          finalDepartmentId,
          finalLevel,
          roleId,
          passwordHash,
          advisorDepartmentId,
          advisorLevel,
        ]
      );

      const userId = newUser.rows[0].id;

      // Mark access code as used
      if (accessCodeRow) {
        await pool.query(
          'UPDATE access_codes SET is_used = TRUE, used_by = $1 WHERE id = $2',
          [userId, accessCodeRow.id]
        );
      }

      // Send verification code
      const code = generateCode();
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
      await pool.query(
        'INSERT INTO verification_codes (user_id, code, expires_at) VALUES ($1, $2, $3)',
        [userId, code, expiresAt]
      );

      try {
        await sendVerificationEmail(email, fullName, code);
      } catch (emailErr) {
        console.error('Send verification email error:', emailErr.message);
        return res.status(201).json({
          message: 'Account created, but the verification email could not be sent. Use "Resend code" to try again.',
          user: newUser.rows[0],
          emailSent: false,
        });
      }

      res.status(201).json({
        message: 'Registration successful. Check your email for a verification code.',
        user: newUser.rows[0],
        emailSent: true,
      });
    } catch (err) {
      console.error('Registration error:', err.message);
      res.status(500).json({ error: 'Server error during registration' });
    }
  }
);

// ============================================
// VERIFY EMAIL
// ============================================
router.post(
  '/verify-email',
  [
    body('userId').isInt().withMessage('userId is required'),
    body('code').trim().isLength({ min: 6, max: 6 }).withMessage('A 6-digit code is required'),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { userId, code } = req.body;
    try {
      const codeResult = await pool.query(
        `SELECT * FROM verification_codes
         WHERE user_id = $1 AND code = $2 AND used = FALSE
         ORDER BY created_at DESC LIMIT 1`,
        [userId, code]
      );
      if (codeResult.rows.length === 0) {
        return res.status(400).json({ error: 'Invalid verification code' });
      }
      const codeRow = codeResult.rows[0];
      if (new Date() > new Date(codeRow.expires_at)) {
        return res.status(400).json({ error: 'This code has expired. Request a new one.' });
      }

      await pool.query('UPDATE verification_codes SET used = TRUE WHERE id = $1', [codeRow.id]);

      const userResult = await pool.query(
        `UPDATE users SET is_verified = TRUE WHERE id = $1
         RETURNING id, full_name, matric_number, email, role_id`,
        [userId]
      );
      if (userResult.rows.length === 0) {
        return res.status(404).json({ error: 'User not found' });
      }

      const user = userResult.rows[0];
      const token = jwt.sign(
        { userId: user.id, roleId: user.role_id },
        process.env.JWT_SECRET,
        { expiresIn: '7d' }
      );

      res.json({
        message: 'Email verified successfully',
        user: {
          id: user.id,
          fullName: user.full_name,
          matricNumber: user.matric_number,
          email: user.email,
          roleId: user.role_id,
        },
        token,
      });
    } catch (err) {
      console.error('Verify email error:', err.message);
      res.status(500).json({ error: 'Server error verifying email' });
    }
  }
);

// ============================================
// RESEND VERIFICATION CODE
// ============================================
router.post(
  '/resend-code',
  [body('userId').isInt().withMessage('userId is required')],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { userId } = req.body;
    try {
      const userResult = await pool.query(
        'SELECT id, full_name, email, is_verified FROM users WHERE id = $1',
        [userId]
      );
      if (userResult.rows.length === 0) {
        return res.status(404).json({ error: 'User not found' });
      }
      const user = userResult.rows[0];
      if (user.is_verified) {
        return res.status(400).json({ error: 'This account is already verified' });
      }

      const code = generateCode();
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
      await pool.query(
        'INSERT INTO verification_codes (user_id, code, expires_at) VALUES ($1, $2, $3)',
        [userId, code, expiresAt]
      );
      await sendVerificationEmail(user.email, user.full_name, code);
      res.json({ message: 'A new verification code has been sent to your email' });
    } catch (err) {
      console.error('Resend code error:', err.message);
      res.status(500).json({ error: 'Server error resending code' });
    }
  }
);

// ============================================
// LOGIN
// ============================================
router.post(
  '/login',
  [
    body('identifier').trim().notEmpty().withMessage('Matric number or email is required'),
    body('password').notEmpty().withMessage('Password is required'),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { identifier, password } = req.body;
    try {
      const userResult = await pool.query(
        'SELECT * FROM users WHERE email = $1 OR matric_number = $1',
        [identifier]
      );
      if (userResult.rows.length === 0) {
        return res.status(401).json({ error: 'Invalid credentials' });
      }
      const user = userResult.rows[0];

      const passwordMatches = await bcrypt.compare(password, user.password_hash);
      if (!passwordMatches) {
        return res.status(401).json({ error: 'Invalid credentials' });
      }

      if (!user.is_active) {
        return res.status(403).json({ error: 'Account is deactivated' });
      }
      if (!user.is_verified) {
        return res.status(403).json({
          error: 'Please verify your email before logging in.',
          needsVerification: true,
          userId: user.id,
        });
      }

      const token = jwt.sign(
        { userId: user.id, roleId: user.role_id },
        process.env.JWT_SECRET,
        { expiresIn: '7d' }
      );

      res.json({
        message: 'Login successful',
        user: {
          id: user.id,
          fullName: user.full_name,
          matricNumber: user.matric_number,
          email: user.email,
          roleId: user.role_id,
        },
        token,
      });
    } catch (err) {
      console.error('Login error:', err.message);
      res.status(500).json({ error: 'Server error during login' });
    }
  }
);

// ============================================
// FORGOT PASSWORD
// ============================================
router.post(
  '/forgot-password',
  [body('email').isEmail().withMessage('A valid email is required')],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { email } = req.body;
    try {
      const userResult = await pool.query(
        'SELECT id, full_name, email FROM users WHERE email = $1',
        [email]
      );
      if (userResult.rows.length === 0) {
        return res.json({
          message: 'If an account exists with that email, a reset code has been sent.',
        });
      }

      const user = userResult.rows[0];
      const code = generateCode();
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
      await pool.query(
        'INSERT INTO password_resets (user_id, code, expires_at) VALUES ($1, $2, $3)',
        [user.id, code, expiresAt]
      );
      await sendPasswordResetEmail(user.email, user.full_name, code);

      res.json({
        message: 'If an account exists with that email, a reset code has been sent.',
        userId: user.id,
      });
    } catch (err) {
      console.error('Forgot password error:', err.message);
      res.status(500).json({ error: 'Server error processing request' });
    }
  }
);

// ============================================
// RESET PASSWORD
// ============================================
router.post(
  '/reset-password',
  [
    body('userId').isInt().withMessage('userId is required'),
    body('code').trim().isLength({ min: 6, max: 6 }).withMessage('A 6-digit code is required'),
    body('newPassword').isLength({ min: 6 }).withMessage('Password must be at least 6 characters'),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { userId, code, newPassword } = req.body;
    try {
      const codeResult = await pool.query(
        `SELECT * FROM password_resets
         WHERE user_id = $1 AND code = $2 AND used = FALSE
         ORDER BY created_at DESC LIMIT 1`,
        [userId, code]
      );
      if (codeResult.rows.length === 0) {
        return res.status(400).json({ error: 'Invalid reset code' });
      }
      const codeRow = codeResult.rows[0];
      if (new Date() > new Date(codeRow.expires_at)) {
        return res.status(400).json({ error: 'This code has expired. Request a new one.' });
      }

      await pool.query('UPDATE password_resets SET used = TRUE WHERE id = $1', [codeRow.id]);
      const passwordHash = await bcrypt.hash(newPassword, 12);
      await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [passwordHash, userId]);

      res.json({ message: 'Password reset successfully. You can now log in with your new password.' });
    } catch (err) {
      console.error('Reset password error:', err.message);
      res.status(500).json({ error: 'Server error resetting password' });
    }
  }
);

module.exports = router;