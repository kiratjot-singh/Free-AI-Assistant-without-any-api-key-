const { query, run } = require('../db/database');

/**
 * Memory Manager
 * Manages conversational context, short-term history, and long-term memory.
 */

class MemoryManager {
    /**
     * Get recent conversation messages
     */
    getRecentMessages(conversationId = 'default', limit = 10) {
        return query(
            `SELECT id, role, content, metadata_json, created_at
             FROM messages
             WHERE conversation_id = ?
             ORDER BY created_at DESC, rowid DESC
             LIMIT ?`,
            [conversationId, limit]
        ).reverse();
    }

    /**
     * Append a message to the conversation
     */
    addMessage(role, content, conversationId = 'default', metadata = {}) {
        const id = 'msg_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
        const now = new Date().toISOString();

        run(
            `INSERT INTO messages (id, conversation_id, role, content, metadata_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [id, conversationId, role, content, JSON.stringify(metadata), now]
        );

        // Update conversation updated_at
        run(`UPDATE conversations SET updated_at = ? WHERE id = ?`, [now, conversationId]);

        return { id, role, content, created_at: now };
    }

    /**
     * Retrieve relevant long-term memories to inject into prompt
     */
    getContextMemories(maxItems = 15) {
        const memories = query(
            `SELECT key, value, category FROM memories ORDER BY updated_at DESC LIMIT ?`,
            [maxItems]
        );

        return memories.map(m => {
            return `[${m.category.toUpperCase()}] ${m.key}: ${m.value}`;
        }).join('\n');
    }

    /**
     * Save key-value fact
     */
    setMemory(key, value, category = 'general') {
        const id = 'mem_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
        const now = new Date().toISOString();
        const strVal = typeof value === 'object' ? JSON.stringify(value) : String(value);

        run(
            `INSERT INTO memories (id, key, value, category, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, category = excluded.category, updated_at = excluded.updated_at`,
            [id, key.toLowerCase().trim(), strVal, category, now, now]
        );
    }

    /**
     * Query memory
     */
    getMemory(key) {
        return query('SELECT value FROM memories WHERE key = ?', [key.toLowerCase().trim()]);
    }
}

module.exports = new MemoryManager();
