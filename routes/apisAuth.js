require('dotenv').config();
const crypto = require('crypto');
const fs = require('fs');
const express = require('express');
const bcrypt = require('bcryptjs');
const path = require('path');
const multer = require('multer');
const ExcelJS = require('exceljs');

const pool = require('../config/db');
const emailMessage = require('../config/email');
const { authorizedRole } = require('../config/auth');
const { parseAsyncScheduleWorkbook } = require('./asyncScheduleParser');

const router = express.Router();
const userTicketsRouter = express.Router();
const ticketAttachmentsDirectory = path.join(__dirname, '..', 'attachments', 'tickets');
const asyncActivityAttachmentsDirectory = path.join(__dirname, '..', 'attachments', 'async-activities');
const allowedAttachmentTypes = {
    'application/pdf': ['.pdf'],
    'image/png': ['.png'],
    'image/jpeg': ['.jpg', '.jpeg'],
    'image/webp': ['.webp']
};
const invalidAttachmentMessage = 'Attach a PDF, PNG, JPG, or WebP file.';
const allowedActivityProofTypes = {
    'application/pdf': ['.pdf'],
    'image/png': ['.png'],
    'image/jpeg': ['.jpg', '.jpeg'],
    'image/webp': ['.webp']
};
const invalidActivityProofMessage = 'Attach a PDF, PNG, JPG, or WebP proof file.';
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

