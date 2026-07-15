const express = require('express');
const cors = require('cors');
require('dotenv').config();

const authRoutes = require('./routes/auth');
const facultyRoutes = require('./routes/faculties');
const attendanceRoutes = require('./routes/attendance');
const courseRoutes = require('./routes/courses');
const gradeRoutes = require('./routes/grades');
const assignmentRoutes = require('./routes/assignments');
const announcementRoutes = require('./routes/announcements');
const hodRoutes = require('./routes/hod');
const adminRoutes = require('./routes/admin');
const advisorRoutes = require('./routes/advisor');
const repRoutes = require('./routes/rep');
const userRoutes = require('./routes/users');

const app = express();

app.use(cors());
app.use(express.json());

const { authenticateToken } = require('./middleware/auth');

app.get('/', (req, res) => {
  res.json({ message: 'MY PADI API is running' });
});

app.get('/api/protected-test', authenticateToken, (req, res) => {
  res.json({ message: 'You are authenticated', user: req.user });
});

app.use('/api/auth', authRoutes);
app.use('/api/faculties', facultyRoutes);
app.use('/api/attendance', attendanceRoutes);
app.use('/api/courses', courseRoutes);
app.use('/api/grades', gradeRoutes);
app.use('/api/assignments', assignmentRoutes);
app.use('/api/announcements', announcementRoutes);
app.use('/api/hod', hodRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/advisor', advisorRoutes);
app.use('/api/rep', repRoutes);
app.use('/api/users', userRoutes);
app.use('/api/users', require('./routes/users'));

const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log(`MY PADI server running on port ${PORT}`);
});