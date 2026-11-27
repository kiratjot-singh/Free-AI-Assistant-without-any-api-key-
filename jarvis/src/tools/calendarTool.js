const { query, run, logAudit } = require('../db/database');

function normalizeFutureTime(value, fieldName) {
    const time = new Date(value);
    if (!Number.isFinite(time.getTime())) throw new Error(`${fieldName} must be a valid date and time.`);
    if (time.getTime() <= Date.now()) throw new Error(`${fieldName} must be in the future.`);
    return time.toISOString();
}

/**
 * Calendar and Reminders Tool
 * Persistent events and reminders in SQLite.
 */

async function createEvent(params) {
    const { title, start_time, end_time, description = '', location = '' } = params;

    if (!title || !title.trim()) {
        throw new Error('Event title is required.');
    }
    if (!start_time) {
        throw new Error('Event start_time is required.');
    }
    const normalizedStart = normalizeFutureTime(start_time, 'start_time');
    const normalizedEnd = end_time ? new Date(end_time) : null;
    if (normalizedEnd && (!Number.isFinite(normalizedEnd.getTime()) || normalizedEnd <= new Date(normalizedStart))) {
        throw new Error('end_time must be a valid time after start_time.');
    }

    const id = 'evt_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
    const now = new Date().toISOString();

    run(
        `INSERT INTO calendar_events (id, title, description, start_time, end_time, location, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
        [id, title.trim(), description.trim(), normalizedStart, normalizedEnd ? normalizedEnd.toISOString() : null, location.trim(), now]
    );

    logAudit('calendar_event_created', { id, title, start_time: normalizedStart });

    return {
        success: true,
        verified: true,
        id,
        title: title.trim(),
        start_time: normalizedStart,
        end_time: normalizedEnd ? normalizedEnd.toISOString() : null,
        status: `Calendar event "${title}" created for ${normalizedStart}.`
    };
}

async function listEvents(params = {}) {
    const { limit = 20 } = params;
    const events = query(
        `SELECT id, title, description, start_time, end_time, location, status, created_at
         FROM calendar_events WHERE status = 'active' ORDER BY start_time ASC LIMIT ?`,
        [limit]
    );

    return {
        success: true,
        verified: true,
        count: events.length,
        events,
        status: `Retrieved ${events.length} active calendar events.`
    };
}

async function createReminder(params) {
    const { title, due_time, priority = 'normal' } = params;

    if (!title || !title.trim()) {
        throw new Error('Reminder title is required.');
    }
    if (!due_time) {
        throw new Error('Reminder due_time is required.');
    }
    const normalizedDueTime = normalizeFutureTime(due_time, 'due_time');
    if (!['low', 'normal', 'high'].includes(priority)) throw new Error('Reminder priority must be low, normal, or high.');

    const id = 'rem_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
    const now = new Date().toISOString();

    run(
        `INSERT INTO reminders (id, title, due_time, priority, status, created_at)
         VALUES (?, ?, ?, ?, 'pending', ?)`,
        [id, title.trim(), normalizedDueTime, priority, now]
    );

    logAudit('reminder_created', { id, title, due_time: normalizedDueTime, priority });
    const verified = query('SELECT id FROM reminders WHERE id = ?', [id]).length === 1;

    return {
        success: verified,
        verified,
        id,
        title: title.trim(),
        due_time: normalizedDueTime,
        priority,
        status: `Reminder "${title}" scheduled for ${normalizedDueTime}.`
    };
}

async function listReminders(params = {}) {
    const { status = 'pending', limit = 20 } = params;
    const reminders = query(
        `SELECT id, title, due_time, priority, status, created_at
         FROM reminders WHERE status = ? ORDER BY due_time ASC LIMIT ?`,
        [status, limit]
    );

    return {
        success: true,
        verified: true,
        count: reminders.length,
        reminders,
        status: `Retrieved ${reminders.length} reminders.`
    };
}

async function completeReminder(params) {
    const { id } = params;
    if (!id) throw new Error('Reminder ID is required.');

    run(`UPDATE reminders SET status = 'completed' WHERE id = ?`, [id]);
    logAudit('reminder_completed', { id });
    const updated = query('SELECT status FROM reminders WHERE id = ?', [id]);
    if (!updated.length || updated[0].status !== 'completed') {
        return { success: false, verified: false, id, status: 'Reminder completion could not be verified.' };
    }

    return {
        success: true,
        verified: true,
        id,
        status: `Reminder marked as completed.`
    };
}

function createScheduledTask(params) {
    const { title, prompt, nextRunAt, recurring = false, cronExpr } = params;
    if (!title || !title.trim()) throw new Error('Schedule title is required.');
    if (!prompt || !prompt.trim()) throw new Error('Schedule prompt is required.');

    const runTime = normalizeFutureTime(nextRunAt, 'nextRunAt');

    const schedule = require('../scheduler/scheduler').createSchedule(
        title,
        prompt,
        runTime,
        { recurring, cronExpr }
    );
    return {
        success: true,
        verified: Boolean(schedule && schedule.id),
        schedule,
        status: `Scheduled "${title.trim()}" for ${runTime}.`
    };
}

function listScheduledTasks() {
    const schedules = require('../scheduler/scheduler').listSchedules();
    return {
        success: true,
        verified: true,
        count: schedules.length,
        schedules,
        status: `Retrieved ${schedules.length} scheduled tasks.`
    };
}

module.exports = {
    createEvent,
    listEvents,
    createReminder,
    listReminders,
    completeReminder,
    createScheduledTask,
    listScheduledTasks
};
