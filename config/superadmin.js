const pool = require('./db');
const bcrypt = require('bcryptjs');

async function super_admin_default() {
    try {
        const passwordHash = await bcrypt.hash('pass', 10);
        await pool.query(`
            INSERT INTO "admins"(admin_name, admin_email, admin_password, role)
            SELECT 'Abigail S. Limos', 'sample@cvsu.edu.ph', $1, 'superAdmin'
            WHERE NOT EXISTS(
                SELECT 1 FROM admins WHERE admin_name='Abigail S. Limos'
            );
        `, [passwordHash]);
    } catch (err) {
        console.error(err);
    }
}

super_admin_default();