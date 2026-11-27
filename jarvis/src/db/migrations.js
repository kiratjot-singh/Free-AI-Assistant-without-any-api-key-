const { initDatabase, getDbPath } = require('./database');

function runMigrations() {
    console.log('[*] Running SQLite migrations...');
    const db = initDatabase();
    console.log(`[OK] SQLite Database initialized successfully at: ${getDbPath()}`);
    return true;
}

if (require.main === module) {
    runMigrations();
}

module.exports = { runMigrations };
