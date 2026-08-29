// WorkPilot AI Desktop — Unified Workspace-Centric Application
// Workspace-first desktop hub for DocOps, MeetOps, ActionOps & Live Audio Capture

const { invoke } = window.__TAURI__?.core || { invoke: async () => ({}) };

const app = document.getElementById('app');

const BACKEND_URL = window.location.hostname === 'localhost' ? 'http://localhost:8000' : 'http://127.0.0.1:8000';

let state = {
  workspaces: [],
  activeWorkspaceId: localStorage.getItem('wpai_active_workspace') || null,
  activeWorkspaceDetail: null,
  view: 'dashboard', // dashboard, docops, meetops, actionops
  
  // Audio & Hardware
  audioDevices: [],
  selectedAudioDevice: '',
  sessionStatus: { status: 'idle', chunks_sent: 0 },
  
  // UI & Modals
  showWorkspaceDropdown: false,
  showCreateWorkspaceModal: false,
  showSettingsModal: false,
  backendOnline: false,
  loading: false,
  error: null,
  successMsg: null,

  // Feature specific
  ragQuery: '',
  ragResults: null,
  ragLoading: false,

  // Global Settings
  globalSettings: null,
};

// ── Theme Management ──────────────────────────────────────────────────────
let currentTheme = localStorage.getItem('workpilot_theme') ||
  (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

function applyTheme(theme) {
  currentTheme = theme;
  localStorage.setItem('workpilot_theme', theme);
  const root = document.documentElement;
  if (theme === 'dark') {
    root.classList.add('dark');
    root.classList.remove('light');
    root.setAttribute('data-theme', 'dark');
  } else {
    root.classList.add('light');
    root.classList.remove('dark');
    root.setAttribute('data-theme', 'light');
  }
}

function toggleTheme() {
  const nextTheme = currentTheme === 'dark' ? 'light' : 'dark';
  applyTheme(nextTheme);
  render();
}

// ── Backend API & Health ─────────────────────────────────────────────────

async function checkBackendHealth() {
  try {
    const res = await fetch(`${BACKEND_URL}/api/health`, { signal: AbortSignal.timeout(3000) });
    const wasOffline = !state.backendOnline;
    state.backendOnline = res.ok;
    if (wasOffline !== !res.ok) render();
  } catch {
    if (state.backendOnline) {
      state.backendOnline = false;
      render();
    }
  }
}

// Poll backend health
checkBackendHealth();
setInterval(checkBackendHealth, 10000);

async function apiFetch(endpoint, options = {}) {
  try {
    const res = await fetch(`${BACKEND_URL}${endpoint}`, {
      headers: { 'Content-Type': 'application/json', ...options.headers },
      ...options,
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || `Request failed with status ${res.status}`);
    }
    return await res.json();
  } catch (err) {
    console.error(`API Error [${endpoint}]:`, err);
    throw err;
  }
}

// ── Data Fetching ───────────────────────────────────────────────────────

async function loadWorkspaces() {
  if (state.activeWorkspaceId === 'default_ws' || (state.activeWorkspaceId && !state.activeWorkspaceId.includes('-'))) {
    localStorage.removeItem('wpai_active_workspace');
    state.activeWorkspaceId = null;
  }

  let backendWs = [];
  try {
    backendWs = await apiFetch('/api/workspaces') || [];
  } catch (e) {
    console.warn('Backend workspace fetch failed:', e);
  }

  const localWs = JSON.parse(localStorage.getItem('wpai_local_workspaces') || '[]');
  const map = new Map();
  backendWs.forEach(w => map.set(w.id, w));
  localWs.forEach(w => {
    if (!map.has(w.id)) map.set(w.id, w);
  });
  state.workspaces = Array.from(map.values());

  if (state.workspaces.length === 0) {
    await createWorkspace('General Workspace', 'Default workspace for documents, notes, and meeting logs');
    return;
  }

  const exists = state.workspaces.some(w => w.id === state.activeWorkspaceId);
  if (!exists || !state.activeWorkspaceId) {
    selectWorkspace(state.workspaces[0].id);
    return;
  }
  
  if (state.activeWorkspaceId) {
    await loadWorkspaceDetail(state.activeWorkspaceId);
  }
  render();
}

async function loadWorkspaceDetail(workspaceId) {
  if (!workspaceId) return;
  try {
    state.loading = true;
    state.error = null;
    let detail;
    try {
      detail = await apiFetch(`/api/workspaces/${workspaceId}`);
    } catch (apiErr) {
      const validWs = state.workspaces.find(w => w.id === workspaceId);
      if (!validWs) {
        localStorage.removeItem('wpai_active_workspace');
        if (state.workspaces.length > 0) {
          selectWorkspace(state.workspaces[0].id);
          return;
        }
      }
      detail = validWs || {
        id: workspaceId,
        name: 'General Workspace',
        description: '',
        document_count: 0,
        meeting_count: 0,
        sources: [],
        tasks: [],
        decisions: [],
        risk_flags: [],
      };
    }
    state.activeWorkspaceDetail = detail;
  } catch (e) {
    console.error('Could not load workspace detail:', e);
  } finally {
    state.loading = false;
    render();
  }
}

function selectWorkspace(workspaceId) {
  state.activeWorkspaceId = workspaceId;
  localStorage.setItem('wpai_active_workspace', workspaceId);
  state.showWorkspaceDropdown = false;
  state.error = null;
  loadWorkspaceDetail(workspaceId);
}

async function createWorkspace(name, description) {
  if (!name.trim()) return;
  try {
    state.loading = true;
    let newWs;
    try {
      newWs = await apiFetch('/api/workspaces', {
        method: 'POST',
        body: JSON.stringify({ name, description }),
      });
    } catch (apiErr) {
      // Local workspace creation fallback with valid UUID
      newWs = {
        id: crypto.randomUUID(),
        name,
        description: description || '',
        created_at: new Date().toISOString(),
        document_count: 0,
        meeting_count: 0,
        sources: [],
        tasks: [],
        decisions: [],
        risk_flags: [],
      };
      const localWs = JSON.parse(localStorage.getItem('wpai_local_workspaces') || '[]');
      localWs.push(newWs);
      localStorage.setItem('wpai_local_workspaces', JSON.stringify(localWs));
    }

    state.showCreateWorkspaceModal = false;
    state.error = null;
    state.workspaces.push(newWs);
    selectWorkspace(newWs.id);
  } catch (e) {
    state.error = `Failed to create workspace: ${e.message}`;
  } finally {
    state.loading = false;
    render();
  }
}

async function loadGlobalSettings() {
  try {
    const settings = await apiFetch('/api/settings');
    state.globalSettings = settings;
  } catch (e) {
    state.globalSettings = null;
  }
}

async function saveGlobalSettings(openaiKey, hfToken) {
  try {
    await apiFetch('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        openai_api_key: openaiKey || undefined,
        hf_token: hfToken || undefined,
      }),
    });
    state.successMsg = 'Settings saved successfully!';
    await loadGlobalSettings();
    setTimeout(() => { state.successMsg = null; render(); }, 3000);
  } catch (e) {
    state.error = `Failed to save settings: ${e.message}`;
  }
  render();
}

