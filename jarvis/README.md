# ⚡ JARVIS — Autonomous Personal AI Agent

Jarvis is a local personal assistant built in Node.js. It uses the existing Gemini endpoint to plan tasks and can work with browser pages, files inside approved roots, local memory, reminders, and schedules. External messaging and inbox reading remain unavailable unless a verified implementation is configured.

Jarvis is built around your existing **Node.js + Playwright Gemini HTTP endpoint** (`http://localhost:5000/chat`).

---

## 🏗️ Architecture Overview

```
                      +------------------------------------------+
                      |           Existing Gemini API            |
                      |  http://localhost:5000/chat (Playwright) |
                      +--------------------+---------------------+
                                           ^
                                           | HTTP POST (Serialized Queue)
                                           v
+------------------------------------------------------------------------------------+
|                               JARVIS BACKEND (Port 5001)                           |
|                                                                                    |
|  +--------------------+     +-------------------+     +-------------------------+  |
|  |   Gemini Client    | <-> |   Agent Planner   | <-> |      Task Executor      |  |
|  | (Retry/Queue/Parse)|     | (Structured JSON) |     |  (Step verification)    |  |
|  +--------------------+     +-------------------+     +------------+------------+  |
|                                                                    |               |
|                                                                    v               |
|  +--------------------+     +-------------------+     +------------+------------+  |
|  |  Approval Manager  | <-> | Persistent SQLite | <-> |     Safe Tool Registry  |  |
|  |  (Security Gates)  |     | (Sync WAL DB)     |     | (Allowlist, Zero Eval)  |  |
|  +--------------------+     +-------------------+     +------------+------------+  |
|                                                                    |               |
|  +--------------------+     +-------------------+                  |               |
|  |    Job Scheduler   | <-> |   Notifications   |                  |               |
|  | (5s SQLite ticker) |     | (WebSocket + SSE) |                  |               |
|  +--------------------+     +-------------------+                  |               |
+--------------------------------------------------------------------+---------------+
                                                                     |
         +-----------------+-----------------+-----------------+-----+---------------+
         |                 |                 |                 |                     |
         v                 v                 v                 v                     v
   [ Messaging ]      [ Email ]         [ Browser ]       [ Computer ]         [ Calendar ]
   Disabled          SMTP only         Playwright        Allowlisted Apps      Events &
   no transport      env configured    Headless / DOM    & Safe FS             Reminders
```

---

## 🚀 Quick Start (Windows PowerShell)

### 1. Start Your Existing Gemini Endpoint (Port 5000)
In your first PowerShell window:
```powershell
cd "c:\Users\kiratjot singh\OneDrive\Desktop\Gemini-API"
node server.js
```
*Your existing server will start on `http://localhost:5000` connected to your logged-in Chrome session.*

### 2. Start Jarvis (Port 5001)
In a second PowerShell window:
```powershell
cd "c:\Users\kiratjot singh\OneDrive\Desktop\Gemini-API\jarvis"
.\start.ps1
```
Or directly using Node:
```powershell
node src/server.js
```

For optional SMTP, copy `.env.example` to `.env`, configure `EMAIL_ENABLED`, `EMAIL_USER`, and `EMAIL_PASS`, restart Jarvis, then verify the setup in Integrations. Do not enter credentials in the dashboard.

File access defaults to the Jarvis project directory. To allow other locations, set `JARVIS_ALLOWED_FILE_ROOTS` to semicolon-separated absolute Windows paths. Secret and credential files are blocked.

### 3. Open Web Dashboard
Navigate to:
```
http://localhost:5001
```

---

## 🧪 Running Automated Tests

Run the complete test suite:
```powershell
cd "c:\Users\kiratjot singh\OneDrive\Desktop\Gemini-API\jarvis"
node tests/test-runner.js
```

The test runner validates core behavior; browser searches and Gemini connectivity checks require the local browser/runtime or Gemini endpoint:
1. SQLite database initialization & WAL journal mode.
2. Contact resolution from SQLite memory (e.g. "Rahul" -> `+91 98765 43210`).
3. Plan parser with markdown code fence extraction.
4. Security override enforcing approvals on messaging/destructive actions.
5. Tool allowlist enforcement (blocks arbitrary code/shell execution).
6. Disabled WhatsApp and email integrations never report fake delivery.
7. Approval lifecycle (create -> pending -> grant/reject).
8. Persistent scheduler and ticker status toggling.
9. Gemini endpoint connection probe and offline resilience.
10. Safe task execution and unavailable-Gemini handling.

