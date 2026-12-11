// core-tests.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Tests of the transport-independent part of lib/httpserver.js: the request parser,
// responses, connections (keep-alive, pipelining, timeouts, limits), routing and
// static files. ES3, so the same file runs on Node.js and on the WSH JScript engine:
//   node tests/httpserver/core-tests.js
//   cscript //nologo tests\httpserver\core-tests.js
// The socket and the file system are in-memory fakes (see winsock-e2e.js for the
// Winsock transport over real TCP).

var GLOBAL = this;
var IS_NODE = typeof process !== "undefined" && typeof WScript === "undefined";

function print(s) { if (IS_NODE) process.stdout.write(s + "\n"); else WScript.Echo(s); }

function readText(path) {
    if (IS_NODE) return require("fs").readFileSync(path, "utf8");
    var fso = new ActiveXObject("Scripting.FileSystemObject");
    var f = fso.OpenTextFile(path, 1);
    var t = f.AtEndOfStream ? "" : f.ReadAll();
    f.Close();
    return t;
}

function repoPath(rel) {
    if (IS_NODE) return require("path").join(__dirname, "..", "..", rel);
    var fso = new ActiveXObject("Scripting.FileSystemObject");
    var dir = fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName)));
    return dir + "\\" + rel.replace(/\//g, "\\");
}

var libCache = {};
function loadLib(rel) {
    if (libCache[rel]) return libCache[rel];
    var module = { exports: {} };
    function req(name) {
        var p = String(name);
        if (p.substring(p.length - 3) !== ".js") p += ".js";
        return loadLib(p);
    }
    var f = new Function("global", "exports", "require", "module", readText(repoPath(rel)) + "\nreturn module.exports;");
    libCache[rel] = f(GLOBAL, module.exports, req, module);
    return libCache[rel];
}

var H = loadLib("lib/httpserver.js");
var I = H._internal;

var passed = 0, failed = 0;
function check(ok, name) {
    if (ok) passed++; else { failed++; print("FAIL " + name); }
}

// --- fakes -----------------------------------------------------------------

function FakeSocket() { this.out = []; this.closed = false; this.remoteAddress = "127.0.0.1"; this.remotePort = 50000; }
FakeSocket.prototype.write = function(pieces) {
    if (this.closed) throw new Error("write after close");
    for (var i = 0; i < pieces.length; i++) this.out.push(pieces[i]);
};
FakeSocket.prototype.close = function() { this.closed = true; };

// paths are "/"-separated; entries: { dirs: {path: true}, files: {path: {data, mtime, link}} }
function FakeFs(tree) { this.tree = tree; this.separator = "/"; }
FakeFs.prototype.absolute = function(p) {
    var parts = p.split("/"), out = [];
    for (var i = 0; i < parts.length; i++) {
        if (parts[i] === "" || parts[i] === ".") continue;
        if (parts[i] === "..") out.pop(); else out.push(parts[i]);
    }
    return "/" + out.join("/");
};
FakeFs.prototype.join = function(a, b) { return a.replace(/\/+$/, "") + "/" + b; };
FakeFs.prototype.exists = function(p) { return this.isFile(p) || this.isDirectory(p); };
FakeFs.prototype.isFile = function(p) { return Object.prototype.hasOwnProperty.call(this.tree.files, p); };
FakeFs.prototype.isDirectory = function(p) { return Object.prototype.hasOwnProperty.call(this.tree.dirs, p); };
FakeFs.prototype.isReparsePoint = function(p) {
    var f = this.tree.files[p] || this.tree.dirs[p];
    return !!(f && f.link);
};
FakeFs.prototype.stat = function(p) { var f = this.tree.files[p]; return { size: f.data.length, mtime: f.mtime }; };

var MTIME = Date.UTC(2026, 0, 2, 3, 4, 5);
var FS = new FakeFs({
    dirs: { "/www": {}, "/www/sub": {}, "/www/empty": {}, "/www/linkdir": { link: true } },
    files: {
        "/www/index.html": { data: "<h1>home</h1>", mtime: MTIME },
        "/www/app.js": { data: "var x = 1;", mtime: MTIME },
        "/www/sub/data.json": { data: "{\"a\":1}", mtime: MTIME },
        "/www/sub/index.htm": { data: "sub index", mtime: MTIME },
        "/www/big.bin": { data: "0123456789", mtime: MTIME },
        "/www/.secret": { data: "dot", mtime: MTIME },
        "/www/link.txt": { data: "elsewhere", mtime: MTIME, link: true },
        "/secret.txt": { data: "outside", mtime: MTIME }
    }
});

// Parses everything written to a fake socket into responses.
function responses(sock) {
    var data = "", i, p;
    for (i = 0; i < sock.out.length; i++) {
        p = sock.out[i];
        if (typeof p === "string") data += p;
        else data += FS.tree.files[p.file].data.substring(p.start, p.start + p.length);
    }
    var list = [];
    while (data.length) {
        var end = data.indexOf("\r\n\r\n");
        if (end < 0) break;
        var lines = data.substring(0, end).split("\r\n");
        var m = /^HTTP\/1\.1 (\d{3}) (.*)$/.exec(lines[0]);
        var r = { status: m ? parseInt(m[1], 10) : 0, reason: m ? m[2] : "", headers: {}, body: "" };
        for (var k = 1; k < lines.length; k++) {
            var c = lines[k].indexOf(":");
            r.headers[lines[k].substring(0, c).toLowerCase()] = lines[k].substring(c + 2);
        }
        data = data.substring(end + 4);
        var len = r.status < 200 || r.status === 204 || r.status === 304 || r.noBody ? 0 : parseInt(r.headers["content-length"] || "0", 10);
        if (sock.headRequests && sock.headRequests[list.length]) len = 0;
        r.body = data.substring(0, len);
        data = data.substring(len);
        list.push(r);
    }
    return list;
}

