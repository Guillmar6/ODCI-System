require('dotenv').config();
const crypto = require('crypto');
const fs = require('fs');
const nodemailer = require('nodemailer');
const express = require('express');
const bcrypt = require('bcryptjs');
const path = require('path');
const multer = require('multer');

const pool = require('../config/db');
const { authorizedRole } = require('../config/auth');
const { parseAsyncScheduleWorkbook } = require('./asyncScheduleParser');

const router = express.Router();
const userTicketsRouter = express.Router();
const ticketAttachmentsDirectory = path.join(__dirname, '..', 'attachments', 'tickets');
const allowedAttachmentTypes = {
    'application/pdf': ['.pdf'],
    'image/png': ['.png'],
    'image/jpeg': ['.jpg', '.jpeg'],
    'image/webp': ['.webp']
};
const invalidAttachmentMessage = 'Attach a PDF, PNG, JPG, or WebP file.';
const ticketUpload = multer({
    storage: multer.diskStorage({
        destination: function(req, file, callback) {
            fs.mkdir(ticketAttachmentsDirectory, { recursive: true }, function(err) {
                callback(err, ticketAttachmentsDirectory);
            });
        },
        filename: function(req, file, callback) {
            const extension = path.extname(file.originalname).toLowerCase();
            callback(null, `${crypto.randomBytes(16).toString('hex')}${extension}`);
        }
    }),
    limits: {
        fileSize: 5 * 1024 * 1024,
        files: 1,
        fields: 4,
        fieldSize: 8192
    },
    fileFilter: function(req, file, callback) {
        const extensions = allowedAttachmentTypes[file.mimetype];
        const extension = path.extname(file.originalname).toLowerCase();
        if (!extensions || !extensions.includes(extension)) {
            return callback(new Error(invalidAttachmentMessage));
        }
        callback(null, true);
    }
});

const asyncScheduleUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 10 * 1024 * 1024,
        files: 1,
        fields: 0
    },
    fileFilter: function(req, file, callback) {
        const isXlsx = path.extname(file.originalname).toLowerCase() === '.xlsx';
        const validMimeTypes = [
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'application/octet-stream',
            'application/vnd.ms-excel'
        ];
        if (!isXlsx || !validMimeTypes.includes(file.mimetype)) {
            return callback(new Error('Upload an Excel workbook in .xlsx format.'));
        }
        callback(null, true);
    }
});

function handleTicketUpload(req, res, next) {
    ticketUpload.single('proof')(req, res, function(err) {
        if (!err) return next();

        if (err instanceof multer.MulterError) {
            const tooLarge = err.code === 'LIMIT_FILE_SIZE' || err.code === 'LIMIT_FIELD_VALUE';
            const status = tooLarge ? 413 : 400;
            const message = err.code === 'LIMIT_FILE_SIZE'
                ? 'Attachments must be 5 MB or smaller.'
                : 'Ticket submission contains too many or too-large fields.';
            return res.status(status).json({ error: message });
        }
        if (err.message === invalidAttachmentMessage) {
            return res.status(400).json({ error: invalidAttachmentMessage });
        }

        console.error('Ticket attachment upload failed:', err);
        return res.status(500).json({ error: 'Unable to save the ticket attachment.' });
    });
}

function handleAsyncScheduleUpload(req, res, next) {
    asyncScheduleUpload.single('workbook')(req, res, function(err) {
        if (!err) return next();
        if (err instanceof multer.MulterError) {
            const tooLarge = err.code === 'LIMIT_FILE_SIZE';
            return res.status(tooLarge ? 413 : 400).json({
                error: tooLarge
                    ? 'Excel workbooks must be 10 MB or smaller.'
                    : 'Upload only one Excel workbook.'
            });
        }
        if (err.message === 'Upload an Excel workbook in .xlsx format.') {
            return res.status(400).json({ error: err.message });
        }
        console.error('Async schedule upload failed:', err);
        return res.status(500).json({ error: 'Unable to receive the Excel workbook.' });
    });
}

async function removeUploadedAttachment(file) {
    if (!file) return;
    try {
        await fs.promises.unlink(file.path);
    } catch (err) {
        if (err.code !== 'ENOENT') {
            console.error('Unable to remove ticket attachment:', err);
        }
    }
}

async function rejectTicketRequest(res, file, status, message) {
    await removeUploadedAttachment(file);
    return res.status(status).json({ error: message });
}

function isHttpLink(value) {
    try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch (err) {
        return false;
    }
}

userTicketsRouter.get('/myTickets', async function(req, res, next) {
    try {
        const result = await pool.query(`
            SELECT id,
                   ticket_subject AS subject,
                   ticket_details AS details,
                   ticket_proof AS "proofName",
                   ticket_status AS status,
                   TO_CHAR(ticket_date, 'YYYY-MM-DD') AS "createdAt"
            FROM tickets
            WHERE ticket_name = $1
            ORDER BY ticket_date DESC, id DESC
        `, [req.user.id]);
        res.status(200).json({ tickets: result.rows });
    } catch (err) {
        console.error('Unable to fetch user tickets:', err);
        res.status(500).json({ error: 'Unable to load your tickets.' });
    }
});

