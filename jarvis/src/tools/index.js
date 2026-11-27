const browserTool = require('./browserTool');
const computerTool = require('./computerTool');
const calendarTool = require('./calendarTool');
const memoryTool = require('./memoryTool');
const whatsappTool = require('./whatsappTool');
const emailTool = require('./emailTool');

function normalizeSchema(parameters) {
    if (!parameters || typeof parameters !== 'object') {
        return { type: 'object', properties: {}, additionalProperties: false };
    }

    const properties = {};
    const required = [];

    for (const [name, definition] of Object.entries(parameters)) {
        if (typeof definition === 'string') {
            properties[name] = {
                type: definition.includes('boolean') ? 'boolean'
                    : definition.includes('number') ? 'number'
                    : 'string',
                description: definition
            };
        } else {
            properties[name] = definition;
            if (definition.required) {
                required.push(name);
                const copy = { ...definition };
                delete copy.required;
                properties[name] = copy;
            }
        }
    }

    return { type: 'object', properties, required, additionalProperties: false };
}

/**
 * General-Purpose Autonomous Tool Registry
 * Exposes granular, dynamic primitives for Gemini to orchestrate.
 * No hardcoded commands. Gemini decides which primitives to compose.
 */

const toolRegistry = {
    // ==========================================
    // 1. GENERAL BROWSER AUTOMATION PRIMITIVES
    // ==========================================
    browser_explore_and_act: {
        name: 'browser_explore_and_act',
        description: 'Autonomous web agent: Navigates to ANY URL, searches, clicks items, plays videos/music (e.g. YouTube, Spotify), fills forms, and verifies outcomes.',
        category: 'browser',
        requiresApproval: false,
        riskLevel: 'low',
        parameters: {
            url: 'string (target website URL, e.g. "https://www.youtube.com", "https://en.wikipedia.org")',
            searchQuery: 'string (optional: query to search on the site, e.g. "relaxing music", "quantum computing")',
            clickSelector: 'string (optional: CSS/text selector of item to click, or leave blank for auto-selection of top result)',
            waitForMedia: 'boolean (optional: set true for videos or audio to verify playback has started)',
            extractText: 'boolean (optional: set true to extract summary content)'
        },
        handler: browserTool.exploreAndAct
    },
    browser_navigate: {
        name: 'browser_navigate',
        description: 'Navigate to any web URL.',
        category: 'browser',
        requiresApproval: false,
        riskLevel: 'low',
        parameters: {
            url: 'string (URL to visit)'
        },
        handler: browserTool.navigate
    },
    browser_interact: {
        name: 'browser_interact',
        description: 'Click, type text, or press keys on any web element using CSS/text selectors.',
        category: 'browser',
        requiresApproval: true,
        riskLevel: 'medium',
        parameters: {
            selector: 'string (CSS selector or element identifier)',
            action: 'string ("click", "type", "press", "hover")',
            text: 'string (text to type or key to press)'
        },
        handler: browserTool.interact
    },
    browser_extract: {
        name: 'browser_extract',
        description: 'Extract text, headlines, or data from the current web page.',
        category: 'browser',
        requiresApproval: false,
        riskLevel: 'low',
        parameters: {
            selector: 'string (optional selector, default "body")',
            maxLength: 'number (max characters to extract)'
        },
        handler: browserTool.extractContent
    },
    browser_screenshot: {
        name: 'browser_screenshot',
        description: 'Capture a screenshot of the current browser page for verification.',
        category: 'browser',
        requiresApproval: false,
        riskLevel: 'low',
        parameters: {},
        handler: browserTool.takeScreenshot
    },
    search_web: {
        name: 'search_web',
        description: 'Search the web using search engine and extract results.',
        category: 'browser',
        requiresApproval: false,
        riskLevel: 'low',
        parameters: {
            query: 'string (search query)',
            limit: 'number (optional: maximum results)'
        },
        handler: browserTool.searchWeb
    },

    // ==========================================
    // 2. COMPUTER & LOCAL SYSTEM PRIMITIVES
    // ==========================================
    create_file: {
        name: 'create_file',
        description: 'Create a local file with text content.',
        category: 'computer',
        requiresApproval: false,
        riskLevel: 'medium',
        parameters: {
            path: 'string (file path)',
            content: 'string (file text)'
        },
        handler: computerTool.createFile
    },
    read_file: {
        name: 'read_file',
        description: 'Read the contents of a local file.',
        category: 'computer',
        requiresApproval: false,
        riskLevel: 'low',
        parameters: {
            path: 'string (file path)'
        },
        handler: computerTool.readFile
    },
    list_files: {
        name: 'list_files',
        description: 'List files and directories at a local path.',
        category: 'computer',
        requiresApproval: false,
        riskLevel: 'low',
        parameters: {
            path: 'string (directory path)'
        },
        handler: computerTool.listFiles
    },
    search_files: {
        name: 'search_files',
        description: 'Search file names and, when requested, text inside files within an approved Jarvis file root.',
        category: 'computer',
        requiresApproval: false,
        riskLevel: 'low',
        parameters: {
            path: 'string (directory to search)',
            query: 'string (search term)',
            searchContent: 'boolean (optional: also search text contents)',
            maxResults: 'number (optional: result limit up to 50)'
        },
        handler: computerTool.searchFiles
    },
    edit_file: {
        name: 'edit_file',
        description: 'Replace one exact, unique text segment in a local file. Requires user approval.',
        category: 'computer',
        requiresApproval: true,
        riskLevel: 'medium',
        parameters: {
            path: 'string (file path)',
            oldText: 'string (exact unique text to replace)',
            newText: 'string (replacement text)'
        },
        handler: computerTool.editFile
    },
    create_pdf: {
        name: 'create_pdf',
        description: 'Create a PDF document from supplied report text inside an approved Jarvis file root.',
        category: 'computer',
        requiresApproval: false,
        riskLevel: 'low',
        parameters: {
            path: 'string (new PDF file path)',
            title: 'string (document title)',
            content: 'string (report content)'
        },
        handler: computerTool.createPdf
    },
    move_file: {
        name: 'move_file',
        description: 'Move or rename a local file. Requires user approval.',
        category: 'computer',
        requiresApproval: true,
        riskLevel: 'medium',
        parameters: {
            source: 'string (source path)',
            destination: 'string (destination path)'
        },
        handler: computerTool.moveFile
    },
    delete_file: {
        name: 'delete_file',
        description: 'Permanently delete a local file. Strictly requires user approval.',
        category: 'computer',
        requiresApproval: true,
        riskLevel: 'high',
        parameters: {
            path: 'string (file path)'
        },
        handler: computerTool.deleteFile
    },
    open_application: {
        name: 'open_application',
        description: 'Launch a local desktop application (e.g. "notepad", "calc", "explorer", "paint"). Requires user approval.',
        category: 'computer',
        requiresApproval: true,
        riskLevel: 'medium',
        parameters: {
            application: 'string (name of application)'
        },
        handler: computerTool.openApplication
    },

    // ==========================================
    // 3. CALENDAR & REMINDER PRIMITIVES
    // ==========================================
    create_reminder: {
        name: 'create_reminder',
        description: 'Create a persistent scheduled reminder with an alert time.',
        category: 'calendar',
        requiresApproval: false,
        riskLevel: 'low',
        parameters: {
            title: 'string (reminder title)',
            due_time: 'string (ISO datetime or relative time)',
            priority: 'string ("low", "normal", "high")'
        },
        handler: calendarTool.createReminder
    },
    create_schedule: {
        name: 'create_schedule',
        description: 'Schedule a future Jarvis task prompt for one-time or recurring execution.',
        category: 'calendar',
        requiresApproval: false,
        riskLevel: 'low',
        parameters: {
            title: 'string (schedule title)',
            prompt: 'string (task to perform at the scheduled time)',
            nextRunAt: 'string (future ISO datetime)',
            recurring: 'boolean (optional: repeat daily if no cronExpr)',
            cronExpr: 'string (optional: five-field UTC cron expression)'
        },
        handler: calendarTool.createScheduledTask
    },
    list_schedules: {
        name: 'list_schedules',
        description: 'List configured scheduled Jarvis tasks and their status.',
        category: 'calendar',
        requiresApproval: false,
        riskLevel: 'low',
        parameters: {},
        handler: calendarTool.listScheduledTasks
    },
    list_reminders: {
        name: 'list_reminders',
        description: 'Retrieve active reminders from persistent storage.',
        category: 'calendar',
        requiresApproval: false,
        riskLevel: 'low',
        parameters: {
            status: 'string ("pending" or "completed")'
        },
        handler: calendarTool.listReminders
    },
    create_event: {
        name: 'create_event',
        description: 'Create an event on the local calendar.',
        category: 'calendar',
        requiresApproval: false,
        riskLevel: 'low',
        parameters: {
            title: 'string (event title)',
            start_time: 'string (ISO datetime)',
            end_time: 'string (optional ISO datetime)',
            description: 'string (optional notes)',
            location: 'string (optional location)'
        },
        handler: calendarTool.createEvent
    },
    list_events: {
        name: 'list_events',
        description: 'List upcoming events from the calendar.',
        category: 'calendar',
        requiresApproval: false,
        riskLevel: 'low',
        parameters: {
            limit: 'number'
        },
        handler: calendarTool.listEvents
    },

    // ==========================================
    // 4. MEMORY & CONTEXT PRIMITIVES
    // ==========================================
    save_memory: {
        name: 'save_memory',
        description: 'Store an important fact, user preference, contact, or note in long-term memory.',
        category: 'memory',
        requiresApproval: false,
        riskLevel: 'low',
        parameters: {
            key: 'string (unique identifier key)',
            value: 'string or object (fact or value)',
            category: 'string ("contacts", "preferences", "facts", "notes")'
        },
        handler: memoryTool.saveMemory
    },
    recall_memory: {
        name: 'recall_memory',
        description: 'Query long-term memory for stored facts, contacts, or preferences.',
        category: 'memory',
        requiresApproval: false,
        riskLevel: 'low',
        parameters: {
            query: 'string (search query)',
            category: 'string (optional category)'
        },
        handler: memoryTool.recallMemory
    },
    list_memories: {
        name: 'list_memories',
        description: 'List all stored long-term memories.',
        category: 'memory',
        requiresApproval: false,
        riskLevel: 'low',
        parameters: {},
        handler: memoryTool.listMemories
    },

    // ==========================================
    // 5. EXTERNAL COMMUNICATION PRIMITIVES
    // (Phased: require user connection & approval)
    // ==========================================
    send_whatsapp_message: {
        name: 'send_whatsapp_message',
        description: 'Unavailable: no verified WhatsApp message transport is implemented. Requires user approval if a transport is added.',
        category: 'messaging',
        requiresApproval: true,
        riskLevel: 'high',
        parameters: {
            contact: 'string (recipient name)',
            phone: 'string (optional phone number)',
            message: 'string (message body)'
        },
        handler: whatsappTool.sendWhatsAppMessage
    },
    schedule_whatsapp_message: {
        name: 'schedule_whatsapp_message',
        description: 'Unavailable: WhatsApp message scheduling is not implemented. Requires user approval if a transport is added.',
        category: 'messaging',
        requiresApproval: true,
        riskLevel: 'high',
        parameters: {
            contact: 'string (recipient name)',
            phone: 'string (optional phone number)',
            message: 'string (message text)',
            scheduledTime: 'string (ISO datetime)'
        },
        handler: whatsappTool.scheduleWhatsAppMessage
    },
    send_email: {
        name: 'send_email',
        description: 'Send an email via Gmail/SMTP. Requires Email connected and requires user approval.',
        category: 'email',
        requiresApproval: true,
        riskLevel: 'high',
        parameters: {
            to: 'string (recipient email address)',
            subject: 'string (subject line)',
            body: 'string (email body text)'
        },
        handler: emailTool.sendEmail
    },
    draft_email: {
        name: 'draft_email',
        description: 'Create an email draft without sending.',
        category: 'email',
        requiresApproval: false,
        riskLevel: 'low',
        parameters: {
            to: 'string (recipient)',
            subject: 'string (subject)',
            body: 'string (body)'
        },
        handler: emailTool.draftEmail
    },
    read_emails: {
        name: 'read_emails',
        description: 'Read recent emails from inbox. Requires Email connected.',
        category: 'email',
        requiresApproval: false,
        riskLevel: 'low',
        parameters: {
            limit: 'number'
        },
        handler: emailTool.readEmails
    }
};