const bulkAccountUpload = multer({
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

const asyncActivityUpload = multer({
    storage: multer.diskStorage({
        destination: function(req, file, callback) {
            fs.mkdir(asyncActivityAttachmentsDirectory, { recursive: true }, function(err) {
                callback(err, asyncActivityAttachmentsDirectory);
            });
        },
        filename: function(req, file, callback) {
            const extension = path.extname(file.originalname).toLowerCase();
            callback(null, `${crypto.randomBytes(16).toString('hex')}${extension}`);
        }
    }),
    limits: {
        fileSize: 10 * 1024 * 1024,
        files: 1,
        fields: 7,
        fieldSize: 8192
    },
    fileFilter: function(req, file, callback) {
        const extension = path.extname(file.originalname).toLowerCase();
        const extensionAllowed = Object.values(allowedActivityProofTypes)
            .some(extensions => extensions.includes(extension));
        const mimeExtensions = allowedActivityProofTypes[file.mimetype];
        const mimeAllowed = !file.mimetype
            || file.mimetype === 'application/octet-stream'
            || Boolean(mimeExtensions && mimeExtensions.includes(extension));
        if (!extensionAllowed || !mimeAllowed) {
            return callback(new Error(invalidActivityProofMessage));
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

function handleBulkAccountUpload(req, res, next) {
    bulkAccountUpload.single('workbook')(req, res, function(err) {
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
        console.error('Bulk account workbook upload failed:', err);
        return res.status(500).json({ error: 'Unable to receive the Excel workbook.' });
    });
}

function handleAsyncActivityUpload(req, res, next) {
    asyncActivityUpload.single('proof')(req, res, async function(err) {
        if (!err) return next();
        await removeUploadedFile(req.file);
        if (err instanceof multer.MulterError) {
            const isTooLarge = err.code === 'LIMIT_FILE_SIZE' || err.code === 'LIMIT_FIELD_VALUE';
            return res.status(isTooLarge ? 413 : 400).json({
                error: isTooLarge
                    ? 'Proof files and form fields must be within the allowed size limits.'
                    : 'Upload only one proof attachment.'
            });
        }
        if (err.message === invalidActivityProofMessage) {
            return res.status(400).json({ error: invalidActivityProofMessage });
        }
        console.error('Async activity proof upload failed:', err);
        return res.status(500).json({ error: 'Unable to receive the proof attachment.' });
    });
}

async function removeUploadedFile(file) {
    if (!file) return;
    try {
        await fs.promises.unlink(file.path);
    } catch (err) {
        if (err.code !== 'ENOENT') {
            console.error('Unable to remove uploaded file:', err);
        }
    }
}

async function rejectUploadedFileRequest(res, file, status, message) {
    await removeUploadedFile(file);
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
                   ticket_feedback AS feedback,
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

userTicketsRouter.get('/notifications', async function(req, res) {
    const userId = Number(req.user.id);
    if (!Number.isSafeInteger(userId) || userId <= 0) {
        return res.status(401).json({ error: 'Your user session is invalid. Please sign in again.' });
    }
    if (!['facultyMember', 'chairPerson'].includes(req.user.role)) {
        return res.status(403).json({ error: 'You are not authorized to access notifications.' });
    }

    try {
        const isChairPerson = req.user.role === 'chairPerson';
        const [ticketsResult, activitiesResult] = await Promise.all([
            pool.query(`
                SELECT id,
                       ticket_subject AS subject,
                       TO_CHAR(
                           COALESCE(ticket_status_updated_at, ticket_created_at, ticket_date::timestamp),
                           'YYYY-MM-DD HH24:MI'
                       ) AS timestamp
                FROM tickets
                WHERE ticket_name = $1
                  AND ticket_status = 'Resolved'
                ORDER BY ticket_date DESC, id DESC
                LIMIT 20
            `, [userId]),
            isChairPerson ? pool.query(`
                WITH scheduled_dates AS (
                    SELECT schedule.user_id,
                           schedule.schedule_text,
                           schedule.start_time,
                           dates.activity_date
                    FROM user_async_schedules AS schedule
                    JOIN users AS faculty ON faculty.id = schedule.user_id
                    CROSS JOIN LATERAL generate_series(
                        (
                            make_date(schedule.schedule_year, 1, 1) +
                            (
                                (
                                    CASE schedule.day_of_week
                                        WHEN 'Monday' THEN 1
                                        WHEN 'Tuesday' THEN 2
                                        WHEN 'Wednesday' THEN 3
                                        WHEN 'Thursday' THEN 4
                                        WHEN 'Friday' THEN 5
                                        WHEN 'Saturday' THEN 6
                                        ELSE 7
                                    END
                                    - EXTRACT(ISODOW FROM make_date(schedule.schedule_year, 1, 1))::integer
                                    + 7
                                ) % 7
                            )
                        )::timestamp,
                        LEAST(
                            CURRENT_DATE - 1,
                            make_date(
                                LEAST(schedule.schedule_year, EXTRACT(YEAR FROM CURRENT_DATE)::integer) + 1,
                                1,
                                1
                            ) - 1
                        )::timestamp,
                        INTERVAL '7 days'
                    ) AS dates(activity_date)
                    WHERE faculty.role = 'facultyMember'
                      AND faculty.department = (
                          SELECT department
                          FROM users
                          WHERE id = $1 AND role = 'chairPerson'
                      )
                      AND schedule.specific_date IS NULL
                      AND schedule.schedule_year BETWEEN 1900
                          AND EXTRACT(YEAR FROM CURRENT_DATE)::integer

                    UNION ALL

                    SELECT schedule.user_id,
                           schedule.schedule_text,
                           schedule.start_time,
                           schedule.specific_date AS activity_date
                    FROM user_async_schedules AS schedule
                    JOIN users AS faculty ON faculty.id = schedule.user_id
                    WHERE faculty.role = 'facultyMember'
                      AND faculty.department = (
                          SELECT department
                          FROM users
                          WHERE id = $1 AND role = 'chairPerson'
                      )
                      AND schedule.specific_date IS NOT NULL
                      AND schedule.specific_date < CURRENT_DATE
                ),
                missing_dates AS (
                    SELECT DISTINCT ON (scheduled.user_id, scheduled.activity_date)
                           scheduled.user_id,
                           faculty.faculty_name,
                           scheduled.activity_date,
                           scheduled.schedule_text
                    FROM scheduled_dates AS scheduled
                    JOIN users AS faculty ON faculty.id = scheduled.user_id
                    WHERE NOT EXISTS (
                        SELECT 1
                        FROM async_activity_submissions AS submissions
                        WHERE submissions.user_id = scheduled.user_id
                          AND submissions.activity_date = scheduled.activity_date
                    )
                    ORDER BY scheduled.user_id,
                             scheduled.activity_date,
                             scheduled.start_time
                )
                SELECT 'missing-async:' || user_id || ':' ||
                           TO_CHAR(activity_date, 'YYYY-MM-DD') AS id,
                       faculty_name AS "facultyName",
                       TO_CHAR(activity_date, 'YYYY-MM-DD') AS "activityDate",
                       schedule_text AS "scheduleText",
                       TO_CHAR(
                           activity_date::timestamp + INTERVAL '1 day',
                           'YYYY-MM-DD HH24:MI'
                       ) AS timestamp
                FROM missing_dates
                ORDER BY activity_date DESC, faculty_name ASC
                LIMIT 100
            `, [userId]) : pool.query(`
                WITH due_activities AS (
                    SELECT DISTINCT ON (due.activity_date)
                           due.activity_date,
                           schedule.schedule_text,
                           due.activity_date::timestamp + INTERVAL '1 day' AS due_at
                    FROM user_async_schedules AS schedule
                    CROSS JOIN (VALUES (CURRENT_DATE), (CURRENT_DATE + 1)) AS due(activity_date)
                    WHERE schedule.user_id = $1
                      AND (
                          schedule.specific_date = due.activity_date
                          OR (
                              schedule.specific_date IS NULL
                              AND schedule.schedule_year = EXTRACT(YEAR FROM due.activity_date)::integer
                              AND schedule.day_of_week = TO_CHAR(due.activity_date, 'FMDay')
                          )
                      )
                      AND due.activity_date::timestamp + INTERVAL '1 day' >= CURRENT_TIMESTAMP
                      AND due.activity_date::timestamp + INTERVAL '1 day' < CURRENT_TIMESTAMP + INTERVAL '24 hours'
                      AND NOT EXISTS (
                          SELECT 1
                          FROM async_activity_submissions AS submissions
                          WHERE submissions.user_id = schedule.user_id
                            AND submissions.activity_date = due.activity_date
                      )
                    ORDER BY due.activity_date, schedule.start_time
                )
                SELECT
                    'async-due:' || TO_CHAR(activity_date, 'YYYY-MM-DD') AS id,
                    TO_CHAR(activity_date, 'YYYY-MM-DD') AS "activityDate",
                    schedule_text AS "scheduleText",
                    TO_CHAR(due_at, 'YYYY-MM-DD HH24:MI') AS timestamp
                FROM due_activities
                ORDER BY activity_date
                LIMIT 10
            `, [userId])
        ]);

        const notifications = [
            ...ticketsResult.rows.map(ticket => ({
                id: `ticket-resolved:${ticket.id}`,
                title: 'Ticket reviewed',
                message: `${ticket.subject} - marked Resolved`,
                timestamp: ticket.timestamp,
                timestampLabel: 'Reviewed',
                href: '/user/?view=my-tickets'
            })),
            ...activitiesResult.rows.map(activity => isChairPerson
                ? {
                    id: activity.id,
                    title: `Missing async activity: ${activity.facultyName}`,
                    message: `${activity.activityDate} - ${activity.scheduleText}`,
                    timestamp: activity.timestamp,
                    timestampLabel: 'Missed',
                    href: `/user/?view=department-schedules&date=${encodeURIComponent(activity.activityDate)}`
                }
                : {
                    id: activity.id,
                    title: 'Async activity due within 24 hours',
                    message: `Today: ${activity.scheduleText}`,
                    timestamp: activity.timestamp,
                    timestampLabel: 'Due',
                    href: '/user/?view=submit-activity'
                })
        ];
        res.status(200).json({ notifications });
    } catch (err) {
        console.error('Unable to load faculty notifications:', err);
        res.status(500).json({ error: 'Unable to load notifications.' });
    }
});

userTicketsRouter.get('/getDepartments', async function(req, res) {
    if (req.user.role !== 'chairPerson') {
        return res.status(403).json({ error: 'You are not authorized to view department schedules.' });
    }

    try {
        const result = await pool.query(`
            SELECT departments.id, departments.department_name
            FROM departments
            WHERE departments.id = (
                SELECT department
                FROM users
                WHERE id = $1 AND role = 'chairPerson'
            )
        `, [req.user.id]);
        res.status(200).json({ departments: result.rows });
    } catch (err) {
        console.error('Unable to fetch chairperson department:', err);
        res.status(500).json({ error: 'Unable to load department schedules.' });
    }
});

userTicketsRouter.post('/getAsyncSchedules', async function(req, res) {
    if (req.user.role !== 'chairPerson') {
        return res.status(403).json({ error: 'You are not authorized to view department schedules.' });
    }
    const body = req.body || {};
    const offset = body.offset === undefined || body.offset === null ? 0 : Number(body.offset);
    if (!Number.isSafeInteger(offset) || offset < 0) {
        return res.status(400).json({ error: 'The schedule page offset is invalid.' });
    }

    try {
        const result = await pool.query(`
            WITH page_users AS (
                SELECT users.id AS user_id,
                       users.faculty_name,
                       users.department AS department_id,
                       departments.department_name
                FROM users
                LEFT JOIN departments ON departments.id = users.department
                WHERE users.role = 'facultyMember'
                  AND users.department = (
                      SELECT department
                      FROM users
                      WHERE id = $1 AND role = 'chairPerson'
                  )
                ORDER BY users.faculty_name ASC, users.id ASC
                LIMIT 21 OFFSET $2
            )
            SELECT page_users.user_id,
                   page_users.faculty_name,
                   page_users.department_id,
                   page_users.department_name,
                   schedules.id AS schedule_id,
                   schedules.schedule_year AS "scheduleYear",
                   TO_CHAR(schedules.specific_date, 'YYYY-MM-DD') AS "specificDate",
                   schedules.day_of_week AS "dayOfWeek",
                   TO_CHAR(schedules.start_time, 'HH24:MI') AS "startTime",
                   TO_CHAR(schedules.end_time, 'HH24:MI') AS "endTime",
                   schedules.schedule_text AS "scheduleText"
            FROM page_users
            LEFT JOIN user_async_schedules AS schedules
                ON schedules.user_id = page_users.user_id
            ORDER BY page_users.faculty_name ASC,
                     page_users.user_id ASC,
                     CASE schedules.day_of_week
                         WHEN 'Monday' THEN 1
                         WHEN 'Tuesday' THEN 2
                         WHEN 'Wednesday' THEN 3
                         WHEN 'Thursday' THEN 4
                         WHEN 'Friday' THEN 5
                         WHEN 'Saturday' THEN 6
                         ELSE 7
                     END,
                     schedules.start_time,
                     schedules.id
        `, [req.user.id, offset]);

        const usersById = new Map();
        result.rows.forEach(row => {
            let user = usersById.get(row.user_id);
            if (!user) {
                user = {
                    id: row.user_id,
                    facultyName: row.faculty_name,
                    departmentId: row.department_id,
                    departmentName: row.department_name,
                    schedules: []
                };
                usersById.set(row.user_id, user);
            }
            if (row.schedule_id !== null) {
                user.schedules.push({
                    scheduleYear: row.scheduleYear,
                    specificDate: row.specificDate,
                    dayOfWeek: row.dayOfWeek,
                    startTime: row.startTime,
                    endTime: row.endTime,
                    scheduleText: row.scheduleText
                });
            }
        });

        const page = Array.from(usersById.values());
        res.status(200).json({
            users: page.slice(0, 20),
            hasMore: page.length > 20
        });
    } catch (err) {
        console.error('Unable to fetch faculty schedules for chairperson:', err);
        res.status(500).json({ error: 'Unable to load department schedules.' });
    }
});

userTicketsRouter.post('/getAsyncScheduleSubmissionStatus', async function(req, res) {
    if (req.user.role !== 'chairPerson') {
        return res.status(403).json({ error: 'You are not authorized to view department submissions.' });
    }
    const body = req.body || {};
    const userIds = Array.isArray(body.userIds) ? body.userIds.map(Number) : [];
    const startDate = body.startDate;
    const endDate = body.endDate;
    if (!userIds.length || userIds.length > 100 ||
        userIds.some(userId => !Number.isSafeInteger(userId) || userId <= 0)) {
        return res.status(400).json({ error: 'The faculty list is invalid.' });
    }
    if (typeof startDate !== 'string' || typeof endDate !== 'string' ||
        !getWeekdayFromDate(startDate) || !getWeekdayFromDate(endDate) ||
        Date.parse(endDate) < Date.parse(startDate) ||
        Date.parse(endDate) - Date.parse(startDate) > 41 * 24 * 60 * 60 * 1000) {
        return res.status(400).json({ error: 'The activity date range is invalid.' });
    }

    try {
        const result = await pool.query(`
            SELECT submissions.user_id AS "userId",
                   TO_CHAR(submissions.activity_date, 'YYYY-MM-DD') AS "activityDate",
                   BOOL_OR(submissions.submitted_at::date <= submissions.activity_date) AS "onTime"
            FROM async_activity_submissions AS submissions
            JOIN users AS faculty ON faculty.id = submissions.user_id
            WHERE submissions.user_id = ANY($1::integer[])
              AND submissions.activity_date BETWEEN $2::date AND $3::date
              AND faculty.role = 'facultyMember'
              AND faculty.department = (
                  SELECT department
                  FROM users
                  WHERE id = $4 AND role = 'chairPerson'
              )
            GROUP BY submissions.user_id, submissions.activity_date
        `, [userIds, startDate, endDate, req.user.id]);
        res.status(200).json({ statuses: result.rows });
    } catch (err) {
        console.error('Unable to fetch department activity statuses:', err);
        res.status(500).json({ error: 'Unable to load department activity statuses.' });
    }
});

userTicketsRouter.get('/getAsyncScheduleSubmissions/:userId/:activityDate', async function(req, res) {
    if (req.user.role !== 'chairPerson') {
        return res.status(403).json({ error: 'You are not authorized to view department submissions.' });
    }
    const userId = Number(req.params.userId);
    const activityDate = req.params.activityDate;
    if (!Number.isSafeInteger(userId) || userId <= 0 || !getWeekdayFromDate(activityDate)) {
        return res.status(400).json({ error: 'The faculty member or activity date is invalid.' });
    }

    try {
        const result = await pool.query(`
            SELECT submissions.id,
                   submissions.course_code AS "courseCode",
                   TO_CHAR(submissions.activity_date, 'YYYY-MM-DD') AS "activityDate",
                   submissions.activity_title AS "activityTitle",
                   submissions.description,
                   submissions.proof_type AS "proofType",
                   submissions.proof_link AS "proofLink",
                   submissions.proof_name AS "proofName",
                   submissions.schedule_day AS "scheduleDay",
                   TO_CHAR(submissions.schedule_start_time, 'HH24:MI') AS "scheduleStart",
                   TO_CHAR(submissions.schedule_end_time, 'HH24:MI') AS "scheduleEnd",
                   submissions.schedule_text AS "scheduleText",
                   TO_CHAR(submissions.submitted_at, 'YYYY-MM-DD HH24:MI') AS "submittedAt",
                   submissions.submitted_at::date <= submissions.activity_date AS "onTime"
            FROM async_activity_submissions AS submissions
            JOIN users AS faculty ON faculty.id = submissions.user_id
            WHERE submissions.user_id = $1
              AND submissions.activity_date = $2::date
              AND faculty.role = 'facultyMember'
              AND faculty.department = (
                  SELECT department
                  FROM users
                  WHERE id = $3 AND role = 'chairPerson'
              )
            ORDER BY submissions.submitted_at DESC, submissions.id DESC
        `, [userId, activityDate, req.user.id]);
        res.status(200).json({ submissions: result.rows });
    } catch (err) {
        console.error('Unable to fetch faculty submissions for chairperson:', err);
        res.status(500).json({ error: 'Unable to load async activity submissions.' });
    }
});

userTicketsRouter.get('/getAsyncScheduleSubmissionProof/:submissionId', async function(req, res) {
    if (req.user.role !== 'chairPerson') {
        return res.status(403).json({ error: 'You are not authorized to view department proofs.' });
    }
    const submissionId = Number(req.params.submissionId);
    if (!Number.isSafeInteger(submissionId) || submissionId <= 0) {
        return res.status(404).json({ error: 'Proof attachment not found.' });
    }

    try {
        const result = await pool.query(`
            SELECT submissions.proof_path
            FROM async_activity_submissions AS submissions
            JOIN users AS faculty ON faculty.id = submissions.user_id
            WHERE submissions.id = $1
              AND submissions.proof_type = 'file'
              AND faculty.role = 'facultyMember'
              AND faculty.department = (
                  SELECT department
                  FROM users
                  WHERE id = $2 AND role = 'chairPerson'
              )
        `, [submissionId, req.user.id]);
        if (!result.rows.length || !result.rows[0].proof_path) {
            return res.status(404).json({ error: 'Proof attachment not found.' });
        }

        const filePath = path.resolve(__dirname, '..', result.rows[0].proof_path);
        const uploadsRoot = `${path.resolve(asyncActivityAttachmentsDirectory)}${path.sep}`;
        if (!filePath.toLowerCase().startsWith(uploadsRoot.toLowerCase())) {
            console.error('Stored async activity proof path is outside the upload directory.');
            return res.status(500).json({ error: 'Unable to access the proof attachment.' });
        }

        res.set('Content-Disposition', 'inline');
        res.sendFile(filePath, function(err) {
            if (err) {
                if (!res.headersSent) {
                    console.error('Unable to retrieve async activity proof for chairperson:', err);
                    res.status(err.code === 'ENOENT' ? 404 : 500).json({
                        error: err.code === 'ENOENT'
                            ? 'Proof attachment is no longer available.'
                            : 'Unable to retrieve the proof attachment.'
                    });
                } else {
                    console.error('Async activity proof response failed:', err);
                }
            }
        });
    } catch (err) {
        console.error('Unable to retrieve async activity proof for chairperson:', err);
        res.status(500).json({ error: 'Unable to retrieve the proof attachment.' });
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
        return rejectUploadedFileRequest(res, req.file, 401, 'Your user session is invalid. Please sign in again.');
    }
    if (!subject || subject.length > 120) {
        return rejectUploadedFileRequest(res, req.file, 400, 'Enter a subject of 1 to 120 characters.');
    }
    if (!details || details.length > 1000) {
        return rejectUploadedFileRequest(res, req.file, 400, 'Enter details of 1 to 1000 characters.');
    }
    if (attachmentLink.length > 2048) {
        return rejectUploadedFileRequest(res, req.file, 400, 'Attachment links must be 2048 characters or shorter.');
    }
    if (req.file && attachmentLink) {
        return rejectUploadedFileRequest(res, req.file, 400, 'Choose either an uploaded file or a link, not both.');
    }
    if (attachmentLink && !isHttpLink(attachmentLink)) {
        return rejectUploadedFileRequest(res, req.file, 400, 'Enter a valid HTTP or HTTPS attachment link.');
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
        await removeUploadedFile(req.file);
        console.error('Unable to raise ticket:', err);
        res.status(500).json({ error: 'Unable to submit your ticket.' });
    }
});

async function updateUserTicketStatus(req, res, currentStatus, nextStatus, conflictMessage) {
    const ticketId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    const userId = Number(req.user.id);
    if (!ticketId || ticketId.length > 255) {
        return res.status(404).json({ error: 'Ticket not found.' });
    }
    if (!Number.isSafeInteger(userId) || userId <= 0) {
        return res.status(401).json({ error: 'Your user session is invalid. Please sign in again.' });
    }

    try {
        const result = await pool.query(`
            UPDATE tickets
            SET ticket_status = $3
            WHERE id = $1
              AND ticket_name = $2
              AND ticket_status = $4
            RETURNING id, ticket_status AS status
        `, [ticketId, userId, nextStatus, currentStatus]);
        if (result.rowCount) {
            return res.status(200).json({ ticket: result.rows[0] });
        }

        const existing = await pool.query(`
            SELECT ticket_status AS status
            FROM tickets
            WHERE id = $1
              AND ticket_name = $2
        `, [ticketId, userId]);
        if (!existing.rowCount) {
            return res.status(404).json({ error: 'Ticket not found.' });
        }
        return res.status(409).json({ error: conflictMessage });
    } catch (err) {
        console.error('Unable to update ticket submission status:', err);
        return res.status(500).json({ error: 'Unable to update the ticket status.' });
    }
}

userTicketsRouter.post('/myTickets/:id/withdraw', function(req, res) {
    return updateUserTicketStatus(req, res, 'Pending', 'Withdrawn', 'Only pending tickets can be withdrawn.');
});

userTicketsRouter.post('/myTickets/:id/resubmit', function(req, res) {
    return updateUserTicketStatus(req, res, 'Withdrawn', 'Pending', 'Only withdrawn tickets can be resubmitted.');
});

userTicketsRouter.get('/myAsyncSchedules', async function(req, res) {
    try {
        const result = await pool.query(`
            SELECT id,
                   schedule_year AS "scheduleYear",
                   TO_CHAR(specific_date, 'YYYY-MM-DD') AS "specificDate",
                   day_of_week AS "dayOfWeek",
                   TO_CHAR(start_time, 'HH24:MI') AS "startTime",
                   TO_CHAR(end_time, 'HH24:MI') AS "endTime",
                   schedule_text AS "scheduleText"
            FROM user_async_schedules
            WHERE user_id = $1
            ORDER BY schedule_year DESC,
                     CASE day_of_week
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
    const uploadYear = new Date().getFullYear();
    const schedulesToSave = schedules.flatMap(schedule => {
        const scheduleYears = schedule.scheduleYears.length
            ? schedule.scheduleYears
            : [uploadYear];
        return scheduleYears.map(scheduleYear => ({ ...schedule, scheduleYear }));
    });
    const availableYears = Array.from(new Set(
        schedulesToSave.map(schedule => schedule.scheduleYear)
    )).sort((left, right) => left - right);

    let client;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        await client.query(
            'DELETE FROM user_async_schedules WHERE user_id = $1 AND specific_date IS NULL',
            [userId]
        );

        for (const schedule of schedulesToSave) {
            await client.query(`
                INSERT INTO user_async_schedules(
                    user_id,
                    schedule_year,
                    day_of_week,
                    start_time,
                    end_time,
                    schedule_text
                )
                VALUES($1, $2, $3, $4, $5, $6)
            `, [
                userId,
                schedule.scheduleYear,
                schedule.dayOfWeek,
                schedule.startTime,
                schedule.endTime,
                schedule.scheduleText
            ]);
        }

        await client.query('COMMIT');
        res.status(201).json({
            message: 'Async schedule saved.',
            count: schedules.length,
            years: availableYears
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

function getWeekdayFromDate(dateValue) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateValue)) return null;
    const date = new Date(`${dateValue}T00:00:00Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== dateValue) return null;
    return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][date.getUTCDay()];
}

userTicketsRouter.get('/myAsyncActivities', async function(req, res) {
    try {
        const result = await pool.query(`
            SELECT id,
                   course_code AS "courseCode",
                   TO_CHAR(activity_date, 'YYYY-MM-DD') AS "activityDate",
                   activity_title AS "activityTitle",
                   description,
                   schedule_day AS "scheduleDay",
                   TO_CHAR(schedule_start_time, 'HH24:MI') AS "scheduleStart",
                   TO_CHAR(schedule_end_time, 'HH24:MI') AS "scheduleEnd",
                   schedule_text AS "scheduleText",
                   proof_type AS "proofType",
                   proof_link AS "proofLink",
                   proof_name AS "proofName",
                   TO_CHAR(submitted_at, 'YYYY-MM-DD HH24:MI') AS "submittedAt"
            FROM async_activity_submissions
            WHERE user_id = $1
            ORDER BY submitted_at DESC, id DESC
            LIMIT 100
        `, [req.user.id]);
        res.status(200).json({ submissions: result.rows });
    } catch (err) {
        console.error('Unable to fetch async activity submissions:', err);
        res.status(500).json({ error: 'Unable to load your submissions.' });
    }
});

userTicketsRouter.get('/myAsyncActivities/:id/proof', async function(req, res) {
    const submissionId = Number(req.params.id);
    if (!Number.isSafeInteger(submissionId) || submissionId <= 0) {
        return res.status(404).json({ error: 'Proof attachment not found.' });
    }

    try {
        const result = await pool.query(`
            SELECT proof_path, proof_name
            FROM async_activity_submissions
            WHERE id = $1
              AND user_id = $2
              AND proof_type = 'file'
        `, [submissionId, req.user.id]);
        if (!result.rows.length || !result.rows[0].proof_path) {
            return res.status(404).json({ error: 'Proof attachment not found.' });
        }

        const filePath = path.resolve(__dirname, '..', result.rows[0].proof_path);
        const uploadsRoot = `${path.resolve(asyncActivityAttachmentsDirectory)}${path.sep}`;
        if (!filePath.toLowerCase().startsWith(uploadsRoot.toLowerCase())) {
            console.error('Stored async activity proof path is outside the upload directory.');
            return res.status(500).json({ error: 'Unable to access the proof attachment.' });
        }

        const sendFile = req.query.view === '1'
            ? function(callback) {
                res.set('Content-Disposition', 'inline');
                res.sendFile(filePath, callback);
            }
            : function(callback) {
                res.download(filePath, result.rows[0].proof_name || 'proof', callback);
            };

        sendFile(function(err) {
            if (err) {
                if (!res.headersSent) {
                    console.error('Unable to retrieve async activity proof:', err);
                    res.status(err.code === 'ENOENT' ? 404 : 500).json({
                        error: err.code === 'ENOENT'
                            ? 'Proof attachment is no longer available.'
                            : 'Unable to retrieve the proof attachment.'
                    });
                } else {
                    console.error('Async activity proof response failed:', err);
                }
            }
        });
    } catch (err) {
        console.error('Unable to retrieve async activity proof:', err);
        res.status(500).json({ error: 'Unable to retrieve the proof attachment.' });
    }
});

userTicketsRouter.post('/submitAsyncActivity', handleAsyncActivityUpload, async function(req, res) {
    const userId = Number(req.user.id);
    if (!Number.isSafeInteger(userId) || userId <= 0) {
        return rejectUploadedFileRequest(res, req.file, 401, 'Your user session is invalid. Please sign in again.');
    }

    const courseCode = typeof req.body.courseCode === 'string' ? req.body.courseCode.trim() : '';
    const activityDate = typeof req.body.activityDate === 'string' ? req.body.activityDate : '';
    const activityTitle = typeof req.body.activityTitle === 'string' ? req.body.activityTitle.trim() : '';
    const description = typeof req.body.description === 'string' ? req.body.description.trim() : '';
    const proofType = typeof req.body.proofType === 'string' ? req.body.proofType : '';
    const proofLink = typeof req.body.proofLink === 'string' ? req.body.proofLink.trim() : '';
    const scheduleId = Number(req.body.scheduleId);
    const scheduleDay = getWeekdayFromDate(activityDate);

    if (!courseCode || courseCode.length > 40) {
        return rejectUploadedFileRequest(res, req.file, 400, 'Enter a course code of 1 to 40 characters.');
    }
    if (!scheduleDay) {
        return rejectUploadedFileRequest(res, req.file, 400, 'Choose a valid activity date.');
    }
    if (!activityTitle || activityTitle.length > 140) {
        return rejectUploadedFileRequest(res, req.file, 400, 'Enter an activity title of 1 to 140 characters.');
    }
    if (description.length > 800) {
        return rejectUploadedFileRequest(res, req.file, 400, 'Description must be 800 characters or shorter.');
    }
    if (!Number.isSafeInteger(scheduleId) || scheduleId <= 0) {
        return rejectUploadedFileRequest(res, req.file, 400, 'Choose an async schedule entry.');
    }

    let proofPath = null;
    let proofName = null;
    let normalizedProofLink = null;
    if (proofType === 'file') {
        if (!req.file || proofLink) {
            return rejectUploadedFileRequest(res, req.file, 400, 'Choose one proof attachment or link.');
        }
        proofPath = path.relative(path.join(__dirname, '..'), req.file.path).replace(/\\/g, '/');
        proofName = path.basename(req.file.originalname).slice(0, 255);
    } else if (proofType === 'link') {
        if (req.file || !proofLink || proofLink.length > 2048 || !isHttpLink(proofLink)) {
            return rejectUploadedFileRequest(res, req.file, 400, 'Enter one valid HTTP or HTTPS proof link.');
        }
        normalizedProofLink = proofLink;
    } else {
        return rejectUploadedFileRequest(res, req.file, 400, 'Choose either an attachment or a proof link.');
    }

    let client;
    let transactionStarted = false;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        transactionStarted = true;

        const result = await client.query(`
            INSERT INTO async_activity_submissions(
                user_id,
                async_schedule_id,
                schedule_day,
                schedule_start_time,
                schedule_end_time,
                schedule_text,
                course_code,
                activity_date,
                activity_title,
                description,
                proof_type,
                proof_path,
                proof_link,
                proof_name
            )
            SELECT $1,
                   schedule.id,
                   schedule.day_of_week,
                   schedule.start_time,
                   schedule.end_time,
                   schedule.schedule_text,
                   $4,
                   $5::date,
                   $6,
                   $7,
                   $8,
                   $9,
                   $10,
                   $11
            FROM user_async_schedules AS schedule
            WHERE schedule.id = $2
              AND schedule.user_id = $1
              AND schedule.day_of_week = $3
              AND schedule.schedule_year = EXTRACT(YEAR FROM $5::date)::INT
              AND (schedule.specific_date IS NULL OR schedule.specific_date = $5::date)
            RETURNING id
        `, [
            userId,
            scheduleId,
            scheduleDay,
            courseCode,
            activityDate,
            activityTitle,
            description || null,
            proofType,
            proofPath,
            normalizedProofLink,
            proofName
        ]);

        if (!result.rows.length) {
            await client.query('ROLLBACK');
            transactionStarted = false;
            return rejectUploadedFileRequest(
                res,
                req.file,
                400,
                'Choose an async schedule entry that matches the activity date.'
            );
        }

        await client.query('COMMIT');
        transactionStarted = false;

        res.status(201).json({
            message: 'Asynchronous activity submitted.',
            id: result.rows[0].id
        });
    } catch (err) {
        if (client && transactionStarted) {
            try {
                await client.query('ROLLBACK');
            } catch (rollbackError) {
                console.error('Unable to roll back async activity submission:', rollbackError);
            }
        }
        await removeUploadedFile(req.file);
        console.error('Unable to submit async activity:', err);
        res.status(500).json({ error: 'Unable to submit your asynchronous activity.' });
    } finally {
        if (client) {
            client.release();
        }
    }
});

// Send Email message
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

const ADMIN_ACCOUNT_PAGE_SIZE = 20;

router.post('/getAdminAccounts', authorizedRole('superAdmin'), async function(req, res) {
    const body = req.body || {};
    const offset = body.offset === undefined || body.offset === null ? 0 : Number(body.offset);
    if (!Number.isSafeInteger(offset) || offset < 0) {
        return res.status(400).json({ error: 'The admin account page offset is invalid.' });
    }

    try {
        const result = await pool.query(`
            SELECT id,
                   admin_name AS "adminName",
                   admin_email AS email,
                   role
            FROM admins
            ORDER BY admin_name ASC, id ASC
            LIMIT $1 OFFSET $2
        `, [ADMIN_ACCOUNT_PAGE_SIZE + 1, offset]);
        res.status(200).json({
            admins: result.rows.slice(0, ADMIN_ACCOUNT_PAGE_SIZE),
            hasMore: result.rows.length > ADMIN_ACCOUNT_PAGE_SIZE,
            currentAdminId: Number(req.user.id)
        });
    } catch (err) {
        console.error('Unable to fetch admin accounts:', err);
        res.status(500).json({ error: 'Unable to load admin accounts.' });
    }
});

router.post('/createAdminAccount', authorizedRole('superAdmin'), async function(req, res) {
    const body = req.body || {};
    const adminName = typeof body.adminName === 'string' ? body.adminName.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = body.password;
    const role = body.role;

    if (!adminName || adminName.length > 255) {
        return res.status(400).json({ error: 'Enter an admin name of 1 to 255 characters.' });
    }
    if (email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Enter a valid admin email address up to 255 characters.' });
    }
    if (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password, 'utf8') > 72) {
        return res.status(400).json({ error: 'The password must be at least 8 characters and no more than 72 bytes.' });
    }
    if (!['admin', 'superAdmin'].includes(role)) {
        return res.status(400).json({ error: 'Select a valid admin role.' });
    }

    try {
        const passwordHash = await bcrypt.hash(password, 10);
        const result = await pool.query(`
            INSERT INTO admins(admin_name, admin_email, admin_password, role)
            VALUES($1, $2, $3, $4)
            RETURNING id,
                      admin_name AS "adminName",
                      admin_email AS email,
                      role
        `, [adminName, email, passwordHash, role]);
        res.status(201).json({ admin: result.rows[0] });
    } catch (err) {
        if (err.code === '23505') {
            return res.status(409).json({ error: 'An admin account with that email already exists.' });
        }
        console.error('Unable to create admin account:', err);
        res.status(500).json({ error: 'Unable to create the admin account.' });
    }
});

router.post('/updateAdminAccount', authorizedRole('superAdmin'), async function(req, res) {
    const body = req.body || {};
    const adminId = Number(body.id);
    const adminName = typeof body.adminName === 'string' ? body.adminName.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = body.password === undefined || body.password === null ? '' : body.password;
    const role = body.role;

    if (!Number.isSafeInteger(adminId) || adminId <= 0) {
        return res.status(400).json({ error: 'The admin account identifier is invalid.' });
    }
    if (!adminName || adminName.length > 255) {
        return res.status(400).json({ error: 'Enter an admin name of 1 to 255 characters.' });
    }
    if (email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Enter a valid admin email address up to 255 characters.' });
    }
    if (typeof password !== 'string' || (password && (password.length < 8 || Buffer.byteLength(password, 'utf8') > 72))) {
        return res.status(400).json({ error: 'A new password must be at least 8 characters and no more than 72 bytes.' });
    }
    if (!['admin', 'superAdmin'].includes(role)) {
        return res.status(400).json({ error: 'Select a valid admin role.' });
    }

    let client;
    try {
        const passwordHash = password ? await bcrypt.hash(password, 10) : null;
        client = await pool.connect();
        await client.query('BEGIN');
        const superAdmins = await client.query(`
            SELECT id
            FROM admins
            WHERE role = 'superAdmin'
            ORDER BY id
            FOR UPDATE
        `);
        const existing = await client.query('SELECT id, role FROM admins WHERE id = $1 FOR UPDATE', [adminId]);
        if (!existing.rowCount) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'The admin account no longer exists.' });
        }
        if (adminId === Number(req.user.id) && role !== 'superAdmin') {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'You cannot remove your own superAdmin role.' });
        }
        if (existing.rows[0].role === 'superAdmin' && role !== 'superAdmin' && superAdmins.rowCount <= 1) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'At least one superAdmin account must remain.' });
        }

        const query = passwordHash
            ? `
                UPDATE admins
                SET admin_name = $2,
                    admin_email = $3,
                    role = $4,
                    admin_password = $5
                WHERE id = $1
            `
            : `
                UPDATE admins
                SET admin_name = $2,
                    admin_email = $3,
                    role = $4
                WHERE id = $1
            `;
        const values = passwordHash
            ? [adminId, adminName, email, role, passwordHash]
            : [adminId, adminName, email, role];
        await client.query(query, values);
        await client.query('COMMIT');
        res.status(200).json({ message: 'Admin account updated.' });
    } catch (err) {
        if (client) {
            try {
                await client.query('ROLLBACK');
            } catch (rollbackError) {
                console.error('Unable to roll back admin account update:', rollbackError);
            }
        }
        if (err.code === '23505') {
            return res.status(409).json({ error: 'An admin account with that email already exists.' });
        }
        console.error('Unable to update admin account:', err);
        res.status(500).json({ error: 'Unable to update the admin account.' });
    } finally {
        if (client) client.release();
    }
});

