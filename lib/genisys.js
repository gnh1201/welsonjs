// genisys.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Client for WelsonJS Genisys (#97), the Android accessibility agent, ES3.
// Jobs go to the Genisys gateway (a Cloudflare Worker) over https; the phone
// pulls them from there. Nothing here talks to the phone directly.
// Protocol: welsonjs-genisys/1, JSON-RPC 2.0 with metadata in params._meta.
// See https://github.com/gnh1201/welsonjs-genisys (docs/protocol.md, docs/gateway.md).
//
//   var Genisys = require("lib/genisys");
//   var gw = Genisys.connect("https://genisys.catswords.net",
//       { clientId: "<id>.access", clientSecret: SECRET });   // a Cloudflare Access service token
//   var phone = gw.device(gw.listDevices()[0].deviceId);      // phones enroll themselves by signing in
//   phone.getCurrentWindow();                     // { packageName, className, title, windowId }
//   phone.click({ id: "com.example.app:id/login" });
//   phone.setText({ id: "username" }, "alice");
//   phone.waitFor({ text: "Welcome" }, 10000);
//   gw.history({ status: "failed", limit: 20 }).jobs;   // past jobs, newest first
//   phone.getLocation({ accuracy: "approximate" });       // after location is allowed on the phone
//   phone.getRecentSms({ limit: 3 });                     // after reading SMS is allowed on the phone
//   phone.getRecentNotifications({ limit: 10 });          // after notification access is turned on
//   phone.getCalendarEvents(new Date().getTime(), new Date().getTime() + 86400000);   // after calendar is allowed
//   phone.readFile("notes.txt", { encoding: "utf8" }).data;   // the app's own folder
//   phone.setTimer(300, { label: "Tea" });
//   phone.getNetworkInfo().public.asn;                    // the phone's own network, as the gateway sees it
//   phone.notify("Build done", "All tests passed", { importance: "high" });   // after notifications are allowed
//   phone.toast("Hello");
//   phone.speak("Build done", { language: "en-US" });     // read aloud with the phone's text-to-speech
//   phone.openUrl("https://example.com/");
//   phone.fetch("https://example.com/api", { headers: { Accept: "application/json" } }).body;
//   phone.ring(60);                                       // a lost phone rings at full volume, even on silent
//   phone.setLostMode(true, "This phone is lost.", "010-0000-0000");   // shown over the lock screen
//   phone.setLocationReport({ intervalMinutes: 30 });     // the phone reports where it is by itself
//   gw.listEvents(phone.deviceId, { kind: "location" }).events;     // events the phone sent on its own
//   gw.watchEvents(function(e) { console.log(e.kind); }, { timeoutMs: 600000 });   // follow new ones
//
// Calls block until the phone answers or the job expires. A failed job throws
// a GenisysError whose `reason` is the protocol's stable name (NODE_NOT_FOUND,
// INACCESSIBLE_SCREEN, ...). The gateway's admin routes sit behind Cloudflare
// Access; this module sends a service token's CF-Access-Client-Id and
// CF-Access-Client-Secret headers. The secret is kept in a closure, is never
// written anywhere by this module, and is sent only over https (or plain http
// to this computer's own loopback address, for a local test gateway).

var PROTOCOL = "welsonjs-genisys/1";
var MAX_TTL_MS = 3600000;
var FILE_ID = /^f_[A-Za-z0-9_-]{24}$/;          // protocol limit for expiresAt - createdAt
var DEFAULT_TTL_MS = 60000;
var MAX_REQUEST_BYTES = 65536;
var WAIT_GRACE_MS = 10000;         // the gateway answers an expired job shortly after expiresAt

// The methods the device accepts over the queue (protocol/methods.json in
// welsonjs-genisys). Anything else is refused here before it is sent.
var METHODS = {
    "device.ping": true,
    "ui.getCurrentWindow": true,
    "ui.getTree": true,
    "ui.findNodes": true,
    "ui.click": true,
    "ui.longClick": true,
    "ui.focus": true,
    "ui.setText": true,
    "ui.scroll": true,
    "ui.waitFor": true,
    "ui.globalAction": true,
    "ui.getEvents": true,
    "ui.readScreen": true,
    "ui.tap": true,
    "ui.swipe": true,
    "device.getLocation": true,
    "device.listSensors": true,
    "device.readSensor": true,
    "device.getNetworkInfo": true,
    "device.scanBluetooth": true,
    "device.scanWifi": true,
    "device.getCellInfo": true,
    "device.scanCode": true,
    "device.readNfc": true,
    "device.notify": true,
    "device.cancelNotification": true,
    "device.toast": true,
    "device.speak": true,
    "device.stopSpeaking": true,
    "device.getClipboard": true,
    "device.setClipboard": true,
    "device.getStatus": true,
    "device.getInfo": true,
    "device.listApps": true,
    "device.launchApp": true,
    "device.vibrate": true,
    "device.wakeScreen": true,
    "device.findContacts": true,
    "device.getRecentNotifications": true,
    "device.mediaControl": true,
    "device.getVolume": true,
    "device.setVolume": true,
    "device.getSoundStatus": true,
    "device.sendSms": true,
    "device.dial": true,
    "device.setTorch": true,
    "device.getTorch": true,
    "signal.ggwaveSend": true,
    "signal.ggwaveListen": true,
    "signal.getGgwave": true,
    "device.openSettings": true,
    "device.replyNotification": true,
    "device.dismissNotification": true,
    "device.pressNotificationAction": true,
    "device.openNotification": true,
    "device.listCalendars": true,
    "device.getCalendarEvents": true,
    "device.addCalendarEvent": true,
    "device.getCallLog": true,
    "device.listFiles": true,
    "device.readFile": true,
    "device.writeFile": true,
    "device.deleteFile": true,
    "device.moveFile": true,
    "device.copyFile": true,
    "device.makeDirectory": true,
    "device.downloadFile": true,
    "device.setAlarm": true,
    "device.setTimer": true,
    "device.getNextAlarm": true,
    "device.getForegroundApp": true,
    "device.setRingerMode": true,
    "device.setDoNotDisturb": true,
    "device.getSystemSettings": true,
    "device.setSystemSettings": true,
    "device.ring": true,
    "device.stopRing": true,
    "device.setLostMode": true,
    "device.lockNow": true,
    "device.setLocationReport": true,
    "device.getSecurityStatus": true,
    "device.takePhoto": true,
    "device.recordAudio": true,
    "device.recordVideo": true,
    "device.takeScreenshot": true,
    "device.recordScreen": true,
    "sms.getRecent": true,
    "web.openUrl": true,
    "web.fetch": true,
    "runtime.evaluateJs": true
};

// Values accepted by mediaControl, getVolume/setVolume and openSettings.
var MEDIA_ACTIONS = ["play", "pause", "playPause", "next", "previous", "stop"];
var AUDIO_STREAMS = ["music", "ring", "notification", "alarm", "call", "system"];
var CALL_TYPES = ["all", "incoming", "outgoing", "missed", "rejected", "blocked", "voicemail"];
var FILE_ROOTS = ["app", "downloads"];
var RINGER_MODES = ["normal", "vibrate", "silent"];
var DND_MODES = ["off", "priority", "alarms", "none"];
var SETTINGS_SCREENS = ["settings", "wifi", "bluetooth", "airplane", "location", "display", "sound",
    "battery", "accessibility", "app", "notifications", "date", "language", "storage", "nfc"];

// Sensor types for readSensor (device.readSensor on the phone).
var SENSOR_TYPES = ["accelerometer", "gyroscope", "magnetometer", "gravity", "linearAcceleration",
    "rotationVector", "light", "proximity", "pressure", "ambientTemperature", "relativeHumidity"];

var Reason = {
    PARSE_ERROR: -32700,
    INVALID_REQUEST: -32600,
    METHOD_NOT_FOUND: -32601,
    INVALID_PARAMS: -32602,
    INTERNAL_ERROR: -32603,
    UNAUTHORIZED: -32001,
    EXPIRED: -32002,
    CANCELLED: -32003,
    RATE_LIMITED: -32004,
    PAYLOAD_TOO_LARGE: -32005,
    SERVICE_DISABLED: -32010,
    NO_ACTIVE_WINDOW: -32011,
    INACCESSIBLE_SCREEN: -32012,
    NODE_NOT_FOUND: -32013,
    STALE_NODE: -32014,
    ACTION_NOT_SUPPORTED: -32015,
    ACTION_FAILED: -32016,
    TIMEOUT: -32017,
    PERMISSION_DENIED: -32018,
    NOT_AVAILABLE: -32019,
    SCRIPT_ERROR: -32020
};

function hasOwn(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k);
}

function reasonOf(code) {
    for (var k in Reason) {
        if (hasOwn(Reason, k) && Reason[k] === code) return k;
    }
    return null;
}

// A file path for the device.*File methods: relative to the root the phone
// chooses ("app" or "downloads"), with "/" between parts. The phone checks it
// again against the real folder; refusing here keeps a bad path off the queue.
// Refuses an absolute path, a drive or URL ("C:", "file:"), a backslash, an
// empty, "." or ".." part, control characters and the characters Windows and
// Android storage do not allow. allowTop lets "" mean the root itself.
function checkFilePath(path, allowTop) {
    var s = (path === undefined || path === null) ? "" : String(path);
    if (s === "") {
        if (allowTop) return s;
        throw GenisysError("INVALID_PARAMS", "path must name a file under the root");
    }
    if (s.length > 1024) throw GenisysError("INVALID_PARAMS", "path is longer than 1024 characters");
    if (s.charAt(0) === "/") throw GenisysError("INVALID_PARAMS", "path must be relative to the root, not start with /");
    if (/[\\:*?"<>|\u0000-\u001f\u007f]/.test(s)) throw GenisysError("INVALID_PARAMS", "path holds a character that is not allowed");
    var parts = s.split("/");
    for (var i = 0; i < parts.length; i++) {
        if (parts[i] === "" && i === parts.length - 1 && allowTop) continue;
        if (parts[i] === "" || parts[i] === "." || parts[i] === "..") {
            throw GenisysError("INVALID_PARAMS", "path must not hold an empty, . or .. part");
        }
        if (parts[i].length > 255) throw GenisysError("INVALID_PARAMS", "a part of path is longer than 255 characters");
    }
    return s;
}

// --- web.fetch bodies -----------------------------------------------------------

// The phone may send a web.fetch body deflated: a zlib stream (RFC 1950, the
// HTTP "deflate" coding) in base64. These turn it back into what an
// uncompressed answer would have held. Plain arrays of byte values, since
// JScript has no typed arrays.

var BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function base64ToBytes(s) {
    var out = [], buf = 0, bits = 0, i, c, v;
    s = String(s);
    for (i = 0; i < s.length; i++) {
        c = s.charAt(i);
        if (c === "=") break;
        if (c === "\r" || c === "\n" || c === " ") continue;
        v = BASE64_CHARS.indexOf(c);
        if (v < 0) throw GenisysError("MALFORMED_RESPONSE", "body is not valid base64");
        buf = (buf << 6) | v;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out.push((buf >> bits) & 0xff);
        }
    }
    return out;
}

function bytesToBase64(b) {
    var out = [], i, n;
    for (i = 0; i + 2 < b.length; i += 3) {
        n = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2];
        out.push(BASE64_CHARS.charAt(n >> 18) + BASE64_CHARS.charAt((n >> 12) & 63)
            + BASE64_CHARS.charAt((n >> 6) & 63) + BASE64_CHARS.charAt(n & 63));
    }
    if (b.length - i === 1) {
        n = b[i] << 16;
        out.push(BASE64_CHARS.charAt(n >> 18) + BASE64_CHARS.charAt((n >> 12) & 63) + "==");
    } else if (b.length - i === 2) {
        n = (b[i] << 16) | (b[i + 1] << 8);
        out.push(BASE64_CHARS.charAt(n >> 18) + BASE64_CHARS.charAt((n >> 12) & 63)
            + BASE64_CHARS.charAt((n >> 6) & 63) + "=");
    }
    return out.join("");
}

// UTF-8 bytes to a string; a bad sequence becomes U+FFFD.
// Bytes of UTF-8 that s takes (a lone surrogate counts as the 3 bytes of U+FFFD).
function utf8Length(s) {
    var n = 0;
    for (var i = 0; i < s.length; i++) {
        var c = s.charCodeAt(i);
        if (c < 0x80) n += 1;
        else if (c < 0x800) n += 2;
        else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length && s.charCodeAt(i + 1) >= 0xDC00 && s.charCodeAt(i + 1) <= 0xDFFF) { n += 4; i++; }
        else n += 3;
    }
    return n;
}

var GGWAVE_TEXT_MAX_BYTES = 140;
// The least time a watchEvents request gets, also the one made at its deadline.
var WATCH_LAST_POLL_MS = 3000;

function utf8ToString(b) {
    var out = [], i = 0, c, need, cp, min, k;
    while (i < b.length) {
        c = b[i++];
        if (c < 0x80) { out.push(String.fromCharCode(c)); continue; }
        if (c >= 0xc2 && c < 0xe0) { need = 1; cp = c & 0x1f; min = 0x80; }
        else if (c >= 0xe0 && c < 0xf0) { need = 2; cp = c & 0x0f; min = 0x800; }
        else if (c >= 0xf0 && c < 0xf5) { need = 3; cp = c & 0x07; min = 0x10000; }
        else { out.push("\ufffd"); continue; }
        for (k = 0; k < need; k++) {
            if (i >= b.length || (b[i] & 0xc0) !== 0x80) break;
            cp = (cp << 6) | (b[i++] & 0x3f);
        }
        if (k < need || cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp < 0xe000)) {
            out.push("\ufffd");
        } else if (cp >= 0x10000) {
            cp -= 0x10000;
            out.push(String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff)));
        } else {
            out.push(String.fromCharCode(cp));
        }
    }
    return out.join("");
}

// Inflates a zlib stream (RFC 1950 around RFC 1951 deflate), checking its
// header and Adler-32 checksum. limit caps the output, so a hostile stream
// cannot fill memory.
var INFLATE_LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
    35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
var INFLATE_LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
var INFLATE_DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
    257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
