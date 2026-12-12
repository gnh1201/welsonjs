// httpserver.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// HTTP/1.1 server for WelsonJS (WSH JScript, ES3).
//
// The transport is the MSWinsock control (MSWinsock.Winsock). JScript cannot read
// Winsock's GetData(ByRef data) output, which is why the old server could accept
// connections but never read a request. WelsonJS.ManagedObject (#429) calls GetData
// through IDispatch with a VT_BYREF argument (lib/managedobject.js), so the request
// bytes can be read here, as a byte array (vbArray + vbByte), binary-safe.
//
// Requirements (Windows): the MSWinsock control (MSWINSCK.OCX, registered and
// licensed), WelsonJS.ManagedObject (registered), ADODB.Stream and
// Scripting.FileSystemObject, and cscript/wscript (WScript.CreateObject binds the
// Winsock events; they are delivered while the server loop sleeps in WScript.Sleep).
// Listening opens an inbound TCP port: bind it to 127.0.0.1 unless it must be
// reachable from other machines, and allow it in the firewall only if needed.
//
// Example:
//   var HTTPServer = require("lib/httpserver");
//   var server = HTTPServer.createServer();
//   server.get("/hello/:name", function(req, res) {
//       res.json({ hello: req.params.name });
//   });
//   server.post("/echo", function(req, res) {
//       res.setHeader("Content-Type", "text/plain; charset=utf-8");
//       res.end(req.text());
//   });
//   server.serveStatic("/", "C:\\WelsonJS\\app\\www");
//   server.listen(8080, "127.0.0.1");
//   server.run();   // blocks until server.close()
//
// Handlers run synchronously: when the handler returns, the response is ended
// (if the handler did not call res.end() itself) and sent.
//
// The server, each connection, the MSWinsock transport and each socket are
// STD.EventTarget objects (lib/std.js), as in lib/stdio-server.js and lib/chrome.js:
//   server.addEventListener("request", function(e) { /* e.request, e.response */ });
// Server events: listening ({port, host}), connection ({connection, socket};
// preventDefault() closes the new connection), request ({request, response,
// connection}; preventDefault() skips routing), continue ({request, connection},
// when Expect: 100-continue; preventDefault() skips the automatic 100 response),
// error ({message, error, connection, ...}), close (after close() and once no
// connection remains). Connection events: data ({bytes}), drain, error ({message}),
// close. The control's events still arrive through WScript.CreateObject prefixes
// (the binding WSH requires), then are dispatched as STD.Event: connectionrequest
// ({requestID}) and error on the transport; dataarrival ({bytesTotal}), sendcomplete,
// close and error ({number, description}) on the socket. preventDefault() on those
// skips the default action (accept, receive, sendComplete, peerClosed, failed).
//
// What is handled: request line and header parsing with limits, Content-Length and
// chunked request bodies, Expect: 100-continue, keep-alive and pipelining (responses
// in order), HEAD, Date / Content-Length / Connection headers, text (UTF-8) and binary
// bodies, routing with :params and *, static files (MIME types, index files, path
// traversal and reparse point checks, Last-Modified / ETag / 304, single byte ranges),
// connection limit, header / idle / send timeouts, errors as 4xx/5xx, and close().
//
// Design notes: request and response bodies are kept in memory (byte strings), up to
// maxBodyBytes; responses are sent with Content-Length (no chunked responses), and
// static files are sent in sendChunkBytes pieces (ADODB.Stream loads the whole file into
// memory while it is sent, even for a range). Half-closed connections are
// not supported: when the client closes its side, the connection is closed.
//
// Tests (tests/httpserver) run this file on Node.js with stand-ins for MSWinsock,
// ManagedObject, ADODB.Stream and the event binding; the core tests also run under cscript
// on Windows, where ADODB.Stream's windows-1252 conversion also gives back all 256 bytes.
// Not verified on real Windows: the real control's event timing and its GetData through
// the ByRef wrapper, which a first run of examples/httpserver.js should confirm.

var MO = null;   // lib/managedobject, loaded on first listen()
var STD = require("lib/std");

function emit(target, type, fields) {
    var ev = new STD.Event(type, fields || {});
    target.dispatchEvent(ev);
    return ev;
}


var STATUS_CODES = {
    100: "Continue", 101: "Switching Protocols",
    200: "OK", 201: "Created", 202: "Accepted", 203: "Non-Authoritative Information",
    204: "No Content", 205: "Reset Content", 206: "Partial Content",
    300: "Multiple Choices", 301: "Moved Permanently", 302: "Found", 303: "See Other",
    304: "Not Modified", 307: "Temporary Redirect", 308: "Permanent Redirect",
    400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found",
    405: "Method Not Allowed", 406: "Not Acceptable", 408: "Request Timeout", 409: "Conflict",
    410: "Gone", 411: "Length Required", 412: "Precondition Failed", 413: "Content Too Large",
    414: "URI Too Long", 415: "Unsupported Media Type", 416: "Range Not Satisfiable",
    417: "Expectation Failed", 422: "Unprocessable Content", 426: "Upgrade Required",
    429: "Too Many Requests", 431: "Request Header Fields Too Large",
    500: "Internal Server Error", 501: "Not Implemented", 502: "Bad Gateway",
    503: "Service Unavailable", 504: "Gateway Timeout", 505: "HTTP Version Not Supported"
};

var MIME_TYPES = {
    "html": "text/html", "htm": "text/html", "css": "text/css", "js": "text/javascript",
    "mjs": "text/javascript", "json": "application/json", "map": "application/json",
    "txt": "text/plain", "md": "text/markdown", "csv": "text/csv", "xml": "application/xml",
    "svg": "image/svg+xml", "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg",
    "gif": "image/gif", "ico": "image/x-icon", "webp": "image/webp", "bmp": "image/bmp",
    "wasm": "application/wasm", "pdf": "application/pdf", "zip": "application/zip",
    "gz": "application/gzip", "mp3": "audio/mpeg", "wav": "audio/wav", "ogg": "audio/ogg",
    "mp4": "video/mp4", "webm": "video/webm", "woff": "font/woff", "woff2": "font/woff2",
    "ttf": "font/ttf", "otf": "font/otf", "hta": "application/hta"
};

var DEFAULTS = {
    maxHeaderBytes: 16384,        // request line + headers; more is 431
    maxBodyBytes: 8388608,        // 8 MiB; more is 413
    maxConnections: 64,           // more get 503 and are closed
    maxRequestsPerConnection: 100,
    headerTimeout: 30000,         // ms to receive a whole request head (408)
    bodyTimeout: 60000,           // ms between body bytes (408)
    keepAliveTimeout: 5000,       // ms an idle keep-alive connection is kept
    sendTimeout: 60000,           // ms without send progress before a connection is dropped
    pollInterval: 10,             // ms the loop sleeps (Winsock events arrive meanwhile)
    sendChunkBytes: 65536,
    serverName: "WelsonJS"
};

// ----------------------------------------------------------------------------
// Small ES3 helpers
// ----------------------------------------------------------------------------

function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

function trim(s) { return String(s).replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, ""); }

function inList(list, value) {
    for (var i = 0; i < list.length; i++) if (list[i] === value) return true;
    return false;
}

function mergeOptions(options) {
    var o = {}, k;
    for (k in DEFAULTS) if (hasOwn(DEFAULTS, k)) o[k] = DEFAULTS[k];
    if (options) for (k in options) if (hasOwn(options, k)) o[k] = options[k];
    return o;
}

function now() { return new Date().getTime(); }

var TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