router.post('/removeAdminAccount', authorizedRole('superAdmin'), async function(req, res) {
    const adminId = Number(req.body && req.body.id);
    if (!Number.isSafeInteger(adminId) || adminId <= 0) {
        return res.status(400).json({ error: 'The admin account identifier is invalid.' });
    }
    if (adminId === Number(req.user.id)) {
        return res.status(409).json({ error: 'You cannot remove your own admin account.' });
    }

    let client;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        const superAdmins = await client.query(`
            SELECT id
            FROM admins
            WHERE role = 'superAdmin'
            ORDER BY id
            FOR UPDATE
        `);
        const existing = await client.query('SELECT id, role FROM admins WHERE id = $1 FOR UPDATE', [adminId]);
        if (!existing.rowCount) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'The admin account no longer exists.' });
        }
        if (existing.rows[0].role === 'superAdmin' && superAdmins.rowCount <= 1) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'At least one superAdmin account must remain.' });
        }

        await client.query('DELETE FROM admins WHERE id = $1', [adminId]);
        await client.query('COMMIT');
        res.status(200).json({ message: 'Admin account removed.' });
    } catch (err) {
        if (client) {
            try {
                await client.query('ROLLBACK');
            } catch (rollbackError) {
                console.error('Unable to roll back admin account removal:', rollbackError);
            }
        }
        console.error('Unable to remove admin account:', err);
        res.status(500).json({ error: 'Unable to remove the admin account.' });
    } finally {
        if (client) client.release();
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

router.post('/bulkAddAccounts', authorizedRole('superAdmin'), handleBulkAccountUpload, async function(req, res) {
    if (!req.file) {
        return res.status(400).json({ error: 'Choose an Excel workbook to upload.' });
    }

    let workbook;
    try {
        workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(req.file.buffer);
    } catch (err) {
        return res.status(400).json({ error: 'The uploaded file is not a readable .xlsx workbook.' });
    }

    const worksheet = workbook.worksheets[0];
    if (!worksheet) {
        return res.status(400).json({ error: 'The workbook must contain a worksheet.' });
    }

    const normalizeHeader = value => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const requiredHeaders = ['faculty name', 'email address', 'department', 'role'];
    const readCell = (row, column, trim = true) => {
        if (!column) return '';
        const cell = row.getCell(column);
        const valueCell = cell.master || cell;
        const value = valueCell.text || (
            typeof valueCell.value === 'string' || typeof valueCell.value === 'number'
                ? valueCell.value
                : ''
        );
        const text = String(value);
        return trim ? text.trim() : text;
    };
    let headerRowNumber = 0;
    let headerColumns = new Map();
    let duplicateHeaders = new Set();
    let bestHeaderMatchCount = -1;

    for (let rowNumber = 1; rowNumber <= worksheet.rowCount; rowNumber += 1) {
        const row = worksheet.getRow(rowNumber);
        const columns = new Map();
        const duplicates = new Set();
        for (let column = 1; column <= worksheet.columnCount; column += 1) {
            const cell = row.getCell(column);
            if (cell.master && cell.master.address !== cell.address) continue;
            const header = normalizeHeader(readCell(row, column));
            if (!header) continue;
            if (columns.has(header)) duplicates.add(header);
            columns.set(header, column);
        }

        const matchCount = requiredHeaders.filter(header => columns.has(header)).length;
        if (matchCount > bestHeaderMatchCount) {
            bestHeaderMatchCount = matchCount;
            headerColumns = columns;
            duplicateHeaders = duplicates;
        }
        if (matchCount === requiredHeaders.length) {
            headerRowNumber = rowNumber;
            headerColumns = columns;
            duplicateHeaders = duplicates;
            break;
        }
    }

    const missingHeaders = requiredHeaders.filter(header => !headerColumns.has(header));
    if (!headerRowNumber) {
        return res.status(400).json({
            error: `Missing required column${missingHeaders.length === 1 ? '' : 's'}: ${missingHeaders.join(', ')}.`
        });
    }
    const ambiguousHeaders = requiredHeaders.concat('password').filter(header => duplicateHeaders.has(header));
    if (ambiguousHeaders.length) {
        return res.status(400).json({
            error: `The header row contains duplicate column${ambiguousHeaders.length === 1 ? '' : 's'}: ${ambiguousHeaders.join(', ')}.`
        });
    }

    let departments;
    try {
        const result = await pool.query('SELECT id, department_name FROM departments');
        departments = new Map(result.rows.map(department => [
            String(department.department_name).trim().toLowerCase(),
            department.id
        ]));
    } catch (err) {
        console.error('Unable to load departments for bulk account import:', err);
        return res.status(500).json({ error: 'Unable to validate the workbook departments.' });
    }

    const roleValues = new Map([
        ['facultymember', 'facultyMember'],
        ['chairperson', 'chairPerson']
    ]);
    const accounts = [];
    const errors = [];
    let invalidRowCount = 0;
    const workbookEmails = new Set();

    for (let rowNumber = headerRowNumber + 1; rowNumber <= worksheet.rowCount; rowNumber += 1) {
        const row = worksheet.getRow(rowNumber);
        let hasValues = false;
        for (let column = 1; column <= worksheet.columnCount; column += 1) {
            if (readCell(row, column)) {
                hasValues = true;
                break;
            }
        }
        if (!hasValues) continue;

        const facultyName = readCell(row, headerColumns.get('faculty name'));
        const email = readCell(row, headerColumns.get('email address')).toLowerCase();
        const departmentName = readCell(row, headerColumns.get('department'));
        const roleText = readCell(row, headerColumns.get('role')).toLowerCase().replace(/[\s_-]+/g, '');
        const password = readCell(row, headerColumns.get('password'), false);
        const issues = [];

        if (!facultyName || facultyName.length > 255) issues.push('faculty name is required and must be 255 characters or fewer');
        if (email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) issues.push('a valid email address is required');
        if (!departmentName || !departments.has(departmentName.toLowerCase())) issues.push(`department "${departmentName}" does not match a configured department`);
        if (!roleValues.has(roleText)) issues.push('role must be Faculty Member or Chair Person');
        if (password && (Array.from(password).length < 8 || Buffer.byteLength(password, 'utf8') > 72)) {
            issues.push('passwords must be at least 8 characters and no more than 72 bytes');
        }
        if (email && workbookEmails.has(email)) issues.push('email address is repeated in the workbook');
        if (email) workbookEmails.add(email);

        if (issues.length) {
            invalidRowCount += 1;
            if (errors.length < 20) errors.push(`Row ${rowNumber}: ${issues.join('; ')}.`);
            continue;
        }

        accounts.push({
            facultyName,
            email,
            departmentId: departments.get(departmentName.toLowerCase()),
            role: roleValues.get(roleText),
            password: password || crypto.randomBytes(18).toString('hex'),
            generatedPassword: !password
        });
    }

    if (!accounts.length && !errors.length) {
        return res.status(400).json({ error: 'The workbook contains no account rows to import.' });
    }
    if (errors.length) {
        const moreErrors = invalidRowCount > errors.length ? ' Additional invalid rows may exist.' : '';
        return res.status(400).json({
            error: `Correct the workbook rows before importing: ${errors.join(' ')}${moreErrors}`
        });
    }

    let client;
    let transactionStarted = false;
    const insertedAccounts = [];
    let skipped = 0;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        transactionStarted = true;

        const existing = await client.query(
            'SELECT LOWER(email) AS normalized_email FROM users WHERE LOWER(email) = ANY($1::text[])',
            [accounts.map(account => account.email)]
        );
        const existingEmails = new Set(existing.rows.map(row => row.normalized_email));

        for (const account of accounts) {
            if (existingEmails.has(account.email)) {
                skipped += 1;
                continue;
            }
            const passwordHash = await bcrypt.hash(account.password, 10);
            const result = await client.query(`
                INSERT INTO users(faculty_name, email, password, department, role)
                VALUES ($1, $2, $3, $4, $5)
                ON CONFLICT (email) DO NOTHING
                RETURNING id
            `, [account.facultyName, account.email, passwordHash, account.departmentId, account.role]);
            if (result.rowCount) insertedAccounts.push(account);
            else skipped += 1;
        }

        await client.query('COMMIT');
        transactionStarted = false;
    } catch (err) {
        if (client && transactionStarted) {
            try {
                await client.query('ROLLBACK');
            } catch (rollbackError) {
                console.error('Unable to roll back bulk account import:', rollbackError);
            }
        }
        console.error('Unable to import faculty accounts:', err);
        return res.status(500).json({ error: 'Unable to import faculty accounts.' });
    } finally {
        if (client) client.release();
    }

    const passwordEmailFailures = [];
    for (const account of insertedAccounts) {
        if (!account.generatedPassword) continue;
        try {
            await emailMessage.sendMail({
                from: `"ODCI Admin" <${process.env.SUPER_ADMIN_EMAIL}>`,
                to: account.email,
                subject: 'Your ODCI faculty account',
                text: `Hello ${account.facultyName},\n\nYour ODCI faculty account has been created. Use the following password to sign in:\n\n${account.password}\n\nIf you need help, contact your department administrator.`
            });
        } catch (err) {
            console.error(`Unable to email the initial password to ${account.email}:`, err);
            passwordEmailFailures.push(account.email);
        }
    }

    return res.status(200).json({
        imported: insertedAccounts.length,
        skipped,
        passwordEmailFailures
    });
});

