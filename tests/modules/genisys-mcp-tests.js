// genisys-mcp-tests.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Tests of lib/genisys-mcp.js (the Android MCP tools of mcploader.js) with stand-ins
// for the config file, the credential store and the gateway. ES3: runs on Node.js
// and on the WSH JScript engine.
//   node tests/modules/genisys-mcp-tests.js
//   cscript //nologo tests\modules\genisys-mcp-tests.js     (needs app/assets/js/json2.js for JSON)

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
if (typeof JSON === "undefined") {
    (new Function(readText(repoPath("app/assets/js/json2.js")))).call(GLOBAL);
}

var passed = 0, failed = 0;
function check(ok, name) { if (ok) passed++; else { failed++; print("FAIL " + name); } }
function eq(actual, expected, name) { check(actual === expected, name + " (got " + actual + ", expected " + expected + ")"); }

var Genisys = loadLib("lib/genisys.js");
var TOKEN = "service-token-secret-0123456789abcdef0123456789";   // the service token's client secret
var CLIENT_ID = "0123456789abcdef0123456789abcdef.access";

// Stand-ins: a config file, the credential store and lib/genisys whose connect() records its arguments.
var files = {};
var credential = TOKEN;
var refreshed = [];
var readTimeout = null;
var connected = [];
var gatewayForConnect = null;
function fakeRequire(name) {
    if (name === "lib/file") return {
        CdoCharset: { CdoUTF_8: "utf-8" },
        fileExists: function(p) { return Object.prototype.hasOwnProperty.call(files, p); },
        readFile: function(p) { return files[p]; }
    };
    if (name === "lib/credentials") return {
        get: function(type, provider) { return (type === "apikey" && provider === "genisys") ? credential : null; },
        refresh: function(type, provider) { refreshed.push(type + "/" + provider); }
    };
    if (name === "lib/genisys") return { connect: function(url, st) { connected.push([url, st.clientSecret, st.clientId]); return gatewayForConnect; } };
    throw new Error("unexpected require(" + name + ")");
}
function loadMcp() { return loadLib("lib/genisys-mcp.js", fakeRequire); }

// A gateway client on a stand-in transport that answers every job at once.
var devices = [{ deviceId: "dev-1", deviceName: "Pixel", owner: "owner@example.com", createdAt: 1, lastSeenAt: 2, revokedAt: null }];
var lastJob = null;
var devicesTimeout = null;
var answers = {};
function transport(method, url, headers, body) {
    var path = url.replace(/^https:\/\/[^\/]+/, "");
    var m;
    if (method === "GET" && path === "/v1/devices") devicesTimeout = arguments[4];
    if (method === "GET" && path === "/v1/devices") return { status: 200, body: JSON.stringify({ devices: devices }) };
    if (method === "POST" && path === "/v1/jobs") {
        lastJob = JSON.parse(body);
        return { status: 202, body: JSON.stringify({ id: lastJob.id, correlationId: lastJob.params._meta.correlationId, status: "queued" }) };
    }
    if (method === "GET" && /^\/v1\/devices\/dev-1\/files(\?.*)?$/.test(path)) {
        return { status: 200, body: JSON.stringify({ files: [{ fileId: "f_abcdefghijklmnopqrstuvwx", name: "a.iso", size: 9, path: path }], cursor: null }) };
    }
    if (method === "GET" && /^\/v1\/devices\/dev-1\/events(\?.*)?$/.test(path)) {
        return { status: 200, body: JSON.stringify({ events: [{ seq: 7, id: "e_abcdefghijklmnop", kind: "power", at: 1, receivedAt: 2, data: { source: "usb" }, path: path }], after: 7, more: false }) };
    }
    if (method === "GET" && /^\/v1\/devices\/dev-1\/reports(\?.*)?$/.test(path)) {
        readTimeout = arguments[4];
        return { status: 200, body: JSON.stringify({ reports: [{ id: "r_abcdefghijklmnop", kind: "location", at: 1, receivedAt: 2, data: { reason: "interval", fix: null }, path: path }], cursor: null }) };
    }
    if (method === "GET" && (m = /^\/v1\/devices\/([^\/]+)\/jobs\/([^\/]+)$/.exec(path))) {
        var a = answers[lastJob.method] || { result: { ok: true } };
        var response = { jsonrpc: "2.0", id: m[2] };
        if (a.error) response.error = a.error; else { response.result = a.result; response.result._meta = { status: "succeeded" }; }
        return { status: 200, body: JSON.stringify({ status: "done", response: response }) };
    }
    return { status: 404, body: "{\"error\":{\"code\":\"NOT_FOUND\",\"message\":\"no route\"}}" };
}
function client() { return Genisys.connect("https://gw.example.com", { clientId: CLIENT_ID, clientSecret: TOKEN }, { transport: transport, sleep: function() {} }); }
function text(r) { return r.content[0].text; }

// --- not set up -------------------------------------------------------------------------------
var Mcp = loadMcp();
eq(Mcp.tools().length, 0, "no config file: no tools are listed");
eq(Mcp.isTool("android_click"), true, "isTool knows the Android tools");
eq(Mcp.isTool("evaluate_js"), false, "isTool leaves the other tools alone");
eq(Mcp.isTool("toString"), false, "isTool ignores Object.prototype names");
var r = Mcp.call("android_click", { query: { text: "OK" } });
eq(r.isError, true, "a tool that is not enabled is refused");
check(/not enabled/.test(text(r)), "and says so");

files["data/genisys.json"] = JSON.stringify({ gateway: "", mcpTools: ["android_ping"] });
Mcp = loadMcp();
eq(Mcp.tools().length, 0, "no gateway: no tools are listed");
r = Mcp.call("android_ping", {});
check(r.isError && /set "gateway"/.test(text(r)), "no gateway: the call explains the setup");

// --- the config file picks the tools ------------------------------------------------------------
files["data/genisys.json"] = JSON.stringify({ gateway: "https://gw.example.com", accessClientId: " " + CLIENT_ID + " ", mcpTools: ["android_get_current_window", "android_click", "evaluate_js", "android_list_devices"] });
Mcp = loadMcp();
var listed = Mcp.tools();
var names = [];
for (var i = 0; i < listed.length; i++) names.push(listed[i].name);
eq(names.join(","), "android_list_devices,android_get_current_window,android_click", "only the enabled Android tools are listed");
var q = listed[2].inputSchema.properties.query;
check(listed[2].inputSchema.required[0] === "query" && q.anyOf[0].type === "string" && q.anyOf[1].type === "object" && q.anyOf[1].additionalProperties === false,
    "click needs a query: a string, or an object of known fields");
