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

  function setConnecting(b) {
    state.connecting = b;
    $('#btn-connect').disabled = b;
    $('#btn-demo').disabled = b;
    var demo2 = $('#btn-demo-2');
    if (demo2) demo2.disabled = b;
    if (b) setStatus('connecting', 'Connecting…');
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
    $('#tool-schema').textContent = JSON.stringify(schema, null, 2);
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
      resultBox.innerHTML = '<div class="error-box">' + escapeHtml(MCP.explainError(e)) + '</div>';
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
    if (texts.length) {
      var pre = document.createElement('pre');
      pre.className = 'result-text' + (isError ? ' is-error' : '');
      pre.textContent = texts.join('\n');
      box.appendChild(pre);
    }
    if (res && res.structuredContent !== undefined) {
      var label = el('div', 'result-sub', 'structuredContent');
      box.appendChild(label);
      var sp = document.createElement('pre');
      sp.className = 'result-json';
      sp.textContent = JSON.stringify(res.structuredContent, null, 2);
      box.appendChild(sp);
    }
    if (!texts.length && res && res.structuredContent === undefined) {
      var raw = document.createElement('pre');
      raw.className = 'result-json';
      raw.textContent = JSON.stringify(res, null, 2);
      box.appendChild(raw);
    }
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
        var pre = document.createElement('pre');
        pre.className = 'result-text';
        pre.textContent = c.text !== undefined ? c.text : JSON.stringify(c, null, 2);
        body.appendChild(pre);
      });
      var copyBtn = el('button', 'mini-btn', 'Copy content');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', function () {
        copyText(contents.map(function (c) { return c.text || ''; }).join('\n'), copyBtn);
      });
      body.appendChild(copyBtn);
    }).catch(function (e) {
      body.innerHTML = '<div class="error-box">' + escapeHtml(MCP.explainError(e)) + '</div>';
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
        var pre = document.createElement('pre');
        pre.className = 'result-text';
        var c = m.content;
        pre.textContent = (c && c.text) ? c.text : JSON.stringify(c, null, 2);
        box.appendChild(pre);
      });
    }).catch(function (e) {
      box.innerHTML = '<div class="error-box">' + escapeHtml(MCP.explainError(e)) + '</div>';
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

  function makeTransport(kind, url) {
    if (kind === 'demo') return new MCP.DemoTransport();
    if (kind === 'sse') return new MCP.SseTransport(url);
    return new MCP.StreamableHttpTransport(url);
  }

  function connectWith(kind, url) {
    if (state.connecting) return;
    if (kind !== 'demo' && !url) { toast('Enter a server URL, or try the demo server.'); return; }
    if (kind !== 'demo') {
      if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
      try { new URL(url); } catch (e) { toast('That URL does not look valid.'); return; }
    }

    setConnecting(true);
    state.logEntries = [];
    renderLog();

    var client = new MCP.McpClient({ onLog: onLog });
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
      toast('Connected to ' + ((info.serverInfo && info.serverInfo.name) || label));
    }

    function finishErr(e) {
      setConnecting(false);
      setStatus('disconnected', 'Disconnected');
      showConnectError(e);
    }

    if (kind === 'auto') {
      // Try Streamable HTTP first; fall back to legacy SSE on 404/405.
      client.connect(makeTransport('streamable', url)).then(finishOk, function (e) {
        var status = e && e.detail ? String(e.detail).slice(0, 200) : '';
        var is404 = e && e.code === 'HTTP' && /404|405/.test(e.message);
        if (is404) {
          var client2 = new MCP.McpClient({ onLog: onLog });
          client2.connect(makeTransport('sse', url)).then(function (info) {
            state.client = client2;
            renderServerInfo(info);
            renderTools(''); renderResources(''); renderPrompts('');
            setStatus('connected', 'Connected (SSE) · ' + ((info.serverInfo && info.serverInfo.name) || url));
            setConnecting(false);
            saveRecent(url, 'auto');
            renderRecents();
            toast('Connected via legacy SSE transport');
          }, finishErr);
        } else {
          finishErr(e);
        }
      });
      return;
    }

    client.connect(makeTransport(kind, url)).then(finishOk, finishErr);
  }

  function showConnectError(e) {
    var box = $('#connect-error');
    box.style.display = 'block';
    box.innerHTML = '<strong>Could not connect.</strong><br>' + escapeHtml(MCP.explainError(e));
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
    setStatus('disconnected', 'Disconnected');
    renderRecents();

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
})();