// Get users list
const ACCOUNT_PAGE_SIZE = 20;

router.post('/getUsersList', async function(req, res) {
    const body = req.body || {};
    const offset = body.offset === undefined || body.offset === null ? 0 : Number(body.offset);
    const departmentValue = body.department;
    const departmentId = departmentValue === undefined || departmentValue === null || departmentValue === ''
        ? null
        : Number(departmentValue);

    if (!Number.isSafeInteger(offset) || offset < 0) {
        return res.status(400).json({ error: 'The account page offset is invalid.' });
    }
    if (departmentId !== null && (!Number.isSafeInteger(departmentId) || departmentId <= 0)) {
        return res.status(400).json({ error: 'The selected department is invalid.' });
    }

    try {
        const result = await pool.query(`
            SELECT users.id,
                   users.faculty_name,
                   users.email,
                   users.department,
                   departments.department_name,
                   users.role,
                   TO_CHAR(users.joined_date, 'YYYY-MM-DD') AS joined_date
            FROM users
            LEFT JOIN departments ON departments.id = users.department
            WHERE ($1::integer IS NULL OR users.department = $1)
            ORDER BY users.faculty_name ASC, users.id ASC
            LIMIT $3 OFFSET $2
        `, [departmentId, offset, ACCOUNT_PAGE_SIZE + 1]);

        res.status(200).json({
            users: result.rows.slice(0, ACCOUNT_PAGE_SIZE),
            hasMore: result.rows.length > ACCOUNT_PAGE_SIZE
        });
    } catch (err) {
        console.error('Unable to fetch accounts:', err);
        res.status(500).json({ error: 'Unable to load accounts.' });
    }
});

