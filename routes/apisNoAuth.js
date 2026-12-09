require('dotenv').config();
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');

const pool = require('../config/db');
const emailMessage = require('../config/email');

const router = express.Router();
const adminPasswordResetLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: 'Too many password reset requests. Please try again later.'
});
const adminPasswordResetNotice = encodeURIComponent(
    'If this email matches an admin account, a new password will be sent.'
);

function isSameOriginRequest(req) {
    const origin = req.get('origin');
    if (!origin) return false;

    try {
        return new URL(origin).host.toLowerCase() === req.get('host').toLowerCase();
    } catch (err) {
        return false;
    }
}

async function verifyAdminPassword(password, storedPassword) {
    if (typeof storedPassword !== 'string') return false;
    if (password === storedPassword) return true;
    return bcrypt.compare(password, storedPassword);
}

// login api for USERS
router.post('/login', async function(req, res, next) {
    const values = req.body || {};
    const loginValue = typeof values.username_email === 'string' ? values.username_email.trim() : '';
    const password = typeof values.password === 'string' ? values.password : '';
    if (!loginValue || !password) {
        return res.redirect('/login?message=Incorrect+username/email+or+password.');
    }

    try {
        const result = await pool.query(`
            SELECT id, faculty_name, email, password, role
            FROM users
            WHERE faculty_name = $1 OR LOWER(email) = LOWER($1)
            ORDER BY CASE WHEN LOWER(email) = LOWER($1) THEN 0 ELSE 1 END
            LIMIT 1
        `, [loginValue]);
        if (!result.rows[0]) return res.redirect('/login?message=Incorrect+username/email+or+password.');

        const isPasswordValid = await bcrypt.compare(password, result.rows[0].password);

        if (!isPasswordValid) return res.redirect('/login?message=Incorrect+username/email+or+password.');

        const token = jwt.sign(
            {
                id: result.rows[0].id,
                name: result.rows[0].faculty_name,
                role: result.rows[0].role
            },
            process.env.JWT_TOKEN,
            {
                expiresIn: '1h'
            }
        );

        res.cookie('token', token, {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'strict',
            maxAge: 3600000
        });
        
    } catch (err) {
        return next(err);
    }
    return res.redirect('/user?view=home');
});

// login api for ADMINS
router.post('/admin/login', async function(req, res, next) {
    const values = req.body || {};
    const loginValue = typeof values.username_email === 'string' ? values.username_email.trim() : '';
    const password = typeof values.password === 'string' ? values.password : '';
    if (!loginValue || !password) {
        return res.redirect('/admin/login?message=Incorrect+username/email+or+password.');
    }

    try {
        const result = await pool.query(`
            SELECT *
            FROM admins
            WHERE admin_name = $1 OR LOWER(admin_email) = LOWER($1)
            ORDER BY CASE WHEN LOWER(admin_email) = LOWER($1) THEN 0 ELSE 1 END
            LIMIT 1
        `, [loginValue]);
        if(!result.rows[0]) return res.redirect(`/admin/login?message=Incorrect+username/email+or+password.`);
        
        const isPasswordValid = await verifyAdminPassword(password, result.rows[0].admin_password);
        if (!isPasswordValid) return res.redirect('/admin/login?message=Incorrect+username/email+or+password.');

        const token = jwt.sign(
            {
                id: result.rows[0].id,
                admin_name: result.rows[0].admin_name,
                role: result.rows[0].role
            },
            process.env.JWT_TOKEN,
            {
                expiresIn: '1h'
            }
        );

        res.cookie('token', token, {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'strict',
            maxAge: 3600000
        });

    } catch (err) {
        console.error(err);
    }
    res.redirect('/admin?view=dashboard');
});

router.post('/admin/forgot-password', adminPasswordResetLimiter, async function(req, res, next) {
    if (!isSameOriginRequest(req)) return res.sendStatus(403);

    const values = req.body || {};
    const email = typeof values.email === 'string' ? values.email.trim() : '';
    if (!email || email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.redirect(`/admin/login?message=${adminPasswordResetNotice}`);
    }

    let client;
    let transactionStarted = false;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        transactionStarted = true;

        const result = await client.query(`
            SELECT id, admin_name, admin_email
            FROM admins
            WHERE LOWER(admin_email) = LOWER($1)
            LIMIT 1
            FOR UPDATE
        `, [email]);
        const admin = result.rows[0];
        if (!admin) {
            await client.query('ROLLBACK');
            transactionStarted = false;
            return res.redirect(`/admin/login?message=${adminPasswordResetNotice}`);
        }

        const temporaryPassword = crypto.randomBytes(24).toString('hex');
        const passwordHash = await bcrypt.hash(temporaryPassword, 12);
        await client.query(
            'UPDATE admins SET admin_password = $1 WHERE id = $2',
            [passwordHash, admin.id]
        );

        await emailMessage.sendMail({
            from: `"ODCI Admin" <${process.env.SUPER_ADMIN_EMAIL}>`,
            to: admin.admin_email,
            subject: 'Your new ODCI administrator password',
            text: `Hello ${admin.admin_name},\n\nA password reset was requested for your ODCI administrator account. Your new password is:\n\n${temporaryPassword}\n\nIf you did not request this reset, contact your system administrator.`
        });

        await client.query('COMMIT');
        transactionStarted = false;
        return res.redirect(`/admin/login?message=${adminPasswordResetNotice}`);
    } catch (err) {
        if (client && transactionStarted) {
            try {
                await client.query('ROLLBACK');
            } catch (rollbackError) {
                console.error('Unable to roll back admin password reset:', rollbackError);
            }
        }
        return next(err);
    } finally {
        if (client) {
            client.release();
        }
    }
});

// Logout
router.get('/logout', async function(req, res, next) {
    res.clearCookie('token', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict'
    });
    res.status(201).json({
        message: 'Logged out successfully'
    });
});

module.exports = router;