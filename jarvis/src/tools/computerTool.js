const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { logAudit } = require('../db/database');

/**
 * Computer & Local System Operations Tool
 * Security Rules:
 * 1. Strictly allowlisted desktop applications only.
 * 2. NO arbitrary shell, powershell, or bash commands.
 * 3. Destructive file operations (delete, overwrite, move) ALWAYS require approval.
 */

const ALLOWED_APPS = {
    'notepad': 'notepad.exe',
    'calc': 'calc.exe',
    'calculator': 'calc.exe',
    'explorer': 'explorer.exe',
    'paint': 'mspaint.exe'
};

const DEFAULT_FILE_ROOT = path.resolve(__dirname, '..', '..');

function isWithinRoot(root, candidate) {
    const relative = path.relative(root, candidate);
    return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function getAllowedRoots() {
    const configuredRoots = process.env.JARVIS_ALLOWED_FILE_ROOTS;
    const roots = configuredRoots
        ? configuredRoots.split(path.delimiter).map(root => root.trim()).filter(Boolean)
        : [DEFAULT_FILE_ROOT];
    return roots.map(root => path.resolve(DEFAULT_FILE_ROOT, root));
}

function resolveSafePath(filePath) {
    if (!filePath) throw new Error('File path is required.');

    const resolved = path.resolve(DEFAULT_FILE_ROOT, filePath);
    const allowedRoot = getAllowedRoots().find(root => isWithinRoot(root, resolved));
    if (!allowedRoot) {
        throw new Error(`Path is outside the configured Jarvis file roots: ${resolved}`);
    }

    const canonicalRoot = fs.existsSync(allowedRoot) ? fs.realpathSync(allowedRoot) : allowedRoot;
    let existingAncestor = resolved;
    while (!fs.existsSync(existingAncestor)) {
        const parent = path.dirname(existingAncestor);
        if (parent === existingAncestor) break;
        existingAncestor = parent;
    }

    const canonicalAncestor = fs.realpathSync(existingAncestor);
    const canonicalResolved = path.resolve(canonicalAncestor, path.relative(existingAncestor, resolved));
    if (!isWithinRoot(canonicalRoot, canonicalResolved)) {
        throw new Error(`Path resolves outside the configured Jarvis file roots: ${resolved}`);
    }

    return resolved;
}

function assertNotSensitivePath(filePath) {
    const name = path.basename(filePath).toLowerCase();
    const envSecret = name === '.env' || (name.startsWith('.env.') && name !== '.env.example');
    const keyFile = /\.(pem|p12|pfx|key|keystore)$/i.test(name);
    const credentialFile = /(^|[._-])(credentials?|secrets?)([._-]|$)/i.test(name);
    if (envSecret || keyFile || credentialFile) {
        throw new Error('Access to credential and secret files is blocked.');
    }
}

function ensureParentDirectory(filePath) {
    const parent = path.dirname(filePath);
    if (!fs.existsSync(parent)) fs.mkdirSync(parent, { recursive: true });
}

async function createFile(params) {
    const { path: rawPath, content = '' } = params;
    const resolved = resolveSafePath(rawPath);
    assertNotSensitivePath(resolved);
    ensureParentDirectory(resolved);
    fs.writeFileSync(resolved, content, { encoding: 'utf8', flag: 'wx' });
    const stat = fs.statSync(resolved);
    logAudit('file_created', { path: resolved, bytes: Buffer.byteLength(content) });

    return {
        success: true,
        verified: stat.isFile() && stat.size === Buffer.byteLength(content),
        path: resolved,
        bytes: stat.size,
        status: `File created successfully at ${resolved}`
    };
}

async function readFile(params) {
    const { path: rawPath } = params;
    const resolved = resolveSafePath(rawPath);

    if (!fs.existsSync(resolved)) {
        throw new Error(`File does not exist: ${resolved}`);
    }
    assertNotSensitivePath(resolved);

    const stat = fs.statSync(resolved);
    if (stat.isDirectory()) {
        throw new Error(`Path is a directory, not a file: ${resolved}`);
    }

    // Limit read size to 50KB to protect context window
    const content = fs.readFileSync(resolved, 'utf8').substring(0, 50000);

    return {
        success: true,
        verified: true,
        path: resolved,
        content: content,
        sizeBytes: stat.size,
        status: `Read ${content.length} characters from ${path.basename(resolved)}`
    };
}

async function listFiles(params = {}) {
    const { path: rawPath = '.' } = params;
    const resolved = resolveSafePath(rawPath);

    if (!fs.existsSync(resolved)) {
        throw new Error(`Directory does not exist: ${resolved}`);
    }

    const entries = fs.readdirSync(resolved, { withFileTypes: true });
    const items = entries.map(e => ({
        name: e.name,
        isDirectory: e.isDirectory(),
        type: e.isDirectory() ? 'directory' : 'file'
    }));

    return {
        success: true,
        verified: true,
        path: resolved,
        count: items.length,
        items: items.slice(0, 50),
        status: `Found ${items.length} items in ${resolved}`
    };
}

async function searchFiles(params = {}) {
    const { path: rawPath = '.', query: rawQuery, searchContent = false, maxResults = 25 } = params;
    const searchRoot = resolveSafePath(rawPath);
    const queryText = String(rawQuery || '').trim().toLowerCase();
    if (!queryText) throw new Error('A file or content search query is required.');
    if (!fs.existsSync(searchRoot) || !fs.statSync(searchRoot).isDirectory()) {
        throw new Error(`Search path is not a directory: ${searchRoot}`);
    }

    const resultLimit = Math.min(50, Math.max(1, Number.parseInt(maxResults, 10) || 25));
    const maxFilesVisited = 2000;
    const pendingDirectories = [searchRoot];
    const results = [];
    let filesVisited = 0;

    while (pendingDirectories.length && filesVisited < maxFilesVisited && results.length < resultLimit) {
        const directory = pendingDirectories.pop();
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const entryPath = path.join(directory, entry.name);
            if (entry.isSymbolicLink()) continue;
            if (entry.isDirectory()) {
                pendingDirectories.push(entryPath);
                continue;
            }
            if (!entry.isFile()) continue;
            filesVisited++;
            if (isSensitiveFileName(entry.name)) continue;

            let matchType = entry.name.toLowerCase().includes(queryText) ? 'name' : '';
            let excerpt = '';
            if (!matchType && searchContent) {
                const stat = fs.statSync(entryPath);
                if (stat.size > 1024 * 1024) continue;
                const content = fs.readFileSync(entryPath);
                if (content.includes(0)) continue;
                const text = content.toString('utf8');
                const matchIndex = text.toLowerCase().indexOf(queryText);
                if (matchIndex >= 0) {
                    matchType = 'content';
                    excerpt = text.slice(Math.max(0, matchIndex - 80), matchIndex + queryText.length + 120).replace(/\s+/g, ' ');
                }
            }
            if (matchType) {
                results.push({
                    path: path.relative(searchRoot, entryPath),
                    matchType,
                    excerpt
                });
                if (results.length >= resultLimit) break;
            }
        }
    }

    const truncated = pendingDirectories.length > 0 || filesVisited >= maxFilesVisited;
    return {
        success: true,
        verified: true,
        query: rawQuery,
        filesVisited,
        truncated,
        results,
        status: `Found ${results.length} matches in ${filesVisited} files${truncated ? ' (search limit reached)' : ''}.`
    };
}

