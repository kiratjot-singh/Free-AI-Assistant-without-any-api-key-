/**
 * Jarvis Client-Side Application
 * Real-time WebSocket connection, Voice dictation, Approvals management, and Execution tracking.
 */

// Global State
const state = {
    currentView: 'voice-view',
    tasks: [],
    approvals: [],
    schedules: [],
    memories: [],
    integrations: [],
    filter: 'all',
    ws: null,
    ttsEnabled: true,
    isRecording: false,
    recognition: null,
    voiceSessionActive: false,
    isFinalizingVoice: false,
    voiceTranscript: '',
    interimTranscript: '',
    silenceTimer: null,
    micStream: null,
    audioContext: null,
    audioAnalyser: null,
    audioSource: null,
    visualizerFrame: 0,
    speechRequestId: 0
};

// Initialize Application
document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    initNavigation();
    initSidebar();
    initWebSocket();
    initVoiceRecognition();
    initSpeechOutput();
    loadInitialData();

    // Periodic poll as backup to WebSockets (every 10s)
    setInterval(() => {
        checkGeminiHealth();
        loadApprovals();
    }, 10000);
});

// 1. Navigation & Views
function initNavigation() {
    const navItems = document.querySelectorAll('.nav-item');
    navItems.forEach(item => {
        item.addEventListener('click', () => {
            if (item.dataset.action === 'history') {
                switchView('chat-view');
                document.querySelectorAll('.nav-item').forEach(navItem => navItem.classList.remove('active'));
                item.classList.add('active');
                loadChatHistory();
                return;
            }
            const viewId = item.getAttribute('data-view');
            switchView(viewId);
            if (viewId === 'chat-view') loadChatHistory();
        });
    });
}

function initSidebar() {
    const sidebar = document.getElementById('sidebar');
    const toggle = document.getElementById('sidebar-toggle');
    if (!sidebar || !toggle) return;

    toggle.addEventListener('click', () => {
        const expanded = sidebar.classList.toggle('expanded');
        toggle.querySelector('span').textContent = expanded ? '‹' : '›';
        toggle.title = expanded ? 'Collapse sidebar' : 'Expand sidebar';
    });
}

function switchView(viewId) {
    state.currentView = viewId;

    // Update active nav
    document.querySelectorAll('.nav-item').forEach(el => {
        el.classList.remove('active');
    });
    const activeNav = document.querySelector(`.nav-item[data-view="${viewId}"]:not([data-action])`);
    if (activeNav) activeNav.classList.add('active');

    // Update active view container
    document.querySelectorAll('.view-container').forEach(el => {
        el.classList.toggle('active', el.id === viewId);
    });

    // Update headers
    const titles = {
        'voice-view': { title: 'Jarvis', subtitle: 'Your voice assistant' },
        'chat-view': { title: 'Chat', subtitle: 'Text conversation' },
        'tasks-view': { title: 'Task Management', subtitle: 'Multi-step plans, execution states, and verified outcomes' },
        'approvals-view': { title: 'Approvals Center', subtitle: 'Safety-gated confirmations for emails, WhatsApp, and desktop ops' },
        'schedules-view': { title: 'Schedules & Calendar', subtitle: 'Persistent SQLite automated jobs and reminders' },
        'memories-view': { title: 'Memory & Contacts', subtitle: 'Long-term context injected into Gemini reasoning' },
        'integrations-view': { title: 'Integrations Hub', subtitle: 'Status and connectivity across external and local tools' },
        'activity-view': { title: 'Audit & Activity Log', subtitle: 'Security and tool execution history' },
        'settings-view': { title: 'Settings', subtitle: 'Configure endpoints, approval policies, and voice' }
    };

    if (titles[viewId]) {
        document.getElementById('current-view-title').textContent = titles[viewId].title;
        document.getElementById('current-view-subtitle').textContent = titles[viewId].subtitle;
    }

    // Refresh view data
    if (viewId === 'tasks-view') loadTasks();
    if (viewId === 'approvals-view') loadApprovals();
    if (viewId === 'schedules-view') loadSchedules();
    if (viewId === 'memories-view') loadMemories();
    if (viewId === 'integrations-view') loadIntegrations();
    if (viewId === 'activity-view') loadActivityLogs();
}

// 2. WebSockets & Real-Time Sync
function initWebSocket() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;

    try {
        state.ws = new WebSocket(wsUrl);

        state.ws.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data);
                handleWebSocketMessage(data);
            } catch (e) {
                console.error('WS Parse Error', e);
            }
        };

        state.ws.onclose = () => {
            setTimeout(initWebSocket, 3000); // Auto reconnect
        };
    } catch (e) {
        console.error('WS Connection Error', e);
    }
}

function handleWebSocketMessage(data) {
    const { type, payload } = data;

    if (type === 'approval_required' || type === 'approval_requested') {
        loadApprovals();
        showBannerNotification('New action awaiting your approval!');
    }

    if (type === 'step_started' || type === 'step_completed' || type === 'task_updated') {
        updateStepInChat(payload);
        if (type === 'step_started' || (type === 'task_updated' && payload.status === 'in_progress')) {
            setAssistantStatus('Executing', 'executing');
        }
        if (state.currentView === 'tasks-view') loadTasks();
    }

    if (type === 'schedule_triggered') {
        showBannerNotification(`Executing scheduled task: ${payload.job ? payload.job.title : ''}`);
        if (state.currentView === 'schedules-view') loadSchedules();
    }

    if (type === 'reminder_due' && payload.reminder) {
        showBannerNotification(`Reminder: ${payload.reminder.title}`);
        if (state.currentView === 'schedules-view') loadSchedules();
    }

    if (type === 'schedule_completed') {
        const status = payload.status === 'completed' ? 'finished' : `stopped (${payload.status})`;
        showBannerNotification(`Scheduled task ${status}: ${payload.title}`);
        if (state.currentView === 'schedules-view') loadSchedules();
    }
}

