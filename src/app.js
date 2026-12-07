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

  var HISTORY_KEY = 'mcp-inspector-history';
  var SAVED_KEY = 'mcp-inspector-saved-calls';
  var LASTARGS_KEY = 'mcp-inspector-last-args';
  var BOOKMARKS_KEY = 'mcp-inspector-bookmarks';
  var LASTSERVER_KEY = 'mcp-inspector-last-server';
  var CACHE_KEY = 'mcp-inspector-lists-cache';
  var LOG_KEY = 'mcp-inspector-log-persist';
  var MAX_HISTORY = 50;
  var MAX_LOG_PERSIST = 100;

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
    toolForm: null,      // { getValues, setValues, validate }
    toolRawMode: false,
    promptForm: null,
    lastToolResult: null,
    lastCall: null,      // { tool, args, durationMs, serverUrl, proxyUrl, effectiveUrl, kind }
    serverUrl: '',
    serverKind: '',
    effectiveUrl: '',
    cachedLists: null,   // { ts, tools, resources, prompts } shown while offline
    searchState: { query: '', matches: [], index: -1 }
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

  function toast(msg, action) {
    var t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    t.classList.toggle('has-action', !!(action && action.label && action.fn));
    // Remove any previous action button.
    var oldBtn = t.querySelector('button');
    if (oldBtn) oldBtn.remove();
    clearTimeout(t._timer);
    if (action && action.label && action.fn) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = action.label;
      btn.addEventListener('click', function () {
        t.classList.remove('show');
        t.classList.remove('has-action');
        action.fn();
      });
      t.appendChild(btn);
      // Action toasts stay until tapped or dismissed by the next toast.
      t._timer = setTimeout(function () {
        t.classList.remove('show');
        t.classList.remove('has-action');
      }, 8000);
    } else {
      t._timer = setTimeout(function () { t.classList.remove('show'); }, 2600);
    }
  }

  // JSON helpers for localStorage (all keys namespaced mcp-inspector-*).
  function loadJson(key, fallback) {
    try {
      var v = JSON.parse(localStorage.getItem(key) || 'null');
      return (v === null || v === undefined) ? fallback : v;
    } catch (e) { return fallback; }
  }
  function saveJson(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* ignore */ }
  }

  // Deep-clone with any credential-looking value redacted, so persisted
  // logs/history can never leak a token the user pasted as an argument.
  function scrubForStorage(value) {
    if (value === null || value === undefined) return value;
    if (Array.isArray(value)) return value.map(scrubForStorage);
    if (typeof value === 'object') {
      var out = {};
      Object.keys(value).forEach(function (k) {
        if (/authorization|access[_-]?token|refresh[_-]?token|api[_-]?key|password|secret/i.test(k)) {
          out[k] = '[redacted]';
        } else {
          out[k] = scrubForStorage(value[k]);
        }
      });
      return out;
    }
    return value;
  }

  function downloadFile(name, text, type) {
    var blob = new Blob([text], { type: type || 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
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

  // Wrap a result block with a per-block Copy button (copies the raw text).
  function blockWithCopy(blockEl, textToCopy) {
    var wrap = el('div', 'block-wrap');
    var btn = el('button', 'mini-btn block-copy', 'Copy');
    btn.type = 'button';
    btn.addEventListener('click', function () { copyText(textToCopy, btn); });
    wrap.appendChild(btn);
    wrap.appendChild(blockEl);
    return wrap;
  }

  /* ------------------------------------------------------------------ */
  /* JSON tree (collapsible full response)                               */
  /* ------------------------------------------------------------------ */

  var JSON_TREE_NODE_LIMIT = 500;

  // One JSON-path segment: .key for plain identifiers, ["key"] otherwise.
  function pathSeg(key, isArr) {
    if (isArr) return '[' + key + ']';
    return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(String(key))
      ? '.' + key
      : '[' + JSON.stringify(String(key)) + ']';
  }

  // Render a value as nested collapsible rows into `container`.
  // Branch nodes are <details> (open for the first two levels); leaves
  // are rows whose value copies itself on tap, with a Copy-path button.
  // Returns { truncated } — true when the node budget cut the tree short.
  function renderJsonTree(value, container) {
    var count = { n: 0 };
    var truncated = false;

    function leafRow(key, val, path) {
      var row = el('div', 'jt-leaf');
      if (key !== null && key !== undefined) {
        var keySpan = el('span', 'tok-key', escapeHtml(JSON.stringify(key)) + ': ');
        row.appendChild(keySpan);
      }
      var valSpan = el('span', 'jt-val', highlightJson(val).html);
      valSpan.title = path;
      valSpan.addEventListener('click', function () {
        copyText(typeof val === 'string' ? val : JSON.stringify(val), null);
        toast('Copied value');
      });
      row.appendChild(valSpan);
      var pathBtn = el('button', 'mini-btn', 'Path');
      pathBtn.type = 'button';
      pathBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        copyText(path, pathBtn);
      });
      row.appendChild(pathBtn);
      return row;
    }

    function branchNode(key, val, path, depth) {
      var isArr = Array.isArray(val);
      var size = isArr ? val.length : Object.keys(val).length;
      var det = document.createElement('details');
      det.className = 'jt-node';
      if (depth < 2) det.open = true;
      var sum = document.createElement('summary');
      sum.textContent = (key === null ? '' : JSON.stringify(key) + ': ') + (isArr ? '[' + size + ']' : '{' + size + '}');
      sum.title = path;
      det.appendChild(sum);
      var keys = isArr ? val.map(function (_, i) { return i; }) : Object.keys(val);
      keys.forEach(function (k) {
        if (count.n >= JSON_TREE_NODE_LIMIT) { truncated = true; return; }
        count.n++;
        var childPath = path + pathSeg(k, isArr);
        det.appendChild(buildNode(k, val[k], childPath, depth + 1));
      });
      return det;
    }

    function buildNode(key, val, path, depth) {
      if (val !== null && typeof val === 'object') {
        if (Array.isArray(val) ? val.length === 0 : Object.keys(val).length === 0) {
          return leafRow(key, val, path);
        }
        return branchNode(key, val, path, depth);
      }
      return leafRow(key, val, path);
    }

    if (value !== null && typeof value === 'object') {
      var keys = Array.isArray(value) ? value.map(function (_, i) { return i; }) : Object.keys(value);
      if (!keys.length) {
        container.appendChild(el('div', 'jt-empty', Array.isArray(value) ? '[]' : '{}'));
      }
      keys.forEach(function (k) {
        if (count.n >= JSON_TREE_NODE_LIMIT) { truncated = true; return; }
        count.n++;
        var childPath = '$' + pathSeg(k, Array.isArray(value));
        container.appendChild(buildNode(k, value[k], childPath, 1));
      });
    } else {
      container.appendChild(leafRow(null, value, '$'));
    }
    return { truncated: truncated };
  }

  /* ------------------------------------------------------------------ */
  /* cURL reproduction of a tool call                                    */
  /* ------------------------------------------------------------------ */

  // Reproduce a tool call as a curl command against the effective URL
  // (through the proxy when one was set). The Authorization header, when
  // the call used one, is a <TOKEN> placeholder — the real token is
  // never written into the command.
  function buildCurl(call) {
    if (!call) return '';
    if (!call.effectiveUrl && !call.serverUrl) {
      return '# Demo server runs in this page — there is no HTTP endpoint to reproduce with curl.';
    }
    var body = {
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: call.tool, arguments: call.args || {} }
    };
    function sq(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }
    var lines = ['curl -X POST ' + sq(call.effectiveUrl || call.serverUrl || '')];
    lines.push("  -H 'Content-Type: application/json'");
    lines.push("  -H 'Accept: application/json, text/event-stream'");
    if (call.usedAuth) lines.push("  -H 'Authorization: Bearer <TOKEN>'");
    lines.push('  --data ' + sq(JSON.stringify(body)));
    return lines.join(' \\\n');
  }

  /* ------------------------------------------------------------------ */
  /* Search inside a rendered result                                     */
  /* ------------------------------------------------------------------ */

  function clearSearchMarks(container) {
    var marks = container.querySelectorAll('mark.search-hit');
    Array.prototype.forEach.call(marks, function (m) {
      var parent = m.parentNode;
      if (!parent) return;
      parent.replaceChild(document.createTextNode(m.textContent), m);
      parent.normalize();
    });
    state.searchState = { query: '', matches: [], index: -1 };
  }

  function jumpToSearchMatch(i) {
    var s = state.searchState;
    if (!s.matches.length) return;
    s.matches.forEach(function (m) { m.classList.remove('current'); });
    s.index = ((i % s.matches.length) + s.matches.length) % s.matches.length;
    var m = s.matches[s.index];
    m.classList.add('current');
    if (m.scrollIntoView) m.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // Mark every occurrence of query inside container (text nodes only),
  // count them, and jump to the first. Skips inputs/buttons/summaries.
  function applySearch(container, query, countEl) {
    clearSearchMarks(container);
    if (!query) { if (countEl) countEl.textContent = ''; return; }
    var q = query.toLowerCase();
    var matches = [];
    function walk(node) {
      if (node.nodeType === 3) {
        var text = node.nodeValue;
        var lower = text.toLowerCase();
        var found = [];
        var idx = 0;
        while ((idx = lower.indexOf(q, idx)) !== -1) { found.push(idx); idx += q.length; }
        if (!found.length) return;
        var frag = document.createDocumentFragment();
        var last = 0;
        found.forEach(function (start) {
          frag.appendChild(document.createTextNode(text.slice(last, start)));
          var mark = document.createElement('mark');
          mark.className = 'search-hit';
          mark.textContent = text.slice(start, start + q.length);
          frag.appendChild(mark);
          matches.push(mark);
          last = start + q.length;
        });
        frag.appendChild(document.createTextNode(text.slice(last)));
        node.parentNode.replaceChild(frag, node);
      } else if (node.nodeType === 1) {
        var tag = node.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'INPUT' || tag === 'TEXTAREA' ||
            tag === 'BUTTON' || tag === 'SUMMARY' || tag === 'DETAILS') return;
        Array.prototype.slice.call(node.childNodes).forEach(walk);
      }
    }
    walk(container);
    state.searchState = { query: query, matches: matches, index: matches.length ? 0 : -1 };
    if (countEl) {
      countEl.textContent = matches.length
        ? matches.length + ' match' + (matches.length === 1 ? '' : 'es')
        : 'no matches';
    }
    jumpToSearchMatch(0);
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
    var refreshBtn = $('#btn-refresh-token');
    var o = oauth();
    var stored = o && serverUrl ? o.getStoredToken(serverUrl) : null;
    if (refreshBtn) refreshBtn.style.display = (stored && stored.refresh_token) ? '' : 'none';
    if (stored) {
      var extra = '';
      if (stored.expires_at) {
        var mins = Math.round((stored.expires_at - Date.now()) / 60000);
        extra = mins > 0 ? ' · expires in ~' + (mins >= 60 ? Math.floor(mins / 60) + 'h ' + (mins % 60) + 'm' : mins + 'm')
          : ' · token expired';
      }
      text.textContent = 'Signed in to ' + hostOf(serverUrl) + extra;
      row.style.display = 'flex';
    } else if (currentManualToken()) {
      text.textContent = 'Access token set';
      row.style.display = 'flex';
    } else {
      row.style.display = 'none';
    }
  }

  function refreshTokenCurrent() {
    var url = $('#url-input').value.trim();
    var proxyUrl = currentProxyUrl();
    var o = oauth();
    if (!o || !url) return;
    var stored = o.getStoredToken(url);
    if (!stored || !stored.refresh_token) { toast('No refresh token saved for this server.'); return; }
    toast('Refreshing token…');
    o.refreshAccessToken(url, proxyUrl).then(function () {
      renderAuthState(url);
      toast('Token refreshed');
    }).catch(function (e) {
      toast('Refresh failed: ' + (e && e.message ? e.message : e));
    });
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
  /* Cached tool/resource/prompt lists (per server)                      */
  /* ------------------------------------------------------------------ */

  // Lists the UI should show: live ones when connected, otherwise the
  // cached ones from the last successful connect (rendered with a badge).
  function currentLists() {
    if (state.client && state.client.connected) {
      return {
        tools: state.client.tools || [],
        resources: state.client.resources || [],
        prompts: state.client.prompts || []
      };
    }
    if (state.cachedLists) {
      return {
        tools: state.cachedLists.tools || [],
        resources: state.cachedLists.resources || [],
        prompts: state.cachedLists.prompts || []
      };
    }
    return { tools: [], resources: [], prompts: [] };
  }

  function saveListsCache(serverUrl, lists) {
    if (!serverUrl) return;
    var all = loadJson(CACHE_KEY, {});
    all[serverUrl] = {
      ts: Date.now(),
      tools: lists.tools || [],
      resources: lists.resources || [],
      prompts: lists.prompts || []
    };
    saveJson(CACHE_KEY, all);
  }
  function loadListsCache(serverUrl) {
    if (!serverUrl) return null;
    var all = loadJson(CACHE_KEY, {});
    return all[serverUrl] || null;
  }

  // Show the cached lists (if any) for the last server while offline.
  // Returns true when a cache was shown.
  function showCachedListsIfAny() {
    var last = loadJson(LASTSERVER_KEY, null);
    var url = last && last.url && last.kind !== 'demo' ? last.url : '';
    if (!url) return false;
    var cache = loadListsCache(url);
    if (!cache) return false;
    state.cachedLists = cache;
    var note = $('#cache-note');
    if (note) {
      note.style.display = 'block';
      note.textContent = '';
      note.appendChild(document.createTextNode(
        'Showing cached lists from ' + new Date(cache.ts).toLocaleString() + ' — connect to refresh.'));
      var btn = el('button', 'mini-btn', 'Connect');
      btn.type = 'button';
      btn.addEventListener('click', function () {
        $('#url-input').value = url;
        connectWith((last && last.transport) || 'auto', url);
      });
      note.appendChild(btn);
    }
    $('#tabs-section').style.display = 'block';
    renderTools($('#search-tools').value);
    renderResources($('#search-resources').value);
    renderPrompts($('#search-prompts').value);
    return true;
  }

  function hideCacheNote() {
    var note = $('#cache-note');
    if (note) { note.style.display = 'none'; note.innerHTML = ''; }
  }

  // Re-fetch tools/resources/prompts from the connected server.
  function refreshLists() {
    var c = state.client;
    if (!c || !c.connected) { toast('Not connected — tap Connect first.'); return; }
    toast('Refreshing lists…');
    function listOrEmpty(method, key) {
      return c.request(method, {}).then(function (res) {
        return (res && res[key]) || [];
      }).catch(function () { return []; });
    }
    Promise.all([
      listOrEmpty('tools/list', 'tools'),
      listOrEmpty('resources/list', 'resources'),
      listOrEmpty('prompts/list', 'prompts')
    ]).then(function (lists) {
      c.tools = lists[0];
      c.resources = lists[1];
      c.prompts = lists[2];
      renderTools($('#search-tools').value);
      renderResources($('#search-resources').value);
      renderPrompts($('#search-prompts').value);
      renderServerInfo({
        serverInfo: c.serverInfo,
        protocolVersion: c.protocolVersion,
        capabilities: c.capabilities,
        sessionId: c.sessionId,
        tools: c.tools, resources: c.resources, prompts: c.prompts
      });
      if (state.serverUrl) saveListsCache(state.serverUrl, { tools: c.tools, resources: c.resources, prompts: c.prompts });
      toast('Lists refreshed');
    });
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

  var logFilter = { text: '', dir: 'all' };

  function persistLog() {
    // Last 100 entries only, credential values scrubbed.
    saveJson(LOG_KEY, scrubForStorage(state.logEntries.slice(-MAX_LOG_PERSIST)));
  }
  function restoreLog() {
    var saved = loadJson(LOG_KEY, []);
    if (Array.isArray(saved) && saved.length) {
      state.logEntries = saved;
      var count = $('#log-count');
      if (count) count.textContent = state.logEntries.length;
    }
  }

  function onLog(entry) {
    state.logEntries.push(entry);
    // Cap the in-memory transcript too (persistLog keeps the last 100).
    if (state.logEntries.length > MAX_LOG_PERSIST) {
      state.logEntries = state.logEntries.slice(-MAX_LOG_PERSIST);
    }
    persistLog();
    if (state.activeTab === 'log') renderLog();
    var count = $('#log-count');
    if (count) count.textContent = state.logEntries.length;
  }

  function logEntryMatches(entry) {
    if (logFilter.dir !== 'all' && entry.dir !== logFilter.dir) return false;
    var q = logFilter.text.trim().toLowerCase();
    if (!q) return true;
    if ((entry.method || '').toLowerCase().indexOf(q) !== -1) return true;
    try {
      return JSON.stringify(entry.payload).toLowerCase().indexOf(q) !== -1;
    } catch (e) { return false; }
  }

  function renderLog() {
    var list = $('#log-list');
    list.innerHTML = '';
    if (!state.logEntries.length) {
      list.innerHTML = '<p class="muted">No messages yet. Connect to a server and the full JSON-RPC transcript appears here.</p>';
      return;
    }
    var shown = state.logEntries.filter(logEntryMatches);
    if (!shown.length) {
      list.innerHTML = '<p class="muted">No log entries match the filter.</p>';
      return;
    }
    shown.forEach(function (entry, i) {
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
      // Tap the row (or the details) to expand the full pretty JSON.
      var det = document.createElement('details');
      det.className = 'log-details';
      var sum = document.createElement('summary');
      sum.textContent = entry.dir === 'out' ? 'Request JSON' : 'Response JSON';
      det.appendChild(sum);
      var pre = document.createElement('pre');
      pre.innerHTML = highlightJson(entry.payload).html;
      det.appendChild(pre);
      row.appendChild(det);
      list.appendChild(row);
    });
  }

  /* ------------------------------------------------------------------ */
  /* ------------------------------------------------------------------ */
  /* JSON Schema resolution — $ref / allOf / anyOf / oneOf              */
  /*                                                                     */
  /* Real MCP servers emit schemas the old top-level-properties read    */
  /* could not see: top-level $refs, allOf merges, anyOf/oneOf          */
  /* branches, property $refs and nested objects. deepResolveSchema     */
  /* normalises all of those into one plain schema before the form is   */
  /* built, so every control below works on resolved definitions.       */
  /* ------------------------------------------------------------------ */

  // Marker for a schema node that references itself (directly or through
  // a chain of $refs). Rendered as a raw-JSON textarea, never recursed.
  var CIRCULAR_SCHEMA = { type: 'object', __circular: true,
    description: 'Circular reference — enter as JSON.' };

  // Follow a local JSON Pointer ("#/$defs/Foo", "#/definitions/Bar",
  // "#/properties/a/properties/b") inside the root schema. Returns the
  // target object or null for non-local / dangling references.
  function lookupJsonPointer(root, ref) {
    if (typeof ref !== 'string' || ref.charAt(0) !== '#') return null;
    if (ref === '#') return root;
    if (ref.charAt(1) !== '/') return null;
    var parts = ref.slice(2).split('/');
    var cur = root;
    for (var i = 0; i < parts.length; i++) {
      var key = decodeURIComponent(parts[i].replace(/~1/g, '/').replace(/~0/g, '~'));
      if (!cur || typeof cur !== 'object' || cur[key] === undefined) return null;
      cur = cur[key];
    }
    return cur;
  }

  // Merge one resolved subschema into an allOf accumulator.
  function mergeAllOfInto(acc, sub) {
    if (!sub || typeof sub !== 'object') return;
    for (var k in sub) {
      if (k === '__circular') continue; // a circular branch must not poison the merge
      if (k === 'properties') {
        acc.props = acc.props || {};
        for (var p in sub.properties) acc.props[p] = sub.properties[p];
      } else if (k === 'required' && Array.isArray(sub.required)) {
        sub.required.forEach(function (n) { if (acc.required.indexOf(n) === -1) acc.required.push(n); });
      } else if (acc.base[k] === undefined) {
        acc.base[k] = sub[k];
      }
    }
  }

  // Resolve ONE schema node: follow $ref chains, merge allOf, unwrap
  // anyOf/oneOf to the first branch that is an object with properties
  // (else the first branch). `stack` holds schema objects on the current
  // resolution path; a repeat means a cycle -> CIRCULAR_SCHEMA.
  // Does NOT recurse into properties — deepResolveSchema does that.
  function resolveNode(schema, root, stack) {
    if (!schema || typeof schema !== 'object') return schema || {};
    if (stack.indexOf(schema) !== -1) return CIRCULAR_SCHEMA;
    if (typeof schema.$ref === 'string') {
      var target = lookupJsonPointer(root, schema.$ref);
      if (!target || typeof target !== 'object') {
        return { type: 'object', __circular: true,
          description: 'Unresolved reference ' + schema.$ref + ' — enter as JSON.' };
      }
      if (stack.indexOf(target) !== -1) return CIRCULAR_SCHEMA;
      // NOTE: push only the referrer, not the target — the target is
      // checked against the stack on entry to its own resolution, and
      // pushing it here would falsely report every $ref as circular.
      var r = resolveNode(target, root, stack.concat([schema]));
      var m = {};
      for (var k in r) m[k] = r[k];
      for (var k2 in schema) if (k2 !== '$ref') m[k2] = schema[k2];
      return m;
    }
    if (Array.isArray(schema.allOf) && schema.allOf.length) {
      var acc = { base: {}, props: null, required: [] };
      var stack2 = stack.concat([schema]);
      schema.allOf.forEach(function (sub) { mergeAllOfInto(acc, resolveNode(sub, root, stack2)); });
      for (var k3 in schema) {
        if (k3 === 'allOf') continue;
        if (k3 === 'properties') {
          acc.props = acc.props || {};
          for (var p in schema.properties) acc.props[p] = schema.properties[p];
        } else if (k3 === 'required' && Array.isArray(schema.required)) {
          schema.required.forEach(function (n) { if (acc.required.indexOf(n) === -1) acc.required.push(n); });
        } else if (acc.base[k3] === undefined) acc.base[k3] = schema[k3];
      }
      if (acc.props) acc.base.properties = acc.props;
      if (acc.required.length) acc.base.required = acc.required;
      return acc.base;
    }
    var branches = schema.anyOf || schema.oneOf;
    if (Array.isArray(branches) && branches.length) {
      var stack3 = stack.concat([schema]);
      var picked = null;
      for (var i = 0; i < branches.length; i++) {
        var b = resolveNode(branches[i], root, stack3);
        if (b && b.properties && Object.keys(b.properties).length) { picked = b; break; }
      }
      if (!picked) picked = resolveNode(branches[0], root, stack3);
      var out = {};
      for (var k4 in picked) out[k4] = picked[k4];
      for (var k5 in schema) if (k5 !== 'anyOf' && k5 !== 'oneOf') out[k5] = schema[k5];
      return out;
    }
    return schema;
  }

  // Fully resolve a schema: resolveNode at every node, recursing into
  // properties / items / additionalProperties. `stack` is the resolution
  // path (schema objects already being resolved above us); a $ref back
  // to one of them yields the circular marker instead of looping.
  // Returns a fresh object tree — the input schema is never mutated.
  function deepResolveSchema(schema, root, stack) {
    if (!schema || typeof schema !== 'object') return schema;
    root = root || schema;
    stack = stack || [];
    var resolved = resolveNode(schema, root, stack);
    if (!resolved || typeof resolved !== 'object' || resolved.__circular) return resolved;
    var out = {};
    for (var k in resolved) out[k] = resolved[k];
    var stack2 = stack.concat([schema]);
    if (resolved.properties && typeof resolved.properties === 'object') {
      out.properties = {};
      for (var p in resolved.properties) {
        out.properties[p] = deepResolveSchema(resolved.properties[p], root, stack2);
      }
    }
    if (resolved.items && typeof resolved.items === 'object') {
      out.items = deepResolveSchema(resolved.items, root, stack2);
    }
    if (resolved.additionalProperties && typeof resolved.additionalProperties === 'object') {
      out.additionalProperties = deepResolveSchema(resolved.additionalProperties, root, stack2);
    }
    return out;
  }

  // First non-null entry of a type that may be a string or an array
  // (servers emit e.g. type: ["string", "null"]). When there is no usable
  // explicit type, infer it from the shape: servers commonly omit `type`
  // when `properties` / `items` are present, and such a def must still
  // render as an object / array (value-only inputs), not a text input.
  // An explicit type always wins; a def with neither type nor shape
  // stays 'string' as before.
  function schemaType(def) {
    var t = def && def.type;
    if (Array.isArray(t)) {
      for (var i = 0; i < t.length; i++) if (t[i] !== 'null') return t[i];
      // only 'null' (or empty): fall through to shape inference
    } else if (typeof t === 'string' && t) {
      return t;
    }
    if (def && def.properties && Object.keys(def.properties).length) return 'object';
    if (def && def.items) return 'array';
    if (def && def.additionalProperties && typeof def.additionalProperties === 'object') return 'object';
    return 'string';
  }

  /* ------------------------------------------------------------------ */
  /* Form generator — JSON Schema -> form, and back                      */
  /* ------------------------------------------------------------------ */

  // Suggested parameter names for a free-form schema, mined from the tool
  // description's quoted identifiers ('type', "visibility", `affiliation`).
  // Suggestions only — the schema defines no keys, so these are hints the
  // user can tap, never fields the server declared. Capped at 8, deduped.
  function extractSuggestedParams(description) {
    var out = [];
    if (!description) return out;
    var re = /['"`]([A-Za-z][A-Za-z0-9_-]{0,29})['"`]/g;
    var m;
    while ((m = re.exec(description)) !== null && out.length < 8) {
      if (out.indexOf(m[1]) === -1) out.push(m[1]);
    }
    return out;
  }

  // A schema with no fixed properties but additionalProperties: a key-value
  // row editor (one row per parameter) with the raw JSON textarea behind a
  // toggle, for pasting. Values are JSON-parsed when they parse, else sent
  // as strings. An empty editor sends {} — the tool needs no arguments.
  // Same form API as buildForm so callers need no special case.
  function buildFreeform(container, resolved, description) {
    var wrap = el('div', 'field');
    var label = el('label');
    label.innerHTML = 'arguments <span class="field-desc">Free-form — add the parameters this tool accepts.</span>';
    wrap.appendChild(label);

    // Suggested keys mined from the tool description (suggestions, not schema).
    var suggestions = extractSuggestedParams(description);
    var chipsRow = null;
    if (suggestions.length) {
      var sugLabel = el('div', 'suggest-label', 'Suggested from description:');
      wrap.appendChild(sugLabel);
      chipsRow = el('div', 'chips suggest-chips');
      chipsRow.style.display = 'flex';
      suggestions.forEach(function (s) {
        var chip = el('button', 'chip', escapeHtml(s));
        chip.type = 'button';
        chip.addEventListener('click', function () { addRowWithKey(s); });
        chipsRow.appendChild(chip);
      });
      wrap.appendChild(chipsRow);
    }

    var rowsEl = el('div', 'kv-rows');
    wrap.appendChild(rowsEl);

    var rawInput = document.createElement('textarea');
    rawInput.rows = 4;
    rawInput.placeholder = '{"key": "value"}';
    rawInput.style.display = 'none';
    rawInput.dataset.jsonType = 'object';
    wrap.appendChild(rawInput);

    var hint = el('div', 'muted kv-hint', 'Leave empty to call with no arguments.');
    wrap.appendChild(hint);

    var btnRow = el('div', 'kv-actions');
    var addBtn = el('button', 'mini-btn', 'Add parameter');
    addBtn.type = 'button';
    var toggleBtn = el('button', 'mini-btn', 'Paste as JSON');
    toggleBtn.type = 'button';
    btnRow.appendChild(addBtn);
    btnRow.appendChild(toggleBtn);
    wrap.appendChild(btnRow);

    var errorEl = el('div', 'field-error');
    errorEl.style.display = 'none';
    wrap.appendChild(errorEl);
    container.appendChild(wrap);

    var mode = 'rows'; // 'rows' | 'json'

    function rowEls() {
      return Array.prototype.slice.call(rowsEl.querySelectorAll('.kv-row'));
    }
    function addRow(key, value) {
      var row = el('div', 'kv-row');
      var keyInput = document.createElement('input');
      keyInput.type = 'text';
      keyInput.placeholder = 'key';
      keyInput.className = 'kv-key';
      keyInput.value = key || '';
      keyInput.setAttribute('aria-label', 'parameter name');
      var valInput = document.createElement('input');
      valInput.type = 'text';
      valInput.placeholder = 'value';
      valInput.className = 'kv-value';
      valInput.value = value === undefined ? '' : value;
      valInput.setAttribute('aria-label', 'parameter value');
      var rm = el('button', 'mini-btn danger kv-remove', '\u00d7');
      rm.type = 'button';
      rm.setAttribute('aria-label', 'remove parameter');
      rm.addEventListener('click', function () { row.parentNode.removeChild(row); });
      row.appendChild(keyInput);
      row.appendChild(valInput);
      row.appendChild(rm);
      rowsEl.appendChild(row);
      return { row: row, key: keyInput, value: valInput };
    }
    function addRowWithKey(key) {
      var existing = null;
      rowEls().forEach(function (r) {
        var k = r.querySelector('.kv-key');
        if (k && k.value === key) existing = r;
      });
      var target;
      if (existing) target = existing.querySelector('.kv-value');
      else target = addRow(key, '').value;
      if (target && target.focus) target.focus();
    }
    addBtn.addEventListener('click', function () {
      var added = addRow('', '');
      if (added.key.focus) added.key.focus();
    });

    function parseValue(raw) {
      var v = raw.trim();
      if (v === '') return '';
      try { return JSON.parse(v); } catch (e) { return v; }
    }
    function collectRows() {
      var out = {};
      var errors = [];
      var seen = {};
      rowEls().forEach(function (r) {
        var kEl = r.querySelector('.kv-key');
        var vEl = r.querySelector('.kv-value');
        var k = kEl ? kEl.value.trim() : '';
        var v = vEl ? vEl.value : '';
        if (k === '' && v.trim() === '') return; // blank row: ignore
        if (k === '') {
          errors.push({ name: 'arguments', msg: 'Enter a key for every parameter.', key: '' });
          return;
        }
        if (seen[k]) {
          errors.push({ name: 'arguments', msg: 'Duplicate key: "' + k + '".', key: k });
          return;
        }
        seen[k] = true;
        out[k] = parseValue(v);
      });
      return { values: out, errors: errors };
    }
    function collect() {
      if (mode === 'json') {
        var raw = rawInput.value.trim();
        if (raw === '') return { values: {}, errors: [] };
        try {
          var v = JSON.parse(raw);
          if (!v || typeof v !== 'object' || Array.isArray(v)) {
            return { values: {}, errors: [{ name: 'arguments', msg: 'Must be a JSON object.' }] };
          }
          return { values: v, errors: [] };
        } catch (e) {
          return { values: {}, errors: [{ name: 'arguments', msg: 'Invalid JSON.' }] };
        }
      }
      return collectRows();
    }
    function paint(errors) {
      errorEl.style.display = 'none';
      errorEl.textContent = '';
      rowEls().forEach(function (r) {
        var kEl = r.querySelector('.kv-key');
        if (kEl) kEl.classList.remove('invalid');
      });
      rawInput.classList.remove('invalid');
      if (errors.length) {
        errorEl.textContent = errors[0].msg;
        errorEl.style.display = 'block';
        if (mode === 'json') {
          rawInput.classList.add('invalid');
        } else if (errors[0].key !== undefined) {
          rowEls().forEach(function (r) {
            var kEl = r.querySelector('.kv-key');
            if (!kEl) return;
            if (errors[0].key === '' ? kEl.value.trim() === '' : kEl.value.trim() === errors[0].key) {
              kEl.classList.add('invalid');
            }
          });
        }
      }
    }
    function setRows(obj) {
      rowsEl.innerHTML = '';
      if (obj && typeof obj === 'object') {
        Object.keys(obj).forEach(function (k) {
          var v = obj[k];
          addRow(k, typeof v === 'string' ? v : JSON.stringify(v));
        });
      }
    }
    function showMode(next) {
      if (next === 'json') {
        var r = collectRows();
        rawInput.value = JSON.stringify(r.values, null, 2);
        mode = 'json';
        rowsEl.style.display = 'none';
        if (chipsRow) chipsRow.style.display = 'none';
        addBtn.style.display = 'none';
        rawInput.style.display = 'block';
        toggleBtn.textContent = 'Back to rows';
        paint([]);
      } else {
        var raw = rawInput.value.trim();
        if (raw !== '') {
          try {
            var v = JSON.parse(raw);
            if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not object');
            setRows(v);
          } catch (e) {
            paint([{ name: 'arguments', msg: 'Invalid JSON — fix it before switching to rows.' }]);
            return;
          }
        } else {
          setRows({});
        }
        mode = 'rows';
        rowsEl.style.display = '';
        if (chipsRow) chipsRow.style.display = 'flex';
        addBtn.style.display = '';
        rawInput.style.display = 'none';
        toggleBtn.textContent = 'Paste as JSON';
        paint([]);
      }
    }
    toggleBtn.addEventListener('click', function () {
      showMode(mode === 'rows' ? 'json' : 'rows');
    });

    return {
      getValues: function () {
        var r = collect();
        if (r.errors.length) throw new Error(r.errors.map(function (e) { return e.name + ': ' + e.msg; }).join('; '));
        return r.values;
      },
      setValues: function (obj) {
        if (mode === 'json') {
          rawInput.value = obj && typeof obj === 'object' ? JSON.stringify(obj, null, 2) : '';
        } else {
          setRows(obj);
        }
        paint([]);
      },
      validate: function () { var r = collect(); paint(r.errors); return r.errors; },
      _collect: collect,
      _paint: paint,
      _clearHints: function () { paint([]); }
    };
  }

  // Build a form for an object schema into `container`.
  // Returns { getValues(): object, setValues(obj): void,
  //           validate(): [{name, msg}] (also paints inline hints) }.
  // The schema is deep-resolved first ($ref / allOf / anyOf / oneOf /
  // nested objects), so the form matches what the server really expects.
  // Object-typed properties render as nested fieldsets with their own
  // sub-fields; circular references render as JSON textareas.
  // Prefill order per property: examples[0], then default.
  // `schema` may be undefined (server sent no inputSchema at all): the
  // form says so and Raw JSON is the way to pass arguments.
  function buildForm(schema, container, root, description) {
    container.innerHTML = '';
    var EMPTY = {
      getValues: function () { return {}; },
      setValues: function () {},
      validate: function () { return []; },
      _collect: function () { return { values: {}, errors: [] }; },
      _paint: function () {},
      _clearHints: function () {}
    };
    if (schema === undefined || schema === null) {
      container.innerHTML = '<p class="muted">No schema provided by the server — use Raw JSON to pass arguments.</p>';
      return EMPTY;
    }
    var resolved = deepResolveSchema(schema, root || schema, []);
    var props = (resolved && resolved.properties) || {};
    var required = (resolved && resolved.required) || [];
    var names = Object.keys(props);

    // Free-form object: no fixed properties, but any keys allowed.
    if (!names.length && resolved && resolved.additionalProperties) {
      return buildFreeform(container, resolved, description);
    }
    if (!names.length) {
      container.innerHTML = '<p class="muted">This takes no arguments.</p>';
      return EMPTY;
    }

    var fields = []; // leaf: {name,type,input,required,errorEl,wrap}
                     // nested: {name,type:'object',nested,sub,required,errorEl,wrap}

    // Value to prefill a field with: first example, else default.
    function prefill(def) {
      if (def.examples && def.examples.length) return def.examples[0];
      if (def.default !== undefined) return def.default;
      return undefined;
    }

    names.forEach(function (name) {
      var def = props[name] || {};
      var type = def.__circular ? 'object' : schemaType(def);
      var isReq = required.indexOf(name) !== -1;

      // Object with its own properties -> nested fieldset, built recursively.
      if (type === 'object' && def.properties && Object.keys(def.properties).length && !def.__circular) {
        var fs = document.createElement('fieldset');
        fs.className = 'nested-fieldset';
        var legend = document.createElement('legend');
        legend.innerHTML = escapeHtml(name) + (isReq ? ' <span class="req">*</span>' : '') +
          (def.description ? ' <span class="field-desc">' + escapeHtml(def.description) + '</span>' : '');
        fs.appendChild(legend);
        var subBody = el('div', 'nested-body');
        fs.appendChild(subBody);
        var errorElN = el('div', 'field-error');
        errorElN.style.display = 'none';
        fs.appendChild(errorElN);
        container.appendChild(fs);
        var sub = buildForm(def, subBody, root || schema);
        var initialN = prefill(def);
        if (initialN !== undefined && initialN && typeof initialN === 'object') sub.setValues(initialN);
        fields.push({ name: name, type: 'object', nested: true, sub: sub, required: isReq, errorEl: errorElN, wrap: fs });
        return;
      }

      // Array whose items are objects with defined properties -> repeatable
      // item editor: one nested fieldset per item, Add/Remove buttons.
      // Value-only inputs per key — never a JSON textarea for known keys.
      // Arrays of primitives, items without properties, and circular item
      // schemas keep the JSON textarea below.
      if (type === 'array' && def.items && !def.items.__circular &&
          def.items.properties && Object.keys(def.items.properties).length) {
        var awrap = el('div', 'field array-field');
        var alabel = el('label');
        alabel.innerHTML = escapeHtml(name) + (isReq ? ' <span class="req">*</span>' : '') +
          (def.description ? ' <span class="field-desc">' + escapeHtml(def.description) + '</span>' : '');
        awrap.appendChild(alabel);
        var itemsBox = el('div', 'array-items');
        awrap.appendChild(itemsBox);
        var addBtn = el('button', 'mini-btn', '+ Add item');
        addBtn.type = 'button';
        awrap.appendChild(addBtn);
        var errorElA = el('div', 'field-error');
        errorElA.style.display = 'none';
        awrap.appendChild(errorElA);
        container.appendChild(awrap);

        var itemForms = []; // {sub, block}
        function renumberItems() {
          itemForms.forEach(function (it, i) {
            var h = it.block.querySelector('.array-item-head span');
            if (h) h.textContent = 'Item ' + (i + 1);
          });
        }
        function addItem(initialVals) {
          var block = el('div', 'array-item');
          var head = el('div', 'array-item-head');
          head.appendChild(el('span', '', 'Item ' + (itemForms.length + 1)));
          var rm = el('button', 'mini-btn danger', 'Remove');
          rm.type = 'button';
          head.appendChild(rm);
          block.appendChild(head);
          var body = el('div', 'nested-body');
          block.appendChild(body);
          itemsBox.appendChild(block);
          var sub = buildForm(def.items, body, root || schema);
          var it = { sub: sub, block: block };
          rm.addEventListener('click', function () {
            var pos = itemForms.indexOf(it);
            if (pos !== -1) itemForms.splice(pos, 1);
            block.remove();
            renumberItems();
          });
          itemForms.push(it);
          if (initialVals && typeof initialVals === 'object') sub.setValues(initialVals);
          renumberItems();
          return it;
        }
        function clearItems() {
          while (itemForms.length) {
            var it0 = itemForms[0];
            itemForms.splice(0, 1);
            it0.block.remove();
          }
        }
        addBtn.addEventListener('click', function () { addItem(); });
        var initialArr = prefill(def);
        if (Array.isArray(initialArr)) {
          initialArr.forEach(function (v) { addItem(v); });
        } else if (isReq) {
          addItem(); // required array: start with one empty item
        }
        fields.push({ name: name, type: 'array', arrayItems: true, required: isReq,
          errorEl: errorElA, wrap: awrap,
          _addItem: addItem, _clearItems: clearItems,
          _itemForms: function () { return itemForms; } });
        return;
      }

      var wrap = el('div', 'field');
      var label = el('label');
      label.innerHTML = escapeHtml(name) + (isReq ? ' <span class="req">*</span>' : '') +
        (def.description ? ' <span class="field-desc">' + escapeHtml(def.description) + '</span>' : '');
      wrap.appendChild(label);

      var initial = prefill(def);
      var input;
      if (def.enum && def.enum.length) {
        input = document.createElement('select');
        def.enum.forEach(function (v) {
          var opt = document.createElement('option');
          opt.value = v; opt.textContent = v;
          input.appendChild(opt);
        });
        if (initial !== undefined && def.enum.indexOf(initial) !== -1) input.value = String(initial);
      } else if (type === 'boolean') {
        input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = initial === true;
        wrap.classList.add('field-check');
      } else if (type === 'integer' || type === 'number') {
        input = document.createElement('input');
        input.type = 'number';
        input.step = type === 'integer' ? '1' : 'any';
        input.placeholder = type;
        if (initial !== undefined) input.value = initial;
      } else if (type === 'array' || type === 'object') {
        input = document.createElement('textarea');
        input.rows = 3;
        var hint = type === 'array'
          ? (def.items && schemaType(def.items) ? 'JSON array of ' + schemaType(def.items) + 's' : 'JSON array, e.g. ["a", "b"]')
          : (def.__circular ? 'JSON object (circular schema — enter raw JSON)'
            : (def.additionalProperties ? 'JSON object — any keys allowed' : 'JSON object, e.g. {"key": "value"}'));
        input.placeholder = hint;
        if (initial !== undefined) input.value = JSON.stringify(initial);
        input.dataset.jsonType = type;
      } else if (type === 'string' && (def.format === 'date' || def.format === 'date-time')) {
        input = document.createElement('input');
        input.type = def.format === 'date' ? 'date' : 'datetime-local';
        if (initial !== undefined) input.value = String(initial);
      } else {
        input = document.createElement('input');
        input.type = 'text';
        input.placeholder = 'string';
        if (initial !== undefined) input.value = initial;
      }
      input.dataset.fieldName = name;
      input.dataset.fieldType = type;
      input.dataset.fieldEnum = (def.enum && def.enum.length) ? '1' : '';
      wrap.appendChild(input);
      var errorEl = el('div', 'field-error');
      errorEl.style.display = 'none';
      wrap.appendChild(errorEl);
      container.appendChild(wrap);
      fields.push({ name: name, type: type, input: input, required: isReq, errorEl: errorEl, wrap: wrap });
    });

    function clearHints() {
      fields.forEach(function (f) {
        f.errorEl.style.display = 'none';
        f.errorEl.textContent = '';
        if (f.input) f.input.classList.remove('invalid');
        if (f.wrap) f.wrap.classList.remove('invalid');
        if (f.nested && f.sub._clearHints) f.sub._clearHints();
        if (f.arrayItems && f._itemForms) f._itemForms().forEach(function (it) {
          if (it.sub._clearHints) it.sub._clearHints();
        });
      });
    }
    function paintErrors(errors) {
      clearHints();
      var nestedGroups = {};
      var arrayGroups = {}; // top -> idx -> [{name, msg}]
      errors.forEach(function (err) {
        var f = null;
        fields.forEach(function (fld) { if (fld.name === err.name) f = fld; });
        if (f) {
          f.errorEl.textContent = err.msg;
          f.errorEl.style.display = 'block';
          if (f.input) f.input.classList.add('invalid');
          if (f.wrap) f.wrap.classList.add('invalid');
          return;
        }
        // Dotted path: nested object "user.address.city" (top "user") or
        // array item "filters[0].userId" (top "filters", index 0).
        var m = err.name.match(/^([^\.\[]+)(?:\[(\d+)\])?\.(.+)$/);
        if (!m) return;
        var top = m[1], idx = m[2], rest = m[3];
        fields.forEach(function (fld) {
          if (fld.name !== top) return;
          if (idx !== undefined && fld.arrayItems) {
            (arrayGroups[top] = arrayGroups[top] || {})[idx] =
              (arrayGroups[top][idx] || []);
            arrayGroups[top][idx].push({ name: rest, msg: err.msg });
          } else if (idx === undefined && fld.nested) {
            (nestedGroups[top] = nestedGroups[top] || []).push({ name: rest, msg: err.msg });
          }
        });
      });
      Object.keys(nestedGroups).forEach(function (top) {
        fields.forEach(function (fld) { if (fld.name === top && fld.nested) fld.sub._paint(nestedGroups[top]); });
      });
      Object.keys(arrayGroups).forEach(function (top) {
        fields.forEach(function (fld) {
          if (fld.name !== top || !fld.arrayItems) return;
          var forms = fld._itemForms();
          Object.keys(arrayGroups[top]).forEach(function (idx) {
            var it = forms[Number(idx)];
            if (it) it.sub._paint(arrayGroups[top][idx]);
          });
          fld.errorEl.textContent = 'Check the item fields below.';
          fld.errorEl.style.display = 'block';
          fld.wrap.classList.add('invalid');
        });
      });
    }

    // Collect values + per-field errors without throwing.
    // Nested errors carry dotted paths (e.g. "address.city");
    // array-item errors carry indexed paths (e.g. "filters[0].userId").
    function collect() {
      var out = {};
      var errors = [];
      fields.forEach(function (f) {
        if (f.nested) {
          var sub = f.sub._collect();
          if (sub.errors.length) {
            sub.errors.forEach(function (e) {
              errors.push({ name: f.name + '.' + e.name, msg: e.msg });
            });
          } else if (Object.keys(sub.values).length) {
            out[f.name] = sub.values;
          } else if (f.required) {
            errors.push({ name: f.name, msg: 'Required — fill in ' + f.name + '.' });
          }
          return;
        }
        if (f.arrayItems) {
          var arr = [];
          f._itemForms().forEach(function (it, i) {
            var r = it.sub._collect();
            if (r.errors.length) {
              r.errors.forEach(function (e) {
                errors.push({ name: f.name + '[' + i + '].' + e.name, msg: e.msg });
              });
            } else if (Object.keys(r.values).length) {
              arr.push(r.values);
            }
            // Fully-empty items are skipped; a required field with no
            // items at all errors below.
          });
          if (arr.length) out[f.name] = arr;
          else if (f.required) errors.push({ name: f.name, msg: 'Required — add at least one item.' });
          return;
        }
        var v;
        if (f.type === 'boolean') {
          v = f.input.checked;
        } else if (f.type === 'integer') {
          var raw = f.input.value.trim();
          if (raw === '') {
            if (f.required) errors.push({ name: f.name, msg: 'Required — enter an integer.' });
            return;
          }
          v = parseInt(raw, 10);
          if (isNaN(v)) errors.push({ name: f.name, msg: 'Must be an integer.' });
        } else if (f.type === 'number') {
          var rawN = f.input.value.trim();
          if (rawN === '') {
            if (f.required) errors.push({ name: f.name, msg: 'Required — enter a number.' });
            return;
          }
          v = parseFloat(rawN);
          if (isNaN(v)) errors.push({ name: f.name, msg: 'Must be a number.' });
        } else if (f.type === 'array' || f.type === 'object') {
          var rawJ = f.input.value.trim();
          if (rawJ === '') {
            if (f.required) errors.push({ name: f.name, msg: 'Required — enter valid JSON.' });
            return;
          }
          try { v = JSON.parse(rawJ); } catch (e) { errors.push({ name: f.name, msg: 'Invalid JSON.' }); }
        } else {
          v = f.input.value;
          if (v === '') {
            if (f.required) errors.push({ name: f.name, msg: 'Required — this field is empty.' });
            else return;
          }
        }
        out[f.name] = v;
      });
      return { values: out, errors: errors };
    }

    function getValues() {
      var r = collect();
      if (r.errors.length) throw new Error(r.errors.map(function (e) { return e.name + ': ' + e.msg; }).join('; '));
      return r.values;
    }

    function validate() {
      var r = collect();
      paintErrors(r.errors);
      return r.errors;
    }

    function setValues(obj) {
      obj = obj || {};
      clearHints();
      fields.forEach(function (f) {
        var v = obj[f.name];
        if (v === undefined) return;
        if (f.nested) { if (v && typeof v === 'object') f.sub.setValues(v); return; }
        if (f.arrayItems) {
          f._clearItems();
          if (Array.isArray(v)) v.forEach(function (el) { f._addItem(el); });
          else if (f.required) f._addItem();
          return;
        }
        if (f.type === 'boolean') f.input.checked = !!v;
        else if (f.type === 'array' || f.type === 'object') f.input.value = JSON.stringify(v);
        else f.input.value = String(v);
      });
    }

    return { getValues: getValues, setValues: setValues, validate: validate,
      _collect: collect, _paint: paintErrors, _clearHints: clearHints };
  }

  /* ------------------------------------------------------------------ */
  /* Call history + last-args memory (localStorage)                     */
  /* ------------------------------------------------------------------ */

  function loadHistory() {
    var h = loadJson(HISTORY_KEY, []);
    return Array.isArray(h) ? h : [];
  }
  function renderHistoryCount() {
    var c = $('#history-count');
    if (c) c.textContent = loadHistory().length;
  }
  function addHistory(entry) {
    var h = loadHistory();
    entry.id = 'h' + Date.now() + Math.floor(Math.random() * 1000);
    entry.ts = new Date().toISOString();
    entry.serverUrl = state.serverUrl;
    h.unshift(scrubForStorage(entry));
    saveJson(HISTORY_KEY, h.slice(0, MAX_HISTORY));
    renderHistoryCount();
  }
  function toolResultSummary(res) {
    if (res && Array.isArray(res.content)) {
      for (var i = 0; i < res.content.length; i++) {
        var c = res.content[i];
        var t = (c.type === 'text' && c.text) || (c.type === 'resource' && c.resource && c.resource.text);
        if (t) return String(t).slice(0, 120);
      }
    }
    if (res && res.structuredContent !== undefined) return 'structuredContent';
    try { return JSON.stringify(res).slice(0, 120); } catch (e) { return ''; }
  }

  function lastArgsKey(toolName) { return (state.serverUrl || '') + '|' + toolName; }
  function loadLastArgs(toolName) {
    var all = loadJson(LASTARGS_KEY, {});
    return all[lastArgsKey(toolName)] || null;
  }
  function saveLastArgs(toolName, args) {
    var all = loadJson(LASTARGS_KEY, {});
    all[lastArgsKey(toolName)] = scrubForStorage(args);
    saveJson(LASTARGS_KEY, all);
  }

  function findTool(name) {
    var tools = currentLists().tools;
    for (var i = 0; i < tools.length; i++) {
      if (tools[i].name === name) return tools[i];
    }
    return null;
  }
  // Load a saved/history entry's args into the tool form (and optionally run it).
  function loadEntryIntoTool(entry, rerun) {
    switchTab('tools');
    if (!state.client || !state.client.connected) {
      toast('Not connected — connect to this server first.');
      return;
    }
    var tool = findTool(entry.tool);
    if (!tool) { toast('Tool "' + entry.tool + '" is not on this server.'); return; }
    selectTool(tool);
    if (state.toolForm) state.toolForm.setValues(entry.args || {});
    $('#tool-json').value = JSON.stringify(entry.args || {}, null, 2);
    if (rerun) callSelectedTool();
    else toast('Loaded args for ' + entry.tool);
  }

  function renderHistory() {
    var list = $('#history-list');
    var h = loadHistory();
    renderHistoryCount();
    list.innerHTML = '';
    if (!h.length) {
      list.innerHTML = '<p class="muted">No calls yet. Call a tool and it shows up here.</p>';
      return;
    }
    h.forEach(function (entry) {
      var row = el('div', 'item-row');
      row.innerHTML = '<span class="item-name">' + escapeHtml(entry.tool || '?') + '</span>' +
        '<span class="item-desc">' + escapeHtml(timeStr(entry.ts)) +
        ' · ' + (entry.durationMs != null ? Math.round(entry.durationMs) + ' ms' : '—') +
        ' · ' + (entry.ok ? 'ok' : 'error') +
        (entry.summary ? ' · ' + escapeHtml(entry.summary) : '') + '</span>';
      var actions = el('div', 'row');
      actions.style.marginTop = '8px';
      var loadBtn = el('button', 'mini-btn', 'Load args');
      loadBtn.type = 'button';
      loadBtn.addEventListener('click', function (ev) { ev.stopPropagation(); loadEntryIntoTool(entry, false); });
      var rerunBtn = el('button', 'mini-btn', 'Re-run');
      rerunBtn.type = 'button';
      rerunBtn.addEventListener('click', function (ev) { ev.stopPropagation(); loadEntryIntoTool(entry, true); });
      var delBtn = el('button', 'mini-btn danger', 'Delete');
      delBtn.type = 'button';
      delBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        saveJson(HISTORY_KEY, loadHistory().filter(function (x) { return x.id !== entry.id; }));
        renderHistory();
      });
      actions.appendChild(loadBtn);
      actions.appendChild(rerunBtn);
      actions.appendChild(delBtn);
      row.appendChild(actions);
      row.addEventListener('click', function () { loadEntryIntoTool(entry, false); });
      list.appendChild(row);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Detail placement — inline accordion on narrow screens               */
  /* ------------------------------------------------------------------ */

  // Narrow = the single-column layout (the workbench grid only exists at
  // min-width 900px). There the detail panel sits after the whole list, so
  // tapping a row used to jump to the bottom of the page. Instead, move
  // the panel to directly after the tapped row. Wide screens keep the
  // side-by-side panel, and programmatic opens (history, saved calls)
  // keep the old scroll-to-panel behaviour.
  function isNarrowLayout() {
    return typeof window.matchMedia === 'function' &&
      !window.matchMedia('(min-width: 900px)').matches;
  }
  function rememberDetailHome(detail) {
    if (detail._homeParent === undefined) {
      detail._homeParent = detail.parentNode;
      detail._homeNext = detail.nextSibling;
    }
  }
  function restoreDetailHome(detail) {
    if (detail && detail._homeParent) {
      detail._homeParent.insertBefore(detail, detail._homeNext);
    }
  }
  // Move `detail` to directly after `row`. Returns true when placed inline.
  function placeDetailInline(detail, row) {
    if (!row || !isNarrowLayout()) {
      restoreDetailHome(detail);
      return false;
    }
    rememberDetailHome(detail);
    if (row.parentNode) row.parentNode.insertBefore(detail, row.nextSibling);
    return true;
  }
  // Scroll the ROW into view only when it is outside the viewport — never
  // scroll to the detail panel or the page bottom.
  function scrollRowIntoViewIfNeeded(row) {
    if (!row || !row.getBoundingClientRect) return;
    var r = row.getBoundingClientRect();
    if (r.top < 0 || r.bottom > (window.innerHeight || 0)) {
      row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }
  // If the detail is already open directly after this row, collapse it.
  function collapseIfOpenAfter(detail, row) {
    if (row && detail.style.display !== 'none' && detail.previousElementSibling === row) {
      detail.style.display = 'none';
      return true;
    }
    return false;
  }

  /* ------------------------------------------------------------------ */
  /* Tools tab                                                           */
  /* ------------------------------------------------------------------ */

  function renderTools(filter) {
    var list = $('#tools-list');
    var tools = currentLists().tools;
    var q = (filter || '').toLowerCase();
    var shown = tools.filter(function (t) {
      return !q || t.name.toLowerCase().indexOf(q) !== -1 ||
        (t.description || '').toLowerCase().indexOf(q) !== -1;
    });
    restoreDetailHome($('#tool-detail'));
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
      row.addEventListener('click', function () { selectTool(t, row); });
      list.appendChild(row);
    });
  }

  function selectTool(tool, row) {
    var detail = $('#tool-detail');
    if (row && collapseIfOpenAfter(detail, row)) {
      $$('#tools-list .item-row').forEach(function (r) { r.classList.remove('active'); });
      state.selectedTool = null;
      return;
    }
    state.selectedTool = tool;
    $$('#tools-list .item-row').forEach(function (r) { r.classList.remove('active'); });
    if (row) row.classList.add('active');
    detail.style.display = 'block';
    $('#tool-detail-name').textContent = tool.name;
    $('#tool-detail-desc').textContent = tool.description || 'No description.';
    var schema = tool.inputSchema; // may be undefined — buildForm explains that
    // Show the RESOLVED schema (what the form understood), not the raw one.
    var resolved = schema ? deepResolveSchema(schema, schema, []) : null;
    $('#tool-schema').innerHTML = resolved
      ? highlightJson(resolved).html
      : '<span class="muted">No schema provided by the server.</span>';
    state.toolRawMode = false;
    $('#tool-form-wrap').style.display = 'block';
    $('#tool-json-wrap').style.display = 'none';
    $('#btn-toggle-json').textContent = 'Raw JSON';
    state.toolForm = buildForm(schema, $('#tool-form'), undefined, tool.description);
    $('#tool-json').value = '{}';
    // Last-args memory: restore what was last used for this tool here.
    var la = loadLastArgs(tool.name);
    if (la) {
      state.toolForm.setValues(la);
      $('#tool-json').value = JSON.stringify(la, null, 2);
    }
    $('#tool-result').style.display = 'none';
    if (row && placeDetailInline(detail, row)) {
      scrollRowIntoViewIfNeeded(row);
    } else {
      detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function currentToolArgs() {
    if (state.toolRawMode) {
      var raw = $('#tool-json').value.trim();
      if (!raw) return {};
      try { return JSON.parse(raw); } catch (e) { throw new Error('Invalid JSON: ' + e.message); }
    }
    return state.toolForm.getValues();
  }

  function nowMs() {
    try { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); }
    catch (e) { return Date.now(); }
  }

  function callSelectedTool() {
    var tool = state.selectedTool;
    if (!tool) return;
    if (!state.client || !state.client.connected) {
      toast('Not connected — tap Connect first.');
      return;
    }
    var args;
    // Validate first so missing/invalid fields get inline hints;
    // only then read the values (getValues can still throw as a net).
    if (!state.toolRawMode && state.toolForm && state.toolForm.validate) {
      var errs = state.toolForm.validate();
      if (errs.length) { toast(errs[0].name + ': ' + errs[0].msg); return; }
    }
    try { args = currentToolArgs(); } catch (e) { toast(e.message); return; }
    saveLastArgs(tool.name, args);
    var btn = $('#btn-call-tool');
    btn.disabled = true;
    btn.textContent = 'Calling…';
    var resultBox = $('#tool-result');
    resultBox.style.display = 'block';
    resultBox.innerHTML = '<p class="muted">Calling ' + escapeHtml(tool.name) + '…</p>';
    var t0 = nowMs();
    var usedAuth = !!currentManualToken() ||
      !!(oauth() && state.serverUrl && oauth().getAccessToken(state.serverUrl));
    state.client.callTool(tool.name, args).then(function (res) {
      var durationMs = nowMs() - t0;
      state.lastToolResult = res;
      state.lastCall = {
        tool: tool.name, args: args, durationMs: durationMs,
        serverUrl: state.serverUrl, proxyUrl: currentProxyUrl(),
        effectiveUrl: state.effectiveUrl, usedAuth: usedAuth
      };
      addHistory({
        tool: tool.name, args: args, durationMs: durationMs,
        ok: !(res && res.isError), summary: toolResultSummary(res)
      });
      renderToolResult(res);
    }).catch(function (e) {
      var durationMs = nowMs() - t0;
      state.lastCall = {
        tool: tool.name, args: args, durationMs: durationMs,
        serverUrl: state.serverUrl, proxyUrl: currentProxyUrl(),
        effectiveUrl: state.effectiveUrl, usedAuth: usedAuth
      };
      addHistory({
        tool: tool.name, args: args, durationMs: durationMs,
        ok: false, summary: (e && e.message) || String(e)
      });
      resultBox.innerHTML = '<div class="error-box">' + escapeHtml(MCP.explainError(e, !!currentProxyUrl())) + '</div>';
    }).then(function () {
      btn.disabled = false;
      btn.textContent = 'Call';
    });
  }

  function renderToolResult(res) {
    var box = $('#tool-result');
    box.innerHTML = '';
    state.searchState = { query: '', matches: [], index: -1 };
    var isError = res && res.isError === true;
    var call = state.lastCall;
    var fullText = JSON.stringify(res, null, 2);
    var size = formatBytes(byteLen(fullText));
    var dur = call && call.durationMs != null ? Math.round(call.durationMs) + ' ms' : '';

    // Header: title · size · duration + actions.
    var head = el('div', 'result-head');
    head.innerHTML = '<span class="result-title">' + (isError ? 'Tool returned an error' : 'Result') +
      ' <span class="muted" style="font-weight:400">· ' + size + (dur ? ' · ' + dur : '') + '</span></span>';
    var headBtns = el('span');
    headBtns.style.display = 'flex';
    headBtns.style.gap = '6px';
    headBtns.style.flexWrap = 'wrap';
    headBtns.style.justifyContent = 'flex-end';
    var wrapBtn = el('button', 'mini-btn', 'Wrap: on');
    wrapBtn.type = 'button';
    wrapBtn.addEventListener('click', function () {
      var off = box.classList.toggle('result-box-nowrap');
      wrapBtn.textContent = off ? 'Wrap: off' : 'Wrap: on';
    });
    var copyBtn = el('button', 'mini-btn', 'Copy JSON');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', function () { copyText(fullText, copyBtn); });
    var curlBtn = el('button', 'mini-btn', 'Copy as cURL');
    curlBtn.type = 'button';
    curlBtn.addEventListener('click', function () { copyText(buildCurl(state.lastCall), curlBtn); });
    var dlBtn = el('button', 'mini-btn', 'Download');
    dlBtn.type = 'button';
    dlBtn.addEventListener('click', function () {
      downloadFile('mcp-tool-result.json', fullText, 'application/json');
      toast('Result downloaded');
    });
    var rerunBtn = el('button', 'mini-btn', 'Re-run');
    rerunBtn.type = 'button';
    rerunBtn.addEventListener('click', function () { callSelectedTool(); });
    var saveBtn = el('button', 'mini-btn', 'Save');
    saveBtn.type = 'button';
    saveBtn.addEventListener('click', function () { saveCurrentCall(); });
    headBtns.appendChild(wrapBtn);
    headBtns.appendChild(copyBtn);
    headBtns.appendChild(curlBtn);
    headBtns.appendChild(dlBtn);
    headBtns.appendChild(rerunBtn);
    headBtns.appendChild(saveBtn);
    head.appendChild(headBtns);
    box.appendChild(head);

    // Search inside the result (summary blocks only).
    var body = el('div', 'result-body');
    var searchRow = el('div', 'result-search-row');
    var searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.placeholder = 'Search result…';
    searchInput.setAttribute('aria-label', 'Search result');
    searchInput.autocomplete = 'off';
    var countEl = el('span', 'search-count');
    searchInput.addEventListener('input', function () { applySearch(body, this.value, countEl); });
    searchInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); jumpToSearchMatch(state.searchState.index + 1); }
    });
    searchRow.appendChild(searchInput);
    searchRow.appendChild(countEl);
    box.appendChild(searchRow);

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

    // Summary first: the meaningful payload only, each block copyable.
    texts.forEach(function (t) {
      body.appendChild(blockWithCopy(textBlock(t, isError, truncMsg), t));
    });
    if (hasStructured) {
      var label = el('div', 'result-sub', 'structuredContent');
      body.appendChild(label);
      var sp = document.createElement('pre');
      sp.className = 'result-json';
      var sr = highlightJson(res.structuredContent);
      sp.innerHTML = sr.html;
      body.appendChild(blockWithCopy(sp, JSON.stringify(res.structuredContent, null, 2)));
      if (sr.truncated) body.appendChild(el('div', 'trunc-note', truncMsg));
    }
    if (!hasSummary) {
      // Nothing summarizable: the full result IS the summary.
      var raw = document.createElement('pre');
      raw.className = 'result-json';
      var rr = highlightJson(res);
      raw.innerHTML = rr.html;
      body.appendChild(raw);
      if (rr.truncated) body.appendChild(el('div', 'trunc-note', truncMsg));
      box.appendChild(body);
      return;
    }
    box.appendChild(body);

    // Full raw result as a collapsible JSON tree, collapsed by default.
    var details = document.createElement('details');
    details.className = 'full-response';
    var summary = document.createElement('summary');
    summary.textContent = 'Full response · ' + size;
    details.appendChild(summary);
    var treeActions = el('div', 'tree-actions');
    var expandBtn = el('button', 'mini-btn', 'Expand all');
    expandBtn.type = 'button';
    var collapseBtn = el('button', 'mini-btn', 'Collapse all');
    collapseBtn.type = 'button';
    treeActions.appendChild(expandBtn);
    treeActions.appendChild(collapseBtn);
    details.appendChild(treeActions);
    var treeBox = el('div', 'json-tree');
    var treeRes = renderJsonTree(res, treeBox);
    if (treeRes.truncated) {
      treeBox.appendChild(el('div', 'trunc-note', 'Tree cut at 500 nodes — Copy JSON has the full response.'));
    }
    expandBtn.addEventListener('click', function () {
      Array.prototype.forEach.call(treeBox.querySelectorAll('details.jt-node'), function (d) { d.open = true; });
    });
    collapseBtn.addEventListener('click', function () {
      Array.prototype.forEach.call(treeBox.querySelectorAll('details.jt-node'), function (d) { d.open = false; });
    });
    details.appendChild(treeBox);
    box.appendChild(details);
  }

  // Save the last tool call into a named collection (prompted).
  function saveCurrentCall() {
    var call = state.lastCall;
    if (!call) { toast('Call a tool first.'); return; }
    var name = askUser('Name for this saved call', call.tool + ' · ' + new Date().toLocaleTimeString([], { hour12: false }));
    if (name === null) return;
    var collection = askUser('Collection', 'General');
    if (collection === null) return;
    saveSavedCall({
      name: name || call.tool,
      collection: collection || 'General',
      serverUrl: call.serverUrl,
      tool: call.tool,
      args: call.args
    });
    toast('Saved to ' + (collection || 'General'));
  }

  function askUser(msg, def) {
    try {
      if (typeof prompt === 'function') {
        var v = prompt(msg, def);
        return v === null ? null : (v || def);
      }
    } catch (e) { /* jsdom and other prompt-less environments */ }
    return def;
  }

  /* ------------------------------------------------------------------ */
  /* Resources tab                                                       */
  /* ------------------------------------------------------------------ */

  function renderResources(filter) {
    var list = $('#resources-list');
    var resources = currentLists().resources;
    var q = (filter || '').toLowerCase();
    var shown = resources.filter(function (r) {
      return !q || r.uri.toLowerCase().indexOf(q) !== -1 ||
        (r.name || '').toLowerCase().indexOf(q) !== -1;
    });
    restoreDetailHome($('#resource-detail'));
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
      row.addEventListener('click', function () { readResource(r, row); });
      list.appendChild(row);
    });
  }

  function readResource(r, row) {
    var detail = $('#resource-detail');
    if (row && collapseIfOpenAfter(detail, row)) {
      $$('#resources-list .item-row').forEach(function (x) { x.classList.remove('active'); });
      return;
    }
    $$('#resources-list .item-row').forEach(function (x) { x.classList.remove('active'); });
    if (row) row.classList.add('active');
    detail.style.display = 'block';
    $('#resource-detail-name').textContent = r.uri;
    var body = $('#resource-detail-body');
    body.innerHTML = '<p class="muted">Reading…</p>';
    if (row && placeDetailInline(detail, row)) {
      scrollRowIntoViewIfNeeded(row);
    } else {
      detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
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
          body.appendChild(blockWithCopy(textBlock(c.text, false), c.text));
        } else {
          var jp = document.createElement('pre');
          jp.className = 'result-json';
          var jr = highlightJson(c);
          jp.innerHTML = jr.html;
          body.appendChild(blockWithCopy(jp, JSON.stringify(c, null, 2)));
          if (jr.truncated) body.appendChild(el('div', 'trunc-note', 'Truncated — showing the first ~200 KB.'));
        }
      });
      var copyBtn = el('button', 'mini-btn', 'Copy content');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', function () {
        copyText(contents.map(function (c) { return c.text || ''; }).join('\n'), copyBtn);
      });
      body.appendChild(copyBtn);
      var dlBtn = el('button', 'mini-btn', 'Download');
      dlBtn.type = 'button';
      dlBtn.addEventListener('click', function () {
        var isJson = contents.some(function (c) { return (c.mimeType || '').indexOf('json') !== -1; });
        var text = contents.map(function (c) { return c.text || JSON.stringify(c, null, 2); }).join('\n');
        var name = 'mcp-resource-' + (r.uri.split('/').pop() || 'content').replace(/[^A-Za-z0-9._-]/g, '_');
        downloadFile(name + (isJson ? '.json' : '.txt'), text, isJson ? 'application/json' : 'text/plain');
        toast('Resource downloaded');
      });
      body.appendChild(dlBtn);
    }).catch(function (e) {
      body.innerHTML = '<div class="error-box">' + escapeHtml(MCP.explainError(e, !!currentProxyUrl())) + '</div>';
    });
  }

  /* ------------------------------------------------------------------ */
  /* Prompts tab                                                         */
  /* ------------------------------------------------------------------ */

  function renderPrompts(filter) {
    var list = $('#prompts-list');
    var prompts = currentLists().prompts;
    var q = (filter || '').toLowerCase();
    var shown = prompts.filter(function (p) {
      return !q || p.name.toLowerCase().indexOf(q) !== -1 ||
        (p.description || '').toLowerCase().indexOf(q) !== -1;
    });
    restoreDetailHome($('#prompt-detail'));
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
      row.addEventListener('click', function () { selectPrompt(p, row); });
      list.appendChild(row);
    });
  }

  function selectPrompt(p, row) {
    var detail = $('#prompt-detail');
    if (row && collapseIfOpenAfter(detail, row)) {
      $$('#prompts-list .item-row').forEach(function (r) { r.classList.remove('active'); });
      state.selectedPrompt = null;
      return;
    }
    state.selectedPrompt = p;
    $$('#prompts-list .item-row').forEach(function (r) { r.classList.remove('active'); });
    if (row) row.classList.add('active');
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
    if (row && placeDetailInline(detail, row)) {
      scrollRowIntoViewIfNeeded(row);
    } else {
      detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function getSelectedPrompt() {
    var p = state.selectedPrompt;
    if (!p || !state.client) return;
    var args;
    if (state.promptForm && state.promptForm.validate) {
      var errs = state.promptForm.validate();
      if (errs.length) { toast(errs[0].name + ': ' + errs[0].msg); return; }
    }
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
          box.appendChild(blockWithCopy(textBlock(c.text, false), c.text));
        } else {
          var jp = document.createElement('pre');
          jp.className = 'result-json';
          jp.innerHTML = highlightJson(c).html;
          box.appendChild(blockWithCopy(jp, JSON.stringify(c, null, 2)));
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
  /* Saved calls + bookmarks + share links + data export/import         */
  /* ------------------------------------------------------------------ */

  function loadSavedCalls() {
    var s = loadJson(SAVED_KEY, []);
    return Array.isArray(s) ? s : [];
  }
  function saveSavedCall(entry) {
    var list = loadSavedCalls();
    entry.id = 's' + Date.now() + Math.floor(Math.random() * 1000);
    entry.ts = new Date().toISOString();
    list.unshift(scrubForStorage(entry));
    saveJson(SAVED_KEY, list);
    renderSaved();
    return entry;
  }
  function loadSavedCallEntry(s) {
    if (!s) return;
    if (state.serverUrl && s.serverUrl && s.serverUrl !== state.serverUrl) {
      toast('Saved for a different server — connect to it first.');
      return;
    }
    loadEntryIntoTool({ tool: s.tool, args: s.args || {} }, false);
  }
  function renderSavedCalls() {
    var wrap = $('#saved-list');
    var list = loadSavedCalls();
    wrap.innerHTML = '';
    if (!list.length) {
      wrap.innerHTML = '<p class="muted">No saved calls yet. Call a tool, then tap Save on the result.</p>';
      return;
    }
    var groups = {};
    var order = [];
    list.forEach(function (s) {
      var c = s.collection || 'General';
      if (!groups[c]) { groups[c] = []; order.push(c); }
      groups[c].push(s);
    });
    order.forEach(function (c) {
      wrap.appendChild(el('div', 'saved-group-label', escapeHtml(c)));
      groups[c].forEach(function (s) {
        var row = el('div', 'item-row');
        row.innerHTML = '<span class="item-name">' + escapeHtml(s.name) + '</span>' +
          '<span class="item-desc">' + escapeHtml(s.tool) + ' · ' + escapeHtml(hostOf(s.serverUrl || '')) +
          ' · ' + escapeHtml(timeStr(s.ts)) + '</span>';
        var actions = el('div', 'row');
        actions.style.marginTop = '8px';
        var loadBtn = el('button', 'mini-btn', 'Load');
        loadBtn.type = 'button';
        loadBtn.addEventListener('click', function (ev) { ev.stopPropagation(); loadSavedCallEntry(s); });
        var delBtn = el('button', 'mini-btn danger', 'Delete');
        delBtn.type = 'button';
        delBtn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          saveJson(SAVED_KEY, loadSavedCalls().filter(function (x) { return x.id !== s.id; }));
          renderSaved();
        });
        actions.appendChild(loadBtn);
        actions.appendChild(delBtn);
        row.appendChild(actions);
        row.addEventListener('click', function () { loadSavedCallEntry(s); });
        wrap.appendChild(row);
      });
    });
  }

  function loadBookmarks() {
    var b = loadJson(BOOKMARKS_KEY, []);
    return Array.isArray(b) ? b : [];
  }
  function saveBookmark(name, url, proxy) {
    var list = loadBookmarks().filter(function (b) { return b.url !== url; });
    var bm = { id: 'b' + Date.now(), name: name, url: url, proxy: proxy || '', ts: Date.now() };
    list.unshift(bm);
    saveJson(BOOKMARKS_KEY, list);
    renderBookmarks();
    return bm;
  }
  function renderBookmarks() {
    var wrap = $('#bookmarks-list');
    var list = loadBookmarks();
    wrap.innerHTML = '';
    if (!list.length) {
      wrap.innerHTML = '<p class="muted">No bookmarks yet. Tap “Bookmark server” above to save this one.</p>';
      return;
    }
    list.forEach(function (b) {
      var row = el('div', 'item-row');
      row.innerHTML = '<span class="item-name">' + escapeHtml(b.name) + '</span>' +
        '<span class="item-desc">' + escapeHtml(b.url) + (b.proxy ? ' · proxy set' : '') + '</span>';
      var actions = el('div', 'row');
      actions.style.marginTop = '8px';
      var delBtn = el('button', 'mini-btn danger', 'Delete');
      delBtn.type = 'button';
      delBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        saveJson(BOOKMARKS_KEY, loadBookmarks().filter(function (x) { return x.id !== b.id; }));
        renderBookmarks();
      });
      actions.appendChild(delBtn);
      row.appendChild(actions);
      row.addEventListener('click', function () {
        $('#url-input').value = b.url;
        if (b.proxy) { $('#proxy-input').value = b.proxy; saveStored(PROXY_KEY, b.proxy); }
        renderAuthState(b.url);
        toast('Loaded ' + b.name + ' — tap Connect.');
      });
      wrap.appendChild(row);
    });
  }
  function renderSaved() {
    renderBookmarks();
    renderSavedCalls();
  }

  function bookmarkCurrentServer() {
    var url = $('#url-input').value.trim();
    if (!url) { toast('Enter a server URL first.'); return; }
    var name = askUser('Name for this server', hostOf(url));
    if (name === null) return;
    saveBookmark(name || hostOf(url), url, currentProxyUrl());
    toast('Bookmarked ' + (name || hostOf(url)));
  }

  function shareLinkFor(url, proxy) {
    var base = window.location.origin + window.location.pathname;
    var q = '?server=' + encodeURIComponent(url);
    if (proxy) q += '&proxy=' + encodeURIComponent(proxy);
    return base + q;
  }
  function copyShareLink() {
    var url = $('#url-input').value.trim();
    if (!url) { toast('Enter a server URL first.'); return; }
    copyText(shareLinkFor(url, currentProxyUrl()), $('#btn-share-link'));
  }
  function parseShareParams(search) {
    try {
      var p = new URLSearchParams(search || window.location.search);
      return { server: p.get('server') || '', proxy: p.get('proxy') || '' };
    } catch (e) { return { server: '', proxy: '' }; }
  }

  function readJsonFile(file, onData) {
    var reader = new FileReader();
    reader.onload = function () {
      try { onData(JSON.parse(reader.result)); }
      catch (e) { toast('Import failed: not valid JSON.'); }
    };
    reader.onerror = function () { toast('Import failed: could not read file.'); };
    reader.readAsText(file);
  }

  // Export: everything except tokens.
  function exportDataObject() {
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      bookmarks: loadBookmarks(),
      recents: loadRecents(),
      savedCalls: loadSavedCalls(),
      history: loadHistory(),
      listsCache: loadJson(CACHE_KEY, {})
    };
  }
  // Import: validate shape, ignore bad entries, never import tokens.
  function importDataObject(data) {
    if (!data || typeof data !== 'object') return { ok: false, msg: 'Not a valid export file.' };
    function cleanList(v, keys) {
      if (!Array.isArray(v)) return [];
      return v.filter(function (item) {
        return item && typeof item === 'object' &&
          keys.every(function (k) { return item[k] !== undefined; });
      }).map(function (item) {
        var o = {};
        keys.forEach(function (k) { o[k] = item[k]; });
        if (item.id) o.id = String(item.id);
        if (item.ts) o.ts = item.ts;
        if (item.collection) o.collection = item.collection;
        if (item.serverUrl) o.serverUrl = item.serverUrl;
        if (item.transport) o.transport = item.transport;
        if (item.durationMs !== undefined) o.durationMs = item.durationMs;
        if (item.ok !== undefined) o.ok = !!item.ok;
        if (item.summary) o.summary = item.summary;
        return o;
      });
    }
    var bm = cleanList(data.bookmarks, ['name', 'url']);
    var rec = cleanList(data.recents, ['url']);
    var sc = cleanList(data.savedCalls, ['name', 'tool', 'args']);
    var hi = cleanList(data.history, ['tool', 'args']);
    var cache = {};
    if (data.listsCache && typeof data.listsCache === 'object') {
      Object.keys(data.listsCache).forEach(function (u) {
        var c = data.listsCache[u];
        if (c && Array.isArray(c.tools) && Array.isArray(c.resources) && Array.isArray(c.prompts)) {
          cache[u] = c;
        }
      });
    }
    saveJson(BOOKMARKS_KEY, bm);
    saveJson(RECENTS_KEY, rec.slice(0, MAX_RECENTS));
    saveJson(SAVED_KEY, sc);
    saveJson(HISTORY_KEY, hi.slice(0, MAX_HISTORY));
    saveJson(CACHE_KEY, cache);
    renderRecents();
    renderHistory();
    renderSaved();
    renderHistoryCount();
    return {
      ok: true,
      counts: { bookmarks: bm.length, recents: rec.length, savedCalls: sc.length, history: hi.length }
    };
  }

  /* ------------------------------------------------------------------ */
  /* Ping + server notifications                                         */
  /* ------------------------------------------------------------------ */

  function pingCurrent() {
    var c = state.client;
    if (!c || !c.connected) { toast('Not connected — tap Connect first.'); return; }
    var t0 = nowMs();
    c.ping().then(function () {
      var ms = Math.round(nowMs() - t0);
      $('#info-extra').textContent = 'Ping ok · ' + ms + ' ms';
      toast('Ping ok · ' + ms + ' ms');
    }).catch(function (e) {
      $('#info-extra').textContent = 'Ping failed: ' + (e && e.message ? e.message : e);
      toast('Ping failed');
    });
  }

  // A server notification that a list changed: offer a refresh.
  function handleServerNotification(msg) {
    var method = (msg && msg.method) || '';
    var label = null;
    if (method === 'notifications/tools/list_changed') label = 'tool';
    else if (method === 'notifications/resources/list_changed') label = 'resource';
    else if (method === 'notifications/prompts/list_changed') label = 'prompt';
    else return; // other notifications are ignored silently
    toast('Server ' + label + ' list changed', { label: 'Refresh', fn: refreshLists });
    var btn = $('#btn-refresh-lists');
    if (btn) {
      btn.style.borderColor = 'var(--accent)';
      setTimeout(function () { btn.style.borderColor = ''; }, 4000);
    }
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
    if (kind === 'sse') return new MCP.SseTransport(url, { headers: headersFn, onNotification: handleServerNotification });
    return new MCP.StreamableHttpTransport(url, { headers: headersFn, onNotification: handleServerNotification });
  }

  // Remember a successful connection: last-server (for safe auto-reconnect)
  // + cached capability lists (for instant offline browsing).
  function rememberConnection(url, kind, proxyUrl, info) {
    state.serverUrl = url;
    state.serverKind = kind;
    if (kind === 'demo') {
      saveJson(LASTSERVER_KEY, { url: 'demo', transport: 'demo', proxy: '', kind: 'demo' });
      return;
    }
    saveJson(LASTSERVER_KEY, {
      url: url,
      transport: ($('#transport-select').value || 'auto'),
      proxy: proxyUrl || '',
      kind: kind
    });
    if (info) {
      saveListsCache(url, {
        tools: info.tools || [],
        resources: info.resources || [],
        prompts: info.prompts || []
      });
    }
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
    state.effectiveUrl = effectiveUrl;
    var headersFn = kind === 'demo' ? undefined : authHeadersFor(url);
    var authHandler = kind === 'demo' ? null : makeAuthHandler(url, proxyUrl, manualToken);

    var connectingLabel = proxyUrl
      ? 'Connecting… waking the proxy if needed (up to a minute on first try)'
      : 'Connecting…';
    setConnecting(true, connectingLabel);
    // The log persists across connects now (capped + scrubbed in onLog),
    // so a reconnect no longer wipes the transcript.
    renderLog();

    // A free-hosted proxy sleeps when idle and can take ~a minute to wake,
    // so with a proxy set each request gets 90s (30s without one), and a
    // transient failure is retried once inside the client (see onRetry).
    var timeoutMs = proxyUrl ? 90000 : 30000;
    var onRetry = function () { setStatus('connecting', 'Proxy did not answer — retrying…'); };
    var client = new MCP.McpClient({
      onLog: onLog, authHandler: authHandler, timeoutMs: timeoutMs,
      onRetry: onRetry, onNotification: handleServerNotification
    });
    var label = kind === 'demo' ? 'Demo server' : url;

    function finishOk(info) {
      state.client = client;
      state.cachedLists = null;
      hideCacheNote();
      rememberConnection(url, kind, proxyUrl, info);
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
            var client2 = new MCP.McpClient({
              onLog: onLog, authHandler: authHandler, timeoutMs: timeoutMs,
              onRetry: onRetry, onNotification: handleServerNotification
            });
            client2.connect(makeTransport('sse', effectiveUrl, headersFn)).then(function (info) {
              state.client = client2;
              state.cachedLists = null;
              hideCacheNote();
              rememberConnection(url, kind, proxyUrl, info);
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
    // Fall back to the cached lists for the last server, if any.
    showCachedListsIfAny();
  }

  // Safe auto-reconnect on page load. A shared link (?server=...) only
  // prefills the fields — it never connects by itself. Auto-connect
  // happens ONLY when the prefilled server is the last-used one AND
  // either it is the demo server or a stored, non-expired access token
  // exists for it. An OAuth redirect is never triggered on page load.
  function maybeAutoReconnect() {
    if (state.connecting || state.client) return;
    var shared = parseShareParams();
    if (shared.server) {
      $('#url-input').value = shared.server;
      if (shared.proxy) {
        $('#proxy-input').value = shared.proxy;
        saveStored(PROXY_KEY, shared.proxy);
      }
      renderAuthState(shared.server);
    }
    var last = loadJson(LASTSERVER_KEY, null);
    if (!last || !last.url) return;
    var prefilled = $('#url-input').value.trim();
    if (!shared.server && last.kind !== 'demo') {
      $('#url-input').value = last.url;
      if (last.proxy) $('#proxy-input').value = last.proxy;
      $('#transport-select').value = last.transport || 'auto';
      renderAuthState(last.url);
      prefilled = last.url;
    }
    // Auto-connect only when the field shows the last server. A shared
    // link never triggers an auto-connect by itself.
    if (last.kind === 'demo') {
      if (shared.server) return;
      toast('Reconnecting to demo server…');
      connectWith('demo', '');
      return;
    }
    if (prefilled !== last.url) return;
    var o = oauth();
    var t = o && o.getStoredToken(last.url);
    if (t && t.access_token && o && !o.isTokenExpired(last.url)) {
      toast('Reconnecting to last server…');
      connectWith(last.transport || 'auto', last.url);
    }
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
    else if (name === 'history') renderHistory();
    else if (name === 'saved') renderSaved();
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
    restoreLog();
    renderHistoryCount();
    renderSaved();
    // Offline browsing: cached lists for the last server, if any.
    showCachedListsIfAny();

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
    $('#btn-refresh-token').addEventListener('click', refreshTokenCurrent);
    $('#btn-bookmark').addEventListener('click', bookmarkCurrentServer);
    $('#btn-share-link').addEventListener('click', copyShareLink);
    $('#btn-ping').addEventListener('click', pingCurrent);
    $('#btn-refresh-lists').addEventListener('click', refreshLists);
    $('#btn-disconnect').addEventListener('click', disconnect);
    $('#btn-history-clear').addEventListener('click', function () {
      saveJson(HISTORY_KEY, []);
      renderHistory();
      toast('History cleared');
    });

    // OAuth callback: if the authorization server just redirected back
    // with ?code=...&state=..., exchange the code for tokens, strip the
    // query params, and auto-connect with the new token. Otherwise (no
    // callback) fall through to the safe auto-reconnect below.
    window._mcpOAuth.handleCallback(window.location.search).then(function (res) {
      if (!res) { maybeAutoReconnect(); return; }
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
      maybeAutoReconnect();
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
      downloadFile('mcp-inspector-log.json', JSON.stringify(state.logEntries, null, 2), 'application/json');
    });
    $('#btn-log-clear').addEventListener('click', function () {
      state.logEntries = [];
      saveJson(LOG_KEY, []);
      renderLog();
      var count = $('#log-count');
      if (count) count.textContent = '0';
    });
    $('#log-filter').addEventListener('input', function () {
      logFilter.text = this.value;
      renderLog();
    });
    $('#log-dir-filter').addEventListener('change', function () {
      logFilter.dir = this.value;
      renderLog();
    });

    // Export / import (saved calls and all data).
    $('#btn-export-saved').addEventListener('click', function () {
      downloadFile('mcp-inspector-saved-calls.json', JSON.stringify(loadSavedCalls(), null, 2), 'application/json');
      toast('Saved calls exported');
    });
    $('#btn-import-saved').addEventListener('click', function () { $('#import-saved-file').click(); });
    $('#import-saved-file').addEventListener('change', function () {
      var f = this.files && this.files[0];
      if (!f) return;
      this.value = '';
      readJsonFile(f, function (data) {
        var list = Array.isArray(data) ? data : (data && data.savedCalls);
        if (!Array.isArray(list)) { toast('Import failed: expected a list of saved calls.'); return; }
        var good = list.filter(function (s) {
          return s && typeof s === 'object' && s.name && s.tool && s.args !== undefined;
        });
        var merged = loadSavedCalls();
        good.forEach(function (s) {
          merged.unshift(scrubForStorage({
            name: s.name, collection: s.collection || 'General',
            serverUrl: s.serverUrl || '', tool: s.tool, args: s.args
          }));
        });
        saveJson(SAVED_KEY, merged);
        renderSaved();
        toast('Imported ' + good.length + ' saved call' + (good.length === 1 ? '' : 's'));
      });
    });
    $('#btn-export-all').addEventListener('click', function () {
      downloadFile('mcp-inspector-data.json', JSON.stringify(exportDataObject(), null, 2), 'application/json');
      toast('All data exported (no tokens included)');
    });
    $('#btn-import-all').addEventListener('click', function () { $('#import-all-file').click(); });
    $('#import-all-file').addEventListener('change', function () {
      var f = this.files && this.files[0];
      if (!f) return;
      this.value = '';
      readJsonFile(f, function (data) {
        var res = importDataObject(data);
        if (!res.ok) { toast('Import failed: ' + res.msg); return; }
        var c = res.counts;
        toast('Imported ' + c.bookmarks + ' bookmarks, ' + c.savedCalls + ' saved calls, ' +
          c.history + ' history entries');
      });
    });

    // Ctrl/Cmd+Enter calls the open tool (or gets the open prompt).
    // Typing is never hijacked: it only fires on the explicit chord,
    // and never while an IME composition is in progress.
    document.addEventListener('keydown', function (e) {
      if (e.isComposing) return;
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        var toolDetail = $('#tool-detail');
        var promptDetail = $('#prompt-detail');
        if (toolDetail && toolDetail.style.display !== 'none' && state.selectedTool) {
          e.preventDefault();
          callSelectedTool();
        } else if (promptDetail && promptDetail.style.display !== 'none' && state.selectedPrompt) {
          e.preventDefault();
          getSelectedPrompt();
        }
      }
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
    window.__mcpInspector = {
      highlightJson: highlightJson,
      textBlock: textBlock,
      buildForm: buildForm,
      extractSuggestedParams: extractSuggestedParams,
      deepResolveSchema: deepResolveSchema,
      resolveNode: resolveNode,
      buildCurl: buildCurl,
      renderJsonTree: renderJsonTree,
      loadHistory: loadHistory,
      addHistory: addHistory,
      loadSavedCalls: loadSavedCalls,
      saveSavedCall: saveSavedCall,
      loadBookmarks: loadBookmarks,
      saveBookmark: saveBookmark,
      loadLastArgs: loadLastArgs,
      saveLastArgs: saveLastArgs,
      exportDataObject: exportDataObject,
      importDataObject: importDataObject,
      scrubForStorage: scrubForStorage,
      parseShareParams: parseShareParams,
      shareLinkFor: shareLinkFor,
      loadListsCache: loadListsCache,
      saveListsCache: saveListsCache,
      getState: function () { return state; }
    };
  }
})();