function isSensitiveFileName(name) {
    const lowerName = name.toLowerCase();
    return lowerName === '.env' ||
        (lowerName.startsWith('.env.') && lowerName !== '.env.example') ||
        /\.(pem|p12|pfx|key|keystore)$/i.test(lowerName) ||
        /(^|[._-])(credentials?|secrets?)([._-]|$)/i.test(lowerName);
}

async function editFile(params, context = {}) {
    const { path: rawPath, oldText, newText } = params;
    const resolved = resolveSafePath(rawPath);
    assertNotSensitivePath(resolved);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        throw new Error(`File does not exist: ${resolved}`);
    }
    if (typeof oldText !== 'string' || !oldText) throw new Error('oldText must be a non-empty string.');
    if (typeof newText !== 'string') throw new Error('newText must be a string.');
    if (!context.approved) {
        return {
            success: false,
            requiresApproval: true,
            action: 'edit_file',
            details: { path: resolved, oldText, newText },
            message: `Approval required to edit ${resolved}.`
        };
    }

    const original = fs.readFileSync(resolved, 'utf8');
    const firstMatch = original.indexOf(oldText);
    if (firstMatch < 0) throw new Error('The requested text was not found; no changes were made.');
    if (original.indexOf(oldText, firstMatch + oldText.length) >= 0) {
        throw new Error('The requested text occurs more than once; provide a more specific edit.');
    }

    const updated = `${original.slice(0, firstMatch)}${newText}${original.slice(firstMatch + oldText.length)}`;
    const tempPath = `${resolved}.${process.pid}.${Date.now()}.tmp`;
    try {
        fs.writeFileSync(tempPath, updated, { encoding: 'utf8', flag: 'wx' });
        fs.renameSync(tempPath, resolved);
    } catch (error) {
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
        throw new Error(`Could not safely update ${resolved}: ${error.message}`);
    }

    const verifiedContent = fs.readFileSync(resolved, 'utf8');
    if (verifiedContent !== updated) throw new Error(`The updated file could not be verified: ${resolved}`);
    logAudit('file_edited', { path: resolved, bytes: Buffer.byteLength(updated) });
    return { success: true, verified: true, path: resolved, status: `Updated ${path.basename(resolved)}.` };
}