// ── Audio & Session Controls ──────────────────────────────────────────────

let livePollingInterval = null;

function startStatusPolling() {
  if (livePollingInterval) clearInterval(livePollingInterval);
  livePollingInterval = setInterval(async () => {
    try {
      const status = await invoke('get_session_status');
      if (status) {
        const prevChunks = state.sessionStatus?.chunks_sent || 0;
        state.sessionStatus = status;
        if (status.chunks_sent !== prevChunks || status.status !== state.sessionStatus?.status) {
          render();
        }
      }
    } catch (e) {
      console.error('Session status poll error:', e);
    }
  }, 1000);
}

function stopStatusPolling() {
  if (livePollingInterval) {
    clearInterval(livePollingInterval);
    livePollingInterval = null;
  }
}

async function initAudioAndSession() {
  try {
    const devices = await invoke('list_audio_devices');
    if (Array.isArray(devices)) {
      state.audioDevices = devices;
      if (devices.length > 0) state.selectedAudioDevice = devices[0];
    }
  } catch (e) {
    state.audioDevices = ['Default System Microphone'];
    state.selectedAudioDevice = 'Default System Microphone';
  }

  try {
    state.sessionStatus = await invoke('get_session_status');
    if (state.sessionStatus?.status === 'listening') {
      startStatusPolling();
    }
  } catch (e) {
    state.sessionStatus = { status: 'idle', chunks_sent: 0 };
  }
}

async function startListening() {
  if (!state.activeWorkspaceId) {
    state.error = 'Please select an existing workspace or create a new workspace before recording.';
    openCreateWorkspaceModal();
    render();
    return;
  }
  try {
    const result = await invoke('start_listening', {
      workspaceId: state.activeWorkspaceId,
      title: `Live Session - ${new Date().toLocaleTimeString()}`,
    });
    state.sessionStatus = result;
    state.error = null;
    startStatusPolling();
  } catch (e) {
    state.error = String(e);
  }
  render();
}

