# Gemini API & Jarvis Personal AI Agent Setup

This workspace contains two integrated systems:

1. **Existing Gemini Endpoint (`server.js`)**:
   - Port: `5000`
   - Endpoint: `http://localhost:5000/chat`
   - Playwright + Chrome Remote Debugging (port 9233) bridge to your logged-in Google Gemini session.
   - *Untouched and preserved exactly as created.*

2. **Jarvis Personal AI Agent (`jarvis/`)**:
   - Port: `5001`
   - Web Dashboard: `http://localhost:5001`
   - Autonomous multi-step planner, SQLite memory, approvals center, persistent scheduler, voice input/output, and integrations across WhatsApp, Email, Browser, Computer, and Calendar.

---

## How to Run

### Step 1: Start your existing Gemini server
```powershell
node server.js
```
*(Runs on http://localhost:5000)*

### Step 2: Start Jarvis in a second terminal
```powershell
.\start-jarvis.ps1
```
*(Runs on http://localhost:5001)*

### Step 3: Open Dashboard
Open your browser to:
[http://localhost:5001](http://localhost:5001)
