// genisys-tests.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Tests of lib/genisys.js against a stand-in gateway (no network, no phone).
// ES3: runs on Node.js and on the WSH JScript engine.
//   node tests/modules/genisys-tests.js
//   cscript //nologo tests\modules\genisys-tests.js     (needs app/assets/js/json2.js for JSON)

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
function loadLib(rel, fakeRequire) {
    var module = { exports: {} };
    var f = new Function("global", "exports", "require", "module", readText(repoPath(rel)) + "\nreturn module.exports;");
    return f(GLOBAL, module.exports, fakeRequire || function(name) { throw new Error("unexpected require(" + name + ")"); }, module);
}
if (typeof JSON === "undefined") {   // WSH: WelsonJS loads json2.js the same way (app.js)
    (new Function(readText(repoPath("app/assets/js/json2.js")))).call(GLOBAL);
}

var passed = 0, failed = 0;
function check(ok, name) { if (ok) passed++; else { failed++; print("FAIL " + name); } }
function eq(actual, expected, name) { check(actual === expected, name + " (got " + actual + ", expected " + expected + ")"); }
function throwsReason(f, reason, name) {
    try { f(); } catch (e) { eq(e.reason, reason, name); return e; }
    check(false, name + " (did not throw)");
    return null;
}

var Genisys = loadLib("lib/genisys.js");
var TOKEN = "admin-token-0123456789abcdefghijklmnop";   // 38 characters

// --- a stand-in gateway with a fake clock ------------------------------------------------
// Routes like gateway/src/index.js of welsonjs-genisys. `phone` answers jobs:
// phone[method](params) returns a result object, or { error: {code, message, data} }.
function FakeGateway() {
    var self = this;
    self.t = 1765641600000;
    self.calls = [];
    self.sleeps = [];
    self.jobs = {};             // id -> { job, polls, response }
    self.unknownPolls = 1;      // "unknown" answers before the queue delivers a job
    self.runningPolls = 1;      // then "running" answers before the result
    self.devices = [{ deviceId: "dev-1", name: "Pixel", label: "test", enrolledAt: 1, lastSeenAt: 2, revokedAt: null }];
    self.phone = {};
    self.next = null;           // a one-time { status, body } answer for the next call

    self.now = function() { return self.t; };
    self.sleep = function(ms) { self.sleeps.push(ms); self.t += ms; };

    function reply(status, obj) { return { status: status, body: obj === null ? "" : JSON.stringify(obj) }; }

    self.transport = function(method, url, headers, body, timeoutMs) {
        self.calls.push({ method: method, url: url, headers: headers, body: body, timeoutMs: timeoutMs });
        if (self.next) { var n = self.next; self.next = null; return n; }
        if (headers.Authorization !== "Bearer " + TOKEN) return reply(401, { error: { code: "UNAUTHORIZED", message: "admin token required" } });
        var path = url.replace(/^https?:\/\/[^\/]+/, "").replace(/^\/base/, "");
        var m;
        if (method === "POST" && path === "/v1/enrollments") {
            var b = JSON.parse(body);
            return reply(201, { code: "7KQ2-M9XD-4HTB", expiresAt: self.t + (b.ttlSeconds || 600) * 1000, label: b.label });
        }
        if (method === "GET" && path === "/v1/devices") return reply(200, { devices: self.devices });
        if (method === "DELETE" && (m = /^\/v1\/devices\/([^\/]+)$/.exec(path))) {
            return m[1] === "dev-1" ? reply(200, { device: { deviceId: "dev-1", revokedAt: self.t } }) : reply(404, { error: { code: "NOT_FOUND", message: "no such device" } });
        }
        if (method === "POST" && path === "/v1/jobs") {
            var job = JSON.parse(body);
            if (job.params.text === "too long") {
                return reply(400, { jsonrpc: "2.0", id: job.id, error: { code: -32602, message: "text is too long", data: { reason: "INVALID_PARAMS", _meta: { status: "rejected", source: "gateway" } } } });
            }
            var handler = self.phone[job.method];
            var out = handler ? handler(job.params) : { error: { code: -32601, message: "unknown", data: { reason: "METHOD_NOT_FOUND" } } };
            var meta = { protocol: "welsonjs-genisys/1", deviceId: job.params._meta.deviceId, correlationId: job.params._meta.correlationId, status: out.error ? "failed" : "succeeded", duplicate: false };
            var response;
            if (out.error) { out.error.data = out.error.data || {}; out.error.data._meta = meta; response = { jsonrpc: "2.0", id: job.id, error: out.error }; }
            else { out._meta = meta; response = { jsonrpc: "2.0", id: job.id, result: out }; }
            self.jobs[job.id] = { job: job, polls: 0, response: response };
            return reply(202, { id: job.id, deviceId: job.params._meta.deviceId, correlationId: job.params._meta.correlationId, status: "queued" });
        }
        if (method === "GET" && (m = /^\/v1\/devices\/([^\/]+)\/jobs\/([^\/]+)$/.exec(path))) {
            var j = self.jobs[m[2]];
            if (!j) return reply(200, { status: "unknown" });
            j.polls++;
            if (j.polls <= self.unknownPolls) return reply(200, { status: "unknown" });
            if (j.polls <= self.unknownPolls + self.runningPolls || j.never) return reply(200, { status: "running", attempts: 1 });
            return reply(200, { status: "done", response: j.response, finishedAt: self.t });
        }
        if (method === "POST" && (m = /^\/v1\/devices\/([^\/]+)\/jobs\/([^\/]+)\/cancel$/.exec(path))) {
            return reply(200, { status: "done", response: { jsonrpc: "2.0", id: m[2], error: { code: -32003, message: "cancelled", data: { reason: "CANCELLED" } } } });
        }
        return reply(404, { error: { code: "NOT_FOUND", message: "no route" } });
    };
}

