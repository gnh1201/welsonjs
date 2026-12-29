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
function indexOf(a, x) { for (var i = 0; i < a.length; i++) if (a[i] === x) return i; return -1; }
function seqs(events) { var out = []; for (var i = 0; i < events.length; i++) out.push(events[i].seq); return out.join(","); }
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
var TOKEN = "service-token-secret-0123456789abcdef0123456789";   // the Access service token's client secret
var CLIENT_ID = "0123456789abcdef0123456789abcdef.access";
var ST = { clientId: CLIENT_ID, clientSecret: TOKEN };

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
    self.devices = [{ deviceId: "dev-1", deviceName: "Pixel", owner: "me@example.com", createdAt: 1, lastSeenAt: 2, revokedAt: null }];
    self.phone = {};
    self.next = null;           // a one-time { status, body } answer for the next call
    self.cancelAnswer = null;   // the answer to a cancel, when not the default CANCELLED
    self.jobDelay = 0;          // ms that POST /v1/jobs takes
    self.history = undefined;   // the answer to GET .../jobs; null: no history database
    self.events = [];           // events phones sent: { seq, id, deviceId, kind, at, receivedAt, data }

    self.now = function() { return self.t; };
    self.sleep = function(ms) { self.sleeps.push(ms); self.t += ms; };

    function reply(status, obj) { return { status: status, body: obj === null ? "" : JSON.stringify(obj) }; }

    self.transport = function(method, url, headers, body, timeoutMs) {
        self.calls.push({ method: method, url: url, headers: headers, body: body, timeoutMs: timeoutMs });
        if (self.next) { var n = self.next; self.next = null; return n; }
        // Cloudflare Access in front of the admin routes: a token it does not accept gets its sign-in redirect.
        if (headers["CF-Access-Client-Id"] !== CLIENT_ID || headers["CF-Access-Client-Secret"] !== TOKEN) return { status: 302, body: "" };
        if ("Authorization" in headers) return reply(400, { error: { code: "INVALID_REQUEST", message: "unexpected Authorization header" } });
        var path = url.replace(/^https?:\/\/[^\/]+/, "").replace(/^\/base/, "");
        var m;
        if (method === "GET" && path === "/v1/devices") return reply(200, { devices: self.devices });
        if (method === "DELETE" && (m = /^\/v1\/devices\/([^\/]+)$/.exec(path))) {
            return m[1] === "dev-1" ? reply(200, { device: { deviceId: "dev-1", revokedAt: self.t } }) : reply(404, { error: { code: "NOT_FOUND", message: "no such device" } });
        }
        if (method === "POST" && path === "/v1/jobs") {
            self.t += self.jobDelay;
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
        if (method === "GET" && (m = /^\/v1(\/devices\/[^\/]+)?\/jobs(\?.*)?$/.exec(path))) {
            if (self.history === null) return reply(503, { error: { code: "NOT_CONFIGURED", message: "job history is off" } });
            return reply(200, self.history || { jobs: [], nextCursor: null });
        }
        if (method === "GET" && (m = /^\/v1\/devices(?:\/([^\/?]+))?\/events(?:\?(.*))?$/.exec(path))) {
            var q = {};
            var kvs = (m[2] || "").split("&");
            for (var j = 0; j < kvs.length; j++) {
                if (kvs[j]) { var i = kvs[j].indexOf("="); q[kvs[j].slice(0, i)] = decodeURIComponent(kvs[j].slice(i + 1)); }
            }
            var dev = m[1] || q.deviceId || null;
            var kinds = q.kind ? q.kind.split(",") : null;
            var lim = q.limit ? Number(q.limit) : 50;
            var list = [], top = 0;
            for (var j = 0; j < self.events.length; j++) {
                var e = self.events[j];
                if (e.seq > top) top = e.seq;
                if ((!dev || e.deviceId === dev) && (!kinds || indexOf(kinds, e.kind) >= 0)) list.push(e);
            }
            if (q.after !== undefined) {
                var after = Number(q.after);
                var newer = [];
                for (var j = 0; j < list.length; j++) if (list[j].seq > after) newer.push(list[j]);
                newer.sort(function(x, y) { return x.seq - y.seq; });
                var page = newer.slice(0, lim);
                return reply(200, { events: page, after: page.length ? page[page.length - 1].seq : after, more: newer.length > lim });
            }
            list.sort(function(x, y) { return y.seq - x.seq; });
            return reply(200, { events: list.slice(0, lim), after: top, nextCursor: list.length > lim ? String(list[lim - 1].seq) : null });
        }
        if (method === "GET" && (m = /^\/v1\/devices\/([^\/]+)\/reports(\?.*)?$/.exec(path))) {
            return reply(200, { reports: [{ id: "r_aaaaaaaaaaaaaaaa", deviceId: m[1], kind: "unlock_failed", at: 5, receivedAt: 6,
                data: { failedAttempts: 2, fix: { latitude: 37.5, longitude: 127 } } }], nextCursor: "6.r_aaaaaaaaaaaaaaaa" });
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
            if (self.cancelAnswer) return reply(200, self.cancelAnswer);
            return reply(200, { status: "done", response: { jsonrpc: "2.0", id: m[2], error: { code: -32003, message: "cancelled", data: { reason: "CANCELLED" } } } });
        }
        return reply(404, { error: { code: "NOT_FOUND", message: "no route" } });
    };
}

function newGateway(extra) {
    var fake = new FakeGateway();
    var opts = { transport: fake.transport, now: fake.now, sleep: fake.sleep };
    if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) opts[k] = extra[k];
    return { fake: fake, gw: Genisys.connect("https://gw.example.com/base/", ST, opts) };
}

// --- connect ------------------------------------------------------------------------------
throwsReason(function() { Genisys.connect("http://gw.example.com", ST); }, "INVALID_REQUEST", "plain http is refused");
throwsReason(function() { Genisys.connect("https://user:pw@gw.example.com", ST); }, "INVALID_REQUEST", "user info is refused");
throwsReason(function() { Genisys.connect("https://gw.example.com/?x=1", ST); }, "INVALID_REQUEST", "a query is refused");
throwsReason(function() { Genisys.connect("https://gw.example.com", "short"); }, "UNAUTHORIZED", "a bare string instead of a service token is refused");
eq(Genisys.connect("HTTPS://gw.example.com/base//", ST).baseUrl, "https://gw.example.com/base", "base URL: scheme lower-cased, trailing slashes trimmed");
eq(Genisys.connect("http://127.0.0.1:8787", ST, { allowHttp: true }).baseUrl, "http://127.0.0.1:8787", "allowHttp for a local test gateway");
eq(Genisys.connect("http://localhost:8787", ST, { allowHttp: true }).baseUrl, "http://localhost:8787", "allowHttp: localhost");
eq(Genisys.connect("http://[::1]:8787", ST, { allowHttp: true }).baseUrl, "http://[::1]:8787", "allowHttp: [::1]");
throwsReason(function() { Genisys.connect("http://gw.example.com", ST, { allowHttp: true }); }, "INVALID_REQUEST", "allowHttp never sends the token to a remote http host");
throwsReason(function() { Genisys.connect("http://localhost.example.com", ST, { allowHttp: true }); }, "INVALID_REQUEST", "allowHttp: a host that only starts with localhost");
throwsReason(function() { Genisys.connect("http://127.0.0.1.example.com", ST, { allowHttp: true }); }, "INVALID_REQUEST", "allowHttp: a host that only starts with 127.0.0.1");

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
throwsReason(function() { g.gw.buildJob("dev-1", "device.ggwaveSend", { text: "hi" }); }, "METHOD_NOT_FOUND", "the ggwave methods moved to signal.*");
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
eq(post.headers["CF-Access-Client-Id"] + "|" + (post.headers["CF-Access-Client-Secret"] === TOKEN), CLIENT_ID + "|true",
    "the Access service token goes in CF-Access-Client-Id and CF-Access-Client-Secret");
check(!("Authorization" in post.headers), "no Authorization header");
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
phone.setText({ id: "name" }, "\uD55C\uAE00 caf\u00E9");
var body = null;
for (var i = g.fake.calls.length - 1; i >= 0; i--) if (g.fake.calls[i].method === "POST") { body = g.fake.calls[i].body; break; }
check(/^[\x00-\x7f]*$/.test(body), "the request body is ASCII");
check(body.indexOf("\\ud55c\\uae00 caf\\u00e9") > 0, "non-ASCII characters are \\u escapes");
eq(JSON.parse(body).params.text, "\uD55C\uAE00 caf\u00E9", "and decode to the same text");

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
g.fake.phone["ui.tap"] = capture({ performed: "tap", x: 540, y: 1200, holdMs: 50, path: null });
eq(phone.tap(540, 1200).x + "|" + lastParams.x + "|" + lastParams.y + "|" + ("query" in lastParams) + "|" + ("holdMs" in lastParams),
    "540|540|1200|false|false", "tap(x, y) sends a point");
phone.tap({ text: "Map" }, { holdMs: 800 });
eq(lastParams.query.text + "|" + lastParams.holdMs + "|" + ("x" in lastParams), "Map|800|false", "tap(query, options) sends the node");
lastParams = null;
throwsReason(function() { phone.tap(); }, "INVALID_PARAMS", "tap() with no target is refused");
throwsReason(function() { phone.tap(540); }, "INVALID_PARAMS", "tap(x) without y is refused");
throwsReason(function() { phone.tap(undefined, undefined, { holdMs: 800 }); }, "INVALID_PARAMS", "tap with no query and no point is refused");
eq(lastParams, null, "a refused tap sends nothing");
g.fake.phone["ui.swipe"] = capture({ performed: "swipe", from: [540, 1800], to: [540, 600], durationMs: 300, direction: "up" });
phone.swipe("up", { query: { id: "pager" }, durationMs: 400 });
eq(lastParams.direction + "|" + lastParams.query.id + "|" + lastParams.durationMs + "|" + ("x1" in lastParams), "up|pager|400|false", "swipe(direction)");
phone.swipe({ x1: 10, y1: 20, x2: 30, y2: 40 });
eq([lastParams.x1, lastParams.y1, lastParams.x2, lastParams.y2].join(",") + "|" + ("direction" in lastParams), "10,20,30,40|false", "swipe(points)");
g.fake.phone["ui.readScreen"] = capture({ window: { packageName: "com.example" }, count: 2, lines: ["Hello", "OK"], text: "Hello\nOK", passwordFields: 0, truncated: false });
eq(phone.readScreen({ maxLines: 50, includeDesc: false, extra: 1 }).text + "|" + lastParams.maxLines + "|" + lastParams.includeDesc + "|" + ("extra" in lastParams),
    "Hello\nOK|50|false|false", "readScreen passes only its options");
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

// location, sensors, SMS and web addresses
g.fake.phone["device.getLocation"] = capture({ latitude: 37.5, longitude: 127.0, accuracyMeters: 20, precise: false });
eq(phone.getLocation({ accuracy: "approximate" }).latitude, 37.5, "getLocation");
eq(lastParams.accuracy + "|" + ("maxAgeMs" in lastParams) + "|" + ("timeoutMs" in lastParams), "approximate|false|false", "getLocation passes only the options given");
phone.getLocation({ timeoutMs: 30000 });
lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
eq(lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt, 60000, "getLocation of 30 s gets 60 s");
g.fake.phone["device.listSensors"] = capture({ sensors: [{ type: "light", name: "ALS", vendor: "x" }] });
eq(phone.listSensors()[0].type, "light", "listSensors returns the sensors");
g.fake.phone["device.readSensor"] = capture({ type: "light", values: [120.5], accuracy: 3, time: 1 });
eq(phone.readSensor("light", 500).values[0], 120.5, "readSensor");
eq(lastParams.type + "|" + lastParams.timeoutMs, "light|500", "readSensor parameters");
eq(Genisys.SENSOR_TYPES.length, 11, "SENSOR_TYPES lists the device's sensor types");
g.fake.phone["sms.getRecent"] = capture({ count: 1, messages: [{ id: 7, address: "1234", body: "hi", box: "inbox" }] });
eq(phone.getRecentSms({ limit: 3, includeBody: false }).length, 1, "getRecentSms returns the messages");
eq(lastParams.limit + "|" + lastParams.includeBody + "|" + ("box" in lastParams), "3|false|false", "getRecentSms parameters");
g.fake.phone["web.openUrl"] = capture({ opened: true, url: "https://example.com/" });
eq(phone.openUrl("https://example.com/").opened, true, "openUrl");
eq(lastParams.url, "https://example.com/", "openUrl passes the address");
g.fake.phone["web.fetch"] = capture({ status: 200, url: "https://example.com/api", bodyEncoding: "utf8", body: "{}", bytes: 2, truncated: false });
eq(phone.fetch("https://example.com/api").status, 200, "fetch");
eq(lastParams.url + "|" + ("method" in lastParams) + "|" + ("maxBytes" in lastParams), "https://example.com/api|false|false", "fetch passes only the options given");
phone.fetch("https://example.com/api", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{\"a\":1}", maxBytes: 100, timeoutMs: 30000 });
eq(lastParams.method + "|" + lastParams.headers["Content-Type"] + "|" + lastParams.body + "|" + lastParams.maxBytes, "POST|application/json|{\"a\":1}|100", "fetch parameters");
lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
eq(lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt, 60000, "fetch of 30 s gets 60 s");
g.fake.phone["web.fetch"] = capture({ rendered: true, url: "https://example.com/app", title: "App", ready: "selector",
    contentType: "text/html; charset=utf-8", bodyEncoding: "utf8", body: "<html><body><ul id=\"list\"><li>1</li></ul></body></html>",
    htmlBytes: 52, bytes: 52, truncated: false });