var INFLATE_DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
var INFLATE_CLEN_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function zlibInflate(src, limit) {
    var pos = 2, bitBuf = 0, bitCnt = 0, out = [];

    function bad(msg) { return GenisysError("MALFORMED_RESPONSE", "compressed body: " + msg); }

    function bits(n) {
        while (bitCnt < n) {
            if (pos >= src.length) throw bad("ends too soon");
            bitBuf |= src[pos++] << bitCnt;
            bitCnt += 8;
        }
        var v = bitBuf & ((1 << n) - 1);
        bitBuf >>>= n;
        bitCnt -= n;
        return v;
    }

    // A canonical Huffman table: counts[len] and symbols sorted by code.
    function table(lengths, n) {
        var counts = [], offs = [], symbols = [], i, left = 1;
        for (i = 0; i <= 15; i++) counts[i] = 0;
        for (i = 0; i < n; i++) counts[lengths[i]]++;
        counts[0] = 0;
        for (i = 1; i <= 15; i++) {
            left = left * 2 - counts[i];
            if (left < 0) throw bad("bad code lengths");
        }
        offs[1] = 0;
        for (i = 1; i < 15; i++) offs[i + 1] = offs[i] + counts[i];
        for (i = 0; i < n; i++) if (lengths[i]) symbols[offs[lengths[i]]++] = i;
        return { counts: counts, symbols: symbols };
    }

    function decode(t) {
        var code = 0, first = 0, index = 0, len, count;
        for (len = 1; len <= 15; len++) {
            code |= bits(1);
            count = t.counts[len];
            if (code - first < count) return t.symbols[index + (code - first)];
            index += count;
            first = (first + count) << 1;
            code <<= 1;
        }
        throw bad("bad code");
    }

    function put(v) {
        if (out.length >= limit) throw GenisysError("PAYLOAD_TOO_LARGE", "compressed body inflates past " + limit + " bytes");
        out.push(v);
    }

    function codes(lit, dist) {
        var sym, len, d, i, from;
        for (;;) {
            sym = decode(lit);
            if (sym < 256) { put(sym); continue; }
            if (sym === 256) return;
            sym -= 257;
            if (sym >= 29) throw bad("bad length");
            len = INFLATE_LENGTH_BASE[sym] + bits(INFLATE_LENGTH_EXTRA[sym]);
            sym = decode(dist);
            if (sym >= 30) throw bad("bad distance");
            d = INFLATE_DIST_BASE[sym] + bits(INFLATE_DIST_EXTRA[sym]);
            if (d > out.length) throw bad("distance too far back");
            from = out.length - d;
            for (i = 0; i < len; i++) put(out[from + i]);
        }
    }

    var fixedLit = null, fixedDist = null;

    function fixedTables() {
        if (!fixedLit) {
            var l = [], i;
            for (i = 0; i < 144; i++) l[i] = 8;
            for (; i < 256; i++) l[i] = 9;
            for (; i < 280; i++) l[i] = 7;
            for (; i < 288; i++) l[i] = 8;
            fixedLit = table(l, 288);
            l = [];
            for (i = 0; i < 30; i++) l[i] = 5;
            fixedDist = table(l, 30);
        }
    }

    function dynamicTables() {
        var hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4, lengths = [], i, sym, prev, rep, clen;
        if (hlit > 286 || hdist > 30) throw bad("bad table sizes");
        for (i = 0; i < 19; i++) lengths[i] = 0;
        for (i = 0; i < hclen; i++) lengths[INFLATE_CLEN_ORDER[i]] = bits(3);
        clen = table(lengths, 19);
        lengths = [];
        i = 0;
        while (i < hlit + hdist) {
            sym = decode(clen);
            if (sym < 16) { lengths[i++] = sym; continue; }
            if (sym === 16) {
                if (i === 0) throw bad("repeat with no length");
                prev = lengths[i - 1];
                rep = 3 + bits(2);
            } else if (sym === 17) {
                prev = 0;
                rep = 3 + bits(3);
            } else {
                prev = 0;
                rep = 11 + bits(7);
            }
            if (i + rep > hlit + hdist) throw bad("too many lengths");
            while (rep--) lengths[i++] = prev;
        }
        if (!lengths[256]) throw bad("no end-of-block code");
        return [table(lengths, hlit), table(lengths.slice(hlit), hdist)];
    }

    if (src.length < 6) throw bad("too short");
    if ((src[0] & 0x0f) !== 8 || (src[0] >> 4) > 7 || ((src[0] << 8) | src[1]) % 31 !== 0 || (src[1] & 0x20)) {
        throw bad("not a zlib stream");
    }
    var last, type, n, t;
    do {
        last = bits(1);
        type = bits(2);
        if (type === 0) {
            bitBuf = 0;
            bitCnt = 0;
            if (pos + 4 > src.length) throw bad("ends too soon");
            n = src[pos] | (src[pos + 1] << 8);
            if ((n ^ (src[pos + 2] | (src[pos + 3] << 8))) !== 0xffff) throw bad("bad stored block");
            pos += 4;
            if (pos + n > src.length) throw bad("ends too soon");
            while (n--) put(src[pos++]);
        } else if (type === 1) {
            fixedTables();
            codes(fixedLit, fixedDist);
        } else if (type === 2) {
            t = dynamicTables();
            codes(t[0], t[1]);
        } else {
            throw bad("bad block type");
        }
    } while (!last);

    // Adler-32, big-endian, after the last whole byte.
    pos -= (bitCnt >> 3);
    if (pos + 4 > src.length) throw bad("no checksum");
    var a = 1, b = 0, i;
    for (i = 0; i < out.length; i++) {
        a = (a + out[i]) % 65521;
        b = (b + a) % 65521;
    }
    var want = ((src[pos] << 24) | (src[pos + 1] << 16) | (src[pos + 2] << 8) | src[pos + 3]) >>> 0;
    if ((((b << 16) | a) >>> 0) !== want) throw bad("checksum does not match");
    return out;
}

// A web.fetch result with a deflated body, made to look as it would have
// uncompressed: bodyEncoding "utf8" with the text, or "base64" with the bytes.
// compression stays "deflate" and decompressed is set, so a caller can tell.
function inflateFetchResult(r) {
    if (!r || r.compression !== "deflate") return r;
    var bytes = zlibInflate(base64ToBytes(r.body), 4 * 1024 * 1024);
    if (r.inflatedEncoding === "utf8") {
        r.body = utf8ToString(bytes);
        r.bodyEncoding = "utf8";
    } else {
        r.body = bytesToBase64(bytes);
        r.bodyEncoding = "base64";
    }
    r.decompressed = true;
    return r;
}

// --- errors ---------------------------------------------------------------------

// reason: stable name (NODE_NOT_FOUND, UNAUTHORIZED, ...); code: the JSON-RPC
// code when there is one; status: the HTTP status when the gateway refused the
// call; data: error.data of the JSON-RPC response; response: the whole response.
function GenisysError(reason, message, extra) {
    var e = new Error(message);
    e.name = "GenisysError";
    e.message = message;                // JScript keeps the text in description otherwise
    e.reason = reason;
    e.code = (extra && typeof extra.code === "number") ? extra.code : (hasOwn(Reason, reason) ? Reason[reason] : null);
    e.status = (extra && typeof extra.status === "number") ? extra.status : null;
    e.data = (extra && extra.data) || null;
    e.response = (extra && extra.response) || null;
    e.jobId = (extra && extra.jobId) || null;
    e.toString = function() {
        return "GenisysError: " + this.reason + ": " + this.message;
    };
    return e;
}

function errorFromResponse(response, jobId) {
    var err = response.error || {};
    var data = err.data || null;
    var reason = (data && typeof data.reason === "string") ? data.reason : (reasonOf(err.code) || "INTERNAL_ERROR");
    return GenisysError(reason, String(err.message || reason), {
        code: err.code, data: data, response: response, jobId: jobId
    });
}

// --- JSON and ids -----------------------------------------------------------------

function toJson(v) {
    // ASCII only (\uXXXX for the rest), so the body bytes are the same whatever
    // code page the HTTP object would use for a string.
    return JSON.stringify(v).replace(/[\u007f-\uffff]/g, function(c) {
        return "\\u" + ("0000" + c.charCodeAt(0).toString(16)).slice(-4);
    });
}

function parseJson(text) {
    if (typeof text !== "string" || text === "") return null;
    try {
        return JSON.parse(text);
    } catch (e) {
        return null;
    }
}

var idCounter = 0;
function newId(prefix, now) {
    idCounter = (idCounter + 1) % 1679616;   // 36^4
    var rand = "";
    for (var i = 0; i < 8; i++) rand += Math.floor(Math.random() * 36).toString(36);
    return prefix + "-" + now.toString(36) + "-" + idCounter.toString(36) + rand;
}

var ID = /^[A-Za-z0-9._:-]{1,128}$/;
function checkId(name, v) {
    if (typeof v !== "string" || !ID.test(v)) {
        throw GenisysError("INVALID_REQUEST", name + " must be 1 to 128 characters of A-Z a-z 0-9 . _ : -");
    }
    return v;
}

// --- HTTP -------------------------------------------------------------------------

// The host part of "host[:port]" or "[v6]:port", in lower case.
function hostOf(authority) {
    var a = authority.toLowerCase();
    if (a.charAt(0) === "[") return a.substring(0, a.indexOf("]") + 1);
    var i = a.indexOf(":");
    return i < 0 ? a : a.substring(0, i);
}