eq(listed[2].inputSchema.properties.deviceId.minLength, 1, "deviceId may not be empty");
check(/no OCR or image matching/.test(listed[1].description), "descriptions say there is no OCR or image matching");
eq(Mcp.TOOL_NAMES.length, 94, "ninety-four Android tools in all");
var hasAdmin = false;
for (i = 0; i < Mcp.TOOL_NAMES.length; i++) if (/enroll|revoke/.test(Mcp.TOOL_NAMES[i])) hasAdmin = true;
eq(hasAdmin, false, "no tool enrolls or revokes devices");
var hasWipe = false;
var cameraTools = [], recordTools = [], screenTools = [];
for (i = 0; i < Mcp.TOOL_NAMES.length; i++) {
    if (/(^|_)wipe|erase|reset|screencast|stream/.test(Mcp.TOOL_NAMES[i])) hasWipe = true;
    if (/screenshot|capture|screen_record|record_screen/.test(Mcp.TOOL_NAMES[i])) screenTools.push(Mcp.TOOL_NAMES[i]);
    if (/camera|photo|video/.test(Mcp.TOOL_NAMES[i])) cameraTools.push(Mcp.TOOL_NAMES[i]);
    if (/record|audio|mic/.test(Mcp.TOOL_NAMES[i])) recordTools.push(Mcp.TOOL_NAMES[i]);
}
eq(hasWipe, false, "no tool wipes the phone or streams");
eq(screenTools.join(","), "android_take_screenshot,android_record_screen",
    "the only screen tools take one screenshot or one short screen recording");
eq(cameraTools.join(","), "android_take_photo,android_record_video", "the only camera tools take one photo or one short video");
eq(recordTools.join(","), "android_record_audio,android_record_video,android_record_screen",
    "the only recording tools make one short audio, video or screen recording");

// --- the service token: client id from the file, client secret from the credential store --------
credential = null;
r = Mcp.call("android_get_current_window", {});
check(r.isError && /client secret/.test(text(r)), "a missing client secret is explained");
check(text(r).indexOf(TOKEN) < 0, "and the message holds no secret");
credential = TOKEN;
gatewayForConnect = client();
answers["ui.getCurrentWindow"] = { result: { packageName: "com.example", title: "Example" } };
r = Mcp.call("android_get_current_window", {});
eq(connected.length + "|" + connected[0][0] + "|" + (connected[0][1] === TOKEN) + "|" + connected[0][2], "1|https://gw.example.com|true|" + CLIENT_ID,
    "connects with the configured gateway, the client id from the file and the stored secret");
eq(r.isError, false, "get_current_window succeeds");
eq(JSON.parse(text(r)).packageName, "com.example", "the result is JSON text without _meta");
check(text(r).indexOf("_meta") < 0, "no _meta in the result");
eq(lastJob.params._meta.deviceId, "dev-1", "the only device is used when deviceId is left out");
Mcp.call("android_get_current_window", {});
eq(connected.length, 1, "the client is reused");
var ttl = lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt;
check(ttl > 15000 && ttl <= 20000, "a tool call is held to 20 s by default, and its job expires with it (" + ttl + ")");

// --- the config file is read again on every call ---------------------------------------------
files["data/genisys.json"] = JSON.stringify({ gateway: "https://gw.example.com", accessClientId: CLIENT_ID, mcpTools: ["android_ping"], callTimeoutMs: 5000 });
eq(Mcp.tools().length, 1, "a change to the file shows at the next tools/list, without a restart");
Mcp.call("android_ping", {});
ttl = lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt;
check(ttl > 1000 && ttl <= 5000, "callTimeoutMs from the file (" + ttl + ")");
check(devicesTimeout > 0 && devicesTimeout <= 5000, "finding the device is held to callTimeoutMs too (" + devicesTimeout + ")");
eq(connected.length, 1, "the same gateway keeps its client");
files["data/genisys.json"] = "{ \"gateway\": \"https://gw.example.com\", ";
eq(Mcp.tools().length, 0, "a broken file lists no tools");
r = Mcp.call("android_ping", {});
check(r.isError && /cannot read data\/genisys\.json/.test(text(r)), "and a call says why");
eq(Mcp.status().error !== null, true, "status() reports the error");
files["data/genisys.json"] = JSON.stringify({ gateway: "https://gw2.example.com", mcpTools: ["android_ping"] });
eq(Mcp.status().error, null, "a fixed file is read again, not a cached failure");
r = Mcp.call("android_ping", {});
check(r.isError && /accessClientId/.test(text(r)), "a missing accessClientId is explained");
files["data/genisys.json"] = JSON.stringify({ gateway: "https://gw2.example.com", accessClientId: CLIENT_ID, mcpTools: ["android_ping"] });
credential = TOKEN + "\r\n";
r = Mcp.call("android_ping", {});
eq(connected.length + "|" + connected[1][0] + "|" + (connected[1][1] === TOKEN), "2|https://gw2.example.com|true", "a new gateway connects again, with the secret's line break trimmed");
credential = TOKEN;
credential = TOKEN + "-rotated";
Mcp.call("android_ping", {});
eq(connected.length + "|" + (connected[2][1] === TOKEN + "-rotated"), "3|true", "a rotated client secret is used at the next call");
check(refreshed.length > 0 && refreshed[refreshed.length - 1] === "apikey/genisys", "the stored secret is read again on each call (refresh before get)");
Mcp.call("android_ping", {});
eq(connected.length, 3, "and that client is kept while the secret stays");
credential = TOKEN;

// --- tool calls -----------------------------------------------------------------------------------
Mcp = loadMcp();
Mcp.configure({ gateway: "https://gw.example.com", mcpTools: Mcp.TOOL_NAMES, client: client() });
eq(Mcp.tools().length, 94, "configure() enables tools in code");
r = Mcp.call("android_list_devices", {});
var listedDevice = JSON.parse(text(r)).devices[0];
eq(listedDevice.deviceId + "|" + listedDevice.revoked, "dev-1|false", "list_devices");
eq([listedDevice.deviceName, listedDevice.owner, listedDevice.createdAt, listedDevice.lastSeenAt].join("|"), "Pixel|owner@example.com|1|2", "list_devices keeps the gateway's name, owner and times");

