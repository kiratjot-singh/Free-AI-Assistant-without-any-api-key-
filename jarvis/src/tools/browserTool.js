const path = require('path');
const fs = require('fs');
const { logAudit } = require('../db/database');

/**
 * General-Purpose Browser Automation Tool (Playwright)
 * Provides autonomous web navigation, element interaction, dynamic exploration,
 * media playback verification, content extraction, and visual screenshots.
 * 
 * Works across ANY website (YouTube, Reddit, Wikipedia, GitHub, web apps, portals)
 * using general primitives rather than hardcoded site commands.
 */

let browserInstance = null;
let activePage = null;

function normalizeHttpUrl(value) {
    const rawUrl = String(value || '').trim();
    if (!rawUrl) throw new Error('URL is required.');

    let targetUrl;
    try {
        targetUrl = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
    } catch (error) {
        throw new Error(`Invalid browser URL: ${rawUrl}`);
    }

    if (!['http:', 'https:'].includes(targetUrl.protocol) || targetUrl.username || targetUrl.password) {
        throw new Error('Only HTTP and HTTPS URLs without embedded credentials are allowed.');
    }
    return targetUrl.href;
}

async function getBrowser() {
    if (browserInstance && browserInstance.isConnected()) {
        return browserInstance;
    }

    try {
        const { chromium } = require('playwright');
        // If user wants visible browser during automation, BROWSER_HEADLESS=false
        const isHeadless = process.env.BROWSER_HEADLESS !== 'false';

        browserInstance = await chromium.launch({
            headless: isHeadless,
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--autoplay-policy=no-user-gesture-required' // Enables seamless media playback
            ]
        });
        return browserInstance;
    } catch (err) {
        console.warn('[Browser Tool] Playwright launch warning:', err.message);
        return null;
    }
}

async function getOrCreatePage() {
    const browser = await getBrowser();
    if (!browser) return null;

    if (activePage && !activePage.isClosed()) {
        return activePage;
    }

    const context = await browser.newContext({
        viewport: { width: 1280, height: 720 },
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
    });

    activePage = await context.newPage();
    return activePage;
}

/**
 * Primitive 1: Navigate to any URL
 */
async function navigate(params) {
    const { url, waitUntil = 'domcontentloaded', timeout = 30000 } = params;
    const targetUrl = normalizeHttpUrl(url);
    const page = await getOrCreatePage();

    if (!page) {
        throw new Error(`Browser automation is unavailable; navigation to ${targetUrl} was not performed.`);
    }

    try {
        await page.goto(targetUrl, { waitUntil, timeout });
        const title = await page.title();
        const currentUrl = page.url();

        logAudit('browser_navigate', { url: targetUrl, title });

        return {
            success: true,
            verified: true,
            title,
            currentUrl,
            status: `Navigated to ${targetUrl} ("${title}")`
        };
    } catch (err) {
        throw new Error(`Navigation to ${targetUrl} failed: ${err.message}`);
    }
}

/**
 * Primitive 2: Interact with elements on the current page
 */
async function interact(params) {
    const { selector, action = 'click', text = '', timeout = 15000 } = params;
    if (!selector) throw new Error('Element selector is required.');

    const page = await getOrCreatePage();
    if (!page) {
        throw new Error(`Browser automation is unavailable; ${action} was not performed on ${selector}.`);
    }

    try {
        const element = page.locator(selector).first();
        await element.waitFor({ state: 'visible', timeout });

        switch (action.toLowerCase()) {
            case 'click':
                await element.click();
                break;
            case 'type':
                await element.fill(text);
                break;
            case 'press':
                await element.press(text || 'Enter');
                break;
            case 'hover':
                await element.hover();
                break;
            default:
                await element.click();
        }

        const title = await page.title();
        const currentUrl = page.url();

        return {
            success: true,
            verified: true,
            action,
            selector,
            currentUrl,
            title,
            status: `Executed ${action} on "${selector}" successfully.`
        };
    } catch (err) {
        throw new Error(`Browser interaction (${action}) on "${selector}" failed: ${err.message}`);
    }
}

/**
 * Primitive 3: Autonomous Web Exploration & Task Execution
 * General-purpose handler for complex dynamic web workflows:
 * Handles searching, selecting items, media playback, form filling, and page exploration.
 * Example: Opening YouTube -> Searching "relaxing music" -> Playing result -> Verifying audio playback.
 */
