// welsonremote-tests.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Tests of lib/welsonremote.js with a stand-in for lib/http that records requests.
// ES3: runs on Node.js and on the WSH JScript engine.
//   node tests/modules/welsonremote-tests.js
//   cscript //nologo tests\modules\welsonremote-tests.js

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
// Works from clients/welsonjs/tests/ (WelsonRemote) and from tests/modules/ (WelsonJS).
function repoPath(rel) {
    if (IS_NODE) {
        var p = require("path"), fs = require("fs");
        var one = p.join(__dirname, "..", rel);
        return fs.existsSync(one) ? one : p.join(__dirname, "..", "..", rel);
    }
    var fso = new ActiveXObject("Scripting.FileSystemObject");
    var up1 = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName));
    var cand = up1 + "\\" + rel.replace(/\//g, "\\");
    return fso.FileExists(cand) ? cand : fso.GetParentFolderName(up1) + "\\" + rel.replace(/\//g, "\\");
}
function loadLib(rel, fakeRequire) {
    var module = { exports: {} };
    var f = new Function("global", "exports", "require", "module", readText(repoPath(rel)) + "\nreturn module.exports;");
    return f(GLOBAL, module.exports, fakeRequire, module);
}
var passed = 0, failed = 0;
function check(ok, name) { if (ok) passed++; else { failed++; print("FAIL " + name); } }
function eq(actual, expected, name) { check(actual === expected, name + " (got " + actual + ", expected " + expected + ")"); }
function throws(fn, pattern, name) {
    try { fn(); check(false, name + " (no error)"); }
    catch (e) { check(pattern.test(e.message), name + " (message: " + e.message + ")"); }
}

// --- stand-in for lib/http: the chain that welsonremote.js uses ---------------------
var requests = [];
var replies = [];   // queued response bodies (objects, as lib/http gives parsed JSON)
function FakeHTTPObject() {
    var req = { headers: {}, body: null, method: null, url: null, contentType: null };
    this.setIsUseTemplate = function(flag) { req.isUseTemplate = flag; return this; };
    this.setBearerAuth = function(t) { req.headers["Authorization"] = "Bearer " + t; return this; };
    this.setContentType = function(t) { req.contentType = t; return this; };
    this.setHeader = function(k, v) { req.headers[k] = v; return this; };
    this.setRequestBody = function(b) { req.body = b; return this; };
    this.open = function(m, u) { req.method = String(m).toUpperCase(); req.url = u; return this; };
    this.send = function() { requests.push(req); this.responseBody = replies.shift(); return this; };
}
var FakeHTTP = { create: function(engine) { check(engine === "MSXML", "uses the MSXML engine"); return new FakeHTTPObject(); } };
var fakeFiles = {};
var fakeRequire = function(name) {
    if (name === "lib/http") return FakeHTTP;
    if (name === "lib/system") return { getEnvString: function(n) { return n === "LOCALAPPDATA" ? "C:\\Users\\u\\AppData\\Local" : ""; } };
    if (name === "lib/file") return {
        CdoCharset: { CdoUTF_8: "utf-8" },
        fileExists: function(p) { return p in fakeFiles; },
        readFile: function(p) { return fakeFiles[p]; }
    };
    throw new Error("unexpected require(" + name + ")");
};
if (IS_NODE) global.sleep = function() {}; else GLOBAL.sleep = function() {};
// JScript outside app.js has no JSON; the replies in this file are plain JSON
if (!IS_NODE && typeof JSON === "undefined") GLOBAL.JSON = { parse: function(s) { return eval("(" + s + ")"); } };

var WR = loadLib("lib/welsonremote.js", fakeRequire);
var wr = WR.create();

// --- token handling ---------------------------------------------------------------
throws(function() { wr.getStatus(); }, /token is required/, "a request without a token is refused");
eq(wr.getDefaultTokenPath(), "C:\\Users\\u\\AppData\\Local\\WelsonRemote\\control-token", "default token path");
throws(function() { wr.loadTokenFromFile(); }, /Token file not found/, "missing token file");
fakeFiles["C:\\Users\\u\\AppData\\Local\\WelsonRemote\\control-token"] = "tok123\r\n";
wr.loadTokenFromFile();
eq(wr.token, "tok123", "token read from file and trimmed");

// --- status -----------------------------------------------------------------------
replies.push({ ok: true, id: "123456789", password: "pw", server_connected: true, pending_requests: [], session: null });
eq(wr.getId(), "123456789", "getId");
var r = requests[requests.length - 1];
eq(r.method, "GET", "status uses GET");
eq(r.url, "http://127.0.0.1:47800/api/v1/status", "default base URL");
eq(r.headers["Authorization"], "Bearer tok123", "bearer token sent");
eq(r.body, null, "GET has no body");
eq(r.isUseTemplate, false, "template evaluation is off, so that a token with braces is sent as it is");
eq(r.headers["Cache-Control"], "no-cache", "status is not served from a cache");

wr.setPort(5555);
replies.push({ ok: true, password: "abc" });
eq(wr.getPassword(), "abc", "getPassword");
eq(requests[requests.length - 1].url, "http://127.0.0.1:5555/api/v1/status", "setPort");
throws(function() { wr.setPort(70000); }, /Invalid port/, "invalid port");
throws(function() { wr.setPort("47800oops"); }, /Invalid port/, "port with trailing text");
throws(function() { wr.setPort("47800.5"); }, /Invalid port/, "fractional port");
eq(wr.setPort(" 5555 ").baseUrl, "http://127.0.0.1:5555", "port with spaces");
throws(function() { wr.setBaseUrl("http://192.168.0.10:47800"); }, /loopback/, "LAN base URL refused");
throws(function() { wr.setBaseUrl("https://example.com"); }, /loopback/, "remote base URL refused");
throws(function() { wr.setBaseUrl("http://127.0.0.1.evil.example:47800"); }, /loopback/, "look-alike host refused");
eq(wr.setBaseUrl("http://[::1]:47800").baseUrl, "http://[::1]:47800", "IPv6 loopback allowed");
wr.setBaseUrl("http://localhost:6000///");
eq(wr.baseUrl, "http://localhost:6000", "trailing slashes removed");

// --- accept / reject / stop / rotate -----------------------------------------------
replies.push({ ok: true, session_id: "s1" });
eq(wr.accept("s1"), "s1", "accept returns the session id");
r = requests[requests.length - 1];
eq(r.method + " " + r.url, "POST http://localhost:6000/api/v1/requests/accept", "accept path");
eq(r.body.session_id, "s1", "accept body");
eq(r.contentType, "application/json", "JSON body");

replies.push({ ok: true, session_id: "s2" });
wr.accept();
eq(requests[requests.length - 1].body.session_id, undefined, "accept without id sends an empty object");

replies.push({ ok: false, error: "no pending request" });
throws(function() { wr.reject(); }, /no pending request/, "API error becomes an exception");
eq(wr.getLastError(), "no pending request", "getLastError");
replies.push({ ok: true, password: "pw2" });
wr.getPassword();
eq(wr.getLastError(), null, "a successful request clears the last error");
replies.push({ ok: false, error: "no pending request" });
throws(function() { wr.reject(); }, /no pending request/, "API error again");

replies.push(undefined);
throws(function() { wr.stopSession(); }, /did not answer: POST \/api\/v1\/session\/stop/, "no answer");

replies.push({ ok: true, password: "newpw" });
eq(wr.rotatePassword(), "newpw", "rotatePassword");

replies.push("{\"ok\":true,\"server_connected\":true}");
eq(wr.isServerConnected(), true, "string JSON responses are parsed");
replies.push("{\"ok\":true,\"id\":\"987654321\"}");
eq(wr.getId(), "987654321", "string JSON status is parsed");

// --- waitForRequest (fake clock) ------------------------------------------------------
var clock = 0, sleeps = [];
wr._now = function() { return clock; };
wr._sleep = function(ms) { sleeps.push(ms); clock += ms; };
replies.push({ ok: true, pending_requests: [] });
replies.push({ ok: true, pending_requests: [{ session_id: "w1", received_at: 1 }] });
eq(wr.waitForRequest(5000, 1000).session_id, "w1", "waitForRequest polls until a request arrives");
clock = 0; sleeps = [];
replies.push({ ok: true, pending_requests: [] });
replies.push({ ok: true, pending_requests: [] });
eq(wr.waitForRequest(1000, 1000), null, "waitForRequest times out");
eq(sleeps.join(","), "1000", "one interval within the timeout");
clock = 0; sleeps = [];
replies.push({ ok: true, pending_requests: [] });
replies.push({ ok: true, pending_requests: [] });
replies.push({ ok: true, pending_requests: [] });
eq(wr.waitForRequest(1500, 1000), null, "timeout that is not a multiple of the interval");
eq(sleeps.join(","), "1000,500", "the last sleep is cut to the time left");
clock = 0; sleeps = [];
replies.push({ ok: true, pending_requests: [] });
wr._now = function() { clock += 2000; return clock; };   // each status call takes 2 s
eq(wr.waitForRequest(1000, 1000), null, "slow polls count toward the timeout");
eq(sleeps.length, 0, "no sleep once the deadline has passed");
wr._now = function() { return clock; };
throws(function() { wr.waitForRequest(1000, -5); }, /Invalid interval/, "negative interval");
throws(function() { wr.waitForRequest(1000, 0); }, /Invalid interval/, "zero interval");
throws(function() { wr.waitForRequest(NaN, 1000); }, /Invalid timeout/, "NaN timeout");
throws(function() { wr.waitForRequest(-1, 1000); }, /Invalid timeout/, "negative timeout");
eq(replies.length, 0, "every queued reply was used");

print((failed ? "FAILED" : "OK") + ": " + passed + " passed, " + failed + " failed");
if (IS_NODE) process.exit(failed ? 1 : 0); else WScript.Quit(failed ? 1 : 0);