userTicketsRouter.post('/raiseTicket', handleTicketUpload, async function(req, res, next) {
    const subject = typeof req.body.subject === 'string' ? req.body.subject.trim() : '';
    const details = typeof req.body.details === 'string' ? req.body.details.trim() : '';
    const attachmentLink = typeof req.body.attachmentLink === 'string'
        ? req.body.attachmentLink.trim()
        : '';
    const userId = Number(req.user.id);

    if (!Number.isSafeInteger(userId) || userId <= 0) {
        return rejectTicketRequest(res, req.file, 401, 'Your user session is invalid. Please sign in again.');
    }
    if (!subject || subject.length > 120) {
        return rejectTicketRequest(res, req.file, 400, 'Enter a subject of 1 to 120 characters.');
    }
    if (!details || details.length > 1000) {
        return rejectTicketRequest(res, req.file, 400, 'Enter details of 1 to 1000 characters.');
    }
    if (attachmentLink.length > 2048) {
        return rejectTicketRequest(res, req.file, 400, 'Attachment links must be 2048 characters or shorter.');
    }
    if (req.file && attachmentLink) {
        return rejectTicketRequest(res, req.file, 400, 'Choose either an uploaded file or a link, not both.');
    }
    if (attachmentLink && !isHttpLink(attachmentLink)) {
        return rejectTicketRequest(res, req.file, 400, 'Enter a valid HTTP or HTTPS attachment link.');
    }

    const ticketId = `TN-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const attachment = req.file
        ? path.join('attachments', 'tickets', req.file.filename).replace(/\\/g, '/')
        : attachmentLink;

    try {
        const result = await pool.query(`
            INSERT INTO tickets(
                id,
                ticket_name,
                ticket_subject,
                ticket_details,
                ticket_proof,
                ticket_status
            )
            VALUES($1, $2, $3, $4, $5, 'Pending')
            RETURNING id,
                      ticket_subject,
                      ticket_details,
                      ticket_proof,
                      ticket_status,
                      TO_CHAR(ticket_date, 'YYYY-MM-DD') AS ticket_date
        `, [
            ticketId,
            userId,
            subject,
            details,
            attachment
        ]);
        const ticket = result.rows[0];
        res.status(201).json({
            ticket: {
                id: ticket.id,
                subject: ticket.ticket_subject,
                details: ticket.ticket_details,
                proofName: ticket.ticket_proof,
                status: ticket.ticket_status,
                createdAt: ticket.ticket_date
            }
        });
    } catch (err) {
        await removeUploadedAttachment(req.file);
        console.error('Unable to raise ticket:', err);
        res.status(500).json({ error: 'Unable to submit your ticket.' });
    }
});

userTicketsRouter.get('/myAsyncSchedules', async function(req, res) {
    try {
        const result = await pool.query(`
            SELECT id,
                   day_of_week AS "dayOfWeek",
                   TO_CHAR(start_time, 'HH24:MI') AS "startTime",
                   TO_CHAR(end_time, 'HH24:MI') AS "endTime",
                   schedule_text AS "scheduleText"
            FROM user_async_schedules
            WHERE user_id = $1
            ORDER BY CASE day_of_week
                       WHEN 'Monday' THEN 1
                       WHEN 'Tuesday' THEN 2
                       WHEN 'Wednesday' THEN 3
                       WHEN 'Thursday' THEN 4
                       WHEN 'Friday' THEN 5
                       WHEN 'Saturday' THEN 6
                       ELSE 7
                     END,
                     start_time
        `, [req.user.id]);
        res.status(200).json({ schedules: result.rows });
    } catch (err) {
        console.error('Unable to fetch async schedules:', err);
        res.status(500).json({ error: 'Unable to load your async schedule.' });
    }
});

userTicketsRouter.post('/uploadAsyncSchedule', handleAsyncScheduleUpload, async function(req, res) {
    const userId = Number(req.user.id);
    if (!Number.isSafeInteger(userId) || userId <= 0) {
        return res.status(401).json({ error: 'Your user session is invalid. Please sign in again.' });
    }
    if (!req.file) {
        return res.status(400).json({ error: 'Choose an .xlsx workbook to upload.' });
    }

    let schedules;
    try {
        schedules = await parseAsyncScheduleWorkbook(req.file.buffer);
    } catch (err) {
        return res.status(422).json({
            error: err.message || 'Unable to read the schedule workbook.'
        });
    }
    if (!schedules.length) {
        return res.status(422).json({
            error: 'No entries containing "(Async)" were found. Your saved schedule was not changed.'
        });
    }

    let client;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        await client.query('DELETE FROM user_async_schedules WHERE user_id = $1', [userId]);

        for (const schedule of schedules) {
            await client.query(`
                INSERT INTO user_async_schedules(
                    user_id,
                    day_of_week,
                    start_time,
                    end_time,
                    schedule_text
                )
                VALUES($1, $2, $3, $4, $5)
            `, [
                userId,
                schedule.dayOfWeek,
                schedule.startTime,
                schedule.endTime,
                schedule.scheduleText
            ]);
        }

        await client.query('COMMIT');
        res.status(201).json({
            message: 'Async schedule saved.',
            count: schedules.length
        });
    } catch (err) {
        if (client) {
            try {
                await client.query('ROLLBACK');
            } catch (rollbackError) {
                console.error('Unable to roll back async schedule update:', rollbackError);
            }
        }
        console.error('Unable to save async schedule:', err);
        res.status(500).json({ error: 'Unable to save your async schedule.' });
    } finally {
        if (client) client.release();
    }
});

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

module.exports = {
    apisAuthRouter: router,
    userTicketsRouter
};