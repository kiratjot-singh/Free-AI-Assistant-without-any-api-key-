const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

let dbInstance = null;

function getDbPath() {
    const rawPath = process.env.DATABASE_PATH || './data/jarvis.sqlite';
    if (path.isAbsolute(rawPath)) {
        return rawPath;
    }
    // Resolve relative to jarvis project root
    return path.resolve(__dirname, '..', '..', rawPath);
}

function initDatabase() {
    if (dbInstance) {
        return dbInstance;
    }

    const dbPath = getDbPath();
    const dataDir = path.dirname(dbPath);

    if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
    }

    dbInstance = new DatabaseSync(dbPath);

    // Enable WAL mode for better concurrency and performance
    try {
        dbInstance.exec('PRAGMA journal_mode = WAL;');
        dbInstance.exec('PRAGMA foreign_keys = ON;');
    } catch (e) {
        // WAL pragma might fail in memory or certain environments, continue safely
    }

    createSchema(dbInstance);
    seedDefaults(dbInstance);

    return dbInstance;
}

function createSchema(db) {
    db.exec(`
        -- Tasks table
        CREATE TABLE IF NOT EXISTS tasks (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            prompt TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            plan_json TEXT,
            current_step INTEGER DEFAULT 0,
            schedule_id TEXT,
            result_summary TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        -- Task Steps table
        CREATE TABLE IF NOT EXISTS task_steps (
            id TEXT PRIMARY KEY,
            task_id TEXT NOT NULL,
            step_order INTEGER NOT NULL,
            description TEXT NOT NULL,
            tool_name TEXT NOT NULL,
            params_json TEXT,
            requires_approval INTEGER DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'pending',
            result_json TEXT,
            error_message TEXT,
            executed_at TEXT,
            FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
        );

        -- Approvals table
        CREATE TABLE IF NOT EXISTS approvals (
            id TEXT PRIMARY KEY,
            task_id TEXT NOT NULL,
            step_id TEXT,
            action_type TEXT NOT NULL,
            description TEXT NOT NULL,
            details_json TEXT NOT NULL,
            risk_level TEXT DEFAULT 'medium',
            status TEXT NOT NULL DEFAULT 'pending',
            created_at TEXT NOT NULL,
            resolved_at TEXT,
            resolved_by TEXT,
            FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
        );

        -- Persistent Schedules table
        CREATE TABLE IF NOT EXISTS schedules (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            prompt TEXT NOT NULL,
            cron_expr TEXT,
            target_time TEXT,
            next_run_at TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'active',
            recurring INTEGER DEFAULT 0,
            action_type TEXT DEFAULT 'prompt',
            action_payload TEXT,
            created_at TEXT NOT NULL,
            last_run_at TEXT
        );

        -- Long-term Semantic & Fact Memory
        CREATE TABLE IF NOT EXISTS memories (
            id TEXT PRIMARY KEY,
            key TEXT NOT NULL UNIQUE,
            value TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'general',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        -- Audit Logs
        CREATE TABLE IF NOT EXISTS audit_logs (
            id TEXT PRIMARY KEY,
            event_type TEXT NOT NULL,
            details_json TEXT,
            level TEXT DEFAULT 'info',
            timestamp TEXT NOT NULL
        );

        -- Conversations & Messages
        CREATE TABLE IF NOT EXISTS conversations (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS messages (
            id TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            metadata_json TEXT,
            created_at TEXT NOT NULL,
            FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
        );

        -- Integrations Status
        CREATE TABLE IF NOT EXISTS integrations (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            display_name TEXT NOT NULL,
            category TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'disconnected',
            config_json TEXT,
            last_checked TEXT
        );

        -- Calendar Events
        CREATE TABLE IF NOT EXISTS calendar_events (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            description TEXT,
            start_time TEXT NOT NULL,
            end_time TEXT,
            location TEXT,
            status TEXT DEFAULT 'active',
            created_at TEXT NOT NULL
        );

        -- Reminders
        CREATE TABLE IF NOT EXISTS reminders (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            due_time TEXT NOT NULL,
            priority TEXT DEFAULT 'normal',
            status TEXT DEFAULT 'pending',
            created_at TEXT NOT NULL
        );
    `);

    const taskColumns = db.prepare('PRAGMA table_info(tasks)').all();
    if (!taskColumns.some(column => column.name === 'schedule_id')) {
        db.exec('ALTER TABLE tasks ADD COLUMN schedule_id TEXT');
    }
}

