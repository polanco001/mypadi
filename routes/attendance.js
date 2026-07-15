const express = require('express');
const pool = require('../db');
const { authenticateToken, authorizeRoles } = require('../middleware/auth');
const crypto = require('crypto');

const router = express.Router();

// Role IDs
const STUDENT = 1;
const COURSE_REP = 2;
const ASSISTANT_REP = 3;
const LECTURER = 4;
const HOD = 5;

// ============================================
// START ATTENDANCE SESSION
// Only Lecturer, Course Rep, or Assistant Rep
// ============================================
router.post('/start', authenticateToken, authorizeRoles(LECTURER, COURSE_REP, ASSISTANT_REP), async (req, res) => {
  const { courseId, mode, spotCheckPercentage, durationMinutes } = req.body;
  const startedBy = req.user.userId;
  const startedByRole = req.user.roleId;

  if (!courseId || !mode || !durationMinutes) {
    return res.status(400).json({ error: 'courseId, mode and durationMinutes are required' });
  }

  if (mode === 'spot_check' && !spotCheckPercentage) {
    return res.status(400).json({ error: 'spotCheckPercentage is required for spot check mode' });
  }

  if (!['full_scan', 'spot_check'].includes(mode)) {
    return res.status(400).json({ error: 'mode must be full_scan or spot_check' });
  }

  try {
    // Check no active session already exists for this course.
    // This is also what gives us the per-course lock between Rep and
    // Assistant Rep for free — if one of them already started a session
    // for this course, the other gets rejected here. A session for a
    // DIFFERENT course is unaffected.
    const existing = await pool.query(
      'SELECT id FROM attendance_sessions WHERE course_id = $1 AND is_active = TRUE',
      [courseId]
    );

    if (existing.rows.length > 0) {
      return res.status(409).json({ error: 'An active attendance session already exists for this course' });
    }

    // Generate 8 digit session code
    const sessionCode = Math.floor(10000000 + Math.random() * 90000000).toString();

    // Create session
    const session = await pool.query(
      `INSERT INTO attendance_sessions 
        (course_id, started_by, session_code, mode, spot_check_percentage, duration_minutes)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, session_code, mode, duration_minutes, started_at`,
      [courseId, startedBy, sessionCode, mode, spotCheckPercentage || null, durationMinutes]
    );

    const sessionId = session.rows[0].id;

    // NEW: if a Course Rep or Assistant Rep started this session, they are
    // automatically marked present immediately — they do not go through
    // the code-entry/QR flow for their own attendance at all. Lecturers
    // don't get an attendance record here since they aren't students
    // being tracked.
    let autoMarkedPresent = false;
    if (startedByRole === COURSE_REP || startedByRole === ASSISTANT_REP) {
      await pool.query(
        `INSERT INTO attendance_records
          (session_id, student_id, status, scanned_by, scanned_at)
         VALUES ($1, $2, 'present', $2, NOW())`,
        [sessionId, startedBy]
      );
      autoMarkedPresent = true;
    }

    // Log this action
    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, $2, $3)`,
      [startedBy, 'START_ATTENDANCE', JSON.stringify({ courseId, sessionId, autoMarkedPresent })]
    );

    // Auto-end session after duration expires
    const expiryMs = durationMinutes * 60 * 1000;
    setTimeout(async () => {
      try {
        // Mark session as ended
        await pool.query(
          'UPDATE attendance_sessions SET is_active = FALSE, ended_at = NOW() WHERE id = $1 AND is_active = TRUE',
          [sessionId]
        );
        // Mark any pending records as absent
        await pool.query(
          `UPDATE attendance_records SET status = 'absent' WHERE session_id = $1 AND status = 'pending_scan'`,
          [sessionId]
        );
        console.log(`Session ${sessionId} auto-ended after ${durationMinutes} minutes`);
      } catch (err) {
        console.error('Auto-end session error:', err.message);
      }
    }, expiryMs);

    res.status(201).json({
      message: 'Attendance session started',
      session: session.rows[0],
      autoMarkedPresent,
    });
  } catch (err) {
    console.error('Start attendance error:', err.message);
    res.status(500).json({ error: 'Server error starting attendance session' });
  }
});

// ============================================
// SUBMIT ATTENDANCE (Student enters code)
// ============================================
router.post('/submit', authenticateToken, authorizeRoles(STUDENT), async (req, res) => {
  const { sessionCode, deviceFingerprint } = req.body;
  const studentId = req.user.userId;

  if (!sessionCode || !deviceFingerprint) {
    return res.status(400).json({ error: 'sessionCode and deviceFingerprint are required' });
  }

  try {
    // Find active session with this code
    const sessionResult = await pool.query(
      'SELECT * FROM attendance_sessions WHERE session_code = $1 AND is_active = TRUE',
      [sessionCode]
    );

    if (sessionResult.rows.length === 0) {
      return res.status(404).json({ error: 'Invalid or expired session code' });
    }

    const session = sessionResult.rows[0];

    // Check session hasn't exceeded its duration
    const sessionAgeMinutes = (Date.now() - new Date(session.started_at).getTime()) / 1000 / 60;
    if (sessionAgeMinutes > session.duration_minutes) {
      await pool.query(
        'UPDATE attendance_sessions SET is_active = FALSE, ended_at = NOW() WHERE id = $1',
        [session.id]
      );
      return res.status(410).json({ error: 'Attendance session has expired' });
    }

    // Check student is registered for this course
    const enrollment = await pool.query(
      'SELECT id FROM student_courses WHERE student_id = $1 AND course_id = $2',
      [studentId, session.course_id]
    );

    if (enrollment.rows.length === 0) {
      return res.status(403).json({ error: 'You are not registered for this course' });
    }

    // Check student hasn't already submitted
    const existingRecord = await pool.query(
      'SELECT id, status FROM attendance_records WHERE session_id = $1 AND student_id = $2',
      [session.id, studentId]
    );

    if (existingRecord.rows.length > 0) {
      if (existingRecord.rows[0].status === 'present') {
        return res.status(409).json({ error: 'Your attendance has already been confirmed' });
      }
      return res.status(409).json({ error: 'You have already submitted attendance for this session' });
    }

    // Check device fingerprint matches registered device
    const userResult = await pool.query(
      'SELECT device_fingerprint FROM users WHERE id = $1',
      [studentId]
    );

    const user = userResult.rows[0];

    if (user.device_fingerprint && user.device_fingerprint !== deviceFingerprint) {
      return res.status(403).json({
        error: 'Device not recognized. Please contact your course advisor to authorize this device.',
      });
    }

    // If no device registered yet, register this one
    if (!user.device_fingerprint) {
      await pool.query(
        'UPDATE users SET device_fingerprint = $1 WHERE id = $2',
        [deviceFingerprint, studentId]
      );
    }

    // Generate unique QR token
    const qrToken = crypto.randomUUID();

    // QR expires in 30 seconds
    const qrExpiresAt = new Date(Date.now() + 30 * 1000);

    // Record attendance as pending scan
    const record = await pool.query(
      `INSERT INTO attendance_records 
        (session_id, student_id, status, device_fingerprint, qr_token, qr_expires_at)
       VALUES ($1, $2, 'pending_scan', $3, $4, $5)
       RETURNING id`,
      [session.id, studentId, deviceFingerprint, qrToken, qrExpiresAt]
    );

    res.status(201).json({
      message: 'Code verified. Show your QR code to the Course Rep or Lecturer.',
      qrToken,
      recordId: record.rows[0].id,
      sessionId: session.id,
      expiresAt: qrExpiresAt,
      expiresIn: 30,
    });
  } catch (err) {
    console.error('Submit attendance error:', err.message);
    res.status(500).json({ error: 'Server error submitting attendance' });
  }
});

// ============================================
// SCAN QR (Rep or Lecturer confirms attendance)
// ============================================
router.post('/scan', authenticateToken, authorizeRoles(LECTURER, COURSE_REP, ASSISTANT_REP), async (req, res) => {
  const { recordId, studentId, sessionId } = req.body;
  const scannedBy = req.user.userId;

  if (!recordId || !studentId || !sessionId) {
    return res.status(400).json({ error: 'recordId, studentId and sessionId are required' });
  }

  try {
    const recordResult = await pool.query(
      `SELECT ar.*, u.full_name, u.matric_number, u.profile_photo_url
       FROM attendance_records ar
       JOIN users u ON u.id = ar.student_id
       WHERE ar.id = $1 AND ar.student_id = $2 AND ar.session_id = $3`,
      [recordId, studentId, sessionId]
    );

    if (recordResult.rows.length === 0) {
      return res.status(404).json({ error: 'Attendance record not found' });
    }

    const record = recordResult.rows[0];

    // Check QR has not expired
    if (new Date() > new Date(record.qr_expires_at)) {
      return res.status(410).json({
        error: 'QR code has expired. Ask the student to generate a new one.',
      });
    }

    if (record.status === 'present') {
      return res.status(409).json({ error: 'Attendance already confirmed for this student' });
    }

    // Confirm attendance
    await pool.query(
      `UPDATE attendance_records 
       SET status = 'present', scanned_by = $1, scanned_at = NOW()
       WHERE id = $2`,
      [scannedBy, recordId]
    );

    // Log scan
    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, $2, $3)`,
      [scannedBy, 'SCAN_QR', JSON.stringify({ recordId, studentId, sessionId })]
    );

    res.json({
      message: 'Attendance confirmed',
      student: {
        fullName: record.full_name,
        matricNumber: record.matric_number,
        photoUrl: record.profile_photo_url,
      },
    });
  } catch (err) {
    console.error('Scan QR error:', err.message);
    res.status(500).json({ error: 'Server error confirming attendance' });
  }
});