var rendered = phone.fetch("https://example.com/app", { render: true, waitFor: "#list li", idleMs: 0, timeoutMs: 30000 });
eq(rendered.rendered + "|" + rendered.ready + "|" + rendered.title, "true|selector|App", "render returns the page as read");
eq(lastParams.render + "|" + lastParams.waitFor + "|" + lastParams.idleMs + "|" + ("target" in lastParams) + "|" + ("method" in lastParams),
    "true|#list li|0|false|false", "render passes its options and only those given");
lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
eq(lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt, 90000, "a render of 30 s gets time to read and send the page");
phone.fetch("https://example.com/app", { render: true, target: "gateway", maxBytes: 20971520 });
eq(lastParams.target + "|" + lastParams.maxBytes, "gateway|20971520", "render to the gateway");

// Bodies the phone deflated (zlib in base64) come back inflated. The vectors
// were made with Python's zlib: one per block type (stored, fixed, dynamic).
var deflated = function(body, inflatedEncoding, extra) {
    var r = { status: 200, url: "https://example.com/z", compression: "deflate", bodyEncoding: "base64",
        inflatedEncoding: inflatedEncoding, body: body, bytes: 0, truncated: false };
    for (var k in extra || {}) r[k] = extra[k];
    return r;
};
g.fake.phone["web.fetch"] = capture(deflated("eNp7M7XjdetUhfLUJL201JLkDIUP8ydsVHgzKjoqOio6KjoqOio6KjoqOio6KkqUKABKagSs", "utf8"));
var fz = phone.fetch("https://example.com/z");
eq(fz.body, "\uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 \uc548\ub155 web.fetch \ud83d\udc31 ", "fetch inflates text, emoji and Hangul included");
eq(fz.bodyEncoding + "|" + fz.compression + "|" + fz.decompressed, "utf8|deflate|true", "an inflated result says it was compressed");
eq("compress" in lastParams, false, "compress is left to the phone's default unless given");
phone.fetch("https://example.com/z", { compress: "none" });
eq(lastParams.compress, "none", "compress none is passed on");
g.fake.phone["web.fetch"] = capture(deflated("eNqNWMtyE0EM/JX9tcWeJA4pu/AmpHIPVVw5hBtVHLhDFRzyTfHyD3g90oy6JdkcEnt3ZvRoSS2N55fPh08vw/V4Xx7Hp+Hv86/Dz9fD84/525/j9+HDQ3kow1W5X924tXW5ujsec+/ffn+fv345PgxT2U67/XBdtpvpaWoH1uXjZqVSVzfj+/1oDunucbve7zbr4bHcTbvt7SS2yGGVJcdvd+9UW9s/V9dkh4pla40ABUE1q45q6LJDV+qb+r/p00XRKx9iry7qJ2Oiz2IOYMP2NBlibwVGNgsKHc/+jcT9BxJqVdVgEWAbKEr6Wk1GTFSsPHYL4/RrstHhBl3TdUI6ltExlPQJ93J0GIdYthpyQk52Shh66nQIW2Jg5MWkTBVllwSrQQMJQ4VWVYtF8KD+1dOynQuILbHJH0dCfVi8bdLENtAvGjBEmEGsnatc9/UkwvNYsu1Y356VAz9TmmXH1HdGUey2OSKIsAQAJUnybr4tShXsyRQCjJIvsIJYo8tddE9tx4A93zO6i+n2ZB2Vh64KfufrN6vPWlmanQilBbB5srxUC0SzR4BaEXrcRJF2IIbmFGgi1rP1ZqsuiVQWfCRPUZX3bmZwciMeCbKaqTp9zZ2nQoAqE0XRZLPPtEOLJXIGc0k2+fQ852ztqMUzElQiRITyXR+J2VEr+c7KWibl0eYVWxQSpAoXshnSkOrHPUo91VQfuIxAiZdwnHK5TjhVpX4595hyj7RfGEqJwnAUs90Q4r686AaJS8n4mvQKyVs3pnEZWD5L0yGkIRpoZrwvuDYs20AEnYkrZrHQWukiDCKTqVoOwZQVhZOxRpM8g0KXA6cw13GEcbFVH5e/VtBEW2FfY3Diq0ZaUTFF2lGEp3bYSNntJhznJ4LOU2GtTWZKaw3yP82qCJw0B+SMpBekI1s8GKAzjvEoUVPSjd1mnUk/DgsoGYkJPdtbctojL9wFiC5COIV1sUEuyFa6fi9htqOMKdUEyLxppZMYsl6b8nzskiswJQL+DuAoj6eX+L5kHPVjBoznXHZUfkn0o7ue5daoKbtKvogHdZD0UoW8EtEZjNrJeMT2/QNFkKUK", "utf8"));
eq(phone.fetch("https://example.com/z").body, "\uc548\ub155 gateway \ud130\ubbf8\ub124\uc774\ud130 queue fetch \ud130\ubbf8\ub124\uc774\ud130 deflate \ud130\ubbf8\ub124\uc774\ud130 \uace0\uc591\uc774 sensor genisys deflate device fetch chakra \uace0\uc591\uc774 genisys android welsonjs queue device deflate chakra job sensor welsonjs \uc548\ub155 chakra genisys \ud130\ubbf8\ub124\uc774\ud130 chakra job gateway android deflate fetch job android fetch fetch welsonjs android \uc548\ub155 \uc548\ub155 device android android genisys deflate genisys chakra fetch chakra android deflate android gateway queue chakra sensor \uace0\uc591\uc774 \uace0\uc591\uc774 chakra android \ud130\ubbf8\ub124\uc774\ud130 chakra job gateway genisys queue job android android gateway welsonjs queue gateway deflate \uc548\ub155 \uc548\ub155 genisys \uc548\ub155 \uace0\uc591\uc774 \ud130\ubbf8\ub124\uc774\ud130 queue welsonjs gateway queue deflate gateway device \ud130\ubbf8\ub124\uc774\ud130 queue android device device \ud130\ubbf8\ub124\uc774\ud130 android genisys gateway genisys \ud130\ubbf8\ub124\uc774\ud130 queue deflate job genisys sensor fetch job queue job \uc548\ub155 deflate genisys device genisys \ud130\ubbf8\ub124\uc774\ud130 android \uc548\ub155 chakra welsonjs fetch chakra deflate device queue sensor queue sensor gateway fetch device welsonjs \uc548\ub155 \ud130\ubbf8\ub124\uc774\ud130 fetch fetch queue deflate gateway genisys job welsonjs chakra queue sensor \uc548\ub155 queue android queue gateway \ud130\ubbf8\ub124\uc774\ud130 sensor welsonjs gateway \uace0\uc591\uc774 queue gateway android fetch welsonjs \uace0\uc591\uc774 android \ud130\ubbf8\ub124\uc774\ud130 \ud130\ubbf8\ub124\uc774\ud130 gateway device android \ud130\ubbf8\ub124\uc774\ud130 genisys welsonjs \uc548\ub155 sensor job genisys chakra \ud130\ubbf8\ub124\uc774\ud130 \uc548\ub155 queue deflate gateway device \uace0\uc591\uc774 job android genisys \uace0\uc591\uc774 genisys fetch device queue deflate chakra android \ud130\ubbf8\ub124\uc774\ud130 \uc548\ub155 android \uace0\uc591\uc774 fetch job welsonjs android job queue android genisys deflate job gateway android device \uc548\ub155 deflate android sensor device device \ud130\ubbf8\ub124\uc774\ud130 \ud130\ubbf8\ub124\uc774\ud130 queue device gateway gateway device job android welsonjs job deflate sensor android \uace0\uc591\uc774 device deflate queue android welsonjs device gateway sensor fetch sensor deflate sensor queue welsonjs fetch fetch fetch queue \ud130\ubbf8\ub124\uc774\ud130 \uc548\ub155 \uace0\uc591\uc774 genisys fetch gateway queue sensor \ud130\ubbf8\ub124\uc774\ud130 \uace0\uc591\uc774 gateway deflate device gateway fetch \ud130\ubbf8\ub124\uc774\ud130 \ud130\ubbf8\ub124\uc774\ud130 gateway queue \uace0\uc591\uc774 android \uc548\ub155 deflate genisys device sensor fetch gateway queue \uace0\uc591\uc774 gateway device gateway deflate sensor \uace0\uc591\uc774 \uace0\uc591\uc774 fetch queue queue gateway \uace0\uc591\uc774 queue \ud130\ubbf8\ub124\uc774\ud130 deflate job queue deflate android deflate deflate \ud130\ubbf8\ub124\uc774\ud130 device queue queue sensor android sensor android chakra deflate queue deflate device gateway \ud130\ubbf8\ub124\uc774\ud130 welsonjs \ud130\ubbf8\ub124\uc774\ud130 \uace0\uc591\uc774 \ud130\ubbf8\ub124\uc774\ud130 job android \uc548\ub155 fetch \uc548\ub155 sensor \uace0\uc591\uc774 job gateway \uc548\ub155 sensor fetch deflate \uace0\uc591\uc774 gateway \ud130\ubbf8\ub124\uc774\ud130 genisys chakra android \uc548\ub155 device \uc548\ub155 \uace0\uc591\uc774 android chakra fetch \uace0\uc591\uc774 android \uace0\uc591\uc774 \ud130\ubbf8\ub124\uc774\ud130 genisys device chakra android genisys android welsonjs queue android device chakra sensor genisys job device queue job \uace0\uc591\uc774 \uc548\ub155 welsonjs \uc548\ub155 chakra chakra \ud130\ubbf8\ub124\uc774\ud130 queue genisys queue job gateway deflate job deflate welsonjs \ud130\ubbf8\ub124\uc774\ud130 deflate sensor queue genisys sensor \uc548\ub155 gateway welsonjs gateway sensor sensor queue \uc548\ub155 gateway queue deflate android job job deflate \uc548\ub155 \uace0\uc591\uc774 sensor queue device android android \uc548\ub155 job \uc548\ub155 device chakra android \uc548\ub155 welsonjs queue deflate \uace0\uc591\uc774 genisys job welsonjs queue \uc548\ub155 \uc548\ub155 sensor android queue \uace0\uc591\uc774 \uc548\ub155 job job job chakra device gateway device \ud130\ubbf8\ub124\uc774\ud130 job job deflate android \uc548\ub155 \uc548\ub155 gateway \ud130\ubbf8\ub124\uc774\ud130 gateway device gateway job genisys queue gateway device gateway android device genisys welsonjs \uace0\uc591\uc774 \uc548\ub155 device chakra gateway genisys fetch android deflate job genisys device sensor sensor gateway chakra device fetch genisys chakra device gateway deflate android \ud130\ubbf8\ub124\uc774\ud130 gateway gateway device \uc548\ub155 device sensor \uace0\uc591\uc774 deflate \uc548\ub155 \ud130\ubbf8\ub124\uc774\ud130 welsonjs genisys fetch android gateway gateway sensor \ud130\ubbf8\ub124\uc774\ud130 queue \uc548\ub155 gateway \ud130\ubbf8\ub124\uc774\ud130 sensor genisys device queue queue \uace0\uc591\uc774 \ud130\ubbf8\ub124\uc774\ud130 deflate \uc548\ub155 android genisys genisys gateway sensor device \uace0\uc591\uc774 welsonjs \uace0\uc591\uc774 sensor chakra genisys job fetch fetch job \uc548\ub155 \uc548\ub155 \ud130\ubbf8\ub124\uc774\ud130 \ud130\ubbf8\ub124\uc774\ud130 \uace0\uc591\uc774 \uace0\uc591\uc774 device deflate deflate job device job \uace0\uc591\uc774 deflate \ud130\ubbf8\ub124\uc774\ud130 chakra gateway device deflate fetch welsonjs gateway deflate genisys \ud130\ubbf8\ub124\uc774\ud130 fetch job \uc548\ub155 gateway \uace0\uc591\uc774 fetch device gateway android android device \ud130\ubbf8\ub124\uc774\ud130 sensor device queue sensor android job \uc548\ub155 sensor fetch genisys welsonjs \ud130\ubbf8\ub124\uc774\ud130 chakra gateway deflate welsonjs fetch welsonjs \uace0\uc591\uc774 genisys queue \ud130\ubbf8\ub124\uc774\ud130 job welsonjs job \ud130\ubbf8\ub124\uc774\ud130 device genisys welsonjs", "dynamic Huffman block");
g.fake.phone["web.fetch"] = capture(deflated("eAEBIwDc/3BsYWluIHN0b3JlZCBibG9jaywgbm8gY29kZXMgYXQgYWxs6EUMlg==", "utf8"));
eq(phone.fetch("https://example.com/z").body, "plain stored block, no codes at all", "stored block");
g.fake.phone["web.fetch"] = capture(deflated("eAFLTEpOhCGFjNScnHxkEgCs/ws1", "utf8"));
eq(phone.fetch("https://example.com/z").body, "abcabcabcabc hello hello hello", "fixed Huffman block");
g.fake.phone["web.fetch"] = capture(deflated("eNrtwTEBAAAAwqD1T20ND6AAAIB3Awu4AAE=", "base64"));
var zb = phone.fetch("https://example.com/z");
eq(zb.bodyEncoding + "|" + zb.body.length + "|" + zb.body.substring(0, 8), "base64|4000|AAAAAAAA", "binary comes back as base64 of the inflated bytes");
g.fake.phone["web.fetch"] = capture(deflated("eNoB9AEL/nlCvfIhBvCEd2Lw88tNdk3HByBRFZoPifLG2srjRLsxEkX9b4TfmtfFs9B2rA6PU6c1bIiRPyD29y2wItJNCpba1DwWF8GpjngSngMnNxBl0JWGTxWtoLhGwcDrxTSK3Hma34SbrQXUoQrARB6q7rS0jvoLHwq9gOmYo1q6XqC9h5nBNQ1DnnGJeqdf3jE0pKpy4FYorG/minM9EWGhXY6uK7BC15WK7bHVlNbREtNPZgL03nEQ6ZOudCKSPX0XEWXcGQb2PVeZegrTGzquQIH0H7RxZT49V3qMQQP5zBmKf4nYGvKlABxAFz8ZI/cQLPqhUKEks8XHm7iHYajbP0EBwihbFb/rwhbcG77+odfW6wl9b4ok2XLaQg6mv4Y+7T/AN6M0AvJJeMcWLzLAWwyuPg069pGZLRJ6NjMfplwne1x/6MmBvMuz1irAeNNS1PdPzUxTMf734l9FiGVLoXaX04hvnQuJ9cNmWLh6pPdJ1vVp7w72JcwX73V4I2+Ce2GERl8SglYXoF3YLis8L4eVErbnrAMPq6nfwvgna/rIQKM9jCfdOeCAMb+85peHNq06/LQell1MW73oPzdIqdeZX+r2n1ojNlzItzOIisQbRRX1in61qs7lI7T+OU2KMzk5XmDVyEFKy2NXW2eAvZYP49DEM1/5HA==", "base64"));
eq(phone.fetch("https://example.com/z").body, "eUK98iEG8IR3YvDzy012TccHIFEVmg+J8sbayuNEuzESRf1vhN+a18Wz0HasDo9TpzVsiJE/IPb3LbAi0k0KltrUPBYXwamOeBKeAyc3EGXQlYZPFa2guEbBwOvFNIrceZrfhJutBdShCsBEHqrutLSO+gsfCr2A6ZijWrpeoL2HmcE1DUOecYl6p1/eMTSkqnLgViisb+aKcz0RYaFdjq4rsELXlYrtsdWU1tES009mAvTecRDpk650IpI9fRcRZdwZBvY9V5l6CtMbOq5AgfQftHFlPj1XeoxBA/nMGYp/idga8qUAHEAXPxkj9xAs+qFQoSSzxcebuIdhqNs/QQHCKFsVv+vCFtwbvv6h19brCX1viiTZctpCDqa/hj7tP8A3ozQC8kl4xxYvMsBbDK4+DTr2kZktEno2Mx+mXCd7XH/oyYG8y7PWKsB401LU90/NTFMx/vfiX0WIZUuhdpfTiG+dC4n1w2ZYuHqk90nW9WnvDvYlzBfvdXgjb4J7YYRGXxKCVhegXdguKzwvh5UStuesAw+rqd/C+Cdr+shAoz2MJ9054IAxv7zml4c2rTr8tB6WXUxbveg/N0ip15lf6vafWiM2XMi3M4iKxBtFFfWKfrWqzuUjtP45TYozOTleYNXIQUrLY1dbZ4C9lg/j0MQ=", "random bytes round-trip");
eq(phone.fetch("https://example.com/z", { decompress: false }).body, "eNoB9AEL/nlCvfIhBvCEd2Lw88tNdk3HByBRFZoPifLG2srjRLsxEkX9b4TfmtfFs9B2rA6PU6c1bIiRPyD29y2wItJNCpba1DwWF8GpjngSngMnNxBl0JWGTxWtoLhGwcDrxTSK3Hma34SbrQXUoQrARB6q7rS0jvoLHwq9gOmYo1q6XqC9h5nBNQ1DnnGJeqdf3jE0pKpy4FYorG/minM9EWGhXY6uK7BC15WK7bHVlNbREtNPZgL03nEQ6ZOudCKSPX0XEWXcGQb2PVeZegrTGzquQIH0H7RxZT49V3qMQQP5zBmKf4nYGvKlABxAFz8ZI/cQLPqhUKEks8XHm7iHYajbP0EBwihbFb/rwhbcG77+odfW6wl9b4ok2XLaQg6mv4Y+7T/AN6M0AvJJeMcWLzLAWwyuPg069pGZLRJ6NjMfplwne1x/6MmBvMuz1irAeNNS1PdPzUxTMf734l9FiGVLoXaX04hvnQuJ9cNmWLh6pPdJ1vVp7w72JcwX73V4I2+Ce2GERl8SglYXoF3YLis8L4eVErbnrAMPq6nfwvgna/rIQKM9jCfdOeCAMb+85peHNq06/LQell1MW73oPzdIqdeZX+r2n1ojNlzItzOIisQbRRX1in61qs7lI7T+OU2KMzk5XmDVyEFKy2NXW2eAvZYP49DEM1/5HA==", "decompress false keeps the body deflated");
g.fake.phone["web.fetch"] = capture(deflated("eNpLzkhNzi4uzVUoSS0uUUhG5gEAkwcKhg==", "utf8"));
throwsReason(function() { phone.fetch("https://example.com/z"); }, "MALFORMED_RESPONSE", "a bad checksum is refused");
g.fake.phone["web.fetch"] = capture(deflated("eJzLSM3JyQcABiwCFQ==".replace("eJ", "eK"), "utf8"));
throwsReason(function() { phone.fetch("https://example.com/z"); }, "MALFORMED_RESPONSE", "a bad zlib header is refused");
g.fake.phone["web.fetch"] = capture(deflated("@@@@", "utf8"));
throwsReason(function() { phone.fetch("https://example.com/z"); }, "MALFORMED_RESPONSE", "bad base64 is refused");
throwsReason(function() { Genisys.zlibInflate([120, 218, 99, 96, 24, 5, 163, 96, 20, 12, 119, 0, 0, 3, 232, 0, 1], 100); },
    "PAYLOAD_TOO_LARGE", "inflating stops at the limit");
