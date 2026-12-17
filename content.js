(() => {
  const HOST_OK = location.origin.includes('127.0.0.1:28894') || location.origin.includes('localhost:28894');
  if (!HOST_OK) return;
  if (window.__opencodeAutoContinueLoaded) return;
  window.__opencodeAutoContinueLoaded = true;

  const DEFAULTS = {
    enabled: false,      // armed/running state (Start/Stop)
    autoEnabled: false,  // Auto Continue switch (config)
    message: 'SESSION_HANDOFF.md, PROJECT_STATUS.md, TODO.md পড়ো এবং যেখানে থেমেছিলে সেখান থেকে পরের unblocked task শুরু করো। implement->test->fix->document->checkpoint->next task চালিয়ে যাও।',
    maxSends: 20,
    durationMinutes: 120,
    sentCount: 0,
    startedAt: null,
    lastSentAt: null,
    lastReason: 'Ready (new conversation)',
    ignoreStop: false,
    panelDesign: 'wide2',
    panelTab: 'status'
  };

  const BRIDGE_SRC_IN = 'ocac-bridge';
  const BRIDGE_SRC_OUT = 'ocac-content';
  const SSE_KEY = 'main';

  const state = {
    ...DEFAULTS,
    sending: false,
    observedRunning: false,
    forceIdle: false,
    awaitingRunSince: 0,
    lastRunningSeenAt: 0,
    lastIdleSeenAt: 0,
    armedAt: 0,
    currentKey: '',
    lastDomActivityAt: 0,

    // API/runtime
    sessionId: null,
    bridgeReady: false,
    bridgeHasAuth: false,
    apiAvailable: false,
    apiStatus: 'API: not connected',
    sseStatus: 'SSE: off',
    sseConnected: false,
    lastEventAt: 0,
    lastPollAt: 0,
    lastPollOkAt: 0,
    apiRunning: null,      // true/false/null unknown
    apiPendingPermission: 0,
    apiPendingForm: 0,
    apiInboxCount: 0,
    lastTerminal: null,    // {type, reason, at}
    connectionLost: false,
    lastApiError: ''
  };

  const key = () => `oc-autocontinue:${location.origin}${location.pathname}`;
  const GLOBAL_KEY = 'oc-autocontinue-global-v1';
  const LEADER_KEY = 'oc-autocontinue-leader-v1';
  const TAB_ID = 'tab_' + Math.random().toString(36).slice(2) + Date.now().toString(36);

  function loadGlobal() {
    try {
      const raw = localStorage.getItem(GLOBAL_KEY);
      const g = raw ? JSON.parse(raw) : {};
      if (!Array.isArray(g.sessions)) g.sessions = [];
      if (typeof g.enabled !== 'boolean') g.enabled = false;
      return g;
    } catch { return { enabled: false, sessions: [] }; }
  }
  function saveGlobal(g) { try { localStorage.setItem(GLOBAL_KEY, JSON.stringify(g)); } catch {} }
  function getTrackedSessions() { return loadGlobal().sessions || []; }
  function upsertTrackedSession(entry) {
    const g = loadGlobal();
    const arr = g.sessions || [];
    const i = arr.findIndex(x => x && x.id === entry.id);
    if (i >= 0) arr[i] = Object.assign({}, arr[i], entry); else arr.push(entry);
    g.sessions = arr.slice(0, 20);
    saveGlobal(g);
    return g.sessions;
  }
  function removeTrackedSession(id) {
    const g = loadGlobal();
    g.sessions = (g.sessions || []).filter(x => x && x.id !== id);
    saveGlobal(g);
    return g.sessions;
  }
  function setGlobalEnabled(v) { const g = loadGlobal(); g.enabled = !!v; saveGlobal(g); return g; }

  function isLeader() {
    try {
      const raw = localStorage.getItem(LEADER_KEY);
      const nowTs = now();
      const cur = raw ? JSON.parse(raw) : null;
      if (!cur || !cur.id || !cur.ts || (nowTs - Number(cur.ts || 0)) > 10000) {
        localStorage.setItem(LEADER_KEY, JSON.stringify({ id: TAB_ID, ts: nowTs }));
        return true;
      }
      if (cur.id === TAB_ID) {
        localStorage.setItem(LEADER_KEY, JSON.stringify({ id: TAB_ID, ts: nowTs }));
        return true;
      }
      // If leader hasn't updated recently enough, take over.
      if ((nowTs - Number(cur.ts || 0)) > 5000) {
        localStorage.setItem(LEADER_KEY, JSON.stringify({ id: TAB_ID, ts: nowTs }));
        return true;
      }
      return false;
    } catch { return true; }
  }
  const now = () => Date.now();
  const fmtTime = (ts) => { if (!ts) return '-'; try { return new Date(ts).toLocaleTimeString(); } catch { return '-'; } };
  const msLeft = () => {
    if (!state.startedAt || !state.durationMinutes) return 0;
    return (state.startedAt + Number(state.durationMinutes) * 60 * 1000) - now();
  };
  const isExpired = () => !!state.startedAt && msLeft() <= 0;

  function log(...args) { try { console.log('[AutoContinue]', ...args); } catch {} }
  function warn(...args) { try { console.warn('[AutoContinue]', ...args); } catch {} }

  function sessionIdFromLocation(loc = location) {
    try {
      const p = String(loc.pathname || '');
      const patterns = [
        /\/server\/[^/]+\/session\/([^/?#]+)/,
        /\/session\/([^/?#]+)/
      ];
      for (const re of patterns) {
        const m = p.match(re);
        if (m && m[1]) return decodeURIComponent(m[1]);
      }
    } catch {}
    return null;
  }

  function load() {
    const k = key();
    state.currentKey = k;
    state.sessionId = sessionIdFromLocation();
    Object.assign(state, DEFAULTS, {
      sending: false,
      observedRunning: false,
      forceIdle: false,
      awaitingRunSince: 0,
      lastRunningSeenAt: 0,
      lastIdleSeenAt: 0,
      armedAt: 0,
      currentKey: k,
      sessionId: state.sessionId,
      lastDomActivityAt: 0,
      lastTerminal: null,
      apiRunning: null,
      apiPendingPermission: 0,
      apiPendingForm: 0,
      apiInboxCount: 0,
      connectionLost: false,
      lastApiError: ''
    });
    try {
      const raw = localStorage.getItem(k);
      if (raw) {
        const parsed = JSON.parse(raw);
        // Backward compat: older versions used only `enabled`.
        if (parsed && typeof parsed === 'object' && parsed.autoEnabled === undefined && parsed.enabled === true) {
          parsed.autoEnabled = true;
        }
        Object.assign(state, DEFAULTS, parsed, {
          sending: false,
          observedRunning: false,
          lastRunningSeenAt: 0,
          lastIdleSeenAt: 0,
          armedAt: 0,
          currentKey: k,
          sessionId: state.sessionId,
          lastDomActivityAt: 0,
          lastTerminal: null,
          apiRunning: null,
          apiPendingPermission: 0,
          apiPendingForm: 0,
          apiInboxCount: 0,
          connectionLost: false,
          lastApiError: ''
        });
      } else state.lastReason = state.sessionId ? 'Ready (new conversation)' : 'Ready (no session detected)';
    } catch (e) {
      state.lastReason = 'Load error';
      warn('load failed', e);
    }
  }

  function save() {
    const data = {
      enabled: !!state.enabled,
      autoEnabled: !!state.autoEnabled,
      message: state.message || '',
      maxSends: Number(state.maxSends || 20),
      durationMinutes: Number(state.durationMinutes || 120),
      sentCount: Number(state.sentCount || 0),
      startedAt: state.startedAt || null,
      lastSentAt: state.lastSentAt || null,
      lastReason: state.lastReason || '',
      ignoreStop: !!state.ignoreStop,
      panelDesign: (['wide2','mini'].includes(state.panelDesign) ? state.panelDesign : 'wide2'),
      panelTab: state.panelTab || 'status',
      panelWidth: state.panelWidth ? Number(state.panelWidth) : null,
      panelHeight: state.panelHeight ? Number(state.panelHeight) : null
    };
    try { localStorage.setItem(key(), JSON.stringify(data)); } catch {}
    render();
  }

  // ---------- DOM fallback helpers ----------
  function inOwnPanel(el) {
    try { return !!(el && el.closest && el.closest('#oc-auto-continue-panel')); } catch { return false; }
  }
  function $all(sel, root=document) {
    try { return Array.from(root.querySelectorAll(sel)).filter(el => !inOwnPanel(el)); } catch { return []; }
  }
  function visible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const style = window.getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false;
    return true;
  }
  function labelOf(el) {
    return ((el.innerText || el.textContent || '') + ' ' + (el.getAttribute('aria-label')||'') + ' ' + (el.getAttribute('title')||'') + ' ' + (el.getAttribute('data-tooltip')||'') + ' ' + (el.getAttribute('data-testid')||'')).toLowerCase().trim();
  }
  function findPromptInput() {
    const candidates = $all('textarea, [contenteditable="true"], [role="textbox"], input[type="text"]').filter(visible);
    candidates.sort((a,b) => (b.getBoundingClientRect().top - a.getBoundingClientRect().top) || (b.getBoundingClientRect().width - a.getBoundingClientRect().width));
    return candidates[0] || null;
  }
  function isStopButton(el) {
    const t = labelOf(el);
    if (/\b(stop|cancel|abort|interrupt|pause)\b/.test(t)) return true;
    if (/stop|abort|cancel/.test((el.getAttribute('data-testid')||'').toLowerCase())) return true;
    return false;
  }
  function isSendButton(el) {
    const t = labelOf(el);
    if (/\b(send|submit|reply|run)\b/.test(t)) return true;
    if (el.type === 'submit') return true;
    const testid = (el.getAttribute('data-testid')||'').toLowerCase();
    if (/send|submit/.test(testid)) return true;
    return false;
  }
  function findStopButton() {
    const btns = $all('button, [role="button"]').filter(visible).filter(isStopButton);
    const bottom = btns.filter(b => b.getBoundingClientRect().top > window.innerHeight * 0.25);
    return (bottom[0] || btns[0] || null);
  }
  function findSendButton() {
    const prompt = findPromptInput();
    const buttons = $all('button, [role="button"]').filter(visible).filter(b => !isStopButton(b));
    const explicit = buttons.find(isSendButton);
    if (explicit) return explicit;
    if (prompt) {
      const form = prompt.closest('form');
      if (form) {
        const formBtns = $all('button, [role="button"]', form).filter(visible).filter(b => !isStopButton(b));
        if (formBtns.length) return formBtns[formBtns.length - 1];
      }
      const pr = prompt.getBoundingClientRect();
      const near = buttons.map(b => {
        const r = b.getBoundingClientRect();
        const dx = Math.abs((r.left + r.width/2) - (pr.right - 20));
        const dy = Math.abs((r.top + r.height/2) - (pr.top + pr.height/2));
        return { b, score: dx + dy, r };
      }).filter(x => x.r.top > pr.top - 120 && Math.abs(x.r.left - pr.left) < 1200)
        .sort((a,b)=>a.score-b.score);
      if (near[0] && near[0].score < 500) return near[0].b;
    }
    return null;
  }
  function getInputText(el) {
    if (!el) return '';
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return el.value || '';
    return el.innerText || el.textContent || '';
  }
  function setInputText(el, text) {
    if (!el) return false;
    el.focus();
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, text); else el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
      document.execCommand('insertText', false, text);
    } catch {}
    if (getInputText(el).trim() !== text.trim()) {
      el.textContent = text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    }
    return true;
  }
  function isDisabledBtn(el){
    if(!el) return true;
    if(el.disabled) return true;
    const ad = el.getAttribute('aria-disabled');
    if(ad === 'true') return true;
    return false;
  }
  function domQuietFor(ms) {
    if (!state.lastDomActivityAt) return true;
    return (now() - state.lastDomActivityAt) >= ms;
  }
  function uiRunningDom() {
    const stop = findStopButton();
    const send = findSendButton();
    const prompt = findPromptInput();
    const promptText = prompt ? getInputText(prompt).trim() : '';
    const active = !domQuietFor(5000);
    const quietLong = domQuietFor(300000);

    if (stop) {
      if (!send) return { running: true, reason: 'stop button visible' };
      if (stop === send) return { running: true, reason: 'stop/send same button' };
      if (isDisabledBtn(send) && !isDisabledBtn(stop)) return { running: true, reason: 'stop visible + send disabled' };
      if (active) return { running: true, reason: 'ambiguous stop signal but DOM active' };
      if (quietLong) return { running: false, reason: 'stop signal looks stale (quiet long time)' };
      return { running: true, reason: 'ambiguous stop signal, waiting for long quiet' };
    }
    if (send && isDisabledBtn(send) && !promptText) {
      if (active) return { running: true, reason: 'send disabled + DOM active' };
      if (quietLong) return { running: false, reason: 'send disabled but quiet long time' };
      return { running: true, reason: 'send disabled, waiting for long quiet' };
    }
    if (active) return { running: true, reason: 'DOM activity detected' };
    return { running: false, reason: 'no running signal' };
  }

  function detectInfo() {
    const prompt = findPromptInput();
    const stop = findStopButton();
    const send = findSendButton();
    const quietMs = state.lastDomActivityAt ? (now() - state.lastDomActivityAt) : null;
    const dom = uiRunningDom();
    return {
      prompt: !!prompt, promptTag: prompt ? prompt.tagName.toLowerCase() : '-',
      stop: !!stop, stopLabel: stop ? labelOf(stop).slice(0,40) : '-',
      send: !!send, sendDisabled: send ? isDisabledBtn(send) : null,
      sendLabel: send ? (labelOf(send).slice(0,40) || '[icon/no-label]') : '-',
      domRunning: dom.running, domReason: dom.reason, quietMs
    };
  }

  // ---------- Bridge / API ----------
  const pending = new Map();
  let reqSeq = 0;
  let cachedAuthHeader = '';

  function findPasswordFromStorage() {
    try {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k) keys.push(k);
      }
      // Prefer server-related keys
      keys.sort((a,b) => (b.includes('server')?1:0) - (a.includes('server')?1:0));
      for (const k of keys) {
        let v = '';
        try { v = localStorage.getItem(k) || ''; } catch { continue; }
        if (!v || v.length < 10) continue;
        // Try JSON parse
        try {
          const obj = JSON.parse(v);
          const found = findPasswordInObject(obj, 0);
          if (found) return found;
        } catch {}
        // raw string may contain password
        const m = v.match(/"password"\s*:\s*"([^"]{8,})"/);
        if (m && m[1]) return m[1];
      }
    } catch {}
    return '';
  }

  function findPasswordInObject(obj, depth) {
    if (!obj || depth > 6) return '';
    if (typeof obj === 'string') return '';
    if (Array.isArray(obj)) {
      for (const item of obj) {
        const r = findPasswordInObject(item, depth + 1);
        if (r) return r;
      }
      return '';
    }
    if (typeof obj === 'object') {
      // direct password field
      if (typeof obj.password === 'string' && obj.password.length >= 8 && obj.password.length < 200) {
        // Heuristic: avoid unrelated "password" fields; prefer ones near url/origin/server
        const hasUrl = typeof obj.url === 'string' || typeof obj.origin === 'string' || typeof obj.href === 'string';
        const looksServer = hasUrl || ('type' in obj) || ('http' in obj);
        if (looksServer) return obj.password;
      }
      // nested search
      for (const k of Object.keys(obj)) {
        const v = obj[k];
        if (v && typeof v === 'object') {
          const r = findPasswordInObject(v, depth + 1);
          if (r) return r;
        }
      }
      // fallback: any password field
      if (typeof obj.password === 'string' && obj.password.length >= 8 && obj.password.length < 200) return obj.password;
    }
    return '';
  }

  function getAuthHeader() {
    if (cachedAuthHeader) return cachedAuthHeader;
    const pw = findPasswordFromStorage();
    if (pw) {
      try { cachedAuthHeader = 'Basic ' + btoa('opencode:' + pw); } catch {}
    }
    return cachedAuthHeader;
  }

  function bridgePost(msg) {
    try { window.postMessage(Object.assign({ source: BRIDGE_SRC_OUT }, msg), '*'); return true; } catch { return false; }
  }

  async function directApiRequest(method, path, body, timeoutMs = 12000) {
    const url = location.origin + path;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => { try { controller.abort('timeout'); } catch {} }, timeoutMs) : null;
    try {
      const headers = { 'Accept': 'application/json' };
      const auth = getAuthHeader();
      if (auth) headers['Authorization'] = auth;
      if (body != null) headers['Content-Type'] = 'application/json';
      const res = await fetch(url, {
        method: method || 'GET',
        headers,
        credentials: 'include',
        body: body != null ? JSON.stringify(body) : undefined,
        signal: controller ? controller.signal : undefined
      });
      const text = await res.text().catch(() => '');
      let json = null; try { json = text ? JSON.parse(text) : null; } catch {}
      return { ok: res.ok, status: res.status, text, json, url, method };
    } catch (e) {
      return { ok: false, status: 0, error: e && e.message ? e.message : String(e), url, method };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function apiRequest(method, path, body, timeoutMs = 12000) {
    const id = 'r' + (++reqSeq) + '_' + Math.random().toString(36).slice(2);
    const url = location.origin + path;

    // Prefer bridge (page context) because it can also use captured app auth.
    if (state.bridgeReady) {
      const bridgeRes = await new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve({ ok: false, status: 0, error: 'timeout', timeout: true, url, method });
        }, timeoutMs);
        pending.set(id, { resolve, timer, url, method });
        bridgePost({ type: 'api', id, method, url, body: body ?? null });
      });
      if (bridgeRes && bridgeRes.ok) return bridgeRes;
      // If bridge failed due to auth/network, try direct fetch with localStorage password.
      const auth = getAuthHeader();
      if (auth || !bridgeRes || bridgeRes.status === 401 || bridgeRes.status === 403 || bridgeRes.status === 0) {
        const direct = await directApiRequest(method, path, body, timeoutMs);
        if (direct && direct.ok) return direct;
        // prefer the more informative result
        if (direct && (direct.status || direct.error) && (!bridgeRes || bridgeRes.status === 0)) return direct;
      }
      return bridgeRes;
    }

    // Fallback: direct fetch from content script (uses host_permissions). Add Basic auth if found.
    return await directApiRequest(method, path, body, timeoutMs);
  }

  function startSse() {
    if (!state.sessionId) return;
    const types = [
      'session.execution.started',
      'session.execution.succeeded',
      'session.execution.failed',
      'session.execution.interrupted',
      'session.retry.scheduled',
      'session.inbox.enqueued',
      'session.inbox.delivered',
      'session.inbox.cancelled',
      'session.inbox.delivery.changed',
      'permission.asked',
      'permission.replied',
      'form.created',
      'form.replied',
      'form.cancelled',
      'session.status',
      'session.idle'
    ];
    const qs = types.map(t => 'types=' + encodeURIComponent(t)).join('&');
    const url = location.origin + '/api/event?' + qs;
    bridgePost({ type: 'sseStart', key: SSE_KEY, url });
    state.sseStatus = 'SSE: connecting...';
  }
  function stopSse() { bridgePost({ type: 'sseStop', key: SSE_KEY }); }

  function handleBridgeMessage(msg) {
    if (!msg || msg.source !== BRIDGE_SRC_IN) return;
    if (msg.type === 'ready' || msg.type === 'pong') {
      const wasReady = state.bridgeReady;
      state.bridgeReady = true;
      state.bridgeHasAuth = !!msg.hasAuth;
      if (!state.apiStatus || state.apiStatus === 'API: not connected') state.apiStatus = 'API: bridge ready';
      if (!wasReady && state.sessionId) {
        startSse();
        pollApi(true).catch(() => {});
      }
      return;
    }
    if (msg.type === 'auth') { state.bridgeHasAuth = !!msg.ok; return; }
    if (msg.type === 'api:result') {
      const p = pending.get(msg.id);
      if (p) { clearTimeout(p.timer); pending.delete(msg.id); p.resolve(msg); }
      return;
    }
    if (msg.type === 'sse:status') {
      if (msg.key !== SSE_KEY) return;
      if (msg.status === 'connecting') { state.sseConnected = false; state.sseStatus = 'SSE: connecting...'; }
      else if (msg.status === 'open') { state.sseConnected = true; state.sseStatus = 'SSE: connected'; state.connectionLost = false; state.lastEventAt = now(); }
      else if (msg.status === 'closed' || msg.status === 'aborted' || msg.status === 'stopped') { state.sseConnected = false; state.sseStatus = 'SSE: disconnected'; }
      else if (msg.status === 'error') { state.sseConnected = false; state.sseStatus = 'SSE: error'; state.lastApiError = String(msg.error || ('HTTP ' + (msg.httpStatus || ''))); }
      render();
      return;
    }
    if (msg.type === 'sse:comment') { state.lastEventAt = now(); return; }
    if (msg.type === 'sse:event') { handleSseEvent(msg.data); return; }
  }

  function handleSseEvent(evt) {
    if (!evt || typeof evt !== 'object') return;
    state.lastEventAt = now();
    state.apiAvailable = true;
    state.connectionLost = false;
    const type = evt.type || '';
    if (type === 'server.connected') { state.sseStatus = 'SSE: connected'; state.sseConnected = true; return; }
    const sid = evt.data && (evt.data.sessionID || evt.data.sessionId || evt.data.id && (type.startsWith('session.') ? evt.data.id : null));
    // Some events (permission/form) carry sessionID differently
    const sessionID = evt.data && (evt.data.sessionID || evt.data.sessionId) || (evt.data && evt.data.form && evt.data.form.sessionID) || null;

    if (!state.sessionId) return;

    if (type === 'session.execution.started' && sessionID === state.sessionId) {
      state.apiRunning = true;
      state.observedRunning = true;
      state.lastRunningSeenAt = now();
      state.lastIdleSeenAt = 0;
      state.lastTerminal = null;
      state.lastReason = 'OpenCode is running (API)...';
      render();
      return;
    }

    if ((type === 'session.execution.succeeded' || type === 'session.execution.failed' || type === 'session.execution.interrupted') && sessionID === state.sessionId) {
      // Terminal event for this session. Confirm with active poll soon, but mark idle candidate.
      state.apiRunning = false;
      state.lastTerminal = { type, reason: evt.data && evt.data.reason ? String(evt.data.reason) : '', at: now() };
      state.lastIdleSeenAt = state.lastIdleSeenAt || now();
      state.lastReason = 'OpenCode stopped (' + type.replace('session.execution.', '') + (state.lastTerminal.reason ? ':' + state.lastTerminal.reason : '') + ')';
      // Refresh pending/form/active quickly.
      scheduleQuickRefresh();
      render();
      return;
    }

    if (type === 'session.retry.scheduled' && sessionID === state.sessionId) {
      state.apiRunning = true; // still working/retrying
      state.observedRunning = true;
      state.lastRunningSeenAt = now();
      state.lastReason = 'OpenCode retry scheduled (still working)...';
      render();
      return;
    }

    if (type === 'permission.asked' && sessionID === state.sessionId) {
      state.apiPendingPermission = Math.max(state.apiPendingPermission, 1);
      state.lastReason = 'OpenCode is waiting for permission...';
      render();
      return;
    }
    if (type === 'permission.replied' && sessionID === state.sessionId) {
      scheduleQuickRefresh();
      return;
    }
    if (type === 'form.created') {
      const fidSid = evt.data && evt.data.form && evt.data.form.sessionID;
      if (fidSid === state.sessionId) {
        state.apiPendingForm = Math.max(state.apiPendingForm, 1);
        state.lastReason = 'OpenCode is waiting for form input...';
        render();
      }
      return;
    }
    if ((type === 'form.replied' || type === 'form.cancelled') && sessionID === state.sessionId) {
      scheduleQuickRefresh();
      return;
    }
    if ((type === 'session.inbox.enqueued' || type === 'session.inbox.delivered' || type === 'session.inbox.cancelled' || type === 'session.inbox.delivery.changed') && sessionID === state.sessionId) {
      scheduleQuickRefresh(400);
      return;
    }
    if ((type === 'session.status' || type === 'session.idle') && sessionID === state.sessionId) {
      scheduleQuickRefresh(200);
      return;
    }
  }

  let quickRefreshTimer = null;
  function scheduleQuickRefresh(delay = 250) {
    if (quickRefreshTimer) clearTimeout(quickRefreshTimer);
    quickRefreshTimer = setTimeout(() => { quickRefreshTimer = null; pollApi(true).catch(() => {}); }, delay);
  }

  async function pollApi(force = false) {
    const t = now();
    if (!force && (t - state.lastPollAt) < 5000) return;
    state.lastPollAt = t;
    if (!state.sessionId) {
      state.apiStatus = 'API: no session in URL';
      state.apiRunning = null;
      render();
      return;
    }

    const [activeRes, permRes, formRes, inboxRes, sessionRes] = await Promise.all([
      apiRequest('GET', '/api/session/active', null, 8000),
      apiRequest('GET', '/api/session/' + encodeURIComponent(state.sessionId) + '/permission', null, 8000),
      apiRequest('GET', '/api/session/' + encodeURIComponent(state.sessionId) + '/form', null, 8000),
      apiRequest('GET', '/api/session/' + encodeURIComponent(state.sessionId) + '/inbox', null, 8000),
      apiRequest('GET', '/api/session/' + encodeURIComponent(state.sessionId), null, 8000)
    ]);

    const anyOk = activeRes.ok || permRes.ok || formRes.ok || inboxRes.ok || sessionRes.ok;
    const authFail = [activeRes, permRes, formRes, inboxRes, sessionRes].some(r => r.status === 401 || r.status === 403);
    if (anyOk) {
      state.apiAvailable = true;
      state.connectionLost = false;
      state.lastPollOkAt = now();
      state.lastApiError = '';
      state.apiStatus = authFail ? 'API: auth issue' : 'API: connected';
    } else {
      const netFail = [activeRes, permRes, formRes, inboxRes, sessionRes].every(r => r.status === 0);
      if (netFail) {
        state.apiAvailable = false;
        state.connectionLost = true;
        state.lastApiError = activeRes.error || sessionRes.error || 'network error';
        state.apiStatus = 'API: connection lost';
      } else {
        state.apiStatus = 'API: error';
        state.lastApiError = `active=${activeRes.status} perm=${permRes.status} form=${formRes.status} inbox=${inboxRes.status} session=${sessionRes.status}`;
      }
    }

    if (activeRes.ok || sessionRes.ok) {
      const data = activeRes.ok && activeRes.json && activeRes.json.data ? activeRes.json.data : {};
      const activeRunning = !!(data && typeof data === 'object' && data[state.sessionId] && data[state.sessionId].type === 'running');
      const sessionData = sessionRes.ok && sessionRes.json && sessionRes.json.data ? sessionRes.json.data : null;
      const busy = Number(sessionData?.time?.busy || 0);
      const idle = Number(sessionData?.time?.idle || 0);
      const updated = Number(sessionData?.time?.updated || sessionData?.time?.created || 0);
      state.apiSessionUpdatedAt = updated || state.apiSessionUpdatedAt || 0;
      state.apiBusySinceIdle = !!(busy && (!idle || busy > idle));
      const isRunning = activeRunning || state.apiBusySinceIdle;
      // If API says running, trust it. If API says not running, trust it (authoritative).
      const prev = state.apiRunning;
      state.apiRunning = isRunning;
      if (isRunning) {
        state.observedRunning = true;
        state.awaitingRunSince = 0; // we saw the run cycle after send
        state.lastRunningSeenAt = now();
        state.lastIdleSeenAt = 0;
      } else {
        if (prev === true && state.lastIdleSeenAt === 0) state.lastIdleSeenAt = now();
        if (state.lastIdleSeenAt === 0) state.lastIdleSeenAt = now();
        // If we were waiting for a run after send and session updated after send, mark cycle complete.
        if (state.awaitingRunSince && state.lastSentAt && updated > (Number(state.lastSentAt || 0) + 1000)) {
          state.awaitingRunSince = 0;
          state.forceIdle = true;
          state.observedRunning = false;
        }
      }
    }

    if (permRes.ok) {
      const arr = permRes.json && Array.isArray(permRes.json.data) ? permRes.json.data : (Array.isArray(permRes.json) ? permRes.json : []);
      state.apiPendingPermission = Array.isArray(arr) ? arr.length : 0;
    }
    if (formRes.ok) {
      const arr = formRes.json && Array.isArray(formRes.json.data) ? formRes.json.data : (Array.isArray(formRes.json) ? formRes.json : []);
      state.apiPendingForm = Array.isArray(arr) ? arr.length : 0;
    }
    if (inboxRes.ok) {
      const arr = inboxRes.json && Array.isArray(inboxRes.json.data) ? inboxRes.json.data : (Array.isArray(inboxRes.json) ? inboxRes.json : []);
      state.apiInboxCount = Array.isArray(arr) ? arr.length : 0;
    }

    // After poll, maybe send.
    maybeAutoSend();
    render();
  }

  function isApiAuthoritative() {
    return !!state.apiAvailable && !!state.sessionId && (now() - (state.lastPollOkAt || 0) < 30000);
  }

  function getRuntimeStatus() {
    const dom = uiRunningDom();
    const domRunning = dom.running;
    const apiAuth = isApiAuthoritative();
    const pendingUser = (state.apiPendingPermission > 0) || (state.apiPendingForm > 0);

    if (apiAuth) {
      if (state.apiRunning === true) {
        return { working: true, label: 'Working', detail: 'OpenCode is running (API confirmed)', source: 'api' };
      }
      if (pendingUser) {
        const what = [];
        if (state.apiPendingPermission > 0) what.push('permission');
        if (state.apiPendingForm > 0) what.push('form');
        return { working: true, label: 'Waiting for you', detail: 'OpenCode is waiting for ' + what.join(' + '), source: 'api', blocked: true };
      }
      // idle by API
      if (state.connectionLost) return { working: false, label: 'Available?', detail: 'Connection lost (last state idle)', source: 'api', uncertain: true };
      return { working: false, label: 'Available', detail: 'OpenCode is idle (API confirmed)', source: 'api' };
    }

    // Fallback to DOM
    if (state.connectionLost) {
      return { working: !!domRunning, label: domRunning ? 'Working' : 'Unknown', detail: domRunning ? ('DOM: ' + dom.reason) : 'Connection lost and no API confirmation', source: 'dom', uncertain: !domRunning };
    }
    return { working: !!domRunning, label: domRunning ? 'Working' : 'Available', detail: 'DOM: ' + dom.reason, source: 'dom', uncertain: false };
  }

  function canAutoSendNow(skipSendingCheck = false) {
    if (!state.autoEnabled) return { ok: false, reason: 'Auto Continue is off' };
    if (!state.enabled) return { ok: false, reason: 'Not started (press Start)' };
    if (!state.message || !state.message.trim()) return { ok: false, reason: 'Message empty' };
    if (state.sentCount >= Number(state.maxSends || 0)) return { ok: false, reason: 'Max sends reached' };
    if (isExpired()) return { ok: false, reason: 'Time limit reached' };
    if (!state.sessionId) return { ok: false, reason: 'No session detected in URL' };
    if (!skipSendingCheck && state.sending) return { ok: false, reason: 'Sending in progress...' };

    const apiAuth = isApiAuthoritative();
    const dom = uiRunningDom();

    if (apiAuth) {
      if (state.apiRunning === true) return { ok: false, reason: 'OpenCode is running (API)' };
      if (state.apiPendingPermission > 0) return { ok: false, reason: 'Waiting for permission response' };
      if (state.apiPendingForm > 0) return { ok: false, reason: 'Waiting for form input' };

      // After a send, require a real run/stop cycle before next send (prevents spam on idle sessions).
      if (state.awaitingRunSince) {
        const waited = now() - Number(state.awaitingRunSince || 0);
        const updatedAfterSend = Number(state.apiSessionUpdatedAt || 0) > (Number(state.lastSentAt || 0) + 1000);
        const sessionIdleLongEnough = !state.apiBusySinceIdle; // set by pollApi when busy/idle timestamps confirm idle
        if (updatedAfterSend || (waited > 90000 && sessionIdleLongEnough)) {
          state.awaitingRunSince = 0;
          state.observedRunning = false;
          state.forceIdle = true;
          state.lastIdleSeenAt = state.lastIdleSeenAt || now();
          // fall through to confirmation/send checks
        } else {
          return { ok: false, reason: `Sent. Waiting for next run/stop cycle (${Math.ceil(Math.max(0, 90000 - waited)/1000)}s fallback)` };
        }
      }

      // Require either observed run->stop cycle or explicit user arm (forceIdle).
      if (!state.observedRunning && !state.forceIdle) {
        return { ok: false, reason: 'Waiting for OpenCode to run, then stop...' };
      }

      // Confirmation window before sending.
      if (!state.lastIdleSeenAt) state.lastIdleSeenAt = now();
      const idleMs = now() - state.lastIdleSeenAt;
      const needMs = state.forceIdle ? 8000 : 2500;
      if (idleMs < needMs) return { ok: false, reason: state.forceIdle ? 'Armed: confirming OpenCode is idle (API)...' : 'Idle detected, confirming...' };

      // Cooldown
      if (state.lastSentAt && (now() - state.lastSentAt) < 15000) return { ok: false, reason: 'Cooldown after last send...' };

      const prompt = findPromptInput();
      if (prompt) {
        const txt = getInputText(prompt).trim();
        if (txt && txt === state.message.trim()) return { ok: false, reason: 'Message already in prompt; waiting...' };
      }
      return { ok: true, reason: state.observedRunning ? 'Idle confirmed after run (API)' : 'Idle confirmed by API (armed)' };
    }

    // DOM fallback (no authoritative API). Be conservative.
    if (state.connectionLost) return { ok: false, reason: 'Connection lost / API unavailable; not sending' };
    if (dom.running && !state.ignoreStop) return { ok: false, reason: 'OpenCode is running: ' + dom.reason };

    if (state.awaitingRunSince) {
      const waited = now() - Number(state.awaitingRunSince || 0);
      if (!dom.running && domQuietFor(12000) && waited > 120000) {
        state.awaitingRunSince = 0;
        state.forceIdle = true;
        state.lastIdleSeenAt = state.lastIdleSeenAt || now();
      } else {
        return { ok: false, reason: `Sent. Waiting for next run/stop cycle (${Math.ceil(Math.max(0,120000-waited)/1000)}s fallback)` };
      }
    }

    if (!state.observedRunning && !state.forceIdle && !state.ignoreStop) {
      return { ok: false, reason: 'Armed: waiting for OpenCode to run, then stop...' };
    }

    if (state.ignoreStop) {
      if (!domQuietFor(12000)) return { ok: false, reason: 'Ignore-stop mode: waiting for page to become quiet...' };
      if (!state.lastIdleSeenAt) state.lastIdleSeenAt = now();
      if ((now() - state.lastIdleSeenAt) < 12000) return { ok: false, reason: 'Ignore-stop mode: confirming idle...' };
    } else {
      if (dom.running) return { ok: false, reason: 'OpenCode is running: ' + dom.reason };
      if (!domQuietFor(4000)) return { ok: false, reason: 'Waiting for page to become quiet...' };
      if (!state.lastIdleSeenAt) state.lastIdleSeenAt = now();
      const need = state.forceIdle ? 8000 : 5000;
      if ((now() - state.lastIdleSeenAt) < need) return { ok: false, reason: 'Idle detected, confirming...' };
    }
    if (state.lastSentAt && (now() - state.lastSentAt) < 15000) return { ok: false, reason: 'Cooldown after last send...' };
    const prompt = findPromptInput();
    if (!prompt) return { ok: false, reason: 'Prompt input not found (DOM fallback)' };
    const send = findSendButton();
    if (!send) return { ok: false, reason: 'Send button not found (DOM fallback)' };
    return { ok: true, reason: 'Idle confirmed by DOM fallback' };
  }

  // ---------- Multi-session background manager (same server, multiple sessions) ----------
  const multi = { lastRun: 0, busy: false, lastSummary: 'Multi: idle', sessions: [] };

  async function fetchJson(path, timeoutMs=8000) {
    return await apiRequest('GET', path, null, timeoutMs);
  }

  async function listRecentSessions() {
    const res = await fetchJson('/api/session?limit=10', 10000);
    if (!res.ok) return [];
    const data = res.json && Array.isArray(res.json.data) ? res.json.data : [];
    return data.map(x => ({ id: x.id, title: x.title || x.slug || x.id, updated: (x.time && (x.time.updated || x.time.created)) || 0, directory: (x.location && x.location.directory) || '' }));
  }

  async function getSessionTitle(sessionId) {
    try {
      const res = await fetchJson('/api/session/' + encodeURIComponent(sessionId), 8000);
      const d = res.ok ? (res.json && res.json.data) : null;
      if (d && (d.title || d.slug)) return d.title || d.slug;
    } catch {}
    return sessionId;
  }

  async function sendPromptToSession(sessionId, text) {
    const id = makeMessageId();
    const body = { id, text: String(text || '').trim(), delivery: 'queue' };
    return await apiRequest('POST', '/api/session/' + encodeURIComponent(sessionId) + '/prompt', body, 15000);
  }

  async function getSessionState(sessionId) {
    const [activeRes, permRes, formRes, inboxRes, sessionRes] = await Promise.all([
      apiRequest('GET', '/api/session/active', null, 8000),
      apiRequest('GET', '/api/session/' + encodeURIComponent(sessionId) + '/permission', null, 8000),
      apiRequest('GET', '/api/session/' + encodeURIComponent(sessionId) + '/form', null, 8000),
      apiRequest('GET', '/api/session/' + encodeURIComponent(sessionId) + '/inbox', null, 8000),
      apiRequest('GET', '/api/session/' + encodeURIComponent(sessionId), null, 8000)
    ]);
    const activeData = activeRes.ok && activeRes.json && activeRes.json.data ? activeRes.json.data : {};
    const activeEntry = activeData && activeData[sessionId] ? activeData[sessionId] : null;
    const activeRunning = !!(activeEntry && activeEntry.type === 'running');
    const sessionData = sessionRes.ok && sessionRes.json && sessionRes.json.data ? sessionRes.json.data : null;
    const busy = Number(sessionData?.time?.busy || 0);
    const idle = Number(sessionData?.time?.idle || 0);
    const updated = Number(sessionData?.time?.updated || sessionData?.time?.created || 0);
    const timeRunning = !!(busy && (!idle || busy > idle));
    const isRunning = activeRunning || timeRunning;
    const perms = permRes.ok && Array.isArray(permRes.json?.data) ? permRes.json.data : [];
    const forms = formRes.ok && Array.isArray(formRes.json?.data) ? formRes.json.data : [];
    const inbox = inboxRes.ok && Array.isArray(inboxRes.json?.data) ? inboxRes.json.data : [];
    const ok = activeRes.ok || permRes.ok || formRes.ok || inboxRes.ok || sessionRes.ok;
    return { ok, isRunning, activeRunning, timeRunning, busy, idle, updated, title: sessionData?.title || '', permCount: perms.length, formCount: forms.length, inboxCount: inbox.length, activeRes, permRes, formRes, inboxRes, sessionRes };
  }

  async function runMultiSessionManager(force=false) {
    const g = loadGlobal();
    multi.sessions = g.sessions || [];
    if (!g.enabled) { multi.lastSummary = 'Multi: off'; return; }
    if (!isLeader()) { multi.lastSummary = 'Multi: standby (another tab leader)'; return; }
    const t = now();
    if (!force && (t - multi.lastRun) < 8000) return;
    if (multi.busy) return;
    multi.busy = true;
    multi.lastRun = t;
    try {
      const tracked = (g.sessions || []).filter(x => x && x.enabled && x.id);
      if (!tracked.length) { multi.lastSummary = 'Multi: no tracked sessions'; return; }
      let sent = 0, waiting = 0, running = 0, errors = 0;
      for (const item of tracked) {
        try {
          // Avoid duplicate sends when current tab is already auto-continuing this same session.
          if (item.id === state.sessionId && state.enabled && state.autoEnabled) {
            item.lastReason = 'Handled by current tab';
            continue;
          }
          const st = await getSessionState(item.id);
          if (st.title && !item.title) item.title = st.title;
          if (!st.ok) { errors++; item.lastReason = 'API unavailable'; continue; }

          if (st.isRunning) {
            running++;
            item.observedRunning = true;
            item.awaitingRunSince = 0;
            item.lastRunningSeenAt = now();
            item.lastReason = st.activeRunning ? 'Running (active)' : 'Running (busy)';
            continue;
          }

          if (st.permCount > 0 || st.formCount > 0) {
            waiting++;
            item.lastReason = st.permCount > 0 ? `Waiting for permission (${st.permCount})` : `Waiting for form (${st.formCount})`;
            continue;
          }

          const lastSentAt = Number(item.lastSentAt || 0);
          if (lastSentAt && (now() - lastSentAt) < 15000) { item.lastReason = 'Cooldown after send'; continue; }

          // After sending, we must see a run cycle (or timeout) before sending again.
          if (item.awaitingRunSince) {
            const waited = now() - Number(item.awaitingRunSince || 0);
            // If session updated after send, we likely missed the run window; allow re-arm after grace.
            const updatedAfterSend = Number(st.updated || 0) > (lastSentAt + 1000);
            if (updatedAfterSend || waited > 90000) {
              item.awaitingRunSince = 0;
              item.observedRunning = true; // treat as completed cycle
              item.forceIdle = true;
              item.lastReason = updatedAfterSend ? 'Run finished (detected by update). Ready to send.' : 'No running state seen after send; re-armed.';
              // fall through to send checks below
            } else {
              item.lastReason = `Sent, waiting for run cycle (${Math.ceil((90000 - waited)/1000)}s)`;
              continue;
            }
          }

          if (!item.observedRunning && !item.forceIdle) {
            // If user explicitly enabled this session and it's currently idle, arm it once.
            if (item.enabled) {
              item.forceIdle = true;
              item.lastReason = 'Idle detected. Ready to send.';
            } else {
              item.lastReason = 'Waiting for run/stop cycle';
              continue;
            }
          }

          const maxSends = Number(item.maxSends || state.maxSends || 20);
          const sentCount = Number(item.sentCount || 0);
          const durationMinutes = Number(item.durationMinutes || state.durationMinutes || 120);
          const startedAt = Number(item.startedAt || 0);
          if (startedAt && durationMinutes > 0 && (now() - startedAt) > durationMinutes * 60 * 1000) { item.enabled = false; item.lastReason = 'Time limit reached'; continue; }
          if (sentCount >= maxSends) { item.enabled = false; item.lastReason = 'Max reached'; continue; }
          const msg = String(item.message || state.message || '').trim();
          if (!msg) { item.lastReason = 'Message empty'; continue; }

          const res = await sendPromptToSession(item.id, msg);
          if (res.ok) {
            item.sentCount = sentCount + 1;
            item.lastSentAt = now();
            item.observedRunning = false;
            item.forceIdle = false;
            item.awaitingRunSince = now();
            item.lastReason = `Sent ${item.sentCount}/${maxSends}. Waiting for run cycle...`;
            sent++;
          } else {
            errors++;
            item.lastReason = 'Send failed: ' + ((res.json && (res.json.message || res.json._tag)) || res.error || res.status || 'unknown');
          }
        } catch (e) {
          errors++;
          item.lastReason = 'Error: ' + (e && e.message ? e.message : String(e));
        }
      }
      g.sessions = (g.sessions || []).map(x => {
        const u = tracked.find(t => t.id === x.id);
        return u ? Object.assign({}, x, u) : x;
      });
      saveGlobal(g);
      multi.sessions = g.sessions;
      multi.lastSummary = `Multi: tracked=${tracked.length} sent=${sent} running=${running} waiting=${waiting} errors=${errors}`;
    } finally {
      multi.busy = false;
      render();
    }
  }

  function makeMessageId() {
    const rand = Math.random().toString(16).slice(2, 10) + Math.random().toString(16).slice(2, 10);
    return 'msg_' + Date.now().toString(16) + rand.slice(0, 16);
  }

  async function sendViaApi() {
    if (!state.sessionId) return { ok: false, reason: 'No session id' };
    const id = makeMessageId();
    const body = { id, text: state.message.trim(), delivery: 'queue' };
    const res = await apiRequest('POST', '/api/session/' + encodeURIComponent(state.sessionId) + '/prompt', body, 15000);
    if (res.ok) {
      return { ok: true, reason: 'Sent via API', id };
    }
    const errText = (res.json && (res.json.message || res.json._tag)) || (res.text || '').slice(0, 120) || res.error || ('HTTP ' + res.status);
    return { ok: false, reason: 'API send failed: ' + errText, status: res.status };
  }

  function dispatchKey(el, keyName, code, extra={}) {
    const opts = { key: keyName, code, keyCode: keyName==='Enter'?13:0, which: keyName==='Enter'?13:0, bubbles: true, cancelable: true, ...extra };
    el.dispatchEvent(new KeyboardEvent('keydown', opts));
    el.dispatchEvent(new KeyboardEvent('keypress', opts));
    el.dispatchEvent(new KeyboardEvent('keyup', opts));
  }
  function dispatchEnter(el) {
    dispatchKey(el, 'Enter', 'Enter');
    dispatchKey(el, 'Enter', 'Enter', { ctrlKey: true, metaKey: false });
    dispatchKey(el, 'Enter', 'Enter', { metaKey: true, ctrlKey: false });
  }

  async function sendViaDom() {
    const prompt = findPromptInput();
    const send = findSendButton();
    if (!prompt || !send) return { ok: false, reason: 'Prompt/send not found' };
    const existing = getInputText(prompt).trim();
    if (existing && existing !== state.message.trim()) {
      return { ok: false, reason: 'Skipped: prompt already has text' };
    }
    setInputText(prompt, state.message.trim());
    await new Promise(r => setTimeout(r, 400));
    const send2 = findSendButton() || send;
    try { send2.click(); } catch {}
    await new Promise(r => setTimeout(r, 500));
    const stillThere = getInputText(prompt).trim();
    const runningNow = getRuntimeStatus().working;
    if (!runningNow && stillThere === state.message.trim()) {
      dispatchEnter(prompt);
      await new Promise(r => setTimeout(r, 400));
    }
    const after = getInputText(prompt).trim();
    const runningAfter = getRuntimeStatus().working;
    if (runningAfter || !after || after !== state.message.trim()) {
      return { ok: true, reason: 'Sent via DOM fallback' };
    }
    return { ok: false, reason: 'Send click/Enter did not trigger' };
  }

  async function doSend(force=false) {
    if (state.sending) return;
    if (!force) {
      const check = canAutoSendNow();
      if (!check.ok) { state.lastReason = check.reason; render(); return; }
    } else {
      if (!state.message || !state.message.trim()) { state.lastReason = 'Message empty'; render(); return; }
      if (!state.sessionId) { state.lastReason = 'No session detected in URL'; render(); return; }
    }

    state.sending = true;
    state.lastReason = force ? 'Force sending...' : 'Sending...';
    render();

    try {
      // Prefer API when available for this session.
      let result = null;
      const apiAuth = isApiAuthoritative() || (state.bridgeReady && state.sessionId);
      if (apiAuth) {
        // One last safety check for running/permission/form before force? force means user asked; still avoid if actually running.
        if (!force) {
          await pollApi(true);
          const check2 = canAutoSendNow(true);
          if (!check2.ok) { state.lastReason = check2.reason; return; }
        } else {
          // Force send: block only if actively running.
          await pollApi(true);
          if (state.apiRunning === true) { state.lastReason = 'Not sent: OpenCode is still running (API)'; return; }
          if (state.apiPendingPermission > 0 || state.apiPendingForm > 0) { state.lastReason = 'Not sent: OpenCode is waiting for permission/form'; return; }
        }
        result = await sendViaApi();
        if (!result.ok && (result.status === 0 || result.status === 401 || result.status === 403 || result.status === 404)) {
          // Fall back to DOM only for connectivity/auth weirdness, not for logical errors.
          const domRes = await sendViaDom();
          if (domRes.ok) result = domRes;
        }
      } else {
        result = await sendViaDom();
      }

      if (result && result.ok) {
        state.sentCount = Number(state.sentCount || 0) + 1;
        state.lastSentAt = now();
        state.observedRunning = false;
        state.forceIdle = false;
        state.awaitingRunSince = now();
        state.lastRunningSeenAt = 0;
        state.lastIdleSeenAt = 0;
        state.lastTerminal = null;
        state.lastReason = `Sent ${state.sentCount}/${state.maxSends} (${result.reason}). Waiting for next run/stop cycle...`;
        if (state.sentCount >= Number(state.maxSends || 0)) {
          state.enabled = false;
          state.lastReason = `Stopped: max sends reached (${state.sentCount}/${state.maxSends})`;
        }
        save();
        // Refresh state after send
        setTimeout(() => { pollApi(true).catch(() => {}); }, 800);
        setTimeout(() => { pollApi(true).catch(() => {}); }, 2500);
      } else {
        state.lastReason = (result && result.reason) || 'Send failed';
        warn('send failed', result);
      }
    } catch (e) {
      state.lastReason = 'Send failed: ' + (e && e.message ? e.message : String(e));
      warn('send exception', e);
    } finally {
      state.sending = false;
      save();
      render();
    }
  }

  function maybeAutoSend() {
    if (!state.enabled || state.sending) return;
    if (isExpired()) { stop('Stopped: time limit reached'); return; }
    const check = canAutoSendNow();
    if (check.ok) {
      log('auto-send trigger', { sessionId: state.sessionId, observedRunning: state.observedRunning, apiRunning: state.apiRunning, lastTerminal: state.lastTerminal });
      doSend(false);
      return;
    }
    // Keep status informative without spamming.
    if (state.enabled) {
      const rs = getRuntimeStatus();
      if (rs.working) {
        state.lastReason = rs.detail;
      } else if (check.reason) {
        state.lastReason = check.reason;
      }
      // Debug why not sending (visible in console)
      if (!rs.working) {
        try { console.debug('[AutoContinue] blocked:', check.reason, { apiAuth: isApiAuthoritative(), observedRunning: state.observedRunning, apiRunning: state.apiRunning, lastIdleSeenAt: state.lastIdleSeenAt, inbox: state.apiInboxCount, perm: state.apiPendingPermission, form: state.apiPendingForm, lastSentAt: state.lastSentAt }); } catch {}
      }
    }
  }

  function ensureStarted() { if (!state.startedAt) state.startedAt = now(); }
  function start() {
    state.message = messageEl.value;
    state.maxSends = Math.max(1, Number(maxEl.value || 1));
    state.durationMinutes = Math.max(1, Number(minutesEl.value || 1));
    state.autoEnabled = true;
    state.enabled = true;
    ensureStarted();
    state.armedAt = now();
    // Register this session for multi-session visibility.
    try {
      if (state.sessionId) {
        upsertTrackedSession({
          id: state.sessionId,
          title: state.sessionId,
          enabled: true,
          sentCount: Number(state.sendCount || 0),
          observedRunning: !!getRuntimeStatus().working,
          maxSends: Number(state.maxSends || 20),
          durationMinutes: Number(state.durationMinutes || 120),
          startedAt: state.startedAt || now(),
          message: state.message || '',
          forceIdle: !getRuntimeStatus().working,
          lastReason: 'Handled by current tab'
        });
        setGlobalEnabled(true);
        getSessionTitle(state.sessionId).then((title) => {
          if (title && state.sessionId) {
            upsertTrackedSession({ id: state.sessionId, title });
            try { renderMultiList(); } catch {}
          }
        }).catch(() => {});
      }
    } catch {}

    // Determine initial observed state.
    state.awaitingRunSince = 0;
    state.forceIdle = false;
    const rs = getRuntimeStatus();
    if (rs.working) {
      state.observedRunning = true;
      state.forceIdle = false;
      state.lastRunningSeenAt = now();
      state.lastIdleSeenAt = 0;
      state.lastReason = 'Armed: waiting for OpenCode to stop...';
    } else if (state.ignoreStop) {
      // Fallback/forced mode: allow after confirmed idle only.
      state.observedRunning = false;
      state.forceIdle = true;
      state.lastIdleSeenAt = state.lastIdleSeenAt || now();
      state.lastReason = 'Armed (ignore-stop): will send after confirmed idle...';
    } else if (isApiAuthoritative()) {
      // API confirms idle right now. User explicitly armed -> allow after confirmation window.
      state.observedRunning = false;
      state.forceIdle = true;
      state.lastIdleSeenAt = now();
      state.lastReason = 'Armed: OpenCode is idle (API). Sending after confirmation...';
    } else {
      // DOM-only / unknown API.
      const dom = uiRunningDom();
      if (!dom.running && domQuietFor(8000)) {
        state.observedRunning = false;
        state.forceIdle = true;
        state.lastIdleSeenAt = now();
        state.lastReason = 'Armed: DOM shows idle. Sending after confirmation...';
      } else {
        state.observedRunning = false;
        state.forceIdle = false;
        state.lastIdleSeenAt = dom.running ? 0 : now();
        state.lastReason = dom.running ? 'Armed: waiting for OpenCode to stop...' : 'Armed: waiting for OpenCode to run, then stop...';
      }
    }
    save();
    pollApi(true).catch(() => {});
  }
  function stop(reason='Paused by user') { state.enabled = false; state.lastReason = reason; save(); }
  function reset() {
    state.sentCount = 0; state.startedAt = null; state.lastSentAt = null; state.observedRunning = false;
    state.forceIdle = false; state.awaitingRunSince = 0;
    state.lastRunningSeenAt = 0; state.lastIdleSeenAt = 0; state.lastTerminal = null; state.lastReason = 'Reset';
    save();
  }

  // ---------- UI ----------
  const panel = document.createElement('div');
  panel.id = 'oc-auto-continue-panel';
  panel.innerHTML = `
    <div class="ocac-shell">
      <div class="ocac-header">
        <div class="ocac-brand">
          <div class="ocac-orb" id="ocac-orb"></div>
          <div>
            <div class="ocac-title">OpenCode Auto Continue</div>
            <div class="ocac-sub" id="ocac-sub">Ready</div>
          </div>
        </div>
        <div class="ocac-actions">
          <button id="ocac-collapse" class="ocac-icon-btn" title="Collapse/Expand">▾</button>
          <button id="ocac-min" class="ocac-icon-btn" title="Minimize">-</button>
          <button id="ocac-fullscreen" class="ocac-icon-btn" title="Fullscreen">▢</button>
          <button id="ocac-close" class="ocac-icon-btn ocac-close-btn" title="Close">×</button>
        </div>
      </div>

      <div class="ocac-body">
        <div class="ocac-card ocac-conv-card">
          <div class="ocac-row" style="gap:8px; align-items:center;">
            <div style="min-width:0; flex:1;">
              <div class="ocac-card-label" style="margin-bottom:4px;">Conversation</div>
              <div class="ocac-conv" id="ocac-conv" title=""></div>
            </div>
            <div style="width:170px; flex:0 0 170px;">
              <div class="ocac-card-label" style="margin-bottom:4px;">Choose panel design</div>
              <select id="ocac-design">
                <option value="wide2">Wide 2-Column</option>
                <option value="mini">Mini + Expand</option>
              </select>
            </div>
          </div>
        </div>

        <div class="ocac-tabs" id="ocac-tabs">
          <button class="ocac-tab" data-tab="status">Status</button>
          <button class="ocac-tab" data-tab="message">Message</button>
          <button class="ocac-tab" data-tab="settings">Settings</button>
        </div>

        <div class="ocac-main-grid">
          <div class="ocac-left-col">
            <div class="ocac-card ocac-tab-status ocac-tab-settings">
              <div class="ocac-row">
                <div>
                  <div class="ocac-label-strong">Auto Continue</div>
                  <div class="ocac-muted">Send message when OpenCode truly stops</div>
                </div>
                <label class="ocac-switch">
                  <input id="ocac-enabled" type="checkbox">
                  <span class="ocac-slider"></span>
                </label>
              </div>
              <div class="ocac-row ocac-row-top">
                <div>
                  <div class="ocac-label-strong">Ignore stop detection</div>
                  <div class="ocac-muted">Fallback mode (still blocks when API says running)</div>
                </div>
                <label class="ocac-switch">
                  <input id="ocac-ignorestop" type="checkbox">
                  <span class="ocac-slider"></span>
                </label>
              </div>
            </div>

            <div class="ocac-grid ocac-tab-status ocac-tab-settings">
              <div class="ocac-card ocac-field">
                <label class="ocac-card-label" for="ocac-max">Max sends</label>
                <input id="ocac-max" type="number" min="1" max="9999">
              </div>
              <div class="ocac-card ocac-field">
                <label class="ocac-card-label" for="ocac-minutes">Duration (min)</label>
                <input id="ocac-minutes" type="number" min="1" max="100000">
              </div>
            </div>

            <div class="ocac-stats ocac-tab-status">
              <div class="ocac-stat-pill"><span class="ocac-stat-k">Sent</span><span class="ocac-stat-v"><b id="ocac-sent">0</b>/<span id="ocac-maxv">0</span></span></div>
              <div class="ocac-stat-pill"><span class="ocac-stat-k">Time left</span><span class="ocac-stat-v" id="ocac-left">-</span></div>
              <div class="ocac-stat-pill"><span class="ocac-stat-k">Last sent</span><span class="ocac-stat-v" id="ocac-last">-</span></div>
            </div>

            <div class="ocac-status-card ocac-tab-status" id="ocac-status-card">
              <div class="ocac-status-dot" id="ocac-status-dot"></div>
              <div class="ocac-status-text">
                <div class="ocac-status-title" id="ocac-status-title">Status</div>
                <div class="ocac-status" id="ocac-status">Ready</div>
              </div>
            </div>
          </div>

          <div class="ocac-right-col ocac-tab-message">
            <div class="ocac-card">
              <div class="ocac-msg-head">
                <label class="ocac-card-label" for="ocac-message" style="margin:0;">Custom message</label>
                <button id="ocac-edit-msg" class="ocac-mini-btn" type="button">Edit</button>
              </div>
              <div class="ocac-msg-preview" id="ocac-msg-preview"></div>
              <textarea id="ocac-message" rows="4" placeholder="Write the message to auto-send..."></textarea>
            </div>

            <div class="ocac-card" id="ocac-multi-card">
              <div class="ocac-row" style="gap:8px; align-items:center;">
                <div style="min-width:0; flex:1;">
                  <div class="ocac-label-strong">Multi-session</div>
                  <div class="ocac-muted" id="ocac-multi-sub">Track other sessions too (Add current / Refresh list, then Arm)</div>
                </div>
                <label class="ocac-switch">
                  <input id="ocac-multi-enabled" type="checkbox">
                  <span class="ocac-slider"></span>
                </label>
              </div>
              <div class="ocac-row" style="gap:6px; margin-top:8px; flex-wrap:wrap;">
                <button id="ocac-multi-add" class="ocac-mini-btn" type="button">Add current</button>
                <button id="ocac-multi-refresh" class="ocac-mini-btn" type="button">Refresh list</button>
                <button id="ocac-multi-run" class="ocac-mini-btn" type="button">Run now</button>
              </div>
              <div id="ocac-multi-list" style="margin-top:8px; max-height:120px; overflow:auto; font-size:9px; color:rgba(230,240,255,.82);"></div>
            </div>
          </div>
        </div>

        <div class="ocac-debug ocac-tab-status" id="ocac-debug"></div>

        <div class="ocac-buttons ocac-tab-status">
          <button id="ocac-start" class="ocac-btn ocac-btn-primary">Start</button>
          <button id="ocac-stop" class="ocac-btn ocac-btn-secondary">Stop</button>
          <button id="ocac-reset" class="ocac-btn ocac-btn-ghost">Reset</button>
          <button id="ocac-save" class="ocac-btn ocac-btn-ghost">Save</button>
          <button id="ocac-detect" class="ocac-btn ocac-btn-ghost">Detect</button>
          <button id="ocac-force" class="ocac-btn ocac-btn-warn">Force Send</button>
        </div>
      </div>
      <div class="ocac-resize-left" id="ocac-resize-left" title="Drag to resize width"></div>
      <div class="ocac-resize-bottom" id="ocac-resize-bottom" title="Drag to resize height"></div>
      <div class="ocac-resize-handle" id="ocac-resize" title="Drag to resize"></div>
    </div>`;

  document.documentElement.appendChild(panel);
  const launcher = document.createElement('button');
  launcher.id = 'ocac-launcher';
  launcher.className = 'ocac-launcher';
  launcher.title = 'Open Auto Continue';
  launcher.textContent = '◉';
  launcher.style.display = 'none';
  document.documentElement.appendChild(launcher);

  const el = (id) => panel.querySelector('#' + id);
  const enabledEl = el('ocac-enabled');
  const ignoreStopEl = el('ocac-ignorestop');
  const messageEl = el('ocac-message');
  const maxEl = el('ocac-max');
  const minutesEl = el('ocac-minutes');
  const designEl = el('ocac-design');

  function applyPanelSize() {
    const collapsed = panel.classList.contains('ocac-collapsed') || panel.classList.contains('ocac-minimized');
    panel.style.zoom = '';
    if (panel.classList.contains('ocac-fullscreen')) {
      panel.style.width = '';
      panel.style.height = '';
      panel.classList.remove('ocac-narrow');
      return;
    }
    if (collapsed) {
      panel.style.width = '';
      panel.style.height = '';
      panel.classList.remove('ocac-narrow');
      return;
    }
    const minW = 300, minH = 220;
    const maxW = Math.max(minW, window.innerWidth - 16);
    const maxH = Math.max(minH, window.innerHeight - 16);
    if (state.panelWidth) {
      const w = Math.max(minW, Math.min(maxW, Number(state.panelWidth) || 390));
      state.panelWidth = w;
      panel.style.width = w + 'px';
      panel.classList.toggle('ocac-narrow', w < 430);
    } else {
      panel.style.width = '';
      // apply narrow based on actual/default width
      const actualW = panel.getBoundingClientRect().width || 390;
      panel.classList.toggle('ocac-narrow', actualW < 430);
    }
    if (state.panelHeight) {
      const h = Math.max(minH, Math.min(maxH, Number(state.panelHeight) || 320));
      state.panelHeight = h;
      panel.style.height = h + 'px';
    } else {
      panel.style.height = '';
    }
  }

  function applyPanelDesign() {
    const design = ['wide2','mini'].includes(state.panelDesign) ? state.panelDesign : 'wide2';
    state.panelDesign = design;
    panel.classList.remove('design-wide2','design-mini');
    panel.classList.add('design-' + design);
    panel.dataset.tab = state.panelTab || 'status';
    if (designEl && designEl.value !== design) designEl.value = design;
    panel.querySelectorAll('.ocac-tab').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === (state.panelTab || 'status'));
    });
    // In non-tabbed modes, all sections visible by default via CSS.
    const preview = el('ocac-msg-preview');
    if (preview) {
      const msg = (state.message || '').trim();
      preview.textContent = msg ? msg.slice(0, 120) + (msg.length > 120 ? '...' : '') : '(empty message)';
      preview.title = msg;
    }
    const collapseBtn = el('ocac-collapse');
    if (collapseBtn) {
      const isMini = design === 'mini';
      collapseBtn.style.display = isMini ? '' : 'none';
      collapseBtn.textContent = panel.classList.contains('ocac-collapsed') ? '▸' : '▾';
    }
    applyPanelSize();
  }

  function render() {
    if (!panel.isConnected) return;
    applyPanelDesign();
    enabledEl.checked = !!state.autoEnabled;
    ignoreStopEl.checked = !!state.ignoreStop;
    if (document.activeElement !== messageEl) messageEl.value = state.message || '';
    if (document.activeElement !== maxEl) maxEl.value = String(state.maxSends ?? 20);
    if (document.activeElement !== minutesEl) minutesEl.value = String(state.durationMinutes ?? 120);
    el('ocac-sent').textContent = String(state.sentCount || 0);
    el('ocac-maxv').textContent = String(state.maxSends || 0);
    const left = msLeft();
    el('ocac-left').textContent = state.startedAt ? (left > 0 ? Math.ceil(left/60000) + ' min' : 'expired') : '-';
    el('ocac-last').textContent = fmtTime(state.lastSentAt);
    el('ocac-status').textContent = state.lastReason || '';
    const conv = (state.sessionId ? ('session:' + state.sessionId) : location.pathname) + (location.search || '');
    const convEl = el('ocac-conv');
    convEl.textContent = conv;
    convEl.title = location.href;

    const rs = getRuntimeStatus();
    const d = detectInfo();
    const apiAge = state.lastPollOkAt ? Math.round((now() - state.lastPollOkAt)/1000) + 's ago' : 'never';
    const evAge = state.lastEventAt ? Math.round((now() - state.lastEventAt)/1000) + 's ago' : 'never';
    const terminal = state.lastTerminal ? (state.lastTerminal.type.replace('session.execution.', '') + (state.lastTerminal.reason ? ':' + state.lastTerminal.reason : '')) : '-';
    el('ocac-debug').textContent =
      `API=${state.apiStatus} | ${state.sseStatus} | poll=${apiAge} ev=${evAge} | sess=${state.sessionId || '-'} running=${String(state.apiRunning)} perm=${state.apiPendingPermission} form=${state.apiPendingForm} inbox=${state.apiInboxCount} term=${terminal} | DOM: prompt=${d.prompt} stop=${d.stop} send=${d.send} domRun=${d.domRunning} quiet=${d.quietMs==null?'?':Math.round(d.quietMs/1000)+'s'}`;

    const startBtn = el('ocac-start');
    const stopBtn = el('ocac-stop');
    const statusCard = el('ocac-status-card');
    const orb = el('ocac-orb');
    const sub = el('ocac-sub');
    const dot = el('ocac-status-dot');

    const working = !!rs.working;
    const blocked = !!rs.blocked;
    const uncertain = !!rs.uncertain;
    // Start button reflects armed state only. Switch reflects Auto Continue config.
    startBtn.classList.toggle('is-active', !!state.enabled);
    startBtn.textContent = state.enabled ? 'Armed' : 'Start';
    stopBtn.classList.toggle('is-disabled-look', !state.enabled);
    statusCard.classList.toggle('is-running', working);
    statusCard.classList.toggle('is-armed', !!state.enabled && !working && !uncertain);
    statusCard.classList.toggle('is-off', !state.enabled);
    orb.className = 'ocac-orb ' + (working ? 'run' : (state.enabled ? (uncertain ? 'off' : 'armed') : 'off'));
    dot.className = 'ocac-status-dot ' + (working ? 'run' : (state.enabled ? (uncertain ? 'off' : 'armed') : 'off'));
    if (!state.autoEnabled) {
      sub.textContent = 'Auto Continue is off';
    } else if (!state.enabled) {
      sub.textContent = 'Auto Continue is on. Press Start to arm.';
    } else {
      sub.textContent = working ? rs.detail : (rs.detail + (state.observedRunning ? '' : ''));
    }
    el('ocac-status-title').textContent = rs.label || (working ? 'Working' : 'Available');
    try {
      const ml = el('ocac-multi-list');
      const ae = document.activeElement;
      if (!(ml && ae && ml.contains(ae))) renderMultiList();
    } catch {}
  }

  enabledEl.addEventListener('change', () => {
    state.autoEnabled = !!enabledEl.checked;
    if (!state.autoEnabled) {
      // Turning Auto Continue off also stops armed state.
      state.enabled = false;
      state.lastReason = 'Auto Continue off';
    } else {
      state.lastReason = state.enabled ? 'Auto Continue on (armed)' : 'Auto Continue on. Press Start to arm.';
    }
    save();
  });
  ignoreStopEl.addEventListener('change', () => { state.ignoreStop = ignoreStopEl.checked; state.lastReason = state.ignoreStop ? 'Ignore stop detection ON (API running still blocks)' : 'Ignore stop detection OFF'; save(); });
  el('ocac-save').addEventListener('click', () => { state.message = messageEl.value; state.maxSends = Math.max(1, Number(maxEl.value || 1)); state.durationMinutes = Math.max(1, Number(minutesEl.value || 1)); state.lastReason = 'Saved'; save(); });
  el('ocac-start').addEventListener('click', start);
  el('ocac-stop').addEventListener('click', () => stop('Paused by user'));
  el('ocac-reset').addEventListener('click', reset);
  el('ocac-detect').addEventListener('click', async () => {
    await pollApi(true);
    const d = detectInfo();
    const rs = getRuntimeStatus();
    state.lastReason = rs.label + ': ' + rs.detail;
    log('detect', { d, rs, state: { sessionId: state.sessionId, apiRunning: state.apiRunning, apiPendingPermission: state.apiPendingPermission, apiPendingForm: state.apiPendingForm, apiInboxCount: state.apiInboxCount, terminal: state.lastTerminal, apiStatus: state.apiStatus, sseStatus: state.sseStatus } });
    save(); render();
  });
  el('ocac-force').addEventListener('click', () => { state.message = messageEl.value; state.maxSends = Math.max(1, Number(maxEl.value || 1)); state.durationMinutes = Math.max(1, Number(minutesEl.value || 1)); save(); doSend(true); });
  el('ocac-min').addEventListener('click', () => {
    panel.classList.remove('ocac-fullscreen');
    panel.classList.toggle('ocac-minimized');
    applyPanelSize(); save();
  });
  el('ocac-fullscreen').addEventListener('click', () => {
    panel.classList.remove('ocac-minimized','ocac-collapsed');
    panel.classList.toggle('ocac-fullscreen');
    el('ocac-fullscreen').textContent = panel.classList.contains('ocac-fullscreen') ? '❐' : '▢';
    el('ocac-fullscreen').title = panel.classList.contains('ocac-fullscreen') ? 'Restore' : 'Fullscreen';
    applyPanelSize(); render();
  });
  el('ocac-close').addEventListener('click', () => {
    panel.style.display = 'none';
    launcher.style.display = 'flex';
  });
  launcher.addEventListener('click', () => {
    panel.style.display = '';
    launcher.style.display = 'none';
    render();
  });
  designEl.addEventListener('change', () => { state.panelDesign = designEl.value; save(); render(); });
  panel.querySelectorAll('.ocac-tab').forEach(btn => {
    btn.addEventListener('click', () => { state.panelTab = btn.getAttribute('data-tab') || 'status'; save(); render(); });
  });
  el('ocac-edit-msg').addEventListener('click', () => {
    state.panelTab = 'message';
    if (state.panelDesign === 'mini') panel.classList.remove('ocac-collapsed');
    save(); render();
    setTimeout(() => { try { messageEl.focus(); } catch {} }, 50);
  });
  el('ocac-collapse').addEventListener('click', () => { panel.classList.toggle('ocac-collapsed'); applyPanelDesign(); applyPanelSize(); });

  function renderMultiList() {
    const g = loadGlobal();
    const list = el('ocac-multi-list');
    const en = el('ocac-multi-enabled');
    if (en) en.checked = !!g.enabled;
    const sub = el('ocac-multi-sub');
    if (sub) sub.textContent = multi.lastSummary || (g.enabled ? 'Background tracking enabled' : 'Track other sessions too (Add current / Refresh list, then Arm)');
    if (!list) return;
    const sessions = g.sessions || [];
    if (!sessions.length) { list.innerHTML = '<div style="opacity:.7">No tracked sessions.</div>'; return; }
    list.innerHTML = sessions.map(item => {
      const title = (item.title || item.id || '').slice(0, 42);
      const meta = `${item.enabled ? 'on' : 'off'} • sent ${Number(item.sentCount||0)}/${Number(item.maxSends||state.maxSends||20)} • ${(item.lastReason||'').slice(0,36)}`;
      const editing = !!item._editing;
      return `<div style="padding:5px 0; border-top:1px dashed rgba(255,255,255,.08);">
        <div style="display:flex; gap:6px; align-items:flex-start;">
          <input type="checkbox" data-multi-toggle="${item.id}" ${item.enabled ? 'checked' : ''} style="margin-top:2px;">
          <div style="min-width:0; flex:1;">
            <div style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${(item.id||'').replace(/"/g,'&quot;')}">${title}</div>
            <div style="opacity:.72; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${meta}</div>
          </div>
          <button data-multi-edit="${item.id}" class="ocac-mini-btn" type="button">${editing ? 'Close' : 'Edit'}</button>
          <button data-multi-del="${item.id}" class="ocac-mini-btn" type="button">x</button>
        </div>
        ${editing ? `
        <div style="margin-top:6px; display:grid; gap:6px;">
          <textarea data-multi-msg="${item.id}" rows="2" style="width:100%; min-height:42px; font-size:9px;">${String(item.message||'').replace(/</g,'&lt;')}</textarea>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px;">
            <label style="font-size:8px; opacity:.8;">Max <input data-multi-max="${item.id}" type="number" min="1" value="${Number(item.maxSends||state.maxSends||20)}" style="width:100%;"></label>
            <label style="font-size:8px; opacity:.8;">Min <input data-multi-min="${item.id}" type="number" min="1" value="${Number(item.durationMinutes||state.durationMinutes||120)}" style="width:100%;"></label>
          </div>
          <div style="display:flex; gap:6px; flex-wrap:wrap;">
            <button data-multi-save="${item.id}" class="ocac-mini-btn" type="button">Save</button>
            <button data-multi-arm="${item.id}" class="ocac-mini-btn" type="button">Arm</button>
            <button data-multi-reset="${item.id}" class="ocac-mini-btn" type="button">Reset</button>
          </div>
        </div>` : ''}
      </div>`;
    }).join('');

    list.querySelectorAll('[data-multi-toggle]').forEach(cb => {
      cb.addEventListener('change', () => {
        const id = cb.getAttribute('data-multi-toggle');
        const g2 = loadGlobal();
        g2.sessions = (g2.sessions || []).map(x => x.id === id ? Object.assign({}, x, {
          enabled: cb.checked,
          startedAt: cb.checked ? (x.startedAt || now()) : x.startedAt,
          forceIdle: cb.checked ? (x.forceIdle || !x.observedRunning) : x.forceIdle,
          lastReason: cb.checked ? 'Armed (waiting for idle/send window)' : 'Disabled'
        }) : x);
        saveGlobal(g2); renderMultiList(); runMultiSessionManager(true).catch(()=>{});
      });
    });
    list.querySelectorAll('[data-multi-del]').forEach(btn => {
      btn.addEventListener('click', () => { removeTrackedSession(btn.getAttribute('data-multi-del')); renderMultiList(); });
    });
    list.querySelectorAll('[data-multi-edit]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-multi-edit');
        const g2 = loadGlobal();
        g2.sessions = (g2.sessions || []).map(x => x.id === id ? Object.assign({}, x, { _editing: !x._editing }) : x);
        saveGlobal(g2); renderMultiList();
      });
    });
    list.querySelectorAll('[data-multi-save]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-multi-save');
        const g2 = loadGlobal();
        g2.sessions = (g2.sessions || []).map(x => {
          if (x.id !== id) return x;
          const msg = list.querySelector(`[data-multi-msg="${CSS.escape(id)}"]`);
          const max = list.querySelector(`[data-multi-max="${CSS.escape(id)}"]`);
          const min = list.querySelector(`[data-multi-min="${CSS.escape(id)}"]`);
          return Object.assign({}, x, {
            message: msg ? msg.value : (x.message || ''),
            maxSends: max ? Math.max(1, Number(max.value||20)) : (x.maxSends||20),
            durationMinutes: min ? Math.max(1, Number(min.value||120)) : (x.durationMinutes||120),
            _editing: true,
            lastReason: 'Saved'
          });
        });
        saveGlobal(g2); renderMultiList();
      });
    });
    list.querySelectorAll('[data-multi-arm]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-multi-arm');
        const g2 = loadGlobal();
        g2.sessions = (g2.sessions || []).map(x => x.id === id ? Object.assign({}, x, { enabled: true, startedAt: x.startedAt || now(), observedRunning: false, forceIdle: true, lastReason: 'Armed (will send when idle confirmed)' }) : x);
        saveGlobal(g2); renderMultiList(); runMultiSessionManager(true).catch(()=>{});
      });
    });
    list.querySelectorAll('[data-multi-reset]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-multi-reset');
        const g2 = loadGlobal();
        g2.sessions = (g2.sessions || []).map(x => x.id === id ? Object.assign({}, x, { sentCount: 0, startedAt: now(), observedRunning: false, forceIdle: false, lastReason: 'Reset' }) : x);
        saveGlobal(g2); renderMultiList();
      });
    });
  }

  el('ocac-multi-enabled').addEventListener('change', () => { setGlobalEnabled(el('ocac-multi-enabled').checked); renderMultiList(); runMultiSessionManager(true).catch(()=>{}); });
  el('ocac-multi-add').addEventListener('click', async () => {
    if (!state.sessionId) { state.lastReason = 'No current session to track'; render(); return; }
    const title = await getSessionTitle(state.sessionId);
    upsertTrackedSession({ id: state.sessionId, title: title || state.sessionId, enabled: true, sentCount: 0, observedRunning: !!getRuntimeStatus().working, maxSends: Number(state.maxSends||20), durationMinutes: Number(state.durationMinutes||120), startedAt: now(), message: state.message || '' , forceIdle: !getRuntimeStatus().working, lastReason: !getRuntimeStatus().working ? 'Armed (idle now)' : 'Armed (waiting for stop)' });
    setGlobalEnabled(true);
    renderMultiList();
    runMultiSessionManager(true).catch(()=>{});
  });
  el('ocac-multi-refresh').addEventListener('click', async () => {
    const list = await listRecentSessions();
    const g = loadGlobal();
    const existing = g.sessions || [];
    for (const sItem of list.slice(0, 8)) {
      if (!existing.find(x => x.id === sItem.id)) existing.push({ id: sItem.id, title: sItem.title || sItem.id, directory: sItem.directory || '', enabled: false, sentCount: 0, observedRunning: false, maxSends: Number(state.maxSends||20), durationMinutes: Number(state.durationMinutes||120), startedAt: null, message: state.message || '', lastReason: 'Loaded (edit/arm to use)' });
      else {
        const ex = existing.find(x => x.id === sItem.id);
        if (ex && !ex.title) ex.title = sItem.title || ex.id;
        if (ex && !ex.directory) ex.directory = sItem.directory || '';
      }
    }
    g.sessions = existing.slice(0, 20);
    saveGlobal(g);
    renderMultiList();
  });
  el('ocac-multi-run').addEventListener('click', () => { runMultiSessionManager(true).catch(()=>{}); });

  // Resize (OS-window style): left=width, bottom=height, corner=both
  (() => {
    const corner = el('ocac-resize');
    const left = el('ocac-resize-left');
    const bottom = el('ocac-resize-bottom');
    let resizing = false, sx=0, sy=0, sw=0, sh=0, mode='corner';

    function begin(e, m) {
      if (panel.classList.contains('ocac-collapsed') || panel.classList.contains('ocac-minimized')) return;
      resizing = true; mode = m;
      sx = e.clientX; sy = e.clientY;
      const r = panel.getBoundingClientRect();
      sw = r.width; sh = r.height;
      // Only lock the dimension being resized. Width-only drag keeps height auto.
      if ((mode === 'left' || mode === 'corner') && !state.panelWidth) state.panelWidth = Math.round(sw);
      if ((mode === 'bottom' || mode === 'corner') && !state.panelHeight) state.panelHeight = Math.round(sh);
      e.preventDefault(); e.stopPropagation();
      panel.classList.add('ocac-resizing');
    }
    if (corner) corner.addEventListener('mousedown', (e) => begin(e, 'corner'));
    if (left) left.addEventListener('mousedown', (e) => begin(e, 'left'));
    if (bottom) bottom.addEventListener('mousedown', (e) => begin(e, 'bottom'));

    window.addEventListener('mousemove', (e) => {
      if (!resizing) return;
      const dx = sx - e.clientX; // dragging left increases width (panel anchored right)
      const dy = sy - e.clientY; // dragging up increases height (panel anchored bottom)
      const minW = 300, minH = 220;
      const maxW = Math.max(minW, window.innerWidth - 16);
      const maxH = Math.max(minH, window.innerHeight - 16);
      if (mode === 'left' || mode === 'corner') {
        state.panelWidth = Math.round(Math.max(minW, Math.min(maxW, sw + dx)));
      }
      if (mode === 'bottom' || mode === 'corner') {
        state.panelHeight = Math.round(Math.max(minH, Math.min(maxH, sh + dy)));
      }
      applyPanelSize();
    });
    window.addEventListener('mouseup', () => {
      if (!resizing) return;
      resizing = false;
      panel.classList.remove('ocac-resizing');
      save();
    });
  })();

  // Drag (anywhere on panel, except interactive controls)
  (() => {
    let dragging=false, sx=0, sy=0, sr=0, sb=0;
    panel.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (panel.classList.contains('ocac-fullscreen')) return;
      const t = e.target;
      if (t.closest('button, input, textarea, select, option, label, a, .ocac-resize-handle, .ocac-resize-left, .ocac-resize-bottom, .ocac-switch, .ocac-tab')) return;
      // allow drag from anywhere else (header, cards, empty areas, status text etc.)
      dragging=true; sx=e.clientX; sy=e.clientY;
      const r=panel.getBoundingClientRect(); sr=window.innerWidth-r.right; sb=window.innerHeight-r.bottom;
      panel.classList.add('ocac-dragging');
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      panel.style.right = Math.max(8, sr - (e.clientX-sx)) + 'px';
      panel.style.bottom = Math.max(8, sb - (e.clientY-sy)) + 'px';
      panel.style.left = 'auto'; panel.style.top = 'auto';
    });
    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging=false;
      panel.classList.remove('ocac-dragging');
    });
  })();

  function handleUrlChange() {
    const newKey = key();
    const newSession = sessionIdFromLocation();
    if (newKey !== state.currentKey || newSession !== state.sessionId) {
      log('conversation changed', { from: state.sessionId, to: newSession, key: newKey });
      load();
      render();
      connectApi();
    }
  }

  function injectBridgeFallback() {
    try {
      if (window.__ocacBridgeFallbackInjected) return;
      window.__ocacBridgeFallbackInjected = true;
      if (document.getElementById('ocac-bridge-fallback')) return;
      const src = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL) ? chrome.runtime.getURL('bridge-main.js') : '';
      if (!src) return;
      const s = document.createElement('script');
      s.id = 'ocac-bridge-fallback';
      s.src = src;
      s.async = false;
      (document.documentElement || document.head || document.body).appendChild(s);
    } catch {}
  }

  function connectApi() {
    state.sessionId = sessionIdFromLocation();
    if (!state.bridgeReady) {
      bridgePost({ type: 'ping', id: 'ping_' + Math.random().toString(36).slice(2) });
      // Fallback: inject bridge as page script if manifest MAIN world didn't run.
      setTimeout(() => { if (!state.bridgeReady) injectBridgeFallback(); }, 300);
      setTimeout(() => { if (!state.bridgeReady) injectBridgeFallback(); }, 1500);
    }
    if (state.sessionId) {
      startSse();
      pollApi(true).catch(() => {});
    } else {
      state.apiStatus = 'API: no session in URL';
      state.sseStatus = 'SSE: waiting for session URL';
      render();
    }
  }

  function tick() {
    handleUrlChange();

    // DOM running observation (useful for fallback / UI when no API)
    const dom = uiRunningDom();
    if (dom.running) {
      state.lastDomActivityAt = state.lastDomActivityAt || now();
      // If no API authority, treat DOM running as observed running.
      if (!isApiAuthoritative()) {
        state.observedRunning = true;
        state.lastRunningSeenAt = now();
        if (state.lastIdleSeenAt !== 0) state.lastIdleSeenAt = 0;
      }
    } else {
      if (!isApiAuthoritative() && state.lastIdleSeenAt === 0) state.lastIdleSeenAt = now();
    }

    // Periodic API refresh / SSE reconnect
    if (state.sessionId) {
      const sincePoll = now() - (state.lastPollAt || 0);
      if (sincePoll > 8000) pollApi(false).catch(() => {});
      if (state.bridgeReady) {
        const sinceEvent = now() - (state.lastEventAt || 0);
        if (!state.sseConnected && sinceEvent > 15000) {
          startSse();
        }
      }
    } else if (!state.bridgeReady) {
      // keep trying ping
      bridgePost({ type: 'ping', id: 'ping_' + Math.random().toString(36).slice(2) });
    }

    maybeAutoSend();
    runMultiSessionManager(false).catch(() => {});
    render();
  }

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      const t = m.target;
      if (panel.contains(t)) continue;
      state.lastDomActivityAt = now();
      break;
    }
  });

  async function init() {
    load();
    render();
    window.addEventListener('message', (ev) => {
      try { handleBridgeMessage(ev.data); } catch (e) { warn('bridge message error', e); }
    });
    observer.observe(document.body || document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
    connectApi();
    setInterval(tick, 1500);
    window.addEventListener('popstate', handleUrlChange);
    window.addEventListener('hashchange', handleUrlChange);
    // SPA URL changes may not fire popstate; patch history lightly
    try {
      const _push = history.pushState; history.pushState = function(...args){ const r=_push.apply(this,args); setTimeout(handleUrlChange, 0); setTimeout(handleUrlChange, 250); return r; };
      const _replace = history.replaceState; history.replaceState = function(...args){ const r=_replace.apply(this,args); setTimeout(handleUrlChange, 0); setTimeout(handleUrlChange, 250); return r; };
    } catch {}
    log('loaded', { version: '0.4.7', key: key(), sessionId: state.sessionId });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