async function stopListening() {
  stopStatusPolling();
  try {
    const result = await invoke('stop_listening');
    state.sessionStatus = { status: 'processing', chunks_sent: result?.chunks_sent || 0 };
    state.successMsg = '🎙 Session finalized! Processing transcription & extracting insights...';
    state.error = null;
    render();

    if (state.activeWorkspaceId) {
      let retries = 0;
      const initialMeetingCount = state.activeWorkspaceDetail?.meeting_count || 0;
      const pollMeetingResult = setInterval(async () => {
        retries++;
        await loadWorkspaceDetail(state.activeWorkspaceId);
        const currentMeetingCount = state.activeWorkspaceDetail?.meeting_count || 0;
        if (currentMeetingCount > initialMeetingCount || retries >= 15) {
          clearInterval(pollMeetingResult);
          state.sessionStatus = { status: 'idle', chunks_sent: 0 };
          state.successMsg = '✅ Meeting audio transcribed and indexed into workspace!';
          setTimeout(() => { state.successMsg = null; render(); }, 4000);
          render();
        }
      }, 2000);
    }
  } catch (e) {
    state.error = String(e);
    render();
  }
}

// ── Feature Operations (DocOps / MeetOps / ActionOps) ──────────────────────

async function handleDocumentUpload(file) {
  if (!file) return;
  if (!state.activeWorkspaceId) {
    state.error = 'Please select or create a workspace before uploading documents.';
    openCreateWorkspaceModal();
    render();
    return;
  }
  const formData = new FormData();
  formData.append('file', file);

  try {
    state.loading = true;
    state.error = null;
    const res = await fetch(`${BACKEND_URL}/api/documents/upload?workspace_id=${state.activeWorkspaceId}`, {
      method: 'POST',
      body: formData,
    });
    if (!res.ok) throw new Error('Document upload failed');
    state.successMsg = `Document "${file.name}" uploaded and parsed!`;
    await loadWorkspaceDetail(state.activeWorkspaceId);
    setTimeout(() => { state.successMsg = null; render(); }, 3000);
  } catch (e) {
    state.error = `Document Upload Error: ${e.message}`;
  } finally {
    state.loading = false;
    render();
  }
}

async function handleMeetingUpload(file) {
  if (!file) return;
  if (!state.activeWorkspaceId) {
    state.error = 'Please select or create a workspace before uploading meetings.';
    openCreateWorkspaceModal();
    render();
    return;
  }
  const formData = new FormData();
  formData.append('file', file);
  formData.append('title', file.name.replace(/\.[^/.]+$/, ''));

  try {
    state.loading = true;
    state.error = null;
    const res = await fetch(`${BACKEND_URL}/api/meetings/upload?workspace_id=${state.activeWorkspaceId}`, {
      method: 'POST',
      body: formData,
    });
    if (!res.ok) throw new Error('Meeting upload failed');
    state.successMsg = `Meeting recording "${file.name}" uploaded for transcription!`;
    await loadWorkspaceDetail(state.activeWorkspaceId);
    setTimeout(() => { state.successMsg = null; render(); }, 3000);
  } catch (e) {
    state.error = `Meeting Upload Error: ${e.message}`;
  } finally {
    state.loading = false;
    render();
  }
}

async function executeRagQuery() {
  if (!state.ragQuery.trim() || !state.activeWorkspaceId) return;
  try {
    state.ragLoading = true;
    const res = await apiFetch('/api/workspaces/query', {
      method: 'POST',
      body: JSON.stringify({
        workspace_id: state.activeWorkspaceId,
        query: state.ragQuery,
        top_k: 5,
      }),
    });
    state.ragResults = res;
  } catch (e) {
    state.error = `RAG Search Error: ${e.message}`;
  } finally {
    state.ragLoading = false;
    render();
  }
}

// ── Application Initialization ────────────────────────────────────────────

async function init() {
  applyTheme(currentTheme);
  await initAudioAndSession();
  await loadGlobalSettings();
  await loadWorkspaces();
}

// ── SVG Icons ─────────────────────────────────────────────────────────────

const sunIconSvg = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>`;
const moonIconSvg = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>`;
const gearIconSvg = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.38a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>`;
const folderIconSvg = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L8.6 3.3A2 2 0 0 0 6.9 2.5H4a2 2 0 0 0-2 2v13.5A2.5 2.5 0 0 0 4.5 20.5H20Z"/></svg>`;

// ── Render Views ──────────────────────────────────────────────────────────

function toggleWorkspaceDropdown() {
  state.showWorkspaceDropdown = !state.showWorkspaceDropdown;
  render();
}

function openCreateWorkspaceModal() {
  state.showWorkspaceDropdown = false;
  state.showCreateWorkspaceModal = true;
  render();
}

function closeCreateWorkspaceModal() {
  state.showCreateWorkspaceModal = false;
  render();
}

function openSettingsModal() {
  state.showSettingsModal = true;
  render();
}

function closeSettingsModal() {
  state.showSettingsModal = false;
  render();
}

