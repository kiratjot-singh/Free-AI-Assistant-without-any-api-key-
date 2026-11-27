const { query, run, logAudit } = require('../db/database');
const geminiClient = require('../ai/geminiClient');
const emailTool = require('../tools/emailTool');

function redactConfig(value) {
    if (Array.isArray(value)) return value.map(redactConfig);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value)
        .filter(([key]) => !/(pass(word)?|secret|token|credential|api.?key)/i.test(key))
        .map(([key, item]) => [key, redactConfig(item)]));
}

/**
 * Integration Manager
 * Manages configuration, connectivity checks, and dynamic connect/disconnect states.
 * Email is verified against environment configuration; unsupported transports stay disabled.
 */

class IntegrationManager {
    async getIntegrations() {
        const rows = query('SELECT * FROM integrations ORDER BY category ASC');
        return rows.map(row => {
            const config = redactConfig(JSON.parse(row.config_json || '{}'));
            const { config_json, ...publicIntegration } = row;
            const status = row.id === 'whatsapp'
                ? 'not_connected'
                : row.id === 'email'
                    ? (emailTool.isEmailConnected() ? 'connected' : 'not_connected')
                    : row.status;
            return { ...publicIntegration, status, config };
        });
    }

    async getIntegrationById(id) {
        const rows = query('SELECT * FROM integrations WHERE id = ?', [id]);
        if (!rows || rows.length === 0) return null;
        const { config_json, ...integration } = rows[0];
        return {
            ...integration,
            config: redactConfig(JSON.parse(config_json || '{}'))
        };
    }

    /**
     * Connect an integration dynamically from dashboard
     */
    async connectIntegration(id) {
        const existing = await this.getIntegrationById(id);
        if (!existing) {
            throw new Error(`Integration '${id}' not found.`);
        }
        if (id === 'whatsapp') {
            throw new Error('WhatsApp messaging has no verified transport and will remain disabled.');
        }
        if (id !== 'email') {
            throw new Error(`Integration '${id}' does not require user credentials.`);
        }

        const verification = await emailTool.verifyEmailConnection();
        if (!verification.connected) {
            throw new Error(verification.message);
        }

        const mergedConfig = {
            ...existing.config,
            service: process.env.EMAIL_SERVICE || 'gmail',
            user: process.env.EMAIL_USER,
            enabled: true
        };

        const now = new Date().toISOString();
        run(
            `UPDATE integrations SET status = 'connected', config_json = ?, last_checked = ? WHERE id = ?`,
            [JSON.stringify(mergedConfig), now, id]
        );

        logAudit('integration_connected', { id, config: redactConfig(mergedConfig) });

        return {
            id,
            status: 'connected',
            config: redactConfig(mergedConfig),
            message: `${existing.display_name} has been connected successfully.`
        };
    }

    /**
     * Disconnect an integration
     */
    async disconnectIntegration(id) {
        const existing = await this.getIntegrationById(id);
        if (!existing) {
            throw new Error(`Integration '${id}' not found.`);
        }

        const updatedConfig = redactConfig({ ...existing.config, enabled: false });

        const now = new Date().toISOString();
        run(
            `UPDATE integrations SET status = 'not_connected', config_json = ?, last_checked = ? WHERE id = ?`,
            [JSON.stringify(updatedConfig), now, id]
        );

        logAudit('integration_disconnected', { id });

        return {
            id,
            status: 'not_connected',
            message: `${existing.display_name} has been disconnected.`
        };
    }

    /**
     * Test connection for an integration
     */
    async testIntegration(id) {
        const integration = await this.getIntegrationById(id);
        if (!integration) {
            throw new Error(`Integration '${id}' not found.`);
        }

        let status = integration.status;
        let message = '';
        let details = {};

        switch (id) {
            case 'gemini': {
                const health = await geminiClient.checkHealth();
                if (health.connected) {
                    status = 'connected';
                    message = `Connected to Gemini endpoint at ${health.url} (${health.latencyMs}ms)`;
                } else {
                    status = 'error';
                    message = health.error || 'Gemini endpoint is unreachable.';
                }
                details = health;
                break;
            }
            case 'whatsapp': {
                status = 'not_connected';
                message = 'No verified WhatsApp message transport is implemented; the integration remains disabled.';
                break;
            }
            case 'email': {
                const verification = await emailTool.verifyEmailConnection();
                if (!verification.connected) {
                    status = 'not_connected';
                    message = verification.message;
                } else {
                    status = 'connected';
                    message = 'Email SMTP connection verified.';
                }
                break;
            }
            case 'browser': {
                try {
                    const { chromium } = require('playwright');
                    const browser = await chromium.launch({ headless: true });
                    await browser.close();
                    status = 'connected';
                    message = 'Playwright browser automation engine launched and verified.';
                } catch (e) {
                    status = 'error';
                    message = `Browser launch error: ${e.message}`;
                }
                break;
            }
            case 'computer': {
                status = 'connected';
                message = 'Computer file system & safe application launcher operational.';
                break;
            }
            case 'scheduler': {
                status = 'connected';
                message = 'SQLite Persistent Scheduler engine operational.';
                break;
            }
            default:
                status = 'connected';
                message = 'Module operational.';
        }

        const now = new Date().toISOString();
        run('UPDATE integrations SET status = ?, last_checked = ? WHERE id = ?', [status, now, id]);
        logAudit('integration_tested', { id, status, message });

        return {
            id,
            status,
            message,
            details,
            testedAt: now
        };
    }
}

module.exports = new IntegrationManager();
