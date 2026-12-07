/* ============================================================================
 * MCP Inspector — mcp-client.js
 * ----------------------------------------------------------------------------
 * Transport-agnostic MCP client (JSON-RPC 2.0) + built-in demo server.
 *
 * Works in the browser AND in Node (no DOM, no dependencies).
 * - Browser:  <script> inlining defines window.MCP = { McpClient, ... }
 * - Node:     module.exports = { McpClient, ... }
 *
 * Transports (all behind one interface):
 *   StreamableHttpTransport  — current MCP spec (POST, JSON or SSE replies)
 *   SseTransport             — legacy SSE transport (GET stream + POST endpoint)
 *   DemoTransport            — in-process demo server (same code path as real)
 *
 * Every transport implements:
 *   send(request) -> Promise<responseObject | null>
 *     (null = notification accepted / HTTP 202 with no body)
 *   getSessionId() -> string | null
 *   close() -> void
 * ========================================================================== */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
  } else {
    root.MCP = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Small helpers                                                       */
  /* ------------------------------------------------------------------ */

  function nowIso() { return new Date().toISOString(); }

  function uuid() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
  }

  // Error type with a machine-readable code so the UI can explain it plainly.
  // codes: NETWORK (fetch failed — usually CORS in a browser), HTTP, RPC,
  // TIMEOUT, PROTOCOL.
  function McpError(message, code, detail) {
    var e = new Error(message);
    e.name = 'McpError';
    e.code = code || 'PROTOCOL';
    if (detail !== undefined) e.detail = detail;
    return e;
  }

  // A fetch() implementation: global fetch in browser / Node 18+.
  function defaultFetch() {
    if (typeof fetch !== 'undefined') return fetch;
    throw McpError('No fetch() available in this environment', 'PROTOCOL');
  }

  /* ------------------------------------------------------------------ */
  /* SSE parsing — incremental, works on streamed text chunks            */
  /* ------------------------------------------------------------------ */

  // Feed text chunks with push(chunk); returns any complete events parsed.
  // Each event: { event: string|null, data: string, id: string|null }
  function SseParser() {
    this.buf = '';
    this.current = { event: null, data: [], id: null };
  }
  SseParser.prototype.push = function (chunk) {
    this.buf += chunk;
    var out = [];
    var idx;
    while ((idx = this.buf.indexOf('\n')) !== -1) {
      var line = this.buf.slice(0, idx).replace(/\r$/, '');
      this.buf = this.buf.slice(idx + 1);
      if (line === '') {
        // Blank line = end of one event.
        if (this.current.data.length > 0) {
          out.push({
            event: this.current.event,
            data: this.current.data.join('\n'),
            id: this.current.id
          });
        }
        this.current = { event: null, data: [], id: null };
      } else if (line.indexOf('event:') === 0) {
        this.current.event = line.slice(6).trim();
      } else if (line.indexOf('data:') === 0) {
        // Per spec, "data:" may be followed by an optional single space.
        var v = line.slice(5);
        if (v.charAt(0) === ' ') v = v.slice(1);
        this.current.data.push(v);
      } else if (line.indexOf('id:') === 0) {
        this.current.id = line.slice(3).trim();
      }
      // ":", "retry:" and unknown fields are ignored.
    }
    return out;
  };

  // Read a fetch Response body as SSE events, invoking onEvent for each.
  // Resolves when the stream ends. Rejects on network error / abort.
  function readSseStream(response, onEvent, signal) {
    var reader = response.body.getReader();
    var decoder = new TextDecoder();
    var parser = new SseParser();
    function pump() {
      return reader.read().then(function (result) {
        if (result.done) return;
        var events = parser.push(decoder.decode(result.value, { stream: true }));
        for (var i = 0; i < events.length; i++) onEvent(events[i]);
        return pump();
      });
    }
    return pump();
  }

  /* ------------------------------------------------------------------ */
  /* Streamable HTTP transport (current MCP spec)                        */
  /* ------------------------------------------------------------------ */

  function StreamableHttpTransport(url, opts) {
    opts = opts || {};
    this.url = url;
    this.fetchFn = opts.fetchFn || defaultFetch();
    this.sessionId = null;
    this.extraHeaders = opts.headers || {};
  }

  StreamableHttpTransport.prototype.getSessionId = function () { return this.sessionId; };
  StreamableHttpTransport.prototype.close = function () {};

  StreamableHttpTransport.prototype.send = function (request, signal) {
    var self = this;
    var headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream'
    };
    if (self.sessionId) headers['Mcp-Session-Id'] = self.sessionId;
    for (var k in self.extraHeaders) headers[k] = self.extraHeaders[k];

    var fetchP;
    try {
      fetchP = self.fetchFn(self.url, {
        method: 'POST',
        headers: headers,
        body: JSON.stringify(request),
        signal: signal
      });
    } catch (e) {
      return Promise.reject(McpError('Network request failed: ' + e.message, 'NETWORK'));
    }

    return fetchP.then(function (res) {
      var sid = null;
      if (res.headers && typeof res.headers.get === 'function') {
        sid = res.headers.get('mcp-session-id') || res.headers.get('Mcp-Session-Id');
      }
      if (sid) self.sessionId = sid;

      if (res.status === 202) return null; // accepted, no body (notification)

      if (!res.ok) {
        var msg = 'HTTP ' + res.status + ' ' + (res.statusText || '');
        return res.text().then(function (body) {
          var detail = body ? body.slice(0, 500) : '';
          throw McpError(msg, 'HTTP', detail);
        }).catch(function (e) {
          if (e instanceof Error && e.name === 'McpError') throw e;
          throw McpError(msg, 'HTTP');
        });
      }

      var ctype = '';
      if (res.headers && typeof res.headers.get === 'function') {
        ctype = (res.headers.get('content-type') || '').toLowerCase();
      }

      if (ctype.indexOf('text/event-stream') !== -1) {
        // SSE stream of JSON-RPC messages; collect them, return the one
        // matching this request id (or the last message if none matches).
        var messages = [];
        return readSseStream(res, function (ev) {
          if (!ev.data) return;
          try { messages.push(JSON.parse(ev.data)); } catch (e) { /* ignore */ }
        }, signal).then(function () {
          if (messages.length === 0) return null;
          for (var i = 0; i < messages.length; i++) {
            if (messages[i].id !== undefined && messages[i].id === request.id) return messages[i];
          }
          return messages[messages.length - 1];
        });
      }

      // Plain JSON body: a single JSON-RPC message.
      return res.json().then(function (data) { return data; });
    }).catch(function (e) {
      if (e && e.name === 'McpError') throw e;
      if (e && e.name === 'AbortError') throw McpError('Request timed out', 'TIMEOUT');
      throw McpError('Network request failed: ' + (e && e.message ? e.message : e), 'NETWORK');
    });
  };

  /* ------------------------------------------------------------------ */
  /* Legacy SSE transport                                                */
  /* ------------------------------------------------------------------ */

  function SseTransport(url, opts) {
    opts = opts || {};
    this.url = url;
    this.fetchFn = opts.fetchFn || defaultFetch();
    this.endpoint = null;      // resolved POST URL from the `endpoint` event
    this.endpointPromise = null;
    this.pending = {};         // id -> {resolve, reject}
    this.onNotification = opts.onNotification || null;
    this.onServerRequest = opts.onServerRequest || null;
    this._closed = false;
    this._reader = null;
  }

  SseTransport.prototype.getSessionId = function () { return null; };

  SseTransport.prototype.close = function () {
    this._closed = true;
    if (this._reader) { try { this._reader.cancel(); } catch (e) { /* ignore */ } }
    for (var id in this.pending) {
      this.pending[id].reject(McpError('Transport closed', 'PROTOCOL'));
    }
    this.pending = {};
  };

  // Start the GET event stream; resolves once the `endpoint` event arrives.
  SseTransport.prototype._ensureStream = function () {
    var self = this;
    if (self.endpointPromise) return self.endpointPromise;
    self.endpointPromise = (function () {
      var fetchP;
      try {
        fetchP = self.fetchFn(self.url, {
          method: 'GET',
          headers: { Accept: 'text/event-stream' }
        });
      } catch (e) {
        return Promise.reject(McpError('Network request failed: ' + e.message, 'NETWORK'));
      }
      return fetchP.then(function (res) {
        if (!res.ok) throw McpError('HTTP ' + res.status + ' ' + (res.statusText || ''), 'HTTP');
        var parser = new SseParser();
        var reader = res.body.getReader();
        self._reader = reader;
        var decoder = new TextDecoder();
        function pump() {
          if (self._closed) return Promise.resolve();
          return reader.read().then(function (result) {
            if (result.done) return;
            var events = parser.push(decoder.decode(result.value, { stream: true }));
            for (var i = 0; i < events.length; i++) self._handleEvent(events[i]);
            return pump();
          }).catch(function (e) {
            if (self._closed) return;
            // Stream broke: fail pending requests.
            for (var id in self.pending) {
              self.pending[id].reject(McpError('SSE stream ended: ' + e.message, 'NETWORK'));
            }
            self.pending = {};
          });
        }
        pump();
        // Wait for the endpoint event.
        return new Promise(function (resolve, reject) {
          var timer = setTimeout(function () {
            reject(McpError('No endpoint event received from SSE stream', 'PROTOCOL'));
          }, 30000);
          var check = setInterval(function () {
            if (self.endpoint) {
              clearInterval(check);
              clearTimeout(timer);
              resolve();
            }
          }, 25);
        });
      }).catch(function (e) {
        if (e && e.name === 'McpError') throw e;
        throw McpError('Network request failed: ' + (e && e.message ? e.message : e), 'NETWORK');
      });
    })();
    return self.endpointPromise;
  };

  SseTransport.prototype._handleEvent = function (ev) {
    var self = this;
    if (ev.event === 'endpoint' && ev.data) {
      try {
        // Endpoint may be relative — resolve against the base URL.
        self.endpoint = new URL(ev.data.trim(), self.url).toString();
      } catch (e) {
        self.endpoint = ev.data.trim();
      }
      return;
    }
    if (!ev.data) return;
    var msg;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    if (msg.id !== undefined && self.pending[msg.id]) {
      var p = self.pending[msg.id];
      delete self.pending[msg.id];
      p.resolve(msg);
    } else if (msg.method) {
      // Server-initiated request: answer "Method not found" best-effort.
      if (msg.id !== undefined && self.endpoint) {
        var errResp = { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } };
        self.fetchFn(self.endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
          body: JSON.stringify(errResp)
        }).catch(function () { /* ignore */ });
      }
      if (self.onServerRequest) self.onServerRequest(msg);
    } else if (self.onNotification) {
      self.onNotification(msg);
    }
  };

  SseTransport.prototype.send = function (request) {
    var self = this;
    return self._ensureStream().then(function () {
      if (!self.endpoint) throw McpError('No endpoint from SSE stream', 'PROTOCOL');
      if (request.id === undefined) {
        // Notification: fire-and-forget POST.
        return self.fetchFn(self.endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
          body: JSON.stringify(request)
        }).then(function () { return null; });
      }
      var p = new Promise(function (resolve, reject) {
        self.pending[request.id] = { resolve: resolve, reject: reject };
      });
      return self.fetchFn(self.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify(request)
      }).then(function (res) {
        if (!res.ok) {
          delete self.pending[request.id];
          throw McpError('HTTP ' + res.status + ' ' + (res.statusText || ''), 'HTTP');
        }
        return p;
      }).catch(function (e) {
        delete self.pending[request.id];
        if (e && e.name === 'McpError') throw e;
        throw McpError('Network request failed: ' + (e && e.message ? e.message : e), 'NETWORK');
      });
    });
  };

  /* ------------------------------------------------------------------ */
  /* Demo server — runs in-process, behind the same transport interface  */
  /* ------------------------------------------------------------------ */

  var DEMO_TOOLS = [
    {
      name: 'echo',
      description: 'Echoes your message back.',
      inputSchema: {
        type: 'object',
        properties: {
          message: { type: 'string', description: 'The message to echo back.' }
        },
        required: ['message']
      }
    },
    {
      name: 'add',
      description: 'Adds two numbers and returns the sum.',
      inputSchema: {
        type: 'object',
        properties: {
          a: { type: 'number', description: 'First number.' },
          b: { type: 'number', description: 'Second number.' }
        },
        required: ['a', 'b']
      }
    },
    {
      name: 'current_time',
      description: 'Returns the current date and time.',
      inputSchema: { type: 'object', properties: {} }
    },
    {
      name: 'uuid',
      description: 'Generates a random UUID (v4).',
      inputSchema: { type: 'object', properties: {} }
    },
    {
      name: 'greet',
      description: 'Greets someone, in a style of your choosing.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Who to greet.' },
          style: {
            type: 'string',
            enum: ['formal', 'casual', 'excited'],
            description: 'Tone of the greeting.',
            default: 'casual'
          },
          shout: { type: 'boolean', description: 'SHOUT THE GREETING.', default: false }
        },
        required: ['name']
      }
    }
  ];

  var DEMO_RESOURCES = [
    { uri: 'demo://hello', name: 'Hello file', description: 'A short hello from the demo server.', mimeType: 'text/plain' },
    { uri: 'demo://config', name: 'Server config', description: 'Demo server configuration as JSON.', mimeType: 'application/json' }
  ];

  var DEMO_PROMPTS = [
    {
      name: 'review-code',
      description: 'Ask for a code review of a snippet.',
      arguments: [
        { name: 'language', description: 'Programming language.', required: false },
        { name: 'focus', description: 'What to focus on.', required: false }
      ]
    },
    {
      name: 'summarize',
      description: 'Summarize a piece of text.',
      arguments: [
        { name: 'text', description: 'Text to summarize.', required: true },
        { name: 'maxSentences', description: 'Maximum sentences in the summary.', required: false }
      ]
    }
  ];

  function demoTextResult(text, extra) {
    var r = { content: [{ type: 'text', text: text }] };
    if (extra) for (var k in extra) r[k] = extra[k];
    return r;
  }

  function handleDemoRequest(req) {
    var method = req.method;
    var p = req.params || {};

    if (method === 'initialize') {
      return {
        protocolVersion: p.protocolVersion || '2025-06-18',
        capabilities: { tools: {}, resources: {}, prompts: {} },
        serverInfo: { name: 'Demo MCP Server', version: '1.0.0' }
      };
    }
    if (method === 'notifications/initialized' || method.indexOf('notifications/') === 0) {
      return null; // notifications get no response
    }
    if (method === 'tools/list') return { tools: DEMO_TOOLS };
    if (method === 'resources/list') return { resources: DEMO_RESOURCES };
    if (method === 'prompts/list') return { prompts: DEMO_PROMPTS };

    if (method === 'tools/call') {
      var name = p.name;
      var args = p.arguments || {};
      if (name === 'echo') {
        if (typeof args.message !== 'string') {
          throw { code: -32602, message: 'Invalid params: "message" (string) is required.' };
        }
        return demoTextResult('Echo: ' + args.message);
      }
      if (name === 'add') {
        if (typeof args.a !== 'number' || typeof args.b !== 'number') {
          throw { code: -32602, message: 'Invalid params: "a" and "b" (numbers) are required.' };
        }
        var sum = args.a + args.b;
        return demoTextResult(args.a + ' + ' + args.b + ' = ' + sum, {
          structuredContent: { a: args.a, b: args.b, sum: sum }
        });
      }
      if (name === 'current_time') {
        return demoTextResult('Current time: ' + new Date().toISOString());
      }
      if (name === 'uuid') {
        return demoTextResult('Generated UUID: ' + uuid());
      }
      if (name === 'greet') {
        if (typeof args.name !== 'string') {
          throw { code: -32602, message: 'Invalid params: "name" (string) is required.' };
        }
        var style = args.style || 'casual';
        var text;
        if (style === 'formal') text = 'Good day, ' + args.name + '. It is a pleasure to make your acquaintance.';
        else if (style === 'excited') text = 'Hey ' + args.name + '!!! Great to see you!!!';
        else text = 'Hey ' + args.name + ', how is it going?';
        if (args.shout) text = text.toUpperCase();
        return demoTextResult(text);
      }
      throw { code: -32602, message: 'Unknown tool: ' + name };
    }

    if (method === 'resources/read') {
      if (p.uri === 'demo://hello') {
        return { contents: [{ uri: p.uri, mimeType: 'text/plain', text: 'Hello from the demo MCP server!\n\nThis resource was read over the MCP protocol.' }] };
      }
      if (p.uri === 'demo://config') {
        return { contents: [{ uri: p.uri, mimeType: 'application/json', text: JSON.stringify({ server: 'demo', version: '1.0.0', features: ['tools', 'resources', 'prompts'] }, null, 2) }] };
      }
      throw { code: -32602, message: 'Unknown resource: ' + p.uri };
    }

    if (method === 'prompts/get') {
      if (p.name === 'review-code') {
        var lang = (p.arguments && p.arguments.language) || 'your language';
        var focus = (p.arguments && p.arguments.focus) || 'general quality';
        return { messages: [{ role: 'user', content: { type: 'text', text: 'Please review this ' + lang + ' code, focusing on ' + focus + '. Point out bugs, suggest improvements, and explain your reasoning.' } }] };
      }
      if (p.name === 'summarize') {
        var text = (p.arguments && p.arguments.text) || '';
        var max = (p.arguments && p.arguments.maxSentences) || 3;
        return { messages: [{ role: 'user', content: { type: 'text', text: 'Summarize the following text in at most ' + max + ' sentences:\n\n' + text } }] };
      }
      throw { code: -32602, message: 'Unknown prompt: ' + p.name };
    }

    throw { code: -32601, message: 'Method not found: ' + method };
  }

  function DemoTransport(opts) {
    opts = opts || {};
    this.delayMs = opts.delayMs !== undefined ? opts.delayMs : 40;
    this.sessionId = 'demo-session-1';
  }
  DemoTransport.prototype.getSessionId = function () { return this.sessionId; };
  DemoTransport.prototype.close = function () {};

  DemoTransport.prototype.send = function (request) {
    var self = this;
    return new Promise(function (resolve) {
      setTimeout(function () {
        if (request.id === undefined) {
          try { handleDemoRequest(request); } catch (e) { /* notifications: ignore */ }
          resolve(null);
          return;
        }
        var response = { jsonrpc: '2.0', id: request.id };
        try {
          var result = handleDemoRequest(request);
          response.result = result;
        } catch (e) {
          response.error = {
            code: (e && e.code) || -32603,
            message: (e && e.message) || 'Internal error'
          };
        }
        resolve(response);
      }, self.delayMs);
    });
  };

  /* ------------------------------------------------------------------ */
  /* McpClient                                                           */
  /* ------------------------------------------------------------------ */

  var PROTOCOL_VERSIONS = ['2025-06-18', '2024-11-05'];

  function McpClient(opts) {
    opts = opts || {};
    this.timeoutMs = opts.timeoutMs || 30000;
    this.onLog = opts.onLog || null;
    this.transport = null;
    this.nextId = 1;
    this.connected = false;
    this.serverInfo = null;
    this.protocolVersion = null;
    this.capabilities = null;
    this.sessionId = null;
    this.tools = [];
    this.resources = [];
    this.prompts = [];
  }

  McpClient.prototype._log = function (dir, method, payload) {
    if (this.onLog) {
      try { this.onLog({ ts: nowIso(), dir: dir, method: method, payload: payload }); } catch (e) { /* ignore */ }
    }
  };

  McpClient.prototype._withTimeout = function (promise, ms) {
    var timeoutMs = ms || this.timeoutMs;
    var timer;
    var timeoutP = new Promise(function (_, reject) {
      timer = setTimeout(function () {
        reject(McpError('Request timed out after ' + timeoutMs + 'ms', 'TIMEOUT'));
      }, timeoutMs);
    });
    return Promise.race([promise, timeoutP]).then(function (v) {
      clearTimeout(timer);
      return v;
    }, function (e) {
      clearTimeout(timer);
      throw e;
    });
  };

  // Low-level JSON-RPC request. Returns the `result` (or null for a
  // notification / 202). Throws McpError on transport or JSON-RPC errors.
  McpClient.prototype.request = function (method, params, opts) {
    opts = opts || {};
    var self = this;
    if (!self.transport) throw McpError('Not connected', 'PROTOCOL');
    var id = self.nextId++;
    var req = { jsonrpc: '2.0', id: id, method: method };
    if (params !== undefined) req.params = params;

    self._log('out', method, req);

    var controller = null;
    var signal = null;
    if (typeof AbortController !== 'undefined') {
      controller = new AbortController();
      signal = controller.signal;
    }
    var sendP = self.transport.send(req, signal);
    var timed = self._withTimeout(sendP, opts.timeoutMs);
    if (controller) {
      timed.then(function () { /* done */ }, function () { try { controller.abort(); } catch (e) { /* ignore */ } });
    }

    return timed.then(function (resp) {
      if (resp === null || resp === undefined) return null; // notification / 202
      self._log('in', method, resp);
      if (resp.error) {
        throw McpError(
          'Server error (' + resp.error.code + '): ' + resp.error.message,
          'RPC', resp.error
        );
      }
      return resp.result !== undefined ? resp.result : resp;
    });
  };

  // Fire-and-forget notification (no id, no response expected).
  McpClient.prototype.notify = function (method, params) {
    var self = this;
    if (!self.transport) return Promise.resolve();
    var req = { jsonrpc: '2.0', method: method };
    if (params !== undefined) req.params = params;
    self._log('out', method, req);
    return Promise.resolve(self.transport.send(req)).then(function () { return null; })
      .catch(function () { return null; }); // notifications never fail the flow
  };

  McpClient.prototype.connect = function (transport) {
    var self = this;
    self.transport = transport;
    self.connected = false;

    var lastErr = null;
    var chain = Promise.resolve();
    var initResult = null;
    var usedVersion = null;

    PROTOCOL_VERSIONS.forEach(function (ver) {
      chain = chain.then(function () {
        if (initResult) return;
        return self.request('initialize', {
          protocolVersion: ver,
          capabilities: {},
          clientInfo: { name: 'MCP Inspector', version: '1.0.0' }
        }).then(function (res) {
          initResult = res;
          usedVersion = ver;
        }).catch(function (e) {
          lastErr = e;
          // Try the next protocol version on any initialize failure.
        });
      });
    });

    return chain.then(function () {
      if (!initResult) {
        throw lastErr || McpError('Initialize failed', 'PROTOCOL');
      }
      self.protocolVersion = (initResult && initResult.protocolVersion) || usedVersion;
      self.capabilities = initResult.capabilities || {};
      self.serverInfo = initResult.serverInfo || { name: 'Unknown server' };
      self.sessionId = transport.getSessionId ? transport.getSessionId() : null;

      return self.notify('notifications/initialized').then(function () {
        // Capability discovery: each list is best-effort — a server that
        // does not implement a list returns "Method not found"; treat as empty.
        function listOrEmpty(method, key) {
          return self.request(method, {}).then(function (res) {
            return (res && res[key]) || [];
          }).catch(function () { return []; });
        }
        return Promise.all([
          listOrEmpty('tools/list', 'tools'),
          listOrEmpty('resources/list', 'resources'),
          listOrEmpty('prompts/list', 'prompts')
        ]);
      }).then(function (lists) {
        self.tools = lists[0];
        self.resources = lists[1];
        self.prompts = lists[2];
        self.connected = true;
        return {
          serverInfo: self.serverInfo,
          protocolVersion: self.protocolVersion,
          capabilities: self.capabilities,
          sessionId: self.sessionId,
          tools: self.tools,
          resources: self.resources,
          prompts: self.prompts
        };
      });
    });
  };

  McpClient.prototype.disconnect = function () {
    if (this.transport && this.transport.close) {
      try { this.transport.close(); } catch (e) { /* ignore */ }
    }
    this.transport = null;
    this.connected = false;
    this.serverInfo = null;
    this.tools = [];
    this.resources = [];
    this.prompts = [];
  };

  McpClient.prototype.callTool = function (name, args) {
    return this.request('tools/call', { name: name, arguments: args || {} });
  };

  McpClient.prototype.readResource = function (uri) {
    return this.request('resources/read', { uri: uri });
  };

  McpClient.prototype.getPrompt = function (name, args) {
    return this.request('prompts/get', { name: name, arguments: args || {} });
  };

  // Friendly one-line explanation for a transport failure, for the UI.
  function explainError(e) {
    if (!e) return 'Unknown error';
    if (e.code === 'NETWORK') {
      return 'This server blocked the browser request (CORS) — use the built-in proxy (see README) or a CORS-enabled server.';
    }
    if (e.code === 'TIMEOUT') return 'Request timed out after 30s — the server may be slow or unreachable.';
    if (e.code === 'HTTP') return 'Server returned an HTTP error: ' + e.message + (e.detail ? ' — ' + e.detail : '');
    if (e.code === 'RPC') return e.message;
    return e.message || String(e);
  }

  return {
    McpClient: McpClient,
    McpError: McpError,
    StreamableHttpTransport: StreamableHttpTransport,
    SseTransport: SseTransport,
    DemoTransport: DemoTransport,
    explainError: explainError,
    SseParser: SseParser,
    PROTOCOL_VERSIONS: PROTOCOL_VERSIONS
  };
});