Mcp.call("android_click", { deviceId: "dev-1", query: { id: "ok" } });
eq(lastJob.method + "|" + lastJob.params.query.id, "ui.click|ok", "click");
Mcp.call("android_set_text", { query: { editable: true }, text: "hello" });
eq(lastJob.method + "|" + lastJob.params.text, "ui.setText|hello", "set_text");
Mcp.call("android_scroll", { query: { scrollable: true }, direction: "down" });
eq(lastJob.params.direction, "down", "scroll");
Mcp.call("android_global_action", { action: "back" });
eq(lastJob.params.action, "back", "global_action");
Mcp.call("android_get_ui_tree", { maxDepth: 4 });
eq(lastJob.params.maxDepth + "|" + ("maxNodes" in lastJob.params), "4|false", "get_ui_tree passes only the given options");
answers["ui.findNodes"] = { result: { count: 1, nodes: [{ path: "0.1" }] } };
r = Mcp.call("android_find_nodes", { query: { text: "OK" }, limit: 3 });
eq(JSON.parse(text(r)).nodes[0].path + "|" + lastJob.params.limit, "0.1|3", "find_nodes");
Mcp.call("android_wait_for", { query: { text: "Done" }, timeoutMs: 1000, gone: true });
eq(lastJob.params.timeoutMs + "|" + lastJob.params.gone, "1000|true", "wait_for");
Mcp.call("android_long_click", { query: { id: "item" } });
eq(lastJob.method, "ui.longClick", "long_click");
Mcp.call("android_get_events", { sinceSeq: 5 });
eq(lastJob.method + "|" + lastJob.params.sinceSeq, "ui.getEvents|5", "get_events");
Mcp.call("android_ping", {});
eq(lastJob.method, "device.ping", "ping");
Mcp.call("android_focus", { query: { editable: true } });
eq(lastJob.method + "|" + lastJob.params.query.editable, "ui.focus|true", "focus");
Mcp.call("android_click", { query: "OK" });
eq(lastJob.params.query, "OK", "a string query is passed on as it is (it means {text})");
Mcp.call("android_get_location", { accuracy: "approximate", timeoutMs: 5000 });
eq(lastJob.method + "|" + lastJob.params.accuracy + "|" + lastJob.params.timeoutMs, "device.getLocation|approximate|5000", "get_location");
answers["device.listSensors"] = { result: { sensors: [{ type: "light", name: "ALS", vendor: "x" }] } };
r = Mcp.call("android_list_sensors", {});
eq(JSON.parse(text(r)).sensors[0].type, "light", "list_sensors");
Mcp.call("android_read_sensor", { type: "accelerometer" });
eq(lastJob.method + "|" + lastJob.params.type, "device.readSensor|accelerometer", "read_sensor");
answers["sms.getRecent"] = { result: { count: 1, messages: [{ id: 1, address: "1234", body: "hi" }] } };
r = Mcp.call("android_get_recent_sms", { limit: 2, box: "sent" });
eq(JSON.parse(text(r)).messages[0].body + "|" + lastJob.params.limit + "|" + lastJob.params.box, "hi|2|sent", "get_recent_sms");
Mcp.call("android_open_url", { url: "https://example.com/" });
eq(lastJob.method + "|" + lastJob.params.url, "web.openUrl|https://example.com/", "open_url");
answers["web.fetch"] = { result: { status: 200, bodyEncoding: "utf8", body: "ok", bytes: 2, truncated: false } };
r = Mcp.call("android_fetch", { url: "https://example.com/api", method: "POST", headers: { "X-A": "1" }, body: "hi" });
eq(JSON.parse(text(r)).body + "|" + lastJob.method + "|" + lastJob.params.method + "|" + lastJob.params.headers["X-A"] + "|" + lastJob.params.body,
    "ok|web.fetch|POST|1|hi", "fetch");
answers["web.fetch"] = { result: { rendered: true, ready: "idle", title: "App", bodyEncoding: "utf8", body: "<html></html>", bytes: 13, truncated: false } };
r = Mcp.call("android_fetch", { url: "https://example.com/app", render: true, waitFor: "#app", idleMs: 200, target: "result" });
eq(JSON.parse(text(r)).ready + "|" + lastJob.params.render + "|" + lastJob.params.waitFor + "|" + lastJob.params.idleMs + "|" + lastJob.params.target,
    "idle|true|#app|200|result", "fetch with render");

answers["device.getNetworkInfo"] = { result: { local: { connected: true }, public: { ip: "203.0.113.9", country: "KR", asn: 4766 } } };
r = Mcp.call("android_get_network_info", {});
eq(JSON.parse(text(r)).public.country + "|" + lastJob.method, "KR|device.getNetworkInfo", "get_network_info");
Mcp.call("android_get_network_info", { includePublic: false });
eq(lastJob.params.includePublic, false, "get_network_info passes includePublic");

answers["device.notify"] = { result: { shown: true, id: 3 } };
r = Mcp.call("android_notify", { title: "Done", text: "ok", id: 3, importance: "low" });
eq(JSON.parse(text(r)).id + "|" + lastJob.method + "|" + lastJob.params.title + "|" + lastJob.params.importance, "3|device.notify|Done|low", "notify");
answers["device.cancelNotification"] = { result: { cancelled: false, id: 3 } };
r = Mcp.call("android_cancel_notification", { id: 3 });
eq(JSON.parse(text(r)).cancelled + "|" + lastJob.method, "false|device.cancelNotification", "cancel_notification");
answers["device.toast"] = { result: { shown: true, duration: "short" } };
r = Mcp.call("android_toast", { text: "Hello" });
eq(JSON.parse(text(r)).shown + "|" + lastJob.method + "|" + lastJob.params.text, "true|device.toast|Hello", "toast");
answers["device.speak"] = { result: { queued: true, utteranceId: "genisys-2", language: "en-US", done: true } };
r = Mcp.call("android_speak", { text: "Build done", language: "en-US", waitMs: 30000 });
eq(JSON.parse(text(r)).done + "|" + lastJob.method + "|" + lastJob.params.text + "|" + lastJob.params.waitMs + "|" + ("rate" in lastJob.params),
    "true|device.speak|Build done|30000|false", "speak");
