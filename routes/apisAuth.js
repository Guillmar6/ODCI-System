require('dotenv').config();
const nodemailer = require('nodemailer');
const express = require('express');
const bcrypt = require('bcryptjs');

const pool = require('../config/db');
const { authorizedRole } = require('../config/auth');

const router = express.Router();

// Send Email message
const emailMessage = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: process.env.SUPER_ADMIN_EMAIL,
        pass: process.env.SUPER_ADMIN_EMAIL_PASSWORD
    }
});
router.post('/sendEmailMessage', authorizedRole('superAdmin'), async function(req, res, next) {
    const {
        userEmail,
        subject,
        message
    } = req.body;

    try {
        await emailMessage.sendMail({
            from: `"ODCI Admin" <${process.env.SUPER_ADMIN_EMAIL}>`,
            to: userEmail,
            subject: subject,
            message: message
        });
    } catch (err) {
        console.error(err);
    }
});

// Add user account
router.post('/addNewAccount', async function(req, res, next) {
    const {
        facultyName,
        email,
        password,
        department,
        role,
        date
    } = req.body;

    const passwordHashed = await bcrypt.hash(password, 10);
    
    try {
        if(!date) {
            const result = await pool.query(`
                INSERT INTO "users"(faculty_name, email, password, department, role)
                SELECT '${facultyName}', '${email}', '${passwordHashed}', ${department}, '${role}'
                WHERE NOT EXISTS(
                    SELECT 1 FROM users WHERE faculty_name='${facultyName}'
                );
            `);
        } else {
            const result = await pool.query(`
                INSERT INTO "users"(faculty_name, email, password, department, role, joined_date)
                SELECT '${facultyName}', '${email}', '${passwordHashed}', ${department}, '${role}', '${date}'
                WHERE NOT EXISTS(
                    SELECT 1 FROM users WHERE faculty_name='${facultyName}'
                );
            `);
        }
        res.status(200).json({message: 'Account created.'});
    } catch (err) {
        console.error(err);
    }
});

// Get users list
router.post('/getUsersList', async function(req, res, next) {
    const {
        offset,
        department
    } = req.body;

    try {
        if(department > 0) {
            const result = await pool.query(`
                SELECT *, TO_CHAR(joined_date, 'YYYY-MM-DD') AS joined_date
                FROM users
                WHERE department=${department}
                ORDER BY faculty_name ASC
                LIMIT 20 OFFSET ${offset};
            `);
            res.status(200).json(result.rows);
        } else {
            const result = await pool.query(`
                SELECT *, TO_CHAR(joined_date, 'YYYY-MM-DD') AS joined_date
                FROM users
                ORDER BY faculty_name ASC
                LIMIT 20 OFFSET ${offset};
            `);
            res.status(200).json(result.rows);
        }
    } catch (err) {
        console.error(err);
    }
});

// Remove user
router.post('/removeUser', async function(req, res, next) {
    const { 
        facultyName,
        email,
        password,
        department,
        role,
        joined_date
    } = req.body;

    try {
        const result = await pool.query(`
            DELETE FROM users
            WHERE faculty_name='${facultyName}'
            AND email='${email}'
            AND password='${password}'
            AND department='${department}'
            AND role='${role}'
            AND joined_date='${joined_date}';
        `);
        res.status(200).json({message: 'Account removed!'});
    } catch (err) {
        console.error(err);
    }
});

// Get departments
router.get('/getDepartments', async function(req, res, next) {
    try {
        const result = await pool.query(`
            SELECT * FROM departments
        `);
        res.status(200).json({departments: result.rows});
    } catch (err) {
        console.error(err);
    }
});

// Get tickets
router.get('/getTickets', async function(req, res, next) {
    try {
        const result = await pool.query(`
            SELECT tickets.id,
                   users.faculty_name AS ticket_name,
                   tickets.ticket_subject,
                   tickets.ticket_proof,
                   tickets.ticket_status,
                   TO_CHAR(tickets.ticket_date, 'YYYY-MM-DD') AS ticket_date
            FROM tickets
            JOIN users ON users.id = tickets.ticket_name
        `);
        res.status(200).json({tickets: result.rows});
    } catch(err) {
        console.error(err);
    }
});

module.exports = router;