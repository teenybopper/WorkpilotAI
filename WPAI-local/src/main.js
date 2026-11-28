// WorkPilot AI Desktop — Unified Workspace-Centric Application
// Workspace-first desktop hub for DocOps, MeetOps, ActionOps & Live Audio Capture

const { invoke } = window.__TAURI__?.core || { invoke: async () => ({}) };

const app = document.getElementById('app');

const BACKEND_URL = window.location.hostname === 'localhost' ? 'http://localhost:8000' : 'http://127.0.0.1:8000';
const APP_VERSION = '1.3.0';

// Everything rendered via innerHTML that comes from users, files or the LLM must go through esc():
// the window exposes Tauri invoke, so injected markup would be code execution.
const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC_MAP[c]);

let state = {
  workspaces: [],
  activeWorkspaceId: null,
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
  showApiKeyPrompt: false,
  showPostRecordingPrompt: false,
  showMcpConnectModal: false,
  showInspectPayloadModal: false,
  selectedMcpTool: null,
  selectedActionPlan: null,
  backendOnline: false,
  loading: false,
  mcpLoading: false,
  error: null,
  successMsg: null,

  // Feature specific
  ragQuery: '',
  ragResults: null,
  ragLoading: false,
  caseSummary: null,
  caseSummaryLoading: false,
  extractingDocId: null,

  // ActionOps Planning & Governance
  actionPlans: [],
  actionPlansLoading: false,

  // Global Settings
  globalSettings: null,

  // MCP Integrations
  availableMcpTools: [],
  connectedMcpTools: [],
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
      ...options,
      headers: { 'Content-Type': 'application/json', ...options.headers },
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

function hasOpenAiKey() {
  const key = state.globalSettings?.api_keys?.openai_api_key;
  return Boolean(key && String(key).trim().length > 0);
}

// ── Data Fetching ───────────────────────────────────────────────────────

async function loadWorkspaces() {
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

  const exists = state.workspaces.some(w => w.id === state.activeWorkspaceId);
  if (!exists) {
    state.activeWorkspaceId = null;
  }

  if (state.activeWorkspaceId) {
    await loadWorkspaceDetail(state.activeWorkspaceId);
  } else {
    state.activeWorkspaceDetail = null;
  }
  render();
}

async function loadWorkspaceDetail(workspaceId) {
  if (!workspaceId) return;
  try {
    state.loading = true;
    let detail;
    try {
      detail = await apiFetch(`/api/workspaces/${workspaceId}`);
    } catch (apiErr) {
      const validWs = state.workspaces.find(w => w.id === workspaceId);
      if (!validWs) {
        localStorage.removeItem('wpai_active_workspace');
        state.activeWorkspaceId = null;
        state.activeWorkspaceDetail = null;
        render();
        return;
      }
      detail = validWs || {
        id: workspaceId,
        name: 'Workspace',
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
    await loadActionPlans(workspaceId);
  } catch (e) {
    console.error('Could not load workspace detail:', e);
  } finally {
    state.loading = false;
    render();
  }
}

function selectWorkspace(workspaceId) {
  state.activeWorkspaceId = workspaceId;
  state.showWorkspaceDropdown = false;
  state.error = null;
  state.caseSummary = null;
  loadWorkspaceDetail(workspaceId);
}

function goToWorkspaceLandingPage() {
  state.activeWorkspaceId = null;
  state.activeWorkspaceDetail = null;
  state.showWorkspaceDropdown = false;
  state.error = null;
  state.successMsg = null;
  render();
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
    state.error = null;
    await loadGlobalSettings();
    setTimeout(() => { state.successMsg = null; render(); }, 3000);
  } catch (e) {
    state.error = `Failed to save settings: ${e.message}`;
  }
  render();
}

// ── Cross-Source Case Summary ─────────────────────────────────────────────

async function generateCaseSummary() {
  if (!state.activeWorkspaceId) return;

  if (!hasOpenAiKey()) {
    state.error = 'OpenAI API Key not configured. Please add your OpenAI API Key in Settings to generate cross-source case summaries.';
    render();
    return;
  }

  try {
    state.caseSummaryLoading = true;
    state.error = null;
    const res = await apiFetch(`/api/workspaces/${state.activeWorkspaceId}/case-summary`);
    state.caseSummary = res;
    state.successMsg = 'Cross-source case summary synthesized successfully!';
    setTimeout(() => { state.successMsg = null; render(); }, 3000);
  } catch (e) {
    state.error = `Case Summary Error: ${e.message}`;
  } finally {
    state.caseSummaryLoading = false;
    render();
  }
}

// ── MCP Integrations Hub ──────────────────────────────────────────────────

async function loadMcpIntegrations() {
  try {
    const [available, connected] = await Promise.all([
      apiFetch('/api/integrations/available-tools').catch(() => []),
      apiFetch('/api/integrations/connected').catch(() => []),
    ]);
    state.availableMcpTools = Array.isArray(available) ? available : [];
    state.connectedMcpTools = Array.isArray(connected) ? connected : [];
  } catch (e) {
    console.warn('Failed to load MCP integrations:', e);
  }
  if (state.view === 'actionops') render();
}

function openMcpConnectModal(toolType) {
  const tool = state.availableMcpTools.find(t => t.tool_type === toolType) || {
    tool_type: toolType,
    display_name: toolType.toUpperCase(),
    description: '',
    config_fields: []
  };
  const existing = state.connectedMcpTools.find(t => t.tool_type === toolType);
  state.selectedMcpTool = { ...tool, existingConfig: existing?.config || {} };
  state.showMcpConnectModal = true;
  render();
}

function closeMcpConnectModal() {
  state.showMcpConnectModal = false;
  state.selectedMcpTool = null;
  render();
}

async function connectMcpTool(toolType, displayName, config, authConfig) {
  try {
    state.mcpLoading = true;
    await apiFetch('/api/integrations/connect', {
      method: 'POST',
      body: JSON.stringify({
        tool_type: toolType,
        display_name: displayName,
        config: config || {},
        auth_config: authConfig || undefined,
      }),
    });
    state.successMsg = `Successfully connected to ${displayName}!`;
    state.showMcpConnectModal = false;
    state.selectedMcpTool = null;
    await loadMcpIntegrations();
    setTimeout(() => { state.successMsg = null; render(); }, 3000);
  } catch (e) {
    state.error = `MCP Connection Failed: ${e.message}`;
  } finally {
    state.mcpLoading = false;
    render();
  }
}

async function disconnectMcpTool(toolId) {
  const toolName = state.connectedMcpTools.find(t => t.id === toolId)?.display_name;
  try {
    state.mcpLoading = true;
    await apiFetch(`/api/integrations/${toolId}`, { method: 'DELETE' });
    state.successMsg = `Disconnected ${toolName || 'tool'}.`;
    await loadMcpIntegrations();
    setTimeout(() => { state.successMsg = null; render(); }, 3000);
  } catch (e) {
    state.error = `Failed to disconnect: ${e.message}`;
  } finally {
    state.mcpLoading = false;
    render();
  }
}

// ── ActionOps 3-Stage Governance & Planning ───────────────────────────────

async function loadActionPlans(workspaceId = state.activeWorkspaceId) {
  if (!workspaceId) return;
  try {
    const plans = await apiFetch(`/api/actions?workspace_id=${workspaceId}`);
    state.actionPlans = Array.isArray(plans) ? plans : [];
  } catch (e) {
    state.actionPlans = [];
  }
}

async function generateActionPlans() {
  if (!state.activeWorkspaceId) return;

  if (!hasOpenAiKey()) {
    state.error = 'OpenAI API Key not found! Please configure your OpenAI API Key in Settings to plan agentic actions.';
    render();
    return;
  }

  try {
    state.actionPlansLoading = true;
    state.error = null;
    const plans = await apiFetch('/api/actions/plan', {
      method: 'POST',
      body: JSON.stringify({
        workspace_id: state.activeWorkspaceId,
        scope: 'all',
      }),
    });
    state.actionPlans = Array.isArray(plans) ? plans : [];
    state.successMsg = `Generated ${state.actionPlans.length} actionable plans from workspace evidence!`;
    setTimeout(() => { state.successMsg = null; render(); }, 3000);
  } catch (e) {
    state.error = `Action Planning Error: ${e.message}`;
  } finally {
    state.actionPlansLoading = false;
    render();
  }
}

function openInspectPayloadModal(actionId) {
  const plan = state.actionPlans.find(p => p.id === actionId);
  if (plan) {
    state.selectedActionPlan = plan;
    state.showInspectPayloadModal = true;
    render();
  }
}

function closeInspectPayloadModal() {
  state.showInspectPayloadModal = false;
  state.selectedActionPlan = null;
  render();
}

async function approveAndExecuteAction(actionId) {
  try {
    state.loading = true;
    // 1. Approve
    await apiFetch(`/api/actions/${actionId}/approve`, { method: 'POST' });
    // 2. Execute
    const execResult = await apiFetch(`/api/actions/${actionId}/execute`, { method: 'POST' });
    state.successMsg = `Action successfully executed via MCP! (${execResult.status || 'Done'})`;
    closeInspectPayloadModal();
    await loadActionPlans();
    setTimeout(() => { state.successMsg = null; render(); }, 4000);
  } catch (e) {
    state.error = `Action Execution Failed: ${e.message}`;
  } finally {
    state.loading = false;
    render();
  }
}

async function rejectAction(actionId, reason = 'Rejected by user') {
  try {
    state.loading = true;
    await apiFetch(`/api/actions/${actionId}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    state.successMsg = 'Action plan rejected.';
    closeInspectPayloadModal();
    await loadActionPlans();
    setTimeout(() => { state.successMsg = null; render(); }, 3000);
  } catch (e) {
    state.error = `Rejection Failed: ${e.message}`;
  } finally {
    state.loading = false;
    render();
  }
}

// ── Audio & Session Controls ──────────────────────────────────────────────

let livePollingInterval = null;

function startStatusPolling() {
  if (livePollingInterval) clearInterval(livePollingInterval);
  livePollingInterval = setInterval(async () => {
    try {
      const status = await invoke('get_session_status');
      if (status) {
        const prev = state.sessionStatus || {};
        state.sessionStatus = status;
        if (status.chunks_sent !== prev.chunks_sent || status.status !== prev.status) {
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
  const savedDev = localStorage.getItem('wpai_selected_audio_device');
  try {
    const devices = await invoke('list_audio_devices');
    if (Array.isArray(devices)) {
      state.audioDevices = devices;
      if (devices.length > 0) {
        const found = savedDev && devices.some(d => (typeof d === 'string' ? d : d.id) === savedDev);
        state.selectedAudioDevice = found ? savedDev : (devices[0].id || devices[0]);
      }
    }
  } catch (e) {
    state.audioDevices = [{ id: 'default', name: 'Default System Microphone', is_loopback: false }];
    state.selectedAudioDevice = 'default';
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

  if (!hasOpenAiKey()) {
    state.error = 'OpenAI API key is not configured. Audio will be captured & transcribed locally via Whisper, but AI Action extraction & summary require an OpenAI key.';
  } else {
    state.error = null;
  }

  try {
    const result = await invoke('start_listening', {
      workspaceId: state.activeWorkspaceId,
      title: `Live Session - ${new Date().toLocaleTimeString()}`,
    });
    state.sessionStatus = result;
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
    
    if (!hasOpenAiKey()) {
      state.error = 'OpenAI API Key not found! Audio recorded & transcribed, but please configure your OpenAI API Key in Settings to extract action items.';
      state.successMsg = null;
    } else {
      state.successMsg = '🎙 Session finalized! Processing transcription & extracting insights...';
      state.error = null;
    }
    state.showPostRecordingPrompt = true;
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
          if (hasOpenAiKey()) {
            state.successMsg = '✅ Meeting saved to workspace. Transcription & insights continue in the background.';
            setTimeout(() => { state.successMsg = null; render(); }, 4000);
          }
          render();
        }
      }, 2000);
    }
  } catch (e) {
    state.error = String(e);
    render();
  }
}

function closePostRecordingModal() {
  state.showPostRecordingPrompt = false;
  render();
}

async function handlePostRecordingFileUpload(file) {
  state.showPostRecordingPrompt = false;
  render();
  if (file) {
    await handleDocumentUpload(file);
  }
}

function closeApiKeyPromptModal() {
  state.showApiKeyPrompt = false;
  localStorage.setItem('wpai_has_seen_api_key_prompt', 'true');
  render();
}

async function saveApiKeyFromPrompt(key) {
  state.showApiKeyPrompt = false;
  localStorage.setItem('wpai_has_seen_api_key_prompt', 'true');
  if (key && key.trim()) {
    await saveGlobalSettings(key.trim(), undefined);
  } else {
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
  formData.append('workspace_id', state.activeWorkspaceId);

  try {
    state.loading = true;
    state.error = null;
    const res = await fetch(`${BACKEND_URL}/api/documents/upload`, {
      method: 'POST',
      body: formData,
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || `Upload failed with status ${res.status}`);
    }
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

async function extractDocumentEntities(sourceId) {
  try {
    state.extractingDocId = sourceId;
    state.error = null;
    const res = await apiFetch('/api/documents/extract', {
      method: 'POST',
      body: JSON.stringify({ source_id: sourceId }),
    });
    state.successMsg = `Docling Extraction Complete: ${res.extracted_chars || 0} chars, ${res.entities_found || 0} entities indexed!`;
    await loadWorkspaceDetail(state.activeWorkspaceId);
    setTimeout(() => { state.successMsg = null; render(); }, 4000);
  } catch (e) {
    state.error = `Docling Extraction Error: ${e.message}`;
  } finally {
    state.extractingDocId = null;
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
  formData.append('workspace_id', state.activeWorkspaceId);
  formData.append('title', file.name.replace(/\.[^/.]+$/, ''));

  try {
    state.loading = true;
    state.error = null;
    const res = await fetch(`${BACKEND_URL}/api/meetings/upload`, {
      method: 'POST',
      body: formData,
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || `Upload failed with status ${res.status}`);
    }
    const source = await res.json();
    state.successMsg = `Meeting recording "${file.name}" uploaded — transcribing locally...`;
    await loadWorkspaceDetail(state.activeWorkspaceId);
    const wsId = state.activeWorkspaceId;
    apiFetch('/api/meetings/transcribe', { method: 'POST', body: JSON.stringify({ source_id: source.id }) })
      .then(() => { state.successMsg = `Transcription complete for "${file.name}".`; })
      .catch((err) => { state.error = `Transcription Error: ${err.message}`; })
      .finally(() => {
        if (state.activeWorkspaceId === wsId) loadWorkspaceDetail(wsId);
        setTimeout(() => { state.successMsg = null; render(); }, 4000);
      });
  } catch (e) {
    state.error = `Meeting Upload Error: ${e.message}`;
  } finally {
    state.loading = false;
    render();
  }
}

async function executeRagQuery() {
  if (!state.ragQuery.trim() || !state.activeWorkspaceId) return;

  if (!hasOpenAiKey()) {
    state.error = 'OpenAI API key not configured. Please add your OpenAI API Key in Settings to run AI semantic search and Q&A.';
    render();
    return;
  }

  try {
    state.ragLoading = true;
    state.error = null;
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
  state.activeWorkspaceId = null;
  localStorage.removeItem('wpai_active_workspace');
  render();
  await initAudioAndSession();
  await loadGlobalSettings();

  const hasSeenPrompt = localStorage.getItem('wpai_has_seen_api_key_prompt') === 'true';
  if (!hasSeenPrompt) {
    localStorage.setItem('wpai_has_seen_api_key_prompt', 'true');
    if (!hasOpenAiKey()) {
      state.showApiKeyPrompt = true;
    }
  }

  await loadWorkspaces();
  await loadMcpIntegrations();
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
  document.getElementById('modal-ws-name')?.focus();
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
  if (viewName === 'actionops') {
    loadMcpIntegrations();
    loadActionPlans();
  }
  render();
}

function renderHeader() {
  const logoSrc = currentTheme === 'dark' ? 'logo-w-dark.svg' : 'logo-w-light.svg';
  const activeWs = state.workspaces.find(w => w.id === state.activeWorkspaceId);

  return `
    <header class="app-header">
      <div class="brand-group">
        <img src="${logoSrc}" class="brand-logo" alt="WorkPilot AI Logo" />
        <span class="brand-title">WorkPilot AI</span>
        <span class="brand-tag">Desktop</span>

        <div class="workspace-selector-container" style="display:flex;align-items:center;gap:6px;">
          <button class="workspace-selector-btn" onclick="toggleWorkspaceDropdown()">
            ${folderIconSvg}
            <span>${activeWs ? esc(activeWs.name) : 'Select Workspace...'}</span>
            <span style="font-size:10px;opacity:0.6;">▼</span>
          </button>
          <button class="btn-primary" style="padding:4px 10px;font-size:12px;width:auto;" onclick="openCreateWorkspaceModal()">
            + New Workspace
          </button>

          ${state.showWorkspaceDropdown ? `
            <div class="workspace-dropdown-menu">
              <button class="dropdown-item" onclick="goToWorkspaceLandingPage()" style="border-bottom:1px solid var(--border-subtle);font-weight:600;">
                <span>🏠 All Workspaces (Switch)</span>
              </button>
              ${state.workspaces.map(w => `
                <button class="dropdown-item ${w.id === state.activeWorkspaceId ? 'active' : ''}" onclick="selectWorkspace('${w.id}')">
                  <span>${esc(w.name)}</span>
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
        ${renderBackendStatus()}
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

function renderDashboard() {
  const detail = state.activeWorkspaceDetail;
  const isListening = state.sessionStatus?.status === 'listening';
  const isProcessing = state.sessionStatus?.status === 'processing';
  const sources = detail?.sources || [];
  const summary = state.caseSummary;

  return `
    <div class="container">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;">
        <div>
          <h1 style="font-size:1.8rem;">${esc(detail?.name || 'Workspace Dashboard')}</h1>
          <p style="color:var(--text-secondary);font-size:12px;">${esc(detail?.description || 'Active workspace overview and quick actions')}</p>
        </div>
        <div style="display:flex;gap:10px;">
          <button class="btn-secondary" onclick="generateCaseSummary()">
            ${state.caseSummaryLoading ? '⏳ Synthesizing...' : '✨ Generate Case Summary'}
          </button>
          <button class="btn-secondary" onclick="state.view = 'docops'; render();">+ Upload Document</button>
          <button class="btn-secondary" onclick="state.view = 'meetops'; render();">+ Upload Meeting</button>
        </div>
      </div>

      <!-- Quick Metrics Grid -->
      <div class="grid-4" style="margin-bottom:24px;">
        <div class="stat-card">
          <span class="stat-label">Total Documents</span>
          <span class="stat-value">${detail?.document_count || sources.filter(s => s.source_type === 'document').length}</span>
        </div>
        <div class="stat-card">
          <span class="stat-label">Meetings & Recordings</span>
          <span class="stat-value">${detail?.meeting_count || sources.filter(s => s.source_type === 'meeting').length}</span>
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

      <!-- Cross-Source Case Summary Section -->
      ${summary ? `
        <div class="app-card" style="margin-bottom:24px;border:1px solid var(--accent-emerald-border);background-color:var(--bg-secondary);">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
            <div style="display:flex;align-items:center;gap:8px;">
              <span style="font-size:1.3rem;">🧠</span>
              <h3 style="font-size:1.15rem;">Cross-Source Workspace Synthesis</h3>
            </div>
            <span class="badge badge-emerald">AI Case Brief</span>
          </div>
          <p style="font-size:13px;line-height:1.6;color:var(--text-primary);margin-bottom:14px;white-space:pre-wrap;">${esc(summary.summary || 'Workspace case summary synthesized.')}</p>
          
          ${summary.key_findings && summary.key_findings.length > 0 ? `
            <div style="margin-bottom:12px;">
              <span style="font-weight:600;font-size:12px;color:var(--text-secondary);display:block;margin-bottom:6px;">Key Findings:</span>
              <ul style="padding-left:20px;font-size:12px;color:var(--text-primary);line-height:1.5;">
                ${summary.key_findings.map(f => `<li>${esc(f)}</li>`).join('')}
              </ul>
            </div>
          ` : ''}

          ${summary.conflicts && summary.conflicts.length > 0 ? `
            <div style="padding:10px 12px;background-color:rgba(220,38,38,0.08);border:1px solid rgba(220,38,38,0.25);border-radius:10px;margin-top:10px;">
              <span style="font-weight:600;font-size:12px;color:var(--accent-red);display:block;margin-bottom:4px;">⚠️ Detected Cross-Source Conflicts:</span>
              <ul style="padding-left:20px;font-size:11px;color:var(--accent-red);line-height:1.4;">
                ${summary.conflicts.map(c => `<li>${esc(c)}</li>`).join('')}
              </ul>
            </div>
          ` : ''}
        </div>
      ` : ''}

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
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;">
          <h3 style="font-size:1.2rem;">Workspace Files & Sources (${sources.length})</h3>
          <span style="font-size:12px;color:var(--text-muted);">All captured recordings & uploaded documents</span>
        </div>
        ${sources.length === 0 ? `
          <p style="color:var(--text-muted);font-size:13px;text-align:center;padding:24px;">No documents or meeting recordings added to this workspace yet.</p>
        ` : `
          <div style="display:flex;flex-direction:column;gap:10px;">
            ${sources.map(s => {
              const isMeeting = s.source_type === 'meeting';
              const icon = isMeeting ? '🎙' : '📄';
              const name = s.filename || s.title || (isMeeting ? 'Meeting Recording' : 'Document');
              const dateStr = s.created_at ? new Date(s.created_at).toLocaleString() : 'Recent';
              const sizeStr = s.file_size ? `${(s.file_size / 1024).toFixed(0)} KB` : '';
              const statusBadgeClass = s.status === 'ready' || s.status === 'parsed' ? 'badge-emerald' : s.status === 'failed' ? 'badge-red' : 'badge-amber';

              return `
                <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 14px;background-color:var(--bg-secondary);border-radius:10px;">
                  <div style="display:flex;align-items:center;gap:12px;">
                    <span style="font-size:1.3rem;">${icon}</span>
                    <div>
                      <div style="font-weight:600;font-size:13px;color:var(--text-primary);">${esc(name)}</div>
                      <div style="font-size:11px;color:var(--text-muted);margin-top:2px;">
                        ${esc((s.source_type || '').toUpperCase())} · ${dateStr} ${sizeStr ? `· ${sizeStr}` : ''}
                      </div>
                    </div>
                  </div>
                  <span class="badge ${statusBadgeClass}">${s.status ? esc(s.status.toUpperCase()) : 'READY'}</span>
                </div>
              `;
            }).join('')}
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
          <p style="color:var(--text-secondary);font-size:12px;">Upload documents (PDF, DOCX, PPTX), extract entities with Docling, and run RAG search across workspace docs</p>
        </div>
      </div>

      <!-- RAG Semantic Search Bar -->
      <div class="app-card" style="margin-bottom:24px;">
        <h3 style="font-size:1.1rem;margin-bottom:10px;">Ask Workspace Intelligence</h3>
        <div class="search-bar-group">
          <input id="rag-query-input" class="search-input" type="text" placeholder="e.g. What are the key contract deadlines and deliverables mentioned?" value="${esc(state.ragQuery)}" oninput="state.ragQuery = this.value;" onkeydown="if (event.key === 'Enter') executeRagQuery();" />
          <button class="btn-primary" style="width:auto;" onclick="executeRagQuery()" ${state.ragLoading ? 'disabled' : ''}>Ask AI</button>
        </div>

        ${state.ragLoading ? `<div class="center"><div class="spinner"></div></div>` : ''}
        ${state.ragResults ? `
          <div style="margin-top:16px;padding:16px;background-color:var(--bg-secondary);border-radius:12px;">
            <h4 style="font-size:1rem;margin-bottom:8px;">AI Synthesized Answer</h4>
            <p style="font-size:13px;line-height:1.6;color:var(--text-primary);white-space:pre-wrap;">${esc(state.ragResults.answer || 'No specific answer found.')}</p>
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
              ${docs.map(d => {
                const name = d.filename || d.title || 'Document';
                const dateStr = d.created_at ? new Date(d.created_at).toLocaleString() : 'Recent';
                const sizeStr = d.file_size ? `${(d.file_size / 1024).toFixed(0)} KB` : '';
                const isExtracting = state.extractingDocId === d.id;
                const statusBadgeClass = d.status === 'ready' || d.status === 'parsed' ? 'badge-emerald' : d.status === 'failed' ? 'badge-red' : 'badge-amber';
                return `
                  <div style="display:flex;align-items:center;justify-content:space-between;padding:12px;background-color:var(--bg-secondary);border-radius:10px;gap:8px;">
                    <div style="display:flex;align-items:center;gap:10px;">
                      <span>📄</span>
                      <div>
                        <div style="font-weight:600;font-size:13px;color:var(--text-primary);">${esc(name)}</div>
                        <div style="font-size:11px;color:var(--text-muted);margin-top:2px;">Added ${dateStr} ${sizeStr ? `· ${sizeStr}` : ''}</div>
                      </div>
                    </div>
                    <div style="display:flex;align-items:center;gap:8px;">
                      <button class="btn-secondary" style="padding:3px 8px;font-size:11px;width:auto;" onclick="extractDocumentEntities('${d.id}')" ${isExtracting ? 'disabled' : ''}>
                        ${isExtracting ? '⏳ Extracting...' : '🔍 Parse Docling'}
                      </button>
                      <span class="badge ${statusBadgeClass}">${d.status ? esc(d.status.toUpperCase()) : 'READY'}</span>
                    </div>
                  </div>
                `;
              }).join('')}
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
              <span style="font-size:13px;color:var(--text-secondary);">Total Recorded & Uploaded Meetings:</span>
              <span style="font-weight:600;">${meetings.length}</span>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <span style="font-size:13px;color:var(--text-secondary);">Decisions Recorded:</span>
              <span style="font-weight:600;">${detail?.decisions?.length || 0}</span>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <span style="font-size:13px;color:var(--text-secondary);">Action Tasks:</span>
              <span style="font-weight:600;">${detail?.tasks?.length || 0}</span>
            </div>
          </div>
        </div>
      </div>

      <!-- Meetings List -->
      <div class="app-card">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;">
          <h3 style="font-size:1.2rem;">All Recorded & Uploaded Meetings (${meetings.length})</h3>
          <span style="font-size:12px;color:var(--text-muted);">Includes desktop live recordings & audio files</span>
        </div>
        ${meetings.length === 0 ? `
          <p style="color:var(--text-muted);font-size:13px;text-align:center;padding:24px;">No meeting recordings in this workspace yet. Start a live recording above or upload an audio file.</p>
        ` : `
          <div style="display:flex;flex-direction:column;gap:10px;">
            ${meetings.map(m => {
              const name = m.filename || m.title || 'Meeting Session';
              const dateStr = m.created_at ? new Date(m.created_at).toLocaleString() : 'Recent';
              const sizeStr = m.file_size ? `${(m.file_size / 1024).toFixed(0)} KB` : '';
              const statusBadgeClass = m.status === 'ready' || m.status === 'completed' ? 'badge-emerald' : m.status === 'failed' ? 'badge-red' : 'badge-amber';

              return `
                <div style="padding:12px 14px;background-color:var(--bg-secondary);border-radius:12px;display:flex;align-items:center;justify-content:space-between;">
                  <div style="display:flex;align-items:center;gap:12px;">
                    <span style="font-size:1.3rem;">🎙</span>
                    <div>
                      <div style="font-weight:600;font-size:13px;color:var(--text-primary);">${esc(name)}</div>
                      <div style="font-size:11px;color:var(--text-muted);margin-top:2px;">
                        ${dateStr} ${sizeStr ? `· ${sizeStr}` : ''}
                      </div>
                    </div>
                  </div>
                  <span class="badge ${statusBadgeClass}">${m.status ? esc(m.status.toUpperCase()) : 'READY'}</span>
                </div>
              `;
            }).join('')}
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
  const plans = state.actionPlans || [];
  const connected = state.connectedMcpTools || [];
  const connectedTypes = new Set(connected.map(c => c.tool_type));

  const defaultTools = [
    { tool_type: 'jira', display_name: 'Jira', icon: '🎫', description: 'Create & sync issues, user stories, and epics' },
    { tool_type: 'slack', display_name: 'Slack', icon: '💬', description: 'Post meeting digests & action item updates to channels' },
    { tool_type: 'google_calendar', display_name: 'Google Calendar', icon: '📅', description: 'Schedule follow-up meetings & calendar sync' },
    { tool_type: 'teams_calendar', display_name: 'Microsoft Teams Calendar', icon: '🗓️', description: 'Schedule Teams meetings & Outlook calendar sync' },
    { tool_type: 'google_docs', display_name: 'Google Docs', icon: '📝', description: 'Export workspace notes, decisions, and briefs' },
    { tool_type: 'email', display_name: 'Email / SMTP', icon: '✉️', description: 'Dispatch executive summaries & action alerts' },
  ];

  const available = state.availableMcpTools.length > 0 ? state.availableMcpTools : defaultTools;

  return `
    <div class="container">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;">
        <div>
          <h1 style="font-size:1.8rem;">ActionOps — Agentic Execution & 3-Stage Governance</h1>
          <p style="color:var(--text-secondary);font-size:12px;">Human-in-the-loop task review, binding decisions, and Model Context Protocol (MCP) integrations. Action plans are auto-generated after each meeting recording; use re-generate to re-scan after adding new documents.</p>
        </div>
        <button class="btn-primary" style="width:auto;padding:8px 18px;" onclick="generateActionPlans()" title="Scans all workspace evidence" ${state.actionPlansLoading ? 'disabled' : ''}>
          ${state.actionPlansLoading ? '⏳ Planning AI Actions...' : '⚡ Re-Generate Action Plans'}
        </button>
      </div>

      <!-- 3-Stage Governance Summary Banner -->
      <div class="app-card" style="margin-bottom:24px;background-color:var(--bg-secondary);">
        <h3 style="font-size:1.1rem;margin-bottom:10px;">🛡 ActionOps 3-Stage Governance Model</h3>
        <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(220px, 1fr));gap:12px;">
          <div style="padding:10px;background-color:var(--bg-card);border-radius:10px;border:1px solid var(--border-subtle);">
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px;">
              <span class="badge badge-emerald" style="font-size:10px;">🟢 LIGHT TIER</span>
            </div>
            <span style="font-weight:600;font-size:12px;">Auto-Executed Metadata</span>
            <p style="font-size:11px;color:var(--text-muted);margin-top:2px;">Tags, links, and low-risk evidence updates run automatically.</p>
          </div>
          <div style="padding:10px;background-color:var(--bg-card);border-radius:10px;border:1px solid var(--border-subtle);">
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px;">
              <span class="badge badge-amber" style="font-size:10px;">🟡 MEDIUM TIER</span>
            </div>
            <span style="font-weight:600;font-size:12px;">Executed & Notified</span>
            <p style="font-size:11px;color:var(--text-muted);margin-top:2px;">Channel posts, meeting summaries, and comments sent with audit alerts.</p>
          </div>
          <div style="padding:10px;background-color:var(--bg-card);border-radius:10px;border:1px solid var(--border-subtle);">
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px;">
              <span class="badge badge-red" style="font-size:10px;">🔴 HEAVY TIER</span>
            </div>
            <span style="font-weight:600;font-size:12px;">Halts for Sign-Off</span>
            <p style="font-size:11px;color:var(--text-muted);margin-top:2px;">Destructive external actions halt for explicit payload inspection & sign-off.</p>
          </div>
        </div>
      </div>

      <!-- Proposed Action Plans (ActionItems) -->
      ${plans.length > 0 ? `
        <div class="app-card" style="margin-bottom:24px;border:1px solid var(--accent-emerald-border);">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;">
            <div style="display:flex;align-items:center;gap:8px;">
              <span style="font-size:1.3rem;">📋</span>
              <h3 style="font-size:1.2rem;">Proposed Action Plans (${plans.length})</h3>
            </div>
            <span class="badge badge-emerald">Ready for Review</span>
          </div>

          <div style="display:flex;flex-direction:column;gap:12px;">
            ${plans.map(p => {
              const sev = (p.risk_level || p.severity || 'light').toLowerCase();
              const isHeavy = sev === 'heavy' || sev === 'high';
              const isMedium = sev === 'medium';
              const sevBadge = isHeavy ? 'badge-red' : isMedium ? 'badge-amber' : 'badge-emerald';
              const sevLabel = isHeavy ? '🔴 HEAVY TIER' : isMedium ? '🟡 MEDIUM TIER' : '🟢 LIGHT TIER';
              const isExecuted = p.approval_state === 'executed';
              const isApproved = p.approval_state === 'approved';
              const isRejected = p.approval_state === 'rejected';

              return `
                <div style="padding:14px;background-color:var(--bg-secondary);border-radius:12px;display:flex;flex-direction:column;gap:8px;">
                  <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
                    <div>
                      <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
                        <span class="badge ${sevBadge}" style="font-size:10px;">${sevLabel}</span>
                        <span style="font-weight:700;font-size:14px;color:var(--text-primary);">${esc(p.title)}</span>
                      </div>
                      <p style="font-size:12px;color:var(--text-secondary);margin:0;line-height:1.4;">${esc(p.description || 'Proposed action')}</p>
                    </div>
                    <span class="badge ${isExecuted ? 'badge-emerald' : isRejected ? 'badge-red' : ''}">${p.approval_state ? esc(p.approval_state.toUpperCase()) : 'PROPOSED'}</span>
                  </div>

                  ${p.owner ? `<div style="font-size:11px;color:var(--text-muted);">Assigned Owner: <strong>${esc(p.owner)}</strong>${p.confidence != null ? ` · Confidence: ${(p.confidence * 100).toFixed(0)}%` : ''}</div>` : ''}

                  <div style="display:flex;justify-content:flex-end;align-items:center;gap:8px;margin-top:6px;border-top:1px solid var(--border-subtle);padding-top:8px;">
                    ${isExecuted ? `
                      <span style="font-size:12px;color:var(--accent-emerald);font-weight:600;">✓ Executed via MCP Adapter</span>
                    ` : isRejected ? `
                      <span style="font-size:12px;color:var(--accent-red);">✗ Rejected (${esc(p.rejection_reason || 'By user')})</span>
                    ` : isHeavy ? `
                      <button class="btn-secondary" style="padding:5px 12px;font-size:11px;width:auto;" onclick="rejectAction('${p.id}')">Reject</button>
                      <button class="btn-primary" style="padding:5px 14px;font-size:11px;width:auto;background-color:#7C3AED;border-color:#7C3AED;" onclick="openInspectPayloadModal('${p.id}')">
                        👁 Inspect Payload & Sign-off Gate
                      </button>
                    ` : `
                      <button class="btn-secondary" style="padding:5px 12px;font-size:11px;width:auto;" onclick="rejectAction('${p.id}')">Reject</button>
                      <button class="btn-primary" style="padding:5px 14px;font-size:11px;width:auto;" onclick="approveAndExecuteAction('${p.id}')">
                        ✓ Approve & Execute via MCP
                      </button>
                    `}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      ` : ''}

      <!-- MCP Integrations Section -->
      <div class="app-card" style="margin-bottom:24px;">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;">
          <div>
            <h3 style="font-size:1.2rem;">🔌 MCP Tool Connectors</h3>
            <span style="font-size:12px;color:var(--text-muted);">Connect enterprise tools to automate tasks and raise tickets</span>
          </div>
          <span class="badge ${connected.length > 0 ? 'badge-emerald' : ''}">${connected.length} Connected</span>
        </div>

        <div style="display:grid;grid-template-columns:repeat(auto-fill, minmax(280px, 1fr));gap:14px;">
          ${available.map(tool => {
            const conn = connected.find(c => c.tool_type === tool.tool_type);
            const isConn = Boolean(conn && conn.status === 'connected');
            const icon = tool.tool_type === 'jira' ? '🎫' : tool.tool_type === 'slack' ? '💬' : (tool.tool_type === 'google_calendar' || tool.tool_type === 'gcalendar') ? '📅' : tool.tool_type === 'teams_calendar' ? '🗓️' : (tool.tool_type === 'google_docs' || tool.tool_type === 'gdocs') ? '📝' : '✉️';

            return `
              <div style="padding:14px;background-color:var(--bg-secondary);border:1px solid ${isConn ? 'var(--accent-emerald-border)' : 'var(--border-subtle)'};border-radius:12px;display:flex;flex-direction:column;justify-content:space-between;gap:10px;">
                <div>
                  <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
                    <div style="display:flex;align-items:center;gap:8px;">
                      <span style="font-size:1.4rem;">${icon}</span>
                      <span style="font-weight:700;font-size:14px;">${esc(tool.display_name)}</span>
                    </div>
                    <span class="badge ${isConn ? 'badge-emerald' : ''}">${isConn ? 'CONNECTED' : 'DISCONNECTED'}</span>
                  </div>
                  <p style="font-size:12px;color:var(--text-secondary);margin:0;line-height:1.4;">${esc(tool.description || 'Enterprise tool connector')}</p>
                </div>
                <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
                  ${isConn ? `
                    <button class="btn-secondary" style="padding:4px 10px;font-size:11px;width:auto;" onclick="openMcpConnectModal('${tool.tool_type}')">Configure</button>
                    <button class="btn-danger" style="padding:4px 10px;font-size:11px;width:auto;" onclick="disconnectMcpTool('${esc(conn.id)}')">Disconnect</button>
                  ` : `
                    <button class="btn-primary" style="padding:4px 12px;font-size:11px;width:auto;" onclick="openMcpConnectModal('${tool.tool_type}')">+ Connect ${esc(tool.display_name)}</button>
                  `}
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <div class="grid-2" style="margin-bottom:24px;">
        <!-- Extracted Tasks -->
        <div class="app-card">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;">
            <h3 style="font-size:1.2rem;">Action Tasks (${tasks.length})</h3>
            ${connectedTypes.has('jira') ? `<span class="badge badge-emerald">Jira Active</span>` : ''}
          </div>
          ${tasks.length === 0 ? `
            <p style="color:var(--text-muted);font-size:13px;text-align:center;padding:24px;">No action tasks extracted yet. Meeting audio transcriptions automatically extract tasks here.</p>
          ` : `
            <div style="display:flex;flex-direction:column;gap:10px;max-height:400px;overflow-y:auto;">
              ${tasks.map(t => {
                const taskText = t.text || t.description || 'Action item';
                return `
                  <div style="padding:12px;background-color:var(--bg-secondary);border-radius:12px;display:flex;flex-direction:column;gap:6px;">
                    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
                      <span style="font-weight:600;font-size:13px;color:var(--text-primary);">${esc(taskText)}</span>
                      <span class="badge ${t.status === 'completed' || t.status === 'done' ? 'badge-emerald' : 'badge-amber'}">${esc(t.status || 'PENDING')}</span>
                    </div>
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:2px;">
                      <span style="font-size:11px;color:var(--text-muted);">
                        Assignee: ${esc(t.owner || 'Unassigned')} · Due: ${t.due_date ? new Date(t.due_date).toLocaleDateString() : 'N/A'}
                      </span>
                      ${connectedTypes.has('jira') ? `
                        <button class="btn-primary" style="padding:2px 8px;font-size:10px;width:auto;" onclick="generateActionPlans()">Plan Action</button>
                      ` : ''}
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          `}
        </div>

        <!-- Binding Decisions -->
        <div class="app-card">
          <h3 style="font-size:1.2rem;margin-bottom:14px;">Binding Decisions (${decisions.length})</h3>
          ${decisions.length === 0 ? `
            <p style="color:var(--text-muted);font-size:13px;text-align:center;padding:24px;">No binding decisions logged yet. Decisions made in meetings are indexed here automatically.</p>
          ` : `
            <div style="display:flex;flex-direction:column;gap:10px;max-height:400px;overflow-y:auto;">
              ${decisions.map(d => {
                const decText = d.text || d.decision || 'Decision';
                return `
                  <div style="padding:12px;background-color:var(--bg-secondary);border-radius:12px;">
                    <div style="font-weight:600;font-size:13px;color:var(--text-primary);">${esc(decText)}</div>
                    <div style="font-size:11px;color:var(--text-muted);margin-top:4px;">
                      ${d.approver ? `Approved by ${esc(d.approver)} · ` : ''}Logged on ${d.created_at ? new Date(d.created_at).toLocaleDateString() : 'Recent'}
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          `}
        </div>
      </div>
    </div>
  `;
}

function renderInspectPayloadModal() {
  if (!state.showInspectPayloadModal || !state.selectedActionPlan) return '';
  const plan = state.selectedActionPlan;

  return `
    <div class="modal-backdrop">
      <div class="modal-card" style="max-width:560px;">
        <div class="modal-header">
          <div style="display:flex;align-items:center;gap:10px;">
            <span style="font-size:1.3rem;">🛡</span>
            <div>
              <h3 class="modal-title">Human Sign-Off Gate</h3>
              <span style="font-size:11px;color:var(--text-muted);">Heavy Tier ActionOps Execution</span>
            </div>
          </div>
          <button class="close-btn" onclick="closeInspectPayloadModal()">✕</button>
        </div>

        <div style="margin-bottom:14px;">
          <span style="font-size:13px;font-weight:600;color:var(--text-primary);display:block;margin-bottom:2px;">${esc(plan.title)}</span>
          <p style="font-size:12px;color:var(--text-secondary);margin:0;">${esc(plan.description || '')}</p>
        </div>

        <div class="form-group">
          <label>Proposed Agent Action Payload (JSON)</label>
          <pre style="padding:12px;background-color:#18181B;color:#F4F4F5;border-radius:10px;font-size:11px;font-family:monospace;overflow-x:auto;max-height:200px;">${esc(JSON.stringify(plan.payload || {
            action_type: plan.action_type,
            title: plan.title,
            description: plan.description,
            owner: plan.owner,
            target_tool: plan.target_tool_id ? 'Connected MCP Tool' : 'Jira / Slack'
          }, null, 2))}</pre>
        </div>

        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:16px;">
          <button class="btn-secondary" onclick="rejectAction('${plan.id}')">Reject Action</button>
          <button class="btn-primary" style="width:auto;padding:8px 20px;background-color:#059669;" onclick="approveAndExecuteAction('${plan.id}')">
            ✓ Approve & Execute via MCP
          </button>
        </div>
      </div>
    </div>
  `;
}

function renderMcpModal() {
  if (!state.showMcpConnectModal || !state.selectedMcpTool) return '';
  const tool = state.selectedMcpTool;
  const existing = tool.existingConfig || {};

  return `
    <div class="modal-backdrop">
      <div class="modal-card" style="max-width:520px;">
        <div class="modal-header">
          <h3 class="modal-title">Connect ${esc(tool.display_name)}</h3>
          <button class="close-btn" onclick="closeMcpConnectModal()">✕</button>
        </div>
        <p style="font-size:12px;color:var(--text-secondary);margin-bottom:16px;">
          Configure your credentials for ${esc(tool.display_name)} to enable automated action item dispatch and synchronization.
        </p>

        ${tool.tool_type === 'jira' ? `
          <div class="form-group">
            <label>Jira Instance URL</label>
            <input id="mcp-jira-url" type="url" placeholder="https://yourorg.atlassian.net" value="${esc(existing.base_url || '')}" />
          </div>
          <div class="form-group">
            <label>Default Project Key</label>
            <input id="mcp-jira-project" type="text" placeholder="e.g. PROJ or ENG" value="${esc(existing.project_key || '')}" />
          </div>
          <div class="form-group">
            <label>Jira Account Email</label>
            <input id="mcp-jira-email" type="email" placeholder="user@company.com" value="${esc(existing.email || '')}" />
          </div>
          <div class="form-group">
            <label>Jira API Token</label>
            <input id="mcp-jira-token" type="password" placeholder="Atlassian API Token" />
          </div>
        ` : tool.tool_type === 'slack' ? `
          <div class="form-group">
            <label>Slack Bot Token (xoxb-...)</label>
            <input id="mcp-slack-token" type="password" placeholder="xoxb-..." />
          </div>
          <div class="form-group">
            <label>Default Channel</label>
            <input id="mcp-slack-channel" type="text" placeholder="#general or C12345678" value="${esc(existing.channel || '')}" />
          </div>
        ` : (tool.tool_type === 'gcalendar' || tool.tool_type === 'google_calendar') ? `
          <div class="form-group">
            <label>Google Calendar ID</label>
            <input id="mcp-gcal-id" type="text" placeholder="primary or calendar-id@group.calendar.google.com" value="${esc(existing.calendar_id || 'primary')}" />
          </div>
          <div class="form-group">
            <label>OAuth / Service Token</label>
            <input id="mcp-gcal-token" type="password" placeholder="Paste Google API Token" />
          </div>
        ` : tool.tool_type === 'teams_calendar' ? `
          <div class="form-group">
            <label>Azure AD Application (Client) ID</label>
            <input id="mcp-teams-client-id" type="text" placeholder="e.g. 00000000-0000-0000-0000-000000000000" value="${esc(existing.client_id || '')}" />
          </div>
          <div class="form-group">
            <label>Azure AD Directory (Tenant) ID</label>
            <input id="mcp-teams-tenant-id" type="text" placeholder="e.g. 00000000-0000-0000-0000-000000000000" value="${esc(existing.tenant_id || '')}" />
          </div>
          <div class="form-group">
            <label>Organizer Outlook / Teams Email (Optional)</label>
            <input id="mcp-teams-email" type="email" placeholder="user@company.onmicrosoft.com" value="${esc(existing.user_email || '')}" />
          </div>
          <div class="form-group">
            <label>Azure AD Client Secret or Access Token</label>
            <input id="mcp-teams-token" type="password" placeholder="Client secret or access token" />
          </div>
        ` : (tool.tool_type === 'gdocs' || tool.tool_type === 'google_docs') ? `
          <div class="form-group">
            <label>Target Folder ID (Optional)</label>
            <input id="mcp-gdocs-folder" type="text" placeholder="Google Drive Folder ID" value="${esc(existing.folder_id || '')}" />
          </div>
          <div class="form-group">
            <label>OAuth / Service Token</label>
            <input id="mcp-gdocs-token" type="password" placeholder="Paste Google API Token" />
          </div>
        ` : `
          <div class="form-group">
            <label>SMTP Host</label>
            <input id="mcp-smtp-host" type="text" placeholder="smtp.gmail.com" value="${esc(existing.host || '')}" />
          </div>
          <div class="form-group">
            <label>SMTP Username / Sender Email</label>
            <input id="mcp-smtp-user" type="email" placeholder="you@company.com" value="${esc(existing.username || '')}" />
          </div>
          <div class="form-group">
            <label>SMTP Password / App Password</label>
            <input id="mcp-smtp-pass" type="password" placeholder="Password or App Password" />
          </div>
        `}

        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:16px;">
          <button class="btn-secondary" onclick="closeMcpConnectModal()">Cancel</button>
          <button class="btn-primary" style="width:auto;padding:8px 20px;" onclick="
            let config = {};
            let authConfig = '';
            const type = state.selectedMcpTool.tool_type;
            if (type === 'jira') {
              config = {
                base_url: document.getElementById('mcp-jira-url')?.value || '',
                project_key: document.getElementById('mcp-jira-project')?.value || '',
                email: document.getElementById('mcp-jira-email')?.value || '',
              };
              authConfig = document.getElementById('mcp-jira-token')?.value || '';
            } else if (type === 'slack') {
              config = { channel: document.getElementById('mcp-slack-channel')?.value || '' };
              authConfig = document.getElementById('mcp-slack-token')?.value || '';
            } else if (type === 'gcalendar' || type === 'google_calendar') {
              config = { calendar_id: document.getElementById('mcp-gcal-id')?.value || 'primary' };
              authConfig = document.getElementById('mcp-gcal-token')?.value || '';
            } else if (type === 'teams_calendar') {
              config = {
                client_id: document.getElementById('mcp-teams-client-id')?.value || '',
                tenant_id: document.getElementById('mcp-teams-tenant-id')?.value || '',
                user_email: document.getElementById('mcp-teams-email')?.value || '',
              };
              authConfig = document.getElementById('mcp-teams-token')?.value || '';
            } else if (type === 'gdocs' || type === 'google_docs') {
              config = { folder_id: document.getElementById('mcp-gdocs-folder')?.value || '' };
              authConfig = document.getElementById('mcp-gdocs-token')?.value || '';
            } else {
              config = {
                host: document.getElementById('mcp-smtp-host')?.value || '',
                username: document.getElementById('mcp-smtp-user')?.value || '',
              };
              authConfig = document.getElementById('mcp-smtp-pass')?.value || '';
            }
            connectMcpTool(type, state.selectedMcpTool.display_name, config, authConfig);
          ">Save & Connect</button>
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
          <input id="modal-ws-name" type="text" placeholder="e.g. Marketing Campaign 2026" autofocus onkeydown="if (event.key === 'Enter') document.getElementById('modal-ws-create').click();" />
        </div>
        <div class="form-group">
          <label>Description</label>
          <input id="modal-ws-desc" type="text" placeholder="Brief context about this project" />
        </div>
        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:10px;">
          <button class="btn-secondary" onclick="state.showCreateWorkspaceModal = false; render();">Cancel</button>
          <button id="modal-ws-create" class="btn-primary" style="width:auto;padding:8px 20px;" onclick="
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
          <label>OpenAI API Key (GPT-4o / Embeddings / Actions)</label>
          <input id="setting-openai-key" type="password" placeholder="${maskedKey ? 'Current Key Configured (enter to replace)' : 'sk-proj-...'}" />
          <span style="font-size:11px;color:var(--text-muted);display:block;margin-top:4px;">Required for AI meeting action extraction, meeting summaries, and workspace RAG Q&A.</span>
        </div>

        <div class="form-group">
          <label>HuggingFace Access Token (Pyannote Diarization)</label>
          <input id="setting-hf-token" type="password" placeholder="hf_..." />
        </div>

        <div class="form-group">
          <label>Audio Input Device</label>
          <select id="setting-audio-device" class="form-select" onchange="state.selectedAudioDevice = this.value; localStorage.setItem('wpai_selected_audio_device', this.value);">
            ${state.audioDevices.map(d => {
              const id = typeof d === 'string' ? d : d.id;
              const name = typeof d === 'string' ? d : (d.name || d.id);
              return `<option value="${esc(id)}" ${id === state.selectedAudioDevice ? 'selected' : ''}>${esc(name)}</option>`;
            }).join('')}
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

function renderWorkspaceLandingPage() {
  const wsList = state.workspaces || [];
  const logoSrc = currentTheme === 'dark' ? 'logo-w-dark.svg' : 'logo-w-light.svg';

  return `
    <header class="app-header">
      <div class="brand-group">
        <img src="${logoSrc}" class="brand-logo" alt="WorkPilot AI Logo" />
        <span class="brand-title">WorkPilot AI</span>
        <span class="brand-tag">Desktop</span>
      </div>

      <div style="display:flex;align-items:center;gap:10px;">
        ${renderBackendStatus()}
        <button class="theme-toggle-btn" onclick="openSettingsModal()" title="Global Settings & API Keys">
          ${gearIconSvg}
        </button>
        <button class="theme-toggle-btn" onclick="toggleTheme()" title="Switch Theme">
          ${currentTheme === 'dark' ? sunIconSvg : moonIconSvg}
        </button>
      </div>
    </header>

    <div class="container" style="max-width:960px;margin-top:20px;">
      <div style="margin-bottom:32px;text-align:left;">
        <div style="display:inline-flex;align-items:center;gap:6px;padding:4px 10px;background-color:var(--accent-emerald-bg);border:1px solid var(--accent-emerald-border);border-radius:20px;font-size:11px;font-weight:600;color:var(--accent-emerald);margin-bottom:12px;">
          ✦ STEP 1: SELECT WORKSPACE
        </div>
        <h1 style="font-size:2.2rem;line-height:1.2;margin-bottom:8px;">Select a Workspace to Continue</h1>
        <p style="color:var(--text-secondary);font-size:14px;max-width:620px;">
          WorkPilot AI isolates audio recordings, document repositories, and agentic action workflows within workspaces. Choose an existing workspace or create a new one to begin.
        </p>
      </div>

      ${wsList.length > 0 ? `
        <div class="grid-3" style="gap:18px;margin-bottom:28px;">
          ${wsList.map(ws => `
            <div class="workspace-landing-card" onclick="selectWorkspace('${ws.id}')">
              <div>
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
                  <span style="font-size:1.6rem;">📁</span>
                  <span class="badge" style="font-size:10px;">WORKSPACE</span>
                </div>
                <h3 style="font-size:1.2rem;margin-bottom:6px;color:var(--text-primary);word-break:break-word;">${esc(ws.name)}</h3>
                <p style="font-size:12px;color:var(--text-secondary);margin:0 0 16px 0;line-height:1.4;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">
                  ${esc(ws.description || 'No description provided.')}
                </p>
              </div>

              <div style="border-top:1px solid var(--border-subtle);padding-top:12px;margin-top:8px;">
                <div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;color:var(--text-muted);margin-bottom:8px;">
                  <span>📄 ${ws.document_count || 0} Docs</span>
                  <span>🎙 ${ws.meeting_count || 0} Meetings</span>
                </div>
                <div style="display:flex;justify-content:flex-end;">
                  <span style="font-size:12px;font-weight:600;color:var(--text-primary);">Launch Workspace →</span>
                </div>
              </div>
            </div>
          `).join('')}

          <div class="workspace-landing-card create-new" onclick="openCreateWorkspaceModal()">
            <div style="display:flex;flex-direction:column;align-items:center;gap:10px;">
              <div style="width:42px;height:42px;border-radius:50%;background-color:var(--bg-secondary);display:flex;align-items:center;justify-content:center;font-size:1.5rem;">
                +
              </div>
              <div style="font-weight:600;font-size:14px;color:var(--text-primary);">Create New Workspace</div>
              <p style="font-size:11px;color:var(--text-muted);margin:0;">Start a fresh workspace for your team or project</p>
            </div>
          </div>
        </div>
      ` : `
        <div class="app-card" style="text-align:center;padding:50px 30px;margin-bottom:28px;">
          <div style="font-size:3rem;margin-bottom:14px;">📂</div>
          <h2 style="font-size:1.5rem;margin-bottom:8px;">No Workspaces Found</h2>
          <p style="color:var(--text-secondary);font-size:13px;max-width:440px;margin:0 auto 20px auto;">
            You haven't created any workspaces yet. Create your first workspace to organize meetings, documents, and agentic action plans.
          </p>
          <button class="btn-primary" style="width:auto;padding:10px 24px;margin:0 auto;" onclick="openCreateWorkspaceModal()">
            + Create Your First Workspace
          </button>
        </div>
      `}
    </div>
  `;
}

function renderApiKeyPromptModal() {
  if (!state.showApiKeyPrompt) return '';
  return `
    <div class="modal-backdrop">
      <div class="modal-card" style="max-width:520px;">
        <div class="modal-header">
          <div style="display:flex;align-items:center;gap:10px;">
            <div style="width:36px;height:36px;border-radius:10px;background:linear-gradient(135deg,#2563EB,#7C3AED);display:flex;align-items:center;justify-content:center;color:#fff;font-size:18px;">
              ⚡
            </div>
            <div>
              <h3 class="modal-title" style="font-size:1.3rem;">Welcome to WorkPilot AI</h3>
              <span style="font-size:11px;color:var(--text-muted);">Step 1: Configure OpenAI Intelligence</span>
            </div>
          </div>
          <button class="close-btn" onclick="closeApiKeyPromptModal()">✕</button>
        </div>

        <p style="font-size:12px;color:var(--text-secondary);margin:0;line-height:1.5;">
          WorkPilot AI runs audio capture and Whisper transcription locally on your device. To unlock AI action item extraction, executive meeting summaries, and workspace Q&A, please connect your OpenAI API Key.
        </p>

        <div class="form-group" style="margin-top:6px;">
          <label style="font-weight:600;font-size:12px;">OpenAI API Key</label>
          <input id="prompt-openai-key" type="password" placeholder="sk-proj-..." style="font-family:monospace;" />
          <span style="font-size:11px;color:var(--text-muted);display:block;margin-top:4px;">
            Your key stays local on your machine (~/WorkPilotAI/config.json) and is never shared.
          </span>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:10px;border-top:1px solid var(--border-subtle);padding-top:14px;">
          <button class="btn-secondary" style="width:auto;padding:8px 16px;" onclick="closeApiKeyPromptModal()">
            Skip for Now
          </button>
          <button class="btn-primary" style="width:auto;padding:8px 22px;" onclick="
            const key = document.getElementById('prompt-openai-key')?.value || '';
            saveApiKeyFromPrompt(key);
          ">
            Save & Continue →
          </button>
        </div>
      </div>
    </div>
  `;
}

function renderPostRecordingModal() {
  if (!state.showPostRecordingPrompt) return '';
  return `
    <div class="modal-backdrop">
      <div class="modal-card" style="max-width:500px;">
        <div class="modal-header">
          <div style="display:flex;align-items:center;gap:10px;">
            <span style="font-size:1.8rem;">🎙️</span>
            <div>
              <h3 class="modal-title" style="font-size:1.3rem;">Meeting Recording Saved!</h3>
              <span style="font-size:11px;color:var(--text-muted);">Post-Meeting Context Enrichment</span>
            </div>
          </div>
          <button class="close-btn" onclick="closePostRecordingModal()">✕</button>
        </div>

        <p style="font-size:13px;color:var(--text-secondary);margin:0;line-height:1.5;">
          Do you have any documents related to this meeting (e.g. presentation slides, project briefs, PRDs, or specs)?
        </p>
        <p style="font-size:12px;color:var(--text-muted);margin:0;line-height:1.4;">
          Uploading documents now enables WorkPilot AI to correlate meeting discussions with documentation and propose actionable next steps with high confidence.
        </p>

        <input type="file" id="post-recording-file-input" accept=".pdf,.docx,.pptx,.txt" style="display:none;" onchange="handlePostRecordingFileUpload(this.files[0])" />

        <div style="display:flex;justify-content:flex-end;align-items:center;gap:10px;margin-top:12px;border-top:1px solid var(--border-subtle);padding-top:14px;">
          <button class="btn-secondary" style="width:auto;padding:8px 16px;" onclick="closePostRecordingModal()">
            No, Continue Processing →
          </button>
          <button class="btn-primary" style="width:auto;padding:8px 20px;" onclick="document.getElementById('post-recording-file-input').click()">
            📄 Upload Related Document
          </button>
        </div>
      </div>
    </div>
  `;
}

function renderBackendStatus() {
  const online = state.backendOnline;
  return `<span class="backend-status ${online ? 'online' : 'offline'}" title="${online ? 'Local engine reachable on port 8000' : 'Local engine not reachable — AI features unavailable'}">
    <span class="backend-status-dot"></span>${online ? 'Engine online' : 'Engine offline'}
  </span>`;
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (state.showInspectPayloadModal) closeInspectPayloadModal();
  else if (state.showMcpConnectModal) closeMcpConnectModal();
  else if (state.showCreateWorkspaceModal) closeCreateWorkspaceModal();
  else if (state.showSettingsModal) closeSettingsModal();
  else if (state.showPostRecordingPrompt) closePostRecordingModal();
  else if (state.showApiKeyPrompt) closeApiKeyPromptModal();
  else if (state.showWorkspaceDropdown) toggleWorkspaceDropdown();
});

// ── Main Render Pipeline ──────────────────────────────────────────────────

function render() {
  if (!state.activeWorkspaceId) {
    app.innerHTML = `
      ${renderWorkspaceLandingPage()}
      ${state.error ? `
        <div class="container" style="padding-bottom:0;">
          <div class="error" style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
            <span>${esc(state.error)}</span>
          </div>
        </div>
      ` : ''}
      ${state.successMsg ? `<div class="container" style="padding-bottom:0;"><div class="success-message">${esc(state.successMsg)}</div></div>` : ''}
      ${renderCreateWorkspaceModal()}
      ${renderSettingsModal()}
      ${renderApiKeyPromptModal()}
      <footer class="companion-footer">
        <span class="footer-version">WorkPilot AI Desktop v${APP_VERSION}</span>
      </footer>
    `;
    return;
  }

  app.innerHTML = `
    ${renderHeader()}
    ${state.error ? `
      <div class="container" style="padding-bottom:0;">
        <div class="error" style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
          <span>${esc(state.error)}</span>
          <div style="display:flex;gap:8px;align-items:center;">
            ${state.error.toLowerCase().includes('api key') || state.error.toLowerCase().includes('openai') ? `
              <button class="btn-primary" style="width:auto;padding:4px 12px;font-size:12px;white-space:nowrap;" onclick="openSettingsModal()">Open Settings</button>
            ` : ''}
            ${state.error.toLowerCase().includes('workspace') ? `
              <button class="btn-primary" style="width:auto;padding:4px 12px;font-size:12px;white-space:nowrap;" onclick="openCreateWorkspaceModal()">+ Create Workspace</button>
            ` : ''}
          </div>
        </div>
      </div>
    ` : ''}
    ${state.successMsg ? `<div class="container" style="padding-bottom:0;"><div class="success-message">${esc(state.successMsg)}</div></div>` : ''}

    <main style="flex:1;display:flex;flex-direction:column;">
      ${state.view === 'dashboard' ? renderDashboard() : ''}
      ${state.view === 'docops' ? renderDocOps() : ''}
      ${state.view === 'meetops' ? renderMeetOps() : ''}
      ${state.view === 'actionops' ? renderActionOps() : ''}
    </main>

    ${renderCreateWorkspaceModal()}
    ${renderSettingsModal()}
    ${renderMcpModal()}
    ${renderInspectPayloadModal()}
    ${renderApiKeyPromptModal()}
    ${renderPostRecordingModal()}

    <footer class="companion-footer">
      <span class="footer-version">WorkPilot AI Desktop v${APP_VERSION}</span>
    </footer>
  `;
}

// Expose all action handlers to global window scope for inline event handlers
window.state = state;
window.render = render;
window.setView = setView;
window.selectWorkspace = selectWorkspace;
window.createWorkspace = createWorkspace;
window.goToWorkspaceLandingPage = goToWorkspaceLandingPage;
window.toggleWorkspaceDropdown = toggleWorkspaceDropdown;
window.openCreateWorkspaceModal = openCreateWorkspaceModal;
window.closeCreateWorkspaceModal = closeCreateWorkspaceModal;
window.openSettingsModal = openSettingsModal;
window.closeSettingsModal = closeSettingsModal;
window.closeApiKeyPromptModal = closeApiKeyPromptModal;
window.saveApiKeyFromPrompt = saveApiKeyFromPrompt;
window.closePostRecordingModal = closePostRecordingModal;
window.handlePostRecordingFileUpload = handlePostRecordingFileUpload;
window.openMcpConnectModal = openMcpConnectModal;
window.closeMcpConnectModal = closeMcpConnectModal;
window.connectMcpTool = connectMcpTool;
window.disconnectMcpTool = disconnectMcpTool;
window.generateCaseSummary = generateCaseSummary;
window.generateActionPlans = generateActionPlans;
window.openInspectPayloadModal = openInspectPayloadModal;
window.closeInspectPayloadModal = closeInspectPayloadModal;
window.approveAndExecuteAction = approveAndExecuteAction;
window.rejectAction = rejectAction;
window.extractDocumentEntities = extractDocumentEntities;
window.startListening = startListening;
window.stopListening = stopListening;
window.handleDocumentUpload = handleDocumentUpload;
window.handleMeetingUpload = handleMeetingUpload;
window.executeRagQuery = executeRagQuery;
window.saveGlobalSettings = saveGlobalSettings;
window.toggleTheme = toggleTheme;

// Boot application
init();