ttl = lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt;
check(ttl > 30000, "speak with a wait gets a longer call (" + ttl + ")");
answers["device.stopSpeaking"] = { result: { stopped: false } };
r = Mcp.call("android_stop_speaking", {});
eq(JSON.parse(text(r)).stopped + "|" + lastJob.method, "false|device.stopSpeaking", "stop_speaking");

answers["device.getClipboard"] = { result: { text: "copied", empty: false, truncated: false, length: 6 } };
r = Mcp.call("android_get_clipboard", {});
eq(JSON.parse(text(r)).text + "|" + lastJob.method, "copied|device.getClipboard", "get_clipboard");
answers["device.listApps"] = { result: { count: 1, total: 1, apps: [{ packageName: "com.example.app", label: "Example" }] } };
r = Mcp.call("android_list_apps", { query: "exam" });
eq(JSON.parse(text(r)).apps[0].packageName + "|" + lastJob.params.query, "com.example.app|exam", "list_apps");
answers["device.launchApp"] = { result: { launched: true, "package": "com.example.app" } };
r = Mcp.call("android_launch_app", { "package": "com.example.app" });
eq(JSON.parse(text(r)).launched + "|" + lastJob.params["package"], "true|com.example.app", "launch_app");
r = Mcp.call("android_launch_app", { "package": "com.example.app", uri: "https://example.com/orders/7" });
eq(lastJob.params.uri, "https://example.com/orders/7", "launch_app with a deep link");
answers["device.findContacts"] = { result: { count: 1, contacts: [{ id: 1, name: "Kim" }] } };
r = Mcp.call("android_find_contacts", { query: "Kim", limit: 3 });
eq(JSON.parse(text(r)).contacts[0].name + "|" + lastJob.params.limit + "|" + ("includeEmails" in lastJob.params), "Kim|3|false", "find_contacts");
answers["device.getRecentNotifications"] = { result: { count: 1, more: false, notifications: [{ packageName: "com.kakao.talk", title: "Kim" }] } };
r = Mcp.call("android_get_recent_notifications", { limit: 3, "package": "com.kakao.talk" });
eq(JSON.parse(text(r)).notifications[0].title + "|" + lastJob.method + "|" + lastJob.params.limit + "|" + lastJob.params["package"] + "|" + ("includeRemoved" in lastJob.params),
    "Kim|device.getRecentNotifications|3|com.kakao.talk|false", "get_recent_notifications");
answers["device.setVolume"] = { result: { stream: "music", level: 4, max: 15 } };
r = Mcp.call("android_set_volume", { level: 4 });
eq(JSON.parse(text(r)).level + "|" + ("stream" in lastJob.params), "4|false", "set_volume");
r = Mcp.call("android_set_volume", { percent: 50 });
eq(lastJob.params.percent + "|" + ("level" in lastJob.params), "50|false", "set_volume by percent");
answers["device.sendSms"] = { result: { to: "01012345678", parts: 1, sentParts: 1, status: "sent" } };
r = Mcp.call("android_send_sms", { to: "010-1234-5678", text: "hello" });
eq(JSON.parse(text(r)).status + "|" + lastJob.method + "|" + lastJob.params.to, "sent|device.sendSms|010-1234-5678", "send_sms");
ttl = lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt;
check(ttl > 20000, "send_sms waits for the phone's send (" + ttl + ")");
var smsTool = null, dialTool = null;
listed = Mcp.tools();
for (i = 0; i < listed.length; i++) { if (listed[i].name === "android_send_sms") smsTool = listed[i]; if (listed[i].name === "android_dial") dialTool = listed[i]; }
check(/may cost money/.test(smsTool.description) && smsTool.inputSchema.required.join(",") === "to,text", "send_sms says it reaches people and costs money");
check(/never places the call/.test(dialTool.description), "dial says it never places the call");
answers["device.replyNotification"] = { result: { replied: true, key: "k1" } };
r = Mcp.call("android_reply_notification", { key: "k1", text: "on my way" });
eq(JSON.parse(text(r)).replied + "|" + lastJob.method + "|" + lastJob.params.key + "|" + lastJob.params.text, "true|device.replyNotification|k1|on my way", "reply_notification");
var replyTool = null;
listed = Mcp.tools();
for (i = 0; i < listed.length; i++) if (listed[i].name === "android_reply_notification") replyTool = listed[i];
check(/REACHES WHOEVER SENT THE MESSAGE/.test(replyTool.description) && replyTool.inputSchema.required.join(",") === "key,text", "reply_notification says it reaches other people");
answers["device.getCalendarEvents"] = { result: { count: 1, more: false, events: [{ title: "Lunch" }] } };
r = Mcp.call("android_get_calendar_events", { from: 1, to: 2 });
eq(JSON.parse(text(r)).events[0].title + "|" + lastJob.params.from + "|" + ("limit" in lastJob.params), "Lunch|1|false", "get_calendar_events");
answers["device.getCallLog"] = { result: { count: 1, calls: [{ type: "missed" }] } };
r = Mcp.call("android_get_call_log", { type: "missed" });
eq(JSON.parse(text(r)).calls[0].type + "|" + lastJob.params.type, "missed|missed", "get_call_log");
answers["device.readFile"] = { result: { path: "a.txt", data: "hi", eof: true } };
r = Mcp.call("android_read_file", { path: "a.txt", encoding: "utf8" });
eq(JSON.parse(text(r)).data + "|" + lastJob.params.encoding + "|" + ("root" in lastJob.params), "hi|utf8|false", "read_file");
answers["device.downloadFile"] = { result: { saved: true, path: "a.pdf", bytes: 3 } };
r = Mcp.call("android_download_file", { url: "https://example.com/a.pdf", path: "a.pdf", timeoutMs: 45000 });
eq(JSON.parse(text(r)).saved + "|" + lastJob.params.timeoutMs + "|" + lastJob.params.target, "true|45000|device", "download_file to the phone");
ttl = lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt;
check(ttl > 45000, "download_file waits for the download (" + ttl + ")");
answers["device.downloadFile"] = { result: { stored: "gateway", fileId: "f_abcdefghijklmnopqrstuvwx", downloadUrl: "https://gw.example.com/v1/devices/dev-1/files/f_abcdefghijklmnopqrstuvwx", partial: true, truncated: true } };
r = Mcp.call("android_download_file", { url: "https://example.com/a.iso", name: "a.iso", maxBytes: 1000, offset: 10, length: 5000, root: "downloads" });
eq(JSON.parse(text(r)).stored + "|" + lastJob.params.target + "|" + lastJob.params.name + "|" + lastJob.params.offset + "|" + lastJob.params.length + "|" + ("root" in lastJob.params) + "|" + ("path" in lastJob.params),
    "gateway|gateway|a.iso|10|5000|false|false", "download_file without a path goes to the gateway, with its range and cap");