// ============================================
// MANUAL QR TOKEN ENTRY
// Rep types token when camera fails
// ============================================
router.post('/manual-entry', authenticateToken, authorizeRoles(LECTURER, COURSE_REP, ASSISTANT_REP), async (req, res) => {
  const { qrToken } = req.body;
  const scannedBy = req.user.userId;

  if (!qrToken) {
    return res.status(400).json({ error: 'QR token is required' });
  }

  try {
    const recordResult = await pool.query(
      `SELECT ar.*, u.full_name, u.matric_number, u.profile_photo_url
       FROM attendance_records ar
       JOIN users u ON u.id = ar.student_id
       WHERE ar.qr_token = $1`,
      [qrToken]
    );

    if (recordResult.rows.length === 0) {
      return res.status(404).json({ error: 'Invalid QR token. No matching attendance record found.' });
    }

    const record = recordResult.rows[0];

    // Check QR has not expired
    if (new Date() > new Date(record.qr_expires_at)) {
      return res.status(410).json({
        error: 'QR code has expired. Ask the student to generate a new one.',
      });
    }

    if (record.status === 'present') {
      return res.status(409).json({ error: 'Attendance already confirmed for this student.' });
    }

    // Verify session is still active
    const sessionResult = await pool.query(
      'SELECT is_active FROM attendance_sessions WHERE id = $1',
      [record.session_id]
    );

    if (!sessionResult.rows[0].is_active) {
      return res.status(410).json({ error: 'This attendance session has already ended.' });
    }

    // Confirm attendance
    await pool.query(
      `UPDATE attendance_records 
       SET status = 'present', scanned_by = $1, scanned_at = NOW()
       WHERE id = $2`,
      [scannedBy, record.id]
    );

    // Log it
    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, $2, $3)`,
      [scannedBy, 'MANUAL_TOKEN_ENTRY', JSON.stringify({
        recordId: record.id,
        studentId: record.student_id,
        sessionId: record.session_id,
      })]
    );

    res.json({
      message: 'Attendance confirmed via manual token entry',
      student: {
        fullName: record.full_name,
        matricNumber: record.matric_number,
        photoUrl: record.profile_photo_url,
      },
    });
  } catch (err) {
    console.error('Manual entry error:', err.message);
    res.status(500).json({ error: 'Server error processing manual token entry' });
  }
});

// ============================================
// END SESSION MANUALLY
// ============================================
router.post('/end/:sessionId', authenticateToken, authorizeRoles(LECTURER, COURSE_REP, ASSISTANT_REP), async (req, res) => {
  const { sessionId } = req.params;
  const endedBy = req.user.userId;

  try {
    const result = await pool.query(
      `UPDATE attendance_sessions 
       SET is_active = FALSE, ended_at = NOW()
       WHERE id = $1 AND is_active = TRUE
       RETURNING id`,
      [sessionId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Session not found or already ended' });
    }

    // Mark any pending records as absent
    await pool.query(
      `UPDATE attendance_records SET status = 'absent' 
       WHERE session_id = $1 AND status = 'pending_scan'`,
      [sessionId]
    );

    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, $2, $3)`,
      [endedBy, 'END_ATTENDANCE', JSON.stringify({ sessionId })]
    );

    res.json({ message: 'Attendance session ended successfully' });
  } catch (err) {
    console.error('End session error:', err.message);
    res.status(500).json({ error: 'Server error ending session' });
  }
});

