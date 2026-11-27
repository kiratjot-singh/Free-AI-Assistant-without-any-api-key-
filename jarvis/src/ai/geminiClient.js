const http = require('http');
const https = require('https');
const { URL } = require('url');
const { logAudit } = require('../db/database');

class GeminiClient {
    constructor() {
        this.endpointUrl = process.env.GEMINI_ENDPOINT_URL || 'http://localhost:5000/chat';
        this.timeoutMs = parseInt(process.env.GEMINI_TIMEOUT_MS, 10) || 120000;
        this.queue = [];
        this.processingQueue = false;
    }

    getEndpoint() {
        return process.env.GEMINI_ENDPOINT_URL || this.endpointUrl;
    }

    getBaseUrl() {
        try {
            const parsed = new URL(this.getEndpoint());
            return `${parsed.protocol}//${parsed.host}`;
        } catch (e) {
            return 'http://localhost:5000';
        }
    }

    /**
     * Check if the local Gemini server is reachable
     */
    async checkHealth() {
        const baseUrl = this.getBaseUrl();
        const start = Date.now();
        try {
            const parsed = new URL(baseUrl);
            const client = parsed.protocol === 'https:' ? https : http;

            return await new Promise((resolve) => {
                const req = client.get(baseUrl, { timeout: 3000 }, (res) => {
                    let data = '';
                    res.on('data', chunk => data += chunk);
                    res.on('end', () => {
                        const latencyMs = Date.now() - start;
                        if (res.statusCode >= 200 && res.statusCode < 400) {
                            resolve({
                                connected: true,
                                status: 'running',
                                latencyMs,
                                url: baseUrl
                            });
                        } else {
                            resolve({
                                connected: false,
                                status: `HTTP ${res.statusCode}`,
                                latencyMs,
                                url: baseUrl
                            });
                        }
                    });
                });

                req.on('error', (err) => {
                    resolve({
                        connected: false,
                        status: 'offline',
                        error: err.code === 'ECONNREFUSED'
                            ? 'Gemini server is not running on port 5000'
                            : err.message,
                        url: baseUrl
                    });
                });

                req.on('timeout', () => {
                    req.destroy();
                    resolve({
                        connected: false,
                        status: 'timeout',
                        error: 'Connection timed out',
                        url: baseUrl
                    });
                });
            });
        } catch (err) {
            return {
                connected: false,
                status: 'error',
                error: err.message,
                url: baseUrl
            };
        }
    }

    /**
     * Send prompt to Gemini with serialized queue to prevent 429 busy collisions
     */
    async sendPrompt(prompt, options = {}) {
        if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
            throw new Error('Prompt string is required.');
        }

        // Return a promise that executes when its turn in the queue arrives
        return new Promise((resolve, reject) => {
            this.queue.push({
                prompt: prompt.trim(),
                options,
                resolve,
                reject
            });
            this._processQueue();
        });
    }

    async _processQueue() {
        if (this.processingQueue || this.queue.length === 0) {
            return;
        }

        this.processingQueue = true;
        const item = this.queue.shift();

        try {
            const result = await this._executeRequestWithRetry(item.prompt, item.options);
            item.resolve(result);
        } catch (err) {
            item.reject(err);
        } finally {
            this.processingQueue = false;
            // Short 500ms breather before next prompt
            setTimeout(() => this._processQueue(), 500);
        }
    }

    async _executeRequestWithRetry(prompt, options = {}, retries = 3) {
        let attempt = 0;
        let lastError = null;

        while (attempt < retries) {
            attempt++;
            try {
                return await this._rawRequest(prompt, options);
            } catch (err) {
                lastError = err;
                // If 429 (busy), wait with exponential backoff
                if (err.isBusy || (err.message && err.message.includes('429'))) {
                    console.warn(`[Gemini Client] Gemini endpoint is busy (attempt ${attempt}/${retries}). Waiting 3s...`);
                    await new Promise(r => setTimeout(r, 3000 * attempt));
                    continue;
                }
                // For other fatal errors, throw immediately
                throw err;
            }
        }

        throw lastError;
    }

    _rawRequest(prompt, options = {}) {
        return new Promise((resolve, reject) => {
            const endpoint = this.getEndpoint();
            const parsed = new URL(endpoint);
            const client = parsed.protocol === 'https:' ? https : http;

            const postData = JSON.stringify({ prompt });

            const reqOptions = {
                hostname: parsed.hostname,
                port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
                path: parsed.pathname + parsed.search,
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(postData)
                },
                timeout: options.timeoutMs || this.timeoutMs
            };

            const startTime = Date.now();
            const req = client.request(reqOptions, (res) => {
                let responseBody = '';

                res.on('data', (chunk) => {
                    responseBody += chunk;
                });

                res.on('end', () => {
                    const elapsed = Date.now() - startTime;
                    if (res.statusCode === 429) {
                        const err = new Error('Gemini endpoint is busy processing another request.');
                        err.isBusy = true;
                        return reject(err);
                    }

                    if (res.statusCode < 200 || res.statusCode >= 300) {
                        return reject(new Error(`Gemini endpoint returned HTTP ${res.statusCode}: ${responseBody || 'Unknown error'}`));
                    }

                    try {
                        const parsedJson = JSON.parse(responseBody);
                        if (!parsedJson.success) {
                            return reject(new Error(parsedJson.error || 'Gemini response indicated failure.'));
                        }

                        logAudit('gemini_request', {
                            promptLength: prompt.length,
                            responseLength: parsedJson.response ? parsedJson.response.length : 0,
                            elapsedMs: elapsed
                        });

                        resolve({
                            success: true,
                            response: parsedJson.response,
                            raw: parsedJson,
                            elapsedMs: elapsed
                        });
                    } catch (jsonErr) {
                        reject(new Error(`Failed to parse response JSON from Gemini endpoint: ${jsonErr.message}`));
                    }
                });
            });

            req.on('error', (err) => {
                if (err.code === 'ECONNREFUSED') {
                    reject(new Error(`Cannot connect to Gemini endpoint at ${endpoint}. Make sure 'node server.js' is running.`));
                } else {
                    reject(err);
                }
            });

            req.on('timeout', () => {
                req.destroy();
                reject(new Error(`Gemini request timed out after ${reqOptions.timeout}ms.`));
            });

            req.write(postData);
            req.end();
        });
    }
}

// Singleton export
const geminiClient = new GeminiClient();
module.exports = geminiClient;