// 3. Chat and Autonomous Planning
async function handleChatSubmit(e) {
    e.preventDefault();
    const input = document.getElementById('chat-input');
    const message = input.value.trim();
    if (!message) return;

    input.value = '';
    appendUserMessage(message);
    setAssistantStatus('Thinking', 'thinking');

    // Create assistant placeholder
    const assistantMsgId = 'msg_' + Date.now();
    const assistantDiv = appendAssistantLoading(assistantMsgId);

    try {
        const response = await fetch('/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message })
        });

        const data = await response.json();
        if (!data.success) {
            updateAssistantMessage(assistantMsgId, `⚠️ Error: ${data.error || 'Failed to process'}`);
            setAssistantStatus('Ready', 'ready');
            return;
        }

        const reply = data.response || 'Task completed.';
        await streamAssistantMessage(assistantMsgId, reply);
        if (data.status === 'waiting_approval') {
            setAssistantStatus('Approval needed', 'waiting');
        } else if (data.status === 'in_progress' || data.status === 'executing') {
            setAssistantStatus('Executing', 'executing');
        } else {
            setAssistantStatus('Ready', 'ready');
        }

        if (state.ttsEnabled && reply) {
            speakText(reply);
        }

        loadApprovals();
    } catch (err) {
        updateAssistantMessage(assistantMsgId, `⚠️ Connection error: ${err.message}. Ensure Jarvis server is running.`);
        setAssistantStatus('Ready', 'ready');
    }
}

function setAssistantStatus(label, stateName) {
    const status = document.getElementById('assistant-status');
    const orb = document.getElementById('voice-orb');
    const caption = document.getElementById('orb-caption');
    const dashboard = document.getElementById('voice-dashboard');
    const micButton = document.getElementById('voice-mic-btn');

    if (status) status.textContent = label;
    if (dashboard) dashboard.dataset.state = stateName || 'ready';
    if (orb) {
        orb.className = `voice-orb ${stateName && stateName !== 'ready' ? stateName : ''}`;
    }
    if (micButton) {
        micButton.classList.toggle('listening', stateName === 'listening');
        micButton.setAttribute('aria-label', stateName === 'listening' ? 'Stop listening' : 'Start listening');
        micButton.title = stateName === 'listening' ? 'Stop listening' : 'Start listening';
    }
    document.querySelectorAll('.voice-state').forEach(item => {
        item.classList.toggle('active', item.dataset.voiceState === stateName);
    });
    if (caption) {
        caption.textContent = stateName === 'listening' ? 'Listening'
            : stateName === 'thinking' ? 'Reasoning'
            : stateName === 'speaking' ? 'Speaking'
            : stateName === 'executing' ? 'Working'
            : 'Tap to speak';
    }
}

async function loadChatHistory() {
    try {
        const response = await fetch('/api/chat/history?conversationId=default');
        const data = await response.json();
        if (!data.success) return;

        const container = document.getElementById('chat-messages');
        container.innerHTML = '';
        for (const message of data.messages || []) {
            if (message.role === 'user') {
                appendUserMessage(message.content);
            } else {
                appendAssistantLoading('history_' + message.id);
                updateAssistantMessage('history_' + message.id, message.content);
            }
        }
        container.scrollTop = container.scrollHeight;
    } catch (e) {
        console.error('Chat history failed to load', e);
    }
}

function appendUserMessage(text) {
    const chatContainer = document.getElementById('chat-messages');
    const div = document.createElement('div');
    div.className = 'message user';
    div.innerHTML = `
        <div class="message-avatar">👤</div>
        <div class="message-body">${escapeHtml(text)}</div>
    `;
    chatContainer.appendChild(div);
    chatContainer.scrollTop = chatContainer.scrollHeight;
}

function appendAssistantLoading(id) {
    const chatContainer = document.getElementById('chat-messages');
    const div = document.createElement('div');
    div.className = 'message assistant';
    div.id = id;
    div.innerHTML = `
        <div class="message-avatar">⚡</div>
        <div class="message-body">
            <span class="pulse-ring" style="display:inline-block; margin-right:8px;"></span>
            <em>Thinking...</em>
        </div>
    `;
    chatContainer.appendChild(div);
    chatContainer.scrollTop = chatContainer.scrollHeight;
    return div;
}

function updateAssistantMessage(id, text) {
    const el = document.getElementById(id);
    if (!el) return;
    el.querySelector('.message-body').innerHTML = formatMarkdown(text);
}

async function streamAssistantMessage(id, text) {
    const words = String(text).split(/(\s+)/);
    const chunkSize = Math.max(4, Math.ceil(words.length / 24));
    let visibleText = '';

    for (let index = 0; index < words.length; index += chunkSize) {
        visibleText += words.slice(index, index + chunkSize).join('');
        updateAssistantMessage(id, visibleText);

        const messages = document.getElementById('chat-messages');
        messages.scrollTop = messages.scrollHeight;
        if (index + chunkSize < words.length) {
            await new Promise(resolve => window.setTimeout(resolve, 12));
        }
    }

    const message = document.getElementById(id);
    if (!message) return;

    const replayButton = document.createElement('button');
    replayButton.type = 'button';
    replayButton.className = 'reply-audio-btn';
    replayButton.title = 'Play this response';
    replayButton.setAttribute('aria-label', 'Play this response aloud');
    replayButton.textContent = '♪';
    replayButton.addEventListener('click', () => speakText(text));
    message.appendChild(replayButton);
}