// ============================================
// GET SESSION RECORDS
// ============================================
router.get('/session/:sessionId', authenticateToken, authorizeRoles(LECTURER, COURSE_REP, ASSISTANT_REP, HOD), async (req, res) => {
  const { sessionId } = req.params;

  try {
    const records = await pool.query(
      `SELECT ar.id, ar.status, ar.scanned_at, ar.is_manual_override,
              ar.override_reason, ar.qr_expires_at,
              u.full_name, u.matric_number, u.profile_photo_url
       FROM attendance_records ar
       JOIN users u ON u.id = ar.student_id
       WHERE ar.session_id = $1
       ORDER BY ar.scanned_at DESC NULLS LAST`,
      [sessionId]
    );

    const session = await pool.query(
      'SELECT * FROM attendance_sessions WHERE id = $1',
      [sessionId]
    );

    if (session.rows.length === 0) {
      return res.status(404).json({ error: 'Session not found' });
    }

    res.json({
      session: session.rows[0],
      records: records.rows,
      summary: {
        totalPresent: records.rows.filter(r => r.status === 'present').length,
        totalAbsent: records.rows.filter(r => r.status === 'absent').length,
        totalPending: records.rows.filter(r => r.status === 'pending_scan').length,
        manualOverrides: records.rows.filter(r => r.is_manual_override).length,
      },
    });
  } catch (err) {
    console.error('Get session records error:', err.message);
    res.status(500).json({ error: 'Server error fetching attendance records' });
  }
});