async function moveFile(params, context = {}) {
    const { source, destination } = params;
    const srcResolved = resolveSafePath(source);
    const destResolved = resolveSafePath(destination);
    assertNotSensitivePath(srcResolved);
    assertNotSensitivePath(destResolved);

    if (!context.approved) {
        return {
            success: false,
            requiresApproval: true,
            action: 'move_file',
            details: { source: srcResolved, destination: destResolved },
            message: `Approval required to move/rename file from ${srcResolved} to ${destResolved}.`
        };
    }

    if (!fs.existsSync(srcResolved)) {
        throw new Error(`Source file does not exist: ${srcResolved}`);
    }
    if (!fs.statSync(srcResolved).isFile()) {
        throw new Error(`Source path is not a file: ${srcResolved}`);
    }
    if (fs.existsSync(destResolved)) {
        throw new Error(`Destination already exists: ${destResolved}`);
    }

    const destDir = path.dirname(destResolved);
    if (!fs.existsSync(destDir)) {
        fs.mkdirSync(destDir, { recursive: true });
    }

    fs.renameSync(srcResolved, destResolved);
    logAudit('file_moved', { from: srcResolved, to: destResolved });

    return {
        success: true,
        verified: true,
        from: srcResolved,
        to: destResolved,
        status: `File successfully moved to ${destResolved}`
    };
}

async function deleteFile(params, context = {}) {
    const { path: rawPath } = params;
    const resolved = resolveSafePath(rawPath);
    assertNotSensitivePath(resolved);

    // CRITICAL: Always requires approval before deletion!
    if (!context.approved) {
        return {
            success: false,
            requiresApproval: true,
            action: 'delete_file',
            details: { path: resolved },
            message: `User confirmation required to permanently delete file: ${resolved}.`
        };
    }

    if (!fs.existsSync(resolved)) {
        throw new Error(`File does not exist: ${resolved}`);
    }

    fs.unlinkSync(resolved);
    logAudit('file_deleted', { path: resolved }, 'warn');

    return {
        success: true,
        verified: true,
        path: resolved,
        status: `File ${path.basename(resolved)} was safely deleted after confirmation.`
    };
}

async function createPdf(params) {
    const { path: rawPath, title = 'Jarvis Report', content } = params;
    const resolved = resolveSafePath(rawPath);
    assertNotSensitivePath(resolved);
    if (path.extname(resolved).toLowerCase() !== '.pdf') throw new Error('PDF output path must use the .pdf extension.');
    if (typeof content !== 'string' || !content.trim()) throw new Error('PDF content is required.');
    if (fs.existsSync(resolved)) throw new Error(`File already exists: ${resolved}`);

    ensureParentDirectory(resolved);
    const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    })[character]);
    let browser;
    try {
        const { chromium } = require('playwright');
        browser = await chromium.launch({ headless: true });
        const page = await browser.newPage();
        await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
            <style>body{font:12pt/1.6 Arial,sans-serif;margin:24mm;color:#17212b}h1{font-size:22pt}pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere}</style>
            </head><body><h1>${escapeHtml(title)}</h1><pre>${escapeHtml(content)}</pre></body></html>`);
        await page.pdf({ path: resolved, format: 'A4', printBackground: true });
        const stat = fs.statSync(resolved);
        if (!stat.isFile() || stat.size === 0) throw new Error('Generated PDF is empty.');
        logAudit('pdf_created', { path: resolved, bytes: stat.size });
        return { success: true, verified: true, path: resolved, bytes: stat.size, status: `PDF created at ${resolved}.` };
    } catch (error) {
        if (fs.existsSync(resolved)) fs.unlinkSync(resolved);
        throw new Error(`PDF creation failed: ${error.message}`);
    } finally {
        if (browser) await browser.close();
    }
}

async function openApplication(params, context = {}) {
    const { application } = params;
    if (!application) throw new Error('Application name is required.');

    const cleanApp = application.toLowerCase().trim();
    const executable = ALLOWED_APPS[cleanApp];

    if (!executable) {
        throw new Error(`Application '${application}' is not in the approved applications allowlist (${Object.keys(ALLOWED_APPS).join(', ')}).`);
    }

    if (!context.approved) {
        return {
            success: false,
            requiresApproval: true,
            action: 'open_application',
            details: { application: cleanApp, executable },
            message: `Approval required to launch desktop application: ${executable}.`
        };
    }

    try {
        const child = spawn(executable, [], {
            detached: true,
            stdio: 'ignore'
        });
        child.unref();

        logAudit('application_launched', { application: cleanApp, executable });

        return {
            success: true,
            verified: true,
            application: cleanApp,
            executable,
            status: `Application ${cleanApp} opened successfully.`
        };
    } catch (err) {
        throw new Error(`Failed to launch application ${cleanApp}: ${err.message}`);
    }
}

module.exports = {
    resolveSafePath,
    createFile,
    readFile,
    listFiles,
    searchFiles,
    editFile,
    moveFile,
    deleteFile,
    createPdf,
    openApplication
};
