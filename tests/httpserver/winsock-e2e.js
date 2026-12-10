// winsock-e2e.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// End-to-end test of lib/httpserver.js with its default MSWinsock transport, on Node.js,
// against real TCP clients (curl and raw sockets).
//
// MSWinsock, WelsonJS.ManagedObject, ADODB.Stream and Scripting.FileSystemObject do not
// exist here (or in Wine), so this file provides stand-ins that follow their COM
// behaviour closely enough for the server code to run unchanged:
//   - CreateObject.make(progId, prefix) is WScript.CreateObject: events go to global
//     functions named prefix + event (ConnectionRequest, DataArrival, SendComplete, Close, Error);
//   - GetData(data, vbArray + vbByte) fills its first argument only when it is passed by
//     reference: a plain JScript variable stays unchanged, as with the real control. The
//     server reads it through lib/managedobject.js -> ManagedObject.Wrap/ByRef (#429);
//   - byte arrays are SAFEARRAY stand-ins read with VBArray(...).toArray();
//   - ADODB.Stream converts text with the windows-1252 table of the WHATWG Encoding standard.
// Usage: node tests/httpserver/winsock-e2e.js   (needs curl)

"use strict";
var fs = require("fs");
var path = require("path");
var net = require("net");
var os = require("os");
var crypto = require("crypto");
var childProcess = require("child_process");

var repo = path.join(__dirname, "..", "..");
var tmp = fs.mkdtempSync(path.join(os.tmpdir(), "welsonjs-httpd-"));
var www = path.join(tmp, "www");

// --- COM stand-ins -------------------------------------------------------------

function SafeArray(buf) { this.buf = Buffer.from(buf); }
global.VBArray = function(sa) {
    if (!(sa instanceof SafeArray)) throw new TypeError("VBArray expects a SAFEARRAY");
    this.toArray = function() { return Array.prototype.slice.call(sa.buf); };
};

function ByRefArgument(v) { this.Value = v === undefined ? null : v; }
var wrapCalls = 0, byRefReads = 0;
var managed = {
    ByRef: function(v) { return new ByRefArgument(v); },
    IsByRef: function(v) { return v instanceof ByRefArgument; },
    Wrap: function(target) {
        if (!(target instanceof FakeWinsock)) throw new Error("Only COM objects can be wrapped");
        wrapCalls++;
        return {
            Target: target,
            // IDispatch::Invoke with VT_BYREF for ByRefArgument entries
            CallWithArray: function(name, args) { return target[name].apply(target, args); },
            Get: function(n) { return target[n]; },
            Set: function(n, v) { target[n] = v; }
        };
    }
};

var DECODE_1252 = new TextDecoder("windows-1252");
var ENCODE_1252 = {};
for (var b = 0; b < 256; b++) ENCODE_1252[DECODE_1252.decode(Uint8Array.of(b))] = b;

function toLinuxPath(p) {
    var m = /^C:\\(.*)$/i.exec(String(p));
    if (!m) throw new Error("not a C:\\ path: " + p);
    return path.join(tmp, m[1].replace(/\\/g, "/"));
}

function FakeAdodbStream() { this.Type = 1; this.Charset = "unicode"; this.Position = 0; this.data = Buffer.alloc(0); this.open = false; }
FakeAdodbStream.prototype.Open = function() { this.open = true; };
FakeAdodbStream.prototype.Close = function() { this.open = false; };
FakeAdodbStream.prototype.WriteText = function(text) {
    if (this.Type !== 2 || this.Charset !== "windows-1252") throw new Error("this stand-in only writes windows-1252 text");
    var out = Buffer.alloc(text.length);
    for (var i = 0; i < text.length; i++) {
        var v = ENCODE_1252[text.charAt(i)];
        if (v === undefined) throw new Error("not in windows-1252: U+" + text.charCodeAt(i).toString(16));
        out[i] = v;
    }
    this.data = Buffer.concat([this.data, out]);
};
FakeAdodbStream.prototype.LoadFromFile = function(p) { this.data = fs.readFileSync(toLinuxPath(p)); this.Position = 0; };
Object.defineProperty(FakeAdodbStream.prototype, "Size", { get: function() { return this.data.length; } });
FakeAdodbStream.prototype.Read = function(n) {
    if (this.Type !== 1) throw new Error("Read needs adTypeBinary");
    var end = n === undefined ? this.data.length : Math.min(this.data.length, this.Position + n);
    var sa = new SafeArray(this.data.subarray(this.Position, end));
    this.Position = end;
    return sa;
};

