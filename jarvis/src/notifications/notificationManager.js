const { logAudit } = require('../db/database');
const { spawn } = require('child_process');

/**
 * Notification Manager
 * Handles real-time WebSocket event broadcasting and system desktop notifications.
 */

class NotificationManager {
    constructor() {
        this.wsClients = new Set();
    }

    addClient(ws) {
        this.wsClients.add(ws);
    }

    removeClient(ws) {
        this.wsClients.delete(ws);
    }

    /**
     * Broadcast message to all connected dashboard WebSockets
     */
    broadcast(type, payload = {}) {
        const message = JSON.stringify({
            type,
            payload,
            timestamp: new Date().toISOString()
        });

        for (const client of this.wsClients) {
            try {
                if (client.readyState === 1) { // OPEN
                    client.send(message);
                }
            } catch (e) {
                this.wsClients.delete(client);
            }
        }
    }

    /**
     * Safe Windows desktop notification
     */
    notifyDesktop(title, message) {
        logAudit('notification_sent', { title, message });

        // Broadcast to web dashboard immediately
        this.broadcast('desktop_notification', { title, message });

        // Optional Windows PowerShell balloon/toast notification
        try {
            const titleData = Buffer.from(String(title || 'Jarvis Notification'), 'utf16le').toString('base64');
            const messageData = Buffer.from(String(message || ''), 'utf16le').toString('base64');
            const script = `
                $title = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${titleData}'))
                $message = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${messageData}'))
                Add-Type -AssemblyName System.Windows.Forms
                $balloon = New-Object System.Windows.Forms.NotifyIcon
                $path = Get-Process -id $pid | Select-Object -ExpandProperty Path
                $balloon.Icon = [System.Drawing.Icon]::ExtractAssociatedIcon($path)
                $balloon.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
                $balloon.BalloonTipText = $message
                $balloon.BalloonTipTitle = $title
                $balloon.Visible = $true
                $balloon.ShowBalloonTip(3000)
            `;

            const encodedScript = Buffer.from(script, 'utf16le').toString('base64');
            const child = spawn('powershell', ['-NoProfile', '-EncodedCommand', encodedScript], {
                detached: true,
                stdio: 'ignore'
            });
            child.on('error', error => {
                console.error('[Desktop Notification Error]', error.message);
            });
            child.unref();
        } catch (e) {
            console.error('[Desktop Notification Error]', e.message);
        }
    }
}

const notificationManager = new NotificationManager();
module.exports = notificationManager;