function isLoopbackHost(host) {
    return host === "localhost" || host === "[::1]" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

// allowHttp lets a local test gateway (wrangler dev) be reached over plain
// http, and only on a loopback address, so the token never crosses a network
// in clear text.
function normalizeBaseUrl(url, allowHttp) {
    var m = /^(https?):\/\/([^\/?#@]+)(\/[^?#]*)?$/i.exec(String(url || ""));
    if (!m) throw GenisysError("INVALID_REQUEST", "the gateway address must look like https://host[/path] with no user name, query or fragment");
    if (m[1].toLowerCase() !== "https") {
        if (!allowHttp) throw GenisysError("INVALID_REQUEST", "the gateway address must use https");
        if (!isLoopbackHost(hostOf(m[2]))) {
            throw GenisysError("INVALID_REQUEST", "plain http is allowed only for a test gateway on this computer (localhost, 127.0.0.1 or [::1])");
        }
    }
    return m[1].toLowerCase() + "://" + m[2] + (m[3] || "").replace(/\/+$/, "");
}

// Waits for an asynchronous WinHttpRequest for at most timeoutMs in all, and
// aborts it when that runs out. Each phase's own timeout (SetTimeouts) is the
// same budget, so no phase alone can take longer either; WaitForResponse
// counts whole seconds, so the wait ends at most a second after the budget.
function waitWinHttp(req, timeoutMs) {
    if (!req.WaitForResponse(Math.max(1, Math.ceil(timeoutMs / 1000)))) {
        try { req.Abort(); } catch (e) {}
        throw new Error("the request took longer than " + timeoutMs + " ms and was stopped");
    }
}

// The default transport: WinHttpRequest, sent asynchronously and waited for at
// most timeoutMs in all (waitWinHttp), redirects off so the
// service token never follows a redirect to another host (Cloudflare Access
// answers a token it does not accept with a redirect to its sign-in page).
// transport(method, url, headers, body, timeoutMs) -> { status, body }
function winHttpTransport(method, url, headers, body, timeoutMs) {
    var req = new ActiveXObject("WinHttp.WinHttpRequest.5.1");
    req.Open(method, url, true);
    req.SetAutoLogonPolicy(2);                                // AutoLogonPolicy_Never: no Windows credentials
    // WinHttpRequestOption_EnableRedirects (6) = false. A COM property with an
    // argument can only be set by assignment, which ES3 parsers refuse, so it is
    // written through Function (as lib/doctor.js does).
    (new Function("r", "r.Option(6) = false;"))(req);
    req.SetTimeouts(timeoutMs, timeoutMs, timeoutMs, timeoutMs);
    for (var k in headers) {
        if (hasOwn(headers, k)) req.SetRequestHeader(k, headers[k]);
    }
    if (body === null) req.Send(); else req.Send(body);
    waitWinHttp(req, timeoutMs);
    return { status: req.Status, body: req.ResponseText };
}

// Like winHttpTransport, for a stored file: a 200 or 206 body is written to
// localPath as bytes (ADODB.Stream), any other body is answered as text.
// Answers { status, bytes, contentType, contentRange, body }. WinHTTP holds the
// whole body in memory, so a big file is best fetched in ranges.
function winHttpFileTransport(method, url, headers, timeoutMs, localPath) {
    var req = new ActiveXObject("WinHttp.WinHttpRequest.5.1");
    req.Open(method, url, true);
    req.SetAutoLogonPolicy(2);
    (new Function("r", "r.Option(6) = false;"))(req);
    req.SetTimeouts(timeoutMs, timeoutMs, timeoutMs, timeoutMs);
    for (var k in headers) {
        if (hasOwn(headers, k)) req.SetRequestHeader(k, headers[k]);
    }
    req.Send();
    waitWinHttp(req, timeoutMs);
    function header(name) {
        try { return req.GetResponseHeader(name) || null; } catch (e) { return null; }
    }
    var out = { status: req.Status, bytes: 0, contentType: header("Content-Type"), contentRange: header("Content-Range"), body: "" };
    if (out.status === 200 || out.status === 206) {
        try {
            var s = new ActiveXObject("ADODB.Stream");
            s.Type = 1;                                           // adTypeBinary
            s.Open();
            if (method !== "HEAD") s.Write(req.ResponseBody);
            out.bytes = s.Size;
            s.SaveToFile(localPath, 2);                           // adSaveCreateOverWrite
            s.Close();
        } catch (e) {
            var w = new Error(e.message || e.description || String(e));
            w.localWrite = true;                                  // the fetch worked; saving it did not
            throw w;
        }
    } else {
        out.body = req.ResponseText;
    }
    return out;
}

function defaultSleep(ms) {
    if (typeof sleep === "function") sleep(ms);
    else if (typeof WScript !== "undefined") WScript.Sleep(ms);
}

// --- job history ------------------------------------------------------------------

var REPORT_KINDS = ["location", "sim_changed", "unlock_failed"];
var REPORT_CURSOR = /^[0-9]{1,16}\.[re]_[A-Za-z0-9_-]{16}$/;
// Events the phone sends on its own; the first three were called reports before.
var EVENT_KINDS = ["location", "sim_changed", "unlock_failed", "started", "power", "script", "ggwave", "code"];
// ggwave protocols, for ggwaveSend: three audible, three ultrasound, then three dual-tone and three
// mono-tone ones made for microcontrollers, which the phone plays but does not listen for.
var GGWAVE_PROTOCOLS = ["audible_normal", "audible_fast", "audible_fastest", "ultrasound_normal", "ultrasound_fast",
    "ultrasound_fastest", "dt_normal", "dt_fast", "dt_fastest", "mt_normal", "mt_fast", "mt_fastest"];
var EVENT_SEQ = /^[0-9]{1,16}$/;
var EVENT_WATCH_MIN_MS = 1000;
var EVENT_WATCH_DEFAULT_MS = 5000;

var HISTORY_STATUSES = ["queued", "running", "succeeded", "failed", "expired", "cancelled", "rejected"];

function historyTime(name, v) {
    if (v && typeof v === "object" && typeof v.getTime === "function") v = v.getTime();
    if (typeof v === "number" && isFinite(v) && v >= 0 && Math.floor(v) === v) return String(v);
    if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}(T[0-9:.]+(Z|[+-]\d{2}:\d{2})?)?$/.test(v)) return v;
    throw GenisysError("INVALID_PARAMS", name + " must be epoch milliseconds, a Date or an ISO 8601 time");
}

// The query string of a history request, checked here so a typo fails at once.
function historyQuery(opts) {
    var parts = [];
    function add(k, v) { parts.push(k + "=" + encodeURIComponent(v)); }
    if (typeof opts.status !== "undefined") {
        var list = (opts.status instanceof Array) ? opts.status : [opts.status];
        for (var i = 0; i < list.length; i++) {
            var ok = false;
            for (var j = 0; j < HISTORY_STATUSES.length; j++) if (list[i] === HISTORY_STATUSES[j]) ok = true;
            if (!ok) throw GenisysError("INVALID_PARAMS", "status must be one of " + HISTORY_STATUSES.join(", ") + ": " + list[i]);
        }
        if (list.length) add("status", list.join(","));
    }
    if (typeof opts.method !== "undefined") {
        if (typeof opts.method !== "string" || !hasOwn(METHODS, opts.method)) {
            throw GenisysError("INVALID_PARAMS", "method must be a Genisys method: " + opts.method);
        }
        add("method", opts.method);
    }
    if (typeof opts.correlationId !== "undefined") add("correlationId", checkId("correlationId", opts.correlationId));
    if (typeof opts.since !== "undefined") add("since", historyTime("since", opts.since));
    if (typeof opts.until !== "undefined") add("until", historyTime("until", opts.until));
    if (typeof opts.limit !== "undefined") {
        if (typeof opts.limit !== "number" || Math.floor(opts.limit) !== opts.limit || opts.limit < 1 || opts.limit > 200) {
            throw GenisysError("INVALID_PARAMS", "limit must be a whole number from 1 to 200");
        }
        add("limit", String(opts.limit));
    }
    if (typeof opts.cursor !== "undefined" && opts.cursor !== null) {
        if (typeof opts.cursor !== "string" || !/^[A-Za-z0-9_-]{1,512}$/.test(opts.cursor)) {
            throw GenisysError("INVALID_PARAMS", "cursor must be the nextCursor of the page before");
        }
        add("cursor", opts.cursor);
    }
    return parts.length ? "?" + parts.join("&") : "";
}

// --- client -----------------------------------------------------------------------

// connect(url, serviceToken, options)
//   serviceToken       { clientId, clientSecret }: a Cloudflare Access service
//                      token that the Access policy on the gateway's admin routes allows
//   options.transport  function(method, url, headers, body, timeoutMs) -> {status, body}
//   options.timeoutMs  per HTTP request (default 30000)
//   options.ttlMs      default job lifetime (default 60000, at most 3600000)
//   options.sleep      function(ms); options.now: function() -> epoch ms
//   options.allowHttp  plain http to localhost, 127.x.x.x or [::1] only (a local test gateway)
//   options.fileTransport  function(method, url, headers, timeoutMs, localPath) ->
//                      { status, bytes, contentType, contentRange, body }, for saveStoredFile
//                      (an error with localWrite true when the fetch worked but the file could not be saved)
function connect(url, serviceToken, options) {
    options = options || {};
    var baseUrl = normalizeBaseUrl(url, options.allowHttp === true);
    if (!serviceToken || typeof serviceToken !== "object") {
        throw GenisysError("UNAUTHORIZED", "connect needs a Cloudflare Access service token: { clientId, clientSecret }");
    }
    if (typeof serviceToken.clientId !== "string" || !/^[A-Za-z0-9._-]{1,128}$/.test(serviceToken.clientId)) {
        throw GenisysError("UNAUTHORIZED", "the service token's clientId is missing or malformed");
    }
    if (typeof serviceToken.clientSecret !== "string" || !/^[\x21-\x7e]{32,512}$/.test(serviceToken.clientSecret)) {
        throw GenisysError("UNAUTHORIZED", "the service token's clientSecret must be 32 or more printable characters");
    }
    // closure only: not properties, so they are never serialized with the client
    var clientId = serviceToken.clientId;
    var clientSecret = serviceToken.clientSecret;
    var transport = options.transport || winHttpTransport;
    var fileTransport = options.fileTransport || winHttpFileTransport;
    var httpTimeoutMs = options.timeoutMs || 30000;
    var defaultTtlMs = Math.min(options.ttlMs || DEFAULT_TTL_MS, MAX_TTL_MS);
    var doSleep = options.sleep || defaultSleep;
    var now = options.now || function() { return new Date().getTime(); };

    // Returns the parsed body of a 2xx answer, which is always a JSON object; any
    // other 2xx body throws MALFORMED_RESPONSE. A JSON-RPC error body (a job the
    // gateway refused) becomes the GenisysError of that error; any other refusal
    // becomes a GenisysError with the gateway's code as reason. timeoutMs, when
    // given, caps this request's HTTP timeout (wait() uses it to keep its deadline).
    function request(method, path, body, timeoutMs) {
        var headers = {
            "CF-Access-Client-Id": clientId,
            "CF-Access-Client-Secret": clientSecret,
            "Accept": "application/json"
        };
        var text = null;
        if (body !== null && typeof body !== "undefined") {
            text = toJson(body);
            headers["Content-Type"] = "application/json; charset=utf-8";
        }
        var res;
        try {
            res = transport(method, baseUrl + path, headers, text,
                (typeof timeoutMs === "number") ? Math.max(1, Math.min(timeoutMs, httpTimeoutMs)) : httpTimeoutMs);
        } catch (e) {
            throw GenisysError("UNREACHABLE", "the gateway could not be reached: " + (e.message || e.description || e), { status: 0 });
        }
        var parsed = parseJson(res.body);
        if (res.status >= 200 && res.status < 300) {
            if (!parsed || typeof parsed !== "object" || parsed instanceof Array) {
                throw GenisysError("MALFORMED_RESPONSE", "the gateway answered " + res.status + " without a JSON object", { status: res.status });
            }
            return parsed;
        }
        if (res.status >= 300 && res.status < 400) {
            throw GenisysError("REDIRECTED", "the gateway answered with a redirect, which is not followed; " +
                "Cloudflare Access does this when it does not accept the service token", { status: res.status });
        }
        if (parsed && parsed.jsonrpc === "2.0" && parsed.error) {
            var rpcErr = errorFromResponse(parsed, parsed.id);
            rpcErr.status = res.status;
            throw rpcErr;
        }
        var reason = (parsed && parsed.error && typeof parsed.error.code === "string") ? parsed.error.code : "HTTP_" + res.status;
        if (reason === "HTTP_403" || reason === "HTTP_401") {
            // Not the gateway's JSON: Cloudflare Access turned the request away.
            throw GenisysError("UNAUTHORIZED", "Cloudflare Access refused the service token (" + res.status + ")", { status: res.status });
        }
        var message = (parsed && parsed.error && parsed.error.message) || ("the gateway answered " + res.status);
        throw GenisysError(reason, String(message), { status: res.status });
    }

    function devicePath(deviceId) {
        return "/v1/devices/" + checkId("deviceId", deviceId);
    }

    var gw = {};

    gw.baseUrl = baseUrl;

    // [{ deviceId, deviceName, owner, createdAt, lastSeenAt, revokedAt }, ...]
    // A phone enrolls itself in the WelsonJS Genisys app by signing in with
    // Cloudflare Access; owner is the email it signed in with.
    gw.listDevices = function(httpTimeoutMs) {
        var r = request("GET", "/v1/devices", null, httpTimeoutMs);
        return (r && r.devices) || [];
    };

    // Revokes the device's token at once; its waiting jobs are answered UNAUTHORIZED.
    gw.revokeDevice = function(deviceId) {
        var r = request("DELETE", devicePath(deviceId), null);
        return (r && r.device) || null;
    };

    // Builds a job (JSON-RPC request) without sending it.
    gw.buildJob = function(deviceId, method, params, opts) {
        opts = opts || {};
        checkId("deviceId", deviceId);
        if (typeof method !== "string" || !hasOwn(METHODS, method)) {
            throw GenisysError("METHOD_NOT_FOUND", "not an allowed Genisys method: " + method);
        }
        var p = {};
        if (params) {
            for (var k in params) {
                if (!hasOwn(params, k)) continue;
                if (k === "_meta") throw GenisysError("INVALID_PARAMS", "_meta is set by the client");
                if (typeof params[k] !== "undefined") p[k] = params[k];
            }
        }
        var createdAt = now();
        var ttlMs = Math.min(Math.max(opts.ttlMs || defaultTtlMs, 1000), MAX_TTL_MS);
        var id = checkId("id", opts.id || newId("job", createdAt));
        var meta = {
            protocol: PROTOCOL,
            deviceId: deviceId,
            correlationId: checkId("correlationId", opts.correlationId || id),
            createdAt: createdAt,
            expiresAt: createdAt + ttlMs
        };
        if (typeof opts.idempotencyKey !== "undefined") meta.idempotencyKey = checkId("idempotencyKey", opts.idempotencyKey);
        p._meta = meta;
        return { jsonrpc: "2.0", id: id, method: method, params: p };
    };

    // Sends a job and returns { id, deviceId, correlationId, expiresAt } at once.
    // When the answer is lost (UNREACHABLE, a timeout, a 5xx), the gateway may
    // still have queued the job, so the error carries its handle (err.handle,
    // err.jobId): check it with status(), or send it again with opts.id set to
    // the same id. The gateway runs a job id once, so a resend never runs twice.
    gw.submit = function(deviceId, method, params, opts) {
        var job = gw.buildJob(deviceId, method, params, opts);
        if (toJson(job).length > MAX_REQUEST_BYTES) {
            throw GenisysError("PAYLOAD_TOO_LARGE", "the job is larger than 64 KiB");
        }
        var handle = {
            id: job.id,
            deviceId: deviceId,
            correlationId: job.params._meta.correlationId,
            expiresAt: job.params._meta.expiresAt
        };
        var r;
        try {
            r = request("POST", "/v1/jobs", job, opts && opts.httpTimeoutMs);
        } catch (e) {
            // No answer, a 5xx, or a 2xx whose body could not be read: the job may be queued.
            if (e && (e.status === 0 || e.status >= 500 || e.reason === "MALFORMED_RESPONSE")) {
                e.jobId = job.id;
                e.handle = handle;
                e.message += " (the job may have been queued: check job " + job.id + " before sending it again)";
            }
            throw e;
        }
        if (typeof r.correlationId === "string") handle.correlationId = r.correlationId;
        return handle;
    };

    // { status: "queued"|"running"|"done"|"unknown", response?, ... } as the gateway has it.
    gw.status = function(deviceId, jobId, httpTimeoutMs) {
        return request("GET", devicePath(deviceId) + "/jobs/" + checkId("jobId", jobId), null, httpTimeoutMs);
    };

    // Cancels a job the device has not taken yet. Returns the gateway's answer, an
    // object whose status is "done" (with response: the CANCELLED error, or the
    // job's own response when it had already finished), "running" when it is too
    // late (the device took it and it finishes), or "cancelling" when the queue has
    // not delivered it yet (it will not run, and wait() then returns CANCELLED).
    gw.cancel = function(deviceId, jobId, httpTimeoutMs) {
        return request("POST", devicePath(deviceId) + "/jobs/" + checkId("jobId", jobId) + "/cancel", {}, httpTimeoutMs);
    };

    // Past jobs from the gateway's job history (D1), newest first:
    //   { jobs: [{ id, deviceId, method, correlationId, idempotencyKey, status,
    //              error: { code, reason } or null, attempts, createdAt, expiresAt,
    //              submittedAt, startedAt, finishedAt, durationMs, updatedAt }],
    //     nextCursor: string, or null on the last page }
    // opts (all optional): deviceId; status, one of HISTORY_STATUSES or an array of
    // them; method; correlationId; since and until (epoch ms, a Date or an ISO 8601
    // string, on submittedAt); limit 1..200 (50); cursor, the nextCursor of the page
    // before. The history has no parameters, results or error messages. A gateway
    // without a history database answers NOT_CONFIGURED.
    gw.history = function(opts) {
        opts = opts || {};
        var path = "/v1/jobs";
        if (typeof opts.deviceId !== "undefined") path = devicePath(opts.deviceId) + "/jobs";
        return request("GET", path + historyQuery(opts), null, opts && opts.httpTimeoutMs);
    };

    // --- files that phones downloaded into the gateway's R2 bucket --------------------
    // device.downloadFile with no path, device.takePhoto, device.recordAudio, device.recordVideo, device.takeScreenshot and
    // device.recordScreen store a file at the gateway;
    // these read it back.
    // The gateway keeps a file for 7 days (FILE_RETENTION_DAYS) and serves it only behind
    // Cloudflare Access, so the same service token is needed; the bucket is never public.

    function filePath(deviceId, fileId) {
        if (typeof fileId !== "string" || !FILE_ID.test(fileId)) {
            throw GenisysError("INVALID_PARAMS", "fileId must be the fileId that downloadFile answered (f_...)");
        }
        return devicePath(deviceId) + "/files/" + fileId;
    }

    // { files: [{ fileId, deviceId, jobId, name, size, contentType, uploadedAt, expiresAt,
    //   downloadUrl }], cursor: string or null }. opts: limit 1..1000 (100), cursor.
    gw.listStoredFiles = function(deviceId, opts) {
        opts = opts || {};
        var q = [];
        if (typeof opts.limit !== "undefined") {
            if (typeof opts.limit !== "number" || opts.limit < 1 || opts.limit > 1000 || Math.floor(opts.limit) !== opts.limit) {
                throw GenisysError("INVALID_PARAMS", "limit must be an integer from 1 to 1000");
            }
            q.push("limit=" + opts.limit);
        }
        if (typeof opts.cursor !== "undefined" && opts.cursor !== null) {
            if (typeof opts.cursor !== "string" || opts.cursor.length < 1 || opts.cursor.length > 1024) {
                throw GenisysError("INVALID_PARAMS", "cursor must be the cursor of the page before");
            }
            q.push("cursor=" + encodeURIComponent(opts.cursor));
        }
        return request("GET", devicePath(deviceId) + "/files" + (q.length ? "?" + q.join("&") : ""), null, opts.httpTimeoutMs);
    };

    // Deletes a stored file at once: { deleted: true }.
    gw.deleteStoredFile = function(deviceId, fileId) {
        return request("DELETE", filePath(deviceId, fileId), null);
    };

    // Saves a stored file, or a part of it, to localPath on this computer.
    // opts: offset and length (bytes; a Range request, like device.downloadFile's),
    // timeoutMs (default 600000). Returns { bytes, partial, offset, totalBytes,
    // contentType }; totalBytes is the whole file's size. Throws NOT_FOUND for a
    // file that is gone (deleted or past its 7 days), RANGE_NOT_SATISFIABLE for an
    // offset past the end.
    gw.saveStoredFile = function(deviceId, fileId, localPath, opts) {
        opts = opts || {};
        var path = filePath(deviceId, fileId);
        if (typeof localPath !== "string" || localPath.length === 0) {
            throw GenisysError("INVALID_PARAMS", "localPath must name a file on this computer");
        }
        var headers = { "CF-Access-Client-Id": clientId, "CF-Access-Client-Secret": clientSecret };
        var offset = 0;
        var ranged = typeof opts.offset !== "undefined" || typeof opts.length !== "undefined";
        if (ranged) {
            offset = (typeof opts.offset === "undefined") ? 0 : opts.offset;
            if (typeof offset !== "number" || offset < 0 || Math.floor(offset) !== offset) {
                throw GenisysError("INVALID_PARAMS", "offset must be a whole number of bytes, 0 or more");
            }
            var range = "bytes=" + offset + "-";
            if (typeof opts.length !== "undefined") {
                if (typeof opts.length !== "number" || opts.length < 1 || Math.floor(opts.length) !== opts.length) {
                    throw GenisysError("INVALID_PARAMS", "length must be a whole number of bytes, 1 or more");
                }
                range += (offset + opts.length - 1);
            }
            headers["Range"] = range;
        }
        var t = (typeof opts.timeoutMs === "number") ? opts.timeoutMs : 600000;
        var res;
        try {
            res = fileTransport("GET", baseUrl + path, headers, t, localPath);
        } catch (e) {
            if (e && e.localWrite) {
                throw GenisysError("WRITE_FAILED", "the file was fetched but could not be saved to " + localPath + ": " + (e.message || e.description || e));
            }
            throw GenisysError("UNREACHABLE", "the file could not be fetched: " + (e.message || e.description || e), { status: 0 });
        }
        if (res.status === 200 || res.status === 206) {
            var out = { bytes: res.bytes, partial: res.status === 206, offset: 0, totalBytes: res.bytes,
                contentType: res.contentType || null };
            var m = res.status === 206 && /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.contentRange || "");
            if (m) {
                out.offset = Number(m[1]);
                out.totalBytes = Number(m[3]);
            }
            return out;
        }
        if (res.status >= 300 && res.status < 400) {
            throw GenisysError("REDIRECTED", "Cloudflare Access did not accept the service token", { status: res.status });
        }
        if (res.status === 401 || res.status === 403) {
            throw GenisysError("UNAUTHORIZED", "Cloudflare Access or the gateway refused the service token (" + res.status + ")", { status: res.status });
        }
        if (res.status === 416) {
            throw GenisysError("RANGE_NOT_SATISFIABLE", "offset " + offset + " is past the end of the file", { status: 416 });
        }
        var parsed = parseJson(res.body);
        var reason = (parsed && parsed.error && typeof parsed.error.code === "string") ? parsed.error.code : "HTTP_" + res.status;
        var message = (parsed && parsed.error && parsed.error.message) || ("the gateway answered " + res.status);
        throw GenisysError(reason, String(message), { status: res.status });
    };

    // --- events the phone sends on its own ---------------------------------------------
    // The phone sends these without a job: where it is (location, at an interval, on low
    // battery, in lost mode, or when asked), SIM changes (sim_changed), failed unlocks
    // (unlock_failed), a restart or an app update (started), the charger plugged in or out
    // (power), and events a script on the phone sends with android.sendEvent (script). The
    // gateway receives and keeps them as long as the job history. Each event is
    //   { seq, id, deviceId, kind, at, receivedAt, data }
    // with data: location { reason, fix, batteryPercent, charging }; sim_changed { previous,
    // current, fix, ... }; unlock_failed { failedAttempts, fix, ... }; started { reason: boot |
    // app_updated, fix, ... }; power { source: ac | usb | wireless | dock | none,
    // batteryPercent, charging }; script { name, value }. seq only grows.

    function eventQuery(opts, parts) {
        function add(k, v) { parts.push(k + "=" + encodeURIComponent(v)); }
        if (typeof opts.kind !== "undefined") {
            var list = (opts.kind instanceof Array) ? opts.kind : [opts.kind];
            for (var i = 0; i < list.length; i++) {
                var ok = false;
                for (var j = 0; j < EVENT_KINDS.length; j++) if (list[i] === EVENT_KINDS[j]) ok = true;
                if (!ok) throw GenisysError("INVALID_PARAMS", "kind must be one of " + EVENT_KINDS.join(", ") + ": " + list[i]);
            }
            if (list.length) add("kind", list.join(","));
        }
        if (typeof opts.since !== "undefined") add("since", historyTime("since", opts.since));
        if (typeof opts.until !== "undefined") add("until", historyTime("until", opts.until));
        if (typeof opts.limit !== "undefined") {
            if (typeof opts.limit !== "number" || Math.floor(opts.limit) !== opts.limit || opts.limit < 1 || opts.limit > 200) {
                throw GenisysError("INVALID_PARAMS", "limit must be a whole number from 1 to 200");
            }
            add("limit", String(opts.limit));
        }
        var hasAfter = typeof opts.after !== "undefined" && opts.after !== null;
        var hasCursor = typeof opts.cursor !== "undefined" && opts.cursor !== null;
        if (hasAfter && hasCursor) throw GenisysError("INVALID_PARAMS", "after and cursor cannot be used together");
        if (hasAfter) {
            if (!EVENT_SEQ.test(String(opts.after)) || (typeof opts.after !== "number" && typeof opts.after !== "string")) {
                throw GenisysError("INVALID_PARAMS", "after must be an event's seq number");
            }
            add("after", String(opts.after));
        }
        if (hasCursor) {
            if (typeof opts.cursor !== "string" || !EVENT_SEQ.test(opts.cursor)) {
                throw GenisysError("INVALID_PARAMS", "cursor must be the nextCursor of the page before");
            }
            add("cursor", opts.cursor);
        }
        return parts;
    }

    // Lists events. deviceId: one phone, or null for every phone. Newest first by page:
    //   { events, after: newest seq, nextCursor }
    // or, with opts.after (a seq), the events after it, oldest first:
    //   { events, after: last seq listed (or the one given), more }
    // opts: kind (one or a list of EVENT_KINDS), since, until, limit 1..200 (50), cursor or after.
    gw.listEvents = function(deviceId, opts) {
        opts = opts || {};
        var path = (deviceId === null || typeof deviceId === "undefined") ? "/v1/devices/events" : devicePath(deviceId) + "/events";
        var parts = eventQuery(opts, []);
        return request("GET", path + (parts.length ? "?" + parts.join("&") : ""), null, opts.httpTimeoutMs);
    };

    // One look for new events, oldest first. opts: deviceId (null: every phone), kind, after.
    // Without after it starts from now: it answers no events, only the newest seq to pass as
    // after next time. With after it answers all events since, in as many pages as it takes
    // (at most opts.maxEvents, 1000 by default): { events, after }.
    gw.pollEvents = function(opts) {
        opts = opts || {};
        var deviceId = (typeof opts.deviceId === "undefined") ? null : opts.deviceId;
        var base = {};
        if (typeof opts.kind !== "undefined") base.kind = opts.kind;
        if (typeof opts.after === "undefined" || opts.after === null) {
            var newest = gw.listEvents(deviceId, { limit: 1, httpTimeoutMs: opts.httpTimeoutMs });
            return { events: [], after: (newest && typeof newest.after === "number") ? newest.after : 0 };
        }
        var max = (typeof opts.maxEvents === "number" && opts.maxEvents >= 1) ? Math.floor(opts.maxEvents) : 1000;
        var out = [];
        var after = opts.after;
        for (;;) {
            var page = gw.listEvents(deviceId, { kind: base.kind, after: after, limit: Math.min(200, max - out.length), httpTimeoutMs: opts.httpTimeoutMs });
            if (!page || !(page.events instanceof Array) || typeof page.after !== "number") {
                throw GenisysError("MALFORMED_RESPONSE", "the gateway sent an unexpected list of events");
            }
            for (var i = 0; i < page.events.length; i++) out.push(page.events[i]);
            after = page.after;
            if (!page.more || out.length >= max || !page.events.length) break;
        }
        return { events: out, after: after };
    };

    // Follows new events: calls handler(event) for each, oldest first, looking every
    // opts.intervalMs (5000; at least 1000). Stops when handler returns false, at opts.deadline
    // (epoch ms) or opts.timeoutMs from now, or after opts.maxEvents. opts: deviceId, kind,
    // after (start after this seq; by default, from now). Returns { after, count } so a later
    // call can go on from there. WelsonJS waits here; the gateway does not push events.
    gw.watchEvents = function(handler, opts) {
        opts = opts || {};
        if (typeof handler !== "function") throw GenisysError("INVALID_PARAMS", "handler must be a function");
        var interval = (typeof opts.intervalMs === "number") ? Math.max(EVENT_WATCH_MIN_MS, opts.intervalMs) : EVENT_WATCH_DEFAULT_MS;
        var deadline = (typeof opts.deadline === "number") ? opts.deadline
            : (typeof opts.timeoutMs === "number") ? now() + opts.timeoutMs : null;
        var max = (typeof opts.maxEvents === "number" && opts.maxEvents >= 1) ? Math.floor(opts.maxEvents) : null;
        var poll = { deviceId: opts.deviceId, kind: opts.kind, after: opts.after };
        var count = 0;
        // each request is held to the time left, so a slow gateway cannot keep it past the deadline
        // The poll made at the deadline still gets WATCH_LAST_POLL_MS, so it can answer.
        function timeLeft() {
            if (deadline === null) return undefined;
            return Math.max(WATCH_LAST_POLL_MS, deadline - now());
        }
        if (typeof poll.after === "undefined" || poll.after === null) {
            poll.after = gw.pollEvents({ deviceId: poll.deviceId, kind: poll.kind, httpTimeoutMs: timeLeft() }).after;
        }
        for (;;) {
            var got = gw.pollEvents({ deviceId: poll.deviceId, kind: poll.kind, after: poll.after,
                maxEvents: max === null ? 1000 : max - count, httpTimeoutMs: timeLeft() });
            for (var i = 0; i < got.events.length; i++) {
                poll.after = got.events[i].seq;
                count++;
                if (handler(got.events[i]) === false || (max !== null && count >= max)) return { after: poll.after, count: count };
            }
            poll.after = got.after;
            if (deadline === null) {
                doSleep(interval);
            } else {
                // the last wait is shortened to end at the deadline, where it polls once more
                var left = deadline - now();
                if (left <= 0) return { after: poll.after, count: count };
                doSleep(Math.min(interval, left));
            }
        }
    };

    // --- reports of earlier versions -----------------------------------------------------
    // The same location, sim_changed and unlock_failed events, in the shape of earlier
    // versions (GET /v1/devices/:id/reports). New code uses gw.listEvents.
    // While location reports are on (phone.setLocationReport), the phone sends where it is
    // at its interval and once more when its battery runs low, and reports a SIM card change
    // and a failed screen unlock with where it was. The gateway keeps them as long as the
    // job history (HISTORY_RETENTION_DAYS, 90 days by default).
    //   { reports: [{ id, deviceId, kind, at, receivedAt, data }], nextCursor }, newest first.
    // kind "location": data { reason: interval|battery_low|lost_mode|request, fix, batteryPercent,
    // charging }; "sim_changed": { previous, current, fix, ... }; "unlock_failed":
    // { failedAttempts, fix, ... }. fix is { latitude, longitude, accuracyM, provider, fixAt } or null.
    // opts: kind (one or a list of REPORT_KINDS), since, until, limit 1..200 (50), cursor.
    gw.listReports = function(deviceId, opts) {
        opts = opts || {};
        var parts = [];
        function add(k, v) { parts.push(k + "=" + encodeURIComponent(v)); }
        if (typeof opts.kind !== "undefined") {
            var list = (opts.kind instanceof Array) ? opts.kind : [opts.kind];
            for (var i = 0; i < list.length; i++) {
                var ok = false;
                for (var j = 0; j < REPORT_KINDS.length; j++) if (list[i] === REPORT_KINDS[j]) ok = true;
                if (!ok) throw GenisysError("INVALID_PARAMS", "kind must be one of " + REPORT_KINDS.join(", ") + ": " + list[i]);
            }
            if (list.length) add("kind", list.join(","));
        }
        if (typeof opts.since !== "undefined") add("since", historyTime("since", opts.since));
        if (typeof opts.until !== "undefined") add("until", historyTime("until", opts.until));
        if (typeof opts.limit !== "undefined") {
            if (typeof opts.limit !== "number" || Math.floor(opts.limit) !== opts.limit || opts.limit < 1 || opts.limit > 200) {
                throw GenisysError("INVALID_PARAMS", "limit must be a whole number from 1 to 200");
            }
            add("limit", String(opts.limit));
        }
        if (typeof opts.cursor !== "undefined" && opts.cursor !== null) {
            if (typeof opts.cursor !== "string" || !REPORT_CURSOR.test(opts.cursor)) {
                throw GenisysError("INVALID_PARAMS", "cursor must be the nextCursor of the page before");
            }
            add("cursor", opts.cursor);
        }
        return request("GET", devicePath(deviceId) + "/reports" + (parts.length ? "?" + parts.join("&") : ""), null, opts.httpTimeoutMs);
    };

    function timeoutError(handle, lastStatus) {
        return GenisysError("TIMEOUT", "no result for job " + handle.id + " before the deadline (last state: " + lastStatus + ")",
            { jobId: handle.id, code: null });
    }

    // Waits for the job's JSON-RPC response. "unknown" right after submit means
    // the queue has not delivered it to the inbox yet, so it is waited on too.
    // Gives up at opts.deadline (epoch ms), else opts.timeoutMs from now, else
    // shortly after the job's expiresAt (the gateway answers EXPIRED by then).
    // Each status request is held to the time left, so the deadline holds even
    // when the gateway is slow. A TIMEOUT here leaves the job as it is. A status
    // request that fails on the way (the gateway unreachable, a 5xx, 429) is
    // tried again until the deadline, so the job is not left behind unawares; any
    // other error carries the job's id.
    function transient(e) {
        return e && (e.reason === "UNREACHABLE" || e.status === 429 || e.status >= 500);
    }
    gw.wait = function(handle, opts) {
        opts = opts || {};
        var deadline = (typeof opts.deadline === "number") ? opts.deadline
            : (typeof opts.timeoutMs === "number") ? now() + opts.timeoutMs : handle.expiresAt + WAIT_GRACE_MS;
        var interval = opts.pollMs || 250;
        var maxInterval = opts.maxPollMs || 2000;
        var last = "not asked";
        for (;;) {
            var left = deadline - now();
            if (left <= 0) throw timeoutError(handle, last);
            var s;
            try {
                s = gw.status(handle.deviceId, handle.id, left);
            } catch (e) {
                if (transient(e)) {
                    left = deadline - now();
                    if (left <= 0) throw timeoutError(handle, last);
                    doSleep(Math.min(interval, left));
                    interval = Math.min(interval * 2, maxInterval);
                    continue;
                }
                if (e && typeof e === "object" && e.jobId == null) e.jobId = handle.id;
                throw e;
            }
            last = s.status;
            if (s.status === "done" && s.response) return s.response;
            left = deadline - now();
            if (left <= 0) throw timeoutError(handle, last);
            doSleep(Math.min(interval, left));
            interval = Math.min(interval * 2, maxInterval);
        }
    };

    function resultOf(response, jobId, opts) {
        if (response.error) throw errorFromResponse(response, jobId);
        var result = response.result;
        if (result && typeof result === "object" && !opts.meta && hasOwn(result, "_meta")) {
            var copy = {};
            for (var k in result) if (hasOwn(result, k) && k !== "_meta") copy[k] = result[k];
            return copy;
        }
        return result;
    }

    // After a TIMEOUT in call(): cancel the job so it does not run later. Returns
    // the job's own response when it finished after all; otherwise sets
    // err.cancelStatus and says in the message whether the job may still run.
    var CANCEL_TIMEOUT_MS = 5000;
    function cancelAfterTimeout(handle, err) {
        var c;
        try {
            c = gw.cancel(handle.deviceId, handle.id, CANCEL_TIMEOUT_MS);
        } catch (e) {
            err.cancelStatus = "failed";
            err.message += "; cancelling it failed (" + (e.reason || "") + "), so it may still run on the phone";
            return null;
        }
        if (c.status === "done" && c.response) {
            var data = c.response.error && c.response.error.data;
            if (!(data && data.reason === "CANCELLED")) return c.response;   // it finished just now
            err.cancelStatus = "cancelled";
            err.message += "; it was cancelled before the phone ran it";
        } else if (c.status === "cancelling") {
            err.cancelStatus = "cancelled";
            err.message += "; it was cancelled before the phone ran it";
        } else if (c.status === "running") {
            err.cancelStatus = "running";
            err.message += "; the phone had already started it, so it may still finish";
        } else {
            err.cancelStatus = String(c.status);
            err.message += "; the gateway does not know the job (" + c.status + ")";
        }
        return null;
    }

    // Sends a job and waits for it. Returns result (without _meta when opts.meta
    // is not true); throws a GenisysError when the job failed.
    // opts.timeoutMs bounds the whole call, sending included. When it runs out the
    // job is cancelled (unless opts.cancelOnTimeout is false); the cancel request gets
    // up to CANCEL_TIMEOUT_MS of its own after the deadline, since stopping the job on
    // the phone matters more than returning a few seconds sooner. The TIMEOUT
    // error's cancelStatus says whether it was stopped in time ("cancelled") or
    // may still finish on the phone ("running", "failed").
    gw.call = function(deviceId, method, params, opts) {
        opts = opts || {};
        var w = {};
        for (var k in opts) if (hasOwn(opts, k)) w[k] = opts[k];
        if (typeof opts.timeoutMs === "number" && typeof opts.deadline !== "number") {
            w.deadline = now() + opts.timeoutMs;
        }
        if (typeof w.deadline === "number") {
            var left = w.deadline - now();
            if (left <= 0) throw GenisysError("TIMEOUT", "no time left to send the job", { code: null });
            w.httpTimeoutMs = left;
            // the job need not outlive the call: let the gateway expire it too
            if (!opts.ttlMs) w.ttlMs = Math.max(left, 1000);
        }
        var handle;
        try {
            handle = gw.submit(deviceId, method, params, w);
        } catch (e) {
            // The answer was lost (no answer, or a 5xx), so the job may be queued and
            // run after this call has failed: cancel it, as after a timeout.
            if (!(e && e.handle) || opts.cancelOnTimeout === false) throw e;
            var late = cancelAfterTimeout(e.handle, e);
            if (late) return resultOf(late, e.handle.id, opts);
            throw e;
        }
        var response;
        try {
            response = gw.wait(handle, w);
        } catch (e) {
            if (!(e && e.reason === "TIMEOUT" && e.jobId === handle.id) || opts.cancelOnTimeout === false) throw e;
            response = cancelAfterTimeout(handle, e);
            if (!response) throw e;
        }
        return resultOf(response, handle.id, opts);
    };

    // The device API with friendly names, bound to one device.
    gw.device = function(deviceId) {
        checkId("deviceId", deviceId);
        return createDevice(gw, deviceId);
    };

    return gw;
}