function fsItem(p) {
    var lp = toLinuxPath(p), st = fs.statSync(lp), lst = fs.lstatSync(lp);
    return { Size: st.size, DateLastModified: new Date(st.mtimeMs), Attributes: (st.isDirectory() ? 16 : 32) | (lst.isSymbolicLink() ? 1024 : 0) };
}
var fakeFso = {
    GetAbsolutePathName: function(p) { return path.win32.normalize(p).replace(/\\$/, ""); },
    FileExists: function(p) { try { return fs.statSync(toLinuxPath(p)).isFile(); } catch (e) { return false; } },
    FolderExists: function(p) { try { return fs.statSync(toLinuxPath(p)).isDirectory(); } catch (e) { return false; } },
    GetFile: fsItem,
    GetFolder: fsItem
};

var nextRequestId = 0, pending = {}, liveSockets = 0;
function FakeWinsock(prefix) {
    this.prefix = prefix || "";
    this.LocalPort = 0;
    this.State = 0;
    this.BytesReceived = 0;
    this.RemoteHostIP = "";
    this.RemotePort = 0;
    this.inbox = [];
    this.socket = null;
    this.server = null;
}
FakeWinsock.prototype.fire = function(name) {
    var fn = global[this.prefix + name], args = Array.prototype.slice.call(arguments, 1);
    if (typeof fn === "function") setImmediate(function() { fn.apply(null, args); });
};
FakeWinsock.prototype.Bind = function(port, host) { this.LocalPort = port; this.host = host; };
FakeWinsock.prototype.Listen = function() {
    var self = this;
    this.server = net.createServer(function(s) {
        var id = ++nextRequestId;
        pending[id] = s;
        s.pause();
        self.fire("ConnectionRequest", id);
    });
    this.server.listen(this.LocalPort, this.host || "0.0.0.0");
    this.State = 2;
};
FakeWinsock.prototype.Accept = function(id) {
    var self = this, s = pending[id];
    if (!s) throw new Error("Invalid requestID");
    delete pending[id];
    this.socket = s;
    this.State = 7;
    this.RemoteHostIP = s.remoteAddress.replace(/^::ffff:/, "");
    this.RemotePort = s.remotePort;
    liveSockets++;
    s.on("data", function(d) { self.inbox.push(d); self.BytesReceived += d.length; self.fire("DataArrival", d.length); });
    s.on("end", function() { if (self.State === 7) { self.State = 8; self.fire("Close"); } });
    s.on("error", function(e) { self.fire("Error", 10054, e.message); });
    s.on("close", function() { liveSockets--; });
    s.resume();
};
// GetData(ByRef data, [type], [maxLen])
FakeWinsock.prototype.GetData = function(data, type) {
    if (type !== 8209) throw new Error("this stand-in only returns vbArray + vbByte");
    var all = Buffer.concat(this.inbox);
    this.inbox = [];
    this.BytesReceived = 0;
    if (data instanceof ByRefArgument) { data.Value = new SafeArray(all); byRefReads++; }
    // a plain JScript argument is passed by value: the caller never sees the data
};
FakeWinsock.prototype.SendData = function(data) {
    if (!(data instanceof SafeArray)) throw new Error("SendData expects a byte array here");
    if (this.State !== 7) throw new Error("Wrong protocol or connection state");
    var self = this;
    this.socket.write(data.buf, function() { self.fire("SendComplete"); });
};
FakeWinsock.prototype.Close = function() {
    if (this.server) { this.server.close(); this.server = null; }
    if (this.socket) { this.socket.end(); this.socket = null; }
    this.State = 0;
};

global.CreateObject = function(progId) {
    if (progId === "ADODB.Stream") return new FakeAdodbStream();
    if (progId === "Scripting.FileSystemObject") return fakeFso;
    throw new Error("no stand-in for " + progId);
};
global.CreateObject.make = function(progId, prefix) {
    if (/^MSWinsock\.Winsock/.test(progId)) return new FakeWinsock(prefix);
    return global.CreateObject(progId);
};
global.CreateObject.managed = managed;

// the WelsonJS module loader, as in app.js
var cache = {};
function load(name) {
    if (cache[name]) return cache[name];
    var file = path.join(repo, name + ".js");
    var module = { exports: {} };
    var f = new Function("global", "exports", "require", "module", "\"use strict\";\n" + fs.readFileSync(file, "utf8") + "\nreturn module.exports;");
    cache[name] = f(global, module.exports, load, module);
    return cache[name];
}