function updateAssistantMessageWithPlan(id, data) {
    const el = document.getElementById(id);
    if (!el) return;

    let stepsHtml = '';
    if (data.plan && data.plan.steps && data.plan.steps.length > 0) {
        stepsHtml = `
            <div class="plan-card" id="plancard_${data.taskId}">
                <div class="plan-card-header">
                    <span>⚡ Execution Plan: ${escapeHtml(data.plan.summary)}</span>
                    <span class="status-badge ${data.status}">${data.status}</span>
                </div>
                <div class="steps-stepper">
                    ${data.plan.steps.map(s => `
                        <div class="step-item ${s.status}" id="step_${s.id}">
                            <span class="step-icon">${s.requiresApproval ? '🛡️' : '⚙️'}</span>
                            <span class="step-desc">${escapeHtml(s.description)}</span>
                            ${s.requiresApproval ? '<span class="risk-badge high">Approval Required</span>' : ''}
                        </div>
                    `).join('')}
                </div>
            </div>
        `;
    }

    el.querySelector('.message-body').innerHTML = `
        <div>${formatMarkdown(data.response)}</div>
        ${stepsHtml}
    `;

    document.getElementById('chat-messages').scrollTop = document.getElementById('chat-messages').scrollHeight;
}

function updateStepInChat(payload) {
    if (payload.stepId) {
        const stepEl = document.getElementById(`step_${payload.stepId}`);
        if (stepEl) {
            stepEl.className = `step-item ${payload.result ? 'completed' : 'running'}`;
        }
    }
}

// 4. Voice Input & TTS
function initVoiceRecognition() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const voiceBtn = document.getElementById('voice-input-btn');
    const orb = document.getElementById('voice-orb');
    const micButton = document.getElementById('voice-mic-btn');

    if (!SpeechRecognition) {
        if (voiceBtn) {
            voiceBtn.title = 'Speech-to-text not supported in this browser.';
            voiceBtn.style.opacity = '0.5';
        }
        if (micButton) {
            micButton.disabled = true;
            micButton.title = 'Speech recognition is not supported in this browser';
        }
        if (orb) {
            orb.disabled = true;
            orb.title = 'Speech-to-text not supported';
            orb.addEventListener('click', () => setAssistantStatus('Voice input unavailable', 'ready'));
        }
        return;
    }

    state.recognition = new SpeechRecognition();
    state.recognition.continuous = true;
    state.recognition.interimResults = true;
    state.recognition.lang = 'en-US';

    state.recognition.onstart = () => {
        if (!state.voiceSessionActive) {
            state.recognition.stop();
            return;
        }
        state.isRecording = true;
        if (voiceBtn) voiceBtn.classList.add('recording');
        setAssistantStatus('Listening', 'listening');
    };

    state.recognition.onresult = (event) => {
        let interim = '';
        for (let index = event.resultIndex; index < event.results.length; index++) {
            const result = event.results[index];
            const text = result[0].transcript.trim();
            if (!text) continue;

            if (result.isFinal) {
                state.voiceTranscript = `${state.voiceTranscript} ${text}`.trim();
            } else {
                interim = `${interim} ${text}`.trim();
            }
        }

        state.interimTranscript = interim;
        if (state.voiceSessionActive && (state.voiceTranscript || interim)) {
            scheduleSilenceSubmission();
        }
    };

    state.recognition.onerror = (e) => {
        console.warn('Speech recognition error:', e.error);
        if (e.error === 'no-speech' && state.voiceSessionActive) return;
        state.voiceSessionActive = false;
        state.isFinalizingVoice = false;
        state.isRecording = false;
        clearSilenceSubmission();
        stopMicrophoneVisualizer();
        resetVoiceCaptureControls();
        setAssistantStatus('Microphone unavailable', 'ready');
    };

    state.recognition.onend = () => {
        state.isRecording = false;
        resetVoiceCaptureControls();

        if (state.voiceSessionActive && !state.isFinalizingVoice) {
            window.setTimeout(() => {
                if (!state.voiceSessionActive || state.isRecording) return;
                try {
                    state.recognition.start();
                } catch (error) {
                    finishVoiceSession();
                }
            }, 200);
            return;
        }

        if (state.isFinalizingVoice) {
            submitVoiceTranscript();
        } else {
            stopMicrophoneVisualizer();
            setAssistantStatus('Ready', 'ready');
        }
    };

    const toggleListening = () => {
        if (state.voiceSessionActive) {
            finishVoiceSession();
        } else {
            beginVoiceSession();
        }
    };
    if (voiceBtn) voiceBtn.addEventListener('click', toggleListening);
    if (orb) orb.addEventListener('click', toggleListening);
    if (micButton) micButton.addEventListener('click', toggleListening);
}

function beginVoiceSession() {
    if (!state.recognition || state.voiceSessionActive) return;

    state.voiceSessionActive = true;
    state.isFinalizingVoice = false;
    state.voiceTranscript = '';
    state.interimTranscript = '';
    setAssistantStatus('Listening', 'listening');

    try {
        startMicrophoneVisualizer();
        state.recognition.start();
    } catch (error) {
        state.voiceSessionActive = false;
        stopMicrophoneVisualizer();
        setAssistantStatus('Microphone unavailable', 'ready');
    }
}

function finishVoiceSession() {
    if (!state.voiceSessionActive) return;
    state.voiceSessionActive = false;
    state.isFinalizingVoice = true;
    clearSilenceSubmission();
    stopMicrophoneVisualizer();

    if (state.isRecording) {
        try {
            state.recognition.stop();
            return;
        } catch (error) {
            console.warn('Could not stop speech recognition cleanly:', error.message);
        }
    }

    submitVoiceTranscript();
}

