const { query, run, logAudit } = require('../db/database');
const { executeTool, toolRegistry, validateToolParams } = require('../tools');
const approvalManager = require('./approvalManager');
const planner = require('./planner');

/**
 * Task Executor
 * Executes plans step-by-step, enforces approval gates, verifies results, and handles recovery.
 */

class TaskExecutor {
    constructor() {
        this.eventListeners = [];
    }

    onEvent(listener) {
        this.eventListeners.push(listener);
    }

    emit(event, data) {
        for (const listener of this.eventListeners) {
            try {
                listener(event, data);
            } catch (e) {
                console.error('[Executor Event Error]', e);
            }
        }
    }

    /**
     * Create a task and its steps in the database
     */
    createTask(title, prompt, plan, options = {}) {
        if (!plan || plan.isActionPlan !== true || !Array.isArray(plan.steps) || plan.steps.length === 0) {
            throw new Error('An executable task requires a non-empty action plan.');
        }

        const steps = plan.steps.map((step, index) => {
            const toolName = String(step.tool || '').trim().toLowerCase();
            const tool = toolRegistry[toolName];
            if (!tool) {
                throw new Error(`Planned tool '${toolName || '(empty)'}' is not registered.`);
            }
            const params = step.params || {};
            validateToolParams(toolName, params);
            return {
                id: `step_${Date.now()}_${Math.random().toString(36).slice(2, 8)}_${index + 1}`,
                step_order: index + 1,
                description: step.description || `Step ${index + 1}`,
                tool: toolName,
                params,
                requiresApproval: tool.requiresApproval || Boolean(step.requiresApproval)
            };
        });

        const taskId = 'task_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
        const now = new Date().toISOString();

        run(
            `INSERT INTO tasks (id, title, prompt, status, plan_json, current_step, schedule_id, result_summary, created_at, updated_at)
             VALUES (?, ?, ?, 'pending', ?, 0, ?, '', ?, ?)`,
            [taskId, title, prompt, JSON.stringify(plan), options.scheduleId || null, now, now]
        );

        const insertStep = `INSERT INTO task_steps (id, task_id, step_order, description, tool_name, params_json, requires_approval, status)
                            VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`;

        for (const step of steps) {
            run(insertStep, [
                step.id,
                taskId,
                step.step_order,
                step.description,
                step.tool,
                JSON.stringify(step.params),
                step.requiresApproval ? 1 : 0
            ]);
        }

        logAudit('task_created', { taskId, title, stepsCount: steps.length });

        return this.getTask(taskId);
    }

    _recordStepFailure(taskId, step, message, result = null) {
        const executedAt = new Date().toISOString();
        run(
            `UPDATE task_steps SET status = 'failed', result_json = ?, error_message = ?, executed_at = ? WHERE id = ?`,
            [result ? JSON.stringify(result) : null, message, executedAt, step.id]
        );
        this.emit('step_failed', { taskId, stepId: step.id, error: message });
    }

    _requestApproval(taskId, step, tool) {
        run(`UPDATE task_steps SET requires_approval = 1, status = 'pending' WHERE id = ?`, [step.id]);
        const approval = approvalManager.createApproval(
            taskId,
            step.id,
            step.tool_name,
            step.description,
            step.params,
            tool.riskLevel || 'high'
        );
        const now = new Date().toISOString();
        run(
            `UPDATE tasks SET status = 'waiting_approval', current_step = ?, updated_at = ? WHERE id = ?`,
            [step.step_order, now, taskId]
        );
        this.emit('approval_required', { taskId, stepId: step.id, approval });
        this.emit('task_updated', { taskId, status: 'waiting_approval', step: step.step_order });
        return { status: 'waiting_approval', approvalId: approval.id, step };
    }

