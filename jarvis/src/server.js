require('dotenv').config();
const http = require('http');
const path = require('path');
const express = require('express');
const cors = require('cors');
const { WebSocketServer } = require('ws');

const { initDatabase } = require('./db/database');
const apiRoutes = require('./routes/api');
const notificationManager = require('./notifications/notificationManager');
const persistentScheduler = require('./scheduler/scheduler');
const taskExecutor = require('./agent/executor');
const PORT = parseInt(process.env.PORT, 10) || 5001;
const HOST = process.env.HOST || '127.0.0.1';

// 1. Initialize SQLite Database
initDatabase();

const app = express();
const server = http.createServer(app);

// 2. Middlewares
const allowedOrigins = new Set([
    `http://localhost:${PORT}`,
    `http://127.0.0.1:${PORT}`,
    `http://${HOST}:${PORT}`
]);
app.use(cors({
    origin(origin, callback) {
        callback(null, !origin || allowedOrigins.has(origin));
    }
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Serve static UI Dashboard from public/
const publicDir = path.resolve(__dirname, '..', 'public');
app.use(express.static(publicDir));

// API Routes
app.use('/api', apiRoutes);

// Fallback to index.html for SPA frontend routing
app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
        return next();
    }
    res.sendFile(path.join(publicDir, 'index.html'));
});

// 3. Setup WebSocket Server for Real-Time Streaming
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
    notificationManager.addClient(ws);

    // Send initial handshake
    ws.send(JSON.stringify({
        type: 'connected',
        payload: {
            message: 'Connected to Jarvis Live Event Stream',
            timestamp: new Date().toISOString()
        }
    }));

    ws.on('close', () => {
        notificationManager.removeClient(ws);
    });

    ws.on('error', () => {
        notificationManager.removeClient(ws);
    });
});

// Hook Task Executor events into WebSocket broadcasting
taskExecutor.onEvent((eventName, data) => {
    notificationManager.broadcast(eventName, data);
});

// 4. Start Persistent Scheduler
persistentScheduler.start();

// 5. Start Server
server.listen(PORT, HOST, () => {
    console.log('====================================================');
    console.log('  ⚡ JARVIS - AUTONOMOUS PERSONAL AI AGENT ⚡');
    console.log('====================================================');
    console.log(`  Dashboard:    http://${HOST}:${PORT}`);
    console.log(`  REST API:     http://${HOST}:${PORT}/api`);
    console.log(`  WebSocket:    ws://${HOST}:${PORT}/ws`);
    console.log(`  Gemini Node:  ${process.env.GEMINI_ENDPOINT_URL || 'http://localhost:5000/chat'}`);
    console.log('====================================================');
    console.log('  Ready to assist. Open dashboard in your browser.');
});

// Graceful shutdown
process.on('SIGINT', () => {
    console.log('\nShutting down Jarvis gracefully...');
    persistentScheduler.stop();
    server.close(() => {
        console.log('Jarvis server closed.');
        process.exit(0);
    });
});