for (const tool of Object.values(toolRegistry)) {
    tool.inputSchema = normalizeSchema(tool.parameters);
    tool.outputFormat = tool.outputFormat || {
        success: 'boolean',
        verified: 'boolean',
        status: 'string',
        error: 'string (only when execution fails)'
    };
}

/**
 * Get concise tool documentation for Gemini planning
 */
function getToolsSummaryForPrompt() {
    return Object.values(toolRegistry).map(t => {
        const required = new Set(t.inputSchema.required || []);
        const args = Object.entries(t.inputSchema.properties).map(([name, schema]) => {
            const description = typeof schema.description === 'string' ? schema.description : '';
            const detail = description.startsWith(`${schema.type} `)
                ? description.slice(schema.type.length + 1)
                : description;
            const enumValues = schema.enum ? ` [${schema.enum.join('|')}]` : '';
            return `${name}${required.has(name) ? '!' : ''}:${schema.type || 'object'}${enumValues}${detail ? ` ${detail}` : ''}`;
        }).join('; ') || 'none';
        const approval = t.requiresApproval ? '; approval required' : '';
        return `- ${t.name}: ${t.description}${approval}; args: ${args}`;
    }).join('\n');
}

function validateToolParams(toolName, params) {
    const tool = toolRegistry[toolName];
    if (!tool) {
        throw new Error(`Tool '${toolName}' is not recognized in the safe tool allowlist.`);
    }

    if (!params || typeof params !== 'object' || Array.isArray(params)) {
        throw new Error(`Tool '${toolName}' arguments must be a JSON object.`);
    }

    const schema = tool.inputSchema;
    for (const name of schema.required || []) {
        if (!Object.prototype.hasOwnProperty.call(params, name) ||
            params[name] === null ||
            params[name] === '') {
            throw new Error(`Missing required parameter '${name}' for tool '${toolName}'.`);
        }
    }

    for (const [name, value] of Object.entries(params)) {
        if (!Object.prototype.hasOwnProperty.call(schema.properties, name)) {
            throw new Error(`Unknown parameter '${name}' for tool '${toolName}'.`);
        }

        const expected = schema.properties[name].type;
        if (expected && typeof value !== expected) {
            throw new Error(`Parameter '${name}' for tool '${toolName}' must be ${expected}.`);
        }
    }

    return true;
}

/**
 * Safe tool executor
 */
async function executeTool(toolName, params = {}, context = {}) {
    const cleanName = (toolName || '').trim().toLowerCase();
    const tool = toolRegistry[cleanName];

    if (!tool) {
        throw new Error(`Tool '${toolName}' is not recognized in the safe tool allowlist.`);
    }

    validateToolParams(cleanName, params);

    if (tool.requiresApproval && !context.approved) {
        return {
            success: false,
            requiresApproval: true,
            toolName: cleanName,
            riskLevel: tool.riskLevel,
            params: params,
            message: `Execution blocked: '${cleanName}' requires explicit user authorization.`
        };
    }

    const result = await tool.handler(params, context);
    if (!result || typeof result !== 'object' || typeof result.success !== 'boolean') {
        throw new Error(`Tool '${cleanName}' returned an invalid result; no success was assumed.`);
    }
    return result;
}

module.exports = {
    toolRegistry,
    getToolsSummaryForPrompt,
    validateToolParams,
    executeTool
};