g.fake.phone["web.fetch"] = capture({ status: 200, url: "https://example.com/api", compression: "none", bodyEncoding: "utf8", body: "{}", bytes: 2, truncated: false });
eq(phone.fetch("https://example.com/api").body + "|" + ("decompressed" in phone.fetch("https://example.com/api")), "{}|false", "a plain body is left as it is");
g.fake.phone["device.getNetworkInfo"] = capture({ local: { connected: true, transports: ["cellular"] }, public: { ip: "203.0.113.9", country: "KR", asn: 4766 } });
eq(phone.getNetworkInfo().public.asn, 4766, "getNetworkInfo");
eq("includePublic" in lastParams, false, "getNetworkInfo passes only the options given");
phone.getNetworkInfo({ includePublic: false });
eq(lastParams.includePublic, false, "getNetworkInfo can skip the public part");
g.fake.phone["device.scanBluetooth"] = capture({ count: 1, types: { classic: 0, le: 0, dual: 1, unknown: 0 }, devices: [{ address: "AA:BB:CC:DD:EE:FF", type: "dual", rssi: -48 }] });
eq(phone.scanBluetooth({ durationMs: 5000, ble: false, pairOnFind: true }).devices[0].type + "|" + lastParams.durationMs + "|" + lastParams.ble
    + "|" + ("pairOnFind" in lastParams), "dual|5000|false|false", "scanBluetooth passes only its options");
g.fake.phone["device.scanWifi"] = capture({ count: 1, fresh: true, bands: { "2.4": 0, "5": 1, "6": 0, "60": 0, other: 0 }, networks: [{ ssid: "home-5g", band: "5", channel: 36, security: "wpa3-personal" }] });
eq(phone.scanWifi({ timeoutMs: 4000, includeHidden: false, connect: true }).networks[0].channel + "|" + lastParams.timeoutMs + "|" + lastParams.includeHidden
    + "|" + ("connect" in lastParams), "36|4000|false|false", "scanWifi passes only its options");
g.fake.phone["device.getCellInfo"] = capture({ generation: "4G", cells: [{ type: "lte", registered: true, cellId: 12345 }], missing: [] });
eq(phone.getCellInfo({ maxCells: 4, timeoutMs: 0, carrier: true }).cells[0].cellId + "|" + lastParams.maxCells + "|" + lastParams.timeoutMs
    + "|" + ("carrier" in lastParams), "12345|4|0|false", "getCellInfo passes only its options");
g.fake.phone["device.scanCode"] = capture({ found: true, format: "qr", kind: "url", text: "https://example.com", eventQueued: false });
eq(phone.scanCode({ timeoutMs: 10000, camera: "front", formats: "qr", sendEvent: false, keep: true }).kind + "|" + lastParams.camera + "|"
    + lastParams.formats + "|" + lastParams.sendEvent + "|" + ("keep" in lastParams), "url|front|qr|false|false", "scanCode passes only its options");
g.fake.phone["device.pressNotificationAction"] = capture({ pressed: true, key: "k1", index: 1, action: "Mark as read" });
phone.pressNotificationAction("k1", "Mark as read");
eq(lastParams.action + "|" + ("index" in lastParams), "Mark as read|false", "pressNotificationAction by title");
phone.pressNotificationAction("k1", 1);
eq(lastParams.index + "|" + ("action" in lastParams), "1|false", "pressNotificationAction by index");
throwsReason(function() { phone.pressNotificationAction("k1"); }, "INVALID_PARAMS", "pressNotificationAction needs a button");
g.fake.phone["device.openNotification"] = capture({ opened: true, key: "k1", packageName: "com.kakao.talk" });
eq(phone.openNotification("k1").packageName + "|" + lastParams.key, "com.kakao.talk|k1", "openNotification");
g.fake.phone["device.getSoundStatus"] = capture({ ringerMode: "vibrate", silent: true });
eq(phone.getSoundStatus().silent, true, "getSoundStatus");
g.fake.phone["device.setVolume"] = capture({ stream: "ring", level: 7, max: 15, percent: 47 });
phone.setVolume("ring", null, { percent: 47 });
eq(lastParams.percent + "|" + ("level" in lastParams) + "|" + lastParams.stream, "47|false|ring", "setVolume by percent");
g.fake.phone["device.vibrate"] = capture({ vibrated: true, totalMs: 500, pulses: 2 });
phone.vibrate({ pattern: [200, 100, 300] });
eq(lastParams.pattern + "|" + ("durationMs" in lastParams), "200,100,300|false", "vibrate with a pattern");
g.fake.phone["device.moveFile"] = capture({ moved: true, root: "app", path: "a.txt", toRoot: "downloads", toPath: "b.txt" });
phone.moveFile("a.txt", "b.txt", { toRoot: "downloads", overwrite: true });
eq(lastParams.path + "|" + lastParams.toPath + "|" + lastParams.toRoot + "|" + lastParams.overwrite + "|" + ("root" in lastParams),
    "a.txt|b.txt|downloads|true|false", "moveFile");