// ============================================
// MANUAL OVERRIDE
// For students with no data or GPS failure
// ============================================
router.post('/override', authenticateToken, authorizeRoles(LECTURER, COURSE_REP, ASSISTANT_REP), async (req, res) => {
  const { studentId, sessionId, reason } = req.body;
  const overriddenBy = req.user.userId;

  if (!studentId || !sessionId || !reason) {
    return res.status(400).json({ error: 'studentId, sessionId and reason are required' });
  }

  try {
    const existing = await pool.query(
      'SELECT id, status FROM attendance_records WHERE session_id = $1 AND student_id = $2',
      [sessionId, studentId]
    );

    if (existing.rows.length > 0 && existing.rows[0].status === 'present') {
      return res.status(409).json({ error: 'Student is already marked present' });
    }

    if (existing.rows.length > 0) {
      await pool.query(
        `UPDATE attendance_records 
         SET status = 'present', is_manual_override = TRUE, override_reason = $1,
             scanned_by = $2, scanned_at = NOW()
         WHERE session_id = $3 AND student_id = $4`,
        [reason, overriddenBy, sessionId, studentId]
      );
    } else {
      await pool.query(
        `INSERT INTO attendance_records 
          (session_id, student_id, status, is_manual_override, override_reason, scanned_by, scanned_at)
         VALUES ($1, $2, 'present', TRUE, $3, $4, NOW())`,
        [sessionId, studentId, reason, overriddenBy]
      );
    }

    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details) VALUES ($1, $2, $3)`,
      [overriddenBy, 'MANUAL_OVERRIDE', JSON.stringify({ studentId, sessionId, reason })]
    );

    res.json({ message: 'Manual override recorded successfully' });
  } catch (err) {
    console.error('Manual override error:', err.message);
    res.status(500).json({ error: 'Server error processing manual override' });
  }
});

// ============================================
// GET STUDENT ATTENDANCE HISTORY
// ============================================
router.get('/student/:studentId', authenticateToken, async (req, res) => {
  const { studentId } = req.params;
  const requestingUser = req.user;

  // Students can only see their own records
  if (requestingUser.roleId === STUDENT && requestingUser.userId !== parseInt(studentId)) {
    return res.status(403).json({ error: 'You can only view your own attendance records' });
  }

  try {
    const records = await pool.query(
      `SELECT ar.id, ar.status, ar.scanned_at, ar.is_manual_override,
              c.code as course_code, c.title as course_title,
              s.started_at as session_date, s.mode
       FROM attendance_records ar
       JOIN attendance_sessions s ON s.id = ar.session_id
       JOIN courses c ON c.id = s.course_id
       WHERE ar.student_id = $1
       ORDER BY s.started_at DESC`,
      [studentId]
    );

    res.json({ records: records.rows });
  } catch (err) {
    console.error('Get student attendance error:', err.message);
    res.status(500).json({ error: 'Server error fetching student attendance' });
  }
});

// ============================================
// GET ALL SESSIONS FOR LOGGED IN LECTURER/REP
// Powers the dashboard attendance history
// ============================================
router.get('/my-sessions', authenticateToken, authorizeRoles(LECTURER, COURSE_REP, ASSISTANT_REP, HOD), async (req, res) => {
  const userId = req.user.userId;

  try {
    const sessions = await pool.query(
      `SELECT 
        s.id,
        s.session_code,
        s.mode,
        s.duration_minutes,
        s.started_at,
        s.ended_at,
        s.is_active,
        c.code as course_code,
        c.title as course_title,
        c.level,
        COUNT(ar.id) FILTER (WHERE ar.status = 'present') as total_present,
        COUNT(ar.id) FILTER (WHERE ar.status = 'absent') as total_absent,
        COUNT(ar.id) FILTER (WHERE ar.status = 'pending_scan') as total_pending,
        COUNT(ar.id) FILTER (WHERE ar.is_manual_override = TRUE) as manual_overrides
       FROM attendance_sessions s
       JOIN courses c ON c.id = s.course_id
       LEFT JOIN attendance_records ar ON ar.session_id = s.id
       WHERE s.started_by = $1
       GROUP BY s.id, c.code, c.title, c.level
       ORDER BY s.started_at DESC`,
      [userId]
    );

    res.json({ sessions: sessions.rows });
  } catch (err) {
    console.error('Get my sessions error:', err.message);
    res.status(500).json({ error: 'Server error fetching sessions' });
  }
});
// ============================================
// EXPORT SESSION ATTENDANCE AS CSV
// ============================================
router.get('/session/:sessionId/export', authenticateToken, authorizeRoles(LECTURER, COURSE_REP, ASSISTANT_REP, HOD), async (req, res) => {
  const { sessionId } = req.params;

  try {
    const records = await pool.query(
      `SELECT u.full_name, u.matric_number,
              ar.status,
              CASE WHEN ar.is_manual_override THEN 'Yes' ELSE 'No' END AS manual_override,
              ar.override_reason,
              ar.scanned_at
       FROM attendance_records ar
       JOIN users u ON u.id = ar.student_id
       WHERE ar.session_id = $1
       ORDER BY u.full_name`,
      [sessionId]
    );

    const session = await pool.query(
      'SELECT session_code, started_at, ended_at FROM attendance_sessions WHERE id = $1',
      [sessionId]
    );

    if (session.rows.length === 0) return res.status(404).json({ error: 'Session not found' });

    const s = session.rows[0];
    let csv = 'Session Code,Started,Ended\n';
    csv += `"${s.session_code}","${s.started_at}","${s.ended_at || ''}"\n\n`;
    csv += 'Full Name,Matric Number,Status,Manual Override,Override Reason,Scanned At\n';

    records.rows.forEach((r) => {
      csv += `"${r.full_name}","${r.matric_number}","${r.status}","${r.manual_override}","${r.override_reason || ''}","${r.scanned_at || ''}"\n`;
    });

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="attendance-${s.session_code}.csv"`);
    res.send(csv);
  } catch (err) {
    console.error('Export attendance error:', err.message);
    res.status(500).json({ error: 'Server error exporting attendance' });
  }
});
module.exports = router;