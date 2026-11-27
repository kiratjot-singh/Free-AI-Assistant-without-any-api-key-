const express = require('express');
const router = express.Router();
const geminiClient = require('../ai/geminiClient');
const planner = require('../agent/planner');
const executor = require('../agent/executor');
const approvalManager = require('../agent/approvalManager');
const memoryManager = require('../memory/memoryManager');
const persistentScheduler = require('../scheduler/scheduler');
const integrationManager = require('../integrations/integrationManager');
const { query, run, logAudit } = require('../db/database');

/**
 * REST API Routes for Jarvis
 */

// Health check
router.get('/health', async (req, res) => {
    try {
        const geminiHealth = await geminiClient.checkHealth();
        const taskCounts = query('SELECT status, COUNT(*) as count FROM tasks GROUP BY status');
        const pendingApprovals = query("SELECT COUNT(*) as count FROM approvals WHERE status = 'pending'")[0].count;

        res.json({
            status: 'operational',
            service: 'Jarvis Personal AI Agent',
            uptimeSeconds: Math.floor(process.uptime()),
            gemini: geminiHealth,
            tasks: taskCounts,
            pendingApprovals,
            timestamp: new Date().toISOString()
        });
    } catch (err) {
        res.status(500).json({ status: 'error', error: err.message });
    }
});

