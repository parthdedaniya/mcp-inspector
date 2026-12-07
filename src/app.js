/* ============================================================================
 * MCP Inspector — app.js (browser UI)
 * ----------------------------------------------------------------------------
 * Depends on window.MCP (from mcp-client.js). No other dependencies.
 * All state lives here; the client (mcp-client.js) knows nothing about DOM.
 * ========================================================================== */
(function () {
  'use strict';

  var MCP = window.MCP;
  var $ = function (sel) { return document.querySelector(sel); };
  var $$ = function (sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); };

  var RECENTS_KEY = 'mcp-inspector-recent';
  var MAX_RECENTS = 8;

  /* DEPLOYED PROXY — set this to the Render proxy URL when it exists.
     (One line: change only the value between the quotes.) */
  var DEFAULT_PROXY_URL = 'https://mcp-inspector-proxy.onrender.com';

  var PROXY_KEY = 'mcp-inspector-proxy-url';
  var TOKEN_KEY = 'mcp-inspector-access-token';

  var state = {
    client: null,
    connecting: false,
    activeTab: 'tools',
    logEntries: [],
    selectedTool: null,
    selectedPrompt: null,
    toolForm: null,      // { getValues, setValues }
    toolRawMode: false,
    promptForm: null,
    lastToolResult: null
  };

  /* ------------------------------------------------------------------ */
  /* Helpers                                                             */
  /* ------------------------------------------------------------------ */

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function el(tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined) e.innerHTML = html;
    return e;
  }

  function timeStr(iso) {
    try { return new Date(iso).toLocaleTimeString([], { hour12: false }); } catch (e) { return iso; }
  }

  function copyText(text, btn) {
    function done() {
      if (!btn) return;
      var old = btn.textContent;
      btn.textContent = 'Copied';
      setTimeout(function () { btn.textContent = old; }, 1200);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
    } else { fallbackCopy(text); done(); }
  }
  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* ignore */ }
    document.body.removeChild(ta);
  }

  function toast(msg) {
    var t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(function () { t.classList.remove('show'); }, 2600);
  }

  /* ------------------------------------------------------------------ */
  /* JSON syntax highlighting (hand-rolled, zero deps)                   */
  /*                                                                    */
  /* Safety rule: every chunk of text is HTML-escaped as it is emitted, */
  /* so hostile input (a closing script tag, an img with onerror=...)   */
  /* renders as text and can never execute. Tokenizing runs on the raw   */
  /* JSON string, never on escaped text, so entities can never confuse   */
  /* the lexer. NOTE: this comment must never contain the literal       */
  /* closing-script sequence, or the inlined build breaks.              */
  /* ------------------------------------------------------------------ */

  // Pretty-printed JSON is capped: highlighting a giant payload must never
  // freeze the UI. Callers show a truncation note when truncated is true.
  var JSON_HIGHLIGHT_LIMIT = 200 * 1024; // chars

  function byteLen(s) {
    try { return new TextEncoder().encode(s).length; } catch (e) { return String(s).length; }
  }
  function formatBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) {
      var kb = (n / 1024).toFixed(1).replace(/\.0$/, '');
      return kb + ' KB';
    }
    var mb = (n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '');
    return mb + ' MB';
  }

  // Escape + tokenize one pretty-printed JSON string into HTML spans.
  // Returns { html, truncated }. Tokens: tok-key, tok-str, tok-num,
  // tok-bool, tok-null, tok-punc (braces, commas, colons, whitespace).
  function highlightJsonText(jsonText) {
    var text = String(jsonText);
    var truncated = false;
    if (text.length > JSON_HIGHLIGHT_LIMIT) {
      // Cut at a line boundary near the limit so we never split a token;
      // fall back to a hard cut when one value spans the whole limit
      // (e.g. a single 300 KB string has no line break to cut at).
      var cut = text.lastIndexOf('\n', JSON_HIGHLIGHT_LIMIT);
      if (cut < JSON_HIGHLIGHT_LIMIT / 2) cut = JSON_HIGHLIGHT_LIMIT;
      text = text.slice(0, cut);
      truncated = true;
    }
    // Groups: 1 = string, 2 = whitespace before a colon, 3 = colon,
    // 4 = true/false/null. The string alternative runs first, so keywords
    // and numbers inside strings are never matched as tokens.
    var re = /("(?:\\.|[^"\\])*")(\s*)(:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
    var out = '';
    var last = 0;
    var m;
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) {
        out += '<span class="tok-punc">' + escapeHtml(text.slice(last, m.index)) + '</span>';
      }
      if (m[1] !== undefined) {
        if (m[3] === ':') {
          out += '<span class="tok-key">' + escapeHtml(m[1]) + '</span>' +
            escapeHtml(m[2]) + '<span class="tok-punc">:</span>';
        } else {
          out += '<span class="tok-str">' + escapeHtml(m[1]) + '</span>';
        }
      } else if (m[4] !== undefined) {
        out += m[4] === 'null'
          ? '<span class="tok-null">null</span>'
          : '<span class="tok-bool">' + m[4] + '</span>';
      } else {
        out += '<span class="tok-num">' + escapeHtml(m[0]) + '</span>';
      }
      last = m.index + m[0].length;
    }
    if (last < text.length) {
      out += '<span class="tok-punc">' + escapeHtml(text.slice(last)) + '</span>';
    }
    return { html: out, truncated: truncated };
  }

  // Highlight any value as JSON. A string is parsed first: JSON text is
  // highlighted, anything else renders as escaped plain text (plain: true).
  // Returns { html, truncated, plain }.
  function highlightJson(value) {
    if (typeof value === 'string') {
      try {
        return highlightJsonText(JSON.stringify(JSON.parse(value), null, 2));
      } catch (e) {
        return { html: escapeHtml(value), truncated: false, plain: true };
      }
    }
    var text;
    try {
      text = JSON.stringify(value, null, 2);
    } catch (e) {
      return { html: escapeHtml(String(value)), truncated: false, plain: true };
    }
    if (text === undefined) text = String(value);
    return highlightJsonText(text);
  }

  // A <pre> for one content text block: highlighted when the text parses
  // as JSON, plain text otherwise. Error blocks stay plain (red styling).
  // note: muted truncation note shown when the highlighted JSON was capped.
  function textBlock(text, isError, note) {
    var pre = document.createElement('pre');
    pre.className = 'result-text' + (isError ? ' is-error' : '');
    if (isError) {
      pre.textContent = text;
      return pre;
    }
    var r = highlightJson(text);
    if (r.plain) {
      pre.textContent = text;
      return pre;
    }
    pre.innerHTML = r.html;
    if (r.truncated) {
      var wrap = document.createElement('div');
      wrap.appendChild(pre);
      wrap.appendChild(el('div', 'trunc-note', note || 'Truncated — showing the first ~200 KB.'));
      return wrap;
    }
    return pre;
  }

  /* ------------------------------------------------------------------ */
  /* Proxy URL + access token (localStorage)                             */
  /* ------------------------------------------------------------------ */

  function loadStored(key) {
    try { return localStorage.getItem(key) || ''; } catch (e) { return ''; }
  }
  function saveStored(key, value) {
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    } catch (e) { /* ignore */ }
  }
  function currentProxyUrl() {
    var el = $('#proxy-input');
    return el ? el.value.trim() : '';
  }
  function currentManualToken() {
    var el = $('#token-input');
    return el ? el.value.trim() : '';
  }
  function hostOf(url) {
    try { return new URL(url).hostname; } catch (e) { return url; }
  }

  /* ------------------------------------------------------------------ */
  /* Auth state (OAuth sign-in / manual token)                           */
  /* ------------------------------------------------------------------ */

  function oauth() { return window._mcpOAuth || null; }

  // Headers function for transports: re-reads the token on every request,
  // so a token refreshed after a 401 is used on the retry. A pasted
  // manual token wins over a stored OAuth token.
  function authHeadersFor(serverUrl) {
    return function () {
      var t = currentManualToken() || (oauth() && oauth().getAccessToken(serverUrl));
      return t ? { Authorization: 'Bearer ' + t } : {};
    };
  }

  function renderAuthState(serverUrl) {
    var row = $('#auth-row');
    var text = $('#auth-state-text');
    var o = oauth();
    var stored = o && serverUrl ? o.getStoredToken(serverUrl) : null;
    if (stored) {
      text.textContent = 'Signed in to ' + hostOf(serverUrl);
      row.style.display = 'flex';
    } else if (currentManualToken()) {
      text.textContent = 'Access token set';
      row.style.display = 'flex';
    } else {
      row.style.display = 'none';
    }
  }

  function signOutCurrent() {
    var url = $('#url-input').value.trim();
    var o = oauth();
    if (o && url) o.signOut(url);
    $('#token-input').value = '';
    saveStored(TOKEN_KEY, '');
    renderAuthState(url);
    toast('Signed out');
  }

  // Start the OAuth redirect flow for a server. Resolves to 'signin'
  // (redirect started — the page is about to navigate away) or 'fail'
  // (the server cannot be signed into this way).
  function startSignInFlow(serverUrl, proxyUrl) {
    var o = oauth();
    if (!o) return Promise.resolve('fail');
    toast('Signing you in via the server\u2019s login\u2026');
    return o.startSignIn(serverUrl, proxyUrl).then(function () {
      return 'signin';
    }).catch(function () {
      return 'fail';
    });
  }

  function makeAuthHandler(serverUrl, proxyUrl, manualToken) {
    return {
      handleUnauthorized: function () {
        // A pasted token is the fallback: use it, never start a redirect.
        if (manualToken) return Promise.resolve('fail');
        var o = oauth();
        if (!o) return Promise.resolve('fail');
        var stored = o.getStoredToken(serverUrl);
        if (stored && stored.refresh_token) {
          return o.refreshAccessToken(serverUrl, proxyUrl).then(function () {
            return 'retry';
          }).catch(function () {
            o.clearTokens(serverUrl);
            return startSignInFlow(serverUrl, proxyUrl);
          });
        }
        return startSignInFlow(serverUrl, proxyUrl);
      }
    };
  }

  /* ------------------------------------------------------------------ */
  /* Connection status                                                   */
  /* ------------------------------------------------------------------ */

  function setStatus(mode, label) {
    var pill = $('#status-pill');
    pill.className = 'pill ' + mode;
    pill.textContent = label;
    $('#btn-connect').textContent = (mode === 'connected') ? 'Disconnect' : 'Connect';
    $('#server-card').style.display = (mode === 'connected') ? 'block' : 'none';
    $('#tabs-section').style.display = (mode === 'connected') ? 'block' : 'none';
    if (mode !== 'connected') {
      $('#empty-state').style.display = 'block';
    } else {
      $('#empty-state').style.display = 'none';
    }
  }

  function setConnecting(b, label) {
    state.connecting = b;
    $('#btn-connect').disabled = b;
    $('#btn-demo').disabled = b;
    var demo2 = $('#btn-demo-2');
    if (demo2) demo2.disabled = b;
    if (b) setStatus('connecting', label || 'Connecting…');
  }

  /* ------------------------------------------------------------------ */
  /* Recent servers (localStorage)                                       */
  /* ------------------------------------------------------------------ */

  function loadRecents() {
    try { return JSON.parse(localStorage.getItem(RECENTS_KEY) || '[]'); } catch (e) { return []; }
  }
  function saveRecent(url, transport) {
    if (!url) return;
    var list = loadRecents().filter(function (r) { return r.url !== url; });
    list.unshift({ url: url, transport: transport, ts: Date.now() });
    try { localStorage.setItem(RECENTS_KEY, JSON.stringify(list.slice(0, MAX_RECENTS))); } catch (e) { /* ignore */ }
  }
  function renderRecents() {
    var list = loadRecents();
    var wrap = $('#recents');
    wrap.innerHTML = '';
    if (!list.length) { wrap.style.display = 'none'; return; }
    wrap.style.display = 'flex';
    list.forEach(function (r) {
      var chip = el('button', 'chip', escapeHtml(r.url));
      chip.type = 'button';
      chip.title = r.transport;
      chip.addEventListener('click', function () {
        $('#url-input').value = r.url;
        $('#transport-select').value = r.transport || 'auto';
      });
      wrap.appendChild(chip);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Log                                                                 */
  /* ------------------------------------------------------------------ */

  function onLog(entry) {
    state.logEntries.push(entry);
    if (state.activeTab === 'log') renderLog();
    var count = $('#log-count');
    if (count) count.textContent = state.logEntries.length;
  }

  function renderLog() {
    var list = $('#log-list');
    list.innerHTML = '';
    if (!state.logEntries.length) {
      list.innerHTML = '<p class="muted">No messages yet. Connect to a server and the full JSON-RPC transcript appears here.</p>';
      return;
    }
    state.logEntries.forEach(function (entry, i) {
      var row = el('div', 'log-row');
      var head = el('div', 'log-head');
      var arrow = entry.dir === 'out' ? '→' : '←';
      head.innerHTML =
        '<span class="log-time">' + escapeHtml(timeStr(entry.ts)) + '</span>' +
        '<span class="log-dir ' + (entry.dir === 'out' ? 'out' : 'in') + '">' + arrow + '</span>' +
        '<span class="log-method">' + escapeHtml(entry.method || '') + '</span>';
      var copyBtn = el('button', 'mini-btn', 'Copy');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', function () { copyText(JSON.stringify(entry.payload, null, 2), copyBtn); });
      head.appendChild(copyBtn);
      row.appendChild(head);
      var det = document.createElement('details');
      det.className = 'log-details';
      var sum = document.createElement('summary');
      sum.textContent = entry.dir === 'out' ? 'Request JSON' : 'Response JSON';
      det.appendChild(sum);
      var pre = document.createElement('pre');
      pre.textContent = JSON.stringify(entry.payload, null, 2);
      det.appendChild(pre);
      row.appendChild(det);
      list.appendChild(row);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Form generator — JSON Schema -> form, and back                      */
  /* ------------------------------------------------------------------ */

  // Build a form for an object schema into `container`.
  // Returns { getValues(): object, setValues(obj): void }.
  function buildForm(schema, container) {
    container.innerHTML = '';
    var fields = []; // {name, type, input/inputs, enumValues}
    var props = (schema && schema.properties) || {};
    var required = (schema && schema.required) || [];
    var names = Object.keys(props);

    if (!names.length) {
      container.innerHTML = '<p class="muted">This takes no arguments.</p>';
      return {
        getValues: function () { return {}; },
        setValues: function () {}
      };
    }

    names.forEach(function (name) {
      var def = props[name] || {};
      var type = def.type || 'string';
      var isReq = required.indexOf(name) !== -1;
      var wrap = el('div', 'field');
      var label = el('label');
      label.innerHTML = escapeHtml(name) + (isReq ? ' <span class="req">*</span>' : '') +
        (def.description ? ' <span class="field-desc">' + escapeHtml(def.description) + '</span>' : '');
      wrap.appendChild(label);

      var input;
      if (def.enum && def.enum.length) {
        input = document.createElement('select');
        def.enum.forEach(function (v) {
          var opt = document.createElement('option');
          opt.value = v; opt.textContent = v;
          input.appendChild(opt);
        });
        if (def.default !== undefined) input.value = String(def.default);
      } else if (type === 'boolean') {
        input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = def.default === true;
        wrap.classList.add('field-check');
      } else if (type === 'integer' || type === 'number') {
        input = document.createElement('input');
        input.type = 'number';
        input.step = type === 'integer' ? '1' : 'any';
        input.placeholder = type;
        if (def.default !== undefined) input.value = def.default;
      } else if (type === 'array' || type === 'object') {
        input = document.createElement('textarea');
        input.rows = 3;
        input.placeholder = type === 'array' ? 'JSON array, e.g. ["a", "b"]' : 'JSON object, e.g. {"key": "value"}';
        if (def.default !== undefined) input.value = JSON.stringify(def.default);
        input.dataset.jsonType = type;
      } else {
        input = document.createElement('input');
        input.type = 'text';
        input.placeholder = 'string';
        if (def.default !== undefined) input.value = def.default;
      }
      input.dataset.fieldName = name;
      input.dataset.fieldType = type;
      input.dataset.fieldEnum = (def.enum && def.enum.length) ? '1' : '';
      wrap.appendChild(input);
      container.appendChild(wrap);
      fields.push({ name: name, type: type, input: input, required: isReq });
    });

    function getValues() {
      var out = {};
      var errors = [];
      fields.forEach(function (f) {
        var v;
        if (f.type === 'boolean') {
          v = f.input.checked;
        } else if (f.type === 'integer') {
          var raw = f.input.value.trim();
          if (raw === '') return;
          v = parseInt(raw, 10);
          if (isNaN(v)) errors.push(f.name + ' must be an integer');
        } else if (f.type === 'number') {
          var rawN = f.input.value.trim();
          if (rawN === '') return;
          v = parseFloat(rawN);
          if (isNaN(v)) errors.push(f.name + ' must be a number');
        } else if (f.type === 'array' || f.type === 'object') {
          var rawJ = f.input.value.trim();
          if (rawJ === '') return;
          try { v = JSON.parse(rawJ); } catch (e) { errors.push(f.name + ': invalid JSON'); }
        } else {
          v = f.input.value;
          if (v === '' && !f.required) return;
        }
        out[f.name] = v;
      });
      if (errors.length) throw new Error(errors.join('; '));
      return out;
    }

    function setValues(obj) {
      obj = obj || {};
      fields.forEach(function (f) {
        var v = obj[f.name];
        if (v === undefined) return;
        if (f.type === 'boolean') f.input.checked = !!v;
        else if (f.type === 'array' || f.type === 'object') f.input.value = JSON.stringify(v);
        else f.input.value = String(v);
      });
    }

    return { getValues: getValues, setValues: setValues };
  }

  /* ------------------------------------------------------------------ */
  /* Tools tab                                                           */
  /* ------------------------------------------------------------------ */

  function renderTools(filter) {
    var list = $('#tools-list');
    var tools = (state.client ? state.client.tools : []) || [];
    var q = (filter || '').toLowerCase();
    var shown = tools.filter(function (t) {
      return !q || t.name.toLowerCase().indexOf(q) !== -1 ||
        (t.description || '').toLowerCase().indexOf(q) !== -1;
    });
    list.innerHTML = '';
    $('#tool-detail').style.display = 'none';
    state.selectedTool = null;
    if (!tools.length) {
      list.innerHTML = '<p class="muted">This server exposes no tools.</p>';
      return;
    }
    if (!shown.length) {
      list.innerHTML = '<p class="muted">No tools match "' + escapeHtml(filter) + '".</p>';
      return;
    }
    shown.forEach(function (t) {
      var row = el('button', 'item-row');
      row.type = 'button';
      row.innerHTML = '<span class="item-name">' + escapeHtml(t.name) + '</span>' +
        '<span class="item-desc">' + escapeHtml(t.description || '') + '</span>';
      row.addEventListener('click', function () { selectTool(t); });
      list.appendChild(row);
    });
  }

  function selectTool(tool) {
    state.selectedTool = tool;
    $$('#tools-list .item-row').forEach(function (r) { r.classList.remove('active'); });
    var detail = $('#tool-detail');
    detail.style.display = 'block';
    $('#tool-detail-name').textContent = tool.name;
    $('#tool-detail-desc').textContent = tool.description || 'No description.';
    var schema = tool.inputSchema || { type: 'object', properties: {} };
    $('#tool-schema').innerHTML = highlightJson(schema).html;
    state.toolRawMode = false;
    $('#tool-form-wrap').style.display = 'block';
    $('#tool-json-wrap').style.display = 'none';
    $('#btn-toggle-json').textContent = 'Raw JSON';
    state.toolForm = buildForm(schema, $('#tool-form'));
    $('#tool-json').value = '{}';
    $('#tool-result').style.display = 'none';
    detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function currentToolArgs() {
    if (state.toolRawMode) {
      var raw = $('#tool-json').value.trim();
      if (!raw) return {};
      try { return JSON.parse(raw); } catch (e) { throw new Error('Invalid JSON: ' + e.message); }
    }
    return state.toolForm.getValues();
  }

  function callSelectedTool() {
    var tool = state.selectedTool;
    if (!tool || !state.client) return;
    var args;
    try { args = currentToolArgs(); } catch (e) { toast(e.message); return; }
    var btn = $('#btn-call-tool');
    btn.disabled = true;
    btn.textContent = 'Calling…';
    var resultBox = $('#tool-result');
    resultBox.style.display = 'block';
    resultBox.innerHTML = '<p class="muted">Calling ' + escapeHtml(tool.name) + '…</p>';
    state.client.callTool(tool.name, args).then(function (res) {
      state.lastToolResult = res;
      renderToolResult(res);
    }).catch(function (e) {
      resultBox.innerHTML = '<div class="error-box">' + escapeHtml(MCP.explainError(e, !!currentProxyUrl())) + '</div>';
    }).then(function () {
      btn.disabled = false;
      btn.textContent = 'Call';
    });
  }

  function renderToolResult(res) {
    var box = $('#tool-result');
    box.innerHTML = '';
    var isError = res && res.isError === true;
    var head = el('div', 'result-head');
    head.innerHTML = '<span class="result-title">' + (isError ? 'Tool returned an error' : 'Result') + '</span>';
    var copyBtn = el('button', 'mini-btn', 'Copy JSON');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', function () { copyText(JSON.stringify(res, null, 2), copyBtn); });
    head.appendChild(copyBtn);
    box.appendChild(head);

    var texts = [];
    if (res && Array.isArray(res.content)) {
      res.content.forEach(function (c) {
        if (c.type === 'text' && c.text) texts.push(c.text);
        else if (c.type === 'resource' && c.resource && c.resource.text) texts.push(c.resource.text);
        else texts.push(JSON.stringify(c));
      });
    }
    var hasStructured = res && res.structuredContent !== undefined;
    var hasSummary = texts.length > 0 || hasStructured;
    var truncMsg = 'Truncated — Copy JSON has the full response.';

    // Summary first: the meaningful payload only.
    texts.forEach(function (t) {
      box.appendChild(textBlock(t, isError, truncMsg));
    });
    if (hasStructured) {
      var label = el('div', 'result-sub', 'structuredContent');
      box.appendChild(label);
      var sp = document.createElement('pre');
      sp.className = 'result-json';
      var sr = highlightJson(res.structuredContent);
      sp.innerHTML = sr.html;
      box.appendChild(sp);
      if (sr.truncated) box.appendChild(el('div', 'trunc-note', truncMsg));
    }
    if (!hasSummary) {
      // Nothing summarizable: the full result IS the summary.
      var raw = document.createElement('pre');
      raw.className = 'result-json';
      var rr = highlightJson(res);
      raw.innerHTML = rr.html;
      box.appendChild(raw);
      if (rr.truncated) box.appendChild(el('div', 'trunc-note', truncMsg));
      return;
    }
    // Full raw result, collapsed by default.
    var fullText = JSON.stringify(res, null, 2);
    var details = document.createElement('details');
    details.className = 'full-response';
    var summary = document.createElement('summary');
    summary.textContent = 'Full response · ' + formatBytes(byteLen(fullText));
    details.appendChild(summary);
    var fp = document.createElement('pre');
    fp.className = 'result-json';
    var fr = highlightJson(res);
    fp.innerHTML = fr.html;
    details.appendChild(fp);
    if (fr.truncated) details.appendChild(el('div', 'trunc-note', truncMsg));
    box.appendChild(details);
  }

  /* ------------------------------------------------------------------ */
  /* Resources tab                                                       */
  /* ------------------------------------------------------------------ */

  function renderResources(filter) {
    var list = $('#resources-list');
    var resources = (state.client ? state.client.resources : []) || [];
    var q = (filter || '').toLowerCase();
    var shown = resources.filter(function (r) {
      return !q || r.uri.toLowerCase().indexOf(q) !== -1 ||
        (r.name || '').toLowerCase().indexOf(q) !== -1;
    });
    list.innerHTML = '';
    $('#resource-detail').style.display = 'none';
    if (!resources.length) {
      list.innerHTML = '<p class="muted">This server exposes no resources.</p>';
      return;
    }
    if (!shown.length) {
      list.innerHTML = '<p class="muted">No resources match "' + escapeHtml(filter) + '".</p>';
      return;
    }
    shown.forEach(function (r) {
      var row = el('button', 'item-row');
      row.type = 'button';
      row.innerHTML = '<span class="item-name">' + escapeHtml(r.name || r.uri) + '</span>' +
        '<span class="item-desc">' + escapeHtml(r.uri) + (r.mimeType ? ' · ' + escapeHtml(r.mimeType) : '') + '</span>';
      row.addEventListener('click', function () { readResource(r); });
      list.appendChild(row);
    });
  }

  function readResource(r) {
    var detail = $('#resource-detail');
    detail.style.display = 'block';
    $('#resource-detail-name').textContent = r.uri;
    var body = $('#resource-detail-body');
    body.innerHTML = '<p class="muted">Reading…</p>';
    detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
    state.client.readResource(r.uri).then(function (res) {
      body.innerHTML = '';
      var contents = (res && res.contents) || [];
      if (!contents.length) {
        body.innerHTML = '<p class="muted">Resource returned no content.</p>';
        return;
      }
      contents.forEach(function (c) {
        var head = el('div', 'result-sub', escapeHtml(c.uri || r.uri) + (c.mimeType ? ' · ' + escapeHtml(c.mimeType) : ''));
        body.appendChild(head);
        if (c.text !== undefined) {
          body.appendChild(textBlock(c.text, false));
        } else {
          var jp = document.createElement('pre');
          jp.className = 'result-json';
          var jr = highlightJson(c);
          jp.innerHTML = jr.html;
          body.appendChild(jp);
          if (jr.truncated) body.appendChild(el('div', 'trunc-note', 'Truncated — showing the first ~200 KB.'));
        }
      });
      var copyBtn = el('button', 'mini-btn', 'Copy content');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', function () {
        copyText(contents.map(function (c) { return c.text || ''; }).join('\n'), copyBtn);
      });
      body.appendChild(copyBtn);
    }).catch(function (e) {
      body.innerHTML = '<div class="error-box">' + escapeHtml(MCP.explainError(e, !!currentProxyUrl())) + '</div>';
    });
  }

  /* ------------------------------------------------------------------ */
  /* Prompts tab                                                         */
  /* ------------------------------------------------------------------ */

  function renderPrompts(filter) {
    var list = $('#prompts-list');
    var prompts = (state.client ? state.client.prompts : []) || [];
    var q = (filter || '').toLowerCase();
    var shown = prompts.filter(function (p) {
      return !q || p.name.toLowerCase().indexOf(q) !== -1 ||
        (p.description || '').toLowerCase().indexOf(q) !== -1;
    });
    list.innerHTML = '';
    $('#prompt-detail').style.display = 'none';
    state.selectedPrompt = null;
    if (!prompts.length) {
      list.innerHTML = '<p class="muted">This server exposes no prompts.</p>';
      return;
    }
    if (!shown.length) {
      list.innerHTML = '<p class="muted">No prompts match "' + escapeHtml(filter) + '".</p>';
      return;
    }
    shown.forEach(function (p) {
      var row = el('button', 'item-row');
      row.type = 'button';
      row.innerHTML = '<span class="item-name">' + escapeHtml(p.name) + '</span>' +
        '<span class="item-desc">' + escapeHtml(p.description || '') + '</span>';
      row.addEventListener('click', function () { selectPrompt(p); });
      list.appendChild(row);
    });
  }

  function selectPrompt(p) {
    state.selectedPrompt = p;
    var detail = $('#prompt-detail');
    detail.style.display = 'block';
    $('#prompt-detail-name').textContent = p.name;
    $('#prompt-detail-desc').textContent = p.description || 'No description.';
    // Build a schema from the prompt's declared arguments.
    var schema = { type: 'object', properties: {}, required: [] };
    (p.arguments || []).forEach(function (a) {
      schema.properties[a.name] = { type: 'string', description: a.description || '' };
      if (a.required) schema.required.push(a.name);
    });
    state.promptForm = buildForm(schema, $('#prompt-form'));
    $('#prompt-result').style.display = 'none';
    detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function getSelectedPrompt() {
    var p = state.selectedPrompt;
    if (!p || !state.client) return;
    var args;
    try { args = state.promptForm.getValues(); } catch (e) { toast(e.message); return; }
    var btn = $('#btn-get-prompt');
    btn.disabled = true;
    btn.textContent = 'Getting…';
    var box = $('#prompt-result');
    box.style.display = 'block';
    box.innerHTML = '<p class="muted">Getting prompt…</p>';
    state.client.getPrompt(p.name, args).then(function (res) {
      box.innerHTML = '';
      var msgs = (res && res.messages) || [];
      if (!msgs.length) {
        box.innerHTML = '<p class="muted">Prompt returned no messages.</p>';
        return;
      }
      msgs.forEach(function (m) {
        var role = el('div', 'result-sub', escapeHtml(m.role || 'user'));
        box.appendChild(role);
        var c = m.content;
        if (c && c.text) {
          box.appendChild(textBlock(c.text, false));
        } else {
          var jp = document.createElement('pre');
          jp.className = 'result-json';
          jp.innerHTML = highlightJson(c).html;
          box.appendChild(jp);
        }
      });
    }).catch(function (e) {
      box.innerHTML = '<div class="error-box">' + escapeHtml(MCP.explainError(e, !!currentProxyUrl())) + '</div>';
    }).then(function () {
      btn.disabled = false;
      btn.textContent = 'Get prompt';
    });
  }

  /* ------------------------------------------------------------------ */
  /* Server info card                                                    */
  /* ------------------------------------------------------------------ */

  function renderServerInfo(info) {
    $('#info-name').textContent = (info.serverInfo && info.serverInfo.name) || 'Unknown server';
    $('#info-version').textContent = (info.serverInfo && info.serverInfo.version) || '—';
    $('#info-protocol').textContent = info.protocolVersion || '—';
    $('#info-session').textContent = info.sessionId || '—';
    var caps = $('#info-caps');
    caps.innerHTML = '';
    var capObj = info.capabilities || {};
    var names = Object.keys(capObj);
    if (!names.length) {
      caps.innerHTML = '<span class="cap-chip">no capabilities reported</span>';
    } else {
      names.forEach(function (n) {
        caps.appendChild(el('span', 'cap-chip', escapeHtml(n)));
      });
    }
    $('#info-counts').textContent =
      (info.tools ? info.tools.length : 0) + ' tools · ' +
      (info.resources ? info.resources.length : 0) + ' resources · ' +
      (info.prompts ? info.prompts.length : 0) + ' prompts';
  }

  /* ------------------------------------------------------------------ */
  /* Connect / disconnect                                                */
  /* ------------------------------------------------------------------ */

  function makeTransport(kind, url, headersFn) {
    if (kind === 'demo') return new MCP.DemoTransport();
    if (kind === 'sse') return new MCP.SseTransport(url, { headers: headersFn });
    return new MCP.StreamableHttpTransport(url, { headers: headersFn });
  }

  function connectWith(kind, url) {
    if (state.connecting) return;
    if (kind !== 'demo' && !url) { toast('Enter a server URL, or try the demo server.'); return; }
    if (kind !== 'demo') {
      if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
      try { new URL(url); } catch (e) { toast('That URL does not look valid.'); return; }
    }

    var proxyUrl = kind === 'demo' ? '' : currentProxyUrl();
    var manualToken = kind === 'demo' ? '' : currentManualToken();
    if (kind !== 'demo') { saveStored(PROXY_KEY, proxyUrl); saveStored(TOKEN_KEY, manualToken); }
    // Route every request through the proxy when one is set: the browser
    // only ever talks to the proxy, the proxy talks to the server.
    var effectiveUrl = (kind === 'demo' || !proxyUrl) ? url : MCP.buildProxyUrl(proxyUrl, url);
    var headersFn = kind === 'demo' ? undefined : authHeadersFor(url);
    var authHandler = kind === 'demo' ? null : makeAuthHandler(url, proxyUrl, manualToken);

    var connectingLabel = proxyUrl
      ? 'Connecting… waking the proxy if needed (up to a minute on first try)'
      : 'Connecting…';
    setConnecting(true, connectingLabel);
    state.logEntries = [];
    renderLog();

    // A free-hosted proxy sleeps when idle and can take ~a minute to wake,
    // so with a proxy set each request gets 90s (30s without one), and a
    // transient failure is retried once inside the client (see onRetry).
    var timeoutMs = proxyUrl ? 90000 : 30000;
    var onRetry = function () { setStatus('connecting', 'Proxy did not answer — retrying…'); };
    var client = new MCP.McpClient({ onLog: onLog, authHandler: authHandler, timeoutMs: timeoutMs, onRetry: onRetry });
    var label = kind === 'demo' ? 'Demo server' : url;

    function finishOk(info) {
      state.client = client;
      renderServerInfo(info);
      renderTools($('#search-tools').value);
      renderResources($('#search-resources').value);
      renderPrompts($('#search-prompts').value);
      setStatus('connected', 'Connected · ' + ((info.serverInfo && info.serverInfo.name) || label));
      setConnecting(false);
      if (kind !== 'demo') saveRecent(url, kind);
      renderRecents();
      renderAuthState(url);
      toast('Connected to ' + ((info.serverInfo && info.serverInfo.name) || label));
    }

    function finishErr(e) {
      setConnecting(false);
      setStatus('disconnected', 'Disconnected');
      renderAuthState(url);
      if (e && e.code === 'AUTH_REDIRECT') {
        // The OAuth redirect is starting; no error box — the page is
        // about to navigate to the server's login.
        toast('Signing you in via the server\u2019s login\u2026');
        return;
      }
      showConnectError(e, manualToken, proxyUrl);
    }

    function beginConnect() {
      if (kind === 'auto') {
        // Try Streamable HTTP first; fall back to legacy SSE on 404/405.
        client.connect(makeTransport('streamable', effectiveUrl, headersFn)).then(finishOk, function (e) {
          var is404 = e && e.code === 'HTTP' && /404|405/.test(e.message);
          if (is404) {
            var client2 = new MCP.McpClient({ onLog: onLog, authHandler: authHandler, timeoutMs: timeoutMs, onRetry: onRetry });
            client2.connect(makeTransport('sse', effectiveUrl, headersFn)).then(function (info) {
              state.client = client2;
              renderServerInfo(info);
              renderTools(''); renderResources(''); renderPrompts('');
              setStatus('connected', 'Connected (SSE) · ' + ((info.serverInfo && info.serverInfo.name) || url));
              setConnecting(false);
              saveRecent(url, 'auto');
              renderRecents();
              renderAuthState(url);
              toast('Connected via legacy SSE transport');
            }, finishErr);
          } else {
            finishErr(e);
          }
        });
        return;
      }

      client.connect(makeTransport(kind, effectiveUrl, headersFn)).then(finishOk, finishErr);
    }

    // A stored token that already expired: refresh it now so the first
    // request does not have to fail first. Best-effort — a failure just
    // falls through to the 401 path inside the client.
    var o = oauth();
    if (kind !== 'demo' && o && o.isTokenExpired(url)) {
      var stored = o.getStoredToken(url);
      if (stored && stored.refresh_token) {
        o.refreshAccessToken(url, proxyUrl).then(beginConnect, beginConnect);
        return;
      }
    }
    beginConnect();
  }

  function showConnectError(e, manualToken, proxyUrl) {
    var box = $('#connect-error');
    box.style.display = 'block';
    var text = MCP.explainError(e, !!proxyUrl);
    if (e && e.code === 'HTTP' && e.status === 401 && manualToken) {
      text = 'That access token was rejected (401) — check it, or clear it and tap Connect to sign in.';
    }
    box.innerHTML = '<strong>Could not connect.</strong><br>' + escapeHtml(text);
    if (e && e.code === 'RPC' && e.detail) {
      box.innerHTML += '<br><span class="muted">Server said: ' + escapeHtml(JSON.stringify(e.detail)) + '</span>';
    }
  }

  function disconnect() {
    if (state.client) state.client.disconnect();
    state.client = null;
    state.selectedTool = null;
    state.selectedPrompt = null;
    setStatus('disconnected', 'Disconnected');
    $('#connect-error').style.display = 'none';
  }

  /* ------------------------------------------------------------------ */
  /* Tabs                                                                */
  /* ------------------------------------------------------------------ */

  function switchTab(name) {
    state.activeTab = name;
    $$('.tab-btn').forEach(function (b) {
      b.classList.toggle('active', b.dataset.tab === name);
    });
    $$('.tab-pane').forEach(function (p) {
      p.style.display = (p.id === 'tab-' + name) ? 'block' : 'none';
    });
    if (name === 'log') renderLog();
  }

  /* ------------------------------------------------------------------ */
  /* Init                                                                */
  /* ------------------------------------------------------------------ */

  function init() {
    // OAuth: tokens in localStorage, the pending flow in sessionStorage,
    // redirect back to this page.
    window._mcpOAuth = new MCP.McpOAuth({
      storage: localStorage,
      sessionStorage: sessionStorage,
      redirectUri: window.location.origin + window.location.pathname,
      onRedirect: function (url) { window.location.href = url; }
    });

    // Prefill Proxy URL (stored value, else the deployed default) and
    // Access token from localStorage.
    $('#proxy-input').value = loadStored(PROXY_KEY) || DEFAULT_PROXY_URL;
    $('#token-input').value = loadStored(TOKEN_KEY);

    setStatus('disconnected', 'Disconnected');
    renderRecents();
    renderAuthState($('#url-input').value.trim());

    $('#btn-connect').addEventListener('click', function () {
      if (state.client && state.client.connected) { disconnect(); return; }
      $('#connect-error').style.display = 'none';
      connectWith($('#transport-select').value, $('#url-input').value.trim());
    });
    $('#btn-demo').addEventListener('click', function () {
      $('#connect-error').style.display = 'none';
      connectWith('demo', '');
    });
    var demo2 = $('#btn-demo-2');
    if (demo2) demo2.addEventListener('click', function () {
      $('#connect-error').style.display = 'none';
      connectWith('demo', '');
    });
    $('#url-input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') $('#btn-connect').click();
    });
    $('#url-input').addEventListener('input', function () {
      renderAuthState(this.value.trim());
    });
    $('#proxy-input').addEventListener('input', function () {
      saveStored(PROXY_KEY, this.value.trim());
    });
    $('#token-input').addEventListener('input', function () {
      saveStored(TOKEN_KEY, this.value.trim());
      renderAuthState($('#url-input').value.trim());
    });
    $('#btn-sign-out').addEventListener('click', signOutCurrent);

    // OAuth callback: if the authorization server just redirected back
    // with ?code=...&state=..., exchange the code for tokens, strip the
    // query params, and auto-connect with the new token.
    window._mcpOAuth.handleCallback(window.location.search).then(function (res) {
      if (!res) return;
      $('#url-input').value = res.serverUrl;
      if (res.proxyUrl) {
        $('#proxy-input').value = res.proxyUrl;
        saveStored(PROXY_KEY, res.proxyUrl);
      }
      renderAuthState(res.serverUrl);
      toast('Signed in — connecting…');
      connectWith('auto', res.serverUrl);
    }).catch(function (e) {
      toast('Sign-in failed: ' + (e && e.message ? e.message : e));
    });

    $$('.tab-btn').forEach(function (b) {
      b.addEventListener('click', function () { switchTab(b.dataset.tab); });
    });

    $('#search-tools').addEventListener('input', function () { renderTools(this.value); });
    $('#search-resources').addEventListener('input', function () { renderResources(this.value); });
    $('#search-prompts').addEventListener('input', function () { renderPrompts(this.value); });

    $('#btn-toggle-json').addEventListener('click', function () {
      state.toolRawMode = !state.toolRawMode;
      if (state.toolRawMode) {
        try { $('#tool-json').value = JSON.stringify(state.toolForm.getValues(), null, 2); } catch (e) { /* keep */ }
        $('#tool-form-wrap').style.display = 'none';
        $('#tool-json-wrap').style.display = 'block';
        this.textContent = 'Form';
      } else {
        try { state.toolForm.setValues(JSON.parse($('#tool-json').value || '{}')); } catch (e) { toast('Invalid JSON — form kept as-is.'); }
        $('#tool-form-wrap').style.display = 'block';
        $('#tool-json-wrap').style.display = 'none';
        this.textContent = 'Raw JSON';
      }
    });
    $('#btn-call-tool').addEventListener('click', callSelectedTool);
    $('#btn-get-prompt').addEventListener('click', getSelectedPrompt);

    $('#btn-log-copy').addEventListener('click', function () {
      copyText(JSON.stringify(state.logEntries, null, 2), this);
    });
    $('#btn-log-download').addEventListener('click', function () {
      var blob = new Blob([JSON.stringify(state.logEntries, null, 2)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'mcp-inspector-log.json';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    });
    $('#btn-log-clear').addEventListener('click', function () {
      state.logEntries = [];
      renderLog();
    });

    switchTab('tools');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // Test hook (used by hidden_tests): exposes the pure render helpers.
  // Same pattern as window._mcpOAuth — harmless in production.
  if (typeof window !== 'undefined') {
    window.__mcpInspector = { highlightJson: highlightJson, textBlock: textBlock };
  }
})();