// A "byte string" holds one byte (0-255) per character.
function utf8Encode(s) {
    s = String(s);
    var out = [], i, c, c2;
    for (i = 0; i < s.length; i++) {
        c = s.charCodeAt(i);
        if (c < 0x80) { out.push(s.charAt(i)); continue; }
        if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length) {
            c2 = s.charCodeAt(i + 1);
            if (c2 >= 0xDC00 && c2 <= 0xDFFF) {
                c = 0x10000 + ((c - 0xD800) << 10) + (c2 - 0xDC00);
                i++;
            }
        }
        if (c >= 0xD800 && c <= 0xDFFF) c = 0xFFFD;   // lone surrogate
        if (c < 0x800) {
            out.push(String.fromCharCode(0xC0 | (c >> 6), 0x80 | (c & 63)));
        } else if (c < 0x10000) {
            out.push(String.fromCharCode(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)));
        } else {
            out.push(String.fromCharCode(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)));
        }
    }
    return out.join("");
}

// Invalid sequences become U+FFFD.
function utf8Decode(b) {
    var out = [], i = 0, n = b.length, c, need, cp, min, k, d;
    while (i < n) {
        c = b.charCodeAt(i++);
        if (c < 0x80) { out.push(String.fromCharCode(c)); continue; }
        if (c >= 0xC2 && c <= 0xDF) { need = 1; cp = c & 31; min = 0x80; }
        else if (c >= 0xE0 && c <= 0xEF) { need = 2; cp = c & 15; min = 0x800; }
        else if (c >= 0xF0 && c <= 0xF4) { need = 3; cp = c & 7; min = 0x10000; }
        else { out.push("\uFFFD"); continue; }
        for (k = 0; k < need; k++) {
            if (i >= n) break;
            d = b.charCodeAt(i);
            if ((d & 0xC0) !== 0x80) break;
            cp = (cp << 6) | (d & 63);
            i++;
        }
        if (k < need || cp < min || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) { out.push("\uFFFD"); continue; }
        if (cp >= 0x10000) {
            cp -= 0x10000;
            out.push(String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 1023)));
        } else {
            out.push(String.fromCharCode(cp));
        }
    }
    return out.join("");
}

function byteArrayToString(numbers) {
    var parts = [], i, j, chunk;
    for (i = 0; i < numbers.length; i += 4096) {
        chunk = [];
        for (j = i; j < numbers.length && j < i + 4096; j++) chunk.push(numbers[j]);
        parts.push(String.fromCharCode.apply(null, chunk));
    }
    return parts.join("");
}

var DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function pad2(n) { return (n < 10 ? "0" : "") + n; }

// IMF-fixdate: "Sun, 06 Nov 1994 08:49:37 GMT"
function httpDate(d) {
    if (!(d instanceof Date)) d = new Date(d);
    return DAYS[d.getUTCDay()] + ", " + pad2(d.getUTCDate()) + " " + MONTHS[d.getUTCMonth()] + " "
        + d.getUTCFullYear() + " " + pad2(d.getUTCHours()) + ":" + pad2(d.getUTCMinutes()) + ":"
        + pad2(d.getUTCSeconds()) + " GMT";
}

