const geminiClient = require('../ai/geminiClient');
const { extractJson, validatePlan } = require('../ai/planParser');
const { getToolsSummaryForPrompt, toolRegistry } = require('../tools');
const memoryManager = require('../memory/memoryManager');

/**
 * Universal Agent Planner
 * Decides dynamically whether tools are needed, which tools to combine,
 * and how to orchestrate multi-step workflows across browser, files, system, and memory.
 * No hardcoded commands.
 */

class AgentPlanner {
    async createNextDecision(goal, observations = []) {
        const toolsPrompt = getToolsSummaryForPrompt();
        const memoryContext = memoryManager.getContextMemories();
        const prompt = `Continue this task. Use only listed tools and arguments; never claim success unless observations verify it. Set requiresApproval=true for flagged tools and consequential actions (messages, email, delete/move, purchases, system/computer actions).
Goal: ${goal}
Memory: ${memoryContext || 'none'}
Tools:
${toolsPrompt}
Observations: ${JSON.stringify(observations)}
Return JSON only: {"isComplete":true,"directAnswer":"...","nextSteps":[]} or {"isComplete":false,"directAnswer":"","nextSteps":[{"tool":"registered_tool_name","description":"...","params":{},"requiresApproval":false}]}. If essential information is missing, return {"isComplete":false,"blocked":true,"directAnswer":"question","nextSteps":[]}.`;

        try {
            const geminiRes = await geminiClient.sendPrompt(prompt, { timeoutMs: 90000 });
            const extracted = extractJson(geminiRes.response);
            if (!extracted) {
                throw new Error('Gemini did not return valid JSON for the next decision.');
            }
            return extracted;
        } catch (err) {
            return {
                isComplete: false,
                directAnswer: `I stopped safely because Gemini could not determine the next action: ${err.message}`,
                nextSteps: [],
                loopError: err.message
            };
        }
    }

    async createPlan(userInstruction, options = {}) {
        const toolsPrompt = getToolsSummaryForPrompt();
        const contextMemories = memoryManager.getContextMemories();
        const now = new Date();
        const nowIso = now.toISOString();
        const localTime = now.toLocaleString('en-US', { timeZoneName: 'short' });
        const history = options.conversationId
            ? memoryManager.getRecentMessages(options.conversationId, 8)
            : [];
        const latestMessage = history[history.length - 1];
        const conversationContext = history
            .filter(message => !(message === latestMessage && message.role === 'user' && message.content === userInstruction))
            .slice(-6)
            .map(message => `${message.role}: ${message.content.slice(0, 400)}`)
            .join('\n');
        const fullPrompt = `You are Jarvis. Answer questions directly and concisely; for actions, make a plan using only the listed tools and exact arguments. Follow tool approval flags; set requiresApproval=true for consequential actions (messages, email, delete/move, purchases, system/computer actions). Never claim an action succeeded.
Time: ${nowIso} (${localTime})
Memory: ${contextMemories || 'none'}
Conversation: ${conversationContext || 'none'}
Tools:
${toolsPrompt}
Return JSON only. For a question: {"isActionPlan":false,"directAnswer":"...","summary":"","steps":[]}. For an action: {"isActionPlan":true,"directAnswer":"","summary":"...","steps":[{"tool":"registered_tool_name","description":"...","params":{},"requiresApproval":false}]}
User: ${JSON.stringify(userInstruction)}`;

        try {
            // Attempt reasoning with Gemini
            const geminiRes = await geminiClient.sendPrompt(fullPrompt, { timeoutMs: 90000 });
            const extracted = extractJson(geminiRes.response);

            if (extracted) {
                // If Gemini determined this is purely conversational / question answering
                if (extracted.isActionPlan === false && extracted.directAnswer) {
                    return {
                        success: true,
                        source: 'gemini',
                        isActionPlan: false,
                        directAnswer: extracted.directAnswer,
                        thought: extracted.thought || 'Direct knowledge query answered.',
                        summary: 'Answered query directly',
                        steps: []
                    };
                }

                // If Gemini generated an action plan
                const validation = validatePlan(extracted, Object.keys(toolRegistry));
                if (validation.valid) {
                    return {
                        success: true,
                        source: 'gemini',
                        isActionPlan: true,
                        thought: extracted.thought || validation.summary,
                        summary: validation.summary,
                        steps: validation.steps,
                        rawResponse: geminiRes.response
                    };
                }
            }

            console.warn('[Planner] Gemini returned non-schema output, attempting dynamic fallback synthesis.');
        } catch (err) {
            console.warn(`[Planner] Gemini planning error (${err.message}). Using dynamic autonomous reasoning fallback.`);
        }

        return {
            success: false,
            source: 'gemini_unavailable',
            isActionPlan: false,
            directAnswer: 'I could not reach the local Gemini service. Please start the existing endpoint on port 5000 and try again.',
            thought: '',
            summary: 'Gemini planning unavailable',
            steps: [],
            error: 'Gemini endpoint unavailable'
        };
    }
}

module.exports = new AgentPlanner();