ttl = lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt;
eq(ttl, 1830000, "a 30-minute download keeps its job past the download (" + ttl + ")");
r = Mcp.call("android_list_stored_files", { limit: 5 });
eq(JSON.parse(text(r)).files[0].path, "/v1/devices/dev-1/files?limit=5", "list_stored_files reads the gateway");
answers["device.setTimer"] = { result: { requested: true, seconds: 60 } };
r = Mcp.call("android_set_timer", { seconds: 60 });
eq(JSON.parse(text(r)).seconds + "|" + lastJob.params.seconds, "60|60", "set_timer");
answers["device.setDoNotDisturb"] = { result: { mode: "priority", previous: "off" } };
r = Mcp.call("android_set_do_not_disturb", { mode: "priority" });
eq(JSON.parse(text(r)).previous + "|" + lastJob.params.mode, "off|priority", "set_do_not_disturb");
answers["device.scanBluetooth"] = { result: { count: 2, types: { classic: 1, le: 1, dual: 0, unknown: 0 }, devices: [] } };
r = Mcp.call("android_scan_bluetooth", { durationMs: 15000, includePaired: true });
eq(JSON.parse(text(r)).count + "|" + lastJob.method + "|" + lastJob.params.durationMs + "|" + lastJob.params.includePaired,
    "2|device.scanBluetooth|15000|true", "scan_bluetooth");
answers["device.scanWifi"] = { result: { count: 3, fresh: false, throttled: true, networks: [] } };
r = Mcp.call("android_scan_wifi", { timeoutMs: 8000, maxNetworks: 20 });
eq(JSON.parse(text(r)).throttled + "|" + lastJob.method + "|" + lastJob.params.timeoutMs + "|" + lastJob.params.maxNetworks,
    "true|device.scanWifi|8000|20", "scan_wifi");
answers["device.getCellInfo"] = { result: { generation: "5G", cells: [], missing: ["location"] } };
r = Mcp.call("android_get_cell_info", { includeNeighbors: false });
eq(JSON.parse(text(r)).missing[0] + "|" + lastJob.method + "|" + lastJob.params.includeNeighbors, "location|device.getCellInfo|false", "get_cell_info");
answers["device.scanCode"] = { result: { found: true, format: "ean13", kind: "text", text: "8801234567893" } };
r = Mcp.call("android_scan_code", { timeoutMs: 15000, formats: "ean13", sendEvent: false });
eq(JSON.parse(text(r)).format + "|" + lastJob.method + "|" + lastJob.params.timeoutMs + "|" + lastJob.params.sendEvent,
    "ean13|device.scanCode|15000|false", "scan_code");
answers["device.pressNotificationAction"] = { result: { pressed: true, key: "k", index: 0, action: "Reply" } };
r = Mcp.call("android_press_notification_action", { key: "k", index: 0 });
eq(JSON.parse(text(r)).pressed + "|" + lastJob.params.index + "|" + ("action" in lastJob.params), "true|0|false", "press_notification_action");
lastJob = null;
var jobBeforePress = lastJob;
r = Mcp.call("android_press_notification_action", { key: "k", action: "Dismiss", index: 1 });
check(r.isError && /not both/.test(text(r)) && lastJob === jobBeforePress, "press_notification_action refuses a title and an index together");
r = Mcp.call("android_press_notification_action", { key: "k" });
eq(r.isError + "|" + lastJob, "true|null", "press_notification_action refuses a call with no button");
answers["device.openNotification"] = { result: { opened: true, key: "k", packageName: "com.example" } };
r = Mcp.call("android_open_notification", { key: "k" });
eq(JSON.parse(text(r)).opened + "|" + lastJob.method, "true|device.openNotification", "open_notification");
answers["device.getSoundStatus"] = { result: { ringerMode: "normal", silent: false } };
r = Mcp.call("android_get_sound_status", {});
eq(JSON.parse(text(r)).ringerMode + "|" + lastJob.method, "normal|device.getSoundStatus", "get_sound_status");
answers["device.moveFile"] = { result: { moved: true, toPath: "b" } };
r = Mcp.call("android_move_file", { path: "a", toPath: "b" });
eq(JSON.parse(text(r)).moved + "|" + lastJob.params.toPath + "|" + ("toRoot" in lastJob.params), "true|b|false", "move_file");
answers["device.copyFile"] = { result: { copied: true, toPath: "c" } };
r = Mcp.call("android_copy_file", { path: "a", toPath: "c", toRoot: "downloads" });
eq(JSON.parse(text(r)).copied + "|" + lastJob.params.toRoot, "true|downloads", "copy_file");
answers["device.makeDirectory"] = { result: { created: false, path: "d" } };
r = Mcp.call("android_make_directory", { path: "d" });
eq(JSON.parse(text(r)).created + "|" + lastJob.method, "false|device.makeDirectory", "make_directory");
answers["device.readNfc"] = { result: { id: "04a1b2", techs: ["NfcA"], ndef: null } };
r = Mcp.call("android_read_nfc", { timeoutMs: 20000 });
eq(JSON.parse(text(r)).id + "|" + lastJob.method + "|" + lastJob.params.timeoutMs, "04a1b2|device.readNfc|20000", "read_nfc");
answers["ui.tap"] = { result: { performed: "tap", x: 100, y: 200, holdMs: 50 } };
r = Mcp.call("android_tap", { x: 100, y: 200 });
eq(JSON.parse(text(r)).performed + "|" + lastJob.method + "|" + lastJob.params.x + "|" + lastJob.params.y + "|" + ("query" in lastJob.params),
    "tap|ui.tap|100|200|false", "tap at a point");