// --- the server ----------------------------------------------------------------

fs.mkdirSync(path.join(www, "sub"), { recursive: true });
var bigFile = crypto.randomBytes(500 * 1024 + 7);
fs.writeFileSync(path.join(www, "big.bin"), bigFile);
fs.writeFileSync(path.join(www, "index.html"), "<h1>WelsonJS</h1>");
fs.writeFileSync(path.join(www, "sub", "a.txt"), "\uD55C\uAD6D\uC5B4 text");
fs.writeFileSync(path.join(tmp, "secret.txt"), "outside");
// Creating a symbolic link needs a privilege on Windows (Developer Mode or an
// elevated prompt); without it the symbolic link case is skipped.
var haveSymlink = true;
try {
    fs.symlinkSync(path.join(tmp, "secret.txt"), path.join(www, "escape.txt"));
} catch (e) {
    if (e.code !== "EPERM" && e.code !== "EACCES") throw e;
    haveSymlink = false;
    console.log("skip a symbolic link to a file outside the root: " + e.code);
}

var HTTPServer = load("lib/httpserver");
var logs = [];
var server = HTTPServer.createServer({ headerTimeout: 800, keepAliveTimeout: 3000, logger: function(l, m) { logs.push(l + " " + m); } });
server.get("/hello/:name", function(req, res) { res.json({ hello: req.params.name, from: req.remoteAddress }); });
server.post("/echo", function(req, res) { res.setHeader("Content-Type", "application/octet-stream"); res.end(HTTPServer.Bytes(req.body)); });
server.post("/sha256", function(req) {
    var h = crypto.createHash("sha256"); h.update(Buffer.from(req.body, "latin1")); return h.digest("hex") + " " + req.body.length;
});
server.post("/text", function(req) { return "got: " + req.text(); });
server.get("/shutdown", function() { server.close(); return "bye"; });
server.serveStatic("/static", "C:\\www");

var ev = { listening: 0, connection: 0, request: 0, continue: 0, close: 0, error: 0, connectionrequest: 0, dataarrival: 0, sendcomplete: 0 };
server.addEventListener("listening", function(e) { ev.listening++; ev.port = e.port; ev.host = e.host; });
server.addEventListener("connection", function(e) {
    ev.connection++;
    if (e.socket && e.socket.addEventListener) {
        e.socket.addEventListener("dataarrival", function() { ev.dataarrival++; });
        e.socket.addEventListener("sendcomplete", function() { ev.sendcomplete++; });
    }
});
server.addEventListener("request", function(e) { ev.request++; ev.lastPath = e.request && e.request.path; });
server.addEventListener("continue", function() { ev.continue++; });
server.addEventListener("error", function() { ev.error++; });
server.addEventListener("close", function() { ev.close++; });

var PORT = 18080 + Math.floor(Math.random() * 1000);
server.listen(PORT, "127.0.0.1");
if (server.transport && server.transport.addEventListener) {
    server.transport.addEventListener("connectionrequest", function() { ev.connectionrequest++; });
}
var ticker = setInterval(function() { server.tick(); }, 10);
var base = "http://127.0.0.1:" + PORT;

// --- checks --------------------------------------------------------------------

var passed = 0, failed = 0;
function check(ok, name) { if (ok) passed++; else { failed++; console.log("FAIL " + name); } }

function curl(args, input) {
    return new Promise(function(resolve) {
        var p = childProcess.spawn("curl", ["-sS", "--max-time", "20"].concat(args));
        var out = [], err = [];
        p.stdout.on("data", function(d) { out.push(d); });
        p.stderr.on("data", function(d) { err.push(d); });
        p.on("close", function(code) { resolve({ code: code, out: Buffer.concat(out), err: Buffer.concat(err).toString() }); });
        if (input) p.stdin.end(input); else p.stdin.end();
    });
}

function raw(data, waitMs) {
    return new Promise(function(resolve) {
        var s = net.connect(PORT, "127.0.0.1"), chunks = [], done = false;
        function finish(closed) { if (done) return; done = true; s.destroy(); resolve({ data: Buffer.concat(chunks).toString("latin1"), closed: closed }); }
        s.on("data", function(d) { chunks.push(d); });
        s.on("end", function() { finish(true); });
        s.on("error", function() { finish(true); });
        s.write(data);
        setTimeout(function() { finish(false); }, waitMs || 1500);
    });
}