function setView(viewName) {
  state.view = viewName;
  state.error = null;
  state.successMsg = null;
  render();
}

function renderHeader() {
  const logoSrc = currentTheme === 'dark' ? 'logo-w-dark.svg' : 'logo-w-light.svg';
  const activeWs = state.workspaces.find(w => w.id === state.activeWorkspaceId) || state.workspaces[0];

  return `
    <header class="app-header">
      <div class="brand-group">
        <img src="${logoSrc}" class="brand-logo" alt="WorkPilot AI Logo" />
        <span class="brand-title">WorkPilot AI</span>
        <span class="brand-tag">Desktop</span>

        <div class="workspace-selector-container" style="display:flex;align-items:center;gap:6px;">
          <button class="workspace-selector-btn" onclick="toggleWorkspaceDropdown()">
            ${folderIconSvg}
            <span>${activeWs ? activeWs.name : 'Select Workspace...'}</span>
            <span style="font-size:10px;opacity:0.6;">▼</span>
          </button>
          <button class="btn-primary" style="padding:4px 10px;font-size:12px;width:auto;" onclick="openCreateWorkspaceModal()">
            + New Workspace
          </button>

          ${state.showWorkspaceDropdown ? `
            <div class="workspace-dropdown-menu">
              ${state.workspaces.map(w => `
                <button class="dropdown-item ${w.id === state.activeWorkspaceId ? 'active' : ''}" onclick="selectWorkspace('${w.id}')">
                  <span>${w.name}</span>
                  <span style="font-size:11px;color:var(--text-muted);">${w.source_count || 0} items</span>
                </button>
              `).join('')}
              <button class="dropdown-item dropdown-item-create" onclick="openCreateWorkspaceModal()">
                + Create Workspace
              </button>
            </div>
          ` : ''}
        </div>
      </div>

      <div style="display:flex;align-items:center;gap:10px;">
        <button class="theme-toggle-btn" onclick="openSettingsModal()" title="Global Settings & API Keys">
          ${gearIconSvg}
        </button>
        <button class="theme-toggle-btn" onclick="toggleTheme()" title="Switch Theme">
          ${currentTheme === 'dark' ? sunIconSvg : moonIconSvg}
        </button>
      </div>
    </header>

    <nav class="app-tab-nav">
      <button class="tab-btn ${state.view === 'dashboard' ? 'active' : ''}" onclick="setView('dashboard')">
        📊 Overview
      </button>
      <button class="tab-btn ${state.view === 'docops' ? 'active' : ''}" onclick="setView('docops')">
        📄 DocOps
      </button>
      <button class="tab-btn ${state.view === 'meetops' ? 'active' : ''}" onclick="setView('meetops')">
        🎙 MeetOps
      </button>
      <button class="tab-btn ${state.view === 'actionops' ? 'active' : ''}" onclick="setView('actionops')">
        ⚡ ActionOps
      </button>
    </nav>
  `;
}

function renderWorkspaceOnboarding() {
  const logoSrc = currentTheme === 'dark' ? 'logo-w-dark.svg' : 'logo-w-light.svg';
  return `
    <div class="container" style="max-width:600px;text-align:center;padding-top:60px;">
      <img src="${logoSrc}" style="width:64px;height:64px;margin:0 auto 16px auto;display:block;" alt="WorkPilot AI" />
      <h1 style="font-size:2rem;margin-bottom:8px;">Welcome to WorkPilot AI</h1>
      <p style="color:var(--text-secondary);margin-bottom:28px;">Privacy-first, local agentic work platform. Create a workspace to organize your documents, meeting notes, and AI actions.</p>

      <div class="app-card" style="padding:28px;text-align:left;">
        <h3 style="font-size:1.2rem;margin-bottom:12px;">Create your first Workspace</h3>
        <div class="form-group">
          <label>Workspace Name</label>
          <input id="onboard-ws-name" type="text" placeholder="e.g. Q3 Product Launch" />
        </div>
        <div class="form-group">
          <label>Description (Optional)</label>
          <input id="onboard-ws-desc" type="text" placeholder="e.g. Client meetings, specs, and action items" />
        </div>
        <button class="btn-primary" onclick="
          const name = document.getElementById('onboard-ws-name').value;
          const desc = document.getElementById('onboard-ws-desc').value;
          createWorkspace(name, desc);
        ">Create Workspace</button>
      </div>
    </div>
  `;
}