// Update user account
router.post('/updateUser', async function(req, res) {
    const body = req.body || {};
    const userId = Number(body.id);
    const facultyName = typeof body.facultyName === 'string' ? body.facultyName.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    const departmentValue = body.department;
    const departmentId = departmentValue === undefined || departmentValue === null || departmentValue === ''
        ? null
        : Number(departmentValue);
    const role = body.role;
    const password = body.password === undefined || body.password === null ? '' : body.password;

    if (!Number.isSafeInteger(userId) || userId <= 0) {
        return res.status(400).json({ error: 'The account identifier is invalid.' });
    }
    if (!facultyName || facultyName.length > 255) {
        return res.status(400).json({ error: 'Enter a faculty name up to 255 characters.' });
    }
    if (email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Enter a valid email address up to 255 characters.' });
    }
    if (departmentId !== null && (!Number.isSafeInteger(departmentId) || departmentId <= 0)) {
        return res.status(400).json({ error: 'Select a valid department.' });
    }
    if (!['facultyMember', 'chairPerson'].includes(role)) {
        return res.status(400).json({ error: 'Select a valid account role.' });
    }
    if (typeof password !== 'string' || (password && (password.length < 8 || Buffer.byteLength(password, 'utf8') > 72))) {
        return res.status(400).json({ error: 'A new password must be at least 8 characters and no more than 72 bytes.' });
    }

    try {
        let result;
        if (password) {
            const passwordHash = await bcrypt.hash(password, 10);
            result = await pool.query(`
                UPDATE users
                SET faculty_name = $2,
                    email = $3,
                    department = $4,
                    role = $5,
                    password = $6
                WHERE id = $1
                RETURNING id
            `, [userId, facultyName, email, departmentId, role, passwordHash]);
        } else {
            result = await pool.query(`
                UPDATE users
                SET faculty_name = $2,
                    email = $3,
                    department = $4,
                    role = $5
                WHERE id = $1
                RETURNING id
            `, [userId, facultyName, email, departmentId, role]);
        }

        if (!result.rowCount) {
            return res.status(404).json({ error: 'The account no longer exists.' });
        }
        res.status(200).json({ message: 'Account updated.' });
    } catch (err) {
        if (err.code === '23505') {
            return res.status(409).json({ error: 'That email address is already in use.' });
        }
        if (err.code === '23503') {
            return res.status(400).json({ error: 'Select a valid department.' });
        }
        console.error('Unable to update account:', err);
        res.status(500).json({ error: 'Unable to update account.' });
    }
});

// Remove user
router.post('/removeUser', async function(req, res) {
    const userId = Number(req.body && req.body.id);
    if (!Number.isSafeInteger(userId) || userId <= 0) {
        return res.status(400).json({ error: 'The account identifier is invalid.' });
    }

    try {
        const result = await pool.query('DELETE FROM users WHERE id = $1', [userId]);
        if (!result.rowCount) {
            return res.status(404).json({ error: 'The account no longer exists.' });
        }
        res.status(200).json({ message: 'Account removed.' });
    } catch (err) {
        console.error('Unable to remove account:', err);
        res.status(500).json({ error: 'Unable to remove account.' });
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
        console.error('Unable to fetch departments:', err);
        res.status(500).json({ error: 'Unable to load departments.' });
    }
});

router.get('/getReportsAnalytics', async function(req, res) {
    const period = req.query.period;
    const departmentValue = req.query.departmentId;
    const departmentId = departmentValue === undefined || departmentValue === '' || departmentValue === 'ALL'
        ? null
        : typeof departmentValue === 'string' ? Number(departmentValue) : NaN;

    if (!['Weekly', 'Monthly'].includes(period)) {
        return res.status(400).json({ error: 'Choose a valid reporting period.' });
    }
    if (departmentId !== null && (!Number.isSafeInteger(departmentId) || departmentId <= 0)) {
        return res.status(400).json({ error: 'Choose a valid department.' });
    }

    try {
        const departmentResult = await pool.query(`
            SELECT id, department_name AS name
            FROM departments
            ORDER BY department_name ASC, id ASC
        `);
        const departmentOptions = departmentResult.rows;
        if (departmentId !== null && !departmentOptions.some(department => department.id === departmentId)) {
            return res.status(400).json({ error: 'The selected department does not exist.' });
        }

        const result = await pool.query(`
            WITH bounds AS (
                SELECT CASE
                           WHEN $1 = 'Weekly' THEN date_trunc('week', CURRENT_DATE)::date - 21
                           ELSE date_trunc('year', CURRENT_DATE)::date
                       END AS start_date,
                       CASE
                           WHEN $1 = 'Weekly' THEN date_trunc('week', CURRENT_DATE)::date
                           ELSE date_trunc('month', CURRENT_DATE)::date
                       END AS current_period_start,
                       CURRENT_DATE::date AS end_date
            ),
            calendar AS (
                SELECT generated.generated_date::date AS activity_date
                FROM bounds
                CROSS JOIN LATERAL generate_series(
                    bounds.start_date,
                    bounds.end_date,
                    INTERVAL '1 day'
                ) AS generated(generated_date)
            ),
            periods AS (
                SELECT DISTINCT CASE
                           WHEN $1 = 'Weekly' THEN date_trunc('week', activity_date)::date
                           ELSE date_trunc('month', activity_date)::date
                       END AS period_start
                FROM calendar
            ),
            selected_departments AS (
                SELECT id, department_name
                FROM departments
                WHERE $2::integer IS NULL OR id = $2::integer
            ),
            expected AS (
                SELECT CASE
                           WHEN $1 = 'Weekly' THEN date_trunc('week', calendar.activity_date)::date
                           ELSE date_trunc('month', calendar.activity_date)::date
                       END AS period_start,
                       users.department AS department_id,
                       COUNT(*)::integer AS expected
                FROM calendar
                JOIN user_async_schedules AS schedules
                  ON schedules.schedule_year = EXTRACT(YEAR FROM calendar.activity_date)::integer
                 AND (schedules.specific_date IS NULL
                      OR schedules.specific_date = calendar.activity_date)
                 AND schedules.day_of_week = CASE EXTRACT(ISODOW FROM calendar.activity_date)::integer
                     WHEN 1 THEN 'Monday'
                     WHEN 2 THEN 'Tuesday'
                     WHEN 3 THEN 'Wednesday'
                     WHEN 4 THEN 'Thursday'
                     WHEN 5 THEN 'Friday'
                     WHEN 6 THEN 'Saturday'
                     ELSE 'Sunday'
                 END
                JOIN users ON users.id = schedules.user_id
                WHERE users.role = 'facultyMember'
                  AND ($2::integer IS NULL OR users.department = $2::integer)
                GROUP BY 1, 2
            ),
            submissions AS (
                SELECT CASE
                           WHEN $1 = 'Weekly' THEN date_trunc('week', submissions.activity_date)::date
                           ELSE date_trunc('month', submissions.activity_date)::date
                       END AS period_start,
                       users.department AS department_id,
                       COUNT(*)::integer AS submitted,
                       COUNT(*) FILTER (
                           WHERE submissions.submitted_at::date <= submissions.activity_date
                       )::integer AS on_time
                FROM async_activity_submissions AS submissions
                JOIN users ON users.id = submissions.user_id
                CROSS JOIN bounds
                WHERE submissions.activity_date BETWEEN bounds.start_date AND bounds.end_date
                  AND users.role = 'facultyMember'
                  AND ($2::integer IS NULL OR users.department = $2::integer)
                GROUP BY 1, 2
            )
            SELECT periods.period_start,
                   CASE
                       WHEN $1 = 'Weekly' THEN TO_CHAR(periods.period_start, 'Mon DD')
                       ELSE TO_CHAR(periods.period_start, 'Mon')
                   END AS period_label,
                   bounds.current_period_start,
                   bounds.end_date AS report_date,
                   selected_departments.id AS department_id,
                   selected_departments.department_name AS department_name,
                   COALESCE(expected.expected, 0) AS expected,
                   COALESCE(submissions.submitted, 0) AS submitted,
                   COALESCE(submissions.on_time, 0) AS on_time
            FROM periods
            CROSS JOIN selected_departments
            CROSS JOIN bounds
            LEFT JOIN expected
              ON expected.period_start = periods.period_start
             AND expected.department_id = selected_departments.id
            LEFT JOIN submissions
              ON submissions.period_start = periods.period_start
             AND submissions.department_id = selected_departments.id
            ORDER BY periods.period_start ASC, selected_departments.department_name ASC
        `, [period, departmentId]);

        const currentPeriodStart = result.rows.length
            ? result.rows[0].current_period_start
            : null;
        const reportDate = result.rows.length
            ? result.rows[0].report_date
            : new Date().toISOString().slice(0, 10);
        const departmentStats = new Map();
        const trendStats = new Map();

        result.rows.forEach(row => {
            const periodStart = String(row.period_start);
            let trend = trendStats.get(periodStart);
            if (!trend) {
                trend = {
                    periodStart,
                    label: row.period_label,
                    expected: 0,
                    submitted: 0,
                    onTime: 0
                };
                trendStats.set(periodStart, trend);
            }
            trend.expected += row.expected;
            trend.submitted += row.submitted;
            trend.onTime += row.on_time;

            let department = departmentStats.get(row.department_id);
            if (!department) {
                department = {
                    id: row.department_id,
                    name: row.department_name,
                    expected: 0,
                    submitted: 0,
                    onTime: 0
                };
                departmentStats.set(row.department_id, department);
            }
            if (periodStart === String(currentPeriodStart)) {
                department.expected = row.expected;
                department.submitted = row.submitted;
                department.onTime = row.on_time;
            }
        });

        const departments = Array.from(departmentStats.values()).map(department => ({
            ...department,
            completionRate: department.expected
                ? Math.min(department.onTime / department.expected, 1) * 100
                : null
        }));

        res.status(200).json({
            period,
            reportDate,
            currentPeriodStart,
            departments,
            departmentOptions,
            trends: Array.from(trendStats.values())
        });
    } catch (err) {
        console.error('Unable to build reports analytics:', err);
        res.status(500).json({ error: 'Unable to load reports analytics.' });
    }
});

