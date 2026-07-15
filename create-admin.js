const bcrypt = require('bcrypt');
const pool = require('./db');

async function upgradeToSuperAdmin() {
  // 🔁 REPLACE THIS with YOUR actual email or matric number
  const identifier = 'mypadi@proton.me';
  const newPassword = 'Bigice001';

  try {
    const passwordHash = await bcrypt.hash(newPassword, 12);

    const result = await pool.query(
      `UPDATE users
       SET role_id = 6,
           password_hash = $1,
           is_active = TRUE,
           is_verified = TRUE
       WHERE email = $2 OR matric_number = $2
       RETURNING id, full_name, email, matric_number, role_id`,
      [passwordHash, identifier]
    );

    if (result.rows.length === 0) {
      console.error('❌ No user found with that email/matric. Check the identifier.');
    } else {
      console.log('✅ Account upgraded to Super Admin!');
      console.log(result.rows[0]);
      console.log('You can now login with email/matric: ' + identifier + ' and password: Bigice001');
    }
  } catch (err) {
    console.error('❌ Error:', err.message);
  }

  await pool.end();
}

upgradeToSuperAdmin();