function renderDashboard() {
  const isListening = state.sessionStatus?.status === 'listening';
  const isProcessing = state.sessionStatus?.status === 'processing';
  const logoSrc = currentTheme === 'dark' ? 'logo-w-dark.svg' : 'logo-w-light.svg';

  return `
    <div class="container">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;">
        <div>
          <h1 style="font-size:1.8rem;">${detail?.name || 'Workspace Dashboard'}</h1>
          <p style="color:var(--text-secondary);font-size:12px;">${detail?.description || 'Active workspace overview and quick actions'}</p>
        </div>
        <div style="display:flex;gap:10px;">
          <button class="btn-secondary" onclick="state.view = 'docops'; render();">+ Upload Document</button>
          <button class="btn-secondary" onclick="state.view = 'meetops'; render();">+ Upload Meeting</button>
        </div>
      </div>

      <!-- Quick Metrics Grid -->
      <div class="grid-4" style="margin-bottom:24px;">
        <div class="stat-card">
          <span class="stat-label">Total Documents</span>
          <span class="stat-value">${detail?.document_count || 0}</span>
        </div>
        <div class="stat-card">
          <span class="stat-label">Meetings</span>
          <span class="stat-value">${detail?.meeting_count || 0}</span>
        </div>
        <div class="stat-card">
          <span class="stat-label">Pending Tasks</span>
          <span class="stat-value">${detail?.tasks?.length || 0}</span>
        </div>
        <div class="stat-card">
          <span class="stat-label">Risk Flags</span>
          <span class="stat-value" style="color:${(detail?.risk_flags?.length || 0) > 0 ? 'var(--accent-red)' : 'var(--text-primary)'};">${detail?.risk_flags?.length || 0}</span>
        </div>
      </div>

      <!-- Live Audio Recording Widget -->
      <div class="app-card ${isListening ? 'status-active' : ''}" style="margin-bottom:24px;">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <div style="display:flex;align-items:center;gap:12px;">
            <span class="status-indicator-dot"></span>
            <div>
              <h3 style="font-size:1.1rem;">${isListening ? 'Live Audio Recording Active' : isProcessing ? 'Processing Meeting Audio' : 'Live Meeting Capture'}</h3>
              <span style="font-size:12px;color:var(--text-muted);">
                ${isListening ? `${state.sessionStatus?.chunks_sent || 0} audio chunk(s) streamed` : isProcessing ? 'Transcribing & indexing meeting insights...' : 'Capture system & microphone audio into this workspace'}
              </span>
            </div>
          </div>
          <div>
            ${isListening
              ? `<button class="btn-danger" style="width:auto;padding:8px 18px;" onclick="stopListening()">Stop Recording</button>`
              : isProcessing
              ? `<button class="btn-secondary" style="width:auto;padding:8px 18px;opacity:0.7;" disabled>⏳ Transcribing...</button>`
              : !state.activeWorkspaceId
              ? `<button class="btn-primary" style="width:auto;padding:8px 18px;" onclick="openCreateWorkspaceModal()">+ Select or Create Workspace</button>`
              : `<button class="btn-primary" style="width:auto;padding:8px 18px;" onclick="startListening()">Start Live Recording</button>`}
          </div>
        </div>
      </div>

      <!-- Recent Sources Feed -->
      <div class="app-card">
        <h3 style="font-size:1.2rem;margin-bottom:14px;">Workspace Files & Sources</h3>
        ${!detail?.sources || detail.sources.length === 0 ? `
          <p style="color:var(--text-muted);font-size:13px;text-align:center;padding:20px;">No documents or meeting recordings added to this workspace yet.</p>
        ` : `
          <div style="display:flex;flex-direction:column;gap:10px;">
            ${detail.sources.map(s => `
              <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px;background-color:var(--bg-secondary);border-radius:10px;">
                <div style="display:flex;align-items:center;gap:10px;">
                  <span>${s.source_type === 'document' ? '📄' : '🎙'}</span>
                  <div>
                    <div style="font-weight:600;font-size:13px;">${s.title || s.file_path}</div>
                    <div style="font-size:11px;color:var(--text-muted);">${s.source_type.toUpperCase()} · ${new Date(s.created_at).toLocaleDateString()}</div>
                  </div>
                </div>
                <span class="badge badge-emerald">${s.status || 'Parsed'}</span>
              </div>
            `).join('')}
          </div>
        `}
      </div>
    </div>
  `;
}