router.get('/getDepartmentUsers', async function(req, res) {
    const departmentId = Number(req.query.departmentId);
    const period = req.query.period;
    if (!Number.isSafeInteger(departmentId) || departmentId <= 0) {
        return res.status(400).json({ error: 'Choose a valid department.' });
    }
    if (!['Weekly', 'Monthly'].includes(period)) {
        return res.status(400).json({ error: 'Choose a valid reporting period.' });
    }

    try {
        const result = await pool.query(`
            WITH bounds AS (
                SELECT CASE
                           WHEN $2 = 'Weekly' THEN date_trunc('week', CURRENT_DATE)::date
                           ELSE date_trunc('month', CURRENT_DATE)::date
                       END AS start_date,
                       CURRENT_DATE::date AS end_date
            ),
            calendar AS (
                SELECT generated.generated_date::date AS activity_date
                FROM bounds
                CROSS JOIN LATERAL generate_series(
                    bounds.start_date,
                    bounds.end_date,
                    INTERVAL '1 day'
                ) AS generated(generated_date)
            ),
            expected AS (
                SELECT users.id AS user_id,
                       COUNT(*)::integer AS expected
                FROM calendar
                JOIN user_async_schedules AS schedules
                  ON schedules.schedule_year = EXTRACT(YEAR FROM calendar.activity_date)::integer
                 AND (schedules.specific_date IS NULL
                      OR schedules.specific_date = calendar.activity_date)
                 AND schedules.day_of_week = CASE EXTRACT(ISODOW FROM calendar.activity_date)::integer
                     WHEN 1 THEN 'Monday'
                     WHEN 2 THEN 'Tuesday'
                     WHEN 3 THEN 'Wednesday'
                     WHEN 4 THEN 'Thursday'
                     WHEN 5 THEN 'Friday'
                     WHEN 6 THEN 'Saturday'
                     ELSE 'Sunday'
                 END
                JOIN users ON users.id = schedules.user_id
                WHERE users.department = $1
                  AND users.role = 'facultyMember'
                GROUP BY users.id
            ),
            submissions AS (
                SELECT submissions.user_id,
                       COUNT(*)::integer AS submitted,
                       COUNT(*) FILTER (
                           WHERE submissions.submitted_at::date <= submissions.activity_date
                       )::integer AS on_time
                FROM async_activity_submissions AS submissions
                JOIN users ON users.id = submissions.user_id
                CROSS JOIN bounds
                WHERE submissions.activity_date BETWEEN bounds.start_date AND bounds.end_date
                  AND users.department = $1
                  AND users.role = 'facultyMember'
                GROUP BY submissions.user_id
            )
            SELECT departments.id AS department_id,
                   departments.department_name,
                   users.id AS user_id,
                   users.faculty_name,
                   COALESCE(expected.expected, 0) AS expected,
                   COALESCE(submissions.submitted, 0) AS submitted,
                   COALESCE(submissions.on_time, 0) AS on_time
            FROM departments
            LEFT JOIN users
              ON users.department = departments.id
             AND users.role IN ('facultyMember', 'chairPerson')
            LEFT JOIN expected ON expected.user_id = users.id
            LEFT JOIN submissions ON submissions.user_id = users.id
            WHERE departments.id = $1
            ORDER BY users.faculty_name ASC, users.id ASC
        `, [departmentId, period]);
        if (!result.rows.length) {
            return res.status(404).json({ error: 'The selected department does not exist.' });
        }

        res.status(200).json({
            department: {
                id: result.rows[0].department_id,
                name: result.rows[0].department_name
            },
            users: result.rows
                .filter(row => row.user_id !== null)
                .map(row => ({
                    faculty_name: row.faculty_name,
                    expected: row.expected,
                    submitted: row.submitted,
                    onTime: row.on_time,
                    completionRate: row.expected
                        ? Math.min(row.on_time / row.expected, 1) * 100
                        : null
                }))
        });
    } catch (err) {
        console.error('Unable to fetch department users:', err);
        res.status(500).json({ error: 'Unable to load department users.' });
    }
});

router.get('/getActivityAuditLogs', async function(req, res) {
    const limit = req.query.limit === undefined ? 25 : Number(req.query.limit);
    const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
    const search = req.query.search === undefined ? '' : req.query.search;

    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        return res.status(400).json({ error: 'The activity log page size is invalid.' });
    }
    if (!Number.isSafeInteger(offset) || offset < 0) {
        return res.status(400).json({ error: 'The activity log page offset is invalid.' });
    }
    if (typeof search !== 'string' || search.length > 120) {
        return res.status(400).json({ error: 'The activity log search is invalid.' });
    }

    const searchTerm = search.trim();
    try {
        const [countResult, result] = await Promise.all([
            pool.query(`
                SELECT COUNT(*) AS total
                FROM async_activity_submissions AS submissions
                JOIN users ON users.id = submissions.user_id
                WHERE $1 = ''
                   OR POSITION(LOWER($1) IN LOWER(users.faculty_name)) > 0
                   OR POSITION(LOWER($1) IN LOWER(submissions.course_code)) > 0
                   OR POSITION(LOWER($1) IN LOWER(submissions.activity_title)) > 0
            `, [searchTerm]),
            pool.query(`
                SELECT submissions.id,
                       submissions.user_id AS "actorUserId",
                       users.faculty_name AS actor,
                       submissions.id AS "submissionId",
                       submissions.course_code AS "courseCode",
                       submissions.activity_title AS "activityTitle",
                       TO_CHAR(submissions.activity_date, 'YYYY-MM-DD') AS "activityDate",
                       submissions.proof_type AS "proofType",
                       TO_CHAR(submissions.submitted_at, 'YYYY-MM-DD HH24:MI:SS') AS "occurredAt"
                FROM async_activity_submissions AS submissions
                JOIN users ON users.id = submissions.user_id
                WHERE $1 = ''
                   OR POSITION(LOWER($1) IN LOWER(users.faculty_name)) > 0
                   OR POSITION(LOWER($1) IN LOWER(submissions.course_code)) > 0
                   OR POSITION(LOWER($1) IN LOWER(submissions.activity_title)) > 0
                ORDER BY submissions.submitted_at DESC, submissions.id DESC
                LIMIT $2 OFFSET $3
            `, [searchTerm, limit, offset])
        ]);
        const total = Number(countResult.rows[0].total);

        res.status(200).json({
            logs: result.rows,
            total,
            hasMore: offset + result.rows.length < total
        });
    } catch (err) {
        console.error('Unable to fetch activity logs:', err);
        res.status(500).json({ error: 'Unable to load activity logs.' });
    }
});

router.get('/notifications', async function(req, res) {
    try {
        const result = await pool.query(`
            WITH recent_activities AS (
                SELECT
                    'async:' || submissions.id::text AS id,
                    'New async activity submitted' AS title,
                    users.faculty_name || ' submitted ' ||
                        submissions.course_code || ' - ' || submissions.activity_title AS message,
                    'Submitted' AS timestamp_label,
                    submissions.submitted_at AS occurred_at,
                    '/admin/?view=activity-logs' AS href
                FROM async_activity_submissions AS submissions
                JOIN users ON users.id = submissions.user_id
                ORDER BY submissions.submitted_at DESC, submissions.id DESC
                LIMIT 20
            ),
            recent_tickets AS (
                SELECT
                    'ticket:' || tickets.id AS id,
                    CASE
                        WHEN tickets.ticket_subject = 'Password reset request' THEN 'Password reset requested'
                        ELSE 'New ticket request'
                    END AS title,
                    users.faculty_name || ' - ' || tickets.ticket_subject AS message,
                    'Requested' AS timestamp_label,
                    COALESCE(tickets.ticket_created_at, tickets.ticket_date::timestamp) AS occurred_at,
                    '/admin/?view=tickets' AS href
                FROM tickets
                JOIN users ON users.id = tickets.ticket_name
                WHERE tickets.ticket_status = 'Pending'
                ORDER BY tickets.ticket_date DESC, tickets.id DESC
                LIMIT 20
            ),
            recent_admin_password_resets AS (
                SELECT
                    'admin-password-reset:' || requests.id AS id,
                    'Admin password reset requested' AS title,
                    admins.admin_name || ' requested an admin password reset' AS message,
                    'Requested' AS timestamp_label,
                    requests.created_at AS occurred_at,
                    '/admin/?view=tickets' AS href
                FROM admin_password_reset_requests AS requests
                JOIN admins ON admins.id = requests.admin_id
                WHERE requests.request_status = 'Pending'
                  AND $1::boolean
                ORDER BY requests.created_at DESC, requests.id DESC
                LIMIT 20
            )
            SELECT id, title, message,
                   TO_CHAR(occurred_at, 'YYYY-MM-DD HH24:MI') AS timestamp,
                   timestamp_label AS "timestampLabel",
                   href
            FROM (
                SELECT * FROM recent_activities
                UNION ALL
                SELECT * FROM recent_tickets
                UNION ALL
                SELECT * FROM recent_admin_password_resets
            ) AS notifications
            ORDER BY occurred_at DESC, id DESC
            LIMIT 30
        `, [req.user.role === 'superAdmin']);
        res.status(200).json({ notifications: result.rows });
    } catch (err) {
        console.error('Unable to load admin notifications:', err);
        res.status(500).json({ error: 'Unable to load notifications.' });
    }
});