g.fake.phone["device.copyFile"] = capture({ copied: true, size: 3 });
eq(phone.copyFile("a.txt", "c.txt").size + "|" + lastParams.toPath, "3|c.txt", "copyFile");
throwsReason(function() { phone.copyFile("a.txt", "../c.txt"); }, "INVALID_PARAMS", "copyFile checks toPath");
g.fake.phone["device.makeDirectory"] = capture({ created: true, root: "app", path: "x/y" });
eq(phone.makeDirectory("x/y").created, true, "makeDirectory");
g.fake.phone["device.deleteFile"] = capture({ deleted: true, root: "app", path: "x", files: 2 });
phone.deleteFile("x", { recursive: true });
eq(lastParams.recursive, true, "deleteFile recursive");
g.fake.phone["device.readNfc"] = capture({ id: "04a1b2", idBytes: 3, techs: ["NfcA", "Ndef"], nfcA: { atqa: "4400", sak: 0 }, ndef: { recordCount: 1, records: [{ kind: "uri", uri: "https://example.com" }] } });
eq(phone.readNfc({ timeoutMs: 5000, includePayload: false, write: true }).ndef.records[0].uri + "|" + lastParams.timeoutMs + "|" + lastParams.includePayload
    + "|" + ("write" in lastParams), "https://example.com|5000|false|false", "readNfc passes only its options");
g.fake.phone["device.notify"] = capture({ shown: true, id: 7 });
eq(phone.notify("Build done", "All passed", { id: 7, importance: "high" }).id, 7, "notify");
eq(lastParams.title + "|" + lastParams.text + "|" + lastParams.id + "|" + lastParams.importance, "Build done|All passed|7|high", "notify parameters");
phone.notify("Hi");
eq(lastParams.title + "|" + ("text" in lastParams) + "|" + ("id" in lastParams) + "|" + ("importance" in lastParams), "Hi|false|false|false", "notify passes only what is given");
g.fake.phone["device.cancelNotification"] = capture({ cancelled: true, id: 7 });
eq(phone.cancelNotification(7).cancelled + "|" + lastParams.id, "true|7", "cancelNotification");
g.fake.phone["device.toast"] = capture({ shown: true, duration: "long" });
eq(phone.toast("Hello", "long").shown + "|" + lastParams.text + "|" + lastParams.duration, "true|Hello|long", "toast");
phone.toast("Hi");
eq("duration" in lastParams, false, "toast passes only what is given");
g.fake.phone["device.speak"] = capture({ queued: true, utteranceId: "genisys-1", language: "ko-KR", done: false });
eq(phone.speak("\uC548\uB155\uD558\uC138\uC694", { language: "ko-KR", rate: 120, queue: "add" }).language, "ko-KR", "speak");
eq(lastParams.text + "|" + lastParams.language + "|" + lastParams.rate + "|" + lastParams.queue + "|" + ("pitch" in lastParams) + "|" + ("waitMs" in lastParams),
    "\uC548\uB155\uD558\uC138\uC694|ko-KR|120|add|false|false", "speak passes only what is given");
lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
eq(lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt, 60000, "speak without a wait keeps the default lifetime");
phone.speak("long one", { waitMs: 60000 });
lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
eq(lastParams.waitMs + "|" + (lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt), "60000|90000", "speak keeps the job alive past its wait");
g.fake.phone["device.speak"] = function() { return { error: { code: -32019, message: "the text-to-speech engine has no voice for xx-YY", data: { reason: "NOT_AVAILABLE" } } }; };
throwsReason(function() { phone.speak("hi", { language: "xx-YY" }); }, "NOT_AVAILABLE", "a missing voice throws NOT_AVAILABLE");
g.fake.phone["device.stopSpeaking"] = capture({ stopped: true });
eq(phone.stopSpeaking().stopped, true, "stopSpeaking");
// --- phone features -------------------------------------------------------------------------------
g.fake.phone["device.getClipboard"] = capture({ text: "copied", empty: false, truncated: false, length: 6 });
eq(phone.getClipboard(), "copied", "getClipboard returns the text");
eq("foreground" in lastParams, false, "getClipboard passes only what is given");
phone.getClipboard({ foreground: false });
eq(lastParams.foreground, false, "getClipboard can stay in the background");
g.fake.phone["device.setClipboard"] = capture({ set: true, length: 3 });
eq(phone.setClipboard("abc", { sensitive: true }).set + "|" + lastParams.text + "|" + lastParams.sensitive, "true|abc|true", "setClipboard");
g.fake.phone["device.getStatus"] = capture({ battery: { level: 80, charging: true }, screenOn: false, locked: true });
eq(phone.getStatus().battery.level, 80, "getStatus");
g.fake.phone["device.getInfo"] = capture({ model: "Pixel 8", sdkInt: 35 });
eq(phone.getInfo().model, "Pixel 8", "getInfo");
g.fake.phone["device.listApps"] = capture({ count: 1, total: 1, apps: [{ packageName: "com.example.app", label: "Example" }] });
eq(phone.listApps("exam", 5)[0].packageName + "|" + lastParams.query + "|" + lastParams.limit, "com.example.app|exam|5", "listApps returns the apps");
phone.listApps();
eq(("query" in lastParams) + "|" + ("limit" in lastParams), "false|false", "listApps passes only what is given");
g.fake.phone["device.launchApp"] = capture({ launched: true, "package": "com.example.app" });
eq(phone.launchApp("com.example.app").launched + "|" + lastParams["package"] + "|" + ("uri" in lastParams), "true|com.example.app|false", "launchApp");
phone.launchApp("com.example.app", "example://orders/7");
eq(lastParams["package"] + "|" + lastParams.uri, "com.example.app|example://orders/7", "launchApp with a deep link");
phone.launchApp("com.example.app", { ttlMs: 60000 });
eq("uri" in lastParams, false, "launchApp(package, opts) still works");
g.fake.phone["device.vibrate"] = capture({ vibrated: true, totalMs: 1300 });
eq(phone.vibrate({ durationMs: 500, repeat: 2 }).totalMs + "|" + lastParams.repeat + "|" + ("pauseMs" in lastParams), "1300|2|false", "vibrate");
g.fake.phone["device.wakeScreen"] = capture({ woken: true, wasOn: false, locked: true });
eq(phone.wakeScreen(5000).locked + "|" + lastParams.durationMs, "true|5000", "wakeScreen does not unlock");
g.fake.phone["device.findContacts"] = capture({ count: 1, contacts: [{ id: 1, name: "Kim", phones: [{ type: "mobile", number: "010-1234-5678" }] }] });
eq(phone.findContacts("Kim", { includeEmails: true })[0].name + "|" + lastParams.query + "|" + lastParams.includeEmails + "|" + ("limit" in lastParams),
    "Kim|Kim|true|false", "findContacts returns the contacts");
g.fake.phone["device.findContacts"] = function() { return { error: { code: -32018, message: "Allow contacts", data: { reason: "PERMISSION_DENIED" } } }; };
throwsReason(function() { phone.findContacts("Kim"); }, "PERMISSION_DENIED", "findContacts without the permission");
g.fake.phone["device.getRecentNotifications"] = capture({ count: 1, more: false, notifications: [{ packageName: "com.kakao.talk", title: "Kim", text: "hi", active: true }] });
eq(phone.getRecentNotifications({ limit: 5, "package": "com.kakao.talk", includeRemoved: true })[0].title + "|" + lastParams.limit + "|" + lastParams["package"]
    + "|" + lastParams.includeRemoved + "|" + ("includeOngoing" in lastParams) + "|" + ("includeText" in lastParams),
    "Kim|5|com.kakao.talk|true|false|false", "getRecentNotifications returns the notifications");
g.fake.phone["device.getRecentNotifications"] = capture({ count: 0, more: false, notifications: [] });
eq(phone.getRecentNotifications().length + "|" + ("limit" in lastParams), "0|false", "getRecentNotifications with no options");
g.fake.phone["device.getRecentNotifications"] = function() { return { error: { code: -32018, message: "notification access is off", data: { reason: "PERMISSION_DENIED" } } }; };
throwsReason(function() { phone.getRecentNotifications(); }, "PERMISSION_DENIED", "getRecentNotifications without notification access");
g.fake.phone["device.replyNotification"] = capture({ replied: true, key: "0|com.kakao.talk|1" });
eq(phone.replyNotification("0|com.kakao.talk|1", "on my way").replied + "|" + lastParams.key + "|" + lastParams.text,
    "true|0|com.kakao.talk|1|on my way", "replyNotification sends one reply");
g.fake.phone["device.replyNotification"] = function() { return { error: { code: -32004, message: "wait", data: { reason: "RATE_LIMITED" } } }; };
throwsReason(function() { phone.replyNotification("k", "again"); }, "RATE_LIMITED", "replyNotification past its limit");
g.fake.phone["device.replyNotification"] = function() { return { error: { code: -32019, message: "no reply button", data: { reason: "NOT_AVAILABLE" } } }; };
throwsReason(function() { phone.replyNotification("k", "x"); }, "NOT_AVAILABLE", "replyNotification without a reply button");
g.fake.phone["device.dismissNotification"] = capture({ dismissed: true, key: "k" });
eq(phone.dismissNotification("k").dismissed + "|" + lastParams.key, "true|k", "dismissNotification");
g.fake.phone["device.listCalendars"] = capture({ count: 1, calendars: [{ id: 3, name: "Work", writable: true }] });
eq(phone.listCalendars()[0].name, "Work", "listCalendars");
g.fake.phone["device.getCalendarEvents"] = capture({ from: 1, to: 2, count: 1, more: false, events: [{ title: "Lunch", start: 1 }] });
eq(phone.getCalendarEvents(1000, 2000, { limit: 5 })[0].title + "|" + lastParams.from + "|" + lastParams.to + "|" + lastParams.limit + "|" + ("calendarId" in lastParams),
    "Lunch|1000|2000|5|false", "getCalendarEvents");
g.fake.phone["device.getCalendarEvents"] = function() { return { error: { code: -32018, message: "Allow calendar", data: { reason: "PERMISSION_DENIED" } } }; };
throwsReason(function() { phone.getCalendarEvents(1, 2); }, "PERMISSION_DENIED", "getCalendarEvents without the permission");
g.fake.phone["device.addCalendarEvent"] = capture({ added: true, eventId: 9, calendarId: 3 });
eq(phone.addCalendarEvent({ title: "Meet", start: 10, end: 20, timeZone: "Asia/Seoul", ignored: 1 }).eventId + "|" + lastParams.title + "|" + lastParams.timeZone + "|" + ("ignored" in lastParams) + "|" + ("allDay" in lastParams),
    "9|Meet|Asia/Seoul|false|false", "addCalendarEvent sends only known fields");
g.fake.phone["device.getCallLog"] = capture({ count: 1, calls: [{ number: "010", type: "missed" }] });
eq(phone.getCallLog({ type: "missed" })[0].type + "|" + lastParams.type + "|" + ("limit" in lastParams), "missed|missed|false", "getCallLog");
g.fake.phone["device.listFiles"] = capture({ root: "app", path: "", count: 1, more: false, files: [{ name: "a.txt", directory: false }] });
eq(phone.listFiles()[0].name + "|" + ("path" in lastParams) + "|" + ("root" in lastParams), "a.txt|false|false", "listFiles at the top");
phone.listFiles("docs", { root: "downloads" });
eq(lastParams.path + "|" + lastParams.root, "docs|downloads", "listFiles with a root and a path");
g.fake.phone["device.readFile"] = capture({ root: "app", path: "a.txt", size: 2, offset: 0, length: 2, eof: true, encoding: "utf8", data: "hi" });
eq(phone.readFile("a.txt", { encoding: "utf8" }).data + "|" + lastParams.encoding + "|" + ("offset" in lastParams), "hi|utf8|false", "readFile");
g.fake.phone["device.writeFile"] = capture({ written: true, root: "app", path: "a.txt", size: 2 });
eq(phone.writeFile("a.txt", "hi", { append: true }).written + "|" + lastParams.data + "|" + lastParams.append, "true|hi|true", "writeFile");
g.fake.phone["device.writeFile"] = function() { return { error: { code: -32010, message: "file exists", data: { reason: "ACTION_FAILED" } } }; };
throwsReason(function() { phone.writeFile("a.txt", "x"); }, "ACTION_FAILED", "writeFile keeps an existing file");
var callsBefore = g.fake.calls.length, badPaths = ["../secret", "a/../../b", "/etc/passwd", "C:\\Windows\\win.ini", "a\\b", "file:a", "a//b", "./a", "", "a\u0000b"];
for (var bp = 0; bp < badPaths.length; bp++) {
    throwsReason((function(x) { return function() { phone.readFile(x); }; })(badPaths[bp]), "INVALID_PARAMS", "readFile refuses " + JSON.stringify(badPaths[bp]));
}
throwsReason(function() { phone.writeFile("../a", "x"); }, "INVALID_PARAMS", "writeFile refuses a path that leaves the root");
throwsReason(function() { phone.deleteFile("a/.."); }, "INVALID_PARAMS", "deleteFile refuses a path that leaves the root");
throwsReason(function() { phone.downloadFile("https://example.com/a", "../a"); }, "INVALID_PARAMS", "downloadFile refuses a path that leaves the root");
throwsReason(function() { phone.listFiles("../"); }, "INVALID_PARAMS", "listFiles refuses a path that leaves the root");
eq(g.fake.calls.length, callsBefore, "a refused path sends nothing");
g.fake.phone["device.listFiles"] = capture({ root: "app", path: "docs", count: 0, more: false, files: [] });
phone.listFiles("docs/");
eq(lastParams.path, "docs/", "listFiles takes a folder with a trailing /");
g.fake.phone["device.deleteFile"] = capture({ deleted: true, root: "app", path: "a.txt" });
eq(phone.deleteFile("a.txt").deleted, true, "deleteFile");
g.fake.phone["device.downloadFile"] = capture({ saved: true, root: "downloads", path: "a (1).pdf", bytes: 10, status: 200 });
eq(phone.downloadFile("https://example.com/a.pdf", "a.pdf", { root: "downloads", timeoutMs: 40000 }).path + "|" + lastParams.url + "|" + lastParams.timeoutMs,
    "a (1).pdf|https://example.com/a.pdf|40000", "downloadFile");
lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
eq(lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt, 70000, "downloadFile keeps the job alive past the download");
eq(lastParams.target + "|" + lastParams.root + "|" + ("name" in lastParams), "device|downloads|false", "downloadFile with a path saves on the phone");

// --- files stored at the gateway (R2) ------------------------------------------------------
var FID = "f_abcdefghijklmnopqrstuvwx";
g.fake.phone["device.downloadFile"] = capture({ stored: "gateway", fileId: FID, size: 2147483648, partial: true, truncated: true,
    downloadUrl: "https://gw.example.com/base/v1/devices/dev-1/files/" + FID });
var stored = phone.downloadFile("https://example.com/big.iso", null, { name: "big.iso", root: "downloads", overwrite: true, offset: 0, length: 4096 });
eq(stored.fileId + "|" + stored.truncated + "|" + lastParams.target + "|" + lastParams.name + "|" + ("root" in lastParams) + "|" + ("overwrite" in lastParams) + "|" + lastParams.length,
    FID + "|true|gateway|big.iso|false|false|4096", "downloadFile with no path goes to the gateway");
function lastPostedJob() {
    for (var i = g.fake.calls.length - 1; i >= 0; i--) if (g.fake.calls[i].method === "POST") return JSON.parse(g.fake.calls[i].body);
    return null;
}
lastJob = lastPostedJob();
eq(lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt, 1830000, "a 30-minute download keeps its job that long");
phone.downloadFile("https://example.com/big.iso", null, { timeoutMs: 21600000 });
lastJob = lastPostedJob();
eq(lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt, 3600000, "a job lives an hour at most, even for a 6-hour download");

var fileCalls = [];
var fileAnswer = null;
var gf = newGateway({ fileTransport: function(method, url, headers, timeoutMs, localPath) {
    fileCalls.push({ method: method, url: url, headers: headers, timeoutMs: timeoutMs, localPath: localPath });
    return fileAnswer;
} });
fileAnswer = { status: 200, bytes: 9, contentType: "application/x-iso9660-image", contentRange: null, body: "" };
var saved = gf.gw.saveStoredFile("dev-1", FID, "C:\\tmp\\big.iso");
eq(saved.bytes + "|" + saved.partial + "|" + saved.totalBytes + "|" + fileCalls[0].url + "|" + ("Range" in fileCalls[0].headers) + "|" + fileCalls[0].timeoutMs,
    "9|false|9|https://gw.example.com/base/v1/devices/dev-1/files/" + FID + "|false|600000", "saveStoredFile fetches the whole file");
eq(fileCalls[0].headers["CF-Access-Client-Secret"] + "|" + fileCalls[0].localPath, TOKEN + "|C:\\tmp\\big.iso", "saveStoredFile signs in with the service token");
fileAnswer = { status: 206, bytes: 100, contentType: "application/octet-stream", contentRange: "bytes 1000-1099/5000", body: "" };
saved = gf.gw.device("dev-1").saveStoredFile(FID, "part.bin", { offset: 1000, length: 100 });
eq(fileCalls[1].headers.Range + "|" + saved.partial + "|" + saved.offset + "|" + saved.totalBytes, "bytes=1000-1099|true|1000|5000", "saveStoredFile asks for a range");
gf.gw.saveStoredFile("dev-1", FID, "tail.bin", { offset: 4000 });
eq(fileCalls[2].headers.Range, "bytes=4000-", "an open range");
fileAnswer = { status: 416, bytes: 0, body: "" };
throwsReason(function() { gf.gw.saveStoredFile("dev-1", FID, "x", { offset: 9999 }); }, "RANGE_NOT_SATISFIABLE", "an offset past the end");
fileAnswer = { status: 404, bytes: 0, body: "{\"error\":{\"code\":\"NOT_FOUND\",\"message\":\"no such file\"}}" };
throwsReason(function() { gf.gw.saveStoredFile("dev-1", FID, "x"); }, "NOT_FOUND", "a file that is gone");
fileAnswer = { status: 302, bytes: 0, body: "" };
throwsReason(function() { gf.gw.saveStoredFile("dev-1", FID, "x"); }, "REDIRECTED", "Access turned the token away");
var gw2 = newGateway({ fileTransport: function() { var e = new Error("disk full"); e.localWrite = true; throw e; } });
throwsReason(function() { gw2.gw.saveStoredFile("dev-1", FID, "x"); }, "WRITE_FAILED", "a file that could not be saved here is not a network failure");
gw2 = newGateway({ fileTransport: function() { throw new Error("connection reset"); } });
throwsReason(function() { gw2.gw.saveStoredFile("dev-1", FID, "x"); }, "UNREACHABLE", "a failed fetch is UNREACHABLE");
throwsReason(function() { gf.gw.saveStoredFile("dev-1", "../etc", "x"); }, "INVALID_PARAMS", "a fileId that is not one");
throwsReason(function() { gf.gw.saveStoredFile("dev-1", FID, ""); }, "INVALID_PARAMS", "a local path is needed");
throwsReason(function() { gf.gw.saveStoredFile("dev-1", FID, "x", { length: 0 }); }, "INVALID_PARAMS", "length is 1 or more");
throwsReason(function() { gf.gw.listStoredFiles("dev-1", { limit: 0 }); }, "INVALID_PARAMS", "limit 1..1000");
gf.fake.next = { status: 200, body: JSON.stringify({ files: [{ fileId: FID }], cursor: "c/1=" }) };
eq(gf.gw.listStoredFiles("dev-1", { limit: 10, cursor: "a/b=" }).cursor, "c/1=", "listStoredFiles");
eq(gf.fake.calls[gf.fake.calls.length - 1].url, "https://gw.example.com/base/v1/devices/dev-1/files?limit=10&cursor=a%2Fb%3D", "listStoredFiles path and query");
gf.fake.next = { status: 200, body: "{\"deleted\":true}" };
eq(gf.gw.device("dev-1").deleteStoredFile(FID).deleted, true, "deleteStoredFile");
eq(gf.fake.calls[gf.fake.calls.length - 1].method + " " + gf.fake.calls[gf.fake.calls.length - 1].url,
    "DELETE https://gw.example.com/base/v1/devices/dev-1/files/" + FID, "deleteStoredFile path");
g.fake.phone["device.setAlarm"] = capture({ requested: true, hour: 7, minute: 30, days: "mon,fri", skipUi: true });
eq(phone.setAlarm(7, 30, { days: "mon,fri", label: "Up" }).requested + "|" + lastParams.hour + "|" + lastParams.days + "|" + lastParams.label + "|" + ("vibrate" in lastParams),
    "true|7|mon,fri|Up|false", "setAlarm");
g.fake.phone["device.setTimer"] = capture({ requested: true, seconds: 300, skipUi: true });
eq(phone.setTimer(300).seconds + "|" + lastParams.seconds, "300|300", "setTimer");
g.fake.phone["device.getNextAlarm"] = capture({ set: false, triggerAt: null, "package": null });
eq(phone.getNextAlarm().set, false, "getNextAlarm");
g.fake.phone["device.getForegroundApp"] = function() { return { error: { code: -32019, message: "accessibility is off", data: { reason: "NOT_AVAILABLE" } } }; };
throwsReason(function() { phone.getForegroundApp(); }, "NOT_AVAILABLE", "getForegroundApp with the service off");
g.fake.phone["device.setRingerMode"] = capture({ mode: "vibrate", previous: "normal" });
eq(phone.setRingerMode("vibrate").previous + "|" + lastParams.mode, "normal|vibrate", "setRingerMode");
g.fake.phone["device.setDoNotDisturb"] = function() { return { error: { code: -32018, message: "Allow Do Not Disturb access", data: { reason: "PERMISSION_DENIED" } } }; };
throwsReason(function() { phone.setDoNotDisturb("priority"); }, "PERMISSION_DENIED", "setDoNotDisturb without access");
g.fake.phone["device.getSystemSettings"] = capture({ brightness: 120, dndAccess: false });
eq(phone.getSystemSettings().brightness, 120, "getSystemSettings");
g.fake.phone["device.setSystemSettings"] = capture({ changed: ["brightness", "autoRotate"], previous: { brightness: 120, autoRotate: false } });
eq(phone.setSystemSettings({ brightness: 40, autoRotate: true, airplaneMode: true, use24Hour: null }).changed.join(",") + "|"
    + [lastParams.brightness, lastParams.autoRotate, "airplaneMode" in lastParams, "use24Hour" in lastParams].join(","),
    "brightness,autoRotate|40,true,false,false", "setSystemSettings passes only the settable fields");
g.fake.phone["runtime.evaluateJs"] = capture({ value: 42, durationMs: 5, console: [{ level: "log", message: "hi" }], consoleTruncated: false });
eq(phone.evaluateJs("console.log('hi'); 6 * 7").value + "|" + lastParams.script + "|" + ("timeoutMs" in lastParams) + "|" + ("console" in lastParams),
    "42|console.log('hi'); 6 * 7|false|false", "evaluateJs sends the script and leaves the defaults to the phone");
phone.evaluateJs("1", { timeoutMs: 90000, console: false });
eq(lastParams.timeoutMs + "|" + lastParams.console, "90000|false", "evaluateJs passes timeoutMs and console: false");
g.fake.phone["runtime.evaluateJs"] = function() { return { error: { code: -32020, message: "boom", data: { reason: "SCRIPT_ERROR", details: { code: "NODE_NOT_FOUND", stack: "at remote.js:1", console: [] } } } }; };
var scriptErr = null;
try { phone.evaluateJs("android.click('x')"); } catch (e) { scriptErr = e; }
eq(scriptErr && (scriptErr.reason + "|" + scriptErr.code + "|" + scriptErr.data.details.code), "SCRIPT_ERROR|-32020|NODE_NOT_FOUND", "evaluateJs reports a thrown script error with its details");
g.fake.phone["runtime.evaluateJs"] = function() { return { error: { code: -32018, message: "remote scripts are off on this phone", data: { reason: "PERMISSION_DENIED" } } }; };
throwsReason(function() { phone.evaluateJs("1"); }, "PERMISSION_DENIED", "evaluateJs while remote scripts are off");
g.fake.phone["device.mediaControl"] = capture({ sent: true, action: "next" });
eq(phone.mediaControl("next").action + "|" + lastParams.action, "next|next", "mediaControl");
g.fake.phone["device.getVolume"] = capture({ stream: "music", level: 5, max: 15 });
eq(phone.getVolume().max + "|" + ("stream" in lastParams), "15|false", "getVolume defaults to the phone's stream");
g.fake.phone["device.setVolume"] = capture({ stream: "ring", level: 3, max: 7 });
eq(phone.setVolume("ring", 3).level + "|" + lastParams.stream + "|" + lastParams.level + "|" + ("showUi" in lastParams), "3|ring|3|false", "setVolume");
g.fake.phone["device.sendSms"] = capture({ to: "+821012345678", parts: 1, sentParts: 1, status: "sent" });
eq(phone.sendSms("+82 10-1234-5678", "hello").status + "|" + lastParams.to + "|" + lastParams.text, "sent|+82 10-1234-5678|hello", "sendSms");
lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
eq(lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt, 60000, "sendSms keeps the job alive past the phone's wait for the send");
g.fake.phone["device.sendSms"] = function() { return { error: { code: -32004, message: "wait 120 s", data: { reason: "RATE_LIMITED" } } }; };
throwsReason(function() { phone.sendSms("01012345678", "x"); }, "RATE_LIMITED", "sendSms past its limit");
g.fake.phone["device.dial"] = capture({ opened: true, number: "01012345678", called: false });
eq(phone.dial("010-1234-5678").called + "|" + lastParams.number, "false|010-1234-5678", "dial never calls");
g.fake.phone["device.setTorch"] = capture({ on: false });
eq(phone.setTorch(false).on + "|" + lastParams.on, "false|false", "setTorch off");
phone.setTorch();
eq(lastParams.on, true, "setTorch defaults to on");
g.fake.phone["device.setTorch"] = capture({ on: true, blinking: true, level: 40, offAt: 1700000030000 });
eq(phone.setTorch(true, { level: 40, durationMs: 30000, blinkMs: 500, color: "red" }).blinking + "|" + lastParams.level + "|" + lastParams.durationMs
    + "|" + lastParams.blinkMs + "|" + ("color" in lastParams), "true|40|30000|500|false", "setTorch passes only its options");
