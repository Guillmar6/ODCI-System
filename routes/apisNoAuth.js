require('dotenv').config();
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const pool = require('../config/db');

const router = express.Router();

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