router.get('/getAsyncScheduleSubmissions/:userId/:activityDate', async function(req, res) {
    const userId = Number(req.params.userId);
    const activityDate = req.params.activityDate;
    if (!Number.isSafeInteger(userId) || userId <= 0 || !getWeekdayFromDate(activityDate)) {
        return res.status(400).json({ error: 'The faculty member or activity date is invalid.' });
    }

    try {
        const result = await pool.query(`
            SELECT id,
                   course_code AS "courseCode",
                   TO_CHAR(activity_date, 'YYYY-MM-DD') AS "activityDate",
                   activity_title AS "activityTitle",
                   description,
                   proof_type AS "proofType",
                   proof_link AS "proofLink",
                   proof_name AS "proofName",
                   schedule_day AS "scheduleDay",
                   TO_CHAR(schedule_start_time, 'HH24:MI') AS "scheduleStart",
                   TO_CHAR(schedule_end_time, 'HH24:MI') AS "scheduleEnd",
                   schedule_text AS "scheduleText",
                   TO_CHAR(submitted_at, 'YYYY-MM-DD HH24:MI') AS "submittedAt",
                   submitted_at::date <= activity_date AS "onTime"
            FROM async_activity_submissions
            WHERE user_id = $1
              AND activity_date = $2::date
            ORDER BY activity_date DESC, submitted_at DESC, id DESC
        `, [userId, activityDate]);
        res.status(200).json({ submissions: result.rows });
    } catch (err) {
        console.error('Unable to fetch async activity submissions for admin schedule:', err);
        res.status(500).json({ error: 'Unable to load async activity submissions.' });
    }
});

router.get('/getAsyncScheduleSubmissionProof/:submissionId', async function(req, res) {
    const submissionId = Number(req.params.submissionId);
    if (!Number.isSafeInteger(submissionId) || submissionId <= 0) {
        return res.status(404).json({ error: 'Proof attachment not found.' });
    }

    try {
        const result = await pool.query(`
            SELECT proof_path
            FROM async_activity_submissions
            WHERE id = $1
              AND proof_type = 'file'
        `, [submissionId]);
        if (!result.rows.length || !result.rows[0].proof_path) {
            return res.status(404).json({ error: 'Proof attachment not found.' });
        }

        const filePath = path.resolve(__dirname, '..', result.rows[0].proof_path);
        const uploadsRoot = `${path.resolve(asyncActivityAttachmentsDirectory)}${path.sep}`;
        if (!filePath.toLowerCase().startsWith(uploadsRoot.toLowerCase())) {
            console.error('Stored async activity proof path is outside the upload directory.');
            return res.status(500).json({ error: 'Unable to access the proof attachment.' });
        }

        res.set('Content-Disposition', 'inline');
        res.sendFile(filePath, function(err) {
            if (err) {
                if (!res.headersSent) {
                    console.error('Unable to retrieve async activity proof for admin:', err);
                    res.status(err.code === 'ENOENT' ? 404 : 500).json({
                        error: err.code === 'ENOENT'
                            ? 'Proof attachment is no longer available.'
                            : 'Unable to retrieve the proof attachment.'
                    });
                } else {
                    console.error('Async activity proof response failed:', err);
                }
            }
        });
    } catch (err) {
        console.error('Unable to retrieve async activity proof for admin:', err);
        res.status(500).json({ error: 'Unable to retrieve the proof attachment.' });
    }
});

router.post('/getAsyncScheduleSubmissionStatus', async function(req, res) {
    const body = req.body || {};
    const userIds = Array.isArray(body.userIds) ? body.userIds.map(Number) : [];
    const startDate = body.startDate;
    const endDate = body.endDate;

    if (!userIds.length || userIds.length > 100 ||
        userIds.some(userId => !Number.isSafeInteger(userId) || userId <= 0)) {
        return res.status(400).json({ error: 'The faculty list is invalid.' });
    }
    if (typeof startDate !== 'string' || typeof endDate !== 'string' ||
        !getWeekdayFromDate(startDate) || !getWeekdayFromDate(endDate) ||
        Date.parse(endDate) < Date.parse(startDate) ||
        Date.parse(endDate) - Date.parse(startDate) > 41 * 24 * 60 * 60 * 1000) {
        return res.status(400).json({ error: 'The activity date range is invalid.' });
    }

    try {
        const result = await pool.query(`
            SELECT user_id AS "userId",
                   TO_CHAR(activity_date, 'YYYY-MM-DD') AS "activityDate",
                   BOOL_OR(submitted_at::date <= activity_date) AS "onTime"
            FROM async_activity_submissions
            WHERE user_id = ANY($1::integer[])
              AND activity_date BETWEEN $2::date AND $3::date
            GROUP BY user_id, activity_date
        `, [userIds, startDate, endDate]);
        res.status(200).json({ statuses: result.rows });
    } catch (err) {
        console.error('Unable to fetch async activity submission statuses:', err);
        res.status(500).json({ error: 'Unable to load activity submission statuses.' });
    }
});

router.get('/getAsyncScheduleFaculty', authorizedRole('superAdmin'), async function(req, res) {
    try {
        const result = await pool.query(`
            SELECT users.id,
                   users.faculty_name AS "facultyName",
                   departments.department_name AS "departmentName"
            FROM users
            LEFT JOIN departments ON departments.id = users.department
            WHERE users.role = 'facultyMember'
            ORDER BY users.faculty_name ASC, users.id ASC
        `);
        res.status(200).json({ faculty: result.rows });
    } catch (err) {
        console.error('Unable to fetch faculty for async schedule assignment:', err);
        res.status(500).json({ error: 'Unable to load faculty members.' });
    }
});

router.post('/assignAsyncSchedule', authorizedRole('superAdmin'), async function(req, res) {
    const body = req.body || {};
    const userId = Number(body.userId);
    const scheduleType = body.scheduleType;
    const isSpecificDate = scheduleType === 'specificDate';
    const specificDate = isSpecificDate && typeof body.specificDate === 'string'
        ? body.specificDate
        : null;
    const scheduleYear = isSpecificDate
        ? Number(specificDate && specificDate.slice(0, 4))
        : Number(body.scheduleYear);
    const dayOfWeek = isSpecificDate
        ? getWeekdayFromDate(specificDate)
        : body.dayOfWeek;
    const startTime = body.startTime;
    const endTime = body.endTime;
    const scheduleText = typeof body.scheduleText === 'string' ? body.scheduleText.trim() : '';
    const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

    if (!Number.isSafeInteger(userId) || userId <= 0 ||
        !['recurring', 'specificDate'].includes(scheduleType) ||
        !Number.isSafeInteger(scheduleYear) || scheduleYear < 1900 || scheduleYear > 9999 ||
        (isSpecificDate && !getWeekdayFromDate(specificDate)) ||
        !weekdays.includes(dayOfWeek) ||
        (!isSpecificDate && body.specificDate != null) ||
        typeof startTime !== 'string' || !timePattern.test(startTime) ||
        typeof endTime !== 'string' || !timePattern.test(endTime) ||
        startTime >= endTime ||
        !scheduleText || scheduleText.length > 500) {
        return res.status(400).json({ error: 'The schedule details are invalid.' });
    }

    try {
        const facultyResult = await pool.query(
            "SELECT id FROM users WHERE id = $1 AND role = 'facultyMember'",
            [userId]
        );
        if (!facultyResult.rowCount) {
            return res.status(404).json({ error: 'Faculty member not found.' });
        }

        const result = await pool.query(`
            INSERT INTO user_async_schedules(
                user_id,
                schedule_year,
                specific_date,
                day_of_week,
                start_time,
                end_time,
                schedule_text
            )
            SELECT $1, $2, $7::date, $3::varchar(10), $4::time, $5::time, $6
            WHERE NOT EXISTS (
                SELECT 1
                FROM user_async_schedules
                WHERE user_id = $1
                  AND schedule_year = $2
                  AND day_of_week = $3::varchar(10)
                  AND start_time = $4::time
                  AND end_time = $5::time
                  AND schedule_text = $6
                  AND specific_date IS NOT DISTINCT FROM $7::date
            )
            RETURNING id
        `, [userId, scheduleYear, dayOfWeek, startTime, endTime, scheduleText, specificDate]);
        if (!result.rowCount) {
            return res.status(409).json({ error: 'This schedule is already assigned.' });
        }
        res.status(201).json({ id: result.rows[0].id, message: 'Schedule assigned.' });
    } catch (err) {
        console.error('Unable to assign async schedule:', err);
        res.status(500).json({ error: 'Unable to assign the schedule.' });
    }
});

router.post('/getAsyncSchedules', async function(req, res) {
    const body = req.body || {};
    const offset = body.offset === undefined || body.offset === null
        ? 0
        : Number(body.offset);
    const departmentValue = body.department;
    const departmentId = departmentValue === undefined || departmentValue === null || departmentValue === ''
        ? null
        : Number(departmentValue);

    if (!Number.isSafeInteger(offset) || offset < 0) {
        return res.status(400).json({ error: 'The schedule page offset is invalid.' });
    }
    if (departmentId !== null && (!Number.isSafeInteger(departmentId) || departmentId <= 0)) {
        return res.status(400).json({ error: 'The selected department is invalid.' });
    }

    try {
        const result = await pool.query(`
            WITH page_users AS (
                SELECT users.id AS user_id,
                       users.faculty_name,
                       users.department AS department_id,
                       departments.department_name
                FROM users
                LEFT JOIN departments ON departments.id = users.department
                WHERE users.role = 'facultyMember'
                  AND ($1::integer IS NULL OR users.department = $1)
                ORDER BY users.faculty_name ASC, users.id ASC
                LIMIT 21 OFFSET $2
            )
            SELECT page_users.user_id,
                   page_users.faculty_name,
                   page_users.department_id,
                   page_users.department_name,
                   schedules.id AS schedule_id,
                   schedules.schedule_year AS "scheduleYear",
                   TO_CHAR(schedules.specific_date, 'YYYY-MM-DD') AS "specificDate",
                   schedules.day_of_week AS "dayOfWeek",
                   TO_CHAR(schedules.start_time, 'HH24:MI') AS "startTime",
                   TO_CHAR(schedules.end_time, 'HH24:MI') AS "endTime",
                   schedules.schedule_text AS "scheduleText"
            FROM page_users
            LEFT JOIN user_async_schedules AS schedules
                ON schedules.user_id = page_users.user_id
            ORDER BY page_users.faculty_name ASC,
                     page_users.user_id ASC,
                     CASE schedules.day_of_week
                         WHEN 'Monday' THEN 1
                         WHEN 'Tuesday' THEN 2
                         WHEN 'Wednesday' THEN 3
                         WHEN 'Thursday' THEN 4
                         WHEN 'Friday' THEN 5
                         WHEN 'Saturday' THEN 6
                         ELSE 7
                     END,
                     schedules.start_time,
                     schedules.id
        `, [departmentId, offset]);

        const usersById = new Map();
        result.rows.forEach(row => {
            let user = usersById.get(row.user_id);
            if (!user) {
                user = {
                    id: row.user_id,
                    facultyName: row.faculty_name,
                    departmentId: row.department_id,
                    departmentName: row.department_name,
                    schedules: []
                };
                usersById.set(row.user_id, user);
            }

            if (row.schedule_id !== null) {
                user.schedules.push({
                    scheduleYear: row.scheduleYear,
                    specificDate: row.specificDate,
                    dayOfWeek: row.dayOfWeek,
                    startTime: row.startTime,
                    endTime: row.endTime,
                    scheduleText: row.scheduleText
                });
            }
        });

        const page = Array.from(usersById.values());
        res.status(200).json({
            users: page.slice(0, 20),
            hasMore: page.length > 20
        });
    } catch (err) {
        console.error('Unable to fetch async schedules for admin:', err);
        res.status(500).json({ error: 'Unable to load async schedules.' });
    }
});

