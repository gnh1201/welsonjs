// genisys-mcp.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// MCP tools of mcploader.js for WelsonJS Genisys, the Android accessibility
// agent (#97), ES3. MCP stays on the WelsonJS side: the phone has no MCP server
// and only runs the jobs that lib/genisys.js sends through the gateway.
//
// Only the tools named in data/genisys.json ("mcpTools") are offered, and only
// when its "gateway" is set. The admin token comes from the credential store
// (data/apikey.json, provider "genisys"). Enrollment and revocation are not
// tools: they stay with the person, through lib/genisys.js.
//
//   { "gateway": "https://genisys.example.com",
//     "mcpTools": ["android_get_current_window", "android_get_ui_tree", "android_click"] }
//
var CONFIG_FILE = "data/genisys.json";

var QUERY_SCHEMA = {
    "type": "object",
    "description": "Accessibility node query; every field given must match. "
        + "id: resource ID (\"com.example:id/ok\" or just \"ok\"); text, desc, hint: exact; "
        + "textContains, descContains: case-insensitive substring; className (\"Button\" or the full name); packageName; "
        + "clickable, enabled, checked, focused, scrollable, editable, selected: booleans; "
        + "path: a node path from android_get_ui_tree such as \"0.2.1\"; index: which match to use, from 0.",
    "properties": {
        "id": { "type": "string" },
        "text": { "type": "string" },
        "textContains": { "type": "string" },
        "desc": { "type": "string" },
        "descContains": { "type": "string" },
        "hint": { "type": "string" },
        "className": { "type": "string" },
        "packageName": { "type": "string" },
        "clickable": { "type": "boolean" },
        "enabled": { "type": "boolean" },
        "checked": { "type": "boolean" },
        "focused": { "type": "boolean" },
        "scrollable": { "type": "boolean" },
        "editable": { "type": "boolean" },
        "selected": { "type": "boolean" },
        "path": { "type": "string" },
        "index": { "type": "integer", "minimum": 0, "maximum": 999 }
    },
    "additionalProperties": false
};

var DEVICE_ID_SCHEMA = {
    "type": "string",
    "description": "Device ID from android_list_devices. May be left out when exactly one device is enrolled."
};

var COMMON = " Works only through Android accessibility information: there are no screenshots, OCR or "
    + "coordinates, and a screen that exposes nothing is reported as INACCESSIBLE_SCREEN.";

function schema(properties, required) {
    var p = { "deviceId": DEVICE_ID_SCHEMA };
    for (var k in properties) if (Object.prototype.hasOwnProperty.call(properties, k)) p[k] = properties[k];
    return { "type": "object", "properties": p, "required": required || [] };
}