---

## 🛡️ Security & Safety Model

1. **Strict Tool Allowlist**: Gemini is never allowed to execute arbitrary PowerShell, bash, CMD, or JavaScript.
2. **Approval Gates**:
   - Browser clicks and typing ➡️ **Requires Approval**
   - `send_email` ➡️ **Requires Approval**
   - `edit_file`, `delete_file`, and `move_file` ➡️ **Requires Approval**
   - `open_application` ➡️ **Requires Approval** (and restricted to `notepad`, `calc`, `explorer`, `paint`)
3. **Execution Verification**: A task is complete only after verified tool results; failed, blocked, or interrupted work is not reported as success.
4. **File boundaries**: File tools are restricted to the Jarvis project and explicitly configured roots; common secret files and symlink escapes are blocked.
5. **Audit Logging**: Task state changes and approval decisions are logged with timestamps in SQLite (`audit_logs` table).

---

## 🔌 Integration Details

### WhatsApp
- Disabled: no verified WhatsApp transport is implemented. Requests fail explicitly; no credentials or Chrome profile are accessed.

### Gmail & Email
- **Sending**: Nodemailer SMTP only, using credentials from `.env`; sending requires approval.
- **Inbox reading**: Not implemented. Drafts are stored locally and are not represented as received emails.
- **Config**: Set `EMAIL_ENABLED=true`, `EMAIL_USER`, and `EMAIL_PASS` in `.env`, restart Jarvis, then verify SMTP from Integrations.

### Browser Automation
- **Engine**: Dedicated Playwright Chromium instance running on demand.
- **Capabilities**: Navigates HTTP(S) URLs, searches DuckDuckGo, extracts page text, and captures screenshots. Page clicks and typing require approval.
- **Isolation**: Runs independently of port 9233 without interfering with Gemini's Chrome session.

### Computer & Desktop
- **Capabilities**: Create, read, list, search, edit files, and create PDFs within approved roots.
- **Safety**: Edits, moves, deletions, and application launches require confirmation. Arbitrary shell commands are not available.

### Persistent Scheduler & Calendar
- **Engine**: SQLite-backed job table checked every 5 seconds.
- **Durability**: Survives agent restarts and resumes scheduled jobs.
- **Concurrency**: Employs atomic state locks (`status = 'running'`) to prevent duplicate executions.

---

## 📡 REST API Reference

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/health` | Health status & Gemini connection probe |
| `POST` | `/api/chat` | Send instruction, plan, and execute |
| `GET` | `/api/tasks` | List all tasks |
| `GET` | `/api/tasks/:id` | Get task details & step log |
| `GET` | `/api/approvals` | List pending approval requests |
| `POST` | `/api/approvals/:id/approve` | Authorize action & resume task |
| `POST` | `/api/approvals/:id/reject` | Reject action & cancel task |
| `GET` | `/api/schedules` | List persistent scheduled jobs |
| `POST` | `/api/schedules` | Create new scheduled job |
| `DELETE` | `/api/schedules/:id` | Delete scheduled job |
| `PATCH` | `/api/schedules/:id/toggle` | Pause or resume schedule |
| `GET` | `/api/memories` | Retrieve long-term memories |
| `POST` | `/api/memories` | Save key-value fact or contact |
| `GET` | `/api/integrations` | List status of all integrations |
| `POST` | `/api/integrations/:id/test` | Test integration connectivity |
| `GET` | `/api/activity` | Security audit activity stream |

---

## 🌐 WebSocket Stream

Connect to `ws://localhost:5001/ws` to receive live events:
- `step_started`: When a tool execution starts
- `step_completed`: When a tool produces a verified output
- `approval_required`: When an action requires confirmation
- `task_updated`: When a task status transitions
- `schedule_triggered`: When a scheduled job fires
- `reminder_due`: When a reminder becomes due
