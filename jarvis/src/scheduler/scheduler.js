const { query, run, logAudit } = require('../db/database');
const notificationManager = require('../notifications/notificationManager');
const planner = require('../agent/planner');
const executor = require('../agent/executor');

/**
 * Persistent Scheduler
 * Checks SQLite every 5 seconds for pending/due jobs. Survives restarts.
 * Prevents duplicate runs with atomic database locks.
 */

class PersistentScheduler {
    constructor() {
        this.timer = null;
        this.isRunning = false;
        this.isChecking = false;
        this.checkIntervalMs = 5000;
    }

    start() {
        if (this.isRunning) return;
        this.isRunning = true;
        console.log('[*] Persistent Job Scheduler started (5s interval)');
        this.markInterruptedJobs();

        this.timer = setInterval(() => {
            this.checkDueJobs().catch(err => {
                console.error('[Scheduler Error]', err.message);
            });
        }, this.checkIntervalMs);

        // Immediate check on boot
        setTimeout(() => this.checkDueJobs(), 1000);
    }

    stop() {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
        this.isRunning = false;
        console.log('[*] Persistent Job Scheduler stopped');
    }

    /**
     * Check SQLite for due jobs
     */
    async checkDueJobs() {
        if (this.isChecking) return;
        this.isChecking = true;
        try {
            await this.checkDueReminders();
            const nowIso = new Date().toISOString();

            const dueJobs = query(
                `SELECT * FROM schedules
                 WHERE status = 'active' AND next_run_at <= ?
                 ORDER BY next_run_at ASC`,
                [nowIso]
            );

            for (const job of dueJobs) {
                await this._processJob(job);
            }
        } finally {
            this.isChecking = false;
        }
    }

    async checkDueReminders() {
        const nowIso = new Date().toISOString();
        const dueReminders = query(
            `SELECT id, title, due_time, priority FROM reminders
             WHERE status = 'pending' AND due_time <= ?
             ORDER BY due_time ASC`,
            [nowIso]
        );

        for (const reminder of dueReminders) {
            const updated = run(
                `UPDATE reminders SET status = 'completed' WHERE id = ? AND status = 'pending'`,
                [reminder.id]
            );
            if (updated.changes === 1) {
                logAudit('reminder_triggered', { id: reminder.id, title: reminder.title });
                notificationManager.broadcast('reminder_due', { reminder });
                notificationManager.notifyDesktop('Jarvis Reminder', reminder.title);
            }
        }
    }

    markInterruptedJobs() {
        const interrupted = query(`SELECT id, title FROM schedules WHERE status = 'running'`);
        for (const job of interrupted) {
            run(`UPDATE schedules SET status = 'failed' WHERE id = ? AND status = 'running'`, [job.id]);
            logAudit('scheduled_job_interrupted', {
                scheduleId: job.id,
                title: job.title,
                reason: 'Jarvis restarted before the task outcome was recorded; it was not retried automatically.'
            }, 'error');
        }
    }

    async _processJob(job) {
        // Atomic status lock to prevent duplicate runs
        const nowIso = new Date().toISOString();
        const updated = run(
            `UPDATE schedules SET status = 'running', last_run_at = ? WHERE id = ? AND status = 'active'`,
            [nowIso, job.id]
        );

        if (updated.changes === 0) {
            // Another tick already picked this job up
            return;
        }

        console.log(`[Scheduler] Executing scheduled job: "${job.title}" (${job.id})`);
        notificationManager.broadcast('schedule_triggered', { job });
        notificationManager.notifyDesktop('Scheduled Task Running', `Executing "${job.title}"`);

        try {
            // Plan and execute the job prompt
            const plan = await planner.createPlan(job.prompt);
            if (!plan.success || plan.isActionPlan !== true || !Array.isArray(plan.steps) || plan.steps.length === 0) {
                throw new Error(plan.directAnswer || 'Gemini did not produce an executable plan for the scheduled task.');
            }
            const task = executor.createTask(`[Scheduled] ${job.title}`, job.prompt, plan, { scheduleId: job.id });
            const executionResult = await executor.executeTask(task.id);

            this.resolveScheduledTask(job.id, executionResult);

            logAudit('scheduled_job_executed', {
                scheduleId: job.id,
                title: job.title,
                taskId: task.id,
                status: executionResult.status
            });

            notificationManager.broadcast('schedule_completed', {
                jobId: job.id,
                title: job.title,
                status: executionResult.status,
                summary: executionResult.summary || executionResult.error || executionResult.reason || ''
            });
        } catch (err) {
            console.error(`[Scheduler] Job ${job.id} failed:`, err.message);
            run(`UPDATE schedules SET status = 'failed' WHERE id = ?`, [job.id]);
            logAudit('scheduled_job_failed', { scheduleId: job.id, error: err.message }, 'error');
        }
    }