async function exploreAndAct(params, context = {}) {
    const {
        url,
        searchQuery = '',
        clickSelector = '',
        waitForMedia = false,
        extractText = false,
        takeScreenshot: shouldScreenshot = false
    } = params;

    const targetUrl = normalizeHttpUrl(url);
    if (clickSelector && !context.approved) {
        return {
            success: false,
            requiresApproval: true,
            action: 'browser_explore_and_act',
            details: { url: targetUrl, clickSelector },
            message: `Approval required before clicking "${clickSelector}" on ${targetUrl}.`
        };
    }
    const page = await getOrCreatePage();

    if (!page) {
        throw new Error(`Browser automation is unavailable; no action was performed on ${targetUrl}.`);
    }

    const report = {
        success: false,
        verified: false,
        initialUrl: targetUrl,
        finalUrl: '',
        title: '',
        mediaState: null,
        screenshotPath: null,
        status: ''
    };

    try {
        // Step A: Navigate to the target web property
        console.log(`[Browser Agent] Navigating to: ${targetUrl}`);
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });

        // Step B: Handle search if requested
        if (searchQuery && searchQuery.trim()) {
            console.log(`[Browser Agent] Searching for: "${searchQuery}"`);
            
            // General selector detection for search inputs across websites
            const searchSelectors = [
                'input[name="search_query"]', // YouTube
                'input#search',               // YouTube / Generic
                'input[type="search"]',       // HTML5 search
                'input[name="q"]',            // Google, DuckDuckGo, Github
                'input[placeholder*="search" i]',
                'textarea[name="q"]'
            ];

            let searchInputFound = false;
            for (const sel of searchSelectors) {
                const input = page.locator(sel).first();
                if (await input.count() && await input.isVisible()) {
                    await input.click();
                    await input.fill(searchQuery);
                    await input.press('Enter');
                    searchInputFound = true;
                    console.log(`[Browser Agent] Used search selector: ${sel}`);
                    break;
                }
            }

            // Direct URL search fallback if site allows standard query parameters
            if (!searchInputFound && targetUrl.includes('youtube.com')) {
                const ytSearch = `https://www.youtube.com/results?search_query=${encodeURIComponent(searchQuery)}`;
                await page.goto(ytSearch, { waitUntil: 'domcontentloaded', timeout: 25000 });
                searchInputFound = true;
            }

            if (!searchInputFound) {
                throw new Error('No supported search field was found; no search was performed.');
            }
        }

        // Step C: Click target result if requested or if auto-selecting media/article
        let selectedItemTitle = '';
        const effectiveClickSelector = clickSelector || (
            waitForMedia && (targetUrl.includes('youtube.com') || page.url().includes('youtube.com'))
                ? 'ytd-video-renderer a#video-title, #contents ytd-video-renderer a#thumbnail, a#video-title'
                : null
        );

        if (effectiveClickSelector) {
            console.log(`[Browser Agent] Selecting item with selector: ${effectiveClickSelector}`);
            const item = page.locator(effectiveClickSelector).first();
            await item.waitFor({ state: 'visible', timeout: 15000 });
            selectedItemTitle = (await item.innerText()) || (await item.getAttribute('title')) || '';
            await item.click();
        }

        // Step D: Verify media playback (for YouTube, Vimeo, audio/video sites)
        const isMediaTask = waitForMedia;
        if (isMediaTask) {
            console.log('[Browser Agent] Verifying media playback state...');
            const mediaVerification = await page.evaluate(async () => {
                const video = document.querySelector('video');
                if (!video) return { hasVideo: false };

                return {
                    hasVideo: true,
                    paused: video.paused,
                    currentTime: video.currentTime,
                    duration: video.duration,
                    muted: video.muted
                };
            });

            report.mediaState = mediaVerification;
            console.log('[Browser Agent] Media verification result:', mediaVerification);
            if (!mediaVerification || !mediaVerification.hasVideo || mediaVerification.paused) {
                report.finalUrl = page.url();
                report.title = await page.title();
                report.status = 'A media player was not verified as playing.';
                logAudit('browser_autonomous_task', {
                    targetUrl,
                    finalUrl: report.finalUrl,
                    title: report.title,
                    mediaActive: false
                }, 'warn');
                return report;
            }
        }

        let extractedContent = '';
        if (extractText) {
            extractedContent = (await page.locator('body').innerText()).slice(0, 5000);
        }

        // Step E: Take screenshot for visual verification
        if (shouldScreenshot) {
            const screenshotsDir = path.resolve(__dirname, '..', '..', 'data', 'screenshots');
            if (!fs.existsSync(screenshotsDir)) {
                fs.mkdirSync(screenshotsDir, { recursive: true });
            }
            const filename = `task_verify_${Date.now()}.png`;
            const filepath = path.join(screenshotsDir, filename);
            await page.screenshot({ path: filepath, fullPage: false });
            report.screenshotPath = filepath;
        }

        report.finalUrl = page.url();
        report.title = await page.title();
        report.success = true;
        report.verified = true;
        report.content = extractedContent;

        if (report.mediaState && report.mediaState.hasVideo) {
            report.status = `Successfully navigated to ${report.title}, selected "${selectedItemTitle || 'video'}", and verified media playback is active.`;
        } else {
            report.status = `Successfully explored ${report.finalUrl} ("${report.title}") and completed interactions.`;
        }

        logAudit('browser_autonomous_task', {
            targetUrl,
            finalUrl: report.finalUrl,
            title: report.title,
            mediaActive: Boolean(report.mediaState && report.mediaState.hasVideo)
        });

        return report;
    } catch (err) {
        console.error('[Browser Agent Error]', err.message);
        throw new Error(`General browser automation failed on ${targetUrl}: ${err.message}`);
    }
}

