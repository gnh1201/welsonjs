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
// when its "gateway" is set. The gateway's admin routes sit behind Cloudflare
// Access: "accessClientId" is the client id of the Access service token, and
// its client secret comes from the credential store (data/apikey.json,
// provider "genisys"). Enrollment (a phone signs in by itself) and revocation
// are not tools: they stay with the person.
//
//   { "gateway": "https://genisys.catswords.net",
//     "accessClientId": "0123456789abcdef0123456789abcdef.access",
//     "mcpTools": ["android_get_current_window", "android_get_ui_tree", "android_click"],
//     "callTimeoutMs": 20000 }
//
// The file is read again on every tools/list and tool call, so a change to it
// needs no restart. A file that cannot be read or parsed is reported on stderr
// and in the result of any android_* call. callTimeoutMs (default 20000, 1000 to
// 120000) bounds each tool call: mcploader answers one message at a time, so a
// phone that is offline holds the server for at most that long, and the job is
// then cancelled so it does not run later. A tool that waits on the phone (waitMs:
// a scan, a recording, a download, a copy) gets that wait plus 10 seconds instead
// when it is longer, so its own wait, not callTimeoutMs, bounds it.
//
var CONFIG_FILE = "data/genisys.json";
var DEFAULT_CALL_TIMEOUT_MS = 20000;