function createDevice(gw, deviceId) {
    function call(method, params, opts) {
        return gw.call(deviceId, method, params, opts);
    }
    var d = {};
    d.deviceId = deviceId;
    d.call = call;

    d.ping = function(opts) { return call("device.ping", {}, opts); };
    d.getCurrentWindow = function(opts) { return call("ui.getCurrentWindow", {}, opts); };

    // options: maxDepth (25), maxNodes (500), includeText (true), visibleOnly (true)
    d.getUiTree = function(options, opts) {
        options = options || {};
        return call("ui.getTree", {
            maxDepth: options.maxDepth, maxNodes: options.maxNodes,
            includeText: options.includeText, visibleOnly: options.visibleOnly
        }, opts);
    };

    // query: { id, text, textContains, desc, descContains, hint, className, packageName,
    //          clickable, enabled, checked, focused, scrollable, editable, selected, path, index }
    //        or a string, which means { text: "..." }. Returns the matching nodes (at most limit).
    d.findNodes = function(query, options, opts) {
        options = options || {};
        var r = call("ui.findNodes", { query: query, limit: options.limit, includeText: options.includeText }, opts);
        return (r && r.nodes) || [];
    };

    // The first matching node, or null.
    d.findNode = function(query, options, opts) {
        options = options || {};
        var nodes = d.findNodes(query, { limit: 1, includeText: options.includeText }, opts);
        return nodes.length > 0 ? nodes[0] : null;
    };

    d.click = function(query, opts) { return call("ui.click", { query: query }, opts); };
    d.longClick = function(query, opts) { return call("ui.longClick", { query: query }, opts); };
    d.focus = function(query, opts) { return call("ui.focus", { query: query }, opts); };
    d.setText = function(query, text, opts) { return call("ui.setText", { query: query, text: String(text) }, opts); };

    // direction: forward (default), backward, up, down, left, right
    d.scroll = function(query, direction, opts) { return call("ui.scroll", { query: query, direction: direction }, opts); };

    // Waits on the device up to timeoutMs (0..30000, default 5000) for the query to
    // appear, or to go away with options.gone. Throws TIMEOUT when it does not.
    d.waitFor = function(query, timeoutMs, options, opts) {
        options = options || {};
        opts = opts || {};
        var t = (typeof timeoutMs === "number") ? timeoutMs : 5000;
        if (!opts.ttlMs) {
            var o = {};
            for (var k in opts) if (hasOwn(opts, k)) o[k] = opts[k];
            o.ttlMs = Math.max(DEFAULT_TTL_MS, t + 30000);  // leave time for the queue around the wait
            opts = o;
        }
        return call("ui.waitFor", { query: query, timeoutMs: t, gone: options.gone === true ? true : undefined }, opts);
    };

    // action: back, home, recents, notifications, quickSettings
    d.globalAction = function(action, opts) { return call("ui.globalAction", { action: action }, opts); };
    d.back = function(opts) { return d.globalAction("back", opts); };
    d.home = function(opts) { return d.globalAction("home", opts); };

    // Tap the screen with an accessibility gesture: tap(x, y[, options]) at a point in screen
    // pixels, or tap(query[, options]) in the middle of a node's visible bounds. options.holdMs
    // 1..5000 (default 50; 500 or more is a long press). Returns { performed: "tap" or "press", x, y, holdMs, path }.
    // Throws INVALID_PARAMS, before anything is sent, when there is neither a query nor both x and y.
    // Throws NOT_AVAILABLE when the accessibility service may not perform gestures yet (turn it off
    // and on again in the phone's accessibility settings after updating the app).
    d.tap = function(target, y, options, opts) {
        var p;
        if (typeof target === "number") {
            if (typeof y !== "number") throw GenisysError("INVALID_PARAMS", "tap(x, y) needs both x and y as numbers");
            p = { x: target, y: y };
        } else {
            if (!(typeof target === "string" && target.length > 0) && !(target !== null && typeof target === "object")) {
                throw GenisysError("INVALID_PARAMS", "tap needs a query, or x and y");
            }
            p = { query: target };
            opts = options;
            options = y;
        }
        options = options || {};
        if (typeof options.holdMs === "number") p.holdMs = options.holdMs;
        return call("ui.tap", p, opts);
    };

    // Swipe the screen with an accessibility gesture. swipe(direction[, options]) moves the finger
    // up, down, left or right across the screen, or across options.query's node; or
    // swipe({ x1, y1, x2, y2 }[, options]) between two points. options.durationMs 50..5000
    // (default 300). Returns { performed: "swipe", from: [x, y], to: [x, y], durationMs, direction }.
    d.swipe = function(target, options, opts) {
        options = options || {};
        var p;
        if (typeof target === "string") {
            p = { direction: target };
            if (options.query !== undefined && options.query !== null) p.query = options.query;
        } else {
            target = target || {};
            p = { x1: target.x1, y1: target.y1, x2: target.x2, y2: target.y2 };
            if (typeof p.x1 !== "number" || typeof p.y1 !== "number" || typeof p.x2 !== "number" || typeof p.y2 !== "number") {
                throw GenisysError("INVALID_PARAMS", "swipe needs a direction, or all of x1, y1, x2 and y2");
            }
            if (options.query !== undefined && options.query !== null) {
                throw GenisysError("INVALID_PARAMS", "a query goes with a direction, not with x1, y1, x2 and y2");
            }
        }
        if (typeof options.durationMs === "number") p.durationMs = options.durationMs;
        return call("ui.swipe", p, opts);
    };

    // The text that the current screen shows, top to bottom: { window, count, lines, text,
    // passwordFields, truncated }. options: maxLines 1..2000 (default 300), includeDesc (default
    // true; content descriptions where a node has no text). Password fields are counted, never read.
    d.readScreen = function(options, opts) {
        return call("ui.readScreen", pick(options, ["maxLines", "includeDesc"]), opts);
    };

    // Accessibility events after sinceSeq (types, packages, classes and times; never text).
    d.getEvents = function(sinceSeq, limit, opts) {
        return call("ui.getEvents", { sinceSeq: sinceSeq, limit: limit }, opts);
    };

    // Wait on the phone is timeoutMs; keep the job alive past it, as waitFor does.
    function withWait(opts, waitMs) {
        opts = opts || {};
        if (opts.ttlMs) return opts;
        var o = {};
        for (var k in opts) if (hasOwn(opts, k)) o[k] = opts[k];
        o.ttlMs = Math.max(DEFAULT_TTL_MS, waitMs + 30000);
        return o;
    }

    // The phone's location: { latitude, longitude, accuracyMeters, altitudeMeters, provider,
    // time, ageMs, precise }. options: accuracy "precise" (default) or "approximate",
    // maxAgeMs (0..3600000, default 60000): a fix this old is reused; timeoutMs (1000..30000,
    // default 10000). Throws PERMISSION_DENIED until location is allowed on the phone, and
    // NOT_AVAILABLE when location is off or no fix comes.
    d.getLocation = function(options, opts) {
        options = options || {};
        var t = (typeof options.timeoutMs === "number") ? options.timeoutMs : 10000;
        return call("device.getLocation", {
            accuracy: options.accuracy, maxAgeMs: options.maxAgeMs, timeoutMs: options.timeoutMs
        }, withWait(opts, t));
    };

    // The phone's sensors: [{ type, name, vendor }] (types from SENSOR_TYPES).
    d.listSensors = function(opts) {
        var r = call("device.listSensors", {}, opts);
        return (r && r.sensors) || [];
    };

    // One reading: { type, name, values, accuracy, time }. timeoutMs 100..10000 (default 2000).
    // Throws NOT_AVAILABLE when the phone has no such sensor, TIMEOUT when it gives no reading.
    d.readSensor = function(type, timeoutMs, opts) {
        var t = (typeof timeoutMs === "number") ? timeoutMs : 2000;
        return call("device.readSensor", { type: type, timeoutMs: timeoutMs }, withWait(opts, t));
    };

    // The phone's connection: { local, public, publicError }. local is what Android reports
    // (connected, transports such as "wifi" or "cellular", metered, validated, vpn, roaming,
    // interfaceName, localAddresses, dnsServers, downstreamKbps, upstreamKbps, operatorName).
    // public is how the gateway sees the phone's own connection (ip, ipVersion, country,
    // isEUCountry, continent, region, regionCode, city, postalCode, latitude, longitude,
    // timezone, asn, asOrganization, colo, httpProtocol, tlsVersion, tlsCipher, clientTcpRtt,
    // checkedAt); the place is Cloudflare's estimate from the IP address. public is null, with
    // publicError, when the phone could not ask the gateway; options.includePublic false skips it.
    d.getNetworkInfo = function(options, opts) {
        options = options || {};
        return call("device.getNetworkInfo", { includePublic: options.includePublic }, opts);
    };

    // Nearby Bluetooth devices of every kind: classic discovery and a Bluetooth LE scan at the
    // same time. options: durationMs 2000..30000 (default 10000), classic, ble (both default
    // true; not both false), maxDevices 1..200 (default 100), includePaired (default false).
    // Returns { durationMs, classic, ble, count, types, truncated, devices }, strongest first;
    // each device has address, name, type ("classic", "le", "dual" or "unknown"), seenBy, rssi,
    // paired, deviceClass, lastSeenAt and le (connectable, txPower, advertiseFlags, legacy,
    // serviceUuids, manufacturerData, serviceData). Throws PERMISSION_DENIED until "/allow
    // bluetooth" and precise location are allowed on the phone, NOT_AVAILABLE while Bluetooth
    // or location is off there. It never pairs or connects.
    d.scanBluetooth = function(options, opts) {
        options = options || {};
        var t = (typeof options.durationMs === "number") ? options.durationMs : 10000;
        if (options.classic === false && options.ble === false) {
            throw GenisysError("INVALID_PARAMS", "classic and ble cannot both be false: nothing would be scanned");
        }
        return call("device.scanBluetooth",
            pick(options, ["durationMs", "classic", "ble", "maxDevices", "includePaired"]), withWait(opts, t));
    };

    // Nearby Wi-Fi access points on every band (2.4, 5, 6 and 60 GHz). The phone asks Android
    // for a new scan and waits up to options.timeoutMs (2000..30000, default 10000);
    // maxNetworks 1..200 (default 100); includeHidden (default true). Returns { wifiEnabled,
    // scanAlwaysAvailable, fresh, throttled, durationMs, count, bands, truncated, networks },
    // strongest first; each network has ssid, hidden, bssid, rssi, frequencyMhz, band, channel,
    // channelWidth, security, securityModes, standard, passpoint, connected, lastSeenAt and
    // capabilities. Android allows about 4 scans every 2 minutes; past that throttled is true and
    // the list is the last one it had. Throws PERMISSION_DENIED until precise location is allowed
    // on the phone, NOT_AVAILABLE while location, or Wi-Fi and Wi-Fi scanning, are off there.
    d.scanWifi = function(options, opts) {
        options = options || {};
        var t = (typeof options.timeoutMs === "number") ? options.timeoutMs : 10000;
        return call("device.scanWifi", pick(options, ["timeoutMs", "maxNetworks", "includeHidden"]), withWait(opts, t));
    };

    // The mobile network: { hasTelephony, carrier { name, mccMnc, country }, sim { state,
    // operatorName, mccMnc, country }, roaming, dataNetworkType, voiceNetworkType, generation
    // ("2G".."5G"), dataState, signal { level, dbm, bars }, serving, cells, count, truncated,
    // fresh, missing }. Each cell has registered, type (lte, nr, gsm, wcdma, tdscdma, cdma), mcc,
    // mnc, operator, areaCode, cellId, physicalId, channel, bands, bandwidthKhz, dbm, level, asu,
    // rsrp, rsrq, sinr and timingAdvance. options: includeNeighbors (default true), maxCells
    // 1..64 (default 16), timeoutMs 0..10000 (default 3000; 0 answers what Android had).
    // Cells need precise location and network types need phone state on the phone; missing
    // names what is not allowed. Cells can place the phone within a few hundred metres.
    d.getCellInfo = function(options, opts) {
        options = options || {};
        var t = (typeof options.timeoutMs === "number") ? options.timeoutMs : 3000;
        return call("device.getCellInfo", pick(options, ["includeNeighbors", "maxCells", "timeoutMs"]), withWait(opts, t));
    };

    // Read one QR code or barcode with the phone's camera. The phone shows the camera with a
    // notice (a tap on it stops the scan) and reads frames until a code is found or
    // options.timeoutMs (3000..120000, default 30000) runs out. options: camera "back" (default)
    // or "front", formats ("all", or names with commas such as "qr,ean13,code128"), torch
    // (default false), sendEvent (default true: the code also arrives as a "code" event; pass
    // false for a Wi-Fi password or an OTP key). Returns { found, format, kind (url, wifi, tel,
    // sms, email, geo, contact, event, otp, uri, text), text, length, truncated, bytesBase64,
    // errorCorrection, camera, durationMs, eventQueued }. Frames are never kept or sent.
    // Throws PERMISSION_DENIED until the camera is allowed, TIMEOUT when no code was read,
    // CANCELLED when the notice was tapped, NOT_AVAILABLE when the camera screen could not open.
    d.scanCode = function(options, opts) {
        options = options || {};
        var t = (typeof options.timeoutMs === "number") ? options.timeoutMs : 30000;
        return call("device.scanCode", pick(options, ["timeoutMs", "camera", "formats", "torch", "sendEvent"]), withWait(opts, t));
    };

    // Read an NFC card or tag that someone holds to the phone. The phone shows a notice and waits
    // up to options.timeoutMs (3000..60000, default 30000); includePayload (default true) adds each
    // record's payload as hex (at most 1024 bytes). Returns { id, idBytes, techs, nfcA, ndef } where
    // ndef is null or { type, maxSize, writable, canMakeReadOnly, recordCount, truncated, records };
    // text, URI, smart poster, MIME and app records are decoded. Nothing is written to the tag.
    // Throws NOT_AVAILABLE when the phone has no NFC, NFC is off (openSettings("nfc")) or the
    // screen is off or locked; TIMEOUT when nothing was held to it; CANCELLED when the notice was closed.
    d.readNfc = function(options, opts) {
        options = options || {};
        var t = (typeof options.timeoutMs === "number") ? options.timeoutMs : 30000;
        return call("device.readNfc", pick(options, ["timeoutMs", "includePayload"]), withWait(opts, t));
    };

    // Show a notification on the phone. Returns { shown, id }. text may be omitted; options: id 1..100
    // (default 1; the same id replaces the notification), importance "low", "default" or "high".
    // Tapping it opens WelsonJS Genisys. Throws PERMISSION_DENIED until notifications are allowed on the phone.
    d.notify = function(title, text, options, opts) {
        options = options || {};
        var p = { title: String(title), id: options.id, importance: options.importance };
        if (text !== undefined && text !== null) p.text = String(text);
        return call("device.notify", p, opts);
    };

    // Take away a notification shown by notify(). Returns { cancelled, id }; cancelled is false when
    // it was no longer showing.
    d.cancelNotification = function(id, opts) { return call("device.cancelNotification", { id: id }, opts); };

    // A short on-screen message. duration "short" (default) or "long". Needs no permission.
    // Returns { shown, duration }.
    d.toast = function(text, duration, opts) {
        return call("device.toast", { text: String(text), duration: duration }, opts);
    };

    // Read text aloud (1..4000 characters) with the phone's text-to-speech engine. Needs no permission.
    // Returns { queued, utteranceId, language, done }. options: language, a tag such as "ko-KR"
    // (default: the engine's own voice); rate and pitch 25..400, in percent of normal (100);
    // queue "flush" (default; stops what is being spoken) or "add"; waitMs 0..60000 (default 0):
    // wait on the phone until it has been spoken, then done is true (false if the wait ran out).
    // Throws NOT_AVAILABLE when the phone has no voice for the language or no engine.
    d.speak = function(text, options, opts) {
        options = options || {};
        var p = { text: String(text) };
        var keys = ["language", "rate", "pitch", "queue", "waitMs"];
        for (var i = 0; i < keys.length; i++) {
            if (options[keys[i]] !== undefined && options[keys[i]] !== null) p[keys[i]] = options[keys[i]];
        }
        return call("device.speak", p, typeof p.waitMs === "number" ? withWait(opts, p.waitMs) : opts);
    };

    // Stop speaking and drop what is queued. Returns { stopped }; false when nothing was being spoken.
    d.stopSpeaking = function(opts) { return call("device.stopSpeaking", {}, opts); };

    // Copy only the fields that were given, so the phone applies its own defaults.
    function pick(options, keys, p) {
        p = p || {};
        options = options || {};
        for (var i = 0; i < keys.length; i++) {
            if (options[keys[i]] !== undefined && options[keys[i]] !== null) p[keys[i]] = options[keys[i]];
        }
        return p;
    }

    // The phone's clipboard text ("" when empty; cut at 10000 characters). On Android 10 and
    // later an app may read the clipboard only while it is on screen, so the phone opens an
    // invisible screen for a moment; options.foreground false skips that and then throws
    // NOT_AVAILABLE when the app is not on screen. Returns the text.
    d.getClipboard = function(options, opts) {
        var r = call("device.getClipboard", pick(options, ["foreground"]), opts);
        return r ? r.text : "";
    };

    // Put text (0..10000 characters) on the phone's clipboard. options.sensitive true hides it
    // from the clipboard preview (Android 13 and later). Returns { set, length }.
    d.setClipboard = function(text, options, opts) {
        return call("device.setClipboard", pick(options, ["sensitive"], { text: String(text) }), opts);
    };

    // Battery, storage, screen and sound state: { battery { level, charging, plugged, temperatureC },
    // storage { freeBytes, totalBytes }, screenOn, locked, ringerMode, powerSave, uptimeMs, volumes }.
    d.getStatus = function(opts) { return call("device.getStatus", {}, opts); };

    // The phone and app: { manufacturer, brand, model, device, sdkInt, release, securityPatch,
    // appVersion, appVersionCode, locale, timeZone, screen { widthPx, heightPx, density } }.
    d.getInfo = function(opts) { return call("device.getInfo", {}, opts); };

    // Apps that have a launcher icon: [{ packageName, label, versionName }], sorted by label.
    // query (1..100 characters) matches the label or package name; limit 1..300 (default 200).
    d.listApps = function(query, limit, opts) {
        var p = {};
        if (query !== undefined && query !== null && query !== "") p.query = String(query);
        if (typeof limit === "number") p.limit = limit;
        var r = call("device.listApps", p, opts);
        return (r && r.apps) || [];
    };

    // Open an app by package name, as its launcher icon would. Returns { launched, package }.
    // With uri (a deep link such as "https://..." or an app's own scheme; file, content, intent and
    // javascript links are refused) the app opens at that screen instead, and uri is returned too.
    // Throws NOT_AVAILABLE when the app is not installed, has no launcher screen or cannot open uri.
    d.launchApp = function(packageName, uri, opts) {
        if (uri !== null && typeof uri === "object") {
            opts = uri;
            uri = undefined;
        }
        var p = { "package": String(packageName) };
        if (uri !== undefined && uri !== null && uri !== "") p.uri = String(uri);
        return call("device.launchApp", p, opts);
    };

    // Vibrate. options: durationMs 1..5000 (default 500), repeat 1..5 (default 1),
    // pauseMs 0..5000 (default 300); or pattern, on and off times in ms with commas between,
    // starting with on ("200,100,200"), at most 20 times and 30000 ms in all. An array of
    // numbers is joined for you. Returns { vibrated, totalMs, pulses }.
    d.vibrate = function(options, opts) {
        var p = pick(options, ["durationMs", "repeat", "pauseMs", "pattern"]);
        if (p.pattern && typeof p.pattern === "object" && typeof p.pattern.join === "function") p.pattern = p.pattern.join(",");
        return call("device.vibrate", p, opts);
    };

    // Turn the screen on for durationMs (1000..60000, default 10000). It does not unlock the
    // phone. Returns { woken, wasOn, locked }.
    d.wakeScreen = function(durationMs, opts) {
        var p = {};
        if (typeof durationMs === "number") p.durationMs = durationMs;
        return call("device.wakeScreen", p, opts);
    };

    // Contacts whose name, phone number or email matches query:
    // [{ id, name, starred, phones [{ type, number }], emails [{ type, address }] }].
    // options: limit 1..50 (default 10), includeEmails (default false).
    // Throws PERMISSION_DENIED until contacts are allowed on the phone.
    d.findContacts = function(query, options, opts) {
        var r = call("device.findContacts", pick(options, ["limit", "includeEmails"], { query: String(query) }), opts);
        return (r && r.contacts) || [];
    };

    // Recent status-bar notifications, newest first: [{ key, canReply, canOpen, actions
    // [{ index, title, takesText }], packageName, appLabel, postedAt, category,
    // importance, ongoing, clearable, active, removedAt, title, text, bigText, subText, truncated }].
    // options: limit 1..50 (default 20), package (one app id), includeOngoing (default false),
    // includeRemoved (default false; those taken away since the app started), includeText (default true).
    // Throws PERMISSION_DENIED until notification access is turned on for the app on the phone.
    d.getRecentNotifications = function(options, opts) {
        var r = call("device.getRecentNotifications",
            pick(options, ["limit", "package", "includeOngoing", "includeRemoved", "includeText"], {}), opts);
        return (r && r.notifications) || [];
    };

    // Answer a notification through its own reply button, as if the person typed text into it.
    // THIS REACHES WHOEVER SENT THE MESSAGE. key comes from getRecentNotifications (use one with
    // canReply true); text is 1..1000 characters. One call is one reply: the phone sends at most 5
    // in 10 minutes and refuses the same text to the same notification within a minute
    // (RATE_LIMITED). Returns { replied, key }. Throws NOT_AVAILABLE when the notification is
    // gone or has no text reply button, and PERMISSION_DENIED without notification access.
    d.replyNotification = function(key, text, opts) {
        return call("device.replyNotification", { key: String(key), text: String(text) }, opts);
    };

    // Swipe a notification away. Returns { dismissed, key } (dismissed false when it was not
    // showing). Throws ACTION_FAILED for an ongoing notification.
    d.dismissNotification = function(key, opts) {
        return call("device.dismissNotification", { key: String(key) }, opts);
    };

    // Press one of a notification's buttons, as if the person tapped it: action is the button's
    // title (case and spaces do not matter) or its index (a number) from getRecentNotifications'
    // actions. IT DOES WHATEVER THAT BUTTON DOES (accept, decline, mark as read, delete, pay).
    // A button that takes typed text is refused (use replyNotification). At most 20 presses and
    // opens in 10 minutes (RATE_LIMITED). Returns { pressed, key, index, action }.
    d.pressNotificationAction = function(key, action, opts) {
        var p = { key: String(key) };
        if (typeof action === "number") p.index = action;
        else if (typeof action === "string" && action !== "") p.action = action;
        else throw GenisysError("INVALID_PARAMS", "give the button's title or its index");
        return call("device.pressNotificationAction", p, opts);
    };

    // Do what tapping a notification does, usually opening its app at that message
    // (canOpen in getRecentNotifications). Returns { opened, key, packageName }.
    d.openNotification = function(key, opts) {
        return call("device.openNotification", { key: String(key) }, opts);
    };

    // The phone's calendars: [{ id, name, accountName, accountType, primary, writable, visible }].
    // Throws PERMISSION_DENIED until the calendar is allowed on the phone.
    d.listCalendars = function(opts) {
        var r = call("device.listCalendars", {}, opts);
        return (r && r.calendars) || [];
    };

    // Events that overlap from..to (epoch milliseconds, at most 366 days apart), earliest first:
    // [{ instanceId, eventId, calendarId, title, start, end, allDay, location, timeZone,
    // description }]. options: calendarId, limit 1..100 (default 50), includeDescription
    // (default false; cut at 500 characters).
    d.getCalendarEvents = function(from, to, options, opts) {
        var r = call("device.getCalendarEvents",
            pick(options, ["calendarId", "limit", "includeDescription"], { from: from, to: to }), opts);
        return (r && r.events) || [];
    };

    // Add an event. event: title (1..200), start, end (epoch milliseconds, at most 31 days long),
    // and optionally allDay (start and end at midnight UTC), location (0..200), description
    // (0..2000), timeZone (an IANA zone such as "Asia/Seoul"), calendarId (default: the phone's
    // main writable calendar). Returns { added, eventId, calendarId, start, end, allDay, timeZone }.
    d.addCalendarEvent = function(event, opts) {
        return call("device.addCalendarEvent", pick(event,
            ["title", "start", "end", "allDay", "location", "description", "timeZone", "calendarId"], {}), opts);
    };

    // Recent calls, newest first: [{ number, name, type, date, durationSec }].
    // options: limit 1..50 (default 10), type (CALL_TYPES, default "all").
    // Throws PERMISSION_DENIED until the call log is allowed on the phone.
    d.getCallLog = function(options, opts) {
        var r = call("device.getCallLog", pick(options, ["limit", "type"], {}), opts);
        return (r && r.calls) || [];
    };

    // Files under a root (FILE_ROOTS): "app" is the app's own folder (default), "downloads" the
    // files the app saved in Download (Android 10 and later). Nothing else on the phone is reached.
    // Paths are relative, with "/" between parts. Returns [{ name, path, directory, size,
    // modified, mimeType }], folders first. options: root, limit 1..200 (default 100).
    d.listFiles = function(path, options, opts) {
        var p = pick(options, ["root", "limit"], {});
        path = checkFilePath(path, true);
        if (path) p.path = path;
        var r = call("device.listFiles", p, opts);
        return (r && r.files) || [];
    };

    // Read up to 32768 bytes of a file. options: root, offset (default 0), length 1..32768
    // (default 32768), encoding "base64" (default) or "utf8". Returns { root, path, size, offset,
    // length, eof, encoding, data }; read a bigger file in parts with offset.
    d.readFile = function(path, options, opts) {
        return call("device.readFile", pick(options, ["root", "offset", "length", "encoding"], { path: checkFilePath(path) }), opts);
    };

    // Write a file (at most 32 KiB a call). options: root, encoding "utf8" (default) or "base64",
    // append (default false), overwrite (default false; an existing file is kept otherwise).
    // Returns { written, root, path, size }.
    d.writeFile = function(path, data, options, opts) {
        return call("device.writeFile",
            pick(options, ["root", "encoding", "append", "overwrite"], { path: checkFilePath(path), data: String(data) }), opts);
    };

    // Delete a file, or an empty folder in "app". options: root, recursive (default false; a
    // folder with everything in it, at most 10000 entries and 32 deep). Returns { deleted, root,
    // path, files }.
    d.deleteFile = function(path, options, opts) {
        return call("device.deleteFile", pick(options, ["root", "recursive"], { path: checkFilePath(path) }), opts);
    };

    // Move or rename a file or folder. options: root (default "app"), toRoot (default the same
    // root; between "app" and "downloads" only a file moves), overwrite (default false).
    // Returns { moved, root, path, toRoot, toPath, directory, size }.
    d.moveFile = function(path, toPath, options, opts) {
        var p = pick(options, ["root", "toRoot", "overwrite"], { path: checkFilePath(path), toPath: checkFilePath(toPath) });
        return call("device.moveFile", p, opts);
    };

    // Copy one file (at most 4 GiB); the phone's terminal shows its progress. options: root,
    // toRoot (default the same root), overwrite, timeoutMs (how long to wait here, default 600000).
    // Returns { copied, root, path, toRoot, toPath, directory, size }.
    d.copyFile = function(path, toPath, options, opts) {
        var p = pick(options, ["root", "toRoot", "overwrite"], { path: checkFilePath(path), toPath: checkFilePath(toPath) });
        var t = (options && typeof options.timeoutMs === "number") ? options.timeoutMs : 600000;
        return call("device.copyFile", p, withWait(opts, t));
    };

    // Make a folder, with any missing folders above it. options: root (default "app").
    // Returns { created (false when it was there), root, path }.
    d.makeDirectory = function(path, options, opts) {
        return call("device.makeDirectory", pick(options, ["root"], { path: checkFilePath(path) }), opts);
    };

    // Download an https address on a public network, with the same address checks as fetch.
    // With path null (or undefined) the phone sends the file to the gateway, which keeps it in
    // its private R2 bucket for 7 days; the result has fileId, name, size, sha256 and
    // downloadUrl, which only Cloudflare Access lets through (read it with saveStoredFile).
    // With a path the phone saves it in one of its own roots instead.
    // options: name (gateway; else taken from the address), root and overwrite (phone),
    // headers, maxBytes (default 2 GB, at most 10 GB), offset and length (one part of the
    // file, like an HTTP Range header), timeoutMs 1000..21600000 (default 1800000).
    // A file bigger than maxBytes is kept up to maxBytes and marked truncated: true.
    // Every result says partial (true for a range or a cut file), truncated, bytes, status;
    // a partial one also offset and totalBytes (the whole size, when the server said it).
    d.downloadFile = function(url, path, options, opts) {
        var t = (options && typeof options.timeoutMs === "number") ? options.timeoutMs : 1800000;
        var p = pick(options, ["headers", "maxBytes", "offset", "length", "timeoutMs"], { url: String(url) });
        if (path === null || typeof path === "undefined") {
            p.target = "gateway";
            if (options && typeof options.name !== "undefined") p.name = options.name;
        } else {
            p.target = "device";
            p.path = checkFilePath(path);
            if (options && typeof options.root !== "undefined") p.root = options.root;
            if (options && typeof options.overwrite !== "undefined") p.overwrite = options.overwrite;
        }
        var o = withWait(opts, t);
        // A job lives an hour at most; the phone keeps a running download's lease, so the
        // gateway still takes the answer later. Wait for it that long here too.
        if (t + 30000 > MAX_TTL_MS && typeof o.timeoutMs !== "number" && typeof o.deadline !== "number") {
            var w = {};
            for (var k in o) if (hasOwn(o, k)) w[k] = o[k];
            w.timeoutMs = t + 60000;
            o = w;
        }
        return call("device.downloadFile", p, o);
    };

    // Files this phone downloaded into the gateway (see gw.listStoredFiles and friends).
    d.listStoredFiles = function(opts) { return gw.listStoredFiles(deviceId, opts); };
    d.saveStoredFile = function(fileId, localPath, opts) { return gw.saveStoredFile(deviceId, fileId, localPath, opts); };
    d.deleteStoredFile = function(fileId) { return gw.deleteStoredFile(deviceId, fileId); };
    // Events this phone sent on its own (gw.listEvents, gw.pollEvents, gw.watchEvents).
    d.listEvents = function(opts) { return gw.listEvents(deviceId, opts); };
    d.pollEvents = function(opts) {
        var o = {};
        for (var k in (opts || {})) if (Object.prototype.hasOwnProperty.call(opts, k)) o[k] = opts[k];
        o.deviceId = deviceId;
        return gw.pollEvents(o);
    };
    d.watchEvents = function(handler, opts) {
        var o = {};
        for (var k in (opts || {})) if (Object.prototype.hasOwnProperty.call(opts, k)) o[k] = opts[k];
        o.deviceId = deviceId;
        return gw.watchEvents(handler, o);
    };
    // This phone's lost-phone reports, the name of earlier versions (gw.listReports).
    d.listReports = function(opts) { return gw.listReports(deviceId, opts); };

    // Set an alarm in the phone's clock app at hour:minute. options: label (0..100), days
    // ("mon,wed,fri"; none means once), vibrate (default true), skipUi (default true; some clock
    // apps still show their screen). Returns { requested, hour, minute, days, skipUi }.
    d.setAlarm = function(hour, minute, options, opts) {
        return call("device.setAlarm",
            pick(options, ["label", "days", "vibrate", "skipUi"], { hour: hour, minute: minute }), opts);
    };

    // Start a timer of seconds (1..86400) in the phone's clock app. options: label, skipUi.
    // Returns { requested, seconds, skipUi }.
    d.setTimer = function(seconds, options, opts) {
        return call("device.setTimer", pick(options, ["label", "skipUi"], { seconds: seconds }), opts);
    };

    // The next alarm any app has set: { set, triggerAt, package }.
    d.getNextAlarm = function(opts) { return call("device.getNextAlarm", {}, opts); };

    // The app in front: { package, label, className }. Throws NOT_AVAILABLE while the
    // accessibility service is off.
    d.getForegroundApp = function(opts) { return call("device.getForegroundApp", {}, opts); };

    // Ringer mode (RINGER_MODES). Returns { mode, previous }. Switching to or from "silent"
    // throws PERMISSION_DENIED until Do Not Disturb access is turned on for the app.
    d.setRingerMode = function(mode, opts) { return call("device.setRingerMode", { mode: mode }, opts); };

    // Do Not Disturb (DND_MODES). Returns { mode, previous }. Throws PERMISSION_DENIED until
    // Do Not Disturb access is turned on for the app in Android's settings.
    d.setDoNotDisturb = function(mode, opts) { return call("device.setDoNotDisturb", { mode: mode }, opts); };

    // A few settings: { fontScale, brightness, autoBrightness, screenOffTimeoutMs, autoRotate,
    // airplaneMode, locationOn, use24Hour, bluetoothOn, wifiOn, ringerMode, doNotDisturb, dndAccess,
    // settingsAccess }.
    d.getSystemSettings = function(opts) { return call("device.getSystemSettings", {}, opts); };

    // Changes any of settings.brightness (0..255), autoBrightness, screenOffTimeoutMs
    // (15000..1800000), autoRotate and use24Hour; give at least one. Throws PERMISSION_DENIED
    // until "Allow changing system settings" is turned on for the app. Returns
    // { changed, previous, settings }. Airplane mode, location, Wi-Fi, Bluetooth and font size
    // stay read-only: Android keeps them for system apps.
    d.setSystemSettings = function(settings, opts) {
        var p = pick(settings, ["brightness", "autoBrightness", "screenOffTimeoutMs", "autoRotate", "use24Hour"]);
        var any = false;
        for (var k in p) if (hasOwn(p, k)) any = true;
        if (!any) throw GenisysError("INVALID_PARAMS", "give at least one of brightness, autoBrightness, screenOffTimeoutMs, autoRotate and use24Hour");
        return call("device.setSystemSettings", p, opts);
    };

    // --- remote scripts --------------------------------------------------------------

    // Runs JavaScript on the phone (runtime.evaluateJs), in ChakraCore with the same android,
    // console and require as the app's script console, in a fresh runtime each time. Every call
    // the script makes is checked like a job of its own, at most 2000 per run; files cannot go
    // to the gateway from inside it. options: timeoutMs 1000..120000 (default 30000), console
    // (default true). Returns { value, durationMs, console: [{ level, message }],
    // consoleTruncated }; value is the last expression, or what the script passed to
    // android.setResult(value) (for async code). Throws PERMISSION_DENIED until "Allow remote
    // scripts" is turned on in the app; SCRIPT_ERROR (e.data.details: code, stack, console)
    // when the script throws; TIMEOUT past timeoutMs; PAYLOAD_TOO_LARGE over 48 KB.
    d.evaluateJs = function(script, options, opts) {
        options = options || {};
        var t = typeof options.timeoutMs === "number" ? options.timeoutMs : 30000;
        return call("runtime.evaluateJs", {
            script: String(script), timeoutMs: options.timeoutMs,
            console: options.console === false ? false : undefined
        }, withWait(opts, t));
    };

    // --- finding a lost phone (there is no wipe, and no camera or screenshot) ---------

    // Rings at full volume on the alarm stream, through silent and vibrate mode, for 5..300
    // seconds (default 30); the volume goes back afterwards. Returns { ringing, until }.
    d.ring = function(seconds, opts) {
        var p = {};
        if (typeof seconds !== "undefined" && seconds !== null) p.seconds = seconds;
        return call("device.ring", p, opts);
    };

    // Returns { stopped } (false when it was not ringing).
    d.stopRing = function(opts) { return call("device.stopRing", {}, opts); };

    // Lost mode shows message (1..200 characters) and contact (0..60) over the lock screen,
    // and the phone reports where it is at once. setLostMode(false) turns it off.
    // Returns { lostMode, message, contact, since }.
    d.setLostMode = function(enabled, message, contact, opts) {
        var p = { enabled: enabled !== false };
        if (p.enabled) {
            p.message = message;
            if (typeof contact !== "undefined" && contact !== null) p.contact = contact;
        }
        return call("device.setLostMode", p, opts);
    };

    // Locks the screen (device admin, or the accessibility service on Android 9 and later).
    // Returns { locked, method: "device_admin" | "accessibility" }.
    d.lockNow = function(opts) { return call("device.lockNow", {}, opts); };

    // Location events the phone sends on its own (read them with gw.listEvents).
    // options: enabled (true), intervalMinutes 15..1440 (60), accuracy "precise" | "approximate",
    // lowBatteryPercent 0..50 (15; 0 is off). While on, SIM changes, failed unlocks, restarts
    // and the charger plugged in or out are sent too. Throws PERMISSION_DENIED until location is allowed on the phone.
    d.setLocationReport = function(options, opts) {
        options = options || {};
        var p = {};
        if (typeof options.enabled !== "undefined") p.enabled = options.enabled;
        if (typeof options.intervalMinutes !== "undefined") p.intervalMinutes = options.intervalMinutes;
        if (typeof options.accuracy !== "undefined") p.accuracy = options.accuracy;
        if (typeof options.lowBatteryPercent !== "undefined") p.lowBatteryPercent = options.lowBatteryPercent;
        return call("device.setLocationReport", p, opts);
    };

    // One photo, or a burst, from the front or rear camera, for an emergency, stored at the gateway
    // (R2) like a downloaded file; save it with gw.saveStoredFile(deviceId, fileId, localPath).
    // options: camera "front" (the phone's default) or "back", maxSide 320..4096 (1280),
    //   quality 50..95 (85), timeoutMs 3000..30000 (15000, for each photo), count 1..10 (1):
    //   photos in a row, intervalMs 0..30000 (1000): time between them.
    // Returns { camera: "front" or "back", stored: "gateway", fileId, name, size, sha256,
    //   contentType, downloadUrl, expiresAt, width, height, rotation, takenAt (the first photo),
    //   photos: [{ fileId, name, size, sha256, contentType, downloadUrl, expiresAt, width, height,
    //   rotation, takenAt }], taken, requestedCount, stoppedEarly, stopReason?, stopMessage? }.
    // A burst that stops after some photos answers those with stoppedEarly true. The phone shows a
    // notice naming the camera (and which photo of how many), at its owner's request, and Android
    // its camera indicator while it shoots. Throws PERMISSION_DENIED until "Allow camera" is pressed on the phone. For the
    // screen use takeScreenshot; for video, recordVideo.
    d.takePhoto = function(options, opts) {
        options = options || {};
        var p = {};
        if (typeof options.camera !== "undefined") p.camera = options.camera;
        if (typeof options.maxSide !== "undefined") p.maxSide = options.maxSide;
        if (typeof options.quality !== "undefined") p.quality = options.quality;
        if (typeof options.timeoutMs !== "undefined") p.timeoutMs = options.timeoutMs;
        if (typeof options.count !== "undefined") p.count = options.count;
        if (typeof options.intervalMs !== "undefined") p.intervalMs = options.intervalMs;
        var n = typeof options.count === "number" ? options.count : 1;
        if (n <= 1) return call("device.takePhoto", p, opts);
        var each = (typeof options.timeoutMs === "number" ? options.timeoutMs : 15000)
            + (typeof options.intervalMs === "number" ? options.intervalMs : 1000);
        return call("device.takePhoto", p, withWait(opts, n * each));
    };

    // One audio recording from the microphone, for an emergency, stored at the gateway (R2) like
    // a photo; save it with gw.saveStoredFile(deviceId, fileId, localPath).
    // options: durationSec 5..300 (90). Returns { stored: "gateway", fileId, name, size, sha256,
    //   contentType: "audio/mp4", downloadUrl, expiresAt, requestedSec, durationMs, startedAt,
    //   stoppedEarly }. The phone shows a notice with the seconds left and a Stop button, and
    // Android its microphone indicator, for the whole recording; stopping it there (or leaving
    // that screen) ends it early and sends what was recorded (stoppedEarly: true). Throws
    // PERMISSION_DENIED until "Allow microphone" is pressed on the phone. The job is kept alive
    // for the recording plus a margin.
    d.recordAudio = function(options, opts) {
        options = options || {};
        var p = {};
        if (typeof options.durationSec !== "undefined") p.durationSec = options.durationSec;
        var sec = typeof options.durationSec === "number" ? options.durationSec : 90;
        return call("device.recordAudio", p, withWait(opts, sec * 1000 + 30000));
    };

    // One video recording from the front or rear camera, for an emergency, stored at the gateway
    // (R2) like a photo; save it with gw.saveStoredFile(deviceId, fileId, localPath).
    // options: camera "back" (default) or "front", durationSec 5..300 (90), maxSide 320..1920
    //   (1280), audio true (default) or false. Returns { stored: "gateway", fileId, name, size,
    //   sha256, contentType: "video/mp4", downloadUrl, expiresAt, camera, requestedSec, durationMs,
    //   startedAt, stoppedEarly, width, height, rotation, audio }. The phone shows a notice that it
    // is recording video at its owner's request, the seconds left and a Stop button, and Android its
    // camera (and microphone) indicator, for the whole recording; stopping it there (or leaving
    // that screen) ends it early and sends what was recorded (stoppedEarly: true). Throws
    // PERMISSION_DENIED until "Allow camera" (and, with sound, "Allow microphone") is pressed on
    // the phone. A video is at most 200 MiB; the job is kept alive for the recording and upload.
    d.recordVideo = function(options, opts) {
        options = options || {};
        var p = {};
        if (typeof options.camera !== "undefined") p.camera = options.camera;
        if (typeof options.durationSec !== "undefined") p.durationSec = options.durationSec;
        if (typeof options.maxSide !== "undefined") p.maxSide = options.maxSide;
        if (typeof options.audio !== "undefined") p.audio = options.audio;
        var sec = typeof options.durationSec === "number" ? options.durationSec : 90;
        return call("device.recordVideo", p, withWait(opts, sec * 1000 + 240000));
    };

    // One picture of the phone's whole screen, stored at the gateway (R2) like a photo; save it
    // with gw.saveStoredFile(deviceId, fileId, localPath).
    // options: format "jpeg" (default) or "png", maxSide 320..4096 (1920): its longer side,
    //   quality 50..95 (85, jpeg only), timeoutMs 3000..30000 (10000). Returns { stored: "gateway",
    //   fileId, name, size, sha256, contentType: "image/jpeg" or "image/png", downloadUrl,
    //   expiresAt, format, width, height, takenAt }. Needs screen capture on: the person presses
    // "Allow screen capture" on the phone and accepts Android's prompt; that lasts until they turn
    // it off, Android stops it, or the phone restarts or the app is updated. Until then it throws
    // PERMISSION_DENIED. While it is on Android shows its screen-sharing indicator, and each
    // screenshot shows a notice on the phone. Windows an app marks as secure come out black.
    d.takeScreenshot = function(options, opts) {
        options = options || {};
        var p = {};
        if (typeof options.format !== "undefined") p.format = options.format;
        if (typeof options.maxSide !== "undefined") p.maxSide = options.maxSide;
        if (typeof options.quality !== "undefined") p.quality = options.quality;
        if (typeof options.timeoutMs !== "undefined") p.timeoutMs = options.timeoutMs;
        var t = typeof options.timeoutMs === "number" ? options.timeoutMs : 10000;
        return call("device.takeScreenshot", p, withWait(opts, t + 60000));
    };

    // One recording of the phone's whole screen, stored at the gateway (R2) like a video; save it
    // with gw.saveStoredFile(deviceId, fileId, localPath).
    // options: durationSec 5..300 (90), maxSide 320..1920 (1280): its longer side, audio true
    //   (default) for the sound the phone plays (never the microphone) or false. Returns
    //   { stored: "gateway", fileId, name, size, sha256, contentType: "video/mp4", downloadUrl,
    //   expiresAt, requestedSec, durationMs, startedAt, stoppedEarly, width, height, audio }; audio
    //   says whether sound is in the file (Android 9 and older, and apps that opt out, give none).
    // Needs screen capture on, as takeScreenshot does, and, with sound, "Allow microphone";
    // PERMISSION_DENIED until then. For the whole recording the phone shows a notice that it is
    // recording the screen at its owner's request, the time left and a Stop button, and Android
    // its screen-sharing indicator; stopping it there (or turning screen capture off) ends it
    // early and sends what was recorded (stoppedEarly: true). Screenshots are refused meanwhile.
    // A video is at most 200 MiB; the job is kept alive for the recording and upload.
    d.recordScreen = function(options, opts) {
        options = options || {};
        var p = {};
        if (typeof options.durationSec !== "undefined") p.durationSec = options.durationSec;
        if (typeof options.maxSide !== "undefined") p.maxSide = options.maxSide;
        if (typeof options.audio !== "undefined") p.audio = options.audio;
        var sec = typeof options.durationSec === "number" ? options.durationSec : 90;
        return call("device.recordScreen", p, withWait(opts, sec * 1000 + 240000));
    };

    // { deviceAdmin, accessibility, phoneState, fullScreen, frontCamera, backCamera, microphone, screenCapture, secureLock, canLock, ringing,
    //   ringingUntil, lostMode, locationReport, lastReportAt, pendingReports, simCount,
    //   lastSimChangeAt, failedUnlocks, lastUnlockFailedAt }.
    d.getSecurityStatus = function(opts) { return call("device.getSecurityStatus", {}, opts); };

    // Send a media key to whatever is playing: one of MEDIA_ACTIONS. Returns { sent, action }.
    d.mediaControl = function(action, opts) { return call("device.mediaControl", { action: action }, opts); };

    // Volume of one stream (AUDIO_STREAMS, default "music"): { stream, level, max }.
    d.getVolume = function(stream, opts) {
        var p = {};
        if (stream) p.stream = stream;
        return call("device.getVolume", p, opts);
    };

    // Set a stream's volume to level (0..max; getVolume gives max), or pass level null and
    // options.percent (0..100 of max). options: showUi (default false), percent.
    // Returns { stream, level, max, percent }. Throws ACTION_FAILED when Do Not Disturb blocks the change.
    d.setVolume = function(stream, level, options, opts) {
        var p = pick(options, ["showUi", "percent"]);
        if (level !== null && level !== undefined) p.level = level;
        if (p.level === undefined && p.percent === undefined) {
            throw GenisysError("INVALID_PARAMS", "give level or percent");
        }
        if (stream) p.stream = stream;
        return call("device.setVolume", p, opts);
    };

    // Sound and vibration at a glance: { ringerMode, doNotDisturb, dndAccess, silent, volumes
    // { stream: { level, max, percent, muted } }, vibrateWhenRinging, hapticFeedback,
    // hasVibrator, musicActive, audioMode, outputs }. Needs no permission.
    d.getSoundStatus = function(opts) { return call("device.getSoundStatus", {}, opts); };

    // Send a text message from the phone. This reaches another person and may cost money.
    // to: a phone number (7..20 digits, an optional leading +; spaces, dashes, dots and brackets
    // are ignored; short codes are refused). text: 1..1000 characters, at most 10 parts.
    // The phone sends at most 5 messages in 10 minutes and then throws RATE_LIMITED.
    // Returns { to, parts, sentParts, status } with status "sent" or "pending".
    // Throws PERMISSION_DENIED until sending SMS is allowed on the phone.
    d.sendSms = function(to, text, opts) {
        // String(undefined) is "undefined", which would go out as the message
        if (text === undefined || text === null || to === undefined || to === null) {
            throw GenisysError("INVALID_PARAMS", "sendSms needs a number and a text");
        }
        return call("device.sendSms", { to: String(to), text: String(text) }, withWait(opts, 20000));
    };

    // Open the phone's dialer with a number filled in. It never places the call; the person
    // presses Call. Returns { opened, number, called } (called is always false).
    d.dial = function(number, opts) { return call("device.dial", { number: String(number) }, opts); };

    // Turn the torch on (default) or off. Returns { on }. Throws NOT_AVAILABLE without a flash.
    d.setTorch = function(on, options, opts) {
        options = options || {};
        return call("device.setTorch", pick(options, ["level", "durationMs", "blinkMs"], { on: on !== false }), opts);
    };

    // The torch now: { on, available, blinking, levelSupported, level, maxLevel, offAt }.
    d.getTorch = function(opts) { return call("device.getTorch", {}, opts); };

    // Play text (at most 140 bytes of UTF-8) through the phone's speaker as a ggwave message;
    // answers once it has played: { sent, protocol, bytes, durationMs, volume, payloadLength, dss, mediaVolume }.
    // options: protocol (GGWAVE_PROTOCOLS, "audible_fast" by default), volume 1..100 (25),
    // payloadLength 0 (variable, the default) or 1..64 (a fixed length; the mt_* protocols need one),
    // dss (false; ggwave's direct sequence spread, which the receiver must use too).
    d.ggwaveSend = function(text, options, opts) {
        // The limit is in bytes of UTF-8, so 47 Hangul syllables (141 bytes) are already too long.
        var bytes = utf8Length(String(text));
        if (bytes > GGWAVE_TEXT_MAX_BYTES) {
            throw GenisysError("INVALID_PARAMS", "text has " + bytes + " bytes of UTF-8; ggwaveSend takes at most " + GGWAVE_TEXT_MAX_BYTES);
        }
        if (options && /^mt_/.test(String(options.protocol)) && !(options.payloadLength > 0)) {
            throw GenisysError("INVALID_PARAMS", "the mt_* protocols need a fixed payloadLength, 1 to 64");
        }
        return call("signal.ggwaveSend", pick(options || {}, ["protocol", "volume", "payloadLength", "dss"], { text: String(text) }),
            withWait(opts, 30000));
    };

    // Listen for ggwave messages on the phone (default) or stop: { listening, since, received,
    // lastReceivedAt }. While it listens, each message heard arrives as a ggwave event
    // (gw.listEvents / pollEvents, kind "ggwave", data { protocol, length, text or dataBase64 }).
    d.ggwaveListen = function(enabled, opts) {
        return call("signal.ggwaveListen", { enabled: enabled !== false }, withWait(opts, 10000));
    };

    // Whether the phone listens for ggwave messages: as ggwaveListen.
    d.getGgwave = function(opts) { return call("signal.getGgwave", {}, opts); };

    // Open a settings screen (SETTINGS_SCREENS, default "settings"). Returns { opened, screen }.
    d.openSettings = function(screen, opts) {
        var p = {};
        if (screen) p.screen = screen;
        return call("device.openSettings", p, opts);
    };

    // Recent text messages, newest first: [{ id, address, date, box, read, body, bodyTruncated }].
    // options: limit 1..20 (default 5), box "inbox" (default), "sent" or "all",
    // includeBody (default true; a body is cut at 500 characters).
    // Throws PERMISSION_DENIED until reading SMS is allowed on the phone.
    d.getRecentSms = function(options, opts) {
        options = options || {};
        var r = call("sms.getRecent", { limit: options.limit, box: options.box, includeBody: options.includeBody }, opts);
        return (r && r.messages) || [];
    };

    // Open an http or https address in the phone's browser. Returns { opened, url }.
    d.openUrl = function(url, opts) { return call("web.openUrl", { url: String(url) }, opts); };

    // One HTTPS request made by the phone itself, with no browser. Returns
    // { status, url, redirects, headers, contentType, bodyEncoding ("utf8" or "base64"), body,
    // bytes, truncated, elapsedMs }. options: method "GET" (default), "HEAD", "POST", "PUT" or
    // "DELETE"; headers { name: value } (at most 20); body (POST, PUT or DELETE only, up to
    // 32768 characters); bodyEncoding "utf8" (default) or "base64"; timeoutMs 1000..30000
    // (default 15000); maxBytes 0..32768 (default 16384): the body is cut there and
    // `truncated` says so; followRedirects (default true, at most 5). Only https addresses on
    // public networks; an HTTP error status such as 404 is a result, not an exception.
    // compress "auto" (default) lets the phone send a body that shrinks deflated (zlib, in
    // base64), which is inflated here: the result then reads as it would have uncompressed,
    // with compression "deflate" and decompressed true. compress "none" asks for it plain;
    // decompress false returns it still deflated, with inflatedEncoding saying what it holds.
    // render true opens the page in a hidden WebView on the phone, lets its scripts run and
    // returns the finished HTML (GET only, no body, redirects always followed), with rendered
    // true, title, ready ("selector", "idle" or "timeout"), htmlBytes and, when the page
    // itself failed, status. With render: waitFor, a CSS selector to wait for; idleMs
    // 0..10000 (default 500), how long the network must stay quiet after the page loaded;
    // timeoutMs is the most it waits; maxBytes up to 1 MiB in the result (default 1 MiB,
    // cut further to fit); target "gateway" keeps up to 20 MiB of HTML in R2 and returns
    // `file` (with its downloadUrl) instead of `body`.
    d.fetch = function(url, options, opts) {
        options = options || {};
        var t = (typeof options.timeoutMs === "number") ? options.timeoutMs : 15000;
        // A rendered page also takes time to read out and, for the gateway, to upload.
        if (options.render === true) t += 30000;
        var r = call("web.fetch", {
            url: String(url), method: options.method, headers: options.headers, body: options.body,
            bodyEncoding: options.bodyEncoding, timeoutMs: options.timeoutMs, maxBytes: options.maxBytes,
            followRedirects: options.followRedirects, compress: options.compress,
            render: options.render, waitFor: options.waitFor, idleMs: options.idleMs, target: options.target
        }, withWait(opts, t));
        return options.decompress === false ? r : inflateFetchResult(r);
    };

    d.submit = function(method, params, opts) { return gw.submit(deviceId, method, params, opts); };
    d.status = function(jobId) { return gw.status(deviceId, jobId); };
    d.cancel = function(jobId) { return gw.cancel(deviceId, jobId); };
    d.revoke = function() { return gw.revokeDevice(deviceId); };

    // This device's job history (see gw.history).
    d.history = function(opts) {
        var o = {};
        if (opts) for (var k in opts) if (hasOwn(opts, k)) o[k] = opts[k];
        o.deviceId = deviceId;
        return gw.history(o);
    };

    return d;
}

