// remotecontrol-tests.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Tests of lib/remotecontrol.js: login, lockout, sessions, frames, input mapping and
// clipboard, through lib/httpserver.js with an in-memory socket and a fake agent (no
// screen capture, no input is sent). ES3, so it runs on Node.js and under cscript:
//   node tests/remotecontrol/remotecontrol-tests.js
//   cscript //nologo tests\remotecontrol\remotecontrol-tests.js
// The real agent (app/assets/ps1/remotecontrol-agent.ps1) is not exercised here.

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

// host objects used by lib/remotecontrol.js
var popupAnswer = 6, popups = 0, logs = [];
GLOBAL.CreateObject = function(progId) {
    if (progId === "Scripting.FileSystemObject") return { GetAbsolutePathName: function(p) { return "/abs/" + p; } };
    if (progId === "WScript.Shell") return { Popup: function() { popups++; return popupAnswer; } };
    throw new Error("unexpected CreateObject(" + progId + ")");
};
var fakeConsole = {
    log: function(s) { logs.push(String(s)); }, info: function() {}, warn: function() {},
    error: function(s) { logs.push("ERROR " + s); }
};
if (IS_NODE) GLOBAL.console = fakeConsole; else console = fakeConsole;

// WSH JScript has no JSON (app.js loads json2.js); a small test-only stand-in.
if (typeof JSON === "undefined") {
    JSON = {
        parse: function(s) {
            if (!/^[\],:{}\s]*$/.test(String(s).replace(/\\["\\\/bfnrtu]/g, "@")
                .replace(/"[^"\\\n\r]*"|true|false|null|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?/g, "]")
                .replace(/(?:^|:|,)(?:\s*\[)+/g, ""))) throw new SyntaxError("JSON.parse");
            return eval("(" + s + ")");
        },
        stringify: function(v) {
            var t = typeof v, out = [], k;
            if (v === null || t === "undefined") return "null";
            if (t === "number" || t === "boolean") return String(v);
            if (t === "string") return '"' + v.replace(/[\\"]/g, "\\$&").replace(/\n/g, "\\n").replace(/\r/g, "\\r") + '"';
            if (v instanceof Array) { for (k = 0; k < v.length; k++) out.push(JSON.stringify(v[k])); return "[" + out.join(",") + "]"; }
            for (k in v) if (Object.prototype.hasOwnProperty.call(v, k) && typeof v[k] !== "function") out.push(JSON.stringify(k) + ":" + JSON.stringify(v[k]));
            return "{" + out.join(",") + "}";
        }
    };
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
    req.global = GLOBAL;
    var f = new Function("global", "exports", "require", "module", readText(repoPath(rel)) + "\nreturn module.exports;");
    GLOBAL.require = req;
    libCache[rel] = f(GLOBAL, module.exports, req, module);
    return libCache[rel];
}

var H = loadLib("lib/httpserver.js");
var RC = loadLib("lib/remotecontrol.js");

var passed = 0, failed = 0;
function check(ok, name) {
    if (ok) passed++; else { failed++; print("FAIL " + name); }
}

// --- fakes -----------------------------------------------------------------

function FakeAgent() {
    this.lines = [];
    this.screen = { left: -1920, top: 0, width: 3840, height: 1080 };
    this.frame = "IMG 4 2 -1920 0 3840 1080 QUJD";
    this.clip = "";
}
FakeAgent.prototype.call = function(line) {
    this.lines.push(line);
    if (line.indexOf("SECRET ") === 0) return "OK tok" + this.lines.length;
    if (line.indexOf("CAP ") === 0) return this.frame;
    if (line === "CLIPGET") return "OK " + this.clip;
    if (line.indexOf("CLIPSET ") === 0) { this.clip = line.substring(8); return "OK"; }
    return "OK";
};
FakeAgent.prototype.callMany = function(lines) {
    for (var i = 0; i < lines.length; i++) this.lines.push(lines[i]);
    return [];
};
FakeAgent.prototype.secret = function(n, a) { return this.call("SECRET " + n + " " + a).substring(3); };

function FakeSocket(ip) { this.out = []; this.closed = false; this.remoteAddress = ip || "10.0.0.2"; this.remotePort = 50000; }
FakeSocket.prototype.write = function(pieces) { for (var i = 0; i < pieces.length; i++) this.out.push(pieces[i]); };
FakeSocket.prototype.close = function() { this.closed = true; };

function makeHost(options) {
    var o = { password: "correct-horse", quality: 60, scale: 1 }, k;
    if (options) for (k in options) o[k] = options[k];
    var rc = RC.create(o);
    rc.agent = new FakeAgent();
    rc.password = o.password;
    rc.server = rc.buildServer();
    rc.server.options.logger = function() {};
    return rc;
}

// One request on a new connection; returns {status, headers, body}.
function request(rc, method, path, body, headers, ip) {
    var sock = new FakeSocket(ip);
    var conn = rc.server.addConnection(sock);
    var bytes = body ? H._internal.utf8Encode(body) : "";
    var head = method + " " + path + " HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Length: " + bytes.length + "\r\n";
    if (headers) for (var k in headers) head += k + ": " + headers[k] + "\r\n";
    conn.onData(head + "\r\n" + bytes);
    var guard = 0;
    while (conn.sending && guard++ < 50) conn.onDrain();
    var data = sock.out.join(""), end = data.indexOf("\r\n\r\n");
    var lines = data.substring(0, end).split("\r\n"), r = { status: parseInt(lines[0].split(" ")[1], 10), headers: {}, body: data.substring(end + 4) };
    for (var i = 1; i < lines.length; i++) {
        var c = lines[i].indexOf(":");
        r.headers[lines[i].substring(0, c).toLowerCase()] = lines[i].substring(c + 2);
    }
    return r;
}

function login(rc, password, ip) {
    var r = request(rc, "POST", "/api/login", '{"password":"' + password + '"}', { "Content-Type": "application/json" }, ip);
    if (r.status === 200) r.info = JSON.parse(r.body);
    return r;
}

// --- login and sessions --------------------------------------------------------

var rc = makeHost();
var r = request(rc, "GET", "/api/hello");
check(r.status === 200 && JSON.parse(r.body).loggedIn === false, "hello answers without a token");
check(r.headers["cache-control"] === "no-store" && r.headers["x-frame-options"] === "DENY", "security headers are set");

check(request(rc, "GET", "/api/frame").status === 401, "frame without a token is 401");
check(login(rc, "wrong").status === 403, "a wrong password is 403");

popups = 0; popupAnswer = 7;
check(login(rc, "correct-horse").status === 403 && popups === 1 && rc.session === null, "the host user can deny a login");

popupAnswer = 6;
r = login(rc, "correct-horse");
check(r.status === 200 && r.info.token && r.info.screen.width === 3840 && r.info.viewOnly === false, "login answers a token and the screen");
var token = r.info.token, auth = { "X-RC-Token": token };

check(request(rc, "GET", "/api/frame", "", { "X-RC-Token": "nope" }).status === 401, "a wrong token is 401");
check(request(rc, "GET", "/api/frame", "", auth, "10.0.0.9").status === 401, "the token is bound to the address");

// --- frames ----------------------------------------------------------------------

r = request(rc, "GET", "/api/frame?q=500&s=0.01&f=1", "", auth);
check(r.status === 200 && r.body === "4 2 QUJD", "frame answers 'w h base64'");
check(rc.agent.lines[rc.agent.lines.length - 1] === "CAP 95 0.25 1", "quality and scale are clamped, force is passed");
rc.agent.frame = "IMG 4 2 0 -1080 2560 1440 QUJD";
check(request(rc, "GET", "/api/frame", "", auth).body === "4 2 QUJD" && rc.agent.screen.top === -1080 && rc.agent.screen.width === 2560, "each frame updates the screen geometry");
rc.agent.frame = "IMG 4 2 -1920 0 3840 1080 QUJD";
check(request(rc, "GET", "/api/frame", "", auth).status === 200, "geometry restored");
rc.agent.frame = "IMG 4 2 x";
check(request(rc, "GET", "/api/frame", "", auth).status === 500, "a malformed capture answer is an error");
rc.agent.frame = "IMG 4 2 -1920 0 3840 1080 QUJD";
rc.agent.frame = "SAME";
check(request(rc, "GET", "/api/frame", "", auth).status === 204, "an unchanged screen is 204");

// --- input -----------------------------------------------------------------------

rc.agent.lines = [];
var events = '[{"t":"m","x":0,"y":0},{"t":"m","x":65535,"y":65535},{"t":"b","b":"l","d":1},{"t":"b","b":"x","d":1},'
    + '{"t":"w","d":-99999},{"t":"k","vk":13,"d":1,"e":0},{"t":"k","vk":37,"d":0,"e":1},{"t":"x","s":"7ZWc"},{"t":"x","s":"a\\nBYE"}]';
r = request(rc, "POST", "/api/input", events, auth);
var L = rc.agent.lines;
check(r.status === 204, "input answers 204");
check(L[0] === "MOVE -1920 0" && L[1] === "MOVE 1919 1079", "coordinates map onto the virtual screen: " + L[0] + " / " + L[1]);
check(L[2] === "BTN l down" && L[3] === "WHEEL -1200", "unknown buttons are dropped, wheel is clamped: " + L[3]);
check(L[4] === "KEY 13 down 0" && L[5] === "KEY 37 up 1" && L[6] === "TEXT 7ZWc", "keys and text");
check(L.length === 7, "text that is not Base64 cannot inject agent commands");
check(request(rc, "POST", "/api/input", "{bad", auth).status === 400, "invalid JSON is 400");

// --- clipboard -----------------------------------------------------------------------

check(request(rc, "POST", "/api/clipboard", "aGk=", auth).status === 204 && rc.agent.clip === "aGk=", "clipboard set");
check(request(rc, "GET", "/api/clipboard", "", auth).body === "aGk=", "clipboard get");
check(request(rc, "POST", "/api/clipboard", "x\nCLIPGET", auth).status === 400, "clipboard rejects non-Base64");

// --- logout, timeout, replacement ---------------------------------------------------

check(request(rc, "POST", "/api/logout", "", auth).status === 204 && rc.session === null, "logout ends the session");
check(request(rc, "GET", "/api/frame", "", auth).status === 401, "the old token stops working");

r = login(rc, "correct-horse");
rc.session.last -= rc.options.sessionTimeout + 1;
check(request(rc, "GET", "/api/frame", "", { "X-RC-Token": r.info.token }).status === 401 && rc.session === null, "idle sessions time out");

var first = login(rc, "correct-horse", "10.0.0.2").info.token;
var second = login(rc, "correct-horse", "10.0.0.3").info.token;
check(first !== second && request(rc, "GET", "/api/frame", "", { "X-RC-Token": first }, "10.0.0.2").status === 401, "a new login replaces the session");

// --- lockout ------------------------------------------------------------------------

var lock = makeHost();
for (var i = 0; i < 5; i++) login(lock, "wrong", "10.0.0.66");
check(login(lock, "correct-horse", "10.0.0.66").status === 429, "five failures lock the address out");
check(login(lock, "correct-horse", "10.0.0.67").status === 200, "other addresses are not locked out");
lock.failures["10.0.0.66"].until = 1;
check(login(lock, "correct-horse", "10.0.0.66").status === 200, "the lockout expires");

// --- view only ------------------------------------------------------------------------

var vo = makeHost({ viewOnly: true, confirm: false });
popups = 0;
r = login(vo, "correct-horse");
check(r.status === 200 && r.info.viewOnly === true && r.info.clipboard === false && popups === 0, "view-only login, no dialog with confirm: false");
var voAuth = { "X-RC-Token": r.info.token };
check(request(vo, "POST", "/api/input", "[]", voAuth).status === 403, "view only: input is 403");
check(request(vo, "GET", "/api/clipboard", "", voAuth).status === 403, "view only: clipboard is 403");

print(passed + " passed, " + failed + " failed");
if (IS_NODE) process.exitCode = failed ? 1 : 0; else WScript.Quit(failed ? 1 : 0);

// Module Added By Ephinence A. Kwon
