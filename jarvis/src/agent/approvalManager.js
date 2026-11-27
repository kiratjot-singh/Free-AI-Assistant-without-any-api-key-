const { query, run, logAudit } = require('../db/database');

/**
 * Approval Manager
 * Manages the security approvals lifecycle.
 * Actions like sending WhatsApp, sending emails, or deleting files are halted until explicitly approved.
 */

class ApprovalManager {
    createApproval(taskId, stepId, actionType, description, details, riskLevel = 'medium') {
        const id = 'appr_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
        const now = new Date().toISOString();

        run(
            `INSERT INTO approvals (id, task_id, step_id, action_type, description, details_json, risk_level, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
            [id, taskId, stepId, actionType, description, JSON.stringify(details), riskLevel, now]
        );

        logAudit('approval_requested', {
            approvalId: id,
            taskId,
            stepId,
            actionType,
            description,
            riskLevel
        }, 'warn');

        return {
            id,
            taskId,
            stepId,
            actionType,
            description,
            details,
            riskLevel,
            status: 'pending',
            created_at: now
        };
    }

    getPendingApprovals() {
        const rows = query(
            `SELECT a.id, a.task_id, a.step_id, a.action_type, a.description, a.details_json, a.risk_level, a.status, a.created_at,
                    t.title as task_title, t.prompt as task_prompt
             FROM approvals a
             LEFT JOIN tasks t ON a.task_id = t.id
             WHERE a.status = 'pending'
             ORDER BY a.created_at DESC`
        );

        return rows.map(r => ({
            ...r,
            details: JSON.parse(r.details_json || '{}')
        }));
    }

    getApprovalById(id) {
        const row = query('SELECT * FROM approvals WHERE id = ?', [id]);
        if (!row || row.length === 0) return null;
        return {
            ...row[0],
            details: JSON.parse(row[0].details_json || '{}')
        };
    }

    approve(approvalId, resolvedBy = 'User') {
        const approval = this.getApprovalById(approvalId);
        if (!approval) throw new Error(`Approval ${approvalId} not found.`);
        if (approval.status !== 'pending') throw new Error(`Approval is already ${approval.status}.`);

        const now = new Date().toISOString();
        run(
            `UPDATE approvals SET status = 'approved', resolved_at = ?, resolved_by = ? WHERE id = ?`,
            [now, resolvedBy, approvalId]
        );

        logAudit('approval_granted', {
            approvalId,
            taskId: approval.task_id,
            actionType: approval.action_type,
            resolvedBy
        });

        return {
            ...approval,
            status: 'approved',
            resolved_at: now,
            resolved_by: resolvedBy
        };
    }

    reject(approvalId, reason = 'Rejected by user', resolvedBy = 'User') {
        const approval = this.getApprovalById(approvalId);
        if (!approval) throw new Error(`Approval ${approvalId} not found.`);
        if (approval.status !== 'pending') throw new Error(`Approval is already ${approval.status}.`);

        const now = new Date().toISOString();
        run(
            `UPDATE approvals SET status = 'rejected', resolved_at = ?, resolved_by = ? WHERE id = ?`,
            [now, `${resolvedBy}: ${reason}`, approvalId]
        );

        logAudit('approval_rejected', {
            approvalId,
            taskId: approval.task_id,
            reason,
            resolvedBy
        }, 'warn');

        return {
            ...approval,
            status: 'rejected',
            resolved_at: now,
            resolved_by: resolvedBy,
            reason
        };
    }
}

module.exports = new ApprovalManager();