// Get tickets
router.get('/ticketProof/:ticketId', async function(req, res) {
    const ticketId = typeof req.params.ticketId === 'string' ? req.params.ticketId.trim() : '';
    if (!ticketId || ticketId.length > 255) {
        return res.status(404).json({ error: 'Proof attachment not found.' });
    }

    try {
        const result = await pool.query(
            'SELECT ticket_proof FROM tickets WHERE id = $1',
            [ticketId]
        );
        if (!result.rows.length) {
            return res.status(404).json({ error: 'Proof attachment not found.' });
        }

        const storedProof = String(result.rows[0].ticket_proof || '').replace(/\\/g, '/');
        const attachmentPrefix = 'attachments/tickets/';
        if (!storedProof.startsWith(attachmentPrefix)) {
            return res.status(404).json({ error: 'Proof attachment not found.' });
        }

        const filename = storedProof.slice(attachmentPrefix.length);
        const extension = path.extname(filename).toLowerCase();
        const isAllowedExtension = Object.values(allowedAttachmentTypes)
            .some(extensions => extensions.includes(extension));
        if (!filename || filename.includes('/') || !isAllowedExtension) {
            return res.status(404).json({ error: 'Proof attachment not found.' });
        }

        const filePath = path.resolve(ticketAttachmentsDirectory, filename);
        if (path.dirname(filePath) !== path.resolve(ticketAttachmentsDirectory)) {
            return res.status(404).json({ error: 'Proof attachment not found.' });
        }

        res.set({
            'Cache-Control': 'private, no-store',
            'Content-Disposition': 'inline',
            'X-Content-Type-Options': 'nosniff'
        });
        res.sendFile(filePath, function(err) {
            if (err && !res.headersSent) {
                if (err.code !== 'ENOENT') {
                    console.error('Unable to retrieve ticket proof attachment:', err);
                }
                res.status(err.code === 'ENOENT' ? 404 : 500).json({
                    error: err.code === 'ENOENT'
                        ? 'Proof attachment not found.'
                        : 'Unable to retrieve the proof attachment.'
                });
            }
        });
    } catch (err) {
        console.error('Unable to retrieve ticket proof attachment:', err);
        res.status(500).json({ error: 'Unable to retrieve the proof attachment.' });
    }
});

router.get('/getTickets', async function(req, res, next) {
    try {
        const result = await pool.query(`
            SELECT tickets.id,
                   users.faculty_name AS ticket_name,
                   users.email AS requester_email,
                   tickets.ticket_subject,
                   tickets.ticket_details,
                   tickets.ticket_proof,
                   tickets.ticket_feedback,
                   tickets.ticket_status,
                   tickets.ticket_subject = 'Password reset request' AS is_password_reset,
                   FALSE AS is_admin_password_reset,
                   TO_CHAR(
                       COALESCE(tickets.ticket_created_at, tickets.ticket_date::timestamp),
                       'YYYY-MM-DD HH24:MI:SS.US'
                   ) AS ticket_date
            FROM tickets
            JOIN users ON users.id = tickets.ticket_name
        `);
        const tickets = result.rows;
        if (req.user.role === 'superAdmin') {
            const resetRequests = await pool.query(`
                SELECT requests.id,
                       admins.admin_name AS ticket_name,
                       admins.admin_email AS requester_email,
                       'Admin password reset request' AS ticket_subject,
                       'An admin requested a password reset. Set a new password and email it to the registered address.' AS ticket_details,
                       '' AS ticket_proof,
                       NULL::text AS ticket_feedback,
                       requests.request_status AS ticket_status,
                       FALSE AS is_password_reset,
                       TRUE AS is_admin_password_reset,
                       TO_CHAR(requests.created_at, 'YYYY-MM-DD HH24:MI:SS.US') AS ticket_date
                FROM admin_password_reset_requests AS requests
                JOIN admins ON admins.id = requests.admin_id
                ORDER BY requests.created_at DESC, requests.id DESC
            `);
            tickets.push(...resetRequests.rows);
        }
        res.status(200).json({ tickets });
    } catch(err) {
        console.error('Unable to fetch tickets:', err);
        return res.status(500).json({ error: 'Unable to load tickets.' });
    }
});

router.post('/replyTicket', async function(req, res) {
    const body = req.body || {};
    const ticketId = typeof body.ticketId === 'string' ? body.ticketId.trim() : '';
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!ticketId || ticketId.length > 255) {
        return res.status(400).json({ error: 'The ticket identifier is invalid.' });
    }
    if (!message || message.length > 2000) {
        return res.status(400).json({ error: 'Enter a reply of 1 to 2000 characters.' });
    }

    try {
        const result = await pool.query(`
            UPDATE tickets
            SET ticket_feedback = $2
            WHERE id = $1
            RETURNING id, ticket_feedback AS feedback
        `, [ticketId, message]);
        if (!result.rowCount) {
            return res.status(404).json({ error: 'Ticket not found.' });
        }
        res.status(200).json({ ticket: result.rows[0] });
    } catch (err) {
        console.error('Unable to save ticket reply:', err);
        res.status(500).json({ error: 'Unable to save the ticket reply.' });
    }
});

router.post('/setPasswordResetTicket', async function(req, res) {
    const body = req.body || {};
    const ticketId = typeof body.ticketId === 'string' ? body.ticketId.trim() : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    const passwordLength = Array.from(newPassword).length;
    if (!ticketId || ticketId.length > 255) {
        return res.status(400).json({ error: 'The ticket identifier is invalid.' });
    }
    if (passwordLength < 8 || Buffer.byteLength(newPassword, 'utf8') > 72) {
        return res.status(400).json({ error: 'Enter a password with at least 8 characters and no more than 72 bytes.' });
    }

    let client;
    let transactionStarted = false;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        transactionStarted = true;

        const result = await client.query(`
            SELECT tickets.id,
                   users.id AS user_id,
                   users.faculty_name,
                   users.email
            FROM tickets
            JOIN users ON users.id = tickets.ticket_name
            WHERE tickets.id = $1
              AND tickets.ticket_subject = 'Password reset request'
              AND tickets.ticket_status = 'Pending'
              AND users.role IN ('facultyMember', 'chairPerson')
            FOR UPDATE OF tickets, users
        `, [ticketId]);
        const ticket = result.rows[0];
        if (!ticket) {
            await client.query('ROLLBACK');
            transactionStarted = false;
            return res.status(404).json({ error: 'Pending password reset request not found.' });
        }

        const passwordHash = await bcrypt.hash(newPassword, 12);
        await client.query('UPDATE users SET password = $1 WHERE id = $2', [passwordHash, ticket.user_id]);
        await emailMessage.sendMail({
            from: `"ODCI Admin" <${process.env.SUPER_ADMIN_EMAIL}>`,
            to: ticket.email,
            subject: 'Your new faculty account password',
            text: `Hello ${ticket.faculty_name},\n\nAn administrator reset your faculty account password. Your new password is:\n\n${newPassword}\n\nIf you did not request this change, contact your department administrator.`
        });

        await client.query(`
            UPDATE tickets
            SET ticket_status = 'Resolved',
                ticket_status_updated_at = CURRENT_TIMESTAMP,
                ticket_feedback = 'A new password was emailed to the registered address.'
            WHERE id = $1
        `, [ticketId]);
        await client.query('COMMIT');
        transactionStarted = false;
        return res.status(200).json({ ticket: { id: ticketId, status: 'Resolved' } });
    } catch (err) {
        if (client && transactionStarted) {
            try {
                await client.query('ROLLBACK');
            } catch (rollbackError) {
                console.error('Unable to roll back faculty password reset:', rollbackError);
            }
        }
        console.error('Unable to reset faculty password from ticket:', err);
        return res.status(500).json({ error: 'Unable to reset the password and email it. Please try again.' });
    } finally {
        if (client) {
            client.release();
        }
    }
});

router.post('/setAdminPasswordResetRequest', async function(req, res) {
    if (!req.user || req.user.role !== 'superAdmin') {
        return res.status(403).json({ error: 'Only a super admin can resolve admin password reset requests.' });
    }

    const body = req.body || {};
    const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    const passwordLength = Array.from(newPassword).length;
    if (!requestId || requestId.length > 255) {
        return res.status(400).json({ error: 'The reset request identifier is invalid.' });
    }
    if (passwordLength < 8 || Buffer.byteLength(newPassword, 'utf8') > 72) {
        return res.status(400).json({ error: 'Enter a password with at least 8 characters and no more than 72 bytes.' });
    }

    let client;
    let transactionStarted = false;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        transactionStarted = true;

        const result = await client.query(`
            SELECT requests.id,
                   admins.id AS admin_id,
                   admins.admin_name,
                   admins.admin_email
            FROM admin_password_reset_requests AS requests
            JOIN admins ON admins.id = requests.admin_id
            WHERE requests.id = $1
              AND requests.request_status = 'Pending'
            FOR UPDATE OF requests, admins
        `, [requestId]);
        const resetRequest = result.rows[0];
        if (!resetRequest) {
            await client.query('ROLLBACK');
            transactionStarted = false;
            return res.status(404).json({ error: 'Pending admin password reset request not found.' });
        }

        const passwordHash = await bcrypt.hash(newPassword, 12);
        await client.query(
            'UPDATE admins SET admin_password = $1 WHERE id = $2',
            [passwordHash, resetRequest.admin_id]
        );
        await emailMessage.sendMail({
            from: `"ODCI Admin" <${process.env.SUPER_ADMIN_EMAIL}>`,
            to: resetRequest.admin_email,
            subject: 'Your new administrator account password',
            text: `Hello ${resetRequest.admin_name},\n\nA super admin reset your administrator account password. Your new password is:\n\n${newPassword}\n\nIf you did not request this change, contact your system administrator.`
        });

        await client.query(`
            UPDATE admin_password_reset_requests
            SET request_status = 'Resolved',
                status_updated_at = CURRENT_TIMESTAMP
            WHERE id = $1
        `, [requestId]);
        await client.query('COMMIT');
        transactionStarted = false;
        return res.status(200).json({ ticket: { id: requestId, status: 'Resolved' } });
    } catch (err) {
        if (client && transactionStarted) {
            try {
                await client.query('ROLLBACK');
            } catch (rollbackError) {
                console.error('Unable to roll back admin password reset request:', rollbackError);
            }
        }
        console.error('Unable to resolve admin password reset request:', err);
        return res.status(500).json({ error: 'Unable to reset the password and email it. Please try again.' });
    } finally {
        if (client) {
            client.release();
        }
    }
});

router.post('/updateTicketStatus', async function(req, res) {
    const body = req.body || {};
    const ticketId = typeof body.ticketId === 'string' ? body.ticketId.trim() : '';
    const status = body.status;
    if (!ticketId || ticketId.length > 255) {
        return res.status(400).json({ error: 'The ticket identifier is invalid.' });
    }
    if (status !== 'Pending' && status !== 'Resolved') {
        return res.status(400).json({ error: 'Choose a valid ticket status.' });
    }

    try {
        const result = await pool.query(`
            UPDATE tickets
            SET ticket_status = $2,
                ticket_status_updated_at = CASE
                    WHEN ticket_status IS DISTINCT FROM $2 THEN CURRENT_TIMESTAMP
                    ELSE ticket_status_updated_at
                END
            WHERE id = $1
              AND ticket_status IN ('Pending', 'Resolved')
              AND ticket_subject <> 'Password reset request'
            RETURNING id, ticket_status AS status
        `, [ticketId, status]);
        if (result.rowCount) {
            return res.status(200).json({ ticket: result.rows[0] });
        }

        const existing = await pool.query('SELECT id, ticket_subject FROM tickets WHERE id = $1', [ticketId]);
        if (!existing.rowCount) {
            return res.status(404).json({ error: 'Ticket not found.' });
        }
        if (existing.rows[0].ticket_subject === 'Password reset request') {
            return res.status(409).json({ error: 'Use the password reset action to resolve this ticket.' });
        }
        return res.status(409).json({ error: 'Withdrawn tickets cannot be updated.' });
    } catch (err) {
        console.error('Unable to update ticket status:', err);
        res.status(500).json({ error: 'Unable to update the ticket status.' });
    }
});

module.exports = {
    apisAuthRouter: router,
    userTicketsRouter
};