// name -> { title, description, inputSchema, run(device, args) }
var TOOLS = {
    "android_list_devices": {
        "title": "List Android devices",
        "description": "List the Android phones enrolled with the WelsonJS Genisys gateway (ID, name, label, last seen, revoked).",
        "inputSchema": { "type": "object", "properties": {} }
    },
    "android_ping": {
        "title": "Check an Android device",
        "description": "Ask the phone for its agent version and whether its accessibility service is on.",
        "inputSchema": schema({}),
        "run": function(d) { return d.ping(); }
    },
    "android_get_current_window": {
        "title": "Get the current Android window",
        "description": "Package, activity (when known), title and window ID of the app in front." + COMMON,
        "inputSchema": schema({}),
        "run": function(d) { return d.getCurrentWindow(); }
    },
    "android_get_ui_tree": {
        "title": "Get the Android UI tree",
        "description": "The accessibility node tree of the current screen, with each node's path, text, description, "
            + "resource ID, class, bounds and actions. Password fields never show their text." + COMMON,
        "inputSchema": schema({
            "maxDepth": { "type": "integer", "minimum": 1, "maximum": 50, "default": 25 },
            "maxNodes": { "type": "integer", "minimum": 1, "maximum": 2000, "default": 500 },
            "includeText": { "type": "boolean", "default": true },
            "visibleOnly": { "type": "boolean", "default": true }
        }),
        "run": function(d, a) {
            return d.getUiTree({ maxDepth: a.maxDepth, maxNodes: a.maxNodes, includeText: a.includeText, visibleOnly: a.visibleOnly });
        }
    },
    "android_find_nodes": {
        "title": "Find Android UI nodes",
        "description": "Find the nodes of the current screen that match a query." + COMMON,
        "inputSchema": schema({
            "query": QUERY_SCHEMA,
            "limit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 10 },
            "includeText": { "type": "boolean", "default": true }
        }, ["query"]),
        "run": function(d, a) { return { "nodes": d.findNodes(a.query, { limit: a.limit, includeText: a.includeText }) }; }
    },
    "android_wait_for": {
        "title": "Wait for an Android UI node",
        "description": "Wait on the phone, up to timeoutMs, until a node matching the query appears (or, with gone, disappears)." + COMMON,
        "inputSchema": schema({
            "query": QUERY_SCHEMA,
            "timeoutMs": { "type": "integer", "minimum": 0, "maximum": 30000, "default": 5000 },
            "gone": { "type": "boolean", "default": false }
        }, ["query"]),
        "run": function(d, a) { return d.waitFor(a.query, a.timeoutMs, { gone: a.gone === true }); }
    },
    "android_get_events": {
        "title": "Get Android accessibility events",
        "description": "Recent accessibility events (type, package, class, window, time; never their text) after sinceSeq.",
        "inputSchema": schema({
            "sinceSeq": { "type": "integer", "minimum": 0, "default": 0 },
            "limit": { "type": "integer", "minimum": 1, "maximum": 200, "default": 50 }
        }),
        "run": function(d, a) { return d.getEvents(a.sinceSeq, a.limit); }
    },
    "android_click": {
        "title": "Click an Android UI node",
        "description": "Click the first node that matches the query (or its nearest clickable ancestor). Acts on the phone." + COMMON,
        "inputSchema": schema({ "query": QUERY_SCHEMA }, ["query"]),
        "run": function(d, a) { return d.click(a.query); }
    },
    "android_long_click": {
        "title": "Long-click an Android UI node",
        "description": "Long-click the first node that matches the query. Acts on the phone." + COMMON,
        "inputSchema": schema({ "query": QUERY_SCHEMA }, ["query"]),
        "run": function(d, a) { return d.longClick(a.query); }
    },
    "android_set_text": {
        "title": "Set text in an Android field",
        "description": "Replace the text of the editable node that matches the query. Acts on the phone." + COMMON,
        "inputSchema": schema({
            "query": QUERY_SCHEMA,
            "text": { "type": "string", "maxLength": 4096 }
        }, ["query", "text"]),
        "run": function(d, a) { return d.setText(a.query, a.text); }
    },
    "android_scroll": {
        "title": "Scroll an Android UI node",
        "description": "Scroll the node that matches the query (or its nearest scrollable ancestor). Acts on the phone." + COMMON,
        "inputSchema": schema({
            "query": QUERY_SCHEMA,
            "direction": { "type": "string", "enum": ["forward", "backward", "up", "down", "left", "right"], "default": "forward" }
        }, ["query"]),
        "run": function(d, a) { return d.scroll(a.query, a.direction); }
    },
    "android_global_action": {
        "title": "Press an Android system button",
        "description": "Back, home, recent apps, notifications or quick settings. Acts on the phone.",
        "inputSchema": schema({
            "action": { "type": "string", "enum": ["back", "home", "recents", "notifications", "quickSettings"] }
        }, ["action"]),
        "run": function(d, a) { return d.globalAction(a.action); }
    }
};

var settings = null;
var gateway = null;

function hasOwn(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k);
}

function loadSettings() {
    if (settings) return settings;
    var s = { gateway: "", tools: {} };
    try {
        var FILE = require("lib/file");
        if (FILE.fileExists(CONFIG_FILE)) {
            var data = JSON.parse(FILE.readFile(CONFIG_FILE, FILE.CdoCharset.CdoUTF_8));
            if (data && typeof data.gateway === "string") s.gateway = data.gateway;
            var list = (data && data.mcpTools) || [];
            for (var i = 0; i < list.length; i++) {
                if (hasOwn(TOOLS, list[i])) s.tools[list[i]] = true;
            }
        }
    } catch (e) {
        s.error = "cannot read " + CONFIG_FILE + ": " + (e.message || e.description || e);
    }
    settings = s;
    return s;
}