g.fake.phone["device.getTorch"] = capture({ on: false, available: true });
eq(phone.getTorch().available, true, "getTorch");
g.fake.phone["signal.ggwaveSend"] = capture({ sent: true, protocol: "audible_fast", bytes: 5, durationMs: 2100, mediaVolume: 60 });
eq(phone.ggwaveSend("hello").durationMs + "|" + lastParams.text + "|" + ("protocol" in lastParams), "2100|hello|false", "ggwaveSend");
lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
check(lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt >= 60000, "ggwaveSend keeps the job alive while the sound plays");
phone.ggwaveSend(42, { protocol: "ultrasound_fast", volume: 50, loud: true });
eq([lastParams.text, lastParams.protocol, lastParams.volume, "loud" in lastParams].join(","), "42,ultrasound_fast,50,false", "ggwaveSend passes only its options");
phone.ggwaveSend("hi", { protocol: "mt_fast", payloadLength: 8, dss: true });
eq([lastParams.protocol, lastParams.payloadLength, lastParams.dss].join(","), "mt_fast,8,true", "ggwaveSend passes payloadLength and dss");
var hangul46 = "", jobsBeforeGgwave = g.fake.calls.length;
for (i = 0; i < 46; i++) hangul46 += "\uAC00";
throwsReason(function() { phone.ggwaveSend(hangul46 + "\uAC00"); }, "INVALID_PARAMS", "ggwaveSend counts UTF-8 bytes: 47 Hangul syllables (141 bytes) are too long");
eq(g.fake.calls.length, jobsBeforeGgwave, "and nothing is sent");
phone.ggwaveSend(hangul46);
eq(lastParams.text.length, 46, "46 Hangul syllables (138 bytes) go");
g.fake.phone["signal.ggwaveListen"] = capture({ listening: true, since: 1700000000000, received: 0, lastReceivedAt: null });
eq(phone.ggwaveListen().listening + "|" + lastParams.enabled, "true|true", "ggwaveListen defaults to on");
phone.ggwaveListen(false);
eq(lastParams.enabled, false, "ggwaveListen off");
g.fake.phone["signal.getGgwave"] = capture({ listening: false, since: null, received: 0, lastReceivedAt: null });
eq(phone.getGgwave().listening, false, "getGgwave");
g.fake.phone["signal.ggwaveListen"] = function() { return { error: { code: -32018, message: "no microphone", data: { reason: "PERMISSION_DENIED" } } }; };
throwsReason(function() { phone.ggwaveListen(); }, "PERMISSION_DENIED", "ggwaveListen without the microphone");
g.fake.phone["device.openSettings"] = capture({ opened: true, screen: "wifi" });
eq(phone.openSettings("wifi").screen + "|" + lastParams.screen, "wifi|wifi", "openSettings");
eq(Genisys.SETTINGS_SCREENS.length + "|" + Genisys.MEDIA_ACTIONS.length + "|" + Genisys.AUDIO_STREAMS.length, "15|6|6", "value lists");
g.fake.phone["sms.getRecent"] = function() { return { error: { code: -32018, message: "permission for READ_SMS is not granted on the device", data: { reason: "PERMISSION_DENIED" } } }; };
throwsReason(function() { phone.getRecentSms(); }, "PERMISSION_DENIED", "a refused permission throws PERMISSION_DENIED");
eq(Genisys.Reason.NOT_AVAILABLE, -32019, "NOT_AVAILABLE has its code");

// --- submit, status, cancel ----------------------------------------------------------------------
var handle = phone.submit("device.ping", {});
eq(handle.deviceId + "|" + (handle.correlationId === handle.id), "dev-1|true", "submit returns a handle");
eq(phone.status(handle.id).status, "done", "status");
eq(phone.cancel("job-x").response.error.data.reason, "CANCELLED", "cancel posts to .../cancel");
eq(g.fake.calls[g.fake.calls.length - 1].url, "https://gw.example.com/base/v1/devices/dev-1/jobs/job-x/cancel", "cancel URL");
throwsReason(function() { phone.status("../../v1/devices"); }, "INVALID_REQUEST", "a job id cannot change the path");

// --- finding a lost phone ------------------------------------------------------------------------
g.fake.phone["device.ring"] = capture({ ringing: true, until: 99 });
eq(phone.ring(60).until + "|" + lastParams.seconds, "99|60", "ring");
phone.ring();
eq(typeof lastParams.seconds, "undefined", "ring with the phone's default");
g.fake.phone["device.stopRing"] = capture({ stopped: true });
eq(phone.stopRing().stopped, true, "stopRing");
g.fake.phone["device.setLostMode"] = capture({ lostMode: true });
phone.setLostMode(true, "Lost phone", "010-0000-0000");
eq(lastParams.enabled + "|" + lastParams.message + "|" + lastParams.contact, "true|Lost phone|010-0000-0000", "setLostMode on");
phone.setLostMode(false);
eq(lastParams.enabled + "|" + ("message" in lastParams), "false|false", "setLostMode off sends no message");
g.fake.phone["device.lockNow"] = capture({ locked: true, method: "device_admin" });
eq(phone.lockNow().method, "device_admin", "lockNow");
g.fake.phone["device.setLocationReport"] = capture({ enabled: true });
phone.setLocationReport({ intervalMinutes: 30, lowBatteryPercent: 10, accuracy: "approximate" });
eq(lastParams.intervalMinutes + "|" + lastParams.lowBatteryPercent + "|" + lastParams.accuracy, "30|10|approximate", "setLocationReport");
g.fake.phone["device.takePhoto"] = capture({ camera: "front", stored: "gateway", fileId: "f_aaaaaaaaaaaaaaaaaaaaaaaa" });
eq(phone.takePhoto({ maxSide: 800, quality: 70 }).fileId + "|" + lastParams.maxSide + "|" + lastParams.quality + "|" + typeof lastParams.camera, "f_aaaaaaaaaaaaaaaaaaaaaaaa|800|70|undefined", "takePhoto leaves the camera to the phone (front)");
phone.takePhoto();
eq(typeof lastParams.maxSide + "|" + typeof lastParams.camera, "undefined|undefined", "takePhoto with the phone's defaults");
g.fake.phone["device.takePhoto"] = capture({ camera: "back", stored: "gateway", fileId: "f_bbbbbbbbbbbbbbbbbbbbbbbb" });
eq(phone.takePhoto({ camera: "back", maxSide: 2048, timeoutMs: 20000 }).camera + "|" + lastParams.camera + "|" + lastParams.maxSide + "|" + lastParams.timeoutMs, "back|back|2048|20000", "takePhoto with the rear camera");
lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
eq(lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt, 60000, "one photo keeps the usual job life");
g.fake.phone["device.takePhoto"] = capture({ camera: "back", stored: "gateway", fileId: "f_cccccccccccccccccccccccc", taken: 3,
    photos: [{ fileId: "f_cccccccccccccccccccccccc" }, { fileId: "f_dddddddddddddddddddddddd" }, { fileId: "f_eeeeeeeeeeeeeeeeeeeeeeee" }] });
var burst = phone.takePhoto({ camera: "back", count: 3, intervalMs: 500 });
eq(burst.photos.length + "|" + lastParams.count + "|" + lastParams.intervalMs, "3|3|500", "takePhoto passes a burst's count and interval");
lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
eq(lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt, 3 * (15000 + 500) + 30000, "a burst keeps the job alive for every photo");
phone.takePhoto({ count: 10, intervalMs: 30000, timeoutMs: 30000 });
lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
eq(lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt, 10 * 60000 + 30000, "the longest burst keeps the job alive for ten minutes and a half");
phone.takePhoto({ count: 1 });
eq(lastParams.count + "|" + typeof lastParams.intervalMs, "1|undefined", "count 1 is one photo");
eq(typeof phone.takeFrontPhoto + "|" + typeof phone.takeBackPhoto, "undefined|undefined", "the old photo pair is gone");
g.fake.phone["device.recordAudio"] = capture({ stored: "gateway", fileId: "f_cccccccccccccccccccccccc", contentType: "audio/mp4", stoppedEarly: false });
eq(phone.recordAudio({ durationSec: 300 }).contentType + "|" + lastParams.durationSec, "audio/mp4|300", "recordAudio");
lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
eq(lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt, 360000, "recordAudio keeps the job alive a minute past the recording");
phone.recordAudio();
lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
eq(typeof lastParams.durationSec + "|" + (lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt), "undefined|150000",
    "recordAudio with the phone's default 90 seconds");
g.fake.phone["device.recordVideo"] = capture({ camera: "front", stored: "gateway", fileId: "f_dddddddddddddddddddddddd", contentType: "video/mp4", stoppedEarly: false });
eq(phone.recordVideo({ camera: "front", durationSec: 120, maxSide: 1920, audio: false }).contentType + "|" + lastParams.camera + "|"
    + lastParams.durationSec + "|" + lastParams.maxSide + "|" + lastParams.audio, "video/mp4|front|120|1920|false", "recordVideo");
lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
eq(lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt, 390000, "recordVideo keeps the job alive for the recording and the upload");
phone.recordVideo();
lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
eq(typeof lastParams.camera + "|" + typeof lastParams.durationSec + "|" + typeof lastParams.audio + "|"
    + (lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt), "undefined|undefined|undefined|360000",
    "recordVideo with the phone's defaults (rear camera, 90 seconds, sound)");
g.fake.phone["device.takeScreenshot"] = capture({ stored: "gateway", fileId: "f_eeeeeeeeeeeeeeeeeeeeeeee", contentType: "image/png", format: "png" });
eq(phone.takeScreenshot({ format: "png", maxSide: 4096, timeoutMs: 20000 }).contentType + "|" + lastParams.format + "|"
    + lastParams.maxSide + "|" + lastParams.timeoutMs + "|" + typeof lastParams.quality, "image/png|png|4096|20000|undefined", "takeScreenshot");
lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
eq(lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt, 110000, "takeScreenshot keeps the job alive for the capture and the upload");
phone.takeScreenshot();
lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
eq(typeof lastParams.format + "|" + typeof lastParams.maxSide + "|" + (lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt),
    "undefined|undefined|100000", "takeScreenshot with the phone's defaults (jpeg, 1920)");
g.fake.phone["device.recordScreen"] = capture({ stored: "gateway", fileId: "f_ffffffffffffffffffffffff", contentType: "video/mp4", audio: false });
eq(phone.recordScreen({ durationSec: 30, maxSide: 1920, audio: false }).contentType + "|" + lastParams.durationSec + "|"
    + lastParams.maxSide + "|" + lastParams.audio, "video/mp4|30|1920|false", "recordScreen");
lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
eq(lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt, 300000, "recordScreen keeps the job alive for the recording and the upload");
phone.recordScreen();
lastJob = JSON.parse(g.fake.calls[g.fake.calls.length - 2].body);
eq(typeof lastParams.durationSec + "|" + typeof lastParams.maxSide + "|" + typeof lastParams.audio + "|"
    + (lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt), "undefined|undefined|undefined|360000",
    "recordScreen with the phone's defaults (90 seconds, 1280, sound)");
g.fake.phone["device.getSecurityStatus"] = capture({ deviceAdmin: true, pendingReports: 0 });
eq(phone.getSecurityStatus().deviceAdmin, true, "getSecurityStatus");
var rep = g.gw.listReports("dev-1", { kind: ["unlock_failed", "sim_changed"], since: 1000, limit: 10, cursor: "6.r_aaaaaaaaaaaaaaaa" });
eq(rep.reports[0].data.failedAttempts + "|" + rep.nextCursor, "2|6.r_aaaaaaaaaaaaaaaa", "listReports");
eq(g.fake.calls[g.fake.calls.length - 1].url,
    "https://gw.example.com/base/v1/devices/dev-1/reports?kind=unlock_failed%2Csim_changed&since=1000&limit=10&cursor=6.r_aaaaaaaaaaaaaaaa",
    "listReports path and query");