function makeServer(options) {
    var o = options || {};
    o.fs = FS;
    o.logger = function() {};
    var s = H.createServer(o);
    s.get("/hello/:name", function(req, res) { res.setHeader("Content-Type", "text/plain; charset=utf-8"); res.end("hi " + req.params.name); });
    s.post("/echo", function(req, res) { res.setHeader("Content-Type", "application/octet-stream"); res.end(H.Bytes(req.body)); });
    s.post("/text", function(req, res) { return "len=" + req.text().length + " " + req.text(); });
    s.get("/query", function(req) { return req.query.a + "|" + (req.query.b instanceof Array ? req.query.b.join(",") : req.query.b) + "|" + req.query.c; });
    s.get("/throw", function() { throw new Error("boom"); });
    s.get("/teapot", function() { throw new H.HttpError(418, "teapot"); });
    s.get("/inject", function(req, res) { res.setHeader("X-Bad", "a\r\nSet-Cookie: x=1"); res.end("x"); });
    s.get("/files/*", function(req) { return "rest=" + req.params["*"]; });
    s.put("/only-put", function() { return "put"; });
    s.get("/next", function() { return H.NEXT; });
    s.get("/next", function() { return "second"; });
    s.get("/korean", function(req, res) { res.setHeader("Content-Type", "text/plain; charset=utf-8"); res.end("\uD55C\uAD6D\uC5B4 \uD83D\uDE00"); });
    s.get("/close-me", function(req, res) { s.close(); return "bye"; });
    s.serveStatic("/static", "/www", { maxAge: 60 });
    return s;
}

function connect(server) {
    var sock = new FakeSocket();
    sock.connection = server.addConnection(sock);
    return sock;
}

// feeds a request and drains every response (the socket "sends" at once)
function exchange(server, bytes, sock) {
    sock = sock || connect(server);
    sock.connection.onData(bytes);
    var guard = 0;
    while (sock.connection.sending && guard++ < 50) sock.connection.onDrain();
    return sock;
}

// --- helpers ----------------------------------------------------------------

check(I.httpDate(new Date(Date.UTC(1994, 10, 6, 8, 49, 37))) === "Sun, 06 Nov 1994 08:49:37 GMT", "httpDate is IMF-fixdate");
check(I.parseHttpDate("Sun, 06 Nov 1994 08:49:37 GMT") === Date.UTC(1994, 10, 6, 8, 49, 37) && isNaN(I.parseHttpDate("yesterday")), "parseHttpDate");
var ko = "\uD55C\uAD6D\uC5B4 \uD83D\uDE00 caf\u00E9";
check(I.utf8Encode(ko).length === 20 && I.utf8Decode(I.utf8Encode(ko)) === ko, "UTF-8 round trip: " + I.utf8Encode(ko).length);
check(I.utf8Decode("\xFF\xC3") === "\uFFFD\uFFFD" && I.utf8Decode("\xED\xA0\x80") === "\uFFFD", "invalid UTF-8 becomes U+FFFD");
check(I.utf8Encode("\uD800x") === "\xEF\xBF\xBDx", "lone surrogate is encoded as U+FFFD");
check(I.mimeType("a/b.HTML") === "text/html; charset=utf-8" && I.mimeType("x.png") === "image/png" && I.mimeType("x.unknown") === "application/octet-stream", "mimeType");
var nums = []; for (var n = 0; n < 9000; n++) nums.push(n % 256);
var bs = I.byteArrayToString(nums);
check(bs.length === 9000 && bs.charCodeAt(8999) === 8999 % 256, "byteArrayToString handles more than one chunk");
var rt = I.compileRoute("/a/:id/*");
var rm = rt.re.exec("/a/42/x/y");
check(rm && rm[1] === "42" && rm[2] === "x/y" && rt.keys.join(",") === "id,*", "compileRoute");

// --- basic requests ---------------------------------------------------------

var server = makeServer();
var sock = exchange(server, "GET /hello/world HTTP/1.1\r\nHost: x\r\n\r\n");
var r = responses(sock)[0];
check(r.status === 200 && r.body === "hi world" && r.headers["content-length"] === "8", "GET with a route param: " + r.status + " " + r.body);
check(/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(r.headers.date) && r.headers.server === "WelsonJS" && r.headers.connection === "keep-alive", "Date, Server and Connection headers");
check(!sock.closed && server.connections.length === 1, "HTTP/1.1 keeps the connection open");

sock = exchange(server, "GET /hello/a HTTP/1.0\r\n\r\n");
r = responses(sock)[0];
check(r.status === 200 && r.headers.connection === "close" && sock.closed, "HTTP/1.0 closes after the response (no Host needed)");

sock = exchange(server, "GET /hello/a HTTP/1.0\r\nConnection: keep-alive\r\n\r\n");
check(responses(sock)[0].headers.connection === "keep-alive" && !sock.closed, "HTTP/1.0 with Connection: keep-alive");

