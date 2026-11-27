const nodemailer = require('nodemailer');
const { query, run, logAudit } = require('../db/database');

/**
 * Email & Gmail Integration Tool
 * SMTP credentials are read from environment configuration and never from the dashboard.
 * Never executes fake or silent simulated emails.
 */

function isEmailConnected() {
    if (process.env.EMAIL_ENABLED !== 'true' || !process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
        return false;
    }
    const rows = query("SELECT status FROM integrations WHERE id = 'email'");
    return !rows.length || rows[0].status === 'connected';
}

function createTransporter() {
    const user = process.env.EMAIL_USER;
    const pass = process.env.EMAIL_PASS;
    if (!user || !pass) {
        return null;
    }

    return nodemailer.createTransport({
        service: process.env.EMAIL_SERVICE || 'gmail',
        auth: { user, pass }
    });
}

async function verifyEmailConnection() {
    if (process.env.EMAIL_ENABLED !== 'true') {
        return { connected: false, message: 'Set EMAIL_ENABLED=true after configuring email credentials in .env.' };
    }
    const transporter = createTransporter();
    if (!transporter) {
        return { connected: false, message: 'EMAIL_USER and EMAIL_PASS must be configured in .env.' };
    }
    try {
        await transporter.verify();
        return { connected: true };
    } catch (error) {
        return { connected: false, message: `Email connection failed: ${error.message}` };
    }
}

async function sendEmail(params, context = {}) {
    const { to, subject, body, cc, bcc } = params;

    if (!to || !to.trim()) {
        throw new Error('Recipient email address (to) is required.');
    }
    if (!subject || !subject.trim()) {
        throw new Error('Email subject is required.');
    }
    if (!body || !body.trim()) {
        throw new Error('Email body is required.');
    }

    // Phased Integration Check: Is email connected?
    if (!isEmailConnected()) {
        return {
            success: false,
            notConnected: true,
            integration: 'email',
            to: to.trim(),
            subject: subject.trim(),
            status: 'Email is not configured. Set EMAIL_ENABLED, EMAIL_USER, and EMAIL_PASS in .env, then verify the connection.'
        };
    }

    // High risk action: Must be approved by user
    if (!context.approved) {
        return {
            success: false,
            requiresApproval: true,
            action: 'send_email',
            details: {
                to: to.trim(),
                subject: subject.trim(),
                body: body.trim(),
                cc,
                bcc
            },
            message: `User approval is required before sending email to ${to} with subject "${subject}".`
        };
    }

    const transporter = createTransporter();
    const timestamp = new Date().toISOString();

    if (!transporter) {
        return {
            success: false,
            notConnected: true,
            status: 'Email service credentials are not configured in .env.'
        };
    }

    try {
        const info = await transporter.sendMail({
            from: process.env.EMAIL_FROM || process.env.EMAIL_USER,
            to: to.trim(),
            subject: subject.trim(),
            text: body.trim(),
            cc,
            bcc
        });

        logAudit('email_sent', {
            to,
            subject,
            messageId: info.messageId,
            timestamp
        });

        return {
            success: true,
            verified: true,
            messageId: info.messageId,
            to,
            subject,
            status: `Email sent successfully to ${to}.`
        };
    } catch (err) {
        logAudit('email_failed', { to, subject, error: err.message }, 'error');
        throw new Error(`Failed to send email via SMTP: ${err.message}`);
    }
}

async function draftEmail(params) {
    const { to, subject, body } = params;
    const id = 'draft_' + Date.now();
    const now = new Date().toISOString();

    run(
        `INSERT INTO memories (id, key, value, category, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
        [
            id,
            `draft_${id}`,
            JSON.stringify({ to, subject, body, created_at: now }),
            'email_drafts',
            now,
            now
        ]
    );

    const connected = isEmailConnected();
    const saved = query('SELECT key FROM memories WHERE key = ?', [`draft_${id}`]).length === 1;

    return {
        success: saved,
        verified: saved,
        draftId: id,
        to,
        subject,
        body,
        emailConnected: connected,
        status: connected
            ? `Email draft saved for ${to}.`
            : `Draft created locally. Configure SMTP in .env and verify it before sending.`
    };
}

async function readEmails(params = {}) {
    if (!isEmailConnected()) {
        return {
            success: false,
            notConnected: true,
            integration: 'email',
            status: 'Inbox reading is not implemented. Email drafts are stored locally, not read from an inbox.'
        };
    }

    return {
        success: false,
        verified: false,
        notImplemented: true,
        integration: 'email',
        status: 'Inbox reading is not implemented. Drafts are stored locally, but they are not inbox messages.'
    };
}

module.exports = {
    isEmailConnected,
    verifyEmailConnection,
    sendEmail,
    draftEmail,
    readEmails
};