r = Mcp.call("android_tap", { query: "Map", holdMs: 700 });
eq(lastJob.params.query + "|" + lastJob.params.holdMs + "|" + ("x" in lastJob.params), "Map|700|false", "tap on a node");
var jobsBeforeTap = lastJob;
r = Mcp.call("android_tap", {});
check(r.isError && /query or both x and y/.test(text(r)) && lastJob === jobsBeforeTap, "a tap with no target is refused before sending");
r = Mcp.call("android_tap", { query: "Map", x: 1, y: 2 });
check(r.isError && lastJob === jobsBeforeTap, "a tap with both a query and a point is refused");
r = Mcp.call("android_tap", { x: 1 });
check(r.isError && lastJob === jobsBeforeTap, "a tap with x but no y is refused");
answers["ui.swipe"] = { result: { performed: "swipe", from: [1, 2], to: [3, 4], durationMs: 300 } };
r = Mcp.call("android_swipe", { direction: "left", query: { id: "pager" } });
eq(lastJob.method + "|" + lastJob.params.direction + "|" + lastJob.params.query.id + "|" + ("x1" in lastJob.params), "ui.swipe|left|pager|false", "swipe by direction");
r = Mcp.call("android_swipe", { x1: 1, y1: 2, x2: 3, y2: 4, durationMs: 500 });
eq([lastJob.params.x1, lastJob.params.y1, lastJob.params.x2, lastJob.params.y2, lastJob.params.durationMs].join(",") + "|" + ("direction" in lastJob.params),
    "1,2,3,4,500|false", "swipe between points");
var jobBeforeSwipe = lastJob;
r = Mcp.call("android_swipe", { direction: "up", x1: 1, y1: 2, x2: 3, y2: 4 });
check(r.isError && /not both/.test(text(r)) && lastJob === jobBeforeSwipe, "a swipe with both a direction and points is refused before sending");
answers["ui.readScreen"] = { result: { count: 1, lines: ["Hello"], text: "Hello", truncated: false } };
r = Mcp.call("android_read_screen", { maxLines: 20 });
eq(JSON.parse(text(r)).text + "|" + lastJob.method + "|" + lastJob.params.maxLines, "Hello|ui.readScreen|20", "read_screen");
answers["device.setSystemSettings"] = { result: { changed: ["screenOffTimeoutMs"], previous: { screenOffTimeoutMs: 30000 } } };
r = Mcp.call("android_set_system_settings", { screenOffTimeoutMs: 60000 });
eq(JSON.parse(text(r)).previous.screenOffTimeoutMs + "|" + lastJob.params.screenOffTimeoutMs + "|" + ("brightness" in lastJob.params),
    "30000|60000|false", "set_system_settings");
r = Mcp.call("android_set_system_settings", { brightness: 10, airplaneMode: true });
eq(lastJob.params.brightness + "|" + ("airplaneMode" in lastJob.params), "10|false", "set_system_settings never sends airplane mode");
answers["runtime.evaluateJs"] = { result: { value: { sum: 42 }, durationMs: 7, console: [], consoleTruncated: false } };
r = Mcp.call("android_evaluate_js", { script: "({ sum: 6 * 7 })", timeoutMs: 100000 });
eq(JSON.parse(text(r)).value.sum + "|" + lastJob.params.script + "|" + lastJob.params.timeoutMs, "42|({ sum: 6 * 7 })|100000", "evaluate_js");
ttl = lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt;
check(ttl >= 100000, "evaluate_js keeps the job alive past the script's time limit (" + ttl + ")");
answers["runtime.evaluateJs"] = { error: { code: -32020, message: "x is not defined", data: { reason: "SCRIPT_ERROR", details: { code: "SCRIPT_ERROR", stack: "ReferenceError at remote.js:1", console: [{ level: "log", message: "before" }] } } } };
r = Mcp.call("android_evaluate_js", { script: "console.log('before'); x" });
check(r.isError && /SCRIPT_ERROR: x is not defined/.test(text(r)) && /remote\.js:1/.test(text(r)) && /before/.test(text(r)),
    "evaluate_js shows the error, its stack and the console");
answers["device.listCalendars"] = { result: { count: 0, calendars: [] } };
r = Mcp.call("android_list_calendars", {});
eq(JSON.parse(text(r)).calendars.length, 0, "list_calendars");
answers["device.setTorch"] = { result: { on: true } };
r = Mcp.call("android_set_torch", {});
eq(JSON.parse(text(r)).on + "|" + lastJob.params.on + "|" + ("level" in lastJob.params), "true|true|false", "set_torch");
r = Mcp.call("android_set_torch", { level: 50, durationMs: 60000, blinkMs: 1000 });
eq([lastJob.params.level, lastJob.params.durationMs, lastJob.params.blinkMs].join(","), "50,60000,1000", "set_torch with brightness, timer and blinking");
answers["device.getTorch"] = { result: { on: true, blinking: false, level: 100 } };
r = Mcp.call("android_get_torch", {});
eq(JSON.parse(text(r)).level + "|" + lastJob.method, "100|device.getTorch", "get_torch");
answers["signal.ggwaveSend"] = { result: { sent: true, protocol: "audible_fast", bytes: 2, durationMs: 1800 } };
r = Mcp.call("android_ggwave_send", { text: "hi" });
eq(JSON.parse(text(r)).sent + "|" + lastJob.params.text + "|" + ("protocol" in lastJob.params), "true|hi|false", "ggwave_send");
r = Mcp.call("android_ggwave_send", { text: "hi", protocol: "audible_fastest", volume: 70 });
eq(lastJob.params.protocol + "|" + lastJob.params.volume, "audible_fastest|70", "ggwave_send with protocol and volume");
r = Mcp.call("android_ggwave_send", { text: "hi", protocol: "mt_normal", payloadLength: 16, dss: true });
eq([lastJob.params.protocol, lastJob.params.payloadLength, lastJob.params.dss, "volume" in lastJob.params].join("|"),
    "mt_normal|16|true|false", "ggwave_send with a fixed length and dss");