function scheduleSilenceSubmission() {
    clearSilenceSubmission();
    state.silenceTimer = window.setTimeout(() => {
        if (state.voiceSessionActive) finishVoiceSession();
    }, 5000);
}

function clearSilenceSubmission() {
    if (state.silenceTimer) {
        window.clearTimeout(state.silenceTimer);
        state.silenceTimer = null;
    }
}

function submitVoiceTranscript() {
    state.isFinalizingVoice = false;
    state.isRecording = false;
    const transcript = `${state.voiceTranscript} ${state.interimTranscript}`.trim();
    state.voiceTranscript = '';
    state.interimTranscript = '';
    clearSilenceSubmission();
    stopMicrophoneVisualizer();
    resetVoiceCaptureControls();

    if (!transcript) {
        setAssistantStatus('Ready', 'ready');
        return;
    }

    const input = document.getElementById('chat-input');
    input.value = transcript;
    setAssistantStatus('Thinking', 'thinking');
    document.getElementById('chat-form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
    );
}

function resetVoiceCaptureControls() {
    const voiceBtn = document.getElementById('voice-input-btn');
    if (voiceBtn) voiceBtn.classList.remove('recording');
    const micButton = document.getElementById('voice-mic-btn');
    if (micButton) micButton.classList.remove('listening');
}

async function startMicrophoneVisualizer() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !AudioContext) return;

    try {
        state.micStream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            video: false
        });
        if (!state.voiceSessionActive) {
            state.micStream.getTracks().forEach(track => track.stop());
            state.micStream = null;
            return;
        }
        state.audioContext = new AudioContext();
        await state.audioContext.resume();
        state.audioAnalyser = state.audioContext.createAnalyser();
        state.audioAnalyser.fftSize = 256;
        state.audioSource = state.audioContext.createMediaStreamSource(state.micStream);
        state.audioSource.connect(state.audioAnalyser);

        const samples = new Uint8Array(state.audioAnalyser.fftSize);
        const dashboard = document.getElementById('voice-dashboard');
        const updateLevel = () => {
            if (!state.audioAnalyser || !dashboard) return;
            state.audioAnalyser.getByteTimeDomainData(samples);
            let sum = 0;
            for (const sample of samples) {
                const normalized = (sample - 128) / 128;
                sum += normalized * normalized;
            }

            const volume = Math.sqrt(sum / samples.length);
            const level = Math.min(1, Math.max(0, (volume - 0.015) * 9));
            dashboard.style.setProperty('--mic-level', level.toFixed(3));
            dashboard.style.setProperty('--wave-scale', (0.12 + level * 0.88).toFixed(3));
            dashboard.style.setProperty('--core-scale', (1 + level * 0.11).toFixed(3));
            dashboard.dataset.voiceActive = volume > 0.035 ? 'true' : 'false';
            state.visualizerFrame = window.requestAnimationFrame(updateLevel);
        };
        updateLevel();
    } catch (error) {
        stopMicrophoneVisualizer();
        console.warn('Microphone level visualization unavailable:', error.message);
    }
}

function stopMicrophoneVisualizer() {
    if (state.visualizerFrame) {
        window.cancelAnimationFrame(state.visualizerFrame);
        state.visualizerFrame = 0;
    }
    if (state.audioSource) {
        state.audioSource.disconnect();
        state.audioSource = null;
    }
    state.audioAnalyser = null;
    if (state.micStream) {
        state.micStream.getTracks().forEach(track => track.stop());
        state.micStream = null;
    }
    if (state.audioContext) {
        const audioContext = state.audioContext;
        state.audioContext = null;
        audioContext.close().catch(error => console.warn('Audio visualizer cleanup failed:', error.message));
    }
    const dashboard = document.getElementById('voice-dashboard');
    if (dashboard) {
        dashboard.dataset.voiceActive = 'false';
        dashboard.style.removeProperty('--mic-level');
        dashboard.style.removeProperty('--wave-scale');
        dashboard.style.removeProperty('--core-scale');
    }
}

function initSpeechOutput() {
    const ttsBtn = document.getElementById('tts-toggle-btn');
    const savedTts = localStorage.getItem('jarvis-tts');
    state.ttsEnabled = savedTts === null || savedTts === 'true';
    updateSpeechToggle();
    if (!ttsBtn) return;

    ttsBtn.addEventListener('click', () => {
        state.ttsEnabled = !state.ttsEnabled;
        localStorage.setItem('jarvis-tts', String(state.ttsEnabled));
        updateSpeechToggle();
        if (!state.ttsEnabled && 'speechSynthesis' in window) {
            state.speechRequestId++;
            window.speechSynthesis.cancel();
            setAssistantStatus('Ready', 'ready');
        }
    });
}

function updateSpeechToggle() {
    const button = document.getElementById('tts-toggle-btn');
    if (!button) return;
    button.classList.toggle('active', state.ttsEnabled);
    button.title = state.ttsEnabled ? 'Voice replies on' : 'Voice replies off';
    button.setAttribute('aria-label', state.ttsEnabled ? 'Turn voice replies off' : 'Turn voice replies on');
}

