(() => {
  if (window.__ocacBridgeMainLoaded) return;
  window.__ocacBridgeMainLoaded = true;

  const SRC_IN = 'ocac-content';
  const SRC_OUT = 'ocac-bridge';
  let lastAuth = '';
  const sse = new Map();

  function captureAuthFromUrl() {
    try {
      const p = new URLSearchParams(location.search);
      const tok = p.get('auth_token') || p.get('authToken') || p.get('password');
      if (!tok) return;
      const candidates = [];
      candidates.push(tok);
      try { candidates.push(decodeURIComponent(tok)); } catch {}
      try { candidates.push(atob(tok)); } catch {}
      try { candidates.push(atob(tok.replace(/-/g,'+').replace(/_/g,'/'))); } catch {}
      for (const c of candidates) {
        if (!c) continue;
        // maybe JSON
        try {
          const obj = JSON.parse(c);
          const pw = (obj && (obj.password || (obj.http && obj.http.password) || obj.token || obj.auth)) || '';
          if (typeof pw === 'string' && pw.length >= 8) {
            lastAuth = 'Basic ' + btoa('opencode:' + pw);
            return;
          }
        } catch {}
        // maybe "user:password"
        if (c.includes(':') && !c.includes('{') && c.length < 300) {
          const parts = c.split(':');
          const pw = parts.slice(1).join(':');
          if (pw.length >= 8) { lastAuth = 'Basic ' + btoa('opencode:' + pw); return; }
        }
        // plain password
        if (!c.includes('{') && !c.includes(' ') && c.length >= 8 && c.length < 200) {
          lastAuth = 'Basic ' + btoa('opencode:' + c);
          return;
        }
      }
    } catch {}
  }

  function post(msg) {
    try { window.postMessage(Object.assign({ source: SRC_OUT }, msg), '*'); } catch {}
  }

  function getHeaderValue(headers, name) {
    if (!headers) return '';
    const needle = String(name).toLowerCase();
    try {
      if (headers instanceof Headers) return headers.get(name) || headers.get(needle) || '';
      if (Array.isArray(headers)) {
        for (const item of headers) {
          if (!item) continue;
          const k = String(item[0] || '').toLowerCase();
          if (k === needle) return String(item[1] || '');
        }
        return '';
      }
      if (typeof headers === 'object') {
        for (const k of Object.keys(headers)) {
          if (k.toLowerCase() === needle) return String(headers[k] || '');
        }
      }
    } catch {}
    return '';
  }

  function captureAuthFromInit(init, input) {
    try {
      let auth = '';
      if (init && init.headers) auth = getHeaderValue(init.headers, 'authorization');
      if (!auth && input && typeof Request !== 'undefined' && input instanceof Request) {
        auth = getHeaderValue(input.headers, 'authorization');
      }
      if (auth && auth.toLowerCase().startsWith('basic ')) {
        if (auth !== lastAuth) {
          lastAuth = auth;
          post({ type: 'auth', ok: true });
        }
      }
    } catch {}
  }

  function findPasswordFromStorage() {
    try {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k) keys.push(k);
      }
      keys.sort((a,b) => (b.includes('server')?1:0) - (a.includes('server')?1:0));
      for (const k of keys) {
        let v = '';
        try { v = localStorage.getItem(k) || ''; } catch { continue; }
        if (!v || v.length < 10) continue;
        try {
          const obj = JSON.parse(v);
          const found = findPasswordInObject(obj, 0);
          if (found) return found;
        } catch {}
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
      if (typeof obj.password === 'string' && obj.password.length >= 8 && obj.password.length < 200) {
        const hasUrl = typeof obj.url === 'string' || typeof obj.origin === 'string' || typeof obj.href === 'string';
        const looksServer = hasUrl || ('type' in obj) || ('http' in obj);
        if (looksServer) return obj.password;
      }
      for (const k of Object.keys(obj)) {
        const v = obj[k];
        if (v && typeof v === 'object') {
          const r = findPasswordInObject(v, depth + 1);
          if (r) return r;
        }
      }
      if (typeof obj.password === 'string' && obj.password.length >= 8 && obj.password.length < 200) return obj.password;
    }
    return '';
  }

  function getAuthHeader() {
    if (lastAuth) return lastAuth;
    const pw = findPasswordFromStorage();
    if (pw) {
      try { lastAuth = 'Basic ' + btoa('opencode:' + pw); } catch {}
    }
    return lastAuth;
  }

  function mergeHeaders(initHeaders, auth) {
    const h = new Headers();
    try {
      if (initHeaders) {
        const src = initHeaders instanceof Headers ? initHeaders : new Headers(initHeaders);
        src.forEach((v, k) => h.set(k, v));
      }
    } catch {
      try {
        if (initHeaders && typeof initHeaders === 'object') {
          for (const k of Object.keys(initHeaders)) h.set(k, String(initHeaders[k]));
        }
      } catch {}
    }
    const finalAuth = auth || getAuthHeader();
    if (finalAuth && !h.has('authorization')) h.set('authorization', finalAuth);
    return h;
  }

  async function readBodyText(res) {
    try { return await res.clone().text(); } catch { return ''; }
  }

  async function doApi(req) {
    const id = req.id;
    try {
      const url = req.url;
      const method = String(req.method || 'GET').toUpperCase();
      const headers = mergeHeaders(req.headers || {}, lastAuth);
      if (req.body != null && !headers.has('content-type')) headers.set('content-type', 'application/json');
      const init = { method, headers, credentials: 'include' };
      if (req.body != null && method !== 'GET' && method !== 'HEAD') {
        init.body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      }
      const res = await fetch(url, init);
      const text = await readBodyText(res);
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch {}
      post({ type: 'api:result', id, ok: res.ok, status: res.status, text, json, url, method });
    } catch (e) {
      post({ type: 'api:result', id, ok: false, status: 0, error: e && e.message ? e.message : String(e), url: req.url, method: req.method || 'GET' });
    }
  }

  function stopSse(key, reason) {
    const entry = sse.get(key);
    if (!entry) return;
    sse.delete(key);
    try { entry.controller.abort(reason || 'stopped'); } catch {}
  }

  async function startSse(req) {
    const key = String(req.key || 'default');
    stopSse(key, 'restart');
    const controller = new AbortController();
    sse.set(key, { controller, url: req.url });
    post({ type: 'sse:status', key, status: 'connecting', url: req.url });
    try {
      const headers = mergeHeaders(req.headers || {}, lastAuth);
      if (!headers.has('accept')) headers.set('accept', 'text/event-stream');
      const res = await fetch(req.url, { method: 'GET', headers, credentials: 'include', signal: controller.signal });
      if (!res.ok) {
        const text = await readBodyText(res);
        post({ type: 'sse:status', key, status: 'error', httpStatus: res.status, error: text.slice(0, 500) || ('HTTP ' + res.status) });
        stopSse(key, 'http_error');
        return;
      }
      post({ type: 'sse:status', key, status: 'open', httpStatus: res.status });
      const reader = res.body && res.body.getReader ? res.body.getReader() : null;
      if (!reader) {
        const text = await readBodyText(res);
        parseSseText(key, text);
        post({ type: 'sse:status', key, status: 'closed' });
        stopSse(key, 'no_reader');
        return;
      }
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const chunk = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          handleSseChunk(key, chunk);
        }
        if (buf.length > 256 * 1024) buf = buf.slice(-128 * 1024);
      }
      if (buf.trim()) handleSseChunk(key, buf);
      post({ type: 'sse:status', key, status: 'closed' });
      stopSse(key, 'eof');
    } catch (e) {
      if (e && e.name === 'AbortError') {
        post({ type: 'sse:status', key, status: 'aborted' });
        return;
      }
      post({ type: 'sse:status', key, status: 'error', error: e && e.message ? e.message : String(e) });
      stopSse(key, 'error');
    }
  }

  function parseSseText(key, text) {
    const chunks = String(text || '').replace(/\r\n/g, '\n').split('\n\n');
    for (const chunk of chunks) handleSseChunk(key, chunk);
  }

  function handleSseChunk(key, chunk) {
    if (!chunk) return;
    const lines = chunk.split('\n');
    const dataLines = [];
    let eventName = '';
    for (const line of lines) {
      if (!line) continue;
      if (line.startsWith(':')) { post({ type: 'sse:comment', key, comment: line.slice(1).trim() }); continue; }
      if (line.startsWith('event:')) { eventName = line.slice(6).trim(); continue; }
      if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (!dataLines.length) return;
    const dataStr = dataLines.join('\n');
    let data = null;
    try { data = JSON.parse(dataStr); } catch {}
    post({ type: 'sse:event', key, eventName, data, raw: data == null ? dataStr.slice(0, 2000) : undefined });
  }

  // Hook fetch to capture auth headers used by the app.
  const origFetch = window.fetch.bind(window);
  window.fetch = function(input, init) {
    try {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      if (String(url).includes('/api/')) captureAuthFromInit(init, input);
    } catch {}
    return origFetch(input, init);
  };

  captureAuthFromUrl();

  window.addEventListener('message', (ev) => {
    const msg = ev && ev.data;
    if (!msg || msg.source !== SRC_IN) return;
    if (msg.type === 'ping') {
      const auth = getAuthHeader();
      post({ type: 'pong', id: msg.id, hasAuth: !!auth, href: location.href });
      return;
    }
    if (msg.type === 'api') { doApi(msg); return; }
    if (msg.type === 'sseStart') { startSse(msg); return; }
    if (msg.type === 'sseStop') { stopSse(String(msg.key || 'default'), 'stop'); post({ type: 'sse:status', key: String(msg.key || 'default'), status: 'stopped' }); return; }
  });

  post({ type: 'ready', hasAuth: !!getAuthHeader(), href: location.href });
})();