answers["signal.ggwaveListen"] = { result: { listening: true, since: 1700000000000, received: 0, lastReceivedAt: null } };
r = Mcp.call("android_ggwave_listen", {});
eq(JSON.parse(text(r)).listening + "|" + lastJob.params.enabled, "true|true", "ggwave_listen");
r = Mcp.call("android_ggwave_listen", { enabled: false });
eq(lastJob.params.enabled, false, "ggwave_listen off");
answers["signal.getGgwave"] = { result: { listening: false, received: 0 } };
r = Mcp.call("android_get_ggwave", {});
eq(lastJob.method, "signal.getGgwave", "get_ggwave");
answers["device.openSettings"] = { result: { opened: true, screen: "settings" } };
r = Mcp.call("android_open_settings", {});
eq(JSON.parse(text(r)).screen + "|" + ("screen" in lastJob.params), "settings|false", "open_settings");

// lost phone
answers["device.ring"] = { result: { ringing: true, until: 99 } };
r = Mcp.call("android_ring", { seconds: 60 });
eq(JSON.parse(text(r)).ringing + "|" + lastJob.method + "|" + lastJob.params.seconds, "true|device.ring|60", "ring");
answers["device.stopRing"] = { result: { stopped: true } };
r = Mcp.call("android_stop_ring", {});
eq(JSON.parse(text(r)).stopped + "|" + lastJob.method, "true|device.stopRing", "stop_ring");
answers["device.setLostMode"] = { result: { enabled: true } };
r = Mcp.call("android_set_lost_mode", { message: "Lost phone", contact: "+82 10-0000-0000" });
eq(lastJob.params.enabled + "|" + lastJob.params.message + "|" + lastJob.params.contact, "true|Lost phone|+82 10-0000-0000", "set_lost_mode turns it on");
r = Mcp.call("android_set_lost_mode", { enabled: false, message: "ignored" });
eq(lastJob.params.enabled + "|" + ("message" in lastJob.params), "false|false", "and off sends no message");
answers["device.lockNow"] = { result: { locked: true, method: "device_admin" } };
r = Mcp.call("android_lock_now", {});
eq(JSON.parse(text(r)).method + "|" + lastJob.method, "device_admin|device.lockNow", "lock_now");
answers["device.setLocationReport"] = { result: { enabled: true, intervalMinutes: 30 } };
r = Mcp.call("android_set_location_report", { intervalMinutes: 30, accuracy: "approximate" });
eq(lastJob.method + "|" + lastJob.params.intervalMinutes + "|" + lastJob.params.accuracy + "|" + lastJob.params.enabled,
    "device.setLocationReport|30|approximate|true", "set_location_report turns reports on when enabled is left out");
r = Mcp.call("android_set_location_report", { enabled: false });
eq(lastJob.params.enabled, false, "and enabled false turns them off");
answers["device.takePhoto"] = { result: { camera: "front", fileId: "f_aaaaaaaaaaaaaaaaaaaaaaaa", downloadUrl: "https://gw.example.com/v1/devices/dev-1/files/f_aaaaaaaaaaaaaaaaaaaaaaaa" } };
r = Mcp.call("android_take_photo", { maxSide: 800 });
eq(JSON.parse(text(r)).camera + "|" + lastJob.method + "|" + lastJob.params.maxSide + "|" + ("camera" in lastJob.params), "front|device.takePhoto|800|false", "take_photo leaves the camera to the phone (front)");
answers["device.takePhoto"] = { result: { camera: "back", fileId: "f_bbbbbbbbbbbbbbbbbbbbbbbb", downloadUrl: "https://gw.example.com/v1/devices/dev-1/files/f_bbbbbbbbbbbbbbbbbbbbbbbb" } };
r = Mcp.call("android_take_photo", { camera: "back", quality: 90 });
eq(JSON.parse(text(r)).camera + "|" + lastJob.method + "|" + lastJob.params.camera + "|" + lastJob.params.quality, "back|device.takePhoto|back|90", "take_photo with the rear camera");
r = Mcp.call("android_take_photo", {});
eq(("camera" in lastJob.params) + "|" + ("maxSide" in lastJob.params), "false|false", "take_photo with the phone's defaults");
eq(("count" in lastJob.params) + "|" + ("intervalMs" in lastJob.params), "false|false", "take_photo takes one photo by default");
r = Mcp.call("android_take_photo", { camera: "back", count: 4, intervalMs: 2000 });
eq(lastJob.params.count + "|" + lastJob.params.intervalMs, "4|2000", "take_photo passes a burst's count and interval");
ttl = lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt;
check(ttl >= 4 * (15000 + 2000), "take_photo keeps a burst's job alive for every photo: " + ttl);
answers["device.recordAudio"] = { result: { stored: "gateway", fileId: "f_cccccccccccccccccccccccc", contentType: "audio/mp4", durationMs: 120000 } };
r = Mcp.call("android_record_audio", { durationSec: 120 });
eq(JSON.parse(text(r)).contentType + "|" + lastJob.method + "|" + lastJob.params.durationSec, "audio/mp4|device.recordAudio|120", "record_audio");
ttl = lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt;
check(ttl >= 120000 + 30000, "record_audio keeps the job alive past the recording: " + ttl);
r = Mcp.call("android_record_audio", {});
eq(typeof lastJob.params.durationSec, "undefined", "record_audio leaves the length to the phone's default");
ttl = lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt;
check(ttl >= 90000 + 30000, "record_audio waits for the default 90 seconds: " + ttl);
answers["device.recordVideo"] = { result: { stored: "gateway", fileId: "f_dddddddddddddddddddddddd", contentType: "video/mp4", camera: "front" } };
r = Mcp.call("android_record_video", { camera: "front", durationSec: 60, maxSide: 1920, audio: false });
eq(JSON.parse(text(r)).contentType + "|" + lastJob.method + "|" + lastJob.params.camera + "|" + lastJob.params.durationSec + "|"
    + lastJob.params.maxSide + "|" + lastJob.params.audio, "video/mp4|device.recordVideo|front|60|1920|false", "record_video");
ttl = lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt;
check(ttl >= 60000 + 240000, "record_video keeps the job alive past the recording and upload: " + ttl);
r = Mcp.call("android_record_video", {});
eq(typeof lastJob.params.camera + "|" + typeof lastJob.params.durationSec + "|" + typeof lastJob.params.audio, "undefined|undefined|undefined",
    "record_video leaves camera, length and sound to the phone's defaults");