function sha(b) { return crypto.createHash("sha256").update(b).digest("hex"); }

function waitForPort() {
    return new Promise(function(resolve, reject) {
        var tries = 0;
        (function attempt() {
            var s = net.connect(PORT, "127.0.0.1");
            s.on("connect", function() { s.destroy(); resolve(); });
            s.on("error", function() { if (++tries > 100) reject(new Error("the server did not listen")); else setTimeout(attempt, 20); });
        })();
    });
}

async function main() {
    var r, body;
    await waitForPort();   // the stand-in listener binds asynchronously
    await new Promise(function(res) { setTimeout(res, 100); });

    r = await curl(["-i", base + "/hello/%EC%84%B8%EA%B3%84"]);
    var text = r.out.toString("utf8");
    check(/^HTTP\/1\.1 200 OK\r\n/.test(text) && text.indexOf("{\"hello\":\"\uC138\uACC4\",\"from\":\"127.0.0.1\"}") > 0, "GET JSON with a UTF-8 route param: " + text.slice(-80));
    check(wrapCalls > 0 && byRefReads > 0, "the request was read through ManagedObject.Wrap + ByRef GetData (#429): wraps=" + wrapCalls + " reads=" + byRefReads);

    var upload = crypto.randomBytes(300 * 1024 + 3);
    var upFile = path.join(tmp, "upload.bin");
    fs.writeFileSync(upFile, upload);
    r = await curl(["--data-binary", "@" + upFile, "-H", "Content-Type: application/octet-stream", base + "/echo"]);
    check(r.code === 0 && r.out.length === upload.length && sha(r.out) === sha(upload), "300 KiB binary POST echoed byte for byte (" + r.out.length + ")");

    r = await curl(["--data-binary", "@" + upFile, "-H", "Transfer-Encoding: chunked", base + "/sha256"]);
    check(r.out.toString() === sha(upload) + " " + upload.length, "chunked upload: " + r.out.toString());

    r = await curl(["-v", "--data-binary", "@" + upFile, "-H", "Expect: 100-continue", base + "/sha256"]);
    check(/HTTP\/1\.1 100 Continue/.test(r.err) && r.out.toString() === sha(upload) + " " + upload.length, "Expect: 100-continue");

    var utf = Buffer.from("\uD55C\uAD6D\uC5B4 \uD83D\uDE00", "utf8");
    r = await curl(["--data-binary", "@-", base + "/text"], utf);
    check(r.out.toString("utf8") === "got: \uD55C\uAD6D\uC5B4 \uD83D\uDE00", "UTF-8 text body: " + r.out.toString("utf8"));

    r = await curl(["-v", base + "/hello/a", base + "/hello/b"]);
    check(/Re-?using existing/i.test(r.err) && r.out.toString().split("hello").length === 3, "keep-alive: curl reuses the connection");

    r = await curl(["-I", base + "/static/big.bin"]);
    check(/Content-Length: 512007/.test(r.out.toString()) && /Content-Type: application\/octet-stream/.test(r.out.toString()), "HEAD of a static file");

    r = await curl([base + "/static/big.bin"]);
    check(r.out.length === bigFile.length && sha(r.out) === sha(bigFile), "500 KiB static file downloaded byte for byte (" + r.out.length + ")");

    r = await curl(["-r", "1000-1999", base + "/static/big.bin", "-w", "%{http_code}", "-o", path.join(tmp, "range.bin")]);
    check(r.out.toString() === "206" && sha(fs.readFileSync(path.join(tmp, "range.bin"))) === sha(bigFile.subarray(1000, 2000)), "Range request: 206 and the right bytes");

    r = await curl(["-i", base + "/static/"]);
    var etag = /ETag: (.*)\r\n/.exec(r.out.toString());
    check(/<h1>WelsonJS<\/h1>$/.test(r.out.toString()) && etag, "index.html with an ETag");
    r = await curl(["-o", "/dev/null", "-w", "%{http_code}", "-H", "If-None-Match: " + (etag && etag[1]), base + "/static/"]);
    check(r.out.toString() === "304", "If-None-Match: 304");

    r = await curl([base + "/static/sub/a.txt", "-D", "-"]);
    check(/Content-Type: text\/plain; charset=utf-8/.test(r.out.toString("utf8")) && /\uD55C\uAD6D\uC5B4 text$/.test(r.out.toString("utf8")), "text file with charset");

    async function code(args) { var x = await curl(["-o", "/dev/null", "-w", "%{http_code}"].concat(args)); return x.out.toString(); }
    check(await code(["--path-as-is", base + "/static/../secret.txt"]) === "403", "../ outside the root: 403");
    var enc = await code(["--path-as-is", base + "/static/%2e%2e/secret.txt"]);
    check(enc === "403", "encoded ../: 403 (" + enc + ")");
    if (haveSymlink) check(await code([base + "/static/escape.txt"]) === "403", "a symbolic link to a file outside the root: 403");
    check(await code([base + "/static/nothing"]) === "404", "missing static file: 404");
    check(await code(["-X", "DELETE", base + "/hello/x"]) === "405", "wrong method: 405");

    r = await raw("GET /hello/p1 HTTP/1.1\r\nHost: x\r\n\r\nGET /hello/p2 HTTP/1.1\r\nHost: x\r\n\r\nGET /hello/p3 HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n", 3000);
    var order = r.data.match(/"hello":"p\d"/g) || [];
    check(order.join(",") === "\"hello\":\"p1\",\"hello\":\"p2\",\"hello\":\"p3\"" && r.closed, "pipelined requests answered in order, then closed: " + order.join(","));

    r = await raw("POST /echo HTTP/1.1\r\nHost: x\r\nContent-Length: 5\r\nTransfer-Encoding: chunked\r\n\r\n", 2000);
    check(/^HTTP\/1\.1 400 /.test(r.data) && r.closed, "request smuggling shape (CL + TE): 400 and close");

    r = await raw("GET /hello/slow HTTP/1.1\r\nHo", 2500);
    check(/^HTTP\/1\.1 408 /.test(r.data) && r.closed, "slow request head: 408 after headerTimeout, closed");

    var jobs = [];
    for (var i = 0; i < 25; i++) {
        (function(i) {
            var payload = Buffer.from("client-" + i + "-" + crypto.randomBytes(2000).toString("hex"));
            jobs.push(curl(["--data-binary", "@-", base + "/echo"], payload).then(function(x) { return x.out.equals(payload); }));
        })(i);
    }
    var results = await Promise.all(jobs);
    check(results.every(Boolean), "25 concurrent clients each get their own body back: " + results.filter(Boolean).length + "/25");

    var s = net.connect(PORT, "127.0.0.1");
    await new Promise(function(res) { s.on("connect", res); });
    s.write("POST /echo HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\nabc");
    await new Promise(function(res) { setTimeout(res, 100); });
    s.destroy();
    await new Promise(function(res) { setTimeout(res, 300); });
    check(server.connections.length === 0, "a client that disconnects mid-request is cleaned up (open: " + server.connections.length + ")");

    r = await curl([base + "/shutdown"]);
    check(r.out.toString() === "bye", "/shutdown answered");
    await new Promise(function(res) { setTimeout(res, 200); });
    r = await curl(["-o", "/dev/null", "-w", "%{http_code}", base + "/hello/after"]);
    check(r.code !== 0 && r.out.toString() === "000" && !server.listening && server.connections.length === 0, "after close(): the port is closed and no connection is left");
    check(logs.filter(function(l) { return /^error/.test(l); }).length === 0, "no errors logged: " + logs.filter(function(l) { return /^error/.test(l); }).join(" | "));

    check(ev.listening === 1 && ev.port === PORT && ev.host === "127.0.0.1", "StdEvent listening: once, with port and host");
    check(ev.connection > 0 && ev.request > 0 && ev.connectionrequest > 0, "StdEvent connection, request and Winsock connectionrequest: " + ev.connection + "/" + ev.request + "/" + ev.connectionrequest);
    check(ev.continue >= 1, "StdEvent continue (100-continue): " + ev.continue);
    check(ev.dataarrival > 0 && ev.sendcomplete > 0, "StdEvent Winsock dataarrival and sendcomplete: " + ev.dataarrival + "/" + ev.sendcomplete);
    check(ev.error === 0, "StdEvent error: none");
    check(ev.close === 1, "StdEvent close: once after shutdown");

    clearInterval(ticker);
    console.log(passed + " passed, " + failed + " failed");
    fs.rmSync(tmp, { recursive: true, force: true });
    process.exit(failed ? 1 : 0);
}

main().catch(function(e) { console.log("FAIL unexpected: " + (e && e.stack || e)); process.exit(1); });