throwsReason(function() { g.gw.listReports("dev-1", { kind: "photo" }); }, "INVALID_PARAMS", "an unknown report kind is refused");
throwsReason(function() { g.gw.listReports("dev-1", { cursor: "x&y" }); }, "INVALID_PARAMS", "a report cursor cannot add parameters");
throwsReason(function() { g.gw.listReports("../x"); }, "INVALID_REQUEST", "a device id cannot change the reports path");
// events the phones send on their own
eq(Genisys.EVENT_KINDS.join(","), "location,sim_changed,unlock_failed,started,power,script,ggwave,code", "EVENT_KINDS");
eq(Genisys.GGWAVE_PROTOCOLS.length + "|" + Genisys.GGWAVE_PROTOCOLS[1] + "|" + Genisys.GGWAVE_PROTOCOLS[11], "12|audible_fast|mt_fastest", "GGWAVE_PROTOCOLS");
g.fake.events = [
    { seq: 1, id: "e_aaaaaaaaaaaaaaa1", deviceId: "dev-1", kind: "location", at: 1, receivedAt: 2, data: { reason: "interval" } },
    { seq: 2, id: "e_aaaaaaaaaaaaaaa2", deviceId: "dev-2", kind: "power", at: 3, receivedAt: 4, data: { source: "usb" } },
    { seq: 3, id: "e_aaaaaaaaaaaaaaa3", deviceId: "dev-1", kind: "script", at: 5, receivedAt: 6, data: { name: "door", value: { open: true } } }
];
var evAll = g.gw.listEvents(null);
eq(seqs(evAll.events) + "|" + evAll.after, "3,2,1|3", "listEvents of every phone, newest first");
eq(g.fake.calls[g.fake.calls.length - 1].url, "https://gw.example.com/base/v1/devices/events", "listEvents of every phone: path");
var ev1 = g.gw.listEvents("dev-1", { kind: "script", limit: 5 });
eq(ev1.events[0].data.name + "|" + g.fake.calls[g.fake.calls.length - 1].url,
    "door|https://gw.example.com/base/v1/devices/dev-1/events?kind=script&limit=5", "listEvents of one phone, by kind");
var evAfter = g.gw.listEvents(null, { after: 1, limit: 1 });
eq(evAfter.events[0].seq + "|" + evAfter.after + "|" + evAfter.more, "2|2|true", "listEvents after a seq: oldest first, with more");
throwsReason(function() { g.gw.listEvents(null, { kind: "photo" }); }, "INVALID_PARAMS", "an unknown event kind is refused");
throwsReason(function() { g.gw.listEvents(null, { after: "1&x=2" }); }, "INVALID_PARAMS", "after must be a seq");
throwsReason(function() { g.gw.listEvents(null, { after: 1, cursor: "2" }); }, "INVALID_PARAMS", "after and cursor do not go together");
throwsReason(function() { g.gw.listEvents("../x"); }, "INVALID_REQUEST", "a device id cannot change the events path");
var poll0 = g.gw.pollEvents();
eq(poll0.events.length + "|" + poll0.after, "0|3", "pollEvents with no after starts from now");
var poll1 = g.gw.pollEvents({ after: 0 });
eq(seqs(poll1.events) + "|" + poll1.after, "1,2,3|3", "pollEvents reads every page since");
eq(seqs(phone.pollEvents({ after: 0 }).events), "1,3", "a phone's pollEvents is only its own");
eq(phone.listEvents({ limit: 1 }).events[0].seq, 3, "a phone's listEvents");
var seen = [];
var sleepsBefore = g.fake.sleeps.length;
var pushed = false;
var origSleep = g.fake.sleep;
g.fake.sleep = function(ms) {
    origSleep(ms);
    if (!pushed) { pushed = true; g.fake.events.push({ seq: 4, id: "e_aaaaaaaaaaaaaaa4", deviceId: "dev-1", kind: "started", at: 7, receivedAt: 8, data: { reason: "boot" } }); }
};
var watched = Genisys.connect("https://gw.example.com/base/", ST, { transport: g.fake.transport, now: g.fake.now, sleep: g.fake.sleep })
    .watchEvents(function(e) { seen.push(e.kind); }, { intervalMs: 2000, timeoutMs: 10000 });
eq(seen.join(",") + "|" + watched.after + "|" + watched.count, "started|4|1", "watchEvents calls the handler for new events only");
eq(g.fake.sleeps.slice(sleepsBefore).join(","), "2000,2000,2000,2000,2000", "watchEvents waits the interval until the deadline");
sleepsBefore = g.fake.sleeps.length;
var shortWatch = Genisys.connect("https://gw.example.com/base/", ST, { transport: g.fake.transport, now: g.fake.now, sleep: g.fake.sleep })
    .watchEvents(function() {}, { intervalMs: 5000, timeoutMs: 3000 });
eq(g.fake.sleeps.slice(sleepsBefore).join(",") + "|" + shortWatch.count, "3000|0",
    "a deadline shorter than the interval: watchEvents waits until the deadline and polls there once more");
var stopped = Genisys.connect("https://gw.example.com/base/", ST, { transport: g.fake.transport, now: g.fake.now, sleep: g.fake.sleep })
    .watchEvents(function(e) { seen.push(e.seq); return false; }, { after: 1 });
eq(stopped.after + "|" + stopped.count, "2|1", "watchEvents stops when the handler returns false");
var capped = phone.watchEvents(function() {}, { after: 0, maxEvents: 2, intervalMs: 10 });
eq(capped.after + "|" + capped.count, "3|2", "a phone's watchEvents, with maxEvents");
throwsReason(function() { g.gw.watchEvents(null); }, "INVALID_PARAMS", "watchEvents needs a handler");
g.fake.sleep = origSleep;
for (var mk in Genisys.METHODS) {
    if (Object.prototype.hasOwnProperty.call(Genisys.METHODS, mk)) {
        check(!/(^|[._])wipe|erase|reset|screencast|stream/i.test(mk), "no wipe or streaming method: " + mk);
        if (/screenshot|capture|recordscreen/i.test(mk)) check(mk === "device.takeScreenshot" || mk === "device.recordScreen",
            "the only screen methods take one screenshot or one short screen recording: " + mk);
        if (/camera|photo|video/i.test(mk)) check(mk === "device.takePhoto" || mk === "device.recordVideo",
            "the only camera methods take one photo or one short video: " + mk);
        if (/record|audio|mic/i.test(mk)) check(mk === "device.recordAudio" || mk === "device.recordVideo"
            || mk === "device.recordScreen", "the only recordings are one short audio, video or screen recording: " + mk);
    }
}

// --- history -------------------------------------------------------------------------------------
g = newGateway();
g.fake.history = { jobs: [{ id: "job-9", deviceId: "dev-1", method: "ui.click", status: "failed", error: { code: -32013, reason: "NODE_NOT_FOUND" } }], nextCursor: "WzEsImEiLCJiIl0" };
var page = g.gw.history();
eq(page.jobs[0].error.reason + "|" + page.nextCursor, "NODE_NOT_FOUND|WzEsImEiLCJiIl0", "history returns the gateway's page");
eq(g.fake.calls[0].method + " " + g.fake.calls[0].url, "GET https://gw.example.com/base/v1/jobs", "history with no filters");
g.gw.history({ status: ["failed", "expired"], method: "ui.click", correlationId: "corr-1", since: 1000, until: new Date(2000), limit: 20, cursor: page.nextCursor });
eq(g.fake.calls[1].url, "https://gw.example.com/base/v1/jobs?status=failed%2Cexpired&method=ui.click&correlationId=corr-1&since=1000&until=2000&limit=20&cursor=WzEsImEiLCJiIl0", "history filters go in the query string");
g.gw.history({ deviceId: "dev-1", status: "succeeded", since: "2026-12-14T00:00:00Z" });
eq(g.fake.calls[2].url, "https://gw.example.com/base/v1/devices/dev-1/jobs?status=succeeded&since=2026-12-14T00%3A00%3A00Z", "history of one device");
g.gw.device("dev-1").history({ limit: 5, deviceId: "other" });
eq(g.fake.calls[3].url, "https://gw.example.com/base/v1/devices/dev-1/jobs?limit=5", "device(id).history is bound to its device");
eq(g.fake.calls[3].body, null, "history sends no body");
throwsReason(function() { g.gw.history({ status: "done" }); }, "INVALID_PARAMS", "an unknown status is refused");
throwsReason(function() { g.gw.history({ method: "shell.exec" }); }, "INVALID_PARAMS", "a method off the allowlist is refused");
throwsReason(function() { g.gw.history({ limit: 0 }); }, "INVALID_PARAMS", "limit 0 is refused");
throwsReason(function() { g.gw.history({ limit: 201 }); }, "INVALID_PARAMS", "limit over 200 is refused");
throwsReason(function() { g.gw.history({ since: "yesterday" }); }, "INVALID_PARAMS", "a loose time is refused");
throwsReason(function() { g.gw.history({ cursor: "a&b=c" }); }, "INVALID_PARAMS", "a cursor cannot add parameters");
throwsReason(function() { g.gw.history({ deviceId: "../x" }); }, "INVALID_REQUEST", "a device id cannot change the path");
eq(g.fake.calls.length, 4, "refused filters send nothing");
g.fake.history = null;
throwsReason(function() { g.gw.history(); }, "NOT_CONFIGURED", "a gateway without history says so");
eq(Genisys.HISTORY_STATUSES.join(","), "queued,running,succeeded,failed,expired,cancelled,rejected", "HISTORY_STATUSES");

// --- timeout -------------------------------------------------------------------------------------
g = newGateway();
g.fake.phone["device.ping"] = function() { return { serviceEnabled: true }; };
g.fake.unknownPolls = 1000000;
var start = g.fake.t;
err = throwsReason(function() { g.gw.call("dev-1", "device.ping", {}, { ttlMs: 5000 }); }, "TIMEOUT", "no result before expiresAt + 10 s is a TIMEOUT");
eq(g.fake.t - start, 15000, "it waits until expiresAt + 10 s");
g.fake.t = start;
err = throwsReason(function() { g.gw.call("dev-1", "device.ping", {}, { timeoutMs: 1000 }); }, "TIMEOUT", "timeoutMs bounds the wait");
eq(g.fake.calls[g.fake.calls.length - 1].url.slice(-7), "/cancel", "a job that timed out is cancelled");
eq(err && err.cancelStatus, "cancelled", "and the error says it was stopped in time");
check(/cancelled before the phone ran it/.test(err && err.message), "in its message too");
g.fake.cancelAnswer = { status: "running", attempts: 1 };
err = throwsReason(function() { g.gw.call("dev-1", "device.ping", {}, { timeoutMs: 1000 }); }, "TIMEOUT", "a timeout after the phone took the job");
eq(err && err.cancelStatus, "running", "says the job may still finish");
g.fake.cancelAnswer = { status: "cancelling" };
err = throwsReason(function() { g.gw.call("dev-1", "device.ping", {}, { timeoutMs: 1000 }); }, "TIMEOUT", "a timeout before the queue delivered the job");
eq(err && err.cancelStatus, "cancelled", "cancelling counts as stopped in time");
g.fake.cancelAnswer = { status: "done", response: { jsonrpc: "2.0", id: "x", result: { serviceEnabled: true, _meta: {} } } };
eq(g.gw.call("dev-1", "device.ping", {}, { timeoutMs: 1000 }).serviceEnabled, true, "a job that finished just as the wait ended returns its result");
g.fake.cancelAnswer = null;
err = throwsReason(function() { g.gw.call("dev-1", "device.ping", {}, { timeoutMs: 1000, cancelOnTimeout: false }); }, "TIMEOUT", "cancelOnTimeout: false");
check(g.fake.calls[g.fake.calls.length - 1].url.slice(-7) !== "/cancel" && !err.cancelStatus, "leaves the job alone");

// the deadline counts from before the job is sent, and holds every request to the time left
g = newGateway({ timeoutMs: 30000 });
g.fake.phone["device.ping"] = function() { return { serviceEnabled: true }; };
g.fake.unknownPolls = 1000000;
g.fake.jobDelay = 3000;
start = g.fake.t;
throwsReason(function() { g.gw.call("dev-1", "device.ping", {}, { timeoutMs: 4000 }); }, "TIMEOUT", "a slow submit uses up the timeout");
var jobCall = null, longest = 0;
for (i = 0; i < g.fake.calls.length; i++) {
    var c = g.fake.calls[i];
    if (/\/v1\/jobs$/.test(c.url)) jobCall = c;
    else if (!/\/cancel$/.test(c.url)) longest = Math.max(longest, c.timeoutMs);
}
eq(jobCall && jobCall.timeoutMs, 4000, "the submit is held to the whole timeout, not 30 s");
check(longest > 0 && longest <= 1000, "each status request is held to the time left (" + longest + ")");
check(g.fake.t - start <= 4000, "the call ends by its deadline (" + (g.fake.t - start) + " ms)");
var sentJob = JSON.parse(jobCall.body);
eq(sentJob.params._meta.expiresAt - sentJob.params._meta.createdAt, 4000, "and the job expires with the call");