function renderDocOps() {
  const detail = state.activeWorkspaceDetail;
  const docs = detail?.sources?.filter(s => s.source_type === 'document') || [];

  return `
    <div class="container">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;">
        <div>
          <h1 style="font-size:1.8rem;">DocOps — Document Intelligence</h1>
          <p style="color:var(--text-secondary);font-size:12px;">Upload documents (PDF, DOCX, PPTX), extract entities, and run RAG search across workspace docs</p>
        </div>
      </div>

      <!-- RAG Semantic Search Bar -->
      <div class="app-card" style="margin-bottom:24px;">
        <h3 style="font-size:1.1rem;margin-bottom:10px;">Ask Workspace Intelligence</h3>
        <div class="search-bar-group">
          <input id="rag-query-input" class="search-input" type="text" placeholder="e.g. What are the key contract deadlines and deliverables mentioned?" value="${state.ragQuery}" oninput="state.ragQuery = this.value;" />
          <button class="btn-primary" style="width:auto;" onclick="executeRagQuery()">Ask AI</button>
        </div>

        ${state.ragLoading ? `<div class="center"><div class="spinner"></div></div>` : ''}
        ${state.ragResults ? `
          <div style="margin-top:16px;padding:16px;background-color:var(--bg-secondary);border-radius:12px;">
            <h4 style="font-size:1rem;margin-bottom:8px;">AI Synthesized Answer</h4>
            <p style="font-size:13px;line-height:1.6;color:var(--text-primary);white-space:pre-wrap;">${state.ragResults.answer || 'No specific answer found.'}</p>
          </div>
        ` : ''}
      </div>

      <div class="grid-2">
        <!-- File Dropzone -->
        <div class="app-card">
          <h3 style="font-size:1.1rem;margin-bottom:12px;">Upload New Document</h3>
          <div class="dropzone" onclick="document.getElementById('doc-file-input').click();">
            <span style="font-size:2rem;display:block;margin-bottom:8px;">📁</span>
            <span style="font-weight:600;display:block;margin-bottom:4px;">Click to select file or drag & drop</span>
            <span style="font-size:11px;color:var(--text-muted);">Supports PDF, DOCX, PPTX files</span>
            <input id="doc-file-input" type="file" accept=".pdf,.docx,.pptx" style="display:none;" onchange="
              if (this.files.length > 0) handleDocumentUpload(this.files[0]);
            " />
          </div>
        </div>

        <!-- Document List -->
        <div class="app-card">
          <h3 style="font-size:1.1rem;margin-bottom:12px;">Workspace Documents (${docs.length})</h3>
          ${docs.length === 0 ? `
            <p style="color:var(--text-muted);font-size:13px;text-align:center;padding:20px;">No documents in this workspace yet.</p>
          ` : `
            <div style="display:flex;flex-direction:column;gap:10px;max-height:300px;overflow-y:auto;">
              ${docs.map(d => `
                <div style="padding:10px 12px;background-color:var(--bg-secondary);border-radius:10px;">
                  <div style="font-weight:600;font-size:13px;">${d.title || d.file_path}</div>
                  <div style="font-size:11px;color:var(--text-muted);margin-top:2px;">Added ${new Date(d.created_at).toLocaleDateString()}</div>
                </div>
              `).join('')}
            </div>
          `}
        </div>
      </div>
    </div>
  `;
}

function renderMeetOps() {
  const detail = state.activeWorkspaceDetail;
  const meetings = detail?.sources?.filter(s => s.source_type === 'meeting') || [];

  return `
    <div class="container">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;">
        <div>
          <h1 style="font-size:1.8rem;">MeetOps — Meeting Operations</h1>
          <p style="color:var(--text-secondary);font-size:12px;">Ingest pre-recorded meeting audio or view live captured transcriptions and speaker diarization</p>
        </div>
      </div>

      <div class="grid-2" style="margin-bottom:24px;">
        <!-- Upload Audio -->
        <div class="app-card">
          <h3 style="font-size:1.1rem;margin-bottom:12px;">Upload Meeting Recording</h3>
          <div class="dropzone" onclick="document.getElementById('meeting-file-input').click();">
            <span style="font-size:2rem;display:block;margin-bottom:8px;">🎙</span>
            <span style="font-weight:600;display:block;margin-bottom:4px;">Upload audio file</span>
            <span style="font-size:11px;color:var(--text-muted);">Supports WAV, MP3, M4A, OGG, WebM</span>
            <input id="meeting-file-input" type="file" accept=".wav,.mp3,.m4a,.ogg,.webm" style="display:none;" onchange="
              if (this.files.length > 0) handleMeetingUpload(this.files[0]);
            " />
          </div>
        </div>

        <!-- Meeting Summary Stats -->
        <div class="app-card">
          <h3 style="font-size:1.1rem;margin-bottom:12px;">Meeting Highlights</h3>
          <div style="display:flex;flex-direction:column;gap:12px;">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <span style="font-size:13px;color:var(--text-secondary);">Processed Meetings:</span>
              <span style="font-weight:600;">${meetings.length}</span>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <span style="font-size:13px;color:var(--text-secondary);">Decisions Recorded:</span>
              <span style="font-weight:600;">${detail?.decisions?.length || 0}</span>
            </div>
          </div>
        </div>
      </div>

      <!-- Meetings List -->
      <div class="app-card">
        <h3 style="font-size:1.2rem;margin-bottom:14px;">Recorded Meetings</h3>
        ${meetings.length === 0 ? `
          <p style="color:var(--text-muted);font-size:13px;text-align:center;padding:20px;">No meeting recordings in this workspace yet.</p>
        ` : `
          <div style="display:flex;flex-direction:column;gap:10px;">
            ${meetings.map(m => `
              <div style="padding:12px 14px;background-color:var(--bg-secondary);border-radius:12px;display:flex;align-items:center;justify-content:space-between;">
                <div>
                  <div style="font-weight:600;font-size:13px;">${m.title || 'Meeting Session'}</div>
                  <div style="font-size:11px;color:var(--text-muted);">${new Date(m.created_at).toLocaleString()}</div>
                </div>
                <span class="badge badge-emerald">Transcribed</span>
              </div>
            `).join('')}
          </div>
        `}
      </div>
    </div>
  `;
}