function speakText(text) {
    if (!state.ttsEnabled) return false;
    if (!('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) {
        showSpeechFailure();
        return false;
    }

    const spokenText = String(text)
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/[*_#`~]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!spokenText) return false;

    const synth = window.speechSynthesis;
    const requestId = ++state.speechRequestId;
    synth.cancel();
    let started = false;

    const startSpeech = () => {
        if (started || requestId !== state.speechRequestId) return;
        started = true;

        const utterance = new SpeechSynthesisUtterance(spokenText);
        const voices = synth.getVoices();
        const preferredLanguage = navigator.language.toLowerCase();
        const preferredVoice = voices.find(voice => voice.lang.toLowerCase() === preferredLanguage)
            || voices.find(voice => voice.lang.toLowerCase().startsWith(preferredLanguage.split('-')[0]));
        if (preferredVoice) utterance.voice = preferredVoice;
        utterance.rate = 1;
        utterance.onstart = () => {
            if (requestId === state.speechRequestId) setAssistantStatus('Speaking', 'speaking');
        };
        utterance.onend = () => {
            if (requestId === state.speechRequestId) setAssistantStatus('Ready', 'ready');
        };
        utterance.onerror = event => {
            if (requestId !== state.speechRequestId || event.error === 'canceled' || event.error === 'interrupted') return;
            showSpeechFailure();
        };

        synth.resume();
        synth.speak(utterance);
    };

    setAssistantStatus('Speaking', 'speaking');
    if (synth.getVoices().length > 0) {
        startSpeech();
    } else {
        const onVoicesChanged = () => {
            if (synth.getVoices().length > 0) startSpeech();
        };
        synth.addEventListener('voiceschanged', onVoicesChanged, { once: true });
        window.setTimeout(startSpeech, 1000);
    }
    return true;
}

function showSpeechFailure() {
    setAssistantStatus('Voice output unavailable', 'ready');
    const caption = document.getElementById('orb-caption');
    if (caption) caption.textContent = 'Check browser and device audio settings';
}

// 5. Approvals Center
async function loadApprovals() {
    try {
        const res = await fetch('/api/approvals');
        const data = await res.json();
        if (!data.success) return;

        state.approvals = data.approvals;
        const count = state.approvals.length;

        // Badge update
        const badge = document.getElementById('badge-approvals-count');
        const banner = document.getElementById('quick-approval-banner');

        if (count > 0) {
            badge.style.display = 'inline-block';
            badge.textContent = count;
            banner.style.display = 'flex';
        } else {
            badge.style.display = 'none';
            banner.style.display = 'none';
        }

        renderApprovalsList();
    } catch (e) {
        console.error('Approvals fetch error', e);
    }
}

function renderApprovalsList() {
    const container = document.getElementById('approvals-list');
    if (!container) return;

    if (state.approvals.length === 0) {
        container.innerHTML = `
            <div class="card" style="text-align:center; padding:40px;">
                <h3>🛡️ All Clear</h3>
                <p style="color:var(--text-muted); margin-top:8px;">No pending actions requiring your authorization at this time.</p>
            </div>
        `;
        return;
    }

    container.innerHTML = state.approvals.map(appr => `
        <div class="approval-card" id="approval_${appr.id}">
            <div class="approval-card-top">
                <div>
                    <h3 style="margin-bottom:4px;">${escapeHtml(appr.description)}</h3>
                    <span style="font-size:12px; color:var(--text-muted);">Task: ${escapeHtml(appr.task_title || appr.task_id)}</span>
                </div>
                <span class="risk-badge ${appr.risk_level}">${appr.risk_level} Risk</span>
            </div>
            <div class="approval-details-box">${formatApprovalDetails(appr.details)}</div>
            <div class="approval-actions">
                <button class="btn btn-sm btn-secondary" onclick="rejectApproval('${appr.id}')">Reject Action</button>
                <button class="btn btn-sm btn-success" onclick="grantApproval('${appr.id}')">✓ Authorize & Execute</button>
            </div>
        </div>
    `).join('');
}

function formatApprovalDetails(details) {
    if (!details || typeof details !== 'object') return escapeHtml(String(details || 'Review the requested action.'));
    const formatValue = value => {
        if (Array.isArray(value)) return value.map(formatValue).join(', ');
        if (value && typeof value === 'object') {
            return Object.entries(value)
                .map(([key, nestedValue]) => `${escapeHtml(key.replace(/[_-]/g, ' '))}: ${formatValue(nestedValue)}`)
                .join('; ');
        }
        return escapeHtml(String(value));
    };

    return Object.entries(details).map(([key, value]) => `
        <div><strong>${escapeHtml(key.replace(/[_-]/g, ' '))}:</strong> ${formatValue(value)}</div>
    `).join('');
}

async function grantApproval(id) {
    try {
        const res = await fetch(`/api/approvals/${id}/approve`, { method: 'POST' });
        const data = await res.json();
        if (data.success) {
            showBannerNotification('Action authorized! Task resumed.');
            loadApprovals();
            loadTasks();
        } else {
            alert('Approval error: ' + data.error);
        }
    } catch (e) {
        alert('Network error: ' + e.message);
    }
}

async function rejectApproval(id) {
    const reason = prompt('Reason for rejecting this action:') || 'User rejected';
    try {
        const res = await fetch(`/api/approvals/${id}/reject`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reason })
        });
        const data = await res.json();
        if (data.success) {
            showBannerNotification('Action rejected. Task cancelled.');
            loadApprovals();
            loadTasks();
        }
    } catch (e) {
        alert('Network error: ' + e.message);
    }
}

// 6. Tasks Management
async function loadTasks() {
    try {
        const res = await fetch('/api/tasks');
        const data = await res.json();
        if (!data.success) return;

        state.tasks = data.tasks;
        renderTasksList();
    } catch (e) {
        console.error('Tasks fetch error', e);
    }
}