var QUERY_OBJECT_SCHEMA = {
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

// As in lib/genisys.js, a bare string means { "text": "..." }.
var QUERY_SCHEMA = {
    "description": "Accessibility node query: an object of fields that must all match, or a string, which means {\"text\": \"...\"}.",
    "anyOf": [
        { "type": "string", "minLength": 1 },
        QUERY_OBJECT_SCHEMA
    ]
};

var DEVICE_ID_SCHEMA = {
    "type": "string",
    "minLength": 1,
    "description": "Device ID from android_list_devices. Leave the field out when exactly one device is enrolled."
};

var COMMON = " Works only through Android accessibility information: there is no OCR or image matching, "
    + "and a screen that exposes nothing is reported as INACCESSIBLE_SCREEN.";

function schema(properties, required) {
    var p = { "deviceId": DEVICE_ID_SCHEMA };
    for (var k in properties) if (Object.prototype.hasOwnProperty.call(properties, k)) p[k] = properties[k];
    return { "type": "object", "properties": p, "required": required || [] };
}

// name -> { title, description, inputSchema, run(device, args) }
var TOOLS = {
    "android_list_devices": {
        "title": "List Android devices",
        "description": "List the Android phones enrolled with the WelsonJS Genisys gateway (ID, name, the account that enrolled it, last seen, revoked).",
        "inputSchema": { "type": "object", "properties": {} }
    },
    "android_ping": {
        "title": "Check an Android device",
        "description": "Ask the phone for its agent version and whether its accessibility service is on.",
        "inputSchema": schema({}),
        "run": function(d, a, o) { return d.ping(o); }
    },
    "android_get_current_window": {
        "title": "Get the current Android window",
        "description": "Package, activity (when known), title and window ID of the app in front." + COMMON,
        "inputSchema": schema({}),
        "run": function(d, a, o) { return d.getCurrentWindow(o); }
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
        "run": function(d, a, o) {
            return d.getUiTree({ maxDepth: a.maxDepth, maxNodes: a.maxNodes, includeText: a.includeText, visibleOnly: a.visibleOnly }, o);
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
        "run": function(d, a, o) { return { "nodes": d.findNodes(a.query, { limit: a.limit, includeText: a.includeText }, o) }; }
    },
    "android_wait_for": {
        "title": "Wait for an Android UI node",
        "description": "Wait on the phone, up to timeoutMs, until a node matching the query appears (or, with gone, disappears)." + COMMON,
        "inputSchema": schema({
            "query": QUERY_SCHEMA,
            "timeoutMs": { "type": "integer", "minimum": 0, "maximum": 30000, "default": 5000 },
            "gone": { "type": "boolean", "default": false }
        }, ["query"]),
        "waitMs": function(a) { return typeof a.timeoutMs === "number" ? a.timeoutMs : 5000; },
        "run": function(d, a, o) { return d.waitFor(a.query, a.timeoutMs, { gone: a.gone === true }, o); }
    },
    "android_get_events": {
        "title": "Get Android accessibility events",
        "description": "Recent accessibility events (type, package, class, window, time; never their text) after sinceSeq.",
        "inputSchema": schema({
            "sinceSeq": { "type": "integer", "minimum": 0, "default": 0 },
            "limit": { "type": "integer", "minimum": 1, "maximum": 200, "default": 50 }
        }),
        "run": function(d, a, o) { return d.getEvents(a.sinceSeq, a.limit, o); }
    },
    "android_click": {
        "title": "Click an Android UI node",
        "description": "Click the first node that matches the query (or its nearest clickable ancestor). Acts on the phone." + COMMON,
        "inputSchema": schema({ "query": QUERY_SCHEMA }, ["query"]),
        "run": function(d, a, o) { return d.click(a.query, o); }
    },
    "android_long_click": {
        "title": "Long-click an Android UI node",
        "description": "Long-click the first node that matches the query. Acts on the phone." + COMMON,
        "inputSchema": schema({ "query": QUERY_SCHEMA }, ["query"]),
        "run": function(d, a, o) { return d.longClick(a.query, o); }
    },
    "android_focus": {
        "title": "Focus an Android UI node",
        "description": "Give input focus to the first node that matches the query, such as a text field before typing. Acts on the phone." + COMMON,
        "inputSchema": schema({ "query": QUERY_SCHEMA }, ["query"]),
        "run": function(d, a, o) { return d.focus(a.query, o); }
    },
    "android_set_text": {
        "title": "Set text in an Android field",
        "description": "Replace the text of the editable node that matches the query. Acts on the phone." + COMMON,
        "inputSchema": schema({
            "query": QUERY_SCHEMA,
            "text": { "type": "string", "maxLength": 4096 }
        }, ["query", "text"]),
        "run": function(d, a, o) { return d.setText(a.query, a.text, o); }
    },
    "android_scroll": {
        "title": "Scroll an Android UI node",
        "description": "Scroll the node that matches the query (or its nearest scrollable ancestor). Acts on the phone." + COMMON,
        "inputSchema": schema({
            "query": QUERY_SCHEMA,
            "direction": { "type": "string", "enum": ["forward", "backward", "up", "down", "left", "right"], "default": "forward" }
        }, ["query"]),
        "run": function(d, a, o) { return d.scroll(a.query, a.direction, o); }
    },
    "android_tap": {
        "title": "Tap the Android screen",
        "description": "Tap with an accessibility gesture, either at x, y (screen pixels, from android_get_tree bounds) or in the "
            + "middle of the node that matches the query; give one or the other. holdMs 500 or more is a long press. Use "
            + "android_click first where a node is clickable; tap is for screens whose controls are not. NOT_AVAILABLE until "
            + "the accessibility service may perform gestures (turn it off and on again on the phone after updating). Acts on the phone." + COMMON,
        "inputSchema": schema({
            "query": QUERY_SCHEMA,
            "x": { "type": "integer", "minimum": 0, "maximum": 20000 },
            "y": { "type": "integer", "minimum": 0, "maximum": 20000 },
            "holdMs": { "type": "integer", "minimum": 1, "maximum": 5000, "default": 50 }
        }),
        "run": function(d, a, o) {
            var options = { holdMs: a.holdMs };
            var hasQuery = a.query !== undefined && a.query !== null;
            var hasPoint = typeof a.x === "number" && typeof a.y === "number";
            if (hasQuery === hasPoint || (!hasPoint && (a.x !== undefined || a.y !== undefined))) {
                throw new Error("give either query or both x and y");
            }
            if (hasQuery) return d.tap(a.query, options, o);
            return d.tap(a.x, a.y, options, o);
        }
    },
    "android_swipe": {
        "title": "Swipe the Android screen",
        "description": "Swipe with an accessibility gesture: direction up, down, left or right across the screen (or across "
            + "the node that matches query), or from x1, y1 to x2, y2 in screen pixels. Use android_scroll first where a list "
            + "scrolls; swipe is for pagers, maps and screens that do not. NOT_AVAILABLE until the accessibility service may "
            + "perform gestures. Acts on the phone." + COMMON,
        "inputSchema": schema({
            "direction": { "type": "string", "enum": ["up", "down", "left", "right"] },
            "query": QUERY_SCHEMA,
            "x1": { "type": "integer", "minimum": 0, "maximum": 20000 },
            "y1": { "type": "integer", "minimum": 0, "maximum": 20000 },
            "x2": { "type": "integer", "minimum": 0, "maximum": 20000 },
            "y2": { "type": "integer", "minimum": 0, "maximum": 20000 },
            "durationMs": { "type": "integer", "minimum": 50, "maximum": 5000, "default": 300 }
        }),
        "run": function(d, a, o) {
            var options = { durationMs: a.durationMs };
            if (a.direction !== undefined && a.direction !== null) {
                if (a.x1 !== undefined || a.y1 !== undefined || a.x2 !== undefined || a.y2 !== undefined) {
                    throw new Error("give direction, or x1, y1, x2 and y2, not both");
                }
                options.query = a.query;
                return d.swipe(a.direction, options, o);
            }
            return d.swipe({ x1: a.x1, y1: a.y1, x2: a.x2, y2: a.y2 }, options, o);
        }
    },
    "android_read_screen": {
        "title": "Read the text on the Android screen",
        "description": "The text that the current screen shows, top to bottom, one line per node (content descriptions where a "
            + "node has no text, unless includeDesc is false), with the window and a truncated flag. Password fields are "
            + "counted, never read. Cheaper than android_get_tree when only the words matter." + COMMON,
        "inputSchema": schema({
            "maxLines": { "type": "integer", "minimum": 1, "maximum": 2000, "default": 300 },
            "includeDesc": { "type": "boolean", "default": true }
        }),
        "run": function(d, a, o) { return d.readScreen(a, o); }
    },
    "android_global_action": {
        "title": "Press an Android system button",
        "description": "Back, home, recent apps, notifications or quick settings. Acts on the phone.",
        "inputSchema": schema({
            "action": { "type": "string", "enum": ["back", "home", "recents", "notifications", "quickSettings"] }
        }, ["action"]),
        "run": function(d, a, o) { return d.globalAction(a.action, o); }
    },
    "android_get_location": {
        "title": "Get the Android device's location",
        "description": "Latitude, longitude and accuracy from the phone. Works only after location is allowed "
            + "in WelsonJS Genisys on the phone (PERMISSION_DENIED until then); approximate when only that was allowed.",
        "inputSchema": schema({
            "accuracy": { "type": "string", "enum": ["precise", "approximate"], "default": "precise" },
            "maxAgeMs": { "type": "integer", "minimum": 0, "maximum": 3600000, "default": 60000 },
            "timeoutMs": { "type": "integer", "minimum": 1000, "maximum": 30000, "default": 10000 }
        }),
        "waitMs": function(a) { return typeof a.timeoutMs === "number" ? a.timeoutMs : 10000; },
        "run": function(d, a, o) { return d.getLocation({ accuracy: a.accuracy, maxAgeMs: a.maxAgeMs, timeoutMs: a.timeoutMs }, o); }
    },
    "android_list_sensors": {
        "title": "List Android sensors",
        "description": "The sensors the phone has that android_read_sensor can read (type, name, vendor).",
        "inputSchema": schema({}),
        "run": function(d, a, o) { return { "sensors": d.listSensors(o) }; }
    },
    "android_read_sensor": {
        "title": "Read an Android sensor",
        "description": "One reading of a sensor on the phone (values, accuracy, time).",
        "inputSchema": schema({
            "type": { "type": "string", "enum": ["accelerometer", "gyroscope", "magnetometer", "gravity", "linearAcceleration",
                "rotationVector", "light", "proximity", "pressure", "ambientTemperature", "relativeHumidity"] },
            "timeoutMs": { "type": "integer", "minimum": 100, "maximum": 10000, "default": 2000 }
        }, ["type"]),
        "waitMs": function(a) { return typeof a.timeoutMs === "number" ? a.timeoutMs : 2000; },
        "run": function(d, a, o) { return d.readSensor(a.type, a.timeoutMs, o); }
    },
    "android_get_network_info": {
        "title": "Get the Android phone's network",
        "description": "The phone's current connection: Wi-Fi or mobile data, local addresses and operator as the phone "
            + "reports them, and its public IP, country, city and network (ASN) as the gateway sees the phone's own "
            + "connection. The place is an estimate from the IP address, but it can be close to where the phone is.",
        "inputSchema": schema({
            "includePublic": { "type": "boolean", "default": true }
        }),
        "run": function(d, a, o) { return d.getNetworkInfo({ includePublic: a.includePublic }, o); }
    },
    "android_scan_bluetooth": {
        "title": "Scan for nearby Bluetooth devices",
        "description": "Look for nearby Bluetooth devices of every kind for durationMs (2 to 30 seconds): classic "
            + "discovery and a Bluetooth LE scan at the same time. Answers devices, strongest signal first, each with "
            + "address, name, type (classic, le, dual or unknown), rssi, paired, deviceClass and LE advertisement data "
            + "(service UUIDs, manufacturer and service data), plus count and types. Needs /allow bluetooth and precise "
            + "location on the phone (PERMISSION_DENIED until then); NOT_AVAILABLE while Bluetooth or location is off "
            + "there. Never pairs or connects. What nearby devices advertise can reveal where the phone is.",
        "inputSchema": schema({
            "durationMs": { "type": "integer", "minimum": 2000, "maximum": 30000, "default": 10000 },
            "classic": { "type": "boolean", "default": true },
            "ble": { "type": "boolean", "default": true },
            "maxDevices": { "type": "integer", "minimum": 1, "maximum": 200, "default": 100 },
            "includePaired": { "type": "boolean", "default": false }
        }),
        "waitMs": function(a) { return typeof a.durationMs === "number" ? a.durationMs : 10000; },
        "run": function(d, a, o) { return d.scanBluetooth(a, o); }
    },
    "android_scan_wifi": {
        "title": "Scan for nearby Wi-Fi networks",
        "description": "Ask the phone for a new Wi-Fi scan and wait up to timeoutMs (2 to 30 seconds). Answers networks on "
            + "every band, strongest first, each with ssid, bssid, rssi, band (2.4, 5, 6, 60 GHz), channel, channelWidth, "
            + "security (such as wpa3-personal, wpa2-personal, wpa2-enterprise, owe, open), standard and connected, plus "
            + "count and bands. Android allows about 4 scans every 2 minutes; past that throttled is true and the list is "
            + "the last one it had. Needs precise location on the phone (PERMISSION_DENIED until then); NOT_AVAILABLE "
            + "while location, or Wi-Fi and Wi-Fi scanning, are off there. Never joins a network. Network names and "
            + "BSSIDs can reveal where the phone is.",
        "inputSchema": schema({
            "timeoutMs": { "type": "integer", "minimum": 2000, "maximum": 30000, "default": 10000 },
            "maxNetworks": { "type": "integer", "minimum": 1, "maximum": 200, "default": 100 },
            "includeHidden": { "type": "boolean", "default": true }
        }),
        "waitMs": function(a) { return typeof a.timeoutMs === "number" ? a.timeoutMs : 10000; },
        "run": function(d, a, o) { return d.scanWifi(a, o); }
    },
    "android_get_cell_info": {
        "title": "Read the Android phone's mobile network",
        "description": "The carrier, the SIM's state, roaming, the data and voice network types with their generation "
            + "(2G to 5G), the signal, and the cells the radio sees (type lte, nr, gsm, wcdma, tdscdma or cdma, with mcc, "
            + "mnc, areaCode, cellId, physicalId, channel, bands, dbm, level, and rsrp, rsrq and sinr for LTE and 5G), the "
            + "registered one first. Cells need precise location and network types need phone state on the phone; "
            + "missing names what is not allowed. Cell IDs can place the phone within a few hundred metres. Only reads.",
        "inputSchema": schema({
            "includeNeighbors": { "type": "boolean", "default": true },
            "maxCells": { "type": "integer", "minimum": 1, "maximum": 64, "default": 16 },
            "timeoutMs": { "type": "integer", "minimum": 0, "maximum": 10000, "default": 3000 }
        }),
        "waitMs": function(a) { return typeof a.timeoutMs === "number" ? a.timeoutMs : 3000; },
        "run": function(d, a, o) { return d.getCellInfo(a, o); }
    },
    "android_scan_code": {
        "title": "Read a QR code or barcode with the Android camera",
        "description": "Open the phone's camera with a notice and read one QR code or barcode held in front of it, until one "
            + "is read or timeoutMs (3 to 120 seconds) runs out. camera back (default) or front; formats is all or names "
            + "with commas (qr, dataMatrix, aztec, pdf417, maxicode, ean13, ean8, upcA, upcE, code128, code39, code93, "
            + "codabar, itf, rss14, rssExpanded); torch keeps the flash on. Answers format, kind (url, wifi, tel, sms, email, "
            + "geo, contact, event, otp, uri or text), text and bytes. Unless sendEvent is false, the code also becomes a "
            + "code event; pass false for a Wi-Fi password or an OTP key. Frames are never kept or sent. Needs the camera "
            + "allowed (PERMISSION_DENIED); TIMEOUT when nothing was read, CANCELLED when the notice was tapped. Needs a "
            + "person at the phone to hold the code.",
        "inputSchema": schema({
            "timeoutMs": { "type": "integer", "minimum": 3000, "maximum": 120000, "default": 30000 },
            "camera": { "type": "string", "enum": ["back", "front"], "default": "back" },
            "formats": { "type": "string", "minLength": 1, "maxLength": 300, "default": "all" },
            "torch": { "type": "boolean", "default": false },
            "sendEvent": { "type": "boolean", "default": true }
        }),
        "waitMs": function(a) { return typeof a.timeoutMs === "number" ? a.timeoutMs : 30000; },
        "run": function(d, a, o) { return d.scanCode(a, o); }
    },
    "android_read_nfc": {
        "title": "Read an NFC card or tag",
        "description": "Show a notice on the phone and wait up to timeoutMs (3 to 60 seconds) for someone to hold an NFC card or "
            + "tag to it. Answers the tag id, its technologies, NFC-A atqa and sak, and its NDEF message with text, URI, smart "
            + "poster, MIME and app records decoded (includePayload adds each payload as hex). Never writes to the tag. "
            + "NOT_AVAILABLE when the phone has no NFC, NFC is off (android_open_settings nfc) or the screen is off or locked; "
            + "TIMEOUT when nothing was held; CANCELLED when the notice was closed. Needs a person at the phone.",
        "inputSchema": schema({
            "timeoutMs": { "type": "integer", "minimum": 3000, "maximum": 60000, "default": 30000 },
            "includePayload": { "type": "boolean", "default": true }
        }),
        "waitMs": function(a) { return typeof a.timeoutMs === "number" ? a.timeoutMs : 30000; },
        "run": function(d, a, o) { return d.readNfc(a, o); }
    },
    "android_notify": {
        "title": "Show an Android notification",
        "description": "Show a notification on the phone (title, optional text). The same id replaces an earlier one. "
            + "importance low is silent, high may pop up on screen. Tapping it opens WelsonJS Genisys. Works only after "
            + "notifications are allowed in WelsonJS Genisys on the phone (PERMISSION_DENIED until then). Acts on the phone.",
        "inputSchema": schema({
            "title": { "type": "string", "minLength": 1, "maxLength": 100 },
            "text": { "type": "string", "maxLength": 1000 },
            "id": { "type": "integer", "minimum": 1, "maximum": 100, "default": 1 },
            "importance": { "type": "string", "enum": ["low", "default", "high"], "default": "default" }
        }, ["title"]),
        "run": function(d, a, o) { return d.notify(a.title, a.text, { id: a.id, importance: a.importance }, o); }
    },
    "android_cancel_notification": {
        "title": "Remove an Android notification",
        "description": "Take away a notification shown with android_notify, by its id. cancelled is false when it was no longer showing.",
        "inputSchema": schema({
            "id": { "type": "integer", "minimum": 1, "maximum": 100 }
        }, ["id"]),
        "run": function(d, a, o) { return d.cancelNotification(a.id, o); }
    },
    "android_toast": {
        "title": "Show an Android toast",
        "description": "Show a short message on the phone's screen for about 2 (short) or 4 (long) seconds. Needs no permission. Acts on the phone.",
        "inputSchema": schema({
            "text": { "type": "string", "minLength": 1, "maxLength": 500 },
            "duration": { "type": "string", "enum": ["short", "long"], "default": "short" }
        }, ["text"]),
        "run": function(d, a, o) { return d.toast(a.text, a.duration, o); }
    },
    "android_speak": {
        "title": "Speak text on the Android phone",
        "description": "Read text aloud with the phone's text-to-speech engine. language is a tag such as ko-KR or en-US "
            + "(default: the phone's own voice); rate and pitch are percent of normal. queue flush stops what is being "
            + "spoken, add speaks after it. waitMs waits until it has been spoken (done true). Needs no permission; "
            + "NOT_AVAILABLE when the phone has no voice for the language. Acts on the phone: people nearby hear it.",
        "inputSchema": schema({
            "text": { "type": "string", "minLength": 1, "maxLength": 4000 },
            "language": { "type": "string", "minLength": 2, "maxLength": 35 },
            "rate": { "type": "integer", "minimum": 25, "maximum": 400, "default": 100 },
            "pitch": { "type": "integer", "minimum": 25, "maximum": 400, "default": 100 },
            "queue": { "type": "string", "enum": ["flush", "add"], "default": "flush" },
            "waitMs": { "type": "integer", "minimum": 0, "maximum": 60000, "default": 0 }
        }, ["text"]),
        "waitMs": function(a) { return typeof a.waitMs === "number" ? a.waitMs : 0; },
        "run": function(d, a, o) {
            return d.speak(a.text, { language: a.language, rate: a.rate, pitch: a.pitch, queue: a.queue, waitMs: a.waitMs }, o);
        }
    },
    "android_stop_speaking": {
        "title": "Stop speech on the Android phone",
        "description": "Stop what android_speak is saying and drop what is queued. stopped is false when nothing was being spoken.",
        "inputSchema": schema({}),
        "run": function(d, a, o) { return d.stopSpeaking(o); }
    },
    "android_get_clipboard": {
        "title": "Read the Android clipboard",
        "description": "The phone's clipboard text (cut at 10000 characters). On Android 10 and later the phone opens an invisible "
            + "screen for a moment to read it; foreground false skips that and fails with NOT_AVAILABLE when WelsonJS Genisys "
            + "is not on screen. The result may hold private text.",
        "inputSchema": schema({
            "foreground": { "type": "boolean", "default": true }
        }),
        "run": function(d, a, o) { return { "text": d.getClipboard({ foreground: a.foreground }, o) }; }
    },
    "android_set_clipboard": {
        "title": "Set the Android clipboard",
        "description": "Put text on the phone's clipboard, replacing what is there. sensitive hides it from the clipboard preview "
            + "(Android 13 and later). Acts on the phone.",
        "inputSchema": schema({
            "text": { "type": "string", "maxLength": 10000 },
            "sensitive": { "type": "boolean", "default": false }
        }, ["text"]),
        "run": function(d, a, o) { return d.setClipboard(a.text, { sensitive: a.sensitive }, o); }
    },
    "android_get_status": {
        "title": "Get the Android phone's status",
        "description": "Battery (level, charging, temperature), free storage, whether the screen is on and locked, ringer mode, "
            + "power saving, uptime and stream volumes.",
        "inputSchema": schema({}),
        "run": function(d, a, o) { return d.getStatus(o); }
    },
    "android_get_info": {
        "title": "Get Android phone and app details",
        "description": "Maker, model, Android version and security patch, WelsonJS Genisys version, locale, time zone and screen size.",
        "inputSchema": schema({}),
        "run": function(d, a, o) { return d.getInfo(o); }
    },
    "android_list_apps": {
        "title": "List Android apps",
        "description": "Apps that have a launcher icon (package name, label, version), sorted by label. query matches the label or package name.",
        "inputSchema": schema({
            "query": { "type": "string", "minLength": 1, "maxLength": 100 },
            "limit": { "type": "integer", "minimum": 1, "maximum": 300, "default": 200 }
        }),
        "run": function(d, a, o) { return { "apps": d.listApps(a.query, a.limit, o) }; }
    },
    "android_launch_app": {
        "title": "Open an Android app",
        "description": "Open an app by package name (from android_list_apps), as its launcher icon would, or at a screen of its own "
            + "with uri (a deep link such as https://... or the app's own scheme; file, content, intent, javascript and data "
            + "links are refused). NOT_AVAILABLE when it is not installed or cannot open the link. Acts on the phone.",
        "inputSchema": schema({
            "package": { "type": "string", "minLength": 3, "maxLength": 255 },
            "uri": { "type": "string", "minLength": 3, "maxLength": 2048 }
        }, ["package"]),
        "run": function(d, a, o) { return d.launchApp(a["package"], a.uri, o); }
    },
    "android_vibrate": {
        "title": "Vibrate the Android phone",
        "description": "Vibrate for durationMs, repeat times, with pauseMs between; or follow pattern, on and off times in "
            + "ms with commas between, starting with on (\"200,100,200\"), at most 20 times and 30 s in all. Acts on the phone.",
        "inputSchema": schema({
            "durationMs": { "type": "integer", "minimum": 1, "maximum": 5000, "default": 500 },
            "repeat": { "type": "integer", "minimum": 1, "maximum": 5, "default": 1 },
            "pauseMs": { "type": "integer", "minimum": 0, "maximum": 5000, "default": 300 },
            "pattern": { "type": "string", "minLength": 1, "maxLength": 200 }
        }),
        "run": function(d, a, o) {
            return d.vibrate({ durationMs: a.durationMs, repeat: a.repeat, pauseMs: a.pauseMs, pattern: a.pattern }, o);
        }
    },
    "android_wake_screen": {
        "title": "Turn the Android screen on",
        "description": "Turn the phone's screen on for durationMs. It does not unlock the phone; locked says whether it is still locked. Acts on the phone.",
        "inputSchema": schema({
            "durationMs": { "type": "integer", "minimum": 1000, "maximum": 60000, "default": 10000 }
        }),
        "run": function(d, a, o) { return d.wakeScreen(a.durationMs, o); }
    },
    "android_find_contacts": {
        "title": "Find Android contacts",
        "description": "Contacts whose name, phone number or email matches query, with their phone numbers (and emails when asked). "
            + "Works only after contacts are allowed in WelsonJS Genisys on the phone (PERMISSION_DENIED until then). "
            + "The result holds other people's personal details.",
        "inputSchema": schema({
            "query": { "type": "string", "minLength": 1, "maxLength": 100 },
            "limit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 10 },
            "includeEmails": { "type": "boolean", "default": false }
        }, ["query"]),
        "run": function(d, a, o) { return { "contacts": d.findContacts(a.query, { limit: a.limit, includeEmails: a.includeEmails }, o) }; }
    },
    "android_get_recent_notifications": {
        "title": "Read recent Android notifications",
        "description": "The notifications in the phone's status bar, newest first: app, time, title and text (text cut at 500 characters). "
            + "includeRemoved adds those taken away since the app started. Works only after notification access is turned on for "
            + "WelsonJS Genisys in Android's settings (PERMISSION_DENIED until then). The result holds other people's messages "
            + "and can hold one-time codes.",
        "inputSchema": schema({
            "limit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 20 },
            "package": { "type": "string", "minLength": 3, "maxLength": 255 },
            "includeOngoing": { "type": "boolean", "default": false },
            "includeRemoved": { "type": "boolean", "default": false },
            "includeText": { "type": "boolean", "default": true }
        }),
        "run": function(d, a, o) {
            return { "notifications": d.getRecentNotifications({ limit: a.limit, "package": a["package"], includeOngoing: a.includeOngoing,
                includeRemoved: a.includeRemoved, includeText: a.includeText }, o) };
        }
    },
    "android_media_control": {
        "title": "Control Android media playback",
        "description": "Send a media key (play, pause, playPause, next, previous, stop) to whatever is playing on the phone. Acts on the phone.",
        "inputSchema": schema({
            "action": { "type": "string", "enum": ["play", "pause", "playPause", "next", "previous", "stop"] }
        }, ["action"]),
        "run": function(d, a, o) { return d.mediaControl(a.action, o); }
    },
    "android_get_volume": {
        "title": "Get an Android volume",
        "description": "The volume of one stream (music, ring, notification, alarm, call, system): level and max.",
        "inputSchema": schema({
            "stream": { "type": "string", "enum": ["music", "ring", "notification", "alarm", "call", "system"], "default": "music" }
        }),
        "run": function(d, a, o) { return d.getVolume(a.stream, o); }
    },
    "android_set_volume": {
        "title": "Set an Android volume",
        "description": "Set one stream's volume to level, from 0 to the max that android_get_volume gives, or to percent "
            + "(0 to 100 of max); give one of them. showUi shows the volume slider. ACTION_FAILED when Do Not Disturb "
            + "blocks the change. Acts on the phone.",
        "inputSchema": schema({
            "stream": { "type": "string", "enum": ["music", "ring", "notification", "alarm", "call", "system"], "default": "music" },
            "level": { "type": "integer", "minimum": 0, "maximum": 100 },
            "percent": { "type": "integer", "minimum": 0, "maximum": 100 },
            "showUi": { "type": "boolean", "default": false }
        }),
        "run": function(d, a, o) { return d.setVolume(a.stream, a.level, { showUi: a.showUi, percent: a.percent }, o); }
    },
    "android_get_sound_status": {
        "title": "Read the Android phone's sound and vibration",
        "description": "The ringer mode, Do Not Disturb, whether the phone is silent, every stream's level, max, percent and "
            + "mute, whether it vibrates when ringing and on touch, whether music plays, the audio mode and the outputs "
            + "connected (speaker, wiredHeadset, bluetooth and so on). Only reads.",
        "inputSchema": schema({}),
        "run": function(d, a, o) { return d.getSoundStatus(o); }
    },
    "android_send_sms": {
        "title": "Send a text message from Android",
        "description": "Send a text message from the phone to a phone number (7 to 20 digits; short codes are refused). "
            + "This reaches another person in the phone owner's name and may cost money: send only what the person asked "
            + "for, to the number they gave. At most 10 parts and 5 messages in 10 minutes (RATE_LIMITED after that). "
            + "Works only after sending SMS is allowed in WelsonJS Genisys on the phone (PERMISSION_DENIED until then).",
        "inputSchema": schema({
            "to": { "type": "string", "minLength": 7, "maxLength": 40 },
            "text": { "type": "string", "minLength": 1, "maxLength": 1000 }
        }, ["to", "text"]),
        "waitMs": function(a) { return 20000; },
        "run": function(d, a, o) { return d.sendSms(a.to, a.text, o); }
    },
    "android_dial": {
        "title": "Open the Android dialer",
        "description": "Open the phone's dialer with a number filled in. It never places the call: the person presses Call. Acts on the phone.",
        "inputSchema": schema({
            "number": { "type": "string", "minLength": 1, "maxLength": 40 }
        }, ["number"]),
        "run": function(d, a, o) { return d.dial(a.number, o); }
    },
    "android_set_torch": {
        "title": "Turn the Android torch on or off",
        "description": "Turn the camera flash used as a torch on or off. With on, level sets its brightness in percent where "
            + "the phone allows it (Android 13 and later), durationMs turns it off again after that long (up to an hour), and "
            + "blinkMs (250 or more, at most half of durationMs) blinks it until then; blinking with no durationMs stops after a "
            + "minute. Answers on, blinking, level, levelSupported and offAt. NOT_AVAILABLE on a phone with no flash. Acts on the phone.",
        "inputSchema": schema({
            "on": { "type": "boolean", "default": true },
            "level": { "type": "integer", "minimum": 1, "maximum": 100 },
            "durationMs": { "type": "integer", "minimum": 1000, "maximum": 3600000 },
            "blinkMs": { "type": "integer", "minimum": 250, "maximum": 5000 }
        }),
        "run": function(d, a, o) { return d.setTorch(a.on, { level: a.level, durationMs: a.durationMs, blinkMs: a.blinkMs }, o); }
    },
    "android_get_torch": {
        "title": "Is the Android torch on",
        "description": "Whether the torch is on now, whether it blinks, its brightness and when a timer turns it off (offAt).",
        "inputSchema": schema({}),
        "run": function(d, a, o) { return d.getTorch(o); }
    },
    "android_ggwave_send": {
        "title": "Send a message over sound from an Android phone",
        "description": "Play text (at most 140 bytes of UTF-8) through the phone's speaker as a ggwave message, which a "
            + "phone or computer listening nearby decodes. protocol: audible_normal, audible_fast (default) or audible_fastest, "
            + "or ultrasound_normal, ultrasound_fast or ultrasound_fastest (mostly not heard by people, not played well by every "
            + "phone); faster ones take less time and need a quieter room. For microcontrollers: dt_normal, dt_fast, dt_fastest "
            + "(dual-tone) and mt_normal, mt_fast, mt_fastest (mono-tone, only with a fixed payloadLength); the phone does not "
            + "listen for these. volume 1..100 (25); the phone's media volume applies on top (mediaVolume in the answer; at 0 "
            + "nothing is heard). payloadLength 0 (default) sends a variable length; 1..64 sends exactly that many bytes, padded "
            + "with zeros, for a receiver that expects that length. dss (false) turns on ggwave's direct sequence spread; the "
            + "receiver must use it too. A phone listening with this app hears only a variable length without DSS. Answers once "
            + "it has played. Makes a sound on the phone.",
        "inputSchema": schema({
            "text": { "type": "string", "minLength": 1, "maxLength": 140 },
            "protocol": { "type": "string", "enum": ["audible_normal", "audible_fast", "audible_fastest", "ultrasound_normal",
                "ultrasound_fast", "ultrasound_fastest", "dt_normal", "dt_fast", "dt_fastest", "mt_normal", "mt_fast",
                "mt_fastest"], "default": "audible_fast" },
            "volume": { "type": "integer", "minimum": 1, "maximum": 100, "default": 25 },
            "payloadLength": { "type": "integer", "minimum": 0, "maximum": 64, "default": 0 },
            "dss": { "type": "boolean", "default": false }
        }, ["text"]),
        "waitMs": function(a) { return 30000; },
        "run": function(d, a, o) {
            return d.ggwaveSend(a.text, { protocol: a.protocol, volume: a.volume, payloadLength: a.payloadLength, dss: a.dss }, o);
        }
    },
    "android_ggwave_listen": {
        "title": "Listen for messages over sound on an Android phone",
        "description": "Turn listening for ggwave messages on (enabled true, the default) or off. While on, the phone keeps "
            + "its microphone open, with a notification and a Stop button, and sends each message it hears to the gateway as "
            + "a ggwave event (read them with android_list_phone_events, kind ggwave); no sound is kept or sent. Needs the "
            + "microphone allowed on the phone. Answers listening, since, received and lastReceivedAt. Acts on the phone.",
        "inputSchema": schema({
            "enabled": { "type": "boolean", "default": true }
        }),
        "waitMs": function(a) { return 10000; },
        "run": function(d, a, o) { return d.ggwaveListen(a.enabled, o); }
    },
    "android_get_ggwave": {
        "title": "Is an Android phone listening for messages over sound",
        "description": "Whether the phone listens for ggwave messages now, since when, how many it heard and when the last one came.",
        "inputSchema": schema({}),
        "run": function(d, a, o) { return d.getGgwave(o); }
    },
    "android_open_settings": {
        "title": "Open an Android settings screen",
        "description": "Open a settings screen on the phone (settings, wifi, bluetooth, airplane, location, display, sound, battery, "
            + "accessibility, app, notifications, date, language, storage, nfc). It changes no setting by itself. Acts on the phone.",
        "inputSchema": schema({
            "screen": { "type": "string", "enum": ["settings", "wifi", "bluetooth", "airplane", "location", "display", "sound",
                "battery", "accessibility", "app", "notifications", "date", "language", "storage", "nfc"], "default": "settings" }
        }),
        "run": function(d, a, o) { return d.openSettings(a.screen, o); }
    },
    "android_reply_notification": {
        "title": "Reply to an Android notification",
        "description": "Answer a notification through its own reply button, as if the phone's owner typed the text into it. "
            + "THIS REACHES WHOEVER SENT THE MESSAGE, in the phone owner's name: send only the reply the person asked for, "
            + "to the notification they meant, and never answer on your own. key comes from android_get_recent_notifications "
            + "(only those with canReply true). One call is one reply; at most 5 in 10 minutes, and the same text to the same "
            + "notification within a minute is refused (RATE_LIMITED). NOT_AVAILABLE when the notification is gone or has no "
            + "text reply button. Works only after notification access is turned on (PERMISSION_DENIED until then).",
        "inputSchema": schema({
            "key": { "type": "string", "minLength": 1, "maxLength": 512 },
            "text": { "type": "string", "minLength": 1, "maxLength": 1000 }
        }, ["key", "text"]),
        "run": function(d, a, o) { return d.replyNotification(a.key, a.text, o); }
    },
    "android_dismiss_notification": {
        "title": "Dismiss an Android notification",
        "description": "Swipe one notification away, by its key from android_get_recent_notifications. dismissed is false when it "
            + "was not showing; ACTION_FAILED for an ongoing one. Acts on the phone.",
        "inputSchema": schema({
            "key": { "type": "string", "minLength": 1, "maxLength": 512 }
        }, ["key"]),
        "run": function(d, a, o) { return d.dismissNotification(a.key, o); }
    },
    "android_press_notification_action": {
        "title": "Press a button on an Android notification",
        "description": "Press one of a notification's buttons as if the phone's owner tapped it, by its title (action) or its "
            + "index from android_get_recent_notifications' actions. IT DOES WHATEVER THAT BUTTON DOES (accept, decline, "
            + "mark as read, delete, pay): press only the button the person asked for, on the notification they meant. A "
            + "button that takes typed text is refused (use android_reply_notification). At most 20 presses and opens in "
            + "10 minutes (RATE_LIMITED). NOT_AVAILABLE when the notification or button is gone. Needs notification access.",
        "inputSchema": schema({
            "key": { "type": "string", "minLength": 1, "maxLength": 512 },
            "action": { "type": "string", "minLength": 1, "maxLength": 200 },
            "index": { "type": "integer", "minimum": 0, "maximum": 9 }
        }, ["key"]),
        "run": function(d, a, o) {
            // both would leave one ignored, and pressing another button than meant can't be undone
            if (typeof a.index === "number" && typeof a.action === "string") throw new Error("give action or index, not both");
            return d.pressNotificationAction(a.key, typeof a.index === "number" ? a.index : a.action, o);
        }
    },
    "android_open_notification": {
        "title": "Open an Android notification",
        "description": "Do what tapping a notification does, usually opening its app at that message (canOpen in "
            + "android_get_recent_notifications). Counts toward the same 20 in 10 minutes. Acts on the phone.",
        "inputSchema": schema({
            "key": { "type": "string", "minLength": 1, "maxLength": 512 }
        }, ["key"]),
        "run": function(d, a, o) { return d.openNotification(a.key, o); }
    },
    "android_list_calendars": {
        "title": "List Android calendars",
        "description": "The phone's calendars: id, name, account, and whether each is primary, writable and visible. Works only "
            + "after the calendar is allowed in WelsonJS Genisys on the phone (PERMISSION_DENIED until then).",
        "inputSchema": schema({}),
        "run": function(d, a, o) { return { "calendars": d.listCalendars(o) }; }
    },
    "android_get_calendar_events": {
        "title": "Read Android calendar events",
        "description": "Events that overlap from..to (epoch milliseconds, at most 366 days apart), earliest first: title, start, end, "
            + "allDay, location, time zone, and the description when includeDescription is true. calendarId 0 or left out means "
            + "every calendar. Works only after the calendar is allowed (PERMISSION_DENIED until then). The result can hold "
            + "private plans and other people's names.",
        "inputSchema": schema({
            "from": { "type": "integer" },
            "to": { "type": "integer" },
            "calendarId": { "type": "integer", "minimum": 0 },
            "limit": { "type": "integer", "minimum": 1, "maximum": 100, "default": 50 },
            "includeDescription": { "type": "boolean", "default": false }
        }, ["from", "to"]),
        "run": function(d, a, o) {
            return { "events": d.getCalendarEvents(a.from, a.to, { calendarId: a.calendarId, limit: a.limit, includeDescription: a.includeDescription }, o) };
        }
    },
    "android_add_calendar_event": {
        "title": "Add an Android calendar event",
        "description": "Add an event to a calendar on the phone (default: its main writable calendar). start and end are epoch "
            + "milliseconds, at most 31 days apart; an allDay event starts and ends at midnight UTC. A synced calendar shares the "
            + "event with its account. It never changes or deletes an event. Works only after the calendar is allowed.",
        "inputSchema": schema({
            "title": { "type": "string", "minLength": 1, "maxLength": 200 },
            "start": { "type": "integer" },
            "end": { "type": "integer" },
            "allDay": { "type": "boolean", "default": false },
            "location": { "type": "string", "maxLength": 200 },
            "description": { "type": "string", "maxLength": 2000 },
            "timeZone": { "type": "string", "minLength": 1, "maxLength": 64 },
            "calendarId": { "type": "integer", "minimum": 1 }
        }, ["title", "start", "end"]),
        "run": function(d, a, o) {
            return d.addCalendarEvent({ title: a.title, start: a.start, end: a.end, allDay: a.allDay, location: a.location,
                description: a.description, timeZone: a.timeZone, calendarId: a.calendarId }, o);
        }
    },
    "android_get_call_log": {
        "title": "Read the Android call log",
        "description": "Recent calls, newest first: number, contact name, type, time and duration. Works only after the call log "
            + "is allowed in WelsonJS Genisys on the phone (PERMISSION_DENIED until then). The result holds other people's numbers.",
        "inputSchema": schema({
            "limit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 10 },
            "type": { "type": "string", "enum": ["all", "incoming", "outgoing", "missed", "rejected", "blocked", "voicemail"], "default": "all" }
        }),
        "run": function(d, a, o) { return { "calls": d.getCallLog({ limit: a.limit, type: a.type }, o) }; }
    },
    "android_list_files": {
        "title": "List files on Android",
        "description": "Files under root: \"app\" (the app's own folder, default) or \"downloads\" (only the files the app saved in "
            + "Download, Android 10 and later). Nothing else on the phone can be reached. path is relative, with / between parts.",
        "inputSchema": schema({
            "root": { "type": "string", "enum": ["app", "downloads"], "default": "app" },
            "path": { "type": "string", "maxLength": 1024 },
            "limit": { "type": "integer", "minimum": 1, "maximum": 200, "default": 100 }
        }),
        "run": function(d, a, o) { return { "files": d.listFiles(a.path, { root: a.root, limit: a.limit }, o) }; }
    },
    "android_read_file": {
        "title": "Read a file on Android",
        "description": "Read up to 32768 bytes of a file under root (app or downloads), from offset. encoding base64 (default) or "
            + "utf8; eof says whether the end was reached, so read a bigger file in parts.",
        "inputSchema": schema({
            "root": { "type": "string", "enum": ["app", "downloads"], "default": "app" },
            "path": { "type": "string", "minLength": 1, "maxLength": 1024 },
            "offset": { "type": "integer", "minimum": 0, "default": 0 },
            "length": { "type": "integer", "minimum": 1, "maximum": 32768, "default": 32768 },
            "encoding": { "type": "string", "enum": ["base64", "utf8"], "default": "base64" }
        }, ["path"]),
        "run": function(d, a, o) { return d.readFile(a.path, { root: a.root, offset: a.offset, length: a.length, encoding: a.encoding }, o); }
    },
    "android_write_file": {
        "title": "Write a file on Android",
        "description": "Write data (at most 32 KiB once decoded) to a file under root (app or downloads). encoding utf8 (default) "
            + "or base64. An existing file is kept unless overwrite or append is true. Acts on the phone.",
        "inputSchema": schema({
            "root": { "type": "string", "enum": ["app", "downloads"], "default": "app" },
            "path": { "type": "string", "minLength": 1, "maxLength": 1024 },
            "data": { "type": "string", "maxLength": 43692 },
            "encoding": { "type": "string", "enum": ["utf8", "base64"], "default": "utf8" },
            "append": { "type": "boolean", "default": false },
            "overwrite": { "type": "boolean", "default": false }
        }, ["path", "data"]),
        "run": function(d, a, o) {
            return d.writeFile(a.path, a.data, { root: a.root, encoding: a.encoding, append: a.append, overwrite: a.overwrite }, o);
        }
    },
    "android_delete_file": {
        "title": "Delete a file on Android",
        "description": "Delete a file under root (app or downloads), or an empty folder in app; with recursive, a folder "
            + "and everything in it (at most 10000 entries). It cannot be undone. Acts on the phone.",
        "inputSchema": schema({
            "root": { "type": "string", "enum": ["app", "downloads"], "default": "app" },
            "path": { "type": "string", "minLength": 1, "maxLength": 1024 },
            "recursive": { "type": "boolean", "default": false }
        }, ["path"]),
        "run": function(d, a, o) { return d.deleteFile(a.path, { root: a.root, recursive: a.recursive }, o); }
    },
    "android_move_file": {
        "title": "Move a file on Android",
        "description": "Move or rename a file or folder under root to toPath under toRoot (default the same root; between app "
            + "and downloads only a file). overwrite replaces a file already there. Acts on the phone.",
        "inputSchema": schema({
            "root": { "type": "string", "enum": ["app", "downloads"], "default": "app" },
            "path": { "type": "string", "minLength": 1, "maxLength": 1024 },
            "toRoot": { "type": "string", "enum": ["app", "downloads"] },
            "toPath": { "type": "string", "minLength": 1, "maxLength": 1024 },
            "overwrite": { "type": "boolean", "default": false }
        }, ["path", "toPath"]),
        "run": function(d, a, o) { return d.moveFile(a.path, a.toPath, { root: a.root, toRoot: a.toRoot, overwrite: a.overwrite }, o); }
    },
    "android_copy_file": {
        "title": "Copy a file on Android",
        "description": "Copy one file (at most 4 GiB) under root to toPath under toRoot (default the same root); the phone's "
            + "terminal shows its progress. overwrite replaces a file already there. Acts on the phone.",
        "inputSchema": schema({
            "root": { "type": "string", "enum": ["app", "downloads"], "default": "app" },
            "path": { "type": "string", "minLength": 1, "maxLength": 1024 },
            "toRoot": { "type": "string", "enum": ["app", "downloads"] },
            "toPath": { "type": "string", "minLength": 1, "maxLength": 1024 },
            "overwrite": { "type": "boolean", "default": false }
        }, ["path", "toPath"]),
        "waitMs": function() { return 600000; },   // as long as d.copyFile waits for the copy
        "run": function(d, a, o) { return d.copyFile(a.path, a.toPath, { root: a.root, toRoot: a.toRoot, overwrite: a.overwrite }, o); }
    },
    "android_make_directory": {
        "title": "Make a folder on Android",
        "description": "Make a folder under root, with any missing folders above it; created is false when it was there.",
        "inputSchema": schema({
            "root": { "type": "string", "enum": ["app", "downloads"], "default": "app" },
            "path": { "type": "string", "minLength": 1, "maxLength": 1024 }
        }, ["path"]),
        "run": function(d, a, o) { return d.makeDirectory(a.path, { root: a.root }, o); }
    },
    "android_download_file": {
        "title": "Download a file through Android",
        "description": "The phone downloads an https address on a public network, with the same address checks as android_fetch. "
            + "Without path it sends the file to the gateway, which keeps it in a private R2 bucket for 7 days and answers "
            + "fileId, size, sha256 and downloadUrl; the link opens only with the gateway's Cloudflare Access sign-in (the "
            + "service token or an admin), never publicly. With path the phone saves it under root (app or downloads) "
            + "instead. maxBytes (default 2 GB, at most 10 GB) caps the size: a bigger file is kept up to maxBytes and "
            + "answered with truncated true. offset and length ask for one part, like an HTTP Range header. Any cut or "
            + "ranged result has partial true, offset and, when known, totalBytes. The file is only stored, never opened "
            + "or run. Acts on the phone.",
        "inputSchema": schema({
            "url": { "type": "string", "minLength": 1, "maxLength": 2048, "pattern": "^[Hh][Tt][Tt][Pp][Ss]://" },
            "name": { "type": "string", "minLength": 1, "maxLength": 255 },
            "root": { "type": "string", "enum": ["app", "downloads"], "default": "app" },
            "path": { "type": "string", "minLength": 1, "maxLength": 1024 },
            "overwrite": { "type": "boolean", "default": false },
            "maxBytes": { "type": "integer", "minimum": 1, "maximum": 10737418240, "default": 2147483648 },
            "offset": { "type": "integer", "minimum": 0, "maximum": 1125899906842624, "default": 0 },
            "length": { "type": "integer", "minimum": 1, "maximum": 10737418240 },
            "timeoutMs": { "type": "integer", "minimum": 1000, "maximum": 21600000, "default": 1800000 }
        }, ["url"]),
        "waitMs": function(a) { return typeof a.timeoutMs === "number" ? a.timeoutMs : 1800000; },
        "run": function(d, a, o) {
            var options = { maxBytes: a.maxBytes, offset: a.offset, length: a.length, timeoutMs: a.timeoutMs };
            if (typeof a.path === "string") {
                options.root = a.root;
                options.overwrite = a.overwrite;
            } else {
                options.name = a.name;
            }
            return d.downloadFile(a.url, typeof a.path === "string" ? a.path : null, options, o);
        }
    },
    "android_list_stored_files": {
        "title": "List files Android sent to the gateway",
        "description": "Files this phone downloaded into the gateway's R2 bucket with android_download_file (no path), newest "
            + "last: fileId, name, size, contentType, uploadedAt, expiresAt and downloadUrl. Files are deleted 7 days after "
            + "they were stored. Reads the gateway only; the phone is not asked.",
        "inputSchema": schema({
            "limit": { "type": "integer", "minimum": 1, "maximum": 1000, "default": 100 },
            "cursor": { "type": "string", "minLength": 1, "maxLength": 1024 }
        }),
        "run": function(d, a, o) { return d.listStoredFiles({ limit: a.limit, cursor: a.cursor, httpTimeoutMs: o.httpTimeoutMs }); }
    },
    "android_set_alarm": {
        "title": "Set an Android alarm",
        "description": "Set an alarm at hour:minute in the phone's clock app. days such as \"mon,wed,fri\" repeats it; none means "
            + "once. With skipUi most clock apps set it silently, some still show their screen. Acts on the phone.",
        "inputSchema": schema({
            "hour": { "type": "integer", "minimum": 0, "maximum": 23 },
            "minute": { "type": "integer", "minimum": 0, "maximum": 59 },
            "label": { "type": "string", "maxLength": 100 },
            "days": { "type": "string", "maxLength": 27 },
            "vibrate": { "type": "boolean", "default": true },
            "skipUi": { "type": "boolean", "default": true }
        }, ["hour", "minute"]),
        "run": function(d, a, o) { return d.setAlarm(a.hour, a.minute, { label: a.label, days: a.days, vibrate: a.vibrate, skipUi: a.skipUi }, o); }
    },
    "android_set_timer": {
        "title": "Start an Android timer",
        "description": "Start a timer of seconds (1 to 86400) in the phone's clock app. Acts on the phone.",
        "inputSchema": schema({
            "seconds": { "type": "integer", "minimum": 1, "maximum": 86400 },
            "label": { "type": "string", "maxLength": 100 },
            "skipUi": { "type": "boolean", "default": true }
        }, ["seconds"]),
        "run": function(d, a, o) { return d.setTimer(a.seconds, { label: a.label, skipUi: a.skipUi }, o); }
    },
    "android_get_next_alarm": {
        "title": "Get the next Android alarm",
        "description": "The next alarm any app has set on the phone: set, triggerAt (epoch milliseconds) and the app that set it.",
        "inputSchema": schema({}),
        "run": function(d, a, o) { return d.getNextAlarm(o); }
    },
    "android_get_foreground_app": {
        "title": "Get the Android app in front",
        "description": "The app on screen now: package, label and className. NOT_AVAILABLE while the accessibility service is off.",
        "inputSchema": schema({}),
        "run": function(d, a, o) { return d.getForegroundApp(o); }
    },
    "android_set_ringer_mode": {
        "title": "Set the Android ringer mode",
        "description": "Switch the ringer to normal, vibrate or silent; previous gives the mode before. Switching to or from silent "
            + "needs Do Not Disturb access (PERMISSION_DENIED until then). Acts on the phone.",
        "inputSchema": schema({
            "mode": { "type": "string", "enum": ["normal", "vibrate", "silent"] }
        }, ["mode"]),
        "run": function(d, a, o) { return d.setRingerMode(a.mode, o); }
    },
    "android_set_do_not_disturb": {
        "title": "Set Android Do Not Disturb",
        "description": "Set Do Not Disturb to off, priority, alarms or none (total silence); previous gives the mode before. Works "
            + "only after Do Not Disturb access is turned on for WelsonJS Genisys in Android's settings (PERMISSION_DENIED until "
            + "then). Acts on the phone.",
        "inputSchema": schema({
            "mode": { "type": "string", "enum": ["off", "priority", "alarms", "none"] }
        }, ["mode"]),
        "run": function(d, a, o) { return d.setDoNotDisturb(a.mode, o); }
    },
    "android_get_system_settings": {
        "title": "Read Android system settings",
        "description": "Read-only: font scale, brightness, screen timeout, rotation, airplane mode, location, 24-hour time, "
            + "Bluetooth, Wi-Fi, ringer mode, Do Not Disturb, and whether the app has Do Not Disturb access (dndAccess) "
            + "and may change system settings (settingsAccess).",
        "inputSchema": schema({}),
        "run": function(d, a, o) { return d.getSystemSettings(o); }
    },
    "android_set_system_settings": {
        "title": "Change Android system settings",
        "description": "Change any of brightness (0 to 255), autoBrightness, screenOffTimeoutMs (15 seconds to 30 minutes), "
            + "autoRotate and use24Hour; give at least one. Answers changed, previous (the values before) and the new settings. "
            + "Needs \"Allow changing system settings\" turned on in WelsonJS Genisys (PERMISSION_DENIED until then). Airplane "
            + "mode, location, Wi-Fi, Bluetooth and font size cannot be changed. Acts on the phone.",
        "inputSchema": schema({
            "brightness": { "type": "integer", "minimum": 0, "maximum": 255 },
            "autoBrightness": { "type": "boolean" },
            "screenOffTimeoutMs": { "type": "integer", "minimum": 15000, "maximum": 1800000 },
            "autoRotate": { "type": "boolean" },
            "use24Hour": { "type": "boolean" }
        }),
        "run": function(d, a, o) { return d.setSystemSettings(a, o); }
    },
    "android_evaluate_js": {
        "title": "Run JavaScript on an Android phone",
        "description": "Run a JavaScript program on the phone, in ChakraCore, with the same android API as the WelsonJS "
            + "Genisys script console (android.findNode, android.click, android.setText, android.getLocation, "
            + "android.fetch, console.log, require('android'), android.async.* for async/await, ...). Like evaluate_js, "
            + "but on the phone. Each call gets a fresh runtime; every phone call the script makes is checked like a job "
            + "of its own (at most 2000 per run), and photos, recordings and screenshots cannot be taken from inside it. "
            + "Answers value (the last expression, or what the script passed to android.setResult(value), for async code), "
            + "durationMs and console (what it logged). A script that throws answers SCRIPT_ERROR with its code, stack "
            + "and console. Needs \"Allow remote scripts\" turned on in WelsonJS Genisys (PERMISSION_DENIED until then). "
            + "Acts on the phone.",
        "inputSchema": schema({
            "script": { "type": "string", "minLength": 1, "maxLength": 60000 },
            "timeoutMs": { "type": "integer", "minimum": 1000, "maximum": 120000, "default": 30000 },
            "console": { "type": "boolean", "default": true }
        }, ["script"]),
        "waitMs": function(a) { return typeof a.timeoutMs === "number" ? a.timeoutMs : 30000; },
        "run": function(d, a, o) {
            try {
                return d.evaluateJs(a.script, { timeoutMs: a.timeoutMs, console: a.console }, o);
            } catch (e) {
                // Give the caller what it needs to fix the script: the thrown code, the stack and the log.
                var details = e && e.data && e.data.details;
                if (details && typeof JSON !== "undefined") e.message = (e.message || "") + "\n" + JSON.stringify(details);
                throw e;
            }
        }
    },
    "android_ring": {
        "title": "Ring a lost Android phone",
        "description": "Ring the phone at full volume on the alarm stream for seconds (5 to 300), even in silent or vibrate "
            + "mode, to find it nearby; the volume goes back afterwards and whoever holds the phone can stop it. Acts on the phone.",
        "inputSchema": schema({
            "seconds": { "type": "integer", "minimum": 5, "maximum": 300, "default": 30 }
        }),
        "run": function(d, a, o) { return d.ring(a.seconds, o); }
    },
    "android_stop_ring": {
        "title": "Stop ringing an Android phone",
        "description": "Stop a ring started with android_ring. stopped is false when it was not ringing. Acts on the phone.",
        "inputSchema": schema({}),
        "run": function(d, a, o) { return d.stopRing(o); }
    },
    "android_set_lost_mode": {
        "title": "Turn Android lost mode on or off",
        "description": "Lost mode shows the owner's message and contact over the lock screen so a finder can return the phone, "
            + "and the phone reports where it is at once. enabled false turns it off. It never erases anything. Acts on the phone.",
        "inputSchema": schema({
            "enabled": { "type": "boolean", "default": true },
            "message": { "type": "string", "minLength": 1, "maxLength": 200 },
            "contact": { "type": "string", "maxLength": 60 }
        }),
        "run": function(d, a, o) { return d.setLostMode(a.enabled !== false, a.message, a.contact, o); }
    },
    "android_lock_now": {
        "title": "Lock an Android phone's screen",
        "description": "Lock the screen now, with device admin or (Android 9 and later) the accessibility service; NOT_AVAILABLE "
            + "when neither is on. It does not change or set a password. Acts on the phone.",
        "inputSchema": schema({}),
        "run": function(d, a, o) { return d.lockNow(o); }
    },
    "android_set_location_report": {
        "title": "Turn Android location reports on or off",
        "description": "Have the phone report where it is every intervalMinutes (15 to 1440) and once more when its battery "
            + "falls to lowBatteryPercent (0 turns that off); while on, SIM card changes and failed unlocks are reported too. "
            + "Restarts and the charger plugged in or out are sent too. Read them with android_list_phone_events. Needs location allowed on the phone (PERMISSION_DENIED until then). Acts on the phone.",
        "inputSchema": schema({
            "enabled": { "type": "boolean", "default": true },
            "intervalMinutes": { "type": "integer", "minimum": 15, "maximum": 1440, "default": 60 },
            "accuracy": { "type": "string", "enum": ["precise", "approximate"], "default": "precise" },
            "lowBatteryPercent": { "type": "integer", "minimum": 0, "maximum": 50, "default": 15 }
        }),
        "run": function(d, a, o) {
            return d.setLocationReport({ enabled: a.enabled !== false, intervalMinutes: a.intervalMinutes, accuracy: a.accuracy,
                lowBatteryPercent: a.lowBatteryPercent }, o);
        }
    },
    "android_take_photo": {
        "title": "Take an emergency photo or burst with an Android phone's front or rear camera",
        "description": "Take one photo, or count photos in a row (1 to 10) intervalMs apart (0 to 30000, 1000 by default), "
            + "with the front (default) or rear camera, for an emergency such as a lost or stolen "
            + "phone, and store each at the gateway (R2, deleted after a few days); the result holds the first photo's "
            + "downloadUrl and fileId, and photos lists every photo's. If the burst stops early, the photos already sent "
            + "come back with stoppedEarly true. The phone shows a notice naming the camera and which photo of how many, "
            + "at its owner's request, and Android its camera indicator while it shoots. It may photograph whoever holds the phone, or people and places near it, so "
            + "use it only for your own phone. Needs the camera allowed on the phone (PERMISSION_DENIED until then). "
            + "For the screen use android_take_screenshot. Acts on the phone.",
        "inputSchema": schema({
            "camera": { "type": "string", "enum": ["front", "back"], "default": "front" },
            "maxSide": { "type": "integer", "minimum": 320, "maximum": 4096, "default": 1280 },
            "quality": { "type": "integer", "minimum": 50, "maximum": 95, "default": 85 },
            "count": { "type": "integer", "minimum": 1, "maximum": 10, "default": 1 },
            "intervalMs": { "type": "integer", "minimum": 0, "maximum": 30000, "default": 1000 }
        }),
        "waitMs": function(a) {
            var n = typeof a.count === "number" ? a.count : 1;
            return n * (15000 + (typeof a.intervalMs === "number" ? a.intervalMs : 1000));
        },
        "run": function(d, a, o) {
            return d.takePhoto({ camera: a.camera, maxSide: a.maxSide, quality: a.quality, count: a.count,
                intervalMs: a.intervalMs }, o);
        }
    },
    "android_record_audio": {
        "title": "Record emergency audio with an Android phone's microphone",
        "description": "Record durationSec seconds (5 to 300, 90 by default) from the microphone, for an emergency such as a "
            + "lost or stolen phone, and store it at the gateway (R2, deleted after a few days) as an .m4a file; the result "
            + "holds its downloadUrl and fileId. For the whole recording the phone shows a notice that it is recording at "
            + "its owner's request, the seconds left and a Stop button, and Android its microphone indicator; if the person "
            + "stops it, what was recorded so far is sent with stoppedEarly true. It may record people near the phone, and "
            + "recording conversations is restricted by law in many places, so use it only for your own phone. Needs the "
            + "microphone allowed on the phone (PERMISSION_DENIED until then). Acts on the phone.",
        "inputSchema": schema({
            "durationSec": { "type": "integer", "minimum": 5, "maximum": 300, "default": 90 }
        }),
        "waitMs": function(a) { return (typeof a.durationSec === "number" ? a.durationSec : 90) * 1000 + 30000; },
        "run": function(d, a, o) { return d.recordAudio({ durationSec: a.durationSec }, o); }
    },
    "android_record_video": {
        "title": "Record emergency video with an Android phone's front or rear camera",
        "description": "Record durationSec seconds (5 to 300, 90 by default) of video from the rear (default) or front camera, "
            + "with sound unless audio is false, for an emergency such as a lost or stolen phone, and store it at the "
            + "gateway (R2, deleted after a few days) as an .mp4 file of at most 200 MiB; the result holds its downloadUrl "
            + "and fileId. For the whole recording the phone shows a notice that it is recording video at its owner's "
            + "request, the seconds left and a Stop button, and Android its camera and microphone indicators; if the "
            + "person stops it, what was recorded so far is sent with stoppedEarly true. It may record people or places "
            + "near the phone, and recording people is restricted by law in many places, so use it only for your own "
            + "phone. Needs the camera (and, with sound, the microphone) allowed on the phone (PERMISSION_DENIED until "
            + "then). For the screen use android_record_screen. Acts on the phone.",
        "inputSchema": schema({
            "camera": { "type": "string", "enum": ["back", "front"], "default": "back" },
            "durationSec": { "type": "integer", "minimum": 5, "maximum": 300, "default": 90 },
            "maxSide": { "type": "integer", "minimum": 320, "maximum": 1920, "default": 1280 },
            "audio": { "type": "boolean", "default": true }
        }),
        "waitMs": function(a) { return (typeof a.durationSec === "number" ? a.durationSec : 90) * 1000 + 240000; },
        "run": function(d, a, o) {
            return d.recordVideo({ camera: a.camera, durationSec: a.durationSec, maxSide: a.maxSide, audio: a.audio }, o);
        }
    },
    "android_take_screenshot": {
        "title": "Take a screenshot of an Android phone's screen",
        "description": "Take one picture of the phone's whole screen, its longer side at most maxSide pixels (320 to 4096, "
            + "1920 by default), as jpeg (default, quality 50 to 95) or png, and store it at the gateway (R2, deleted after "
            + "a few days); the result holds its downloadUrl and fileId. Works only while the phone's owner has turned on "
            + "screen capture in the app and accepted Android's prompt (PERMISSION_DENIED until then); Android then shows "
            + "its screen-sharing indicator, and the phone shows a notice for each screenshot. The screen may show "
            + "messages, notifications or other people's information, so use it only for your own phone. Windows an app "
            + "marks as secure come out black. Acts on the phone.",
        "inputSchema": schema({
            "format": { "type": "string", "enum": ["jpeg", "png"], "default": "jpeg" },
            "maxSide": { "type": "integer", "minimum": 320, "maximum": 4096, "default": 1920 },
            "quality": { "type": "integer", "minimum": 50, "maximum": 95, "default": 85 },
            "timeoutMs": { "type": "integer", "minimum": 3000, "maximum": 30000, "default": 10000 }
        }),
        "waitMs": function(a) { return (typeof a.timeoutMs === "number" ? a.timeoutMs : 10000) + 60000; },
        "run": function(d, a, o) {
            return d.takeScreenshot({ format: a.format, maxSide: a.maxSide, quality: a.quality, timeoutMs: a.timeoutMs }, o);
        }
    },
    "android_record_screen": {
        "title": "Record an Android phone's screen",
        "description": "Record durationSec seconds (5 to 300, 90 by default) of the phone's whole screen, its longer side at "
            + "most maxSide pixels (320 to 1920, 1280 by default), with the sound the phone plays unless audio is false "
            + "(never the microphone), and store it at the gateway (R2, deleted after a few days) as an .mp4 file of at "
            + "most 200 MiB; the result holds its downloadUrl and fileId, and audio says whether sound is in it. Works "
            + "only while the phone's owner has turned on screen capture in the app and accepted Android's prompt, and, "
            + "with sound, allowed the microphone (PERMISSION_DENIED until then). For the whole recording the phone shows "
            + "a notice that it is recording the screen at its owner's request, the time left and a Stop button, and "
            + "Android its screen-sharing indicator; if the person stops it, what was recorded so far is sent with "
            + "stoppedEarly true. The screen may show messages, notifications or other people's information, so use it "
            + "only for your own phone. Windows an app marks as secure come out black. Acts on the phone.",
        "inputSchema": schema({
            "durationSec": { "type": "integer", "minimum": 5, "maximum": 300, "default": 90 },
            "maxSide": { "type": "integer", "minimum": 320, "maximum": 1920, "default": 1280 },
            "audio": { "type": "boolean", "default": true }
        }),
        "waitMs": function(a) { return (typeof a.durationSec === "number" ? a.durationSec : 90) * 1000 + 240000; },
        "run": function(d, a, o) {
            return d.recordScreen({ durationSec: a.durationSec, maxSide: a.maxSide, audio: a.audio }, o);
        }
    },
    "android_get_security_status": {
        "title": "Read Android lost-phone status",
        "description": "Read-only: whether device admin, the accessibility service, the SIM check and full-screen lost mode are "
            + "on, whether the screen has a lock, ringing, lost mode, location report settings, the last report, reports "
            + "waiting to be sent, SIM count and the last SIM change, and failed unlocks.",
        "inputSchema": schema({}),
        "run": function(d, a, o) { return d.getSecurityStatus(o); }
    },
    "android_list_reports": {
        "title": "List an Android phone's lost-phone reports",
        "description": "Reports the phone sent by itself, newest first: kind location (reason interval, battery_low, lost_mode "
            + "or request), sim_changed (previous and current SIMs) or unlock_failed (failedAttempts), each with where the phone "
            + "was (fix, or null) and its battery. The result holds the phone's locations. Reads the gateway only; the phone is not asked.",
        "inputSchema": schema({
            "kind": { "type": "array", "items": { "type": "string", "enum": ["location", "sim_changed", "unlock_failed"] } },
            "since": { "type": "integer", "minimum": 0 },
            "until": { "type": "integer", "minimum": 0 },
            "limit": { "type": "integer", "minimum": 1, "maximum": 200, "default": 50 },
            "cursor": { "type": "string", "minLength": 1, "maxLength": 64 }
        }),
        "run": function(d, a, o) { return d.listReports({ kind: a.kind, since: a.since, until: a.until, limit: a.limit, cursor: a.cursor, httpTimeoutMs: o.httpTimeoutMs }); }
    },
    "android_list_phone_events": {
        "title": "List events an Android phone sent on its own",
        "description": "Events the phone sent without being asked, as the gateway received them: location (reason interval, "
            + "battery_low, lost_mode or request, with fix and battery), sim_changed, unlock_failed (failedAttempts), started "
            + "(reason boot or app_updated), power (source ac, usb, wireless, dock or none), script (name and value, sent by "
            + "a script on the phone with android.sendEvent), ggwave (a message heard over sound while listening is on, "
            + "or one sent from the phone's own terminal or a script on it, then with direction sent: protocol, length, "
            + "and text or dataBase64) and code (a QR code or barcode android_scan_code read: format, "
            + "kind, length, text cut at 1500 bytes, truncated). Newest first by page (cursor), or, with after (a seq from an "
            + "earlier answer), only newer ones, oldest first, with more when another page waits. Each event has a seq that only "
            + "grows. The result can hold the phone's locations. Reads the gateway only; the phone is not asked.",
        "inputSchema": schema({
            "kind": { "type": "array", "items": { "type": "string", "enum": ["location", "sim_changed", "unlock_failed", "started", "power", "script", "ggwave", "code"] } },
            "since": { "type": "integer", "minimum": 0 },
            "until": { "type": "integer", "minimum": 0 },
            "limit": { "type": "integer", "minimum": 1, "maximum": 200, "default": 50 },
            "cursor": { "type": "string", "pattern": "^[0-9]{1,16}$" },
            "after": { "type": "integer", "minimum": 0 }
        }),
        "run": function(d, a, o) {
            return d.listEvents({ kind: a.kind, since: a.since, until: a.until, limit: a.limit, cursor: a.cursor, after: a.after, httpTimeoutMs: o.httpTimeoutMs });
        }
    },
    "android_get_recent_sms": {
        "title": "Read recent Android text messages",
        "description": "The phone's most recent text messages, newest first (bodies cut at 500 characters). Works only after "
            + "reading SMS is allowed in WelsonJS Genisys on the phone (PERMISSION_DENIED until then). The result holds private messages.",
        "inputSchema": schema({
            "limit": { "type": "integer", "minimum": 1, "maximum": 20, "default": 5 },
            "box": { "type": "string", "enum": ["inbox", "sent", "all"], "default": "inbox" },
            "includeBody": { "type": "boolean", "default": true }
        }),
        "run": function(d, a, o) { return { "messages": d.getRecentSms({ limit: a.limit, box: a.box, includeBody: a.includeBody }, o) }; }
    },
    "android_open_url": {
        "title": "Open a web address on Android",
        "description": "Open an http or https address in the phone's browser. Acts on the phone.",
        "inputSchema": schema({
            "url": { "type": "string", "minLength": 1, "maxLength": 2048, "pattern": "^[Hh][Tt][Tt][Pp][Ss]?://" }
        }, ["url"]),
        "run": function(d, a, o) { return d.openUrl(a.url, o); }
    },
    "android_fetch": {
        "title": "Fetch a web address from Android",
        "description": "Make one HTTPS request from the phone itself, with no browser, and return the status, headers and body "
            + "(cut at maxBytes; text as utf8, anything else as base64). The phone may send the body compressed; "
            + "it is inflated before it reaches you. Public https addresses only. "
            + "POST, PUT and DELETE act on the remote site. "
            + "render: true instead opens the page (GET only) in a hidden WebView on the phone, runs its scripts and "
            + "returns the finished HTML with its title and how the wait ended (ready: selector, idle or timeout); "
            + "waitFor (a CSS selector) and idleMs tune the wait, timeoutMs caps it. maxBytes is at most 32768 "
            + "without render, 1048576 with render, and 20971520 with render and target \"gateway\", which keeps the "
            + "HTML in R2 and returns a download link instead of the body.",
        "inputSchema": schema({
            "url": { "type": "string", "minLength": 1, "maxLength": 2048, "pattern": "^[Hh][Tt][Tt][Pp][Ss]://" },
            "method": { "type": "string", "enum": ["GET", "HEAD", "POST", "PUT", "DELETE"], "default": "GET" },
            "headers": { "type": "object", "maxProperties": 20, "additionalProperties": { "type": "string", "maxLength": 1024 } },
            "body": { "type": "string", "maxLength": 32768 },
            "bodyEncoding": { "type": "string", "enum": ["utf8", "base64"], "default": "utf8" },
            "timeoutMs": { "type": "integer", "minimum": 1000, "maximum": 30000, "default": 15000 },
            "maxBytes": { "type": "integer", "minimum": 0, "maximum": 20971520 },
            "followRedirects": { "type": "boolean", "default": true },
            "render": { "type": "boolean", "default": false },
            "waitFor": { "type": "string", "minLength": 1, "maxLength": 512 },
            "idleMs": { "type": "integer", "minimum": 0, "maximum": 10000, "default": 500 },
            "target": { "type": "string", "enum": ["result", "gateway"], "default": "result" }
        }, ["url"]),
        "waitMs": function(a) {
            return (typeof a.timeoutMs === "number" ? a.timeoutMs : 15000) + (a.render === true ? 30000 : 0);
        },
        "run": function(d, a, o) {
            return d.fetch(a.url, { method: a.method, headers: a.headers, body: a.body, bodyEncoding: a.bodyEncoding,
                timeoutMs: a.timeoutMs, maxBytes: a.maxBytes, followRedirects: a.followRedirects,
                render: a.render, waitFor: a.waitFor, idleMs: a.idleMs, target: a.target }, o);
        }
    }
};

var override = null;        // set by configure()
var client = null;          // { key: gateway + " " + accessClientId, gw }
var reportedError = null;

function hasOwn(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k);
}

function clampTimeout(v) {
    return (typeof v === "number" && v >= 1000) ? Math.min(Math.floor(v), 120000) : DEFAULT_CALL_TIMEOUT_MS;
}

function settingsFrom(data) {
    var s = { gateway: "", accessClientId: "", tools: {}, callTimeoutMs: DEFAULT_CALL_TIMEOUT_MS, error: null };
    if (!data || typeof data !== "object") return s;
    if (typeof data.gateway === "string") s.gateway = data.gateway;
    if (typeof data.accessClientId === "string") s.accessClientId = data.accessClientId.replace(/^\s+|\s+$/g, "");
    var list = data.mcpTools || [];
    for (var i = 0; i < list.length; i++) {
        if (typeof list[i] === "string" && hasOwn(TOOLS, list[i])) s.tools[list[i]] = true;
    }
    s.callTimeoutMs = clampTimeout(data.callTimeoutMs);
    return s;
}

// Tells the operator once, on stderr (mcploader's stdout is the MCP stream),
// why the Android tools are missing.
function report(error) {
    if (!error || error === reportedError) return;
    reportedError = error;
    try {
        if (typeof WScript !== "undefined" && WScript.StdErr) WScript.StdErr.WriteLine("[genisys-mcp] " + error);
    } catch (e) {}
}

// Read on every call, never cached, so a change to the file (or a read that
// failed once) takes effect at the next tools/list or tool call.
function loadSettings() {
    if (override) return override;
    var s;
    try {
        var FILE = require("lib/file");
        s = settingsFrom(FILE.fileExists(CONFIG_FILE) ? JSON.parse(FILE.readFile(CONFIG_FILE, FILE.CdoCharset.CdoUTF_8)) : null);
    } catch (e) {
        s = settingsFrom(null);
        s.error = "cannot read " + CONFIG_FILE + ": " + (e.message || e.description || e);
    }
    report(s.error);
    return s;
}

// For tests and for scripts that configure it in code. configure(null) goes back to the file.
function configure(options) {
    if (options === null) {
        override = null;
        client = null;
        return null;
    }
    options = options || {};
    override = settingsFrom(options);
    client = options.client ? { key: override.gateway + " " + override.accessClientId, gw: options.client, given: true } : null;
    return override;
}

function getGateway(s) {
    if (s.error) throw new Error(s.error);
    if (!s.gateway) throw new Error("WelsonJS Genisys is not set up: set \"gateway\" in " + CONFIG_FILE);
    var key = s.gateway + " " + s.accessClientId;
    if (client && client.given && client.key === key) return client.gw;
    if (!s.accessClientId) {
        throw new Error("WelsonJS Genisys is not set up: set \"accessClientId\" in " + CONFIG_FILE + " to the client id of the gateway's Cloudflare Access service token");
    }
    var CRED = require("lib/credentials");
    // The store keeps a value it read; forget it so a replaced secret file is read again
    // (only a file: a secret kept from Key Vault is not asked for again on every call).
    if (typeof CRED.refresh === "function") CRED.refresh("apikey", "genisys");
    var secret = CRED.get("apikey", "genisys");
    // a secret file usually ends with a line break, which is not part of the secret
    secret = (typeof secret === "string") ? secret.replace(/^\s+|\s+$/g, "") : "";
    if (!secret) throw new Error("WelsonJS Genisys is not set up: put the Cloudflare Access service token's client secret in data/genisys_apikey.txt or Key Vault (provider \"genisys\" in data/apikey.json)");
    // The secret is read on every call, so a rotated one is used at once.
    key += " " + secret;
    if (client && !client.given && client.key === key) return client.gw;
    client = { key: key, gw: require("lib/genisys").connect(s.gateway, { clientId: s.accessClientId, clientSecret: secret }) };
    return client.gw;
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

// { gateway, tools: [...], callTimeoutMs, error } as the settings stand now.
function status() {
    var s = loadSettings();
    var names = [];
    for (var k in s.tools) if (hasOwn(s.tools, k)) names.push(k);
    return { gateway: s.gateway, tools: names, callTimeoutMs: s.callTimeoutMs, error: s.error };
}

function isTool(name) {
    return typeof name === "string" && hasOwn(TOOLS, name);
}

function textResult(value, isError) {
    return { "content": [{ "type": "text", "text": typeof value === "string" ? value : JSON.stringify(value) }], "isError": isError === true };
}

// Picks the only active device when deviceId is left out. A deviceId that is
// given but empty or not a string is refused, never taken as "any phone".
function resolveDevice(gw, deviceId, timeoutMs) {
    if (typeof deviceId !== "undefined") {
        if (typeof deviceId !== "string" || deviceId === "") throw new Error("deviceId must be a device ID from android_list_devices, or left out");
        return gw.device(deviceId);
    }
    var active = [];
    var devices = gw.listDevices(timeoutMs);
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
    if (s.error) return textResult("Error: " + s.error, true);
    if (!s.tools[name]) return textResult("Error: " + name + " is not enabled in " + CONFIG_FILE + " (mcpTools)", true);
    try {
        var gw = getGateway(s);
        if (name === "android_list_devices") {
            var list = gw.listDevices(s.callTimeoutMs), out = [];
            for (var i = 0; i < list.length; i++) {
                var d = list[i];
                out.push({ deviceId: d.deviceId, deviceName: d.deviceName, owner: d.owner, createdAt: d.createdAt, lastSeenAt: d.lastSeenAt, revoked: !!d.revokedAt });
            }
            return textResult({ devices: out });
        }
        var tool = TOOLS[name];
        var timeoutMs = s.callTimeoutMs;
        if (tool.waitMs) timeoutMs = Math.max(timeoutMs, tool.waitMs(args) + 10000);   // the wait on the phone, and the queue around it
        // One deadline for the whole call: finding the device, the job, and gateway-only reads.
        var deadline = new Date().getTime() + timeoutMs;
        var left = function() {
            var ms = deadline - new Date().getTime();
            if (ms <= 0) throw new Error("the call ran out of time (" + timeoutMs + " ms)");
            return ms;
        };
        var device = resolveDevice(gw, args.deviceId, Math.min(s.callTimeoutMs, left()));
        return textResult(tool.run(device, args, { deadline: deadline, httpTimeoutMs: left() }));
    } catch (e) {
        var text = "Error: " + (e.reason ? e.reason + ": " : "") + (e.message || e.description || String(e));
        return textResult(text, true);
    }
}

exports.tools = tools;
exports.isTool = isTool;
exports.call = call;
exports.configure = configure;
exports.status = status;
exports.TOOL_NAMES = (function() { var a = []; for (var k in TOOLS) if (hasOwn(TOOLS, k)) a.push(k); return a; })();

exports.VERSIONINFO = "WelsonJS Genisys MCP tools (genisys-mcp.js) version 2.14";
exports.AUTHOR = "gnh1201@catswords.re.kr";
exports.global = global;
exports.require = global.require;