exports.connect = connect;
exports.GenisysError = GenisysError;
exports.Reason = Reason;
exports.METHODS = METHODS;
exports.SENSOR_TYPES = SENSOR_TYPES;
exports.MEDIA_ACTIONS = MEDIA_ACTIONS;
exports.AUDIO_STREAMS = AUDIO_STREAMS;
exports.SETTINGS_SCREENS = SETTINGS_SCREENS;
exports.CALL_TYPES = CALL_TYPES;
exports.FILE_ROOTS = FILE_ROOTS;
exports.RINGER_MODES = RINGER_MODES;
exports.DND_MODES = DND_MODES;
exports.HISTORY_STATUSES = HISTORY_STATUSES;
exports.REPORT_KINDS = REPORT_KINDS;
exports.EVENT_KINDS = EVENT_KINDS;
exports.GGWAVE_PROTOCOLS = GGWAVE_PROTOCOLS;
exports.PROTOCOL = PROTOCOL;
exports.normalizeBaseUrl = normalizeBaseUrl;
exports.inflateFetchResult = inflateFetchResult;
exports.zlibInflate = zlibInflate;

exports.VERSIONINFO = "WelsonJS Genisys client (genisys.js) version 2.15";
exports.AUTHOR = "gnh1201@catswords.re.kr";
exports.global = global;
exports.require = global.require;