function renderTasksList() {
    const container = document.getElementById('tasks-list');
    if (!container) return;

    let filtered = state.tasks;
    if (state.filter !== 'all') {
        filtered = state.tasks.filter(t => t.status === state.filter);
    }

    if (filtered.length === 0) {
        container.innerHTML = `
            <div class="card" style="text-align:center; padding:30px;">
                <p style="color:var(--text-muted);">No tasks match the selected filter.</p>
            </div>
        `;
        return;
    }

    container.innerHTML = filtered.map(t => `
        <div class="card" style="cursor:pointer;" onclick="openTaskModal('${t.id}')">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                <h4 style="font-size:15px;">${escapeHtml(t.title)}</h4>
                <span class="status-badge ${t.status}">${t.status}</span>
            </div>
            <p style="font-size:13px; color:var(--text-secondary); margin-bottom:12px;">"${escapeHtml(t.prompt)}"</p>
            <div style="display:flex; justify-content:space-between; align-items:center; font-size:11.5px; color:var(--text-muted);">
                <span>Created: ${new Date(t.created_at).toLocaleString()}</span>
                <span>${t.plan && t.plan.steps ? t.plan.steps.length : 0} Steps</span>
            </div>
        </div>
    `).join('');
}

function setTaskFilter(filter) {
    state.filter = filter;
    document.querySelectorAll('.filter-pill').forEach(el => {
        el.classList.toggle('active', el.textContent.toLowerCase().includes(filter));
    });
    renderTasksList();
}

async function openTaskModal(taskId) {
    try {
        const res = await fetch(`/api/tasks/${taskId}`);
        const data = await res.json();
        if (!data.success) return;

        const task = data.task;
        document.getElementById('modal-task-title').textContent = task.title;

        document.getElementById('modal-task-body').innerHTML = `
            <div style="margin-bottom:16px;">
                <div style="display:flex; justify-content:space-between; margin-bottom:8px;">
                    <strong>Status:</strong>
                    <span class="status-badge ${task.status}">${task.status}</span>
                </div>
                <p><strong>Instruction:</strong> ${escapeHtml(task.prompt)}</p>
                ${task.result_summary ? `<p style="margin-top:8px;"><strong>Outcome:</strong> ${escapeHtml(task.result_summary)}</p>` : ''}
            </div>
            <h4 style="margin-bottom:10px;">Progress</h4>
            <div class="steps-stepper">
                ${task.steps.map(s => `
                    <div class="step-item ${s.status}">
                        <div>
                            <strong>Step ${s.step_order}: ${escapeHtml(s.description)}</strong>
                            ${s.error_message ? `<div style="color:var(--danger); font-size:12px; margin-top:4px;">${escapeHtml(s.error_message)}</div>` : ''}
                            ${s.result ? `<div style="color:var(--success); font-size:12px; margin-top:4px;">${escapeHtml(s.result.status || s.result.message || 'Verified')}</div>` : ''}
                        </div>
                    </div>
                `).join('')}
            </div>
        `;

        document.getElementById('task-modal').style.display = 'flex';
    } catch (e) {
        alert('Failed to load task details');
    }
}

// 7. Schedules & Calendar
async function loadSchedules() {
    try {
        const [schedRes, remRes] = await Promise.all([
            fetch('/api/schedules'),
            fetch('/api/calendar/reminders')
        ]);

        const schedData = await schedRes.json();
        const remData = await remRes.json();

        // Render schedules
        const schedContainer = document.getElementById('schedules-list');
        if (schedData.schedules && schedData.schedules.length > 0) {
            schedContainer.innerHTML = schedData.schedules.map(s => `
                <div class="step-item ${s.status}" style="justify-content:space-between;">
                    <div>
                        <strong>${escapeHtml(s.title)}</strong>
                        <div style="font-size:11.5px; color:var(--text-muted);">
                            Next Run: ${new Date(s.next_run_at).toLocaleString()} ${s.recurring ? '• (Recurring Daily)' : ''}
                        </div>
                    </div>
                    <div style="display:flex; gap:6px;">
                        <button class="btn btn-sm btn-secondary" onclick="toggleSchedule('${s.id}')">${s.status === 'active' ? 'Pause' : 'Resume'}</button>
                        <button class="btn btn-sm btn-danger" onclick="deleteSchedule('${s.id}')">✕</button>
                    </div>
                </div>
            `).join('');
        } else {
            schedContainer.innerHTML = '<p style="color:var(--text-muted);">No scheduled tasks active.</p>';
        }

        // Render reminders
        const remContainer = document.getElementById('reminders-list');
        if (remData.reminders && remData.reminders.length > 0) {
            remContainer.innerHTML = remData.reminders.map(r => `
                <div class="step-item completed" style="justify-content:space-between;">
                    <div>
                        <strong>${escapeHtml(r.title)}</strong>
                        <div style="font-size:11.5px; color:var(--text-muted);">Due: ${new Date(r.due_time).toLocaleString()}</div>
                    </div>
                    <span class="status-badge ${r.status}">${r.status}</span>
                </div>
            `).join('');
        } else {
            remContainer.innerHTML = '<p style="color:var(--text-muted);">No upcoming reminders.</p>';
        }
    } catch (e) {
        console.error('Schedule fetch error', e);
    }
}

async function handleCreateSchedule(e) {
    e.preventDefault();
    const title = document.getElementById('sched-title').value;
    const prompt = document.getElementById('sched-prompt').value;
    const timeVal = document.getElementById('sched-time').value;
    const recurring = document.getElementById('sched-recurring').checked;

    const nextRunAt = new Date(timeVal).toISOString();

    try {
        const res = await fetch('/api/schedules', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title, prompt, nextRunAt, recurring })
        });
        const data = await res.json();
        if (data.success) {
            closeModal('schedule-modal');
            loadSchedules();
            showBannerNotification('Scheduled task registered in SQLite.');
        }
    } catch (err) {
        alert('Failed to save schedule');
    }
}

async function toggleSchedule(id) {
    await fetch(`/api/schedules/${id}/toggle`, { method: 'PATCH' });
    loadSchedules();
}