function renderActionOps() {
  const detail = state.activeWorkspaceDetail;
  const tasks = detail?.tasks || [];
  const decisions = detail?.decisions || [];

  return `
    <div class="container">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;">
        <div>
          <h1 style="font-size:1.8rem;">ActionOps — Agentic Execution Hub</h1>
          <p style="color:var(--text-secondary);font-size:12px;">Human-in-the-loop task review, owner assignments, and 1-click integration dispatches</p>
        </div>
      </div>

      <div class="grid-2" style="margin-bottom:24px;">
        <!-- Extracted Tasks -->
        <div class="app-card">
          <h3 style="font-size:1.2rem;margin-bottom:14px;">Action Tasks (${tasks.length})</h3>
          ${tasks.length === 0 ? `
            <p style="color:var(--text-muted);font-size:13px;text-align:center;padding:20px;">No action tasks extracted yet.</p>
          ` : `
            <div style="display:flex;flex-direction:column;gap:10px;max-height:400px;overflow-y:auto;">
              ${tasks.map(t => `
                <div style="padding:12px;background-color:var(--bg-secondary);border-radius:12px;display:flex;flex-direction:column;gap:6px;">
                  <div style="display:flex;justify-content:space-between;align-items:flex-start;">
                    <span style="font-weight:600;font-size:13px;color:var(--text-primary);">${t.description}</span>
                    <span class="badge ${t.status === 'completed' ? 'badge-emerald' : 'badge-amber'}">${t.status}</span>
                  </div>
                  <div style="font-size:11px;color:var(--text-muted);">
                    Assignee: ${t.owner || 'Unassigned'} · Due: ${t.due_date || 'N/A'}
                  </div>
                </div>
              `).join('')}
            </div>
          `}
        </div>

        <!-- Binding Decisions -->
        <div class="app-card">
          <h3 style="font-size:1.2rem;margin-bottom:14px;">Binding Decisions (${decisions.length})</h3>
          ${decisions.length === 0 ? `
            <p style="color:var(--text-muted);font-size:13px;text-align:center;padding:20px;">No binding decisions logged yet.</p>
          ` : `
            <div style="display:flex;flex-direction:column;gap:10px;max-height:400px;overflow-y:auto;">
              ${decisions.map(d => `
                <div style="padding:12px;background-color:var(--bg-secondary);border-radius:12px;">
                  <div style="font-weight:600;font-size:13px;color:var(--text-primary);">${d.decision}</div>
                  <div style="font-size:11px;color:var(--text-muted);margin-top:4px;">Logged on ${new Date(d.created_at).toLocaleDateString()}</div>
                </div>
              `).join('')}
            </div>
          `}
        </div>
      </div>
    </div>
  `;
}

function renderCreateWorkspaceModal() {
  if (!state.showCreateWorkspaceModal) return '';
  return `
    <div class="modal-backdrop">
      <div class="modal-card">
        <div class="modal-header">
          <h3 class="modal-title">Create New Workspace</h3>
          <button class="close-btn" onclick="state.showCreateWorkspaceModal = false; render();">✕</button>
        </div>
        <div class="form-group">
          <label>Workspace Name</label>
          <input id="modal-ws-name" type="text" placeholder="e.g. Marketing Campaign 2026" />
        </div>
        <div class="form-group">
          <label>Description</label>
          <input id="modal-ws-desc" type="text" placeholder="Brief context about this project" />
        </div>
        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:10px;">
          <button class="btn-secondary" onclick="state.showCreateWorkspaceModal = false; render();">Cancel</button>
          <button class="btn-primary" style="width:auto;padding:8px 20px;" onclick="
            const name = document.getElementById('modal-ws-name').value;
            const desc = document.getElementById('modal-ws-desc').value;
            createWorkspace(name, desc);
          ">Create</button>
        </div>
      </div>
    </div>
  `;
}