// For tests and for scripts that configure it in code.
function configure(options) {
    options = options || {};
    var s = { gateway: options.gateway || "", tools: {} };
    var list = options.mcpTools || [];
    for (var i = 0; i < list.length; i++) if (hasOwn(TOOLS, list[i])) s.tools[list[i]] = true;
    settings = s;
    gateway = options.client || null;
    return s;
}

function getGateway() {
    if (gateway) return gateway;
    var s = loadSettings();
    if (!s.gateway) throw new Error("WelsonJS Genisys is not set up: set \"gateway\" in " + CONFIG_FILE);
    var CRED = require("lib/credentials");
    var token = CRED.get("apikey", "genisys");
    if (!token) throw new Error("WelsonJS Genisys is not set up: put the gateway's admin token in data/genisys_apikey.txt or Key Vault (provider \"genisys\" in data/apikey.json)");
    gateway = require("lib/genisys").connect(s.gateway, token);
    return gateway;
}

// The MCP tool definitions to list: the enabled tools, when a gateway is set.
function tools() {
    var s = loadSettings();
    var out = [];
    if (!s.gateway) return out;
    for (var name in TOOLS) {
        if (!hasOwn(TOOLS, name) || !s.tools[name]) continue;
        out.push({
            "name": name,
            "title": TOOLS[name].title,
            "description": TOOLS[name].description,
            "inputSchema": TOOLS[name].inputSchema
        });
    }
    return out;
}

function isTool(name) {
    return typeof name === "string" && hasOwn(TOOLS, name);
}

function textResult(value, isError) {
    return { "content": [{ "type": "text", "text": typeof value === "string" ? value : JSON.stringify(value) }], "isError": isError === true };
}

function resolveDevice(gw, deviceId) {
    if (typeof deviceId === "string" && deviceId !== "") return gw.device(deviceId);
    var active = [];
    var devices = gw.listDevices();
    for (var i = 0; i < devices.length; i++) if (!devices[i].revokedAt) active.push(devices[i].deviceId);
    if (active.length === 1) return gw.device(active[0]);
    if (active.length === 0) throw new Error("no Android device is enrolled with the gateway");
    throw new Error("several devices are enrolled; pass deviceId (one of " + active.join(", ") + ")");
}

// Runs a tool call. Returns an MCP tool result; failures come back as isError results.
function call(name, args) {
    args = args || {};
    if (!isTool(name)) return textResult("Error: unknown tool " + name, true);
    var s = loadSettings();
    if (!s.tools[name]) return textResult("Error: " + name + " is not enabled in " + CONFIG_FILE + " (mcpTools)", true);
    try {
        var gw = getGateway();
        if (name === "android_list_devices") {
            var list = gw.listDevices(), out = [];
            for (var i = 0; i < list.length; i++) {
                var d = list[i];
                out.push({ deviceId: d.deviceId, name: d.name, label: d.label, enrolledAt: d.enrolledAt, lastSeenAt: d.lastSeenAt, revoked: !!d.revokedAt });
            }
            return textResult({ devices: out });
        }
        return textResult(TOOLS[name].run(resolveDevice(gw, args.deviceId), args));
    } catch (e) {
        var text = "Error: " + (e.reason ? e.reason + ": " : "") + (e.message || e.description || String(e));
        return textResult(text, true);
    }
}

exports.tools = tools;
exports.isTool = isTool;
exports.call = call;
exports.configure = configure;
exports.TOOL_NAMES = (function() { var a = []; for (var k in TOOLS) if (hasOwn(TOOLS, k)) a.push(k); return a; })();

exports.VERSIONINFO = "WelsonJS Genisys MCP tools (genisys-mcp.js) version 0.1";
exports.AUTHOR = "gnh1201@catswords.re.kr";
exports.global = global;
exports.require = global.require;