/**
 * Primitive 4: Extract Content
 */
async function extractContent(params) {
    const { selector = 'body', maxLength = 3000 } = params;
    const page = await getOrCreatePage();
    if (!page) {
        throw new Error('Browser automation is unavailable; content was not extracted.');
    }

    try {
        const text = await page.evaluate(({ sel, max }) => {
            const el = document.querySelector(sel);
            if (!el) return '';
            // Remove noisy scripts/styles
            const clone = el.cloneNode(true);
            const badElements = clone.querySelectorAll('script, style, noscript');
            badElements.forEach(b => b.remove());
            return clone.innerText.replace(/\s+/g, ' ').trim().substring(0, max);
        }, { sel: selector, max: maxLength });

        return {
            success: true,
            verified: true,
            url: page.url(),
            title: await page.title(),
            content: text,
            status: `Extracted ${text.length} characters from ${page.url()}`
        };
    } catch (err) {
        throw new Error(`Content extraction failed: ${err.message}`);
    }
}

/**
 * Primitive 5: General Web Search
 */
async function searchWeb(params) {
    const { query, limit = 8 } = params;
    if (!query || !query.trim()) throw new Error('Search query is required.');

    const page = await getOrCreatePage();
    if (!page) throw new Error('Browser automation is unavailable; web search was not performed.');

    const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query.trim())}`;
    await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const resultLimit = Math.min(20, Math.max(1, Number.parseInt(limit, 10) || 8));
    const results = await page.locator('.result').evaluateAll((items, maxResults) => items
        .map(item => {
            const link = item.querySelector('.result__a');
            if (!link) return null;
            const destination = link.href;
            const parsed = new URL(destination);
            const url = parsed.searchParams.get('uddg') || destination;
            const snippet = item.querySelector('.result__snippet');
            return {
                title: (link.innerText || '').trim(),
                url,
                snippet: snippet ? snippet.innerText.trim() : ''
            };
        })
        .filter(result => result && result.title && /^https?:\/\//i.test(result.url))
        .slice(0, maxResults), resultLimit);

    if (!results.length) {
        return {
            success: false,
            verified: false,
            query: query.trim(),
            results: [],
            status: 'The search page returned no extractable results.'
        };
    }

    logAudit('web_search', { query: query.trim(), resultCount: results.length });
    return {
        success: true,
        verified: true,
        query: query.trim(),
        results,
        status: `Found ${results.length} web results.`
    };
}

/**
 * Primitive 6: Screenshot
 */
async function takeScreenshot(params = {}) {
    const page = await getOrCreatePage();
    if (!page) throw new Error('Browser automation is unavailable; screenshot was not captured.');

    const screenshotsDir = path.resolve(__dirname, '..', '..', 'data', 'screenshots');
    if (!fs.existsSync(screenshotsDir)) fs.mkdirSync(screenshotsDir, { recursive: true });

    const filename = `screenshot_${Date.now()}.png`;
    const filepath = path.join(screenshotsDir, filename);
    await page.screenshot({ path: filepath });

    return {
        success: true,
        verified: true,
        filepath,
        status: `Screenshot captured and saved to ${filepath}`
    };
}

module.exports = {
    navigate,
    interact,
    exploreAndAct,
    extractContent,
    searchWeb,
    takeScreenshot,
    getBrowser
};
