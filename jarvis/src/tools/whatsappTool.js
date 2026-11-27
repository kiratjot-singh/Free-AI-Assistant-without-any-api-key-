const { query, logAudit } = require('../db/database');

/**
 * WhatsApp Integration Tool
 * WhatsApp remains disabled until a real, verified message transport is implemented.
 * Never executes fake or silent simulated messages.
 */

function isWhatsAppConnected() {
    return false;
}

// Helper to resolve contact name to phone number from memories
function resolveContact(contactName) {
    if (!contactName) return null;
    const cleanName = contactName.trim().toLowerCase();

    // Check specific contact key
    const directMatch = query('SELECT value FROM memories WHERE key = ?', [`contact_${cleanName}`]);
    if (directMatch && directMatch.length > 0) {
        try {
            const data = JSON.parse(directMatch[0].value);
            return data.phone || data.number || directMatch[0].value;
        } catch (e) {
            return directMatch[0].value;
        }
    }

    // Scan all contacts
    const allContacts = query("SELECT key, value FROM memories WHERE category = 'contacts'");
    for (const row of allContacts) {
        if (row.key.toLowerCase().includes(cleanName) || row.value.toLowerCase().includes(cleanName)) {
            try {
                const parsed = JSON.parse(row.value);
                if (parsed.phone) return parsed.phone;
            } catch (e) {
                if (/\+?\d{8,15}/.test(row.value)) return row.value;
            }
        }
    }

    return null;
}

async function sendWhatsAppMessage(params, context = {}) {
    const { contact, phone, message } = params;

    if (!message || !message.trim()) {
        throw new Error('Message content is required.');
    }

    const resolvedPhone = phone || resolveContact(contact) || contact;
    const recipientName = contact || resolvedPhone;

    // Phased Integration Check: Is WhatsApp connected?
    if (!isWhatsAppConnected()) {
        return {
            success: false,
            notConnected: true,
            integration: 'whatsapp',
            recipient: recipientName,
            phone: resolvedPhone,
            messageText: message.trim(),
            status: 'WhatsApp messaging is unavailable because no verified message transport is implemented.'
        };
    }

    // Safety verification check: context must indicate approval
    if (!context.approved) {
        return {
            success: false,
            requiresApproval: true,
            action: 'send_whatsapp_message',
            details: {
                recipient: recipientName,
                phone: resolvedPhone,
                message: message.trim()
            },
            message: `Approval required before sending WhatsApp message to ${recipientName} (${resolvedPhone || 'unknown phone'}).`
        };
    }

    // Execute message dispatch
    return {
        success: false,
        notImplemented: true,
        integration: 'whatsapp',
        recipient: recipientName,
        phone: resolvedPhone,
        status: 'WhatsApp dispatch is not available because no verified message transport is implemented.'
    };
}

async function scheduleWhatsAppMessage(params, context = {}) {
    const { contact, phone, message, scheduledTime } = params;
    const resolvedPhone = phone || resolveContact(contact) || contact;

    if (!isWhatsAppConnected()) {
        return {
            success: false,
            notConnected: true,
            integration: 'whatsapp',
            recipient: contact || resolvedPhone,
            status: 'WhatsApp message scheduling is unavailable because no verified message transport is implemented.'
        };
    }

    if (!scheduledTime) {
        throw new Error('scheduledTime parameter is required.');
    }
    if (!context.approved) {
        return {
            success: false,
            requiresApproval: true,
            action: 'schedule_whatsapp_message',
            details: { contact, phone: resolvedPhone, message, scheduledTime },
            status: 'User approval is required before scheduling a WhatsApp message.'
        };
    }

    return {
        success: false,
        verified: false,
        notImplemented: true,
        action: 'schedule_whatsapp_message',
        recipient: contact || resolvedPhone,
        phone: resolvedPhone,
        message: message,
        scheduledTime: scheduledTime,
        status: 'WhatsApp message scheduling is not implemented; no message was scheduled.'
    };
}

module.exports = {
    isWhatsAppConnected,
    sendWhatsAppMessage,
    scheduleWhatsAppMessage,
    resolveContact
};
