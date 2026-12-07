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
  // TIMEOUT, PROTOCOL, AUTH_REDIRECT (an OAuth sign-in redirect is starting).
  // HTTP errors also carry .status and .wwwAuthenticate (the 401 challenge)
  // when the transport captured them.
  function McpError(message, code, detail) {
    var e = new Error(message);
    e.name = 'McpError';
    e.code = code || 'PROTOCOL';
    if (detail !== undefined) e.detail = detail;
    return e;
  }

  // A fetch() implementation: global fetch in browser / Node 18+.
  // Bound to the global object: bare `fetch` is a brand-checked method of
  // Window in browsers, so calling it as `transport.fetchFn(url)` (this =
  // the transport) throws "Illegal invocation" before any request is made.
  // Binding once here fixes every call site (both transports + McpOAuth).
  function defaultFetch() {
    if (typeof fetch !== 'undefined') {
      return fetch.bind((typeof globalThis !== 'undefined') ? globalThis : root);
    }
    throw McpError('No fetch() available in this environment', 'PROTOCOL');
  }

  /* ------------------------------------------------------------------ */
  /* Base64url + PKCE helpers (OAuth, RFC 7636)                         */
  /* ------------------------------------------------------------------ */

  // bytes (Uint8Array) -> unpadded base64url string. Prefers Buffer
  // (Node); falls back to btoa (browser).
  function base64urlEncode(bytes) {
    var b64;
    if (typeof Buffer !== 'undefined') {
      b64 = Buffer.from(bytes).toString('base64');
    } else {
      var bin = '';
      for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      b64 = btoa(bin);
    }
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  // Cryptographically random string of unreserved chars, `length` chars.
  function randomTokenString(length) {
    var bytes = new Uint8Array(Math.ceil((length * 3) / 4));
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(bytes);
    } else {
      // No WebCrypto (very old environment): not for production use, but
      // keeps the flow working instead of failing outright.
      for (var i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    return base64urlEncode(bytes).slice(0, length);
  }

  // S256 code challenge for a verifier: base64url(SHA-256(ascii(verifier))).
  // Requires crypto.subtle (secure context in browsers, always in Node).
  function pkceChallenge(verifier) {
    if (typeof crypto === 'undefined' || !crypto.subtle) {
      return Promise.reject(McpError(
        'PKCE needs a secure context (crypto.subtle is unavailable)', 'PROTOCOL'));
    }
    var data = new TextEncoder().encode(verifier);
    return crypto.subtle.digest('SHA-256', data).then(function (hash) {
      return base64urlEncode(new Uint8Array(hash));
    });
  }

  // A fresh PKCE pair: { verifier (43-128 chars), challenge (S256) }.
  function createPkcePair() {
    var verifier = randomTokenString(64);
    return pkceChallenge(verifier).then(function (challenge) {
      return { verifier: verifier, challenge: challenge };
    });
  }

  /* ------------------------------------------------------------------ */
  /* Proxy + OAuth discovery URL helpers                               */
  /* ------------------------------------------------------------------ */

  // Route a target URL through the proxy: <proxy>/mcp?url=<encoded target>.
  // The proxy forwards the request to the target and the reply back.
  function buildProxyUrl(proxyBase, targetUrl) {
    var base = String(proxyBase || '').replace(/\/+$/, '');
    return base + '/mcp?url=' + encodeURIComponent(targetUrl);
  }

  // RFC 9728: protected-resource metadata lives at
  // <origin>/.well-known/oauth-protected-resource<path>.
  // https://host/mcp -> https://host/.well-known/oauth-protected-resource/mcp
  function protectedResourceMetadataUrl(resourceUrl) {
    var u = new URL(resourceUrl);
    var p = u.pathname.replace(/\/$/, '');
    return u.origin + '/.well-known/oauth-protected-resource' + p;
  }

  // RFC 8414: authorization-server metadata lives at
  // <origin>/.well-known/oauth-authorization-server<path>.
  function authServerMetadataUrl(issuerUrl) {
    var u = new URL(issuerUrl);
    var p = u.pathname.replace(/\/$/, '');
    return u.origin + '/.well-known/oauth-authorization-server' + p;
  }

  // Authorization endpoint URL for the code flow (response_type=code,
  // PKCE S256, resource = the MCP server URL).
  function buildAuthorizeUrl(asMeta, opts) {
    var u = new URL(asMeta.authorization_endpoint);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('client_id', opts.clientId);
    u.searchParams.set('redirect_uri', opts.redirectUri);
    u.searchParams.set('code_challenge', opts.challenge);
    u.searchParams.set('code_challenge_method', 'S256');
    u.searchParams.set('resource', opts.resource);
    u.searchParams.set('state', opts.state);
    return u.toString();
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
    // Server notifications (e.g. notifications/tools/list_changed) can
    // ride along in an SSE stream next to the reply; the app supplies
    // this to hear about them.
    this.onNotification = opts.onNotification || null;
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
    // extraHeaders may be an object or a function returning one (so a
    // Bearer token refreshed after a 401 is picked up on the retry).
    var extra = (typeof self.extraHeaders === 'function') ? self.extraHeaders() : self.extraHeaders;
    for (var k in extra) headers[k] = extra[k];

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
        // Capture the status + WWW-Authenticate challenge: a 401 with a
        // Bearer challenge is what starts the OAuth sign-in flow.
        var wwwAuth = null;
        if (res.headers && typeof res.headers.get === 'function') {
          wwwAuth = res.headers.get('www-authenticate');
        }
        var msg = 'HTTP ' + res.status + ' ' + (res.statusText || '');
        return res.text().then(function (body) {
          var detail = body ? body.slice(0, 500) : '';
          var e = McpError(msg, 'HTTP', detail);
          e.status = res.status;
          e.wwwAuthenticate = wwwAuth;
          throw e;
        }).catch(function (e) {
          if (e instanceof Error && e.name === 'McpError') throw e;
          var e2 = McpError(msg, 'HTTP');
          e2.status = res.status;
          e2.wwwAuthenticate = wwwAuth;
          throw e2;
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
          // Server notifications can ride along in the same stream: hand
          // them to onNotification instead of mistaking one for the reply.
          var replies = [];
          messages.forEach(function (m) {
            if (m && m.method !== undefined && m.id === undefined) {
              if (self.onNotification) { try { self.onNotification(m); } catch (e) { /* ignore */ } }
            } else {
              replies.push(m);
            }
          });
          for (var i = 0; i < replies.length; i++) {
            if (replies[i].id !== undefined && replies[i].id === request.id) return replies[i];
          }
          return replies.length ? replies[replies.length - 1] : null;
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
    this.extraHeaders = opts.headers || {};
    this.endpoint = null;      // resolved POST URL from the `endpoint` event
    this.endpointPromise = null;
    this.pending = {};         // id -> {resolve, reject}
    this.onNotification = opts.onNotification || null;
    this.onServerRequest = opts.onServerRequest || null;
    this._closed = false;
    this._reader = null;
  }

  SseTransport.prototype.getSessionId = function () { return null; };

  // extraHeaders may be an object or a function returning one (so a Bearer
  // token refreshed after a 401 is picked up on the retry).
  SseTransport.prototype._extraHeaders = function () {
    return (typeof this.extraHeaders === 'function') ? this.extraHeaders() : this.extraHeaders;
  };

  SseTransport.prototype._authError = function (res, msg) {
    var wwwAuth = null;
    if (res.headers && typeof res.headers.get === 'function') {
      wwwAuth = res.headers.get('www-authenticate');
    }
    var e = McpError(msg, 'HTTP');
    e.status = res.status;
    e.wwwAuthenticate = wwwAuth;
    return e;
  };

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
          headers: Object.assign({ Accept: 'text/event-stream' }, self._extraHeaders())
        });
      } catch (e) {
        return Promise.reject(McpError('Network request failed: ' + e.message, 'NETWORK'));
      }
      return fetchP.then(function (res) {
        if (!res.ok) throw self._authError(res, 'HTTP ' + res.status + ' ' + (res.statusText || ''));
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
          headers: Object.assign(
            { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
            self._extraHeaders()
          ),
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
          headers: Object.assign(
            { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
            self._extraHeaders()
          ),
          body: JSON.stringify(request)
        }).then(function () { return null; });
      }
      var p = new Promise(function (resolve, reject) {
        self.pending[request.id] = { resolve: resolve, reject: reject };
      });
      return self.fetchFn(self.endpoint, {
        method: 'POST',
        headers: Object.assign(
          { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
          self._extraHeaders()
        ),
        body: JSON.stringify(request)
      }).then(function (res) {
        if (!res.ok) {
          delete self.pending[request.id];
          throw self._authError(res, 'HTTP ' + res.status + ' ' + (res.statusText || ''));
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
    if (method === 'ping') return {}; // liveness check: empty result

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
  /* OAuth 2.0 for MCP servers (RFC 9728 + RFC 8414 + RFC 7591 + PKCE) */
  /* ------------------------------------------------------------------ */

  // Storage helpers: a localStorage-like object, or an in-memory map when
  // none is given (tests). All access is guarded — storage may throw.
  function memStore() {
    var data = {};
    return {
      getItem: function (k) { return k in data ? data[k] : null; },
      setItem: function (k, v) { data[k] = String(v); },
      removeItem: function (k) { delete data[k]; }
    };
  }
  function storeGet(store, key) {
    try { return store.getItem(key); } catch (e) { return null; }
  }
  function storeSet(store, key, value) {
    try { store.setItem(key, value); } catch (e) { /* ignore */ }
  }
  function storeRemove(store, key) {
    try { store.removeItem(key); } catch (e) { /* ignore */ }
  }
  function storeJson(store, key) {
    try { return JSON.parse(storeGet(store, key) || '{}'); } catch (e) { return {}; }
  }

  // Full authorization-code flow with PKCE for an MCP server that answers
  // 401 + WWW-Authenticate: Bearer.
  //
  //   const oauth = new McpOAuth({
  //     fetchFn,                       // default: global fetch
  //     storage,                       // localStorage-like (tokens, clients)
  //     sessionStorage,                // sessionStorage-like (pending flow)
  //     redirectUri,                   // this page, origin + pathname
  //     onRedirect: (url) => { window.location.href = url; }
  //   });
  //   await oauth.startSignIn(serverUrl, proxyUrl);   // redirects away
  //   const done = await oauth.handleCallback(location.search);
  //   // done = { serverUrl, proxyUrl, accessToken } or null
  //
  // Tokens are stored per server URL in localStorage; registered client_ids
  // per authorization server. The pending flow (state, verifier) lives in
  // sessionStorage so a page reload mid-flow does not lose it.
  function McpOAuth(opts) {
    opts = opts || {};
    // fetchFn is resolved lazily (defaultFetch at call time), so merely
    // constructing the flow never throws in an environment without fetch
    // (e.g. jsdom) — only an actual OAuth attempt needs fetch.
    this.fetchFn = opts.fetchFn || null;
    this.storage = opts.storage || memStore();
    this.sessionStore = opts.sessionStorage || memStore();
    this.redirectUri = opts.redirectUri || '';
    this.onRedirect = opts.onRedirect || null;
    this._tokensKey = 'mcp-inspector-oauth-tokens';
    this._clientsKey = 'mcp-inspector-oauth-clients';
    this._pendingKey = 'mcp-inspector-oauth-pending';
  }

  McpOAuth.prototype._getFetch = function () {
    return this.fetchFn || defaultFetch();
  };

  // Route a fetch through the proxy when one is set, else fetch directly.
  McpOAuth.prototype._fetchUrl = function (url, proxyUrl, init) {
    var target = proxyUrl ? buildProxyUrl(proxyUrl, url) : url;
    return this._getFetch()(target, init);
  };

  // GET a JSON document (discovery / metadata). Throws McpError HTTP.
  McpOAuth.prototype._fetchJson = function (url, proxyUrl) {
    var self = this;
    return self._fetchUrl(url, proxyUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' }
    }).then(function (res) {
      if (!res.ok) {
        var e = McpError('HTTP ' + res.status + ' fetching ' + url, 'HTTP');
        e.status = res.status;
        throw e;
      }
      return res.json();
    });
  };

  // POST a form-encoded body (token exchange / refresh). Returns parsed JSON.
  McpOAuth.prototype._postForm = function (url, proxyUrl, params) {
    var self = this;
    var body = new URLSearchParams();
    for (var k in params) body.set(k, params[k]);
    return self._fetchUrl(url, proxyUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json'
      },
      body: body.toString()
    }).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (text) {
          var e = McpError('HTTP ' + res.status + ' ' + (text || '').slice(0, 200), 'HTTP');
          e.status = res.status;
          throw e;
        });
      }
      return res.json();
    });
  };

  // Step 1: protected-resource metadata -> authorization server(s).
  McpOAuth.prototype.discover = function (serverUrl, proxyUrl) {
    return this._fetchJson(protectedResourceMetadataUrl(serverUrl), proxyUrl);
  };

  // Step 2: authorization-server metadata for an issuer URL.
  McpOAuth.prototype.getAuthServerMetadata = function (issuerUrl, proxyUrl) {
    return this._fetchJson(authServerMetadataUrl(issuerUrl), proxyUrl);
  };

  // Step 3: dynamic client registration (RFC 7591, public client, no
  // secret). The client_id is cached per authorization server.
  McpOAuth.prototype.registerClient = function (asMeta, proxyUrl) {
    var self = this;
    var issuer = asMeta.issuer || asMeta.authorization_endpoint;
    var clients = storeJson(self.storage, self._clientsKey);
    if (clients[issuer] && clients[issuer].client_id) {
      return Promise.resolve(clients[issuer].client_id);
    }
    var body = {
      client_name: 'MCP Inspector',
      redirect_uris: [self.redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none'
    };
    return self._fetchUrl(asMeta.registration_endpoint, proxyUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body)
    }).then(function (res) {
      if (!res.ok) {
        var e = McpError('Client registration failed: HTTP ' + res.status, 'HTTP');
        e.status = res.status;
        throw e;
      }
      return res.json();
    }).then(function (data) {
      if (!data.client_id) throw McpError('Registration gave no client_id', 'PROTOCOL');
      clients[issuer] = { client_id: data.client_id };
      storeSet(self.storage, self._clientsKey, JSON.stringify(clients));
      return data.client_id;
    });
  };

  // Steps 1-4: discover -> metadata -> register -> PKCE -> authorize URL.
  // Stores the pending flow in sessionStorage, then redirects the browser
  // (via onRedirect). Resolves with the authorize URL.
  McpOAuth.prototype.startSignIn = function (serverUrl, proxyUrl) {
    var self = this;
    return self.discover(serverUrl, proxyUrl).then(function (prm) {
      var asUrl = prm && prm.authorization_servers && prm.authorization_servers[0];
      if (!asUrl) {
        throw McpError('Server needs sign-in but named no authorization server', 'PROTOCOL');
      }
      return self.getAuthServerMetadata(asUrl, proxyUrl);
    }).then(function (asMeta) {
      if (!asMeta.authorization_endpoint || !asMeta.token_endpoint || !asMeta.registration_endpoint) {
        throw McpError('Authorization server metadata is incomplete', 'PROTOCOL');
      }
      return self.registerClient(asMeta, proxyUrl).then(function (clientId) {
        return { asMeta: asMeta, clientId: clientId };
      });
    }).then(function (ctx) {
      return createPkcePair().then(function (pkce) {
        var state = randomTokenString(32);
        var authorizeUrl = buildAuthorizeUrl(ctx.asMeta, {
          clientId: ctx.clientId,
          redirectUri: self.redirectUri,
          challenge: pkce.challenge,
          resource: serverUrl,
          state: state
        });
        storeSet(self.sessionStore, self._pendingKey, JSON.stringify({
          state: state,
          verifier: pkce.verifier,
          serverUrl: serverUrl,
          proxyUrl: proxyUrl || '',
          clientId: ctx.clientId,
          tokenEndpoint: ctx.asMeta.token_endpoint,
          redirectUri: self.redirectUri
        }));
        if (self.onRedirect) self.onRedirect(authorizeUrl);
        return authorizeUrl;
      });
    });
  };

  // Step 5: after the authorization server redirects back with
  // ?code=...&state=..., exchange the code for tokens, store them, strip
  // the query params from the URL, and return { serverUrl, proxyUrl,
  // accessToken }. Returns null when this is not our callback.
  McpOAuth.prototype.handleCallback = function (search) {
    var self = this;
    var params;
    try { params = new URLSearchParams(search || ''); } catch (e) { return Promise.resolve(null); }
    var code = params.get('code');
    var state = params.get('state');
    if (!code || !state) return Promise.resolve(null);
    var pending;
    try { pending = JSON.parse(storeGet(self.sessionStore, self._pendingKey) || 'null'); } catch (e) { pending = null; }
    if (!pending || pending.state !== state) return Promise.resolve(null);
    return self._postForm(pending.tokenEndpoint, pending.proxyUrl, {
      grant_type: 'authorization_code',
      code: code,
      redirect_uri: pending.redirectUri,
      code_verifier: pending.verifier,
      client_id: pending.clientId
    }).then(function (tok) {
      if (!tok.access_token) throw McpError('Token exchange gave no access_token', 'PROTOCOL');
      self._saveToken(pending.serverUrl, tok, {
        clientId: pending.clientId,
        tokenEndpoint: pending.tokenEndpoint
      });
      storeRemove(self.sessionStore, self._pendingKey);
      if (typeof history !== 'undefined' && history.replaceState) {
        try { history.replaceState(null, '', pending.redirectUri); } catch (e) { /* ignore */ }
      }
      return {
        serverUrl: pending.serverUrl,
        proxyUrl: pending.proxyUrl,
        accessToken: tok.access_token
      };
    });
  };

  // Step 6: refresh an expired access token (once per 401), then the
  // caller retries the failed request. Returns the new access token.
  McpOAuth.prototype.refreshAccessToken = function (serverUrl, proxyUrl) {
    var self = this;
    var stored = self.getStoredToken(serverUrl);
    if (!stored || !stored.refresh_token) {
      return Promise.reject(McpError('No refresh token stored for this server', 'PROTOCOL'));
    }
    if (!stored.token_endpoint || !stored.client_id) {
      return Promise.reject(McpError('Stored token has no endpoint to refresh against', 'PROTOCOL'));
    }
    return self._postForm(stored.token_endpoint, proxyUrl || '', {
      grant_type: 'refresh_token',
      refresh_token: stored.refresh_token,
      client_id: stored.client_id
    }).then(function (tok) {
      if (!tok.access_token) throw McpError('Refresh gave no access_token', 'PROTOCOL');
      self._saveToken(serverUrl, tok, {
        clientId: stored.client_id,
        tokenEndpoint: stored.token_endpoint,
        keepRefreshToken: stored.refresh_token
      });
      return tok.access_token;
    });
  };

  McpOAuth.prototype._saveToken = function (serverUrl, tok, extra) {
    extra = extra || {};
    var tokens = storeJson(this.storage, this._tokensKey);
    tokens[serverUrl] = {
      access_token: tok.access_token,
      refresh_token: tok.refresh_token || extra.keepRefreshToken || null,
      token_type: tok.token_type || 'Bearer',
      expires_at: tok.expires_in ? Date.now() + tok.expires_in * 1000 : null,
      client_id: extra.clientId || null,
      token_endpoint: extra.tokenEndpoint || null
    };
    storeSet(this.storage, this._tokensKey, JSON.stringify(tokens));
  };

  McpOAuth.prototype.getStoredToken = function (serverUrl) {
    var tokens = storeJson(this.storage, this._tokensKey);
    return tokens[serverUrl] || null;
  };

  // The access token for a server, or null. (Expiry is left to the 401
  // path: a stale token gets a 401, which refreshes it and retries.)
  McpOAuth.prototype.getAccessToken = function (serverUrl) {
    var t = this.getStoredToken(serverUrl);
    return t && t.access_token ? t.access_token : null;
  };

  McpOAuth.prototype.isTokenExpired = function (serverUrl) {
    var t = this.getStoredToken(serverUrl);
    if (!t || !t.expires_at) return false;
    return Date.now() >= t.expires_at - 30000; // 30s clock skew
  };

  McpOAuth.prototype.clearTokens = function (serverUrl) {
    var tokens = storeJson(this.storage, this._tokensKey);
    delete tokens[serverUrl];
    storeSet(this.storage, this._tokensKey, JSON.stringify(tokens));
  };

  McpOAuth.prototype.signOut = function (serverUrl) {
    this.clearTokens(serverUrl);
    storeRemove(this.sessionStore, this._pendingKey);
  };

  /* ------------------------------------------------------------------ */
  /* McpClient                                                           */
  /* ------------------------------------------------------------------ */

  var PROTOCOL_VERSIONS = ['2025-06-18', '2024-11-05'];

  function McpClient(opts) {
    opts = opts || {};
    this.timeoutMs = opts.timeoutMs || 30000;
    this.onLog = opts.onLog || null;
    // Optional auth handler for 401s: { handleUnauthorized(err) ->
    // Promise<'retry'|'signin'|'fail'> }. The app supplies it; it
    // refreshes the token ('retry'), starts the OAuth redirect ('signin'),
    // or gives up ('fail', original error surfaces).
    this.authHandler = opts.authHandler || null;
    // Called (once, before the delay) when a transient NETWORK/TIMEOUT
    // failure is about to be retried — the UI uses it to say "retrying…".
    this.onRetry = opts.onRetry || null;
    // Server notifications (tools/resources/prompts list changed, ...).
    // The app supplies it; connect() forwards it to the transport.
    this.onNotification = opts.onNotification || null;
    this._authRedirectStarted = false;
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
        var err = McpError('Request timed out after ' + timeoutMs + 'ms', 'TIMEOUT');
        err.timeoutMs = timeoutMs;
        reject(err);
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
  //
  // On a 401 (with an authHandler): the handler refreshes the token and
  // the request is retried once, or starts the OAuth sign-in redirect
  // (AUTH_REDIRECT error — the page is about to navigate away).
  McpClient.prototype.request = function (method, params, opts) {
    opts = opts || {};
    var self = this;
    if (!self.transport) throw McpError('Not connected', 'PROTOCOL');
    var id = self.nextId++;
    var req = { jsonrpc: '2.0', id: id, method: method };
    if (params !== undefined) req.params = params;

    self._log('out', method, req);

    // One transient retry per request: a network blip or a sleeping proxy
    // (free hosting takes ~a minute to wake) must not kill the connect.
    // Never retries after sign-in has started, and never retries a 401 —
    // that path belongs to the authHandler below.
    var retriedTransient = false;
    function attempt() {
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
      }).catch(function (e) {
        if (!self._authRedirectStarted && !retriedTransient &&
            e && (e.code === 'NETWORK' || e.code === 'TIMEOUT')) {
          retriedTransient = true;
          if (self.onRetry) { try { self.onRetry(e); } catch (err) { /* ignore */ } }
          var delayMs = opts.retryDelayMs !== undefined ? opts.retryDelayMs : 2000;
          return new Promise(function (resolve) { setTimeout(resolve, delayMs); }).then(attempt);
        }
        throw e;
      });
    }

    var p = attempt();
    if (!self.authHandler) return p;
    var retried = false;
    return p.catch(function (e) {
      if (!(e && e.code === 'HTTP' && e.status === 401)) throw e;
      if (self._authRedirectStarted) {
        throw McpError('Signing you in via the server\u2019s login\u2026', 'AUTH_REDIRECT');
      }
      return Promise.resolve(self.authHandler.handleUnauthorized(e)).then(function (action) {
        if (action === 'retry' && !retried) {
          retried = true;
          return attempt();
        }
        if (action === 'signin') {
          self._authRedirectStarted = true;
          throw McpError('Signing you in via the server\u2019s login\u2026', 'AUTH_REDIRECT');
        }
        throw e; // 'fail' or anything else: surface the original 401
      });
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
    self._authRedirectStarted = false;
    // Forward server notifications to the transport that receives them.
    if (self.onNotification && transport) {
      try { transport.onNotification = self.onNotification; } catch (e) { /* ignore */ }
    }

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
          clientInfo: { name: 'MCP Inspector', version: '1.2.0' }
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
    this._authRedirectStarted = false;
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

  // Liveness check: the server must answer with an empty result.
  McpClient.prototype.ping = function () {
    return this.request('ping');
  };

  // Friendly one-line explanation for a transport failure, for the UI.
  // Every message names the exact problem and the exact fix in the app.
  // `viaProxy`: the failed request went through the Proxy URL, so a
  // NETWORK error means the proxy could not be reached — the server was
  // never contacted. Without a proxy, NETWORK means the browser refused
  // the request (usually CORS), so the message blames the server setup.
  function explainError(e, viaProxy) {
    if (!e) return 'Unknown error';
    if (e.code === 'AUTH_REDIRECT') return 'Signing you in via the server\u2019s login\u2026';
    if (e.code === 'NETWORK') {
      if (viaProxy) {
        return 'Could not reach the proxy — it may be waking up (free hosting sleeps when idle). Wait a few seconds and tap Connect again.';
      }
      return 'This server blocked the browser request — check the Proxy URL below.';
    }
    if (e.code === 'TIMEOUT') {
      var secs = e.timeoutMs ? Math.round(e.timeoutMs / 1000) : 30;
      return 'Request timed out after ' + secs + 's — the server may be slow or unreachable.';
    }
    if (e.code === 'HTTP') {
      if (e.status === 401) {
        return 'This server needs a Bearer token — paste one in Access token, or tap Connect to sign in.';
      }
      return 'Server returned an HTTP error: ' + e.message + (e.detail ? ' — ' + e.detail : '');
    }
    if (e.code === 'RPC') return e.message;
    return e.message || String(e);
  }

  return {
    McpClient: McpClient,
    McpError: McpError,
    StreamableHttpTransport: StreamableHttpTransport,
    SseTransport: SseTransport,
    DemoTransport: DemoTransport,
    McpOAuth: McpOAuth,
    buildProxyUrl: buildProxyUrl,
    pkceChallenge: pkceChallenge,
    createPkcePair: createPkcePair,
    protectedResourceMetadataUrl: protectedResourceMetadataUrl,
    authServerMetadataUrl: authServerMetadataUrl,
    buildAuthorizeUrl: buildAuthorizeUrl,
    explainError: explainError,
    SseParser: SseParser,
    PROTOCOL_VERSIONS: PROTOCOL_VERSIONS
  };
});