function newGateway(extra) {
    var fake = new FakeGateway();
    var opts = { transport: fake.transport, now: fake.now, sleep: fake.sleep };
    if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) opts[k] = extra[k];
    return { fake: fake, gw: Genisys.connect("https://gw.example.com/base/", TOKEN, opts) };
}

// --- connect ------------------------------------------------------------------------------
throwsReason(function() { Genisys.connect("http://gw.example.com", TOKEN); }, "INVALID_REQUEST", "plain http is refused");
throwsReason(function() { Genisys.connect("https://user:pw@gw.example.com", TOKEN); }, "INVALID_REQUEST", "user info is refused");
throwsReason(function() { Genisys.connect("https://gw.example.com/?x=1", TOKEN); }, "INVALID_REQUEST", "a query is refused");
throwsReason(function() { Genisys.connect("https://gw.example.com", "short"); }, "UNAUTHORIZED", "a short admin token is refused");
eq(Genisys.connect("HTTPS://gw.example.com/base//", TOKEN).baseUrl, "https://gw.example.com/base", "base URL: scheme lower-cased, trailing slashes trimmed");
eq(Genisys.connect("http://127.0.0.1:8787", TOKEN, { allowHttp: true }).baseUrl, "http://127.0.0.1:8787", "allowHttp for a local test gateway");