sock = exchange(server, "GET /hello/a HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
check(responses(sock)[0].headers.connection === "close" && sock.closed, "Connection: close");

sock = exchange(server, "\r\n\r\nGET /hello/lead HTTP/1.1\r\nHost: x\r\n\r\n");
check(responses(sock)[0].body === "hi lead", "empty lines before the request line are ignored");

sock = exchange(server, "GET /hello/lf HTTP/1.1\nHost: x\n\n");
check(responses(sock)[0].body === "hi lf", "bare LF line endings are accepted");

sock = exchange(server, "GET http://example.com/hello/abs?x=1 HTTP/1.1\r\nHost: example.com\r\n\r\n");
check(responses(sock)[0].body === "hi abs", "absolute-form request target");

sock = exchange(server, "GET /query?a=1&b=2&b=3&c=a%20b+c HTTP/1.1\r\nHost: x\r\n\r\n");
check(responses(sock)[0].body === "1|2,3|a b c", "query string: " + responses(sock)[0].body);

// --- bad requests -------------------------------------------------------------

function statusOf(raw, opts) {
    var s = exchange(opts ? makeServer(opts) : server, raw);
    var list = responses(s);
    return { status: list.length ? list[0].status : 0, closed: s.closed, body: list.length ? list[0].body : "" };
}
var st = statusOf("GET /hello/a HTTP/1.1\r\n\r\n");
check(st.status === 400 && st.closed, "HTTP/1.1 without Host: 400 and close");
check(statusOf("GET /hello/a HTTP/1.1\r\nHost: a\r\nHost: b\r\n\r\n").status === 400, "duplicate Host: 400");
check(statusOf("BAD\r\n\r\n").status === 400, "bad request line: 400");
check(statusOf("GET /x HTTP/2.0\r\nHost: x\r\n\r\n").status === 505, "HTTP/2.0 on HTTP/1.1: 505");
check(statusOf("G(T /x HTTP/1.1\r\nHost: x\r\n\r\n").status === 400, "invalid method token: 400");
check(statusOf("GET /x HTTP/1.1\r\nHost: x\r\nX-A: 1\r\n  folded\r\n\r\n").status === 400, "obsolete line folding: 400");
check(statusOf("GET /x HTTP/1.1\r\nHost : x\r\n\r\n").status === 400, "space before the colon: 400");
check(statusOf("GET /x HTTP/1.1\r\nHost: x\r\nBad Name: 1\r\n\r\n").status === 400, "invalid header name: 400");
check(statusOf("GET x HTTP/1.1\r\nHost: x\r\n\r\n").status === 400, "target without a slash: 400");
check(statusOf("GET /%E0%A4%A HTTP/1.1\r\nHost: x\r\n\r\n").status === 400, "bad percent-encoding: 400");
var longHead = "GET /x HTTP/1.1\r\nHost: x\r\nX-Long: "; for (var q = 0; q < 2000; q++) longHead += "aaaaaaaaaa";
check(statusOf(longHead).status === 431, "header too large (no end yet): 431");
check(statusOf(longHead + "\r\n\r\n").status === 431, "header too large: 431");
check(statusOf("POST /echo HTTP/1.1\r\nHost: x\r\nContent-Length: 5\r\nTransfer-Encoding: chunked\r\n\r\n").status === 400, "Content-Length with Transfer-Encoding: 400");
check(statusOf("POST /echo HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: gzip\r\n\r\n").status === 501, "unsupported Transfer-Encoding: 501");
check(statusOf("POST /echo HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: gzip, chunked\r\n\r\n").status === 501, "gzip, chunked: 501");
check(statusOf("POST /echo HTTP/1.1\r\nHost: x\r\nContent-Length: -1\r\n\r\n").status === 400, "negative Content-Length: 400");
check(statusOf("POST /echo HTTP/1.1\r\nHost: x\r\nContent-Length: 3\r\nContent-Length: 4\r\n\r\nabcd").status === 400, "conflicting Content-Length: 400");
check(statusOf("POST /echo HTTP/1.1\r\nHost: x\r\nContent-Length: 3\r\nContent-Length: 3\r\n\r\nabc").body === "abc", "repeated equal Content-Length is accepted");
check(statusOf("POST /echo HTTP/1.1\r\nHost: x\r\nContent-Length: 11\r\n\r\n", { maxBodyBytes: 10 }).status === 413, "body over the limit (Content-Length): 413");
check(statusOf("POST /echo HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n6\r\n123456\r\n6\r\n123456\r\n0\r\n\r\n", { maxBodyBytes: 10 }).status === 413, "body over the limit (chunked): 413");
check(statusOf("POST /echo HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n").status === 400, "invalid chunk size: 400");
check(statusOf("POST /echo HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabcX\r\n").status === 400, "missing CRLF after chunk data: 400");
check(statusOf("POST /echo HTTP/1.1\r\nHost: x\r\nExpect: something\r\nContent-Length: 1\r\n\r\nx").status === 417, "unknown Expect: 417");

// --- bodies -----------------------------------------------------------------

var bin = ""; for (var b = 0; b < 256; b++) bin += String.fromCharCode(b);
sock = connect(server);
var req = "POST /echo HTTP/1.1\r\nHost: x\r\nContent-Length: " + bin.length + "\r\n\r\n" + bin;
for (var k = 0; k < req.length; k++) sock.connection.onData(req.charAt(k));   // one byte at a time
while (sock.connection.sending) sock.connection.onDrain();
r = responses(sock)[0];
check(r.status === 200 && r.body === bin, "Content-Length body fed byte by byte, binary echo");

var chunked = "POST /echo HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n4;ext=1\r\nWiki\r\n5\r\npedia\r\nE\r\n in\r\n\r\nchunks.\r\n0\r\nX-Trailer: 1\r\n\r\n";
sock = connect(server);
for (k = 0; k < chunked.length; k += 3) sock.connection.onData(chunked.substring(k, k + 3));
while (sock.connection.sending) sock.connection.onDrain();
check(responses(sock)[0].body === "Wikipedia in\r\n\r\nchunks.", "chunked body with an extension and a trailer, in pieces");

var utf8Body = I.utf8Encode(ko);
sock = exchange(server, "POST /text HTTP/1.1\r\nHost: x\r\nContent-Length: " + utf8Body.length + "\r\n\r\n" + utf8Body);
r = responses(sock)[0];
check(I.utf8Decode(r.body) === "len=" + ko.length + " " + ko && r.headers["content-type"] === "text/plain; charset=utf-8", "req.text() decodes UTF-8; returned text is sent as UTF-8");

sock = exchange(server, "GET /korean HTTP/1.1\r\nHost: x\r\n\r\n");
r = responses(sock)[0];
check(r.headers["content-length"] === String(I.utf8Encode("\uD55C\uAD6D\uC5B4 \uD83D\uDE00").length) && I.utf8Decode(r.body) === "\uD55C\uAD6D\uC5B4 \uD83D\uDE00", "Content-Length counts UTF-8 bytes");

// --- Expect: 100-continue -----------------------------------------------------

sock = connect(server);
sock.connection.onData("POST /echo HTTP/1.1\r\nHost: x\r\nContent-Length: 3\r\nExpect: 100-continue\r\n\r\n");
check(sock.out.length === 1 && sock.out[0] === "HTTP/1.1 100 Continue\r\n\r\n", "100 Continue is sent before the body");
sock.connection.onData("abc");
while (sock.connection.sending) sock.connection.onDrain();
var list = responses(sock);
check(list.length === 2 && list[0].status === 100 && list[1].status === 200 && list[1].body === "abc", "then the final response");
sock = exchange(server, "POST /echo HTTP/1.1\r\nHost: x\r\nContent-Length: 3\r\nExpect: 100-continue\r\n\r\nabc");
check(responses(sock).length === 1, "no 100 Continue when the body already arrived");

// --- pipelining and HEAD -------------------------------------------------------

sock = connect(server);
sock.connection.onData("GET /hello/one HTTP/1.1\r\nHost: x\r\n\r\nGET /hello/two HTTP/1.1\r\nHost: x\r\n\r\nGET /hello/three HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
check(responses(sock).length === 1, "pipelined: the second response waits until the first is sent");
while (sock.connection.sending) sock.connection.onDrain();
list = responses(sock);
check(list.length === 3 && list[0].body === "hi one" && list[1].body === "hi two" && list[2].body === "hi three" && sock.closed, "pipelined: three responses in order, then close");

sock = connect(server);
sock.headRequests = { 0: true };
exchange(server, "HEAD /hello/head HTTP/1.1\r\nHost: x\r\n\r\n", sock);
r = responses(sock)[0];
check(r.status === 200 && r.headers["content-length"] === "7" && r.body === "" && sock.out.length === 1, "HEAD: Content-Length of the GET body, no body");

// --- routing ------------------------------------------------------------------

check(statusOf("GET /nothing HTTP/1.1\r\nHost: x\r\n\r\n").status === 404, "no route: 404");
sock = exchange(server, "GET /only-put HTTP/1.1\r\nHost: x\r\n\r\n");
r = responses(sock)[0];
check(r.status === 405 && r.headers.allow === "PUT", "wrong method: 405 with Allow: " + r.headers.allow);
sock = exchange(server, "OPTIONS /only-put HTTP/1.1\r\nHost: x\r\n\r\n");
r = responses(sock)[0];
check(r.status === 204 && r.headers.allow === "PUT, OPTIONS" && !("content-length" in r.headers), "OPTIONS: 204 with Allow, no Content-Length");
check(statusOf("GET /files/a/b.txt HTTP/1.1\r\nHost: x\r\n\r\n").body === "rest=a/b.txt", "wildcard route");
check(statusOf("GET /next HTTP/1.1\r\nHost: x\r\n\r\n").body === "second", "NEXT falls through to the next route");
st = statusOf("GET /throw HTTP/1.1\r\nHost: x\r\n\r\n");
check(st.status === 500 && st.body === "Internal Server Error\n" && !st.closed, "handler error: 500, connection kept");
check(statusOf("GET /teapot HTTP/1.1\r\nHost: x\r\n\r\n").status === 418, "HttpError from a handler sets the status");
check(statusOf("GET /inject HTTP/1.1\r\nHost: x\r\n\r\n").status === 500, "CR/LF in a response header value is refused (500)");
var fallback = H.createServer(function(req, res) { res.statusCode = 201; return { ok: true, path: req.path }; }, { logger: function() {} });
if (typeof JSON !== "undefined") {
    sock = exchange(fallback, "GET /any HTTP/1.1\r\nHost: x\r\n\r\n");
    r = responses(sock)[0];
    check(r.status === 201 && r.body === "{\"ok\":true,\"path\":\"/any\"}" && r.headers["content-type"] === "application/json; charset=utf-8", "default handler returning an object sends JSON");
}

// --- static files -------------------------------------------------------------

function get(path, headers) {
    var s = exchange(server, "GET " + path + " HTTP/1.1\r\nHost: x\r\n" + (headers || "") + "\r\n");
    return responses(s)[0];
}
r = get("/static/app.js");
check(r.status === 200 && r.body === "var x = 1;" && r.headers["content-type"] === "text/javascript; charset=utf-8" && r.headers["cache-control"] === "public, max-age=60", "static file with MIME type and Cache-Control");
check(r.headers["last-modified"] === "Fri, 02 Jan 2026 03:04:05 GMT" && /^W\/"/.test(r.headers.etag) && r.headers["accept-ranges"] === "bytes", "Last-Modified, ETag, Accept-Ranges");
var etag = r.headers.etag;
check(get("/static/app.js", "If-None-Match: " + etag + "\r\n").status === 304, "If-None-Match: 304");
check(get("/static/app.js", "If-Modified-Since: Fri, 02 Jan 2026 03:04:05 GMT\r\n").status === 304, "If-Modified-Since: 304");
check(get("/static/app.js", "If-Modified-Since: Thu, 01 Jan 2026 00:00:00 GMT\r\n").status === 200, "older If-Modified-Since: 200");
r = get("/static/big.bin", "Range: bytes=2-5\r\n");
check(r.status === 206 && r.body === "2345" && r.headers["content-range"] === "bytes 2-5/10" && r.headers["content-length"] === "4", "Range: 206");
r = get("/static/big.bin", "Range: bytes=-3\r\n");
check(r.status === 206 && r.body === "789", "suffix Range");
r = get("/static/big.bin", "Range: bytes=7-\r\n");
check(r.status === 206 && r.body === "789", "open-ended Range");
r = get("/static/big.bin", "Range: bytes=20-30\r\n");
check(r.status === 416 && r.headers["content-range"] === "bytes */10", "unsatisfiable Range: 416");
check(get("/static/big.bin", "Range: bytes=0-1,4-5\r\n").status === 200, "multiple ranges: the whole file");
r = get("/static/");
check(r.status === 200 && r.body === "<h1>home</h1>", "index.html for the mount");
r = get("/static/sub");
check(r.status === 301 && r.headers.location === "/static/sub/", "directory without a slash: 301");
check(get("/static/sub/").body === "sub index", "index.htm in a sub folder");
check(get("/static").status === 301, "the mount itself: 301 to the slash");
check(get("/static/empty/").status === 404, "folder without an index: 404");
check(get("/static/missing.txt").status === 404, "missing file: 404");
check(get("/static/../secret.txt").status === 403, "../ is refused");
check(get("/static/%2e%2e/secret.txt").status === 403, "encoded ../ is refused");
check(get("/static/sub/%2e%2e/%2e%2e/secret.txt").status === 403, "nested encoded ../ is refused");
check(get("/static/..%5csecret.txt").status === 400, "encoded backslash is refused");
check(get("/static/app.js%00.txt").status === 400, "NUL is refused");
check(get("/static/con").status === 400 && get("/static/aux.txt").status === 400, "reserved device names are refused");
check(get("/static/app.js.").status === 400 && get("/static/app.js%20").status === 400, "trailing dot or space is refused");
check(get("/static/c:x").status === 400, "colon (drive or stream) is refused");
check(get("/static/.secret").status === 404, "dotfiles are not served");
check(get("/static/link.txt").status === 403 && get("/static/linkdir/x").status === 403, "links (reparse points) are refused");
sock = connect(server); sock.headRequests = { 0: true };
exchange(server, "HEAD /static/app.js HTTP/1.1\r\nHost: x\r\n\r\n", sock);
r = responses(sock)[0];
check(r.status === 200 && r.headers["content-length"] === "10" && sock.out.length === 1, "HEAD of a static file sends no file data");
st = statusOf("POST /static/app.js HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n");
check(st.status === 405, "POST to static: 405");
var sp = H.createServer(null, { fs: FS, logger: function() {} });
sp.serveStatic("/", "/www");
sp.post("/api", function() { return "posted"; });
r = responses(exchange(sp, "POST /api HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n"))[0];
check(r.status === 200 && r.body === "posted", "a POST route after a static mount at / is reached: " + r.status);
r = responses(exchange(sp, "GET //sub HTTP/1.1\r\nHost: x\r\n\r\n"))[0];
check(r.status === 301 && r.headers.location === "/sub/", "a directory redirect from //sub has one leading slash: " + r.headers.location);
var sv = H.createServer(function(req, res) { res.writeHead(200, "OK\r\nX-Injected: 1"); res.end("x"); }, { logger: function() {} });
r = responses(exchange(sv, "GET / HTTP/1.1\r\nHost: x\r\n\r\n"))[0];
check(r.status === 500 && !r.headers["x-injected"], "writeHead refuses CR/LF in the reason phrase: " + r.status);
sv = H.createServer(function(req, res) { res.status("200 OK\r\nX-Injected: 1").end("x"); }, { logger: function() {} });
r = responses(exchange(sv, "GET / HTTP/1.1\r\nHost: x\r\n\r\n"))[0];
check(r.status === 500 && !r.headers["x-injected"], "status() refuses a code that is not three digits: " + r.status);
sv = H.createServer(function(req, res) {
    res.setHeader("X-Keep", "1");
    try { res.writeHead(404, "Not\r\nFound"); } catch (e) {}
    try { res.writeHead(403, { "X-A": "1", "X-B": "a\r\nb" }); } catch (e) {}
    res.end("fallback");
}, { logger: function() {} });
r = responses(exchange(sv, "GET / HTTP/1.1\r\nHost: x\r\n\r\n"))[0];
check(r.status === 200 && r.body === "fallback" && r.headers["x-keep"] === "1" && !r.headers["x-a"], "a writeHead() that throws changes nothing: " + r.status);
sv = H.createServer(function(req, res) { res.writeHead(201, undefined, { "X-Set": "1" }); res.end("x"); }, { logger: function() {} });
r = responses(exchange(sv, "GET / HTTP/1.1\r\nHost: x\r\n\r\n"))[0];
check(r.status === 201 && r.headers["x-set"] === "1", "writeHead(code, undefined, headers) sets the headers");
sv = H.createServer(function(req, res) { res.statusCode = "200 OK\r\nX-Injected: 1"; res.end("x"); }, { logger: function() {} });
r = responses(exchange(sv, "GET / HTTP/1.1\r\nHost: x\r\n\r\n"))[0];
check(r.status === 500 && !r.headers["x-injected"], "a statusCode field that is not three digits is sent as 500: " + r.status);
sv = H.createServer(function(req, res) { res.statusMessage = "OK\u0000X"; res.end("x"); }, { logger: function() {} });
r = responses(exchange(sv, "GET / HTTP/1.1\r\nHost: x\r\n\r\n"))[0];
check(r.status === 200 && r.reason === "OK", "a statusMessage field with a control character is not sent: " + r.reason);
r = responses(exchange(sp, "OPTIONS /x HTTP/1.1\r\nHost: x\r\n\r\n"))[0];
check(r.status === 204 && /GET/.test(r.headers.allow) && /HEAD/.test(r.headers.allow), "OPTIONS on a static mount lists GET and HEAD: " + r.headers.allow);
var sf = H.createServer(function(req, res) { return res.sendFile("/www/sub/data.json"); }, { fs: FS, logger: function() {} });
r = responses(exchange(sf, "GET /x HTTP/1.1\r\nHost: x\r\n\r\n"))[0];
check(r.status === 200 && r.body === "{\"a\":1}" && r.headers["content-type"] === "application/json; charset=utf-8", "res.sendFile");

// --- connections: timeouts, limits, close ---------------------------------------
var sb = makeServer({ maxHeaderBytes: 64, maxBodyBytes: 64 });
sock = connect(sb);
sock.connection.onData("GET /hello/a HTTP/1.1\r\nHost: x\r\n\r\n");   // its response is not drained
var junk = ""; for (k = 0; k < 30; k++) junk += "0123456789";
sock.connection.onData(junk);
check(sock.connection.closed, "more than two full requests sent while a response is sent: closed");
sock = connect(sb);
sock.connection.onData("GET /hello/a HTTP/1.1\r\nHost: x\r\n\r\n" + junk);   // one batch: a request and too much after it
check(sock.connection.closed, "too much after a request in the same batch: closed");
sock = connect(sb);
sock.connection.onData("GET /hello/a HTTP/1.1\r\nHost: x\r\n\r\n");
sock.connection.onData("GET /hello/b HTTP/1.1\r\nHost: x\r\n\r\n");   // a pipelined request within the limits
while (sock.connection.sending) sock.connection.onDrain();
check(!sock.connection.closed && responses(sock).length === 2, "a pipelined request sent while a response is sent is answered");


var ts = makeServer({ headerTimeout: 1000, keepAliveTimeout: 500, bodyTimeout: 1000 });
sock = connect(ts);
sock.connection.onData("GET /hello/slow HTTP/1.1\r\nHo");
sock.connection.headStarted -= 2000;
ts.tick();
while (sock.connection.sending) sock.connection.onDrain();
r = responses(sock)[0];
check(r && r.status === 408 && sock.closed, "incomplete head after headerTimeout: 408 and close");

sock = connect(ts);
sock.connection.onData("GET /hello/a HTTP/1.1\r\nHost: x\r\n\r\nGET /hello/b HTTP/1.1\r\nHo");
while (sock.connection.sending) sock.connection.onDrain();
ts.tick();   // starts the header timer of the partial second head
check(sock.connection.headStarted > 0, "a partial head after a pipelined request starts the header timer");
sock.connection.headStarted -= 2000;
ts.tick();
while (sock.connection.sending) sock.connection.onDrain();
r = responses(sock);
check(r.length === 2 && r[0].status === 200 && r[1].status === 408 && sock.closed, "a partial head after a pipelined request: 408 after headerTimeout");

sock = connect(ts);
sock.connection.onData("POST /echo HTTP/1.1\r\nHost: x\r\nContent-Length: 10\r\n\r\nabc");
sock.connection.parser.lastBodyAt -= 2000;
ts.tick();
while (sock.connection.sending) sock.connection.onDrain();
r = responses(sock)[0];
check(r && r.status === 408 && sock.closed, "stalled body after bodyTimeout: 408 and close");

sock = exchange(ts, "GET /hello/k HTTP/1.1\r\nHost: x\r\n\r\n");
sock.connection.idleSince -= 1000;
ts.tick();
check(sock.closed && responses(sock).length === 1, "idle keep-alive connection is closed after keepAliveTimeout");

sock = connect(ts);
sock.connection.idleSince -= 500;
ts.tick();
check(!sock.closed, "a new connection waits headerTimeout, not keepAliveTimeout");

var ls = makeServer({ maxConnections: 2 });
connect(ls); connect(ls);
sock = connect(ls);
while (sock.connection.sending) sock.connection.onDrain();
r = responses(sock)[0];
check(r && r.status === 503 && sock.closed && ls.connections.length === 2, "over maxConnections: 503 and close");

var mr = makeServer({ maxRequestsPerConnection: 2 });
sock = connect(mr);
exchange(mr, "GET /hello/1 HTTP/1.1\r\nHost: x\r\n\r\n", sock);
exchange(mr, "GET /hello/2 HTTP/1.1\r\nHost: x\r\n\r\n", sock);
list = responses(sock);
check(list[0].headers.connection === "keep-alive" && list[1].headers.connection === "close" && sock.closed, "maxRequestsPerConnection");

var cs = makeServer();
var idle = exchange(cs, "GET /hello/idle HTTP/1.1\r\nHost: x\r\n\r\n");
var busy = connect(cs);
busy.connection.onData("POST /echo HTTP/1.1\r\nHost: x\r\nContent-Length: 4\r\n\r\nab");
var closer = exchange(cs, "GET /close-me HTTP/1.1\r\nHost: x\r\n\r\n");
check(responses(closer)[0].headers.connection === "close" && closer.closed, "close(): the response that called it closes its connection");
check(idle.closed && !busy.closed && cs.closing, "close(): idle connections closed, busy ones kept");
busy.connection.onData("cd");
while (busy.connection.sending) busy.connection.onDrain();
r = responses(busy)[0];
check(r.body === "abcd" && r.headers.connection === "close" && busy.closed && cs.connections.length === 0, "close(): a busy connection finishes its response, then closes");
sock = connect(cs);
while (sock.connection.sending) sock.connection.onDrain();
check(responses(sock)[0].status === 503, "after close(): new connections get 503");
var cs2 = makeServer({ keepAliveTimeout: 500 });
sock = exchange(cs2, "GET /hello/a HTTP/1.1\r\nHost: x\r\n\r\n");
sock.connection.idleSince -= 1000;   // the next request comes after keepAliveTimeout would have run out
exchange(cs2, "GET /close-me HTTP/1.1\r\nHost: x\r\n\r\n", sock);
list = responses(sock);
check(list.length === 2 && list[1].body === "bye" && sock.closed, "close() from a handler long after the last request still sends its response: " + list.length);
var es = makeServer({ keepAliveTimeout: 500 });
es.addEventListener("error", function() { throw new Error("listener fails"); });
sock = connect(es);
try { sock.connection.onData("GET /throw HTTP/1.1\r\nHost: x\r\n\r\n"); } catch (e) {}
sock.connection.idleSince -= 1000;
es.tick();
check(!sock.connection.handling && sock.closed, "a connection whose error listener threw is not left handling, and times out");
var rs = H.createServer(function(req, res) { res.writeHead(200, "Working"); throw new Error("expected by the test"); }, { logger: function() {} });
sock = exchange(rs, "GET / HTTP/1.1\r\nHost: x\r\n\r\n");
var statusLine = String(sock.out[0]).split("\r\n")[0];
check(statusLine === "HTTP/1.1 500 Internal Server Error", "error() drops the reason a failed handler set: " + statusLine);

// --- StdEvent (lib/std.js) ----------------------------------------------------

check(typeof server.addEventListener === "function" && typeof server.dispatchEvent === "function" && typeof server.removeEventListener === "function", "Server is a STD.EventTarget");

var evServer = makeServer();
var evFake = { listen: function() {}, stopListening: function() {}, poll: function() {} };
evServer.transport = evFake;
var evLog = [];
evServer.addEventListener("listening", function(e) { evLog.push("listening:" + e.port + ":" + e.host); evLog.push("target:" + (e.target === evServer ? "server" : "other")); });
evServer.listen(8080, "127.0.0.1");
check(evLog[0] === "listening:8080:127.0.0.1" && evLog[1] === "target:server", "listening event: port, host, target");

var evConnLog = [];
var evReqLog = [];
evServer.addEventListener("connection", function(e) { evConnLog.push(e.connection && e.socket && e.connection.socket === e.socket && e.target === evServer ? "ok" : "bad"); });
evServer.addEventListener("request", function(e) { evReqLog.push(e.request.method + " " + e.request.path + " " + (e.response && e.connection ? "ok" : "bad")); });
sock = exchange(evServer, "GET /hello/world HTTP/1.1\r\nHost: x\r\n\r\n");
check(evConnLog.join(",") === "ok", "connection event has connection and socket");
check(evReqLog.join(",") === "GET /hello/world ok" && responses(sock)[0].body === "hi world", "request event has request and response; routing still runs");

// preventDefault() on request skips routing
var evSkip = makeServer();
evSkip.addEventListener("request", function(e) {
    if (e.request.path === "/custom") { e.response.end("from-event"); e.preventDefault(); }
});
sock = exchange(evSkip, "GET /custom HTTP/1.1\r\nHost: x\r\n\r\n");
check(responses(sock)[0].body === "from-event", "request preventDefault(): the listener answers, routing is skipped");
sock = exchange(evSkip, "GET /hello/x HTTP/1.1\r\nHost: x\r\n\r\n");
check(responses(sock)[0].body === "hi x", "request without preventDefault(): the route still runs");

// preventDefault() on connection closes it before a request is read
var evReject = makeServer();
evReject.addEventListener("connection", function(e) { e.preventDefault(); });
sock = connect(evReject);
check(sock.closed && evReject.connections.length === 0, "connection preventDefault(): the new connection is closed");

// continue + preventDefault()
var evCont = makeServer();
var contSeen = 0, contReq = null;
evCont.addEventListener("continue", function(e) { contSeen++; contReq = e.request; });
sock = connect(evCont);
sock.connection.onData("POST /echo HTTP/1.1\r\nHost: x\r\nContent-Length: 3\r\nExpect: 100-continue\r\n\r\n");
list = responses(sock);
check(contSeen === 1 && contReq && contReq.method === "POST" && contReq.path === "/echo" && list[0] && list[0].status === 100, "continue event before the automatic 100 response");
sock.connection.onData("abc");
while (sock.connection.sending) sock.connection.onDrain();
check(responses(sock)[1].body === "abc", "body after 100-continue is answered");

var evNo100 = makeServer();
evNo100.addEventListener("continue", function(e) { e.preventDefault(); });
sock = connect(evNo100);
sock.connection.onData("POST /echo HTTP/1.1\r\nHost: x\r\nContent-Length: 3\r\nExpect: 100-continue\r\n\r\n");
check(responses(sock).length === 0, "continue preventDefault(): no automatic 100 response");
sock.connection.onData("abc");
while (sock.connection.sending) sock.connection.onDrain();
check(responses(sock)[0].body === "abc", "continue preventDefault(): the body is still accepted");

// error event on a thrown handler
var evErr = makeServer();
var errSeen = [];
evErr.addEventListener("error", function(e) { errSeen.push(e.message + " " + (e.request && e.request.path) + " " + (e.error && e.error.message)); });
sock = exchange(evErr, "GET /throw HTTP/1.1\r\nHost: x\r\n\r\n");
check(responses(sock)[0].status === 500 && errSeen.length === 1 && /boom/.test(errSeen[0]) && /\/throw/.test(errSeen[0]), "error event when a handler throws: " + errSeen[0]);

// close event: once, after close() and no connections left
var evClose = makeServer();
var closeCount = 0;
evClose.addEventListener("close", function(e) { closeCount++; check(e.target === evClose, "close event target is the server"); });
evClose.close();
check(closeCount === 1, "close event when close() has no connections");
evClose.close();
check(closeCount === 1, "close event is not dispatched again");

var evBusy = makeServer();
var busyClosed = 0;
evBusy.addEventListener("close", function() { busyClosed++; });
var evBusySock = connect(evBusy);
evBusySock.connection.onData("POST /echo HTTP/1.1\r\nHost: x\r\nContent-Length: 4\r\n\r\nab");
evBusy.close();
check(busyClosed === 0 && !evBusySock.closed, "close event waits while a connection is still handling a request");
evBusySock.connection.onData("cd");
while (evBusySock.connection.sending) evBusySock.connection.onDrain();
check(busyClosed === 1 && evBusySock.closed, "close event after the last connection finishes");

// per-connection data, drain, close
var evC = makeServer();
sock = connect(evC);
var connEv = [];
sock.connection.addEventListener("data", function(e) { connEv.push("data:" + e.bytes.length); });
sock.connection.addEventListener("drain", function() { connEv.push("drain"); });
sock.connection.addEventListener("close", function() { connEv.push("close"); });
exchange(evC, "GET /hello/z HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n", sock);
check(connEv[0] === "data:53" && connEv[1] === "drain" && connEv[2] === "close", "connection events: data, drain, close: " + connEv.join(","));

// removeEventListener (compared by toString, as in STD.EventTarget)
var evRm = makeServer();
var rmCount = 0;
function onReq(e) { rmCount++; }
evRm.addEventListener("request", onReq);
exchange(evRm, "GET /hello/a HTTP/1.1\r\nHost: x\r\n\r\n");
evRm.removeEventListener("request", onReq);
exchange(evRm, "GET /hello/b HTTP/1.1\r\nHost: x\r\n\r\n");
check(rmCount === 1, "removeEventListener() stops the handler");

// --- legacy API ---------------------------------------------------------------

var legacy = H.CreateServer(function(req, res) { res.end("legacy"); });
check(legacy === H && H._default instanceof H.Server, "CreateServer() returns the module, as before");
var threw = false; try { H.CreateServer("x"); } catch (e) { threw = e instanceof TypeError; }
check(threw, "CreateServer() without a function throws a TypeError");

print(passed + " passed, " + failed + " failed");
if (IS_NODE) process.exitCode = failed ? 1 : 0; else WScript.Quit(failed ? 1 : 0);