// a lost answer to the submit: the error carries the job, and a resend keeps its id
g = newGateway();
g.fake.next = { status: 503, body: "" };
err = throwsReason(function() { g.gw.submit("dev-1", "device.ping", {}); }, "HTTP_503", "a 503 to the submit");
check(err && err.handle && err.jobId === err.handle.id && err.handle.deviceId === "dev-1", "carries the job's handle");
check(/may have been queued/.test(err && err.message), "and says the job may have been queued");
eq(g.gw.submit("dev-1", "device.ping", {}, { id: err.jobId }).id, err.jobId, "the same job can be sent again by its id");
var lost = Genisys.connect("https://gw.example.com", ST, { transport: function() { throw new Error("timed out"); } });
err = throwsReason(function() { lost.submit("dev-1", "device.ping", {}); }, "UNREACHABLE", "an unreachable gateway on submit");
check(err && err.handle && /^job-/.test(err.jobId), "carries the job's handle too");
g.fake.next = { status: 400, body: "{\"error\":{\"code\":\"INVALID_REQUEST\",\"message\":\"bad\"}}" };
err = throwsReason(function() { g.gw.submit("dev-1", "device.ping", {}); }, "INVALID_REQUEST", "a refused submit");
check(err && !err.handle, "has no handle, since nothing was queued");
g.fake.next = { status: 202, body: "{\"id\":" };
err = throwsReason(function() { g.gw.submit("dev-1", "device.ping", {}); }, "MALFORMED_RESPONSE", "a 2xx submit answer that cannot be read");
check(err && err.handle && err.jobId === err.handle.id, "carries the job's handle too, since the job may be queued");
g.fake.next = { status: 200, body: "[]" };
throwsReason(function() { g.gw.listDevices(); }, "MALFORMED_RESPONSE", "a 2xx JSON array is not an object either");
throwsReason(function() { phone.swipe({ x1: 1, y1: 2 }); }, "INVALID_PARAMS", "a swipe needs all four points");
throwsReason(function() { phone.swipe({ x1: 1, y1: 2, x2: 3, y2: 4 }, { query: "list" }); }, "INVALID_PARAMS", "and no query with points");
throwsReason(function() { phone.scanBluetooth({ classic: false, ble: false }); }, "INVALID_PARAMS", "scanBluetooth needs classic or ble");
throwsReason(function() { phone.setVolume("music"); }, "INVALID_PARAMS", "setVolume needs level or percent");
throwsReason(function() { phone.setSystemSettings({}); }, "INVALID_PARAMS", "setSystemSettings needs one setting");
throwsReason(function() { phone.ggwaveSend("hi", { protocol: "mt_fast" }); }, "INVALID_PARAMS", "mt_* needs a fixed payloadLength");
throwsReason(function() { phone.sendSms("+821012345678"); }, "INVALID_PARAMS", "sendSms without a text sends nothing (not \"undefined\")");
// call(): a lost answer to its submit cancels the job it may have queued
var cancelsBefore = 0;
for (i = 0; i < g.fake.calls.length; i++) if (/\/cancel$/.test(g.fake.calls[i].url)) cancelsBefore++;
g.fake.next = { status: 503, body: "" };
err = throwsReason(function() { g.gw.call("dev-1", "device.ping", {}, { timeoutMs: 5000 }); }, "HTTP_503", "call() with a lost submit answer");
var cancelsAfter = 0, cancelledId = null;
for (i = 0; i < g.fake.calls.length; i++) if (/\/cancel$/.test(g.fake.calls[i].url)) { cancelsAfter++; cancelledId = g.fake.calls[i].url; }
eq(cancelsAfter - cancelsBefore, 1, "and cancels the job it may have queued");
check(err && typeof err.cancelStatus === "string" && cancelledId.indexOf(err.jobId) >= 0, "the error says how the cancel went (" + (err && err.cancelStatus) + ")");
g.fake.next = { status: 503, body: "" };
cancelsBefore = cancelsAfter;
err = throwsReason(function() { g.gw.call("dev-1", "device.ping", {}, { timeoutMs: 5000, cancelOnTimeout: false }); }, "HTTP_503", "with cancelOnTimeout false");
cancelsAfter = 0;
for (i = 0; i < g.fake.calls.length; i++) if (/\/cancel$/.test(g.fake.calls[i].url)) cancelsAfter++;
eq(cancelsAfter - cancelsBefore, 0, "nothing is cancelled");

// a status request that fails on the way is tried again until the deadline; then the call cancels the job
g = newGateway();
g.fake.phone["device.ping"] = function() { return { serviceEnabled: true }; };
var pingHandle = g.gw.submit("dev-1", "device.ping", {});
g.fake.next = { status: 503, body: "" };
eq(g.gw.wait(pingHandle, { timeoutMs: 5000 }).result.serviceEnabled, true, "a 503 while waiting is tried again");
pingHandle = g.gw.submit("dev-1", "device.ping", {});
g.fake.next = { status: 404, body: "{\"error\":{\"code\":\"NOT_FOUND\",\"message\":\"no such job\"}}" };
err = throwsReason(function() { g.gw.wait(pingHandle, { timeoutMs: 5000 }); }, "NOT_FOUND", "another error while waiting is not tried again");
eq(err && err.jobId, pingHandle.id, "and carries the job's id");
var downFake = new FakeGateway(), down = false, cancelled = 0;
var downGw = Genisys.connect("https://gw.example.com", ST, { now: downFake.now, sleep: downFake.sleep,
    transport: function(m, u, h, b, t) {
        if (down && m === "GET" && /\/jobs\/[^\/]+$/.test(u)) throw new Error("connection reset");
        if (m === "POST" && /\/cancel$/.test(u)) cancelled++;
        return downFake.transport(m, u, h, b, t);
    } });
downFake.phone["device.sendSms"] = function() { return { sent: true }; };
downFake.unknownPolls = 50;
down = true;
err = throwsReason(function() { downGw.call("dev-1", "device.sendSms", { to: "01012345678", text: "hi" }, { timeoutMs: 3000 }); },
    "TIMEOUT", "a gateway that stays unreachable while waiting ends in TIMEOUT at the deadline");
check(err && err.jobId && cancelled === 1, "and the call cancels the job (" + cancelled + ")");

// --- devices ---------------------------------------------------------------------------------------
g = newGateway();
check(typeof g.gw.createEnrollment === "undefined", "no enrollment codes: phones enroll by signing in with Cloudflare Access");
var listedDevice = g.gw.listDevices()[0];
eq(listedDevice.deviceId + "|" + listedDevice.owner, "dev-1|me@example.com", "listDevices, with the account that enrolled the phone");
eq(g.gw.revokeDevice("dev-1").revokedAt, g.fake.t, "revokeDevice");
eq(g.fake.calls[1].method + " " + g.fake.calls[1].url, "DELETE https://gw.example.com/base/v1/devices/dev-1", "revoke is DELETE /v1/devices/:id");
err = throwsReason(function() { g.gw.revokeDevice("dev-2"); }, "NOT_FOUND", "revoking an unknown device");
eq(err && err.status, 404, "404 status");

// --- gateway and network failures ----------------------------------------------------------------
g = newGateway();
g.fake.next = { status: 401, body: "{\"error\":{\"code\":\"UNAUTHORIZED\",\"message\":\"this route needs a Cloudflare Access service token\"}}" };
err = throwsReason(function() { g.gw.listDevices(); }, "UNAUTHORIZED", "401 from the gateway");
eq(err && err.status, 401, "401 status");
g.fake.next = { status: 403, body: "<html>Forbidden</html>" };
err = throwsReason(function() { g.gw.listDevices(); }, "UNAUTHORIZED", "a 403 page from Cloudflare Access");
check(err && /Cloudflare Access/.test(err.message), "says Cloudflare Access refused the service token");
g.fake.next = { status: 302, body: "" };
err = throwsReason(function() { g.gw.listDevices(); }, "REDIRECTED", "redirects are not followed");
check(err && /service token/.test(err.message), "and the redirect is explained");
var wrong = Genisys.connect("https://gw.example.com", { clientId: CLIENT_ID, clientSecret: TOKEN + "x" }, { transport: new FakeGateway().transport });
throwsReason(function() { wrong.listDevices(); }, "REDIRECTED", "a service token Access does not accept");
throwsReason(function() { Genisys.connect("https://gw.example.com", TOKEN); }, "UNAUTHORIZED", "a bare string is not a service token");
throwsReason(function() { Genisys.connect("https://gw.example.com", { clientId: CLIENT_ID }); }, "UNAUTHORIZED", "a service token needs its secret");
throwsReason(function() { Genisys.connect("https://gw.example.com", { clientId: CLIENT_ID, clientSecret: "short" }); }, "UNAUTHORIZED", "a secret that is too short");
throwsReason(function() { Genisys.connect("https://gw.example.com", { clientId: "bad id\r\nX-Evil: 1", clientSecret: TOKEN }); }, "UNAUTHORIZED", "a client id that could break the header");
g.fake.next = { status: 502, body: "<html>bad gateway</html>" };
throwsReason(function() { g.gw.listDevices(); }, "HTTP_502", "a non-JSON error page");
g.fake.next = { status: 200, body: "" };
err = throwsReason(function() { g.gw.listDevices(); }, "MALFORMED_RESPONSE", "an empty 2xx body is not a success");
eq(err && err.status, 200, "with its status");
g.fake.next = { status: 200, body: "<html>captive portal</html>" };
throwsReason(function() { g.gw.status("dev-1", "job-1"); }, "MALFORMED_RESPONSE", "a 2xx page that is not JSON");
g.fake.next = { status: 200, body: "\"done\"" };
throwsReason(function() { g.gw.status("dev-1", "job-1"); }, "MALFORMED_RESPONSE", "a 2xx JSON value that is not an object");
var broken = Genisys.connect("https://gw.example.com", ST, { transport: function() { throw new Error("connection refused"); } });
err = throwsReason(function() { broken.listDevices(); }, "UNREACHABLE", "a transport failure");
eq(err && err.status, 0, "status 0 when unreachable");

// --- the secret stays private --------------------------------------------------------------------
g = newGateway();
var serialized = JSON.stringify(g.gw) + JSON.stringify(g.gw.device("dev-1"));
check(serialized.indexOf(TOKEN) < 0, "the client objects do not hold the service token's secret as a property");
g.fake.next = { status: 403, body: "<html>Forbidden</html>" };
err = throwsReason(function() { g.gw.listDevices(); }, "UNAUTHORIZED", "an auth failure");
check(String(err.message).indexOf(TOKEN) < 0 && JSON.stringify(err.data).indexOf(TOKEN) < 0, "errors do not carry the secret");

// --- the module is ASCII, so any WSH code page reads it the same ------------------------------
check(!/[^\x00-\x7f]/.test(readText(repoPath("lib/genisys.js"))), "lib/genisys.js is plain ASCII");
g = newGateway();
g.fake.phone["ui.setText"] = function(p) { return { performed: "setText" }; };
g.gw.device("dev-1").setText({ id: "f" }, "\uffff\ufffe\u00e9");
var setBody = null;
for (i = 0; i < g.fake.calls.length; i++) if (/\/v1\/jobs$/.test(g.fake.calls[i].url)) setBody = g.fake.calls[i].body;
check(setBody && setBody.indexOf("\\uffff\\ufffe\\u00e9") >= 0 && !/[^\x00-\x7f]/.test(setBody), "U+FFFE and U+FFFF are escaped too");

// --- exports -------------------------------------------------------------------------------------
eq(Genisys.PROTOCOL, "welsonjs-genisys/1", "PROTOCOL");
eq(Genisys.Reason.INACCESSIBLE_SCREEN, -32012, "Reason codes");
var n = 0;
for (var k in Genisys.METHODS) if (Object.prototype.hasOwnProperty.call(Genisys.METHODS, k)) n++;
eq(n, 90, "ninety methods on the allowlist");
eq(Genisys.Reason.SCRIPT_ERROR, -32020, "SCRIPT_ERROR code");

print(passed + " passed, " + failed + " failed");
if (IS_NODE) process.exit(failed === 0 ? 0 : 1); else WScript.Quit(failed === 0 ? 0 : 1);