// --- buildJob -------------------------------------------------------------------------------
var g = newGateway();
var job = g.gw.buildJob("dev-1", "ui.click", { query: { id: "ok" }, skipped: undefined }, { idempotencyKey: "login-1" });
eq(job.jsonrpc + "|" + job.method, "2.0|ui.click", "job envelope");
check(/^job-[0-9a-z]+-[0-9a-z]+$/.test(job.id) && job.id.length <= 128, "job id format (" + job.id + ")");
eq(job.params.query.id, "ok", "params are copied");
check(!("skipped" in job.params), "undefined params are left out");
var meta = job.params._meta;
eq(meta.protocol + "|" + meta.deviceId + "|" + meta.correlationId, "welsonjs-genisys/1|dev-1|" + job.id, "_meta: protocol, device, correlation id defaults to the job id");
eq(meta.createdAt, g.fake.t, "_meta.createdAt is epoch ms");
eq(meta.expiresAt - meta.createdAt, 60000, "default lifetime is 60 s");
eq(meta.idempotencyKey, "login-1", "_meta.idempotencyKey");
eq(g.gw.buildJob("dev-1", "device.ping", {}, { ttlMs: 99999999 }).params._meta.expiresAt - g.fake.t, 3600000, "lifetime is capped at one hour");
eq(g.gw.buildJob("dev-1", "device.ping", null, { id: "my-job", correlationId: "corr-9" }).params._meta.correlationId, "corr-9", "own job id and correlation id");
check(g.gw.buildJob("dev-1", "device.ping").id !== g.gw.buildJob("dev-1", "device.ping").id, "job ids differ");
throwsReason(function() { g.gw.buildJob("dev-1", "shell.exec", {}); }, "METHOD_NOT_FOUND", "methods outside the allowlist are refused");
throwsReason(function() { g.gw.buildJob("dev-1", "toString", {}); }, "METHOD_NOT_FOUND", "Object.prototype names are not methods");
throwsReason(function() { g.gw.buildJob("dev-1", "ui.click", { _meta: {} }); }, "INVALID_PARAMS", "_meta cannot be passed in");
throwsReason(function() { g.gw.buildJob("../x", "device.ping", {}); }, "INVALID_REQUEST", "bad device id");
throwsReason(function() { g.gw.buildJob("dev-1", "device.ping", {}, { id: "a b" }); }, "INVALID_REQUEST", "bad job id");

// --- a job end to end -------------------------------------------------------------------------
g = newGateway();
g.fake.phone["ui.getCurrentWindow"] = function() { return { packageName: "com.example", className: "MainActivity", title: "Example", windowId: 7 }; };
g.fake.unknownPolls = 2;
g.fake.runningPolls = 2;
var phone = g.gw.device("dev-1");
var win = phone.getCurrentWindow();
eq(win.packageName + "|" + win.windowId, "com.example|7", "getCurrentWindow result");
check(!("_meta" in win), "_meta is taken off the result");
eq(g.fake.sleeps.join(","), "250,500,1000,2000", "polling backs off from 250 ms to 2 s");
var post = g.fake.calls[0];
eq(post.method + " " + post.url, "POST https://gw.example.com/base/v1/jobs", "the job goes to POST /v1/jobs");
eq(post.headers.Authorization, "Bearer " + TOKEN, "admin token in the Authorization header");
eq(post.headers["Content-Type"], "application/json; charset=utf-8", "JSON content type");
eq(post.timeoutMs, 30000, "default HTTP timeout");
eq(g.fake.calls[1].method + " " + g.fake.calls[1].url.indexOf("/v1/devices/dev-1/jobs/job-"), "GET 27", "status is polled at /v1/devices/:id/jobs/:jobId");
eq(g.gw.call("dev-1", "ui.getCurrentWindow", {}, { meta: true })._meta.status, "succeeded", "meta: true keeps _meta");

// a failed job
g.fake.phone["ui.click"] = function() { return { error: { code: -32013, message: "no node matches the query", data: { reason: "NODE_NOT_FOUND" } } }; };
var err = throwsReason(function() { phone.click({ id: "missing" }); }, "NODE_NOT_FOUND", "a failed job throws its reason");
eq(err && err.code, -32013, "error code");
eq(err && err.name, "GenisysError", "error name");
eq(err && err.data._meta.status, "failed", "error data keeps _meta");
check(err && /^job-/.test(err.jobId), "error carries the job id");
eq(err && String(err), "GenisysError: NODE_NOT_FOUND: no node matches the query", "toString");

// a job the gateway refuses
err = throwsReason(function() { phone.setText({ id: "name" }, "too long"); }, "INVALID_PARAMS", "a job the gateway refuses (400) throws its JSON-RPC reason");
eq(err && err.status, 400, "HTTP status on a refused job");
eq(err && err.code, -32602, "JSON-RPC code on a refused job");

