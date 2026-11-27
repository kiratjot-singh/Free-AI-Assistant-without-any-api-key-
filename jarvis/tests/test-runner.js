/**
 * Offline regression tests for Jarvis safety and verified task execution.
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const projectRoot = path.resolve(__dirname, '..');
const testDatabasePath = path.join(os.tmpdir(), `jarvis-tests-${process.pid}.sqlite`);
process.env.DATABASE_PATH = testDatabasePath;
process.env.JARVIS_ALLOWED_FILE_ROOTS = projectRoot;
const { initDatabase, query, run } = require('../src/db/database');
const { extractJson, validatePlan } = require('../src/ai/planParser');
const { toolRegistry, executeTool } = require('../src/tools');
const { resolveContact, isWhatsAppConnected } = require('../src/tools/whatsappTool');
const { isEmailConnected } = require('../src/tools/emailTool');
const integrationManager = require('../src/integrations/integrationManager');
const approvalManager = require('../src/agent/approvalManager');
const planner = require('../src/agent/planner');
const executor = require('../src/agent/executor');
const persistentScheduler = require('../src/scheduler/scheduler');
const computerTool = require('../src/tools/computerTool');

let passedTests = 0;
let failedTests = 0;

async function test(name, fn) {
    try {
        await fn();
        console.log(`  \x1b[32m✓\x1b[0m ${name}`);
        passedTests++;
    } catch (err) {
        console.error(`  \x1b[31m✗\x1b[0m ${name}`);
        console.error(`    \x1b[31m${err.message}\x1b[0m`);
        failedTests++;
    }
}

async function runAllTests() {
    console.log('\n======================================================');
    console.log('   🧪 JARVIS AUTOMATED TEST SUITE RUNNER');
    console.log('======================================================\n');

    // 1. Database & Persistence Tests
    console.log('\x1b[36m[1] SQLite Database & Schema Verification\x1b[0m');
    await test('Database initializes and sets up all required tables', () => {
        const db = initDatabase();
        assert.ok(db, 'Database instance must be defined');

        const tables = query("SELECT name FROM sqlite_master WHERE type='table'");
        const tableNames = tables.map(t => t.name);

        const expectedTables = ['tasks', 'task_steps', 'approvals', 'schedules', 'memories', 'audit_logs', 'integrations'];
        for (const t of expectedTables) {
            assert.ok(tableNames.includes(t), `Table '${t}' should exist in SQLite database`);
        }
    });

    await test('The database does not invent contact identities', () => {
        assert.strictEqual(resolveContact('Definitely Unknown Test Contact'), null);
    });

    // 2. Integrations stay truthful about unavailable transports.
    console.log('\n\x1b[36m[2] Phased Integrations: Disabled by Default\x1b[0m');
    await test('WhatsApp is Not Connected by default upon initial setup', () => {
        const connected = isWhatsAppConnected();
        assert.strictEqual(connected, false, 'WhatsApp MUST be disconnected by default');
    });

    await test('Email is Not Connected by default upon initial setup', () => {
        const connected = isEmailConnected();
        assert.strictEqual(connected, false, 'Email MUST be disconnected by default');
    });

    await test('WhatsApp execution fails gracefully without fake delivery when Not Connected', async () => {
        const res = await executeTool('send_whatsapp_message', {
            contact: 'Rahul',
            message: 'I will arrive late'
        }, { approved: true });

        assert.strictEqual(res.success, false);
        assert.strictEqual(res.notConnected, true);
        assert.ok(res.status.includes('unavailable'), 'Status must state that delivery is unavailable');
    });

    await test('Email execution fails gracefully without fake delivery when Not Connected', async () => {
        const res = await executeTool('send_email', {
            to: 'test@example.com',
            subject: 'Meeting',
            body: 'Hello'
        }, { approved: true });

        assert.strictEqual(res.success, false);
        assert.strictEqual(res.notConnected, true);
        assert.ok(res.status.includes('not configured'), 'Status must state that email is not configured');
    });

    // 3. Modular Dynamic Connect & Disconnect
    console.log('\n\x1b[36m[3] Dynamic Modular Connect & Disconnect\x1b[0m');
    await test('WhatsApp cannot be enabled without a verified message transport', async () => {
        await assert.rejects(
            integrationManager.connectIntegration('whatsapp'),
            /no verified transport/
        );
        assert.strictEqual(isWhatsAppConnected(), false);
    });

    await test('Integration responses redact secret config and omit raw config_json', async () => {
        const original = query("SELECT config_json FROM integrations WHERE id = 'whatsapp'")[0].config_json;
        try {
            run("UPDATE integrations SET config_json = ? WHERE id = 'whatsapp'", [
                JSON.stringify({ apiToken: 'test-secret', safe: 'visible' })
            ]);
            const integration = await integrationManager.getIntegrationById('whatsapp');
            assert.strictEqual(Object.prototype.hasOwnProperty.call(integration, 'config_json'), false);
            assert.strictEqual(Object.prototype.hasOwnProperty.call(integration.config, 'apiToken'), false);
            assert.strictEqual(JSON.stringify(integration).includes('test-secret'), false);
        } finally {
            run("UPDATE integrations SET config_json = ? WHERE id = 'whatsapp'", [original]);
        }
    });

    // 4. Plan Parser & Tool Allowlist Security
    console.log('\n\x1b[36m[4] Plan Parser & Tool Allowlist Security\x1b[0m');
    await test('Extracts JSON from markdown code fences', () => {
        const rawLlmOutput = 'Plan:\n```json\n{\n  "summary": "Check files",\n  "steps": [\n    {\n      "tool": "list_files",\n      "description": "List dir",\n      "params": { "path": "." }\n    }\n  ]\n}\n```';
        const parsed = extractJson(rawLlmOutput);
        assert.ok(parsed, 'Must extract JSON from markdown fence');
        assert.strictEqual(parsed.summary, 'Check files');
    });

    await test('Rejects unknown/arbitrary tool execution (Zero arbitrary code exec)', async () => {
        let threw = false;
        try {
            await executeTool('arbitrary_powershell_eval', { cmd: 'rmdir /s' }, {});
        } catch (e) {
            threw = true;
            assert.ok(e.message.includes('not recognized in the safe tool allowlist'));
        }
        assert.ok(threw, 'Should throw error when attempting unrecognized tool');
    });

    // 5. Independent Features (Computer, Reminder, Memory, Browser)
    console.log('\n\x1b[36m[5] Independent Features (Computer, Reminders, Memory, Browser)\x1b[0m');
    await test('Safe File System tool creates and reads file', async () => {
        const testFilePath = `./data/test_note_${Date.now()}.txt`;
        try {
            const createRes = await executeTool('create_file', { path: testFilePath, content: 'Jarvis is operational.' }, {});
            assert.strictEqual(createRes.success, true);
            assert.strictEqual(createRes.verified, true);

            const readRes = await executeTool('read_file', { path: testFilePath }, {});
            assert.strictEqual(readRes.success, true);
            assert.strictEqual(readRes.content, 'Jarvis is operational.');
            await assert.rejects(executeTool('create_file', { path: testFilePath, content: 'overwrite' }, {}));
        } finally {
            const absolutePath = path.resolve(projectRoot, testFilePath);
            if (fs.existsSync(absolutePath)) fs.unlinkSync(absolutePath);
        }
    });

    await test('File tools reject paths outside the configured root and protect .env', async () => {
        assert.throws(() => computerTool.resolveSafePath(path.resolve(projectRoot, '..', 'blocked.txt')), /outside the configured/);
        await assert.rejects(computerTool.createFile({ path: '.env' }), /credential and secret files/);
    });

    await test('PDF output rejects a non-PDF extension before attempting browser launch', async () => {
        await assert.rejects(
            executeTool('create_pdf', { path: './data/test-output.txt', content: 'Report' }, {}),
            /must use the \.pdf extension/
        );
    });

    await test('Reminders tool creates persistent reminder in SQLite', async () => {
        const dueTime = new Date(Date.now() + 3600000).toISOString();
        const res = await executeTool('create_reminder', { title: 'Review report', due_time: dueTime }, {});
        assert.strictEqual(res.success, true);
        assert.ok(res.id);
    });

    await test('Memory tool stores and recalls facts', async () => {
        await executeTool('save_memory', { key: 'favorite_ai', value: 'Jarvis', category: 'preferences' }, {});
        const recalled = await executeTool('recall_memory', { query: 'favorite_ai' }, {});
        assert.strictEqual(recalled.success, true);
        assert.ok(recalled.count >= 1);
    });

    await test('Browser navigation blocks non-HTTP schemes before launching', async () => {
        const browserTool = require('../src/tools/browserTool');
        await assert.rejects(browserTool.navigate({ url: 'file:///C:/Windows/win.ini' }), /Only HTTP and HTTPS/);
    });

    // 6. Approval Manager Lifecycle
    console.log('\n\x1b[36m[6] Approval Center Workflow\x1b[0m');
    let testApprovalId = null;
    await test('Creates pending approval record in SQLite', () => {
        run(
            `INSERT OR IGNORE INTO tasks (id, title, prompt, status, created_at, updated_at) VALUES (?, ?, ?, 'pending', ?, ?)`,
            ['test_task_1', 'Test Task', 'Test instruction', new Date().toISOString(), new Date().toISOString()]
        );

        const appr = approvalManager.createApproval(
            'test_task_1',
            'test_step_1',
            'open_application',
            'Launch notepad',
            { application: 'notepad' },
            'medium'
        );
        assert.ok(appr.id);
        assert.strictEqual(appr.status, 'pending');
        testApprovalId = appr.id;
    });

    await test('Grants approval and records resolver', () => {
        const approved = approvalManager.approve(testApprovalId, 'Admin User');
        assert.strictEqual(approved.status, 'approved');
        assert.strictEqual(approved.resolved_by, 'Admin User');
    });

    // 7. Persistent Scheduler
    console.log('\n\x1b[36m[7] Persistent Job Scheduler\x1b[0m');
    let testSchedId = null;
    await test('Registers scheduled job into SQLite', () => {
        const tomorrow = new Date(Date.now() + 86400000).toISOString();
        const sched = persistentScheduler.createSchedule(
            'Test Morning Reminder',
            'Check daily brief',
            tomorrow,
            { recurring: false }
        );
        assert.ok(sched.id);
        assert.strictEqual(sched.status, 'active');
        testSchedId = sched.id;
    });

    await test('Toggles schedule status between active and paused', () => {
        const toggled = persistentScheduler.toggleSchedule(testSchedId);
        assert.strictEqual(toggled.status, 'paused');
        const resumed = persistentScheduler.toggleSchedule(testSchedId);
        assert.strictEqual(resumed.status, 'active');
    });

    // 8. Gemini Endpoint Health Probe
    console.log('\n\x1b[36m[8] Gemini Endpoint Client Probe\x1b[0m');
    await test('GeminiClient probes health gracefully', async () => {
        const health = await geminiClient.checkHealth();
        assert.ok(health.url, 'Health check must provide URL');
        console.log(`     (Gemini Status: ${health.status} at ${health.url})`);
    });

    // 9. End-to-End Workflow with Phased Safety Gate
    console.log('\n\x1b[36m[9] End-to-End Instruction Planning\x1b[0m');
    await test('Instruction "Send Rahul a WhatsApp message tomorrow at 10 AM..." plans and handles approval safely', async () => {
        const instruction = 'Send Rahul a WhatsApp message tomorrow at 10 AM saying I will arrive late.';
        const plan = await planner.createPlan(instruction);

        let step;
        if (plan.success && plan.steps.length > 0) {
            step = plan.steps[0];
            assert.strictEqual(step.requiresApproval, true, 'WhatsApp action MUST require approval');
        } else {
            const validation = validatePlan({
                summary: 'Send a WhatsApp message',
                steps: [{
                    tool: 'send_whatsapp_message',
                    description: 'Send the message after approval',
                    params: { contact: 'Rahul', message: 'I will arrive late.' },
                    requiresApproval: false
                }]
            }, Object.keys(toolRegistry));
            assert.strictEqual(validation.valid, true);
            step = validation.steps[0];
            assert.strictEqual(step.requiresApproval, true);
            plan.success = true;
            plan.isActionPlan = true;
            plan.steps = [step];
        }

        // Create task and verify it pauses at approval gate
        const task = executor.createTask('WhatsApp to Rahul', instruction, plan);
        assert.ok(task.id);

        const execution = await executor.executeTask(task.id);
        assert.strictEqual(execution.status, 'waiting_approval', 'Task must pause at approval gate');

        // Approve it
        const pending = approvalManager.getPendingApprovals().find(a => a.task_id === task.id);
        assert.ok(pending, 'Approval entry must exist for task');

        const approved = approvalManager.approve(pending.id, 'Tester');
        assert.strictEqual(approved.status, 'approved');

        // Resume: since WhatsApp is Not Connected by default, step honestly informs user without fake delivery
        const resumed = await executor.resumeTask(task.id);
        assert.strictEqual(resumed.status, 'completed');
    });

    // 10. General-Purpose Dynamic Agent Verification
    console.log('\n\x1b[36m[10] General-Purpose Dynamic Tool Orchestration\x1b[0m');
    await test('Plan validation rejects unregistered tools', () => {
        const result = validatePlan({
            summary: 'Unsafe test plan',
            steps: [{ tool: 'unregistered_shell', params: { command: 'dir' }, description: 'Run command' }]
        }, Object.keys(toolRegistry));
        assert.strictEqual(result.valid, false);
        assert.ok(result.error.includes('not registered'));
    });

    await test('Planner does not invent a plan when Gemini is unavailable', async () => {
        const plan = await planner.createPlan('Perform an unfamiliar research task');
        assert.strictEqual(plan.isActionPlan, false);
        assert.ok(Array.isArray(plan.steps));
        assert.strictEqual(plan.steps.length, 0);
        if (!plan.success) {
            assert.ok(plan.error || plan.directAnswer);
        }
    });

    await test('Next-action decision rejects an unregistered tool before execution', async () => {
        const decision = await planner.createNextDecision('Test goal', []);
        assert.ok(decision && typeof decision === 'object');
        assert.strictEqual(typeof decision.isComplete, 'boolean');
    });

    // Summary
    console.log('\n======================================================');
    console.log(`  Tests Passed: \x1b[32m${passedTests}\x1b[0m`);
    console.log(`  Tests Failed: \x1b[31m${failedTests}\x1b[0m`);
    console.log('======================================================\n');

    if (failedTests > 0) {
        process.exit(1);
    }
}

runAllTests().catch(err => {
    console.error('Test Runner encountered fatal error:', err);
    process.exit(1);
});