function renderSettingsModal() {
  if (!state.showSettingsModal) return '';
  const maskedKey = state.globalSettings?.api_keys?.openai_api_key || '';

  return `
    <div class="modal-backdrop">
      <div class="modal-card" style="max-width:560px;">
        <div class="modal-header">
          <h3 class="modal-title">Global Settings & API Keys</h3>
          <button class="close-btn" onclick="state.showSettingsModal = false; render();">✕</button>
        </div>

        <div class="form-group">
          <label>OpenAI API Key (GPT-4o / Embeddings)</label>
          <input id="setting-openai-key" type="password" placeholder="${maskedKey ? 'Current Key Configured (enter to replace)' : 'sk-proj-...'}" />
          <span style="font-size:11px;color:var(--text-muted);display:block;margin-top:4px;">Used locally for document RAG Q&A, ASR transcription & ActionOps.</span>
        </div>

        <div class="form-group">
          <label>HuggingFace Access Token (Pyannote Diarization)</label>
          <input id="setting-hf-token" type="password" placeholder="hf_..." />
        </div>

        <div class="form-group">
          <label>Audio Input Device</label>
          <select id="setting-audio-device" class="form-select">
            ${state.audioDevices.map(d => `<option value="${d}" ${d === state.selectedAudioDevice ? 'selected' : ''}>${d}</option>`).join('')}
          </select>
        </div>

        ${state.globalSettings?.storage ? `
          <div style="padding:12px;background-color:var(--bg-secondary);border-radius:12px;font-size:12px;">
            <div style="font-weight:600;margin-bottom:4px;">Local Storage Usage</div>
            <div style="color:var(--text-secondary);">${state.globalSettings.storage.size_mb || 0} MB used in local SQLite database</div>
          </div>
        ` : ''}

        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:10px;">
          <button class="btn-secondary" onclick="closeSettingsModal()">Close</button>
          <button class="btn-primary" style="width:auto;padding:8px 20px;" onclick="
            const key = document.getElementById('setting-openai-key').value;
            const hf = document.getElementById('setting-hf-token').value;
            saveGlobalSettings(key, hf);
          ">Save Settings</button>
        </div>
      </div>
    </div>
  `;
}

// ── Main Render Pipeline ──────────────────────────────────────────────────

function render() {
  app.innerHTML = `
    ${renderHeader()}
    ${state.error ? `
      <div class="container" style="padding-bottom:0;">
        <div class="error" style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
          <span>${state.error}</span>
          ${state.error.toLowerCase().includes('workspace') ? `
            <button class="btn-primary" style="width:auto;padding:4px 12px;font-size:12px;white-space:nowrap;" onclick="openCreateWorkspaceModal()">+ Create Workspace</button>
          ` : ''}
        </div>
      </div>
    ` : ''}
    ${state.successMsg ? `<div class="container" style="padding-bottom:0;"><div class="success-message">${state.successMsg}</div></div>` : ''}

    <main style="flex:1;display:flex;flex-direction:column;">
      ${state.view === 'dashboard' ? renderDashboard() : ''}
      ${state.view === 'docops' ? renderDocOps() : ''}
      ${state.view === 'meetops' ? renderMeetOps() : ''}
      ${state.view === 'actionops' ? renderActionOps() : ''}
    </main>

    ${renderCreateWorkspaceModal()}
    ${renderSettingsModal()}

    <footer class="companion-footer">
      <span class="footer-version">WorkPilot AI Desktop v0.1.0</span>
      <span style="font-size:11px;color:${state.backendOnline ? 'var(--accent-emerald)' : 'var(--accent-red)'};font-weight:600;">
        ${state.backendOnline ? '● Engine Online' : '○ Engine Offline'}
      </span>
    </footer>
  `;
}

// Expose all action handlers to global window scope for inline event handlers
window.state = state;
window.render = render;
window.setView = setView;
window.selectWorkspace = selectWorkspace;
window.createWorkspace = createWorkspace;
window.toggleWorkspaceDropdown = toggleWorkspaceDropdown;
window.openCreateWorkspaceModal = openCreateWorkspaceModal;
window.closeCreateWorkspaceModal = closeCreateWorkspaceModal;
window.openSettingsModal = openSettingsModal;
window.closeSettingsModal = closeSettingsModal;
window.startListening = startListening;
window.stopListening = stopListening;
window.handleDocumentUpload = handleDocumentUpload;
window.handleMeetingUpload = handleMeetingUpload;
window.executeRagQuery = executeRagQuery;
window.saveGlobalSettings = saveGlobalSettings;
window.toggleTheme = toggleTheme;
window.openFeedback = openFeedback;

// Boot application
init();