async function deleteSchedule(id) {
    if (confirm('Delete this scheduled job?')) {
        await fetch(`/api/schedules/${id}`, { method: 'DELETE' });
        loadSchedules();
    }
}

// 8. Long-Term Memories
async function loadMemories() {
    try {
        const res = await fetch('/api/memories');
        const data = await res.json();
        if (!data.success) return;

        const container = document.getElementById('memories-grid');
        if (data.memories.length === 0) {
            container.innerHTML = '<p style="color:var(--text-muted);">No saved memories.</p>';
            return;
        }

        container.innerHTML = `
            <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(280px, 1fr)); gap:14px;">
                ${data.memories.map(m => `
                    <div class="card" style="padding:16px;">
                        <div style="display:flex; justify-content:space-between; margin-bottom:8px;">
                            <span class="status-badge configured">${m.category}</span>
                            <button class="btn-icon" style="padding:4px 8px; font-size:12px;" onclick="deleteMemory('${m.id}')">✕</button>
                        </div>
                        <strong style="font-size:13.5px; color:var(--accent-primary);">${escapeHtml(m.key)}</strong>
                        <p style="font-size:12.5px; margin-top:6px; color:var(--text-secondary); word-break:break-all;">${escapeHtml(m.value)}</p>
                    </div>
                `).join('')}
            </div>
        `;
    } catch (e) {
        console.error('Memories fetch error', e);
    }
}

async function handleSaveMemory(e) {
    e.preventDefault();
    const category = document.getElementById('mem-category').value;
    const key = document.getElementById('mem-key').value;
    const value = document.getElementById('mem-val').value;

    try {
        const res = await fetch('/api/memories', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ category, key, value })
        });
        const data = await res.json();
        if (data.success) {
            closeModal('memory-modal');
            loadMemories();
            showBannerNotification('Memory stored in SQLite.');
        }
    } catch (err) {
        alert('Failed to save memory');
    }
}

async function deleteMemory(id) {
    if (confirm('Delete this memory?')) {
        await fetch(`/api/memories/${id}`, { method: 'DELETE' });
        loadMemories();
    }
}

// 9. Integrations Hub
async function loadIntegrations() {
    try {
        const res = await fetch('/api/integrations');
        const data = await res.json();
        if (!data.success) return;

        const container = document.getElementById('integrations-grid');
        const icons = {
            gemini: '🧠',
            whatsapp: '📲',
            email: '✉️',
            browser: '🌐',
            computer: '💻',
            scheduler: '⏰'
        };

        container.innerHTML = data.integrations.map(integ => {
            const isNotConnected = integ.status === 'not_connected' || integ.status === 'disconnected';
            const statusLabel = isNotConnected ? 'Not Connected' : (integ.status === 'connected' ? 'Connected' : integ.status);
            const statusClass = isNotConnected ? 'not_connected' : integ.status;
            const canConnect = integ.id === 'email';
            const details = integ.id === 'whatsapp'
                ? 'Disabled: no verified WhatsApp message transport is installed.'
                : integ.id === 'email' && isNotConnected
                    ? 'Configure EMAIL_ENABLED, EMAIL_USER, and EMAIL_PASS in .env, then verify the connection.'
                    : integ.id === 'email'
                        ? `SMTP configured${integ.config.user ? ` for ${escapeHtml(integ.config.user)}` : ''}.`
                        : integ.id === 'gemini'
                            ? 'Uses the configured local Gemini endpoint.'
                            : 'Service status is available.';

            return `
            <div class="integration-card">
                <div class="integration-card-header">
                    <div class="integration-icon-name">
                        <span class="integration-icon">${icons[integ.id] || '🔌'}</span>
                        <div>
                            <h4>${escapeHtml(integ.display_name)}</h4>
                            <span style="font-size:11px; color:var(--text-muted);">${integ.category.toUpperCase()}</span>
                        </div>
                    </div>
                    <span class="status-badge ${statusClass}">${statusLabel}</span>
                </div>
                <div style="font-size:12px; color:var(--text-secondary); font-family:monospace; background:var(--bg-secondary); padding:10px; border-radius:6px; min-height:60px;">
                    <span style="color:var(--text-muted);">${details}</span>
                </div>
                <div style="display:flex; justify-content:space-between; align-items:center; margin-top:auto; gap:8px;">
                    <span style="font-size:11px; color:var(--text-muted);">${integ.last_checked ? 'Checked: ' + new Date(integ.last_checked).toLocaleTimeString() : ''}</span>
                    <div style="display:flex; gap:6px;">
                        ${canConnect && isNotConnected
                            ? `<button class="btn btn-sm btn-primary" onclick="openConnectModal('${integ.id}')">Verify Setup</button>`
                            : ''}
                        ${canConnect && !isNotConnected
                            ? `<button class="btn btn-sm btn-secondary" onclick="disconnectIntegration('${integ.id}')">Disconnect</button>`
                            : ''}
                        <button class="btn btn-sm btn-secondary" onclick="testIntegration('${integ.id}')">Test</button>
                    </div>
                </div>
            </div>
            `;
        }).join('');
    } catch (e) {
        console.error('Integrations fetch error', e);
    }
}