function parseHttpDate(s) {
    var m = /^[A-Za-z]{3}, (\d{2}) ([A-Za-z]{3}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/.exec(trim(s || ""));
    if (!m) return NaN;
    for (var i = 0; i < 12; i++) {
        if (MONTHS[i] === m[2]) {
            return Date.UTC(parseInt(m[3], 10), i, parseInt(m[1], 10), parseInt(m[4], 10), parseInt(m[5], 10), parseInt(m[6], 10));
        }
    }
    return NaN;
}

function decodeComponent(s, plusIsSpace) {
    if (plusIsSpace) s = s.replace(/\+/g, " ");
    return decodeURIComponent(s);   // throws URIError on bad escapes
}

function parseQuery(qs) {
    var result = {}, pairs = qs.length ? qs.split("&") : [], i, eq, k, v;
    for (i = 0; i < pairs.length; i++) {
        if (pairs[i] === "") continue;
        eq = pairs[i].indexOf("=");
        k = decodeComponent(eq < 0 ? pairs[i] : pairs[i].substring(0, eq), true);
        v = eq < 0 ? "" : decodeComponent(pairs[i].substring(eq + 1), true);
        if (hasOwn(result, k)) {
            if (result[k] instanceof Array) result[k].push(v);
            else result[k] = [result[k], v];
        } else {
            result[k] = v;
        }
    }
    return result;
}

function headerTokens(value) {
    var parts = String(value || "").toLowerCase().split(","), out = [], t;
    for (var i = 0; i < parts.length; i++) { t = trim(parts[i]); if (t) out.push(t); }
    return out;
}

function mimeType(path) {
    var m = /\.([A-Za-z0-9]+)$/.exec(path);
    var type = m && hasOwn(MIME_TYPES, m[1].toLowerCase()) ? MIME_TYPES[m[1].toLowerCase()] : "application/octet-stream";
    if (/^text\//.test(type) || type === "application/json" || type === "application/xml" || type === "image/svg+xml") type += "; charset=utf-8";
    return type;
}

function HttpError(status, message) {
    this.status = status;
    this.message = message || STATUS_CODES[status] || "Error";
}

// ----------------------------------------------------------------------------
// Request parser (incremental, byte strings)
// ----------------------------------------------------------------------------

function RequestParser(options) {
    this.options = options;
    this.buffer = "";
    this.reset();
}

RequestParser.prototype.reset = function() {
    this.head = null;
    this.state = "head";
    this.body = [];
    this.bodyLength = 0;
    this.remaining = 0;
    this.continueSent = false;
    this.lastBodyAt = 0;
};

RequestParser.prototype.feed = function(bytes) {
    this.buffer += bytes;
    if (this.state !== "head") this.lastBodyAt = now();
};

RequestParser.prototype.hasPartial = function() {
    return this.state !== "head" || this.buffer.replace(/^(\r?\n)+/, "").length > 0;
};

// Returns null (needs more bytes), {type: "continue"}, {type: "request", request}
// or throws an HttpError.
RequestParser.prototype.poll = function() {
    var o = this.options;
    if (this.state === "head") {
        this.buffer = this.buffer.replace(/^(\r?\n)+/, "");   // empty lines before a request line
        var end = this.buffer.indexOf("\r\n\r\n"), sep = 4, lf = this.buffer.indexOf("\n\n");
        if (lf >= 0 && (end < 0 || lf < end)) { end = lf; sep = 2; }
        if (end < 0) {
            if (this.buffer.length > o.maxHeaderBytes) throw new HttpError(431);
            return null;
        }
        if (end > o.maxHeaderBytes) throw new HttpError(431);
        var headText = this.buffer.substring(0, end);
        this.buffer = this.buffer.substring(end + sep);
        this.head = parseHead(headText);
        this.lastBodyAt = now();
        var h = this.head.headers;
        if (hasOwn(h, "transfer-encoding")) {
            if (hasOwn(h, "content-length")) throw new HttpError(400, "Content-Length with Transfer-Encoding");
            var te = headerTokens(h["transfer-encoding"]);
            if (te.length !== 1 || te[0] !== "chunked") throw new HttpError(501, "Unsupported Transfer-Encoding");
            this.state = "chunk-size";
        } else if (hasOwn(h, "content-length")) {
            var cl = h["content-length"].split(","), n = trim(cl[0]);
            for (var i = 1; i < cl.length; i++) if (trim(cl[i]) !== n) throw new HttpError(400, "Conflicting Content-Length");
            if (!/^\d{1,15}$/.test(n)) throw new HttpError(400, "Invalid Content-Length");
            this.remaining = parseInt(n, 10);
            if (this.remaining > o.maxBodyBytes) throw new HttpError(413);
            this.state = this.remaining > 0 ? "body" : "done";
        } else {
            this.state = "done";
        }
        if (hasOwn(h, "expect")) {
            if (trim(h.expect).toLowerCase() !== "100-continue") throw new HttpError(417);
            if (this.head.version === "1.1" && this.state !== "done" && this.buffer.length === 0) {
                this.continueSent = true;
                return { type: "continue" };
            }
        }
    }
    while (this.state !== "done") {
        if (this.state === "body") {
            if (this.buffer.length === 0) return null;
            var take = Math.min(this.remaining, this.buffer.length);
            this.body.push(this.buffer.substring(0, take));
            this.buffer = this.buffer.substring(take);
            this.remaining -= take;
            this.bodyLength += take;
            if (this.remaining === 0) this.state = "done";
            else return null;
        } else if (this.state === "chunk-size") {
            var nl = this.buffer.indexOf("\n");
            if (nl < 0) {
                if (this.buffer.length > 1024) throw new HttpError(400, "Chunk size line too long");
                return null;
            }
            var line = this.buffer.substring(0, nl).replace(/\r$/, "");
            this.buffer = this.buffer.substring(nl + 1);
            var sm = /^([0-9A-Fa-f]{1,8})[ \t]*(;.*)?$/.exec(line);
            if (!sm) throw new HttpError(400, "Invalid chunk size");
            var size = parseInt(sm[1], 16);
            if (size === 0) { this.state = "trailers"; continue; }
            if (this.bodyLength + size > o.maxBodyBytes) throw new HttpError(413);
            this.remaining = size;
            this.state = "chunk-data";
        } else if (this.state === "chunk-data") {
            if (this.buffer.length === 0) return null;
            var t = Math.min(this.remaining, this.buffer.length);
            this.body.push(this.buffer.substring(0, t));
            this.buffer = this.buffer.substring(t);
            this.remaining -= t;
            this.bodyLength += t;
            if (this.remaining > 0) return null;
            this.state = "chunk-end";
        } else if (this.state === "chunk-end") {
            if (this.buffer.length < 2 && this.buffer !== "\n") {
                if (this.buffer.length === 1 && this.buffer !== "\r") throw new HttpError(400, "Missing CRLF after chunk");
                return null;
            }
            if (this.buffer.substring(0, 2) === "\r\n") this.buffer = this.buffer.substring(2);
            else if (this.buffer.charAt(0) === "\n") this.buffer = this.buffer.substring(1);
            else throw new HttpError(400, "Missing CRLF after chunk");
            this.state = "chunk-size";
        } else if (this.state === "trailers") {
            var tl = this.buffer.indexOf("\n");
            if (tl < 0) {
                if (this.buffer.length > o.maxHeaderBytes) throw new HttpError(431);
                return null;
            }
            var trailer = this.buffer.substring(0, tl).replace(/\r$/, "");
            this.buffer = this.buffer.substring(tl + 1);
            if (trailer === "") this.state = "done";   // trailer fields are read and dropped
        }
    }
    var request = new Request(this.head, this.body.join(""));
    this.reset();
    return { type: "request", request: request };
};

function parseHead(text) {
    var lines = text.split(/\r?\n/);
    var m = /^([^ ]+) ([^ ]+) HTTP\/(\d)\.(\d)$/.exec(lines[0]);
    if (!m) throw new HttpError(400, "Invalid request line");
    if (!TOKEN_RE.test(m[1])) throw new HttpError(400, "Invalid method");
    if (m[3] !== "1") throw new HttpError(505);
    var head = { method: m[1], target: m[2], version: m[3] + "." + m[4], headers: {}, rawHeaders: [] };
    if (head.version !== "1.0" && head.version !== "1.1") head.version = "1.1";   // HTTP/1.x: answer as 1.1
    for (var i = 1; i < lines.length; i++) {
        var line = lines[i];
        if (/^[ \t]/.test(line)) throw new HttpError(400, "Obsolete line folding");
        var c = line.indexOf(":");
        if (c <= 0) throw new HttpError(400, "Invalid header line");
        var name = line.substring(0, c);
        if (!TOKEN_RE.test(name)) throw new HttpError(400, "Invalid header name");
        var value = trim(line.substring(c + 1));
        if (/[\x00-\x08\x0A-\x1F\x7F]/.test(value)) throw new HttpError(400, "Invalid header value");
        var key = name.toLowerCase();
        head.rawHeaders.push([name, value]);
        if (hasOwn(head.headers, key)) {
            if (key === "host") throw new HttpError(400, "Duplicate Host");
            head.headers[key] += (key === "cookie" ? "; " : ", ") + value;
        } else {
            head.headers[key] = value;
        }
    }
    if (head.version === "1.1" && !hasOwn(head.headers, "host")) throw new HttpError(400, "Missing Host");
    return head;
}

// ----------------------------------------------------------------------------
// Request and Response
// ----------------------------------------------------------------------------

function Request(head, body) {
    this.method = head.method.toUpperCase();
    this.url = head.target;
    this.httpVersion = head.version;
    this.headers = head.headers;
    this.rawHeaders = head.rawHeaders;
    this.body = body;               // byte string
    this.params = {};
    this.remoteAddress = "";
    this.remotePort = 0;
    var target = head.target, m;
    if (target === "*") {
        this.path = "*"; this.queryString = ""; this.query = {};
        return;
    }
    if ((m = /^[A-Za-z][A-Za-z0-9+.\-]*:\/\/[^\/?#]*(.*)$/.exec(target))) target = m[1] || "/";   // absolute-form
    if (target.charAt(0) !== "/") throw new HttpError(400, "Invalid request target");
    var hash = target.indexOf("#");
    if (hash >= 0) target = target.substring(0, hash);
    var q = target.indexOf("?");
    this.rawPath = q < 0 ? target : target.substring(0, q);
    this.queryString = q < 0 ? "" : target.substring(q + 1);
    try {
        this.path = decodeComponent(this.rawPath, false);
        this.query = parseQuery(this.queryString);
    } catch (e) {
        throw new HttpError(400, "Invalid percent-encoding");
    }
}

Request.prototype.header = function(name) {
    var k = String(name).toLowerCase();
    return hasOwn(this.headers, k) ? this.headers[k] : null;
};

// The body decoded as UTF-8.
Request.prototype.text = function() { return utf8Decode(this.body); };

Request.prototype.json = function() {
    if (typeof JSON === "undefined") throw new Error("JSON is not available");
    return JSON.parse(this.text());
};

// application/x-www-form-urlencoded body
Request.prototype.form = function() { return parseQuery(this.text()); };

// Wraps a byte string so that write()/end() send it as it is, not as UTF-8 text.
function Bytes(byteString) {
    if (!(this instanceof Bytes)) return new Bytes(byteString);
    this.data = String(byteString);
}

function Response(request, server) {
    this.request = request;
    this.server = server;
    this.statusCode = 200;
    this.statusMessage = "";
    this.headers = {};       // lower-case name -> [name, value]
    this.pieces = [];        // byte strings, or {file, start, length}
    this.length = 0;
    this.finished = false;
    this.keepAlive = true;
}

Response.prototype.setHeader = function(name, value) {
    if (!TOKEN_RE.test(name)) throw new Error("Invalid header name: " + name);
    var v = value instanceof Array ? value : [value];
    for (var i = 0; i < v.length; i++) {
        v[i] = String(v[i]);
        if (/[\r\n\x00]/.test(v[i])) throw new Error("Invalid header value for " + name);
    }
    this.headers[name.toLowerCase()] = [name, v];
    return this;
};

Response.prototype.getHeader = function(name) {
    var h = this.headers[String(name).toLowerCase()];
    return h ? (h[1].length === 1 ? h[1][0] : h[1]) : null;
};

Response.prototype.removeHeader = function(name) {
    delete this.headers[String(name).toLowerCase()];
    return this;
};

Response.prototype.hasHeader = function(name) { return hasOwn(this.headers, String(name).toLowerCase()); };

// The status line is written as it is, so a code must be three digits and a reason
// phrase may not hold CR or LF (they would start a header of their own).
function validStatus(code) { return /^[1-9][0-9][0-9]$/.test(String(code)); }
// a reason phrase is visible text, spaces and tabs (RFC 9112): no CR, LF or other control
var BAD_REASON = /[\x00-\x08\x0A-\x1F\x7F]/;
function checkStatus(code) {
    if (!validStatus(code)) throw new Error("Invalid status code: " + code);
    return Number(code);
}

Response.prototype.status = function(code) { this.statusCode = checkStatus(code); return this; };

// Checks everything first: a call that throws changes nothing of the response.
Response.prototype.writeHead = function(code, a, b) {
    // writeHead(code, headers), or writeHead(code, reason, headers) with a reason that may be
    // null or undefined
    var status = checkStatus(code), headers = b, k;
    if (typeof a === "string") {
        if (BAD_REASON.test(a)) throw new Error("Invalid status message: a control character");
    } else if (a != null) headers = a;
    if (headers) {
        var saved = {};
        for (k in this.headers) if (hasOwn(this.headers, k)) saved[k] = this.headers[k];
        try {
            for (k in headers) if (hasOwn(headers, k)) this.setHeader(k, headers[k]);
        } catch (e) {
            this.headers = saved;
            throw e;
        }
    }
    this.statusCode = status;
    if (typeof a === "string") this.statusMessage = a;
    return this;
};

Response.prototype.write = function(data) {
    if (this.finished) throw new Error("The response has already ended");
    if (data == null) return this;
    var bytes = data instanceof Bytes ? data.data : utf8Encode(data);
    if (bytes.length) { this.pieces.push(bytes); this.length += bytes.length; }
    return this;
};

Response.prototype.end = function(data) {
    if (this.finished) return this;
    if (data != null) this.write(data);
    this.finished = true;
    return this;
};

Response.prototype.send = function(data) {
    if (data != null && typeof data === "object" && !(data instanceof Bytes)) return this.json(data);
    if (!this.hasHeader("content-type")) this.setHeader("Content-Type", data instanceof Bytes ? "application/octet-stream" : "text/plain; charset=utf-8");
    return this.end(data);
};

Response.prototype.json = function(value, status) {
    if (typeof JSON === "undefined") throw new Error("JSON is not available");
    if (status) this.statusCode = status;
    this.setHeader("Content-Type", "application/json; charset=utf-8");
    return this.end(JSON.stringify(value));
};

Response.prototype.redirect = function(location, status) {
    this.statusCode = status || 302;
    this.setHeader("Location", location);
    return this.end();
};

// Sends a file through the server's file system adapter. Unlike serveStatic, it does
// not check the path (no root, traversal, reparse point or dotfile checks): the caller
// must pass a path it trusts.
Response.prototype.sendFile = function(path, options) {
    var fs = this.server.getFs();
    if (!fs.isFile(path)) { this.statusCode = 404; return this.end("Not Found"); }
    var info = fs.stat(path);
    return sendFileInfo(this.request, this, path, info, options || {});
};

// Error responses close the connection when the request may not have been read whole.
Response.prototype.error = function(status, message) {
    var allow = this.headers.allow;
    this.pieces = []; this.length = 0; this.finished = false;
    this.headers = {};
    if (allow) this.headers.allow = allow;
    this.statusCode = status;
    this.statusMessage = "";   // not the reason a failed handler gave its own status
    this.setHeader("Content-Type", "text/plain; charset=utf-8");
    return this.end((message || STATUS_CODES[status] || "Error") + "\n");
};

function noBodyStatus(code) { return (code >= 100 && code < 200) || code === 204 || code === 304; }

// Returns the pieces to send: the head (byte string) first.
Response.prototype.serialize = function() {
    var code = this.statusCode, req = this.request, h = this.headers, k, i;
    // json(), redirect(), error() and a set field do not go through status(): check here too
    if (!validStatus(code)) {
        this.server.log("error", "invalid status code " + String(code).replace(/[^\x20-\x7E]/g, "?") + ": sent 500");
        code = this.statusCode = 500;
        this.statusMessage = "";
    }
    var reason = this.statusMessage;
    if (reason && BAD_REASON.test(reason)) {
        this.server.log("error", "a status message with a control character was not sent");
        reason = "";
    }
    code = Number(code);
    var lines = ["HTTP/1.1 " + code + " " + (reason || STATUS_CODES[code] || "Unknown")];
    if (!hasOwn(h, "date")) this.setHeader("Date", httpDate(new Date()));
    if (!hasOwn(h, "server") && this.server.options.serverName) this.setHeader("Server", this.server.options.serverName);
    if (noBodyStatus(code)) {
        this.removeHeader("content-length");
        this.removeHeader("transfer-encoding");
    } else {
        this.removeHeader("transfer-encoding");   // bodies are sent with a length
        this.setHeader("Content-Length", String(this.length));
        if (this.length > 0 && !hasOwn(h, "content-type")) this.setHeader("Content-Type", "application/octet-stream");
    }
    this.setHeader("Connection", this.keepAlive ? "keep-alive" : "close");
    for (k in h) {
        if (!hasOwn(h, k)) continue;
        for (i = 0; i < h[k][1].length; i++) lines.push(h[k][0] + ": " + utf8Encode(h[k][1][i]));
    }
    var out = [lines.join("\r\n") + "\r\n\r\n"];
    if (!noBodyStatus(code) && !(req && req.method === "HEAD")) {
        for (i = 0; i < this.pieces.length; i++) out.push(this.pieces[i]);
    }
    return out;
};

// ----------------------------------------------------------------------------
// Static files
// ----------------------------------------------------------------------------

var RESERVED_NAMES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

// Maps a decoded URL path below a mount to a file path under root, or throws an HttpError.
function resolveStaticPath(fs, root, relPath) {
    var segments = relPath.split("/"), parts = [], s, i;
    for (i = 0; i < segments.length; i++) {
        s = segments[i];
        if (s === "") continue;
        if (s === "." || s === ".." || /[\\:\x00-\x1F*?"<>|]/.test(s) || /[. ]$/.test(s) || RESERVED_NAMES.test(s)) {
            throw new HttpError(s === ".." || s === "." ? 403 : 400, "Invalid path");
        }
        parts.push(s);
    }
    var rootAbs = fs.absolute(root);
    var full = parts.length ? fs.absolute(fs.join(rootAbs, parts.join(fs.separator))) : rootAbs;
    var prefix = rootAbs.replace(/[\\\/]+$/, "") + fs.separator;
    if (full !== rootAbs && full.substring(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) {
        throw new HttpError(403, "Outside the root");
    }
    // a link or junction below the root could point anywhere: refuse it
    var walk = rootAbs;
    for (i = 0; i < parts.length; i++) {
        walk = fs.join(walk, parts[i]);
        if (fs.exists(walk) && fs.isReparsePoint(walk)) throw new HttpError(403, "Links are not served");
    }
    return { path: full, parts: parts };
}

function etagOf(info) {
    return "W/\"" + Math.floor(info.size).toString(16) + "-" + Math.floor(info.mtime / 1000).toString(16) + "\"";
}

function sendFileInfo(req, res, path, info, options) {
    var tag = etagOf(info), size = info.size;
    res.setHeader("Last-Modified", httpDate(new Date(info.mtime)));
    res.setHeader("ETag", tag);
    res.setHeader("Accept-Ranges", "bytes");
    if (!res.hasHeader("content-type")) res.setHeader("Content-Type", mimeType(path));
    if (options.maxAge != null) res.setHeader("Cache-Control", "public, max-age=" + Math.floor(options.maxAge));
    var inm = req.header("if-none-match"), ims = req.header("if-modified-since");
    if (req.method === "GET" || req.method === "HEAD") {
        var notModified = false;
        if (inm != null) {
            var tags = inm.split(","), k;
            for (k = 0; k < tags.length; k++) {
                var t = trim(tags[k]);
                if (t === "*" || t.replace(/^W\//, "") === tag.replace(/^W\//, "")) notModified = true;
            }
        } else if (ims != null) {
            var since = parseHttpDate(ims);
            if (!isNaN(since) && Math.floor(info.mtime / 1000) * 1000 <= since) notModified = true;
        }
        if (notModified) {
            res.statusCode = 304;
            return res.end();
        }
    }
    var start = 0, length = size, range = req.header("range");
    if (range != null && req.header("if-range") == null && req.method !== "POST") {
        var rm = /^bytes=(\d*)-(\d*)$/.exec(trim(range));
        if (rm && (rm[1] !== "" || rm[2] !== "")) {
            if (rm[1] === "") {                       // suffix: the last N bytes
                var suffix = parseInt(rm[2], 10);
                start = Math.max(0, size - suffix); length = size - start;
            } else {
                start = parseInt(rm[1], 10);
                var last = rm[2] === "" ? size - 1 : Math.min(parseInt(rm[2], 10), size - 1);
                length = last - start + 1;
            }
            if (start >= size || length <= 0) {
                res.statusCode = 416;
                res.setHeader("Content-Range", "bytes */" + size);
                return res.end();
            }
            res.statusCode = 206;
            res.setHeader("Content-Range", "bytes " + start + "-" + (start + length - 1) + "/" + size);
        }
    }
    if (length > 0) res.pieces.push({ file: path, start: start, length: length });
    res.length += length;
    res.finished = true;
    return res;
}

// ----------------------------------------------------------------------------
// Router
// ----------------------------------------------------------------------------

// A route handler returns NEXT to let the next matching route (or the default handler) answer.
var NEXT = { next: true };

function compileRoute(pattern) {
    if (pattern instanceof RegExp) return { re: pattern, keys: [] };
    var keys = [], re = "^", i = 0, p = String(pattern);
    while (i < p.length) {
        var ch = p.charAt(i);
        if (ch === ":") {
            var m = /^:([A-Za-z_][A-Za-z0-9_]*)/.exec(p.substring(i));
            if (!m) throw new Error("Invalid route: " + p);
            keys.push(m[1]); re += "([^/]+)"; i += m[0].length;
        } else if (ch === "*") {
            keys.push("*"); re += "(.*)"; i++;
        } else {
            re += ch.replace(/[.+?^${}()|[\]\\\/]/g, "\\$&"); i++;
        }
    }
    return { re: new RegExp(re + "$"), keys: keys };
}

// ----------------------------------------------------------------------------
// Connection (transport independent)
// ----------------------------------------------------------------------------
// A transport socket has write(pieces), close(), remoteAddress, remotePort, and
// calls connection.onData(byteString), onDrain(), onPeerClose(), onError(message).

function Connection(server, socket) {
    STD.EventTarget.apply(this, arguments);
    this.server = server;
    this.socket = socket;
    this.parser = new RequestParser(server.options);
    this.requests = 0;
    this.sending = false;
    this.closeAfterSend = false;
    this.closed = false;
    this.lastActivity = now();
    this.idleSince = now();
    this.headStarted = 0;
    this.sendStarted = 0;
}
Connection.prototype = new STD.EventTarget();
Connection.prototype.constructor = Connection;

Connection.prototype.onData = function(bytes) {
    if (this.closed || this.closeAfterSend) return;
    this.lastActivity = now();
    if (!this.headStarted && this.parser.state === "head") this.headStarted = now();
    this.parser.feed(bytes);
    if (this.overBuffered()) return;
    emit(this, "data", { bytes: bytes });
    this.process();
    this.overBuffered();   // the rest of a batch whose first request is now being answered
};

// process() waits while a response is sent, so the limits of the parser are not checked
// then: a client that keeps sending is closed past what two full requests can take, chunk
// framing included (the parser applies its limits to the decoded body).
Connection.prototype.overBuffered = function() {
    var o = this.server.options;
    if (this.closed || !this.sending || this.parser.buffer.length <= 2 * (o.maxHeaderBytes + o.maxBodyBytes)) return false;
    this.server.log("warn", "closed a connection that sent too much while a response was sent");
    this.close();
    return true;
};

Connection.prototype.process = function() {
    while (!this.closed && !this.sending && !this.closeAfterSend) {
        var r;
        try {
            r = this.parser.poll();
        } catch (e) {
            if (e instanceof HttpError) { this.fail(e.status, e.message); return; }
            throw e;
        }
        if (r === null) return;
        if (r.type === "continue") {
            var creq;
            try {
                creq = new Request(this.parser.head, "");
            } catch (e) {
                if (e instanceof HttpError) { this.fail(e.status, e.message); return; }
                throw e;
            }
            creq.remoteAddress = this.socket.remoteAddress || "";
            creq.remotePort = this.socket.remotePort || 0;
            var ev = emit(this.server, "continue", { request: creq, connection: this });
            if (!ev.defaultPrevented) this.socket.write(["HTTP/1.1 100 Continue\r\n\r\n"]);
            continue;
        }
        this.headStarted = 0;
        this.handle(r.request);
    }
};

Connection.prototype.handle = function(req) {
    var server = this.server;
    req.remoteAddress = this.socket.remoteAddress || "";
    req.remotePort = this.socket.remotePort || 0;
    this.requests++;
    var res = new Response(req, server);
    var tokens = headerTokens(req.headers.connection);
    res.keepAlive = req.httpVersion === "1.1" ? !inList(tokens, "close") : inList(tokens, "keep-alive");
    if (this.requests >= server.options.maxRequestsPerConnection || server.closing) res.keepAlive = false;
    this.handling = true;
    try {
        try {
            var ev = emit(server, "request", { request: req, response: res, connection: this });
            if (!ev.defaultPrevented) server.dispatch(req, res);
            if (!res.finished) res.end();
        } catch (e) {
            if (e instanceof HttpError) {
                res.error(e.status, e.message);
            } else {
                server.log("error", "handler error: " + (e && (e.message || e.description) || e) + " (" + req.method + " " + (req.rawPath || req.path) + ")");
                emit(server, "error", { error: e, message: e && (e.message || e.description) || String(e), request: req, connection: this });
                res.error(500);
            }
        }
    } finally {
        // also when an error listener throws: tick() skips a connection that is handling
        this.handling = false;
    }
    if (server.closing) res.keepAlive = false;   // close() was called meanwhile
    var keep = res.keepAlive;
    this.send(res.serialize(), !keep);
    // the path only: a query string may carry a token
    server.log("info", req.method + " " + (req.rawPath || req.path) + " " + res.statusCode + " " + res.length);
};

Connection.prototype.fail = function(status, message) {
    var res = new Response(null, this.server);
    res.keepAlive = false;
    res.error(status, message);
    this.send(res.serialize(), true);
    this.server.log("warn", "rejected a request: " + status + " " + message);
};

Connection.prototype.send = function(pieces, closeAfter) {
    if (closeAfter) this.closeAfterSend = true;
    this.sending = true;
    this.sendStarted = now();
    this.lastActivity = now();
    this.socket.write(pieces);
};

Connection.prototype.onDrain = function() {
    if (this.closed) return;
    this.sending = false;
    this.lastActivity = now();
    emit(this, "drain");
    if (this.closeAfterSend) { this.close(); return; }
    this.idleSince = now();
    this.process();   // a pipelined request may be waiting
};

Connection.prototype.onPeerClose = function() { this.close(); };

Connection.prototype.onError = function(message) {
    this.server.log("warn", "connection error: " + message);
    emit(this, "error", { message: message });
    emit(this.server, "error", { message: message, connection: this });
    this.close();
};

Connection.prototype.close = function() {
    if (this.closed) return;
    this.closed = true;
    try { this.socket.close(); } catch (e) {}
    emit(this, "close");
    this.server.removeConnection(this);
};

Connection.prototype.tick = function(t) {
    var o = this.server.options;
    // a handler that is running (close() calls tick()) is not idle: its response goes first
    if (this.closed || this.handling) return;
    if (this.sending) {
        if (t - this.lastActivity > o.sendTimeout) { this.server.log("warn", "send timed out"); this.close(); }
        return;
    }
    if (this.closeAfterSend) return;
    if (this.parser.state !== "head" && this.parser.state !== "done") {
        if (t - this.parser.lastBodyAt > o.bodyTimeout) this.fail(408, "Request body timed out");
    } else if (this.parser.hasPartial()) {
        // a partial head after a pipelined request starts its own header timer here
        if (!this.headStarted) this.headStarted = t;
        else if (t - this.headStarted > o.headerTimeout) this.fail(408, "Request head timed out");
    } else if (t - this.idleSince > (this.requests ? o.keepAliveTimeout : o.headerTimeout)) {
        this.close();
    }
};

// ----------------------------------------------------------------------------
// Server
// ----------------------------------------------------------------------------

function Server(handler, options) {
    STD.EventTarget.apply(this, arguments);
    if (typeof handler === "object" && handler !== null && typeof options === "undefined") { options = handler; handler = null; }
    this.options = mergeOptions(options);
    this.handler = typeof handler === "function" ? handler : null;
    this.routes = [];
    this.connections = [];
    this.closing = false;
    this.closeDispatched = false;
    this.listening = false;
    this.transport = this.options.transport || null;
    this.fs = this.options.fs || null;
}
Server.prototype = new STD.EventTarget();
Server.prototype.constructor = Server;

Server.prototype.log = function(level, message) {
    if (this.options.logger) { this.options.logger(level, message); return; }
    if (typeof console === "undefined") return;
    if (level === "error") console.error("[httpserver]", message);
    else if (level === "warn") console.warn("[httpserver]", message);
    else if (this.options.verbose && console.info) console.info("[httpserver]", message);
};

Server.prototype.route = function(method, pattern, handler) {
    var r = compileRoute(pattern);
    r.method = method ? String(method).toUpperCase() : null;
    r.handler = handler;
    this.routes.push(r);
    return this;
};

Server.prototype.all = function(p, h) { return this.route(null, p, h); };
Server.prototype.get = function(p, h) { return this.route("GET", p, h); };
Server.prototype.post = function(p, h) { return this.route("POST", p, h); };
Server.prototype.put = function(p, h) { return this.route("PUT", p, h); };
Server.prototype.patch = function(p, h) { return this.route("PATCH", p, h); };
Server.prototype.remove = function(p, h) { return this.route("DELETE", p, h); };   // "delete" is reserved in ES3

// Serves files under root at the URL prefix (GET and HEAD). Options: index (array of
// file names, default ["index.html", "index.htm"]), dotfiles (false: refuse names
// starting with "."; default false), maxAge (seconds, Cache-Control). A missing file
// falls through to the next route or the default handler (404 if there is none).
Server.prototype.serveStatic = function(prefix, root, options) {
    var self = this;
    options = options || {};
    var index = options.index || ["index.html", "index.htm"];
    var mount = String(prefix || "/").replace(/\/+$/, "");
    this.routes.push({
        re: new RegExp("^" + mount.replace(/[.+?^${}()|[\]\\\/]/g, "\\$&") + "(/.*)?$"),
        keys: ["*"],
        method: null,
        isStatic: true,
        handler: function(req, res) {
            if (req.method !== "GET" && req.method !== "HEAD") {
                res.setHeader("Allow", "GET, HEAD");
                return res.error(405);
            }
            var fs = self.getFs();
            var rel = req.params["*"] || "";
            var resolved = resolveStaticPath(fs, root, rel);   // throws 400/403 for unsafe paths
            if (!options.dotfiles && /(^|\/)\./.test(rel)) return NEXT;
            var path = resolved.path;
            if (fs.isDirectory(path)) {
                if (rel === "" && req.path.charAt(req.path.length - 1) !== "/" || rel !== "" && rel.charAt(rel.length - 1) !== "/") {
                    // one leading slash: //host/ would be a URL of another host
                    return res.redirect(req.rawPath.replace(/^[\/\\]+/, "/") + "/" + (req.queryString ? "?" + req.queryString : ""), 301);
                }
                var found = null;
                for (var i = 0; i < index.length && !found; i++) {
                    var candidate = fs.join(path, index[i]);
                    if (fs.isFile(candidate) && !fs.isReparsePoint(candidate)) found = candidate;
                }
                if (!found) return NEXT;
                path = found;
            } else if (!fs.isFile(path)) {
                return NEXT;
            }
            return sendFileInfo(req, res, path, fs.stat(path), options);
        }
    });
    return this;
};

Server.prototype.getFs = function() {
    if (!this.fs) this.fs = new WindowsFileSystem();
    return this.fs;
};

Server.prototype.dispatch = function(req, res) {
    var allowed = [], i, r, m, k, method = req.method;
    for (i = 0; i < this.routes.length; i++) {
        r = this.routes[i];
        m = r.re.exec(req.path);
        if (!m) continue;
        var methodOk = r.method === null || r.method === method || (method === "HEAD" && r.method === "GET");
        // a static mount answers GET and HEAD only; other methods go on to the next routes
        if (methodOk && r.isStatic && method !== "GET" && method !== "HEAD") {
            if (!inList(allowed, "GET")) allowed.push("GET");
            if (!inList(allowed, "HEAD")) allowed.push("HEAD");
            continue;
        }
        if (!methodOk) { if (!inList(allowed, r.method)) allowed.push(r.method); continue; }
        req.params = {};
        for (k = 0; k < r.keys.length; k++) req.params[r.keys[k]] = m[k + 1] === undefined ? "" : m[k + 1];
        var result = r.handler(req, res);
        if (result === NEXT && !res.finished) continue;
        if (!res.finished && typeof result !== "undefined" && result !== res) res.send(result);
        return;
    }
    if (this.handler) {
        var out = this.handler(req, res);
        if (!res.finished && typeof out !== "undefined" && out !== res) res.send(out);
        return;
    }
    if (method === "OPTIONS") {
        res.statusCode = 204;
        res.setHeader("Allow", allowed.length ? allowed.join(", ") + ", OPTIONS" : "OPTIONS");
        return res.end();
    }
    if (allowed.length) {
        if (inList(allowed, "GET") && !inList(allowed, "HEAD")) allowed.push("HEAD");
        res.setHeader("Allow", allowed.join(", "));
        return res.error(405);
    }
    res.error(404);
};

Server.prototype.addConnection = function(socket) {
    var conn = new Connection(this, socket);
    if (this.closing || this.connections.length >= this.options.maxConnections) {
        conn.fail(503, this.closing ? "Shutting down" : "Too many connections");
        return conn;
    }
    this.connections.push(conn);
    var ev = emit(this, "connection", { connection: conn, socket: socket });
    if (ev.defaultPrevented) conn.close();
    return conn;
};

Server.prototype.removeConnection = function(conn) {
    for (var i = 0; i < this.connections.length; i++) {
        if (this.connections[i] === conn) {
            this.connections.splice(i, 1);
            this.notifyClosed();
            return;
        }
    }
};

// close() has finished once listening has stopped and no connection remains.
Server.prototype.notifyClosed = function() {
    if (this.closing && !this.listening && this.connections.length === 0 && !this.closeDispatched) {
        this.closeDispatched = true;
        emit(this, "close");
    }
};

Server.prototype.tick = function() {
    var t = now(), list = this.connections.slice(0);
    if (this.transport && this.transport.poll) this.transport.poll();
    for (var i = 0; i < list.length; i++) list[i].tick(t);
    if (this.closing) {
        var idle = this.connections.slice(0);
        for (var j = 0; j < idle.length; j++) {
            var c = idle[j];
            if (c.handling) continue;   // close() called from a handler: its response goes first
            if (!c.sending && !c.parser.hasPartial()) c.close();
            else if (t - this.closeStarted > this.options.sendTimeout) c.close();
        }
    }
};

Server.prototype.listen = function(port, host) {
    if (this.listening) throw new Error("The server is already listening");
    if (this.closing && this.connections.length > 0) throw new Error("The server is still closing");
    this.closing = false;
    this.closeDispatched = false;
    if (!this.transport) this.transport = new WinsockTransport(this.options);
    this.transport.listen(this, port, host);
    this.listening = true;
    this.port = port;
    this.host = host || "";
    this.log("info", "listening on " + (host || "0.0.0.0") + ":" + port);
    emit(this, "listening", { port: this.port, host: this.host });
    return this;
};

// The event loop: WScript.Sleep lets the Winsock events in. Returns after close().
Server.prototype.run = function() {
    if (typeof WScript === "undefined") throw new Error("run() needs WScript (cscript or wscript)");
    while (this.listening || this.connections.length > 0) {
        this.tick();
        WScript.Sleep(this.options.pollInterval);
    }
};

// Stops listening; idle connections are closed now, busy ones after their response.
Server.prototype.close = function() {
    if (this.closing) return this;
    this.closing = true;
    this.closeStarted = now();
    if (this.transport && this.listening) {
        try { this.transport.stopListening(); } catch (e) {}
    }
    this.listening = false;
    this.tick();
    this.notifyClosed();
    return this;
};

// ----------------------------------------------------------------------------
// Windows file system (Scripting.FileSystemObject, ADODB.Stream)
// ----------------------------------------------------------------------------

function WindowsFileSystem() {
    this.fso = CreateObject("Scripting.FileSystemObject");
    this.separator = "\\";
}
WindowsFileSystem.prototype.absolute = function(p) { return String(this.fso.GetAbsolutePathName(p)); };
WindowsFileSystem.prototype.join = function(a, b) { return String(a).replace(/[\\\/]+$/, "") + "\\" + b; };
WindowsFileSystem.prototype.exists = function(p) { return this.fso.FileExists(p) || this.fso.FolderExists(p); };
WindowsFileSystem.prototype.isFile = function(p) { return this.fso.FileExists(p); };
WindowsFileSystem.prototype.isDirectory = function(p) { return this.fso.FolderExists(p); };
// FileAttribute 1024 ("Alias") is FILE_ATTRIBUTE_REPARSE_POINT
WindowsFileSystem.prototype.isReparsePoint = function(p) {
    var item = this.fso.FileExists(p) ? this.fso.GetFile(p) : this.fso.GetFolder(p);
    return (item.Attributes & 1024) !== 0;
};
WindowsFileSystem.prototype.stat = function(p) {
    var f = this.fso.GetFile(p);
    return { size: Number(f.Size), mtime: new Date(f.DateLastModified).getTime() };
};

// ----------------------------------------------------------------------------
// MSWinsock transport
// ----------------------------------------------------------------------------

var WINSOCK_PROGIDS = ["MSWinsock.Winsock.1", "MSWinsock.Winsock"];
var VB_BYTE_ARRAY = 8209;   // vbArray + vbByte: GetData returns the bytes as they arrived

// Windows-1252 bytes 0x80-0x9F as Unicode (the other bytes map to the same code point).
var CP1252 = [0x20AC, 0x81, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, 0x8D, 0x017D, 0x8F,
              0x90, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0x9D, 0x017E, 0x0178];

// ADODB.Stream helpers: a byte string to a byte array (VT_ARRAY | VT_UI1) and file reads.
function AdodbCodec() {}
AdodbCodec.prototype.toBinary = function(bytes) {
    var mapped = [], i, c;
    for (i = 0; i < bytes.length; i++) {
        c = bytes.charCodeAt(i);
        mapped.push(c >= 0x80 && c <= 0x9F ? String.fromCharCode(CP1252[c - 0x80]) : bytes.charAt(i));
    }
    var s = CreateObject("ADODB.Stream");
    s.Type = 2;   // adTypeText
    s.Charset = "windows-1252";
    s.Open();
    s.WriteText(mapped.join(""));
    s.Position = 0;
    s.Type = 1;   // adTypeBinary
    var data = s.Read();
    s.Close();
    return data;
};
AdodbCodec.prototype.openFile = function(path, start) {
    var s = CreateObject("ADODB.Stream");
    s.Type = 1;
    s.Open();
    s.LoadFromFile(path);
    s.Position = start;
    return {
        read: function(n) { return s.Read(n); },
        close: function() { try { s.Close(); } catch (e) {} }
    };
};
AdodbCodec.prototype.fromBinary = function(data) {
    if (data == null) return "";
    if (typeof data === "string") return data;
    return byteArrayToString(new VBArray(data).toArray());
};

// WScript.CreateObject(progId, prefix) connects the control's events to global
// functions named prefix + event name. Each connection slot has its own prefix and
// functions, defined before the control is created and reused for later sockets.
function WinsockTransport(options) {
    STD.EventTarget.apply(this, arguments);
    this.options = options;
    this.codec = options.codec || new AdodbCodec();
    this.create = options.createWinsock || function(prefix) {
        var lastError = null;
        for (var i = 0; i < WINSOCK_PROGIDS.length; i++) {
            try { return CreateObject.make(WINSOCK_PROGIDS[i], prefix); } catch (e) { lastError = e; }
        }
        throw new Error("Could not create the MSWinsock control (MSWINSCK.OCX): " + (lastError && (lastError.message || lastError.description)));
    };
    this.wrap = options.wrapComObject || function(obj) {
        if (!MO) MO = require("lib/managedobject");
        return MO.wrap(obj);   // GetData's ByRef argument needs WelsonJS.ManagedObject (#429)
    };
    this.globals = options.globals || global;
    this.prefix = options.eventPrefix || "welsonjs_httpd_";
    this.slots = [];
    this.listener = null;
    this.server = null;
}
WinsockTransport.prototype = new STD.EventTarget();
WinsockTransport.prototype.constructor = WinsockTransport;

WinsockTransport.prototype.listen = function(server, port, host) {
    var self = this, g = this.globals, p = this.prefix + "listener_";
    this.server = server;
    // WSH requires these global names; they only dispatch a STD.Event, then the default action.
    g[p + "ConnectionRequest"] = function(requestID) {
        var ev = emit(self, "connectionrequest", { requestID: requestID });
        if (!ev.defaultPrevented) self.accept(requestID);
    };
    g[p + "Error"] = function(number, description) {
        var ev = emit(self, "error", { number: number, description: description, source: "listener" });
        if (ev.defaultPrevented) return;
        var msg = "listener error " + number + ": " + description;
        server.log("error", msg);
        emit(server, "error", { message: msg, number: number, description: description, source: "listener" });
    };
    this.listener = this.create(p);
    if (host) {
        this.listener.Bind(port, host);
    } else {
        this.listener.LocalPort = port;
    }
    this.listener.Listen();
};

WinsockTransport.prototype.stopListening = function() {
    if (this.listener) {
        try { this.listener.Close(); } catch (e) {}
        this.listener = null;
    }
};

WinsockTransport.prototype.slotFor = function() {
    for (var i = 0; i < this.slots.length; i++) if (!this.slots[i].socket) return this.slots[i];
    var self = this, g = this.globals, slot = { index: this.slots.length, socket: null };
    var p = this.prefix + "c" + slot.index + "_";
    slot.prefix = p;
    g[p + "DataArrival"] = function(bytesTotal) {
        if (!slot.socket) return;
        var ev = emit(slot.socket, "dataarrival", { bytesTotal: bytesTotal });
        if (!ev.defaultPrevented) slot.socket.receive();
    };
    g[p + "SendComplete"] = function() {
        if (!slot.socket) return;
        var ev = emit(slot.socket, "sendcomplete");
        if (!ev.defaultPrevented) slot.socket.sendComplete();
    };
    g[p + "Close"] = function() {
        if (!slot.socket || slot.socket.closed) return;
        var ev = emit(slot.socket, "close");
        if (!ev.defaultPrevented) slot.socket.peerClosed();
    };
    g[p + "Error"] = function(number, description) {
        if (!slot.socket || slot.socket.closed) return;
        var ev = emit(slot.socket, "error", { number: number, description: description });
        if (!ev.defaultPrevented) slot.socket.failed(number + ": " + description);
    };
    this.slots.push(slot);
    return slot;
};

WinsockTransport.prototype.accept = function(requestID) {
    var slot = this.slotFor(), control;
    try {
        control = this.create(slot.prefix);
        control.Accept(requestID);
    } catch (e) {
        var msg = "could not accept a connection: " + (e.message || e.description);
        this.server.log("error", msg);
        emit(this.server, "error", { message: msg, error: e, source: "accept" });
        return;
    }
    var sock = new WinsockSocket(this, slot, control);
    slot.socket = sock;
    sock.connection = this.server.addConnection(sock);
    sock.receive();   // data may already be waiting
};

// Fallback for missed DataArrival events: read whatever is pending.
WinsockTransport.prototype.poll = function() {
    for (var i = 0; i < this.slots.length; i++) {
        var s = this.slots[i].socket;
        if (s) s.check();
    }
};

function WinsockSocket(transport, slot, control) {
    STD.EventTarget.apply(this, arguments);
    this.transport = transport;
    this.slot = slot;
    this.control = control;
    this.wrapper = transport.wrap(control);
    this.connection = null;
    this.queue = [];
    this.file = null;
    this.inFlight = false;
    this.closed = false;
    try { this.remoteAddress = String(control.RemoteHostIP); } catch (e) { this.remoteAddress = ""; }
    try { this.remotePort = Number(control.RemotePort); } catch (e2) { this.remotePort = 0; }
}
WinsockSocket.prototype = new STD.EventTarget();
WinsockSocket.prototype.constructor = WinsockSocket;

WinsockSocket.prototype.receive = function() {
    if (this.closed) return;
    var pending = 0;
    try { pending = Number(this.control.BytesReceived); } catch (e) { pending = 0; }
    if (pending <= 0) return;
    // socket.GetData data, vbArray + vbByte   (VBScript); JScript needs the ByRef wrapper
    var data = this.wrapper.callByRef("GetData", VB_BYTE_ARRAY);
    var bytes = this.transport.codec.fromBinary(data);
    if (bytes.length && this.connection) this.connection.onData(bytes);
};

WinsockSocket.prototype.check = function() {
    if (this.closed) return;
    var state = -1;
    try { state = Number(this.control.State); } catch (e) {}
    if (state === 8 || state === 9 || state === 0) {      // sckClosing, sckError, sckClosed
        this.receive();
        this.peerClosed();
        return;
    }
    this.receive();
};

WinsockSocket.prototype.write = function(pieces) {
    for (var i = 0; i < pieces.length; i++) this.queue.push(pieces[i]);
    this.pump();
};

WinsockSocket.prototype.pump = function() {
    if (this.closed || this.inFlight) return;
    var chunkSize = this.transport.options.sendChunkBytes;
    while (this.queue.length) {
        var piece = this.queue[0], data = null;
        if (typeof piece === "string") {
            this.queue.shift();
            if (!piece.length) continue;
            if (piece.length > chunkSize) { this.queue.unshift(piece.substring(chunkSize)); piece = piece.substring(0, chunkSize); }
            data = this.transport.codec.toBinary(piece);
        } else {
            var n = Math.min(chunkSize, piece.length);
            try {
                if (!this.file) this.file = this.transport.codec.openFile(piece.file, piece.start);
                data = this.file.read(n);
            } catch (e) {
                // deleted, locked or unreadable after it was checked: the head is already sent
                this.failed("file: " + (e.message || e.description));
                return;
            }
            piece.length -= n;
            if (piece.length <= 0) { this.file.close(); this.file = null; this.queue.shift(); }
        }
        this.inFlight = true;
        try {
            this.control.SendData(data);
        } catch (e) {
            this.failed("SendData: " + (e.message || e.description));
        }
        return;   // the next piece goes after SendComplete
    }
    if (this.connection) this.connection.onDrain();
};

WinsockSocket.prototype.sendComplete = function() {
    this.inFlight = false;
    if (this.connection) this.connection.lastActivity = now();
    this.pump();
};

WinsockSocket.prototype.peerClosed = function() {
    if (this.closed) return;
    if (this.connection) this.connection.onPeerClose(); else this.close();
};

WinsockSocket.prototype.failed = function(message) {
    if (this.closed) return;
    if (this.connection) this.connection.onError(message); else this.close();
};

WinsockSocket.prototype.close = function() {
    if (this.closed) return;
    this.closed = true;
    if (this.file) { this.file.close(); this.file = null; }
    this.queue = [];
    try { this.control.Close(); } catch (e) {}
    this.slot.socket = null;
    this.control = null;
    this.wrapper = null;
};

// ----------------------------------------------------------------------------
// Module API
// ----------------------------------------------------------------------------

function createServer(handler, options) { return new Server(handler, options); }

Server.NEXT = NEXT;

var HTTPServer = {
    StatusCodes: STATUS_CODES,
    MimeTypes: MIME_TYPES,
    createServer: createServer,
    Server: Server,
    Bytes: Bytes,
    HttpError: HttpError,
    NEXT: NEXT,

    // Earlier API: HTTPServer.CreateServer(fn); HTTPServer.Bind(port); HTTPServer.Run();
    _default: null,
    CreateServer: function(OnRequest) {
        if (typeof OnRequest !== "function") {
            throw new TypeError("OnRequest() must be a function.");
        }
        HTTPServer._default = new Server(OnRequest);
        return HTTPServer;
    },
    Bind: function(port, host) {
        if (!HTTPServer._default) throw new Error("Call HTTPServer.CreateServer(OnRequest) first");
        HTTPServer._default.listen(port, host);
        return HTTPServer;
    },
    Run: function() { HTTPServer._default.run(); },
    Close: function() { if (HTTPServer._default) HTTPServer._default.close(); },

    // for tests and other transports
    _internal: {
        RequestParser: RequestParser,
        Request: Request,
        Response: Response,
        Connection: Connection,
        WinsockTransport: WinsockTransport,
        AdodbCodec: AdodbCodec,
        WindowsFileSystem: WindowsFileSystem,
        resolveStaticPath: resolveStaticPath,
        utf8Encode: utf8Encode,
        utf8Decode: utf8Decode,
        httpDate: httpDate,
        parseHttpDate: parseHttpDate,
        mimeType: mimeType,
        compileRoute: compileRoute,
        byteArrayToString: byteArrayToString,
        CP1252: CP1252
    },

    VERSIONINFO: "HTTPServer (httpserver.js) version 0.2.1",
    AUTHOR: "gnh1201@catswords.re.kr"
};

module.exports = HTTPServer;