function seedDefaults(db) {
    // Seed integrations
    const integrations = [
        {
            id: 'gemini',
            name: 'gemini',
            display_name: 'Gemini Local LLM Endpoint',
            category: 'ai',
            status: 'connected',
            config_json: JSON.stringify({
                url: process.env.GEMINI_ENDPOINT_URL || 'http://localhost:5000/chat',
                type: 'cdp_proxy',
                description: 'Existing Playwright Chrome CDP bridge'
            }),
            last_checked: new Date().toISOString()
        },
        {
            id: 'whatsapp',
            name: 'whatsapp',
            display_name: 'WhatsApp Automation',
            category: 'messaging',
            status: 'not_connected',
            config_json: JSON.stringify({
                enabled: false,
                note: 'No verified WhatsApp message transport is implemented.'
            }),
            last_checked: new Date().toISOString()
        },
        {
            id: 'email',
            name: 'email',
            display_name: 'Gmail & Email Service',
            category: 'email',
            status: 'not_connected',
            config_json: JSON.stringify({
                enabled: process.env.EMAIL_ENABLED === 'true',
                service: process.env.EMAIL_SERVICE || 'gmail',
                user: process.env.EMAIL_USER || '',
                note: 'Configure SMTP in .env and verify the connection from the dashboard.'
            }),
            last_checked: new Date().toISOString()
        },
        {
            id: 'browser',
            name: 'browser',
            display_name: 'Browser Automation (Playwright)',
            category: 'automation',
            status: 'connected',
            config_json: JSON.stringify({
                headless: process.env.BROWSER_HEADLESS !== 'false'
            }),
            last_checked: new Date().toISOString()
        },
        {
            id: 'computer',
            name: 'computer',
            display_name: 'Computer & Desktop Operator',
            category: 'system',
            status: 'connected',
            config_json: JSON.stringify({
                allowedActions: ['create_file', 'read_file', 'move_file', 'delete_file', 'open_application']
            }),
            last_checked: new Date().toISOString()
        },
        {
            id: 'scheduler',
            name: 'scheduler',
            display_name: 'Persistent Job Engine',
            category: 'core',
            status: 'connected',
            config_json: JSON.stringify({
                storage: 'sqlite',
                checkIntervalSeconds: 5
            }),
            last_checked: new Date().toISOString()
        }
    ];

    const insertIntegration = db.prepare(`
        INSERT INTO integrations (id, name, display_name, category, status, config_json, last_checked)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            display_name = excluded.display_name,
            category = excluded.category,
            status = CASE
                WHEN excluded.id = 'whatsapp' THEN 'not_connected'
                WHEN excluded.id = 'email' AND integrations.config_json = excluded.config_json THEN integrations.status
                ELSE excluded.status
            END,
            config_json = excluded.config_json,
            last_checked = excluded.last_checked
    `);

    for (const item of integrations) {
        insertIntegration.run(
            item.id,
            item.name,
            item.display_name,
            item.category,
            item.status,
            item.config_json,
            item.last_checked
        );
    }

    // Seed only device/user-neutral preferences. Contacts are never invented.
    const defaultMemories = [
        {
            id: 'mem_user_name',
            key: 'user_name',
            value: 'Kiratjot Singh',
            category: 'preferences'
        },
        {
            id: 'mem_timezone',
            key: 'timezone',
            value: 'Asia/Kolkata (IST, UTC+5:30)',
            category: 'preferences'
        }
    ];

    const insertMemory = db.prepare(`
        INSERT OR IGNORE INTO memories (id, key, value, category, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
    `);

    const now = new Date().toISOString();
    for (const mem of defaultMemories) {
        insertMemory.run(mem.id, mem.key, mem.value, mem.category, now, now);
    }

    // Ensure default conversation exists
    const defaultConv = db.prepare(`
        INSERT OR IGNORE INTO conversations (id, title, created_at, updated_at)
        VALUES (?, ?, ?, ?)
    `);
    defaultConv.run('default', 'General Assistant Session', now, now);
}

// Database helper functions
function query(sql, params = []) {
    const db = initDatabase();
    const stmt = db.prepare(sql);
    return stmt.all(...params);
}

function get(sql, params = []) {
    const db = initDatabase();
    const stmt = db.prepare(sql);
    return stmt.get(...params);
}

function run(sql, params = []) {
    const db = initDatabase();
    const stmt = db.prepare(sql);
    return stmt.run(...params);
}

function logAudit(eventType, details = {}, level = 'info') {
    try {
        const id = 'aud_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7);
        run(
            `INSERT INTO audit_logs (id, event_type, details_json, level, timestamp) VALUES (?, ?, ?, ?, ?)`,
            [id, eventType, JSON.stringify(details), level, new Date().toISOString()]
        );
    } catch (e) {
        console.error('Audit logging error:', e.message);
    }
}

module.exports = {
    initDatabase,
    query,
    get,
    run,
    logAudit,
    getDbPath
};