// non-ASCII text goes as \u escapes
g.fake.phone["ui.setText"] = function(p) { return { performed: "setText", text: p.text }; };
phone.setText({ id: "name" }, "한글 café");
var body = null;
for (var i = g.fake.calls.length - 1; i >= 0; i--) if (g.fake.calls[i].method === "POST") { body = g.fake.calls[i].body; break; }
check(/^[\x00-\x7f]*$/.test(body), "the request body is ASCII");
check(body.indexOf("\\ud55c\\uae00 caf\\u00e9") > 0, "non-ASCII characters are \\u escapes");
eq(JSON.parse(body).params.text, "한글 café", "and decode to the same text");

// --- convenience methods ------------------------------------------------------------------------
g = newGateway();
g.fake.unknownPolls = 0;
g.fake.runningPolls = 0;
var lastParams = null;
function capture(result) { return function(p) { lastParams = p; return result; }; }
phone = g.gw.device("dev-1");
g.fake.phone["device.ping"] = capture({ agentVersion: "0.1.0", protocol: "welsonjs-genisys/1", serviceEnabled: true });
eq(phone.ping().serviceEnabled, true, "ping");
g.fake.phone["ui.getTree"] = capture({ root: {}, nodeCount: 1, truncated: false, accessible: true });
phone.getUiTree({ maxDepth: 5, includeText: false });
eq(lastParams.maxDepth + "|" + lastParams.includeText + "|" + ("maxNodes" in lastParams), "5|false|false", "getUiTree passes only the options given");
g.fake.phone["ui.findNodes"] = capture({ count: 2, nodes: [{ path: "0.1" }, { path: "0.2" }] });
eq(phone.findNodes("OK").length, 2, "findNodes returns the nodes");
eq(lastParams.query, "OK", "a string query is passed as is");
eq(phone.findNode({ id: "ok" }).path, "0.1", "findNode returns the first node");
eq(lastParams.limit, 1, "findNode asks for one node");
g.fake.phone["ui.findNodes"] = capture({ count: 0, nodes: [] });
eq(phone.findNode({ id: "none" }), null, "findNode returns null when nothing matches");
g.fake.phone["ui.scroll"] = capture({ performed: "scrollBackward", path: "0", viaAncestor: false });
phone.scroll({ scrollable: true }, "up");
eq(lastParams.direction, "up", "scroll direction");
g.fake.phone["ui.globalAction"] = capture({ performed: "back" });
phone.back();
eq(lastParams.action, "back", "back() is globalAction back");
g.fake.phone["ui.getEvents"] = capture({ events: [], lastSeq: 9, dropped: 0 });
eq(phone.getEvents(3, 20).lastSeq, 9, "getEvents");
eq(lastParams.sinceSeq + "|" + lastParams.limit, "3|20", "getEvents parameters");
g.fake.phone["ui.waitFor"] = capture({ found: true, waitedMs: 120, node: { path: "0.3" } });
eq(phone.waitFor({ text: "Welcome" }, 20000).found, true, "waitFor");
eq(lastParams.timeoutMs + "|" + ("gone" in lastParams), "20000|false", "waitFor parameters");
var lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
eq(lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt, 60000, "waitFor keeps at least the default lifetime");
phone.waitFor({ text: "Spinner" }, 30000, { gone: true });
eq(lastParams.gone, true, "waitFor gone");
lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
eq(lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt, 60000, "waitFor of 30 s gets 60 s");
g.fake.phone["ui.longClick"] = capture({ performed: "longClick" });
g.fake.phone["ui.focus"] = capture({ performed: "focus" });
eq(phone.longClick({ id: "a" }).performed + "|" + phone.focus({ id: "b" }).performed, "longClick|focus", "longClick and focus");

// --- submit, status, cancel ----------------------------------------------------------------------
var handle = phone.submit("device.ping", {});
eq(handle.deviceId + "|" + (handle.correlationId === handle.id), "dev-1|true", "submit returns a handle");
eq(phone.status(handle.id).status, "done", "status");
eq(phone.cancel("job-x").response.error.data.reason, "CANCELLED", "cancel posts to .../cancel");
eq(g.fake.calls[g.fake.calls.length - 1].url, "https://gw.example.com/base/v1/devices/dev-1/jobs/job-x/cancel", "cancel URL");
throwsReason(function() { phone.status("../../v1/devices"); }, "INVALID_REQUEST", "a job id cannot change the path");

