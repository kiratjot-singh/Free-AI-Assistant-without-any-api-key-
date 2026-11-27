/**
 * Robust JSON & Markdown Parser for LLM outputs
 * Safely extracts plans, tool invocations, and answers even when wrapped in markdown or commentary
 */

function extractJson(text) {
    if (!text || typeof text !== 'string') {
        return null;
    }

    const trimmed = text.trim();

    // 1. Direct JSON parse
    try {
        return JSON.parse(trimmed);
    } catch (e) {
        // Fall through to regex extraction
    }

    // 2. Extract from markdown ```json ... ``` blocks
    const codeBlockRegex = /```(?:json)?\s*([\s\S]*?)\s*```/i;
    const match = trimmed.match(codeBlockRegex);
    if (match && match[1]) {
        try {
            return JSON.parse(match[1].trim());
        } catch (e) {
            // Attempt sanitized parse of block
            const cleaned = sanitizeJsonString(match[1]);
            try {
                return JSON.parse(cleaned);
            } catch (e2) {}
        }
    }

    // 3. Extract the outermost { ... } or [ ... ]
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
        const potentialObj = trimmed.substring(firstBrace, lastBrace + 1);
        try {
            return JSON.parse(potentialObj);
        } catch (e) {
            try {
                return JSON.parse(sanitizeJsonString(potentialObj));
            } catch (e2) {}
        }
    }

    const firstBracket = trimmed.indexOf('[');
    const lastBracket = trimmed.lastIndexOf(']');
    if (firstBracket !== -1 && lastBracket > firstBracket) {
        const potentialArr = trimmed.substring(firstBracket, lastBracket + 1);
        try {
            return JSON.parse(potentialArr);
        } catch (e) {
            try {
                return JSON.parse(sanitizeJsonString(potentialArr));
            } catch (e2) {}
        }
    }

    return null;
}

/**
 * Clean up common LLM JSON output flaws (trailing commas, escaped quotes)
 */
function sanitizeJsonString(str) {
    return str
        .replace(/,\s*([}\]])/g, '$1') // remove trailing commas
        .replace(/[\u201C\u201D]/g, '"') // smart double quotes
        .replace(/[\u2018\u2019]/g, "'"); // smart single quotes
}

/**
 * Validate and normalize structured plans
 */
function validatePlan(plan, availableToolNames = []) {
    if (!plan || typeof plan !== 'object') {
        return {
            valid: false,
            error: 'Plan must be an object or an array of steps.'
        };
    }

    let steps = [];
    let summary = '';

    if (Array.isArray(plan)) {
        steps = plan;
        summary = 'Execution plan generated';
    } else {
        steps = Array.isArray(plan.steps) ? plan.steps : [];
        summary = plan.summary || plan.thought || 'Execution plan generated';
    }

    if (steps.length === 0) {
        return {
            valid: false,
            error: 'Plan contains no actionable steps.'
        };
    }

    const normalizedSteps = [];

    for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        if (!s || typeof s !== 'object') continue;

        const toolName = (s.tool || s.tool_name || '').trim().toLowerCase();
        const description = s.description || s.action || `Execute step ${i + 1}`;
        const params = (typeof s.params === 'object' && s.params !== null) ? s.params : (s.parameters || {});

        // Safety gate check: does this step require user confirmation?
        let requiresApproval = Boolean(s.requiresApproval || s.requires_approval);

        // Security override: high-risk tools ALWAYS require approval regardless of LLM output
        const highRiskActions = [
            'send_whatsapp_message',
            'send_email',
            'delete_file',
            'move_file',
            'system_command'
        ];
        if (highRiskActions.includes(toolName)) {
            requiresApproval = true;
        }

        if (availableToolNames.length > 0 && !availableToolNames.includes(toolName)) {
            return {
                valid: false,
                error: `Tool '${toolName}' is not registered in the safe tool allowlist.`,
                steps: []
            };
        }

        normalizedSteps.push({
            id: `step_${i + 1}_${Math.random().toString(36).substring(2, 6)}`,
            step_order: i + 1,
            tool: toolName,
            description,
            params,
            requiresApproval,
            status: 'pending'
        });
    }

    return {
        valid: normalizedSteps.length > 0,
        summary,
        steps: normalizedSteps
    };
}

module.exports = {
    extractJson,
    sanitizeJsonString,
    validatePlan
};
