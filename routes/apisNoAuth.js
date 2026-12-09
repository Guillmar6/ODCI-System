require('dotenv').config();
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');

const pool = require('../config/db');

const router = express.Router();
const passwordResetRequestSubject = 'Password reset request';
const adminPasswordResetLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: 'Too many password reset requests. Please try again later.'
});
const facultyPasswordResetRequestLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: 'Too many password reset requests. Please try again later.'
});
const adminPasswordResetNotice = encodeURIComponent(
    'If this email matches an admin account, a super admin will review the reset request.'
);
const facultyPasswordResetNotice = encodeURIComponent(
    'If this email matches an active faculty account, admins have been notified.'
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

    try {
        const accountResult = await pool.query(`
            SELECT id
            FROM admins
            WHERE LOWER(admin_email) = LOWER($1)
            LIMIT 1
        `, [email]);
        const account = accountResult.rows[0];
        if (account) {
            const existingRequest = await pool.query(`
                SELECT id
                FROM admin_password_reset_requests
                WHERE admin_id = $1
                  AND request_status = 'Pending'
                LIMIT 1
            `, [account.id]);
            if (!existingRequest.rowCount) {
                const requestId = `AR-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
                await pool.query(`
                    INSERT INTO admin_password_reset_requests(id, admin_id)
                    VALUES($1, $2)
                    ON CONFLICT DO NOTHING
                `, [requestId, account.id]);
            }
        }

        return res.redirect(`/admin/login?message=${adminPasswordResetNotice}`);
    } catch (err) {
        return next(err);
    }
});

router.post('/password-reset-request', facultyPasswordResetRequestLimiter, async function(req, res, next) {
    if (!isSameOriginRequest(req)) return res.sendStatus(403);

    const values = req.body || {};
    const email = typeof values.email === 'string' ? values.email.trim() : '';
    if (!email || email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.redirect(`/login?message=${facultyPasswordResetNotice}`);
    }

    try {
        const accountResult = await pool.query(`
            SELECT id
            FROM users
            WHERE LOWER(email) = LOWER($1)
              AND role IN ('facultyMember', 'chairPerson')
            LIMIT 1
        `, [email]);
        const account = accountResult.rows[0];
        if (account) {
            const existingRequest = await pool.query(`
                SELECT id
                FROM tickets
                WHERE ticket_name = $1
                  AND ticket_subject = $2
                  AND ticket_status = 'Pending'
                LIMIT 1
            `, [account.id, passwordResetRequestSubject]);

            if (!existingRequest.rowCount) {
                const ticketId = `PR-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
                await pool.query(`
                    INSERT INTO tickets(
                        id,
                        ticket_name,
                        ticket_subject,
                        ticket_details,
                        ticket_proof,
                        ticket_status
                    )
                    VALUES($1, $2, $3, $4, '', 'Pending')
                `, [
                    ticketId,
                    account.id,
                    passwordResetRequestSubject,
                    'Faculty member requested a password reset. Set a new password and email it to the registered address.'
                ]);
            }
        }

        return res.redirect(`/login?message=${facultyPasswordResetNotice}`);
    } catch (err) {
        return next(err);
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