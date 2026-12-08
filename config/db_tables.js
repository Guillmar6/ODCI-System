const pool = require('./db');

function template(sqlCode) {
    try {
        const result = pool.query(sqlCode);
    } catch (err) {
        console.error(err);
    }
}

function departments() {
    template(`
        CREATE TABLE IF NOT EXISTS "departments"(
            id SERIAL PRIMARY KEY,
            department_name VARCHAR(255) NOT NULL
        );
    `);

    // Rows
    template(`
        INSERT INTO "departments"(department_name)
        SELECT 'ITD'
        WHERE NOT EXISTS(
            SELECT 1 FROM departments WHERE department_name='ITD'
        );
    `);
    template(`
        INSERT INTO "departments"(department_name)
        SELECT 'TED'
        WHERE NOT EXISTS(
            SELECT 1 FROM departments WHERE department_name='TED'
        );
    `);
    template(`
        INSERT INTO "departments"(department_name)
        SELECT 'ASD'
        WHERE NOT EXISTS(
            SELECT 1 FROM departments WHERE department_name='ASD'
        );
    `);
    template(`
        INSERT INTO "departments" (department_name)
        SELECT 'FASD'
        WHERE NOT EXISTS(
            SELECT 1 FROM departments WHERE department_name='FASD'
        );
    `);
}
function tickets() {
    template(`
        CREATE TABLE IF NOT EXISTS "tickets"(
            id VARCHAR(255) UNIQUE NOT NULL,
            ticket_name INT REFERENCES users(id) NOT NULL,
            ticket_subject VARCHAR(255) NOT NULL,
            ticket_details TEXT NOT NULL,
            ticket_proof TEXT NOT NULL,
            ticket_status VARCHAR(255) NOT NULL,
            ticket_feedback TEXT,
            ticket_date DATE DEFAULT CURRENT_DATE
        );

        ALTER TABLE tickets
        ADD COLUMN IF NOT EXISTS ticket_details TEXT;

        ALTER TABLE tickets
        ALTER COLUMN ticket_proof TYPE TEXT;

        ALTER TABLE tickets
        ADD COLUMN IF NOT EXISTS ticket_feedback TEXT;
    `);
}

function userAsyncSchedules() {
    template(`
        CREATE TABLE IF NOT EXISTS "user_async_schedules"(
            id SERIAL PRIMARY KEY,
            user_id INT REFERENCES users(id) ON DELETE CASCADE NOT NULL,
            schedule_year INT NOT NULL,
            day_of_week VARCHAR(10) NOT NULL,
            start_time TIME NOT NULL,
            end_time TIME NOT NULL,
            schedule_text TEXT NOT NULL,
            uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        ALTER TABLE user_async_schedules
        ADD COLUMN IF NOT EXISTS schedule_year INT;

        UPDATE user_async_schedules
        SET schedule_year = COALESCE(
            EXTRACT(YEAR FROM uploaded_at)::INT,
            EXTRACT(YEAR FROM CURRENT_DATE)::INT
        )
        WHERE schedule_year IS NULL;

        ALTER TABLE user_async_schedules
        ALTER COLUMN schedule_year SET NOT NULL;

        CREATE INDEX IF NOT EXISTS user_async_schedules_user_day_idx
        ON user_async_schedules(user_id, day_of_week, start_time);

        CREATE INDEX IF NOT EXISTS user_async_schedules_user_year_day_idx
        ON user_async_schedules(user_id, schedule_year, day_of_week, start_time);
    `);
}

function asyncActivitySubmissions() {
    template(`
        CREATE TABLE IF NOT EXISTS "async_activity_submissions"(
            id SERIAL PRIMARY KEY,
            user_id INT REFERENCES users(id) ON DELETE CASCADE NOT NULL,
            async_schedule_id INT REFERENCES user_async_schedules(id) ON DELETE SET NULL,
            schedule_day VARCHAR(10) NOT NULL,
            schedule_start_time TIME NOT NULL,
            schedule_end_time TIME NOT NULL,
            schedule_text TEXT NOT NULL,
            course_code VARCHAR(40) NOT NULL,
            activity_date DATE NOT NULL,
            activity_title VARCHAR(140) NOT NULL,
            description VARCHAR(800),
            proof_type VARCHAR(10) NOT NULL CHECK (proof_type IN ('file', 'link')),
            proof_path TEXT,
            proof_link TEXT,
            proof_name VARCHAR(255),
            submitted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            CHECK (
                (proof_type = 'file' AND proof_path IS NOT NULL AND proof_link IS NULL)
                OR
                (proof_type = 'link' AND proof_link IS NOT NULL AND proof_path IS NULL)
            )
        );

        CREATE INDEX IF NOT EXISTS async_activity_submissions_user_date_idx
        ON async_activity_submissions(user_id, submitted_at DESC);

        CREATE TABLE IF NOT EXISTS "activity_audit_logs"(
            id BIGSERIAL PRIMARY KEY,
            event_type VARCHAR(50) NOT NULL,
            actor_user_id INT REFERENCES users(id) ON DELETE SET NULL,
            actor_name VARCHAR(255) NOT NULL,
            submission_id INT NOT NULL,
            course_code VARCHAR(40) NOT NULL,
            activity_title VARCHAR(140) NOT NULL,
            activity_date DATE NOT NULL,
            proof_type VARCHAR(10) NOT NULL CHECK (proof_type IN ('file', 'link')),
            occurred_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(event_type, submission_id)
        );

        CREATE INDEX IF NOT EXISTS activity_audit_logs_occurred_idx
        ON activity_audit_logs(occurred_at DESC, id DESC);

        INSERT INTO activity_audit_logs(
            event_type,
            actor_user_id,
            actor_name,
            submission_id,
            course_code,
            activity_title,
            activity_date,
            proof_type,
            occurred_at
        )
        SELECT 'ASYNC_ACTIVITY_SUBMITTED',
               submissions.user_id,
               users.faculty_name,
               submissions.id,
               submissions.course_code,
               submissions.activity_title,
               submissions.activity_date,
               submissions.proof_type,
               COALESCE(submissions.submitted_at, CURRENT_TIMESTAMP)
        FROM async_activity_submissions AS submissions
        JOIN users ON users.id = submissions.user_id
        ON CONFLICT (event_type, submission_id) DO NOTHING;
    `);
}

function users() {
    template(`
        CREATE TABLE IF NOT EXISTS "users"(
            id SERIAL PRIMARY KEY,
            faculty_name VARCHAR(255) NOT NULL,
            email VARCHAR(255) UNIQUE NOT NULL,
            password VARCHAR(255) NOT NULL,
            department INT REFERENCES departments(id) ON DELETE SET NULL,
            role VARCHAR(255) NOT NULL,
            joined_date DATE DEFAULT CURRENT_DATE
        );
    `);
}
function admins() {
    template(`
        CREATE TABLE IF NOT EXISTS "admins"(
            id SERIAL PRIMARY KEY,
            admin_name VARCHAR(255) NOT NULL,
            admin_email VARCHAR(255) UNIQUE NOT NULL,
            admin_password VARCHAR(255) NOT NULL,
            role VARCHAR(255) NOT NULL
        );
    `);
}

departments();
users();
admins();
tickets();
userAsyncSchedules();
asyncActivitySubmissions();