    getTask(taskId) {
        const rows = query('SELECT * FROM tasks WHERE id = ?', [taskId]);
        if (!rows || rows.length === 0) return null;

        const task = rows[0];
        const steps = query('SELECT * FROM task_steps WHERE task_id = ? ORDER BY step_order ASC', [taskId]);

        return {
            ...task,
            plan: JSON.parse(task.plan_json || '{}'),
            steps: steps.map(s => ({
                ...s,
                params: JSON.parse(s.params_json || '{}'),
                result: s.result_json ? JSON.parse(s.result_json) : null
            }))
        };
    }

    /**
     * Run or continue execution of a task
     */
    async executeTask(taskId) {
        const task = this.getTask(taskId);
        if (!task) throw new Error(`Task ${taskId} not found.`);

        const now = new Date().toISOString();
        run(`UPDATE tasks SET status = 'in_progress', updated_at = ? WHERE id = ?`, [now, taskId]);
        this.emit('task_updated', { taskId, status: 'in_progress' });

        for (const step of task.steps) {
            if (step.status === 'completed') {
                continue;
            }
            if (step.status === 'failed') {
                break;
            }
            if (step.status === 'running') {
                this._recordStepFailure(taskId, step, 'The previous run ended while this step was in progress; its outcome is unknown and it was not repeated.');
                break;
            }

            const tool = toolRegistry[step.tool_name];
            if (!tool) {
                this._recordStepFailure(taskId, step, `Planned tool '${step.tool_name}' is no longer registered.`);
                break;
            }

            try {
                validateToolParams(step.tool_name, step.params);
            } catch (error) {
                this._recordStepFailure(taskId, step, error.message);
                break;
            }

            const requiresApproval = tool.requiresApproval || Boolean(step.requires_approval);
            let approvalGranted = false;
            if (requiresApproval) {
                if (!step.requires_approval) {
                    run(`UPDATE task_steps SET requires_approval = 1 WHERE id = ?`, [step.id]);
                }
                const approvals = query(
                    `SELECT * FROM approvals WHERE task_id = ? AND step_id = ? ORDER BY created_at DESC LIMIT 1`,
                    [taskId, step.id]
                );

                const existingApproval = approvals && approvals.length > 0 ? approvals[0] : null;

                if (!existingApproval) {
                    return this._requestApproval(taskId, step, tool);
                }

                if (existingApproval.status === 'pending') {
                    run(`UPDATE tasks SET status = 'waiting_approval', updated_at = ? WHERE id = ?`, [now, taskId]);
                    return { status: 'waiting_approval', approvalId: existingApproval.id, step };
                }

                if (existingApproval.status === 'rejected') {
                    run(`UPDATE task_steps SET status = 'failed', error_message = 'Action was rejected by user' WHERE id = ?`, [step.id]);
                    run(`UPDATE tasks SET status = 'cancelled', result_summary = 'Task halted: Step was rejected by user.', updated_at = ? WHERE id = ?`, [now, taskId]);

                    this.emit('task_updated', { taskId, status: 'cancelled' });
                    return { status: 'cancelled', reason: 'User rejected step approval' };
                }
                if (existingApproval.status !== 'approved') {
                    this._recordStepFailure(taskId, step, `Approval has unexpected status '${existingApproval.status}'.`);
                    break;
                }
                approvalGranted = true;
            }

            run(`UPDATE task_steps SET status = 'running' WHERE id = ?`, [step.id]);
            this.emit('step_started', { taskId, stepId: step.id, tool: step.tool_name });

            try {
                const result = await executeTool(step.tool_name, step.params, {
                    approved: approvalGranted,
                    taskId: taskId,
                    stepId: step.id
                });

                if (result && result.success === false && result.requiresApproval) {
                    return this._requestApproval(taskId, step, tool);
                }
                if (!result || result.success !== true || result.verified !== true) {
                    const message = result && (result.status || result.message)
                        ? result.status || result.message
                        : 'Tool did not report a verified success.';
                    this._recordStepFailure(taskId, step, message, result);
                    break;
                }

                const execTime = new Date().toISOString();
                run(
                    `UPDATE task_steps SET status = 'completed', result_json = ?, executed_at = ? WHERE id = ?`,
                    [JSON.stringify(result), execTime, step.id]
                );

                this.emit('step_completed', { taskId, stepId: step.id, result });
            } catch (stepErr) {
                console.error(`[Executor Error] Step ${step.step_order} failed:`, stepErr.message);
                this._recordStepFailure(taskId, step, stepErr.message);
                break;
            }
        }

        // Observe-and-act loop: after the initial plan, let Gemini decide whether
        // verified observations require another registered tool action.
        const dynamicResult = await this._runDynamicLoop(taskId);
        if (dynamicResult.status !== 'completed') {
            const updatedAt = new Date().toISOString();
            if (dynamicResult.status === 'failed' || dynamicResult.status === 'blocked') {
                run(
                    `UPDATE tasks SET status = ?, result_summary = ?, updated_at = ? WHERE id = ?`,
                    [dynamicResult.status, dynamicResult.error || dynamicResult.reason || '', updatedAt, taskId]
                );
                this.emit('task_updated', { taskId, status: dynamicResult.status });
            }
            return dynamicResult;
        }

        const completionTime = new Date().toISOString();
        const updatedTask = this.getTask(taskId);
        const stepOutcomes = updatedTask.steps
            .filter(step => step.status === 'completed' && step.result)
            .map(step => step.result.status || step.result.message || `${step.tool_name} completed successfully.`);
        const summary = dynamicResult.summary || stepOutcomes.join('\n\n');

        run(
            `UPDATE tasks SET status = 'completed', result_summary = ?, updated_at = ? WHERE id = ?`,
            [summary, completionTime, taskId]
        );

        this.emit('task_completed', { taskId, summary });
        this.emit('task_updated', { taskId, status: 'completed' });

        return { status: 'completed', summary, taskId, outcomes: stepOutcomes };
    }

