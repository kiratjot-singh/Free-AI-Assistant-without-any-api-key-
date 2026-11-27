
const express = require("express");
const cors = require("cors");
const { chromium } = require("playwright");

const app = express();

const PORT = 5000;
const DEBUG_URL = "http://127.0.0.1:9233";

app.use(express.json({ limit: "1mb" }));

// Allow your local development website to call this API.
app.use(cors({
    origin: [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:5173",
        "http://127.0.0.1:5173"
    ]
}));

let browser = null;
let isBusy = false;

async function getGeminiPage() {
    // Connect to the existing Chrome session.
    if (!browser || !browser.isConnected()) {
        browser = await chromium.connectOverCDP(DEBUG_URL);
    }

    const contexts = browser.contexts();

    if (!contexts.length) {
        throw new Error("No Chrome browser context found.");
    }

    const context = contexts[0];

    let page = context.pages().find(p =>
        p.url().includes("gemini.google.com")
    );

    if (!page) {
        page = await context.newPage();
        await page.goto("https://gemini.google.com/app");
    }

    return page;
}

async function findEditor(page) {
    const selectors = [
        "rich-textarea [contenteditable='true']",
        "div.ql-editor",
        "[aria-label='Enter a prompt here']",
        "[contenteditable='true'][role='textbox']",
        "textarea"
    ];

    for (const selector of selectors) {
        const element = page.locator(selector).last();

        if (await element.count() && await element.isVisible()) {
            return element;
        }
    }

    throw new Error("Gemini prompt box not found.");
}

async function sendPrompt(page, prompt) {
    const responses = page.locator("model-response");

    const previousCount = await responses.count();

    let previousText = "";

    if (previousCount > 0) {
        previousText = await responses.last().innerText().catch(() => "");
    }

    const editor = await findEditor(page);

    await editor.fill(prompt);

    const sendSelectors = [
        "button[aria-label='Send message']",
        "button[aria-label*='Send' i]",
        "button[data-tooltip*='Send' i]"
    ];

    let sent = false;

    for (const selector of sendSelectors) {
        const button = page.locator(selector).last();

        if (await button.count() && await button.isVisible() &&
            await button.isEnabled()) {
            await button.click();
            sent = true;
            break;
        }
    }

    if (!sent) {
        await editor.press("Enter");
    }

    // Wait for Gemini to produce a complete response.
    const timeout = Date.now() + 120000;
    let lastText = "";
    let stableSince = 0;

    while (Date.now() < timeout) {
        const count = await responses.count();

        if (count > 0) {
            const currentText = await responses.last()
                .innerText()
                .catch(() => "");

            const isNewResponse =
                count > previousCount ||
                currentText !== previousText;

            if (isNewResponse && currentText.trim().length > 0) {
                if (currentText === lastText) {
                    if (!stableSince) stableSince = Date.now();
                } else {
                    lastText = currentText;
                    stableSince = 0;
                }

                const generating = await page.locator(
                    "button[aria-label*='Stop' i], " +
                    "button[data-tooltip*='Stop' i]"
                ).count();

                if (stableSince &&
                    Date.now() - stableSince > 2000 &&
                    generating === 0) {
                    return currentText.trim();
                }
            }
        }

        await page.waitForTimeout(500);
    }

    if (lastText.trim()) {
        return lastText.trim();
    }

    throw new Error("Gemini response timed out.");
}

// Health check
app.get("/", (req, res) => {
    res.json({
        status: "running",
        service: "Gemini Local API"
    });
});

// Main chat endpoint
app.post("/chat", async (req, res) => {
    const { prompt } = req.body || {};

    if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
        return res.status(400).json({
            success: false,
            error: "A valid prompt is required."
        });
    }

    if (isBusy) {
        return res.status(429).json({
            success: false,
            error: "Gemini is already processing another request."
        });
    }

    isBusy = true;

    try {
        const page = await getGeminiPage();

        await page.bringToFront();

        const response = await sendPrompt(page, prompt.trim());

        res.json({
            success: true,
            prompt: prompt.trim(),
            response: response
        });

    } catch (error) {
        console.error("Gemini API error:", error.message);

        res.status(500).json({
            success: false,
            error: error.message
        });

    } finally {
        isBusy = false;
    }
});

app.listen(PORT, "127.0.0.1", () => {
    console.log("--------------------------------");
    console.log(" GEMINI LOCAL API SERVER");
    console.log("--------------------------------");
    console.log(`Server: http://localhost:${PORT}`);
    console.log(`Endpoint: http://localhost:${PORT}/chat`);
    console.log("Waiting for prompts...");
});