// --- timeout -------------------------------------------------------------------------------------
g = newGateway();
g.fake.phone["device.ping"] = function() { return { serviceEnabled: true }; };
g.fake.unknownPolls = 1000000;
var start = g.fake.t;
err = throwsReason(function() { g.gw.call("dev-1", "device.ping", {}, { ttlMs: 5000 }); }, "TIMEOUT", "no result before expiresAt + 10 s is a TIMEOUT");
eq(g.fake.t - start, 15000, "it waits until expiresAt + 10 s");
g.fake.t = start;
throwsReason(function() { g.gw.call("dev-1", "device.ping", {}, { timeoutMs: 1000 }); }, "TIMEOUT", "timeoutMs bounds the wait");

// --- enrollment and devices ----------------------------------------------------------------------
g = newGateway();
var enr = g.gw.createEnrollment({ label: "test phone", ttlSeconds: 120 });
eq(enr.code + "|" + (enr.expiresAt - g.fake.t), "7KQ2-M9XD-4HTB|120000", "createEnrollment");
eq(JSON.parse(g.fake.calls[0].body).label, "test phone", "enrollment label");
eq(g.gw.listDevices()[0].deviceId, "dev-1", "listDevices");
eq(g.gw.revokeDevice("dev-1").revokedAt, g.fake.t, "revokeDevice");
eq(g.fake.calls[2].method + " " + g.fake.calls[2].url, "DELETE https://gw.example.com/base/v1/devices/dev-1", "revoke is DELETE /v1/devices/:id");
err = throwsReason(function() { g.gw.revokeDevice("dev-2"); }, "NOT_FOUND", "revoking an unknown device");
eq(err && err.status, 404, "404 status");

// --- gateway and network failures ----------------------------------------------------------------
g = newGateway();
g.fake.next = { status: 401, body: "{\"error\":{\"code\":\"UNAUTHORIZED\",\"message\":\"admin token required\"}}" };
err = throwsReason(function() { g.gw.listDevices(); }, "UNAUTHORIZED", "401 from the gateway");
eq(err && err.status, 401, "401 status");
g.fake.next = { status: 302, body: "" };
throwsReason(function() { g.gw.listDevices(); }, "REDIRECTED", "redirects are not followed");
g.fake.next = { status: 502, body: "<html>bad gateway</html>" };
throwsReason(function() { g.gw.listDevices(); }, "HTTP_502", "a non-JSON error page");
var broken = Genisys.connect("https://gw.example.com", TOKEN, { transport: function() { throw new Error("connection refused"); } });
err = throwsReason(function() { broken.listDevices(); }, "UNREACHABLE", "a transport failure");
eq(err && err.status, 0, "status 0 when unreachable");

// --- the token stays private ---------------------------------------------------------------------
g = newGateway();
var serialized = JSON.stringify(g.gw) + JSON.stringify(g.gw.device("dev-1"));
check(serialized.indexOf(TOKEN) < 0, "the client objects do not hold the token as a property");
g.fake.next = { status: 401, body: "{\"error\":{\"code\":\"UNAUTHORIZED\",\"message\":\"admin token required\"}}" };
err = throwsReason(function() { g.gw.listDevices(); }, "UNAUTHORIZED", "an auth failure");
check(String(err.message).indexOf(TOKEN) < 0 && JSON.stringify(err.data).indexOf(TOKEN) < 0, "errors do not carry the token");

// --- exports -------------------------------------------------------------------------------------
eq(Genisys.PROTOCOL, "welsonjs-genisys/1", "PROTOCOL");
eq(Genisys.Reason.INACCESSIBLE_SCREEN, -32012, "Reason codes");
var n = 0;
for (var k in Genisys.METHODS) if (Object.prototype.hasOwnProperty.call(Genisys.METHODS, k)) n++;
eq(n, 12, "twelve methods on the allowlist");

print(passed + " passed, " + failed + " failed");
if (IS_NODE) process.exit(failed === 0 ? 0 : 1); else WScript.Quit(failed === 0 ? 0 : 1);