function openConnectModal(id) {
    document.getElementById('integ-modal-id').value = id;
    const titleEl = document.getElementById('integration-modal-title');
    const fieldsEl = document.getElementById('integration-modal-fields');

    if (id === 'whatsapp') {
        titleEl.textContent = 'Connect WhatsApp Integration';
        fieldsEl.innerHTML = `
            <p style="font-size:13px; color:var(--text-secondary); margin-bottom:14px;">
                WhatsApp remains disabled because no verified message transport is installed. No session or credentials will be stored.
            </p>
        `;
    } else if (id === 'email') {
        titleEl.textContent = 'Verify Email Configuration';
        fieldsEl.innerHTML = `
            <p style="font-size:13px; color:var(--text-secondary); margin-bottom:14px;">
                Configure these values in Jarvis .env, then restart Jarvis. Credentials are not sent from this form or stored in SQLite.
            </p>
            <code>EMAIL_ENABLED=true<br>EMAIL_SERVICE=gmail<br>EMAIL_USER=...<br>EMAIL_PASS=...</code>
        `;
    }

    document.getElementById('integration-modal').style.display = 'flex';
}

async function handleSaveIntegrationConnection(e) {
    e.preventDefault();
    const id = document.getElementById('integ-modal-id').value;

    try {
        const res = await fetch(`/api/integrations/${id}/connect`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({})
        });
        const data = await res.json();
        if (data.success) {
            closeModal('integration-modal');
            loadIntegrations();
            alert(data.result.message);
        } else {
            alert('Failed to connect: ' + data.error);
        }
    } catch (err) {
        alert('Connection error: ' + err.message);
    }
}

async function disconnectIntegration(id) {
    if (confirm(`Disconnect ${id.toUpperCase()} integration?`)) {
        try {
            const res = await fetch(`/api/integrations/${id}/disconnect`, { method: 'POST' });
            const data = await res.json();
            if (data.success) {
                loadIntegrations();
                alert(data.result.message);
            }
        } catch (err) {
            alert('Disconnect error: ' + err.message);
        }
    }
}

async function testIntegration(id) {
    try {
        const res = await fetch(`/api/integrations/${id}/test`, { method: 'POST' });
        const data = await res.json();
        if (data.success) {
            alert(`[${id.toUpperCase()}]: ${data.result.message}`);
            loadIntegrations();
            checkGeminiHealth();
        } else {
            alert(`Error testing integration: ${data.error}`);
        }
    } catch (err) {
        alert('Test connection failed: ' + err.message);
    }
}

// 10. Audit Activity Logs
async function loadActivityLogs() {
    try {
        const res = await fetch('/api/activity?limit=50');
        const data = await res.json();
        if (!data.success) return;

        const tbody = document.getElementById('activity-tbody');
        tbody.innerHTML = data.activity.map(a => `
            <tr>
                <td>${new Date(a.timestamp).toLocaleString()}</td>
                <td><strong>${escapeHtml(a.event_type.replace(/_/g, ' '))}</strong></td>
                <td><span class="status-badge ${a.level === 'warn' || a.level === 'error' ? 'error' : 'configured'}">${escapeHtml(a.level)}</span></td>
                <td>${escapeHtml((a.details && (a.details.title || a.details.summary || a.details.reason || a.details.message)) || 'Activity recorded.')}</td>
            </tr>
        `).join('');
    } catch (e) {
        console.error('Activity logs fetch error', e);
    }
}

// 11. Health & Utilities
async function checkGeminiHealth() {
    try {
        const res = await fetch('/api/health');
        const data = await res.json();
        const pill = document.getElementById('gemini-status-pill');

        if (data.gemini && data.gemini.connected) {
            pill.className = 'gemini-status-pill connected';
            pill.querySelector('.status-label').textContent = 'Online';
            pill.title = 'Assistant service is connected';
        } else {
            pill.className = 'gemini-status-pill error';
            pill.querySelector('.status-label').textContent = 'Offline';
            pill.title = 'Assistant service is not connected';
        }
    } catch (e) {
        const pill = document.getElementById('gemini-status-pill');
        pill.className = 'gemini-status-pill error';
    }
}

function loadInitialData() {
    checkGeminiHealth();
    loadApprovals();
}

function applySuggestion(text) {
    const input = document.getElementById('chat-input');
    input.value = text;
    document.getElementById('chat-form').dispatchEvent(new Event('submit'));
}

function showBannerNotification(text) {
    const notification = document.createElement('div');
    notification.className = 'jarvis-toast';
    notification.setAttribute('role', 'status');
    notification.textContent = text;
    document.body.appendChild(notification);
    window.setTimeout(() => notification.remove(), 5000);
}

function initTheme() {
    const saved = localStorage.getItem('jarvis-theme') || 'dark';
    document.documentElement.setAttribute('data-theme', saved);
    document.getElementById('theme-toggle-btn').addEventListener('click', () => {
        const current = document.documentElement.getAttribute('data-theme');
        const next = current === 'dark' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', next);
        localStorage.setItem('jarvis-theme', next);
    });
}

function openCreateScheduleModal() {
    // Default to tomorrow 10 AM
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(10, 0, 0, 0);
    // Format YYYY-MM-DDTHH:MM
    const localIso = new Date(tomorrow.getTime() - (tomorrow.getTimezoneOffset() * 60000)).toISOString().slice(0, 16);
    document.getElementById('sched-time').value = localIso;
    document.getElementById('schedule-modal').style.display = 'flex';
}

function openCreateReminderModal() {
    openCreateScheduleModal();
}

function openAddMemoryModal() {
    document.getElementById('memory-modal').style.display = 'flex';
}

function closeModal(id) {
    document.getElementById(id).style.display = 'none';
}

function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function formatMarkdown(text) {
    if (!text) return '';
    let parsed = escapeHtml(text);
    parsed = parsed.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
    parsed = parsed.replace(/\*(.*?)\*/g, '<em>$1</em>');
    parsed = parsed.replace(/`([^`]+)`/g, '<code style="background:var(--bg-secondary); padding:2px 6px; border-radius:4px; font-family:monospace;">$1</code>');
    parsed = parsed.replace(/\n/g, '<br>');
    return parsed;
}