    resolveScheduledTask(scheduleId, executionResult) {
        const schedule = this.getSchedule(scheduleId);
        if (!schedule) return;

        if (executionResult.status === 'waiting_approval') {
            run(`UPDATE schedules SET status = 'waiting_approval' WHERE id = ?`, [scheduleId]);
            return;
        }

        if (executionResult.status !== 'completed') {
            run(`UPDATE schedules SET status = 'failed' WHERE id = ?`, [scheduleId]);
            return;
        }

        if (schedule.recurring) {
            const nextRun = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
            run(`UPDATE schedules SET status = 'active', next_run_at = ? WHERE id = ?`, [nextRun, scheduleId]);
            return;
        }

        run(`UPDATE schedules SET status = 'completed' WHERE id = ?`, [scheduleId]);
    }

    /**
     * Create a new scheduled job
     */
    createSchedule(title, prompt, nextRunAt, options = {}) {
        if (!title || !prompt || !nextRunAt) {
            throw new Error('Title, prompt, and nextRunAt are required.');
        }
        const runTime = new Date(nextRunAt);
        if (!Number.isFinite(runTime.getTime()) || runTime.getTime() <= Date.now()) {
            throw new Error('nextRunAt must be a valid future date and time.');
        }
        if (options.cronExpr) {
            throw new Error('Custom cron expressions are not implemented. Use daily recurrence instead.');
        }

        const id = 'sched_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
        const now = new Date().toISOString();

        run(
            `INSERT INTO schedules (id, title, prompt, cron_expr, target_time, next_run_at, status, recurring, action_type, action_payload, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
            [
                id,
                title.trim(),
                prompt.trim(),
                null,
                runTime.toISOString(),
                runTime.toISOString(),
                options.recurring ? 1 : 0,
                options.actionType || 'prompt',
                JSON.stringify(options.payload || {}),
                now
            ]
        );

        logAudit('schedule_created', { id, title, nextRunAt, recurring: options.recurring });
        notificationManager.broadcast('schedule_created', { id, title, nextRunAt });

        return this.getSchedule(id);
    }

    getSchedule(id) {
        const rows = query('SELECT * FROM schedules WHERE id = ?', [id]);
        return rows && rows.length > 0 ? rows[0] : null;
    }

    listSchedules(status = null) {
        if (status) {
            return query('SELECT * FROM schedules WHERE status = ? ORDER BY next_run_at ASC', [status]);
        }
        return query('SELECT * FROM schedules ORDER BY next_run_at ASC');
    }

    deleteSchedule(id) {
        run('DELETE FROM schedules WHERE id = ?', [id]);
        logAudit('schedule_deleted', { id });
        notificationManager.broadcast('schedule_deleted', { id });
        return { success: true, id };
    }

    toggleSchedule(id) {
        const schedule = this.getSchedule(id);
        if (!schedule) throw new Error(`Schedule ${id} not found.`);

        if (!['active', 'paused'].includes(schedule.status)) {
            throw new Error(`Schedule ${id} cannot be toggled while it is ${schedule.status}.`);
        }
        const nextStatus = schedule.status === 'active' ? 'paused' : 'active';
        run('UPDATE schedules SET status = ? WHERE id = ?', [nextStatus, id]);

        logAudit('schedule_toggled', { id, newStatus: nextStatus });
        return { success: true, id, status: nextStatus };
    }
}

const persistentScheduler = new PersistentScheduler();
module.exports = persistentScheduler;