answers["device.takeScreenshot"] = { result: { stored: "gateway", fileId: "f_eeeeeeeeeeeeeeeeeeeeeeee", contentType: "image/jpeg", format: "jpeg" } };
r = Mcp.call("android_take_screenshot", { maxSide: 1280, quality: 70 });
eq(JSON.parse(text(r)).fileId + "|" + lastJob.method + "|" + lastJob.params.maxSide + "|" + lastJob.params.quality + "|" + ("format" in lastJob.params),
    "f_eeeeeeeeeeeeeeeeeeeeeeee|device.takeScreenshot|1280|70|false", "take_screenshot");
ttl = lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt;
check(ttl >= 10000 + 60000, "take_screenshot keeps the job alive past the capture and upload: " + ttl);
answers["device.takeScreenshot"] = { error: { code: -32010, message: "screen capture is not on on the device", data: { reason: "PERMISSION_DENIED" } } };
r = Mcp.call("android_take_screenshot", { format: "png" });
eq(r.isError + "|" + lastJob.params.format, "true|png", "take_screenshot reports PERMISSION_DENIED as a tool error");
answers["device.recordScreen"] = { result: { stored: "gateway", fileId: "f_ffffffffffffffffffffffff", contentType: "video/mp4", audio: true } };
r = Mcp.call("android_record_screen", { durationSec: 120, maxSide: 1920, audio: false });
eq(JSON.parse(text(r)).contentType + "|" + lastJob.method + "|" + lastJob.params.durationSec + "|" + lastJob.params.maxSide + "|"
    + lastJob.params.audio, "video/mp4|device.recordScreen|120|1920|false", "record_screen");
ttl = lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt;
check(ttl >= 120000 + 240000, "record_screen keeps the job alive past the recording and upload: " + ttl);
r = Mcp.call("android_record_screen", {});
eq(typeof lastJob.params.durationSec + "|" + typeof lastJob.params.maxSide + "|" + typeof lastJob.params.audio,
    "undefined|undefined|undefined", "record_screen leaves length, size and sound to the phone's defaults");
ttl = lastJob.params._meta.expiresAt - lastJob.params._meta.createdAt;
check(ttl >= 90000 + 240000, "record_screen waits for the default 90 seconds: " + ttl);
answers["device.recordScreen"] = { error: { code: -32010, message: "screen capture is not on on the device", data: { reason: "PERMISSION_DENIED" } } };
r = Mcp.call("android_record_screen", { durationSec: 5 });
eq(r.isError, true, "record_screen reports PERMISSION_DENIED as a tool error");
// The phone checks the length against its schema; the tool passes its refusal on.
answers["device.recordScreen"] = { error: { code: -32602, message: "durationSec: at most 300", data: { reason: "INVALID_PARAMS" } } };
r = Mcp.call("android_record_screen", { durationSec: 301 });
check(r.isError && /INVALID_PARAMS/.test(text(r)) && lastJob.params.durationSec === 301,
    "record_screen passes on the phone's refusal of a recording longer than five minutes: " + text(r));
answers["device.getSecurityStatus"] = { result: { canLock: true } };
r = Mcp.call("android_get_security_status", {});
eq(JSON.parse(text(r)).canLock, true, "get_security_status");
r = Mcp.call("android_list_reports", { kind: ["location", "sim_changed"], limit: 10 });
eq(JSON.parse(text(r)).reports[0].path, "/v1/devices/dev-1/reports?kind=location%2Csim_changed&limit=10", "list_reports reads the gateway with its filters");
check(typeof readTimeout === "number" && readTimeout > 0 && readTimeout <= Mcp.status().callTimeoutMs,
    "and its read is held to the time left of the call (" + readTimeout + " of " + Mcp.status().callTimeoutMs + " ms)");
r = Mcp.call("android_list_reports", { kind: ["camera"] });
check(r.isError && /INVALID_PARAMS/.test(text(r)), "list_reports refuses an unknown kind");
r = Mcp.call("android_list_phone_events", { kind: ["power", "script"], after: 6 });
eq(JSON.parse(text(r)).events[0].path, "/v1/devices/dev-1/events?kind=power%2Cscript&after=6", "list_phone_events reads newer events from the gateway");
r = Mcp.call("android_list_phone_events", { kind: ["camera"] });
check(r.isError && /INVALID_PARAMS/.test(text(r)), "list_phone_events refuses an unknown kind");
r = Mcp.call("android_list_phone_events", { after: 1, cursor: "2" });
check(r.isError && /INVALID_PARAMS/.test(text(r)), "list_phone_events takes after or cursor, not both");

// a failed job becomes an error result
answers["ui.click"] = { error: { code: -32012, message: "the screen exposes no accessibility information", data: { reason: "INACCESSIBLE_SCREEN" } } };
r = Mcp.call("android_click", { query: { text: "Pay" } });
eq(r.isError, true, "a failed job is an error result");
eq(text(r), "Error: INACCESSIBLE_SCREEN: the screen exposes no accessibility information", "with its reason");
check(text(r).indexOf(TOKEN) < 0, "and a call that went out with the secret returns an error without it");

// device choice
devices = [{ deviceId: "dev-1", revokedAt: null }, { deviceId: "dev-2", revokedAt: null }, { deviceId: "dev-3", revokedAt: 5 }];
r = Mcp.call("android_ping", {});
check(r.isError && /pass deviceId \(one of dev-1, dev-2\)/.test(text(r)), "several devices: deviceId is required");
devices = [{ deviceId: "dev-3", revokedAt: 5 }];
r = Mcp.call("android_ping", {});
check(r.isError && /no Android device/.test(text(r)), "only revoked devices");
devices = [{ deviceId: "dev-1", revokedAt: null }];
r = Mcp.call("android_ping", { deviceId: "" });
check(r.isError && /deviceId must be/.test(text(r)), "an empty deviceId is refused, not taken as the only phone");
r = Mcp.call("android_ping", { deviceId: 1 });
check(r.isError && /deviceId must be/.test(text(r)), "a deviceId that is not a string is refused");
r = Mcp.call("android_ping", { deviceId: "../x" });
check(r.isError && /INVALID_REQUEST/.test(text(r)), "a bad deviceId is refused");
r = Mcp.call("android_unknown", {});
check(r.isError && /unknown tool/.test(text(r)), "unknown tool");

print(passed + " passed, " + failed + " failed");
if (IS_NODE) process.exit(failed === 0 ? 0 : 1); else WScript.Quit(failed === 0 ? 0 : 1);
