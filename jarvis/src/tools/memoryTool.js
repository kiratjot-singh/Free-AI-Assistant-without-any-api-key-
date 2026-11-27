const { query, run, logAudit } = require('../db/database');

/**
 * Long-Term Semantic & Fact Memory Tool
 */

async function saveMemory(params) {
    const { key, value, category = 'general' } = params;

    if (!key || !key.trim()) {
        throw new Error('Memory key is required.');
    }
    if (value === undefined || value === null) {
        throw new Error('Memory value is required.');
    }

    const cleanKey = key.trim().toLowerCase().replace(/\s+/g, '_');
    const cleanValue = typeof value === 'object' ? JSON.stringify(value) : String(value);
    const now = new Date().toISOString();
    const id = 'mem_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);

    run(
        `INSERT INTO memories (id, key, value, category, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, category = excluded.category, updated_at = excluded.updated_at`,
        [id, cleanKey, cleanValue, category, now, now]
    );

    logAudit('memory_saved', { key: cleanKey, category });

    return {
        success: true,
        verified: query('SELECT key FROM memories WHERE key = ?', [cleanKey]).length === 1,
        key: cleanKey,
        category,
        status: `Memory for '${cleanKey}' successfully saved.`
    };
}

async function recallMemory(params) {
    const { query: searchQuery, category } = params;

    let sql = 'SELECT id, key, value, category, updated_at FROM memories';
    const sqlParams = [];

    if (category) {
        sql += ' WHERE category = ?';
        sqlParams.push(category);
    }

    const all = query(sql, sqlParams);
    let filtered = all;

    if (searchQuery && searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        filtered = all.filter(m => m.key.includes(q) || m.value.toLowerCase().includes(q));
    }

    return {
        success: true,
        verified: true,
        count: filtered.length,
        memories: filtered,
        status: `Found ${filtered.length} matching memories.`
    };
}

async function listMemories(params = {}) {
    const { limit = 50 } = params;
    const memories = query(
        `SELECT id, key, value, category, created_at, updated_at FROM memories ORDER BY updated_at DESC LIMIT ?`,
        [limit]
    );

    return {
        success: true,
        verified: true,
        count: memories.length,
        memories,
        status: `Retrieved ${memories.length} memories.`
    };
}

module.exports = {
    saveMemory,
    recallMemory,
    listMemories
};