// Main Chat & Autonomous Execution Endpoint
router.post('/chat', async (req, res) => {
    const { message, conversationId = 'default' } = req.body || {};

    if (!message || typeof message !== 'string' || !message.trim()) {
        return res.status(400).json({ success: false, error: 'A valid message string is required.' });
    }

    const trimmed = message.trim();

    try {
        // 1. Record user message
        memoryManager.addMessage('user', trimmed, conversationId);

        // 2. Autonomous Reasoning via Planner (Gemini decides whether tools are needed or direct answer)
        const plan = await planner.createPlan(trimmed, { conversationId });

        // If Gemini determined no action tools are required (pure conversational or knowledge question)
        if (plan.isActionPlan === false && plan.directAnswer) {
            memoryManager.addMessage('assistant', plan.directAnswer, conversationId);
            return res.json({
                success: true,
                response: plan.directAnswer,
                source: plan.source,
                isConversational: true
            });
        }

        // 3. Multi-Step Tool Orchestration Execution
        const taskTitle = plan.summary || trimmed.substring(0, 40);
        const task = executor.createTask(taskTitle, trimmed, plan);
        const execResult = await executor.executeTask(task.id);

        // Construct assistant reply based on verified execution results
        let assistantReply = '';
        if (execResult.status === 'waiting_approval') {
            assistantReply = `I've prepared an execution plan for "${plan.summary}". It is paused until you review and authorize it in the Approvals Center.`;
        } else if (execResult.status === 'completed') {
            assistantReply = `**${plan.summary}**\n\n` +
                (execResult.summary ? `${execResult.summary}` : 'All actions have been executed and verified.');
        } else if (execResult.status === 'failed') {
            assistantReply = `I encountered an issue executing the task: ${execResult.error || 'Unknown failure'}.`;
        } else if (execResult.status === 'blocked') {
            assistantReply = execResult.reason || 'I need more information before I can continue.';
        } else if (execResult.status === 'cancelled') {
            assistantReply = 'The action was cancelled because approval was rejected.';
        } else {
            assistantReply = `Plan created: ${plan.summary}. Current status: ${execResult.status}.`;
        }

        memoryManager.addMessage('assistant', assistantReply, conversationId, { taskId: task.id, plan });

        res.json({
            success: true,
            response: assistantReply,
            taskId: task.id,
            status: execResult.status,
            plan: plan,
            task: executor.getTask(task.id)
        });
    } catch (err) {
        console.error('[API /chat Error]', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// Tasks Endpoints
router.get('/tasks', (req, res) => {
    try {
        const { status, limit = 50 } = req.query;
        let sql = 'SELECT * FROM tasks';
        const params = [];

        if (status) {
            sql += ' WHERE status = ?';
            params.push(status);
        }
        sql += ' ORDER BY created_at DESC LIMIT ?';
        params.push(parseInt(limit, 10));

        const tasks = query(sql, params);
        const formatted = tasks.map(t => ({
            ...t,
            plan: JSON.parse(t.plan_json || '{}')
        }));

        res.json({ success: true, count: formatted.length, tasks: formatted });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.get('/tasks/:id', (req, res) => {
    try {
        const task = executor.getTask(req.params.id);
        if (!task) return res.status(404).json({ success: false, error: 'Task not found.' });
        res.json({ success: true, task });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/tasks', async (req, res) => {
    const { prompt, title } = req.body || {};
    if (typeof prompt !== 'string' || !prompt.trim()) {
        return res.status(400).json({ success: false, error: 'A non-empty prompt is required.' });
    }

    try {
        const plan = await planner.createPlan(prompt.trim());
        if (!plan.success || plan.isActionPlan !== true || !Array.isArray(plan.steps) || plan.steps.length === 0) {
            return res.status(422).json({
                success: false,
                response: plan.directAnswer || plan.error || 'Gemini did not produce an executable action plan.'
            });
        }
        const task = executor.createTask(title || prompt.substring(0, 40), prompt.trim(), plan);
        const execResult = await executor.executeTask(task.id);

        res.json({ success: true, task: executor.getTask(task.id), result: execResult });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Approvals Endpoints
router.get('/approvals', (req, res) => {
    try {
        const pending = approvalManager.getPendingApprovals();
        res.json({ success: true, count: pending.length, approvals: pending });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/approvals/:id/approve', async (req, res) => {
    try {
        const approval = approvalManager.approve(req.params.id, 'Dashboard User');
        // Resume task execution!
        const resumeResult = await executor.resumeTask(approval.task_id);
        const resumedTask = executor.getTask(approval.task_id);
        if (resumedTask && resumedTask.schedule_id) {
            persistentScheduler.resolveScheduledTask(resumedTask.schedule_id, resumeResult);
        }

        res.json({
            success: true,
            approval,
            taskStatus: resumeResult.status,
            result: resumeResult
        });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.post('/approvals/:id/reject', (req, res) => {
    try {
        const { reason = 'Rejected from dashboard' } = req.body || {};
        const approval = approvalManager.reject(req.params.id, reason, 'Dashboard User');
        // Mark task cancelled
        run(`UPDATE tasks SET status = 'cancelled', result_summary = ? WHERE id = ?`,
            [`Cancelled: ${reason}`, approval.task_id]);
        const task = executor.getTask(approval.task_id);
        if (task && task.schedule_id) {
            persistentScheduler.resolveScheduledTask(task.schedule_id, { status: 'cancelled' });
        }

        res.json({ success: true, approval });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

// Audit Activity Logs
router.get('/activity', (req, res) => {
    try {
        const { limit = 50 } = req.query;
        const logs = query(
            'SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT ?',
            [parseInt(limit, 10)]
        );
        res.json({
            success: true,
            count: logs.length,
            activity: logs.map(l => ({ ...l, details: JSON.parse(l.details_json || '{}') }))
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Integrations Endpoints
router.get('/integrations', async (req, res) => {
    try {
        const integrations = await integrationManager.getIntegrations();
        res.json({ success: true, integrations });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/integrations/:id/test', async (req, res) => {
    try {
        const result = await integrationManager.testIntegration(req.params.id);
        res.json({ success: true, result });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.post('/integrations/:id/connect', async (req, res) => {
    try {
        const result = await integrationManager.connectIntegration(req.params.id);
        res.json({ success: true, result });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.post('/integrations/:id/disconnect', async (req, res) => {
    try {
        const result = await integrationManager.disconnectIntegration(req.params.id);
        res.json({ success: true, result });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

// Schedules Endpoints
router.get('/schedules', (req, res) => {
    try {
        const schedules = persistentScheduler.listSchedules();
        res.json({ success: true, count: schedules.length, schedules });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/schedules', (req, res) => {
    const { title, prompt, nextRunAt, cronExpr, recurring } = req.body || {};
    if (!title || !prompt || !nextRunAt) {
        return res.status(400).json({ success: false, error: 'title, prompt, and nextRunAt are required.' });
    }

    try {
        const created = persistentScheduler.createSchedule(title, prompt, nextRunAt, { cronExpr, recurring });
        res.json({ success: true, schedule: created });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.delete('/schedules/:id', (req, res) => {
    try {
        const result = persistentScheduler.deleteSchedule(req.params.id);
        res.json(result);
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.patch('/schedules/:id/toggle', (req, res) => {
    try {
        const result = persistentScheduler.toggleSchedule(req.params.id);
        res.json(result);
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

// Memory Management Endpoints
router.get('/memories', (req, res) => {
    try {
        const { category } = req.query;
        let sql = 'SELECT * FROM memories';
        const params = [];
        if (category) {
            sql += ' WHERE category = ?';
            params.push(category);
        }
        sql += ' ORDER BY updated_at DESC';
        const memories = query(sql, params);
        res.json({ success: true, count: memories.length, memories });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/memories', (req, res) => {
    const { key, value, category = 'general' } = req.body || {};
    if (!key || value === undefined) {
        return res.status(400).json({ success: false, error: 'key and value are required.' });
    }
    try {
        memoryManager.setMemory(key, value, category);
        res.json({ success: true, key, category });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.delete('/memories/:id', (req, res) => {
    try {
        run('DELETE FROM memories WHERE id = ?', [req.params.id]);
        res.json({ success: true, id: req.params.id });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

// Calendar & Reminders Endpoints
router.get('/calendar/events', (req, res) => {
    try {
        const events = query('SELECT * FROM calendar_events WHERE status = "active" ORDER BY start_time ASC');
        res.json({ success: true, events });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/calendar/events', (req, res) => {
    const { title, start_time, end_time, description, location } = req.body || {};
    if (!title || !start_time) {
        return res.status(400).json({ success: false, error: 'title and start_time are required.' });
    }
    try {
        const id = 'evt_' + Date.now();
        const now = new Date().toISOString();
        run(
            `INSERT INTO calendar_events (id, title, description, start_time, end_time, location, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
            [id, title, description || '', start_time, end_time || null, location || '', now]
        );
        res.json({ success: true, id, title, start_time });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.get('/calendar/reminders', (req, res) => {
    try {
        const reminders = query('SELECT * FROM reminders WHERE status = "pending" ORDER BY due_time ASC');
        res.json({ success: true, reminders });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/calendar/reminders', (req, res) => {
    const { title, due_time, priority = 'normal' } = req.body || {};
    if (!title || !due_time) {
        return res.status(400).json({ success: false, error: 'title and due_time are required.' });
    }
    try {
        const id = 'rem_' + Date.now();
        const now = new Date().toISOString();
        run(
            `INSERT INTO reminders (id, title, due_time, priority, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)`,
            [id, title, due_time, priority, now]
        );
        res.json({ success: true, id, title, due_time });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

// Messages / Chat History
router.get('/chat/history', (req, res) => {
    const { conversationId = 'default' } = req.query;
    try {
        const messages = memoryManager.getRecentMessages(conversationId, 100);
        res.json({ success: true, messages });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;