    async _runDynamicLoop(taskId) {
        const maxIterations = parseInt(process.env.AGENT_MAX_LOOP_ITERATIONS, 10) || 8;
        const task = this.getTask(taskId);
        const observations = task.steps
            .filter(step => ['completed', 'failed', 'pending'].includes(step.status))
            .map(step => {
                const resultText = step.result ? JSON.stringify(step.result) : '';
                return {
                    stepId: step.id,
                    tool: step.tool_name,
                    description: step.description,
                    status: step.status === 'pending' ? 'not_run' : step.status,
                    success: step.status === 'completed' &&
                        step.result && step.result.success === true && step.result.verified === true,
                    result: resultText.length > 3000
                        ? `${resultText.slice(0, 3000)} [truncated]`
                        : step.result,
                    error: step.error_message || undefined
                };
            });

        for (let iteration = 0; iteration < maxIterations; iteration++) {
            const decision = await planner.createNextDecision(task.prompt, observations);

            if (decision.loopError) {
                return { status: 'failed', error: decision.loopError, loopComplete: false };
            }
            if (decision.blocked === true) {
                return { status: 'blocked', reason: decision.directAnswer || 'Essential information is required to continue.' };
            }
            if (decision.isComplete === true) {
                const latestObservation = observations[observations.length - 1];
                if (!latestObservation || latestObservation.success !== true) {
                    return {
                        status: 'failed',
                        error: decision.directAnswer || 'The task has no successful tool result verifying completion.',
                        loopComplete: false
                    };
                }
                return {
                    status: 'completed',
                    summary: decision.directAnswer || 'Completed based on the verified tool results.',
                    loopComplete: true
                };
            }

            if (!Array.isArray(decision.nextSteps) || decision.nextSteps.length === 0) {
                return {
                    status: 'failed',
                    error: decision.directAnswer || 'Gemini did not provide a valid next action.',
                    loopComplete: false
                };
            }

            let replanAfterFailure = false;
            for (let i = 0; i < decision.nextSteps.length; i++) {
                const candidate = decision.nextSteps[i];
                const toolName = String(candidate.tool || '').trim().toLowerCase();
                if (!toolRegistry[toolName]) {
                    observations.push({
                        tool: toolName,
                        description: candidate.description || '',
                        status: 'failed',
                        success: false,
                        error: `Gemini selected unregistered tool '${toolName}'.`
                    });
                    replanAfterFailure = true;
                    break;
                }

                const params = candidate.params || {};
                try {
                    validateToolParams(toolName, params);
                } catch (err) {
                    observations.push({
                        tool: toolName,
                        description: candidate.description || '',
                        status: 'failed',
                        success: false,
                        error: err.message
                    });
                    replanAfterFailure = true;
                    break;
                }

                const tool = toolRegistry[toolName];
                const requiresApproval = tool.requiresApproval || Boolean(candidate.requiresApproval);
                const currentTask = this.getTask(taskId);
                const stepId = `step_${taskId}_${currentTask.steps.length + 1}`;
                const stepOrder = currentTask.steps.length + 1;

                run(
                    `INSERT INTO task_steps (id, task_id, step_order, description, tool_name, params_json, requires_approval, status)
                     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
                    [stepId, taskId, stepOrder, candidate.description || `Execute ${toolName}`, toolName, JSON.stringify(params), requiresApproval ? 1 : 0]
                );

                if (requiresApproval) {
                    const step = {
                        id: stepId,
                        step_order: stepOrder,
                        tool_name: toolName,
                        description: candidate.description || `Allow ${toolName}`,
                        params
                    };
                    return this._requestApproval(taskId, step, tool);
                }

                run(`UPDATE task_steps SET status = 'running' WHERE id = ?`, [stepId]);
                this.emit('step_started', { taskId, stepId, tool: toolName });

                try {
                    const result = await executeTool(toolName, params, {
                        approved: false,
                        taskId,
                        stepId
                    });
                    const executedAt = new Date().toISOString();

                    if (result && result.success === false && result.requiresApproval) {
                        return this._requestApproval(taskId, {
                            id: stepId,
                            step_order: stepOrder,
                            tool_name: toolName,
                            description: candidate.description || `Allow ${toolName}`,
                            params
                        }, tool);
                    }
                    if (!result || result.success !== true || result.verified !== true) {
                        const message = result && (result.status || result.message)
                            ? result.status || result.message
                            : 'Tool did not report a verified success.';
                        this._recordStepFailure(taskId, { id: stepId }, message, result);
                        observations.push({
                            stepId,
                            tool: toolName,
                            description: candidate.description || '',
                            status: 'failed',
                            success: false,
                            result,
                            error: message
                        });
                        replanAfterFailure = true;
                        break;
                    }

                    run(`UPDATE task_steps SET status = 'completed', result_json = ?, executed_at = ? WHERE id = ?`,
                        [JSON.stringify(result), executedAt, stepId]);
                    observations.push({
                        stepId,
                        tool: toolName,
                        description: candidate.description || '',
                        status: 'completed',
                        success: true,
                        result
                    });
                    this.emit('step_completed', { taskId, stepId, result });
                } catch (err) {
                    this._recordStepFailure(taskId, { id: stepId }, err.message);
                    observations.push({
                        stepId,
                        tool: toolName,
                        description: candidate.description || '',
                        status: 'failed',
                        success: false,
                        error: err.message
                    });
                    replanAfterFailure = true;
                    break;
                }
            }
            if (replanAfterFailure) continue;
        }

        return {
            status: 'failed',
            error: `Execution stopped after reaching the configured limit of ${maxIterations} observe-and-act iterations.`,
            loopComplete: false
        };
    }

    /**
     * Resume task execution after an approval is granted
     */
    async resumeTask(taskId) {
        return await this.executeTask(taskId);
    }
}

const taskExecutor = new TaskExecutor();
module.exports = taskExecutor;
