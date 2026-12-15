// remotecontrol.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Remote desktop host for WelsonJS (WSH JScript, ES3), in the manner of TeamViewer:
// this machine shares its screen and takes mouse and keyboard input from a viewer
// (app/remotecontrol/index.html) that runs in any modern web browser.
//
//   Host (this file, cscript)                       Viewer (browser)
//   lib/httpserver.js  <---- HTTP (pull frames, ----  app/remotecontrol/index.html
//        |                  push input batches)
//   app/assets/ps1/remotecontrol-agent.ps1 (one PowerShell process, stdin/stdout):
//        screen capture (GDI+ JPEG), SendInput, clipboard, random secrets
//
// Example:
//   var RC = require("lib/remotecontrol");
//   RC.create({ port: 8765, host: "0.0.0.0" }).start();   // blocks until stopped
//   cscript app.js examples/remotecontrol [port] [host]   // the same, from the console
//
// Requirements (Windows): everything lib/httpserver.js needs (MSWinsock,
// WelsonJS.ManagedObject), Windows PowerShell 5.1 (powershell.exe; the agent is started
// with -ExecutionPolicy Bypass for that one process), and cscript/wscript.
//
// Security model (read before exposing it to a network):
// - It gives full control of the signed-in user's desktop to whoever logs in.
// - A random password is made at start (RNGCryptoServiceProvider) unless one is given,
//   and shown on the host console. By default the host user must also accept every
//   login in a Yes/No dialog (confirm: true); it is denied after 30 s without an answer.
// - One session at a time. The session token is bound to the viewer's IP address and
//   expires after sessionTimeout ms without requests. Five wrong passwords from one
//   address lock that address out for five minutes.
// - The transport is plain HTTP: password, screen and keystrokes are NOT encrypted.
//   The default bind address is 127.0.0.1. For other machines, bind to a LAN address on
//   a trusted network, or keep 127.0.0.1 and reach it through an encrypted tunnel
//   (SSH port forwarding, Cloudflare Tunnel, a VPN). Allow the port in the firewall only
//   if needed.
// - It runs as the signed-in user: it cannot see or control the secure desktop (UAC
//   prompts, Ctrl+Alt+Del) or the lock screen, nor elevated windows unless it runs elevated.

var HTTPServer = require("lib/httpserver");

var DEFAULTS = {
    port: 8765,
    host: "127.0.0.1",
    password: null,              // null: random, shown on the console
    passwordLength: 9,
    confirm: true,               // ask the host user to accept each login
    confirmTimeout: 30,          // seconds; no answer = deny
    viewOnly: false,             // true: no input or clipboard from the viewer
    allowClipboard: true,
    sessionTimeout: 600000,      // ms without requests before the session ends
    quality: 60,                 // default JPEG quality (viewer may ask 10-95)
    scale: 1,                    // default scale (viewer may ask 0.25-1)
    maxLoginFailures: 5,
    lockoutTime: 300000,         // ms
    agentPath: "app\\assets\\ps1\\remotecontrol-agent.ps1",
    wwwRoot: "app\\remotecontrol",
    verbose: false
};

var PASSWORD_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";   // no 0/o, 1/l/i
var TOKEN_ALPHABET = "0123456789abcdef";
var BASE64_RE = /^[A-Za-z0-9+\/]*={0,2}$/;

function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
function now() { return new Date().getTime(); }

function clampNumber(value, min, max, fallback) {
    var n = parseFloat(value);
    if (isNaN(n)) return fallback;
    return n < min ? min : (n > max ? max : n);
}

function safeEqual(a, b) {
    a = String(a); b = String(b);
    var diff = a.length ^ b.length;
    for (var i = 0; i < a.length && i < b.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}

function absolutePath(path) {
    return CreateObject("Scripting.FileSystemObject").GetAbsolutePathName(path);
}

// ----------------------------------------------------------------------------
// Agent: the PowerShell helper process
// ----------------------------------------------------------------------------

function Agent(scriptPath) {
    this.scriptPath = scriptPath;
    this.exec = null;
    this.screen = null;   // {left, top, width, height}
}

Agent.prototype.start = function() {
    var fso = CreateObject("Scripting.FileSystemObject");
    var path = absolutePath(this.scriptPath);
    if (!fso.FileExists(path)) throw new Error("Remote control agent not found: " + path);
    var cmd = "powershell.exe -NoLogo -NoProfile -NonInteractive -Sta -ExecutionPolicy Bypass -File \"" + path + "\"";
    this.exec = CreateObject("WScript.Shell").Exec(cmd);
    var p = this.call("HELLO").split(" ");
    this.screen = { left: parseInt(p[1], 10), top: parseInt(p[2], 10), width: parseInt(p[3], 10), height: parseInt(p[4], 10) };
    return this;
};

Agent.prototype.ensureRunning = function() {
    if (!this.exec) throw new Error("The agent is not started");
    if (this.exec.Status !== 0) {
        var err = "";
        try { err = this.exec.StdErr.ReadAll(); } catch (e) {}
        throw new Error("The agent has exited" + (err ? ": " + err : ""));
    }
};

Agent.prototype.read = function() {
    if (this.exec.StdOut.AtEndOfStream) {
        // the output closed: wait a little for the process to end, to report its error
        for (var i = 0; i < 20 && this.exec.Status === 0 && typeof WScript !== "undefined"; i++) WScript.Sleep(50);
        this.ensureRunning();
        throw new Error("The agent closed its output");
    }
    var answer = String(this.exec.StdOut.ReadLine());
    if (answer.substring(0, 4) === "ERR ") throw new Error("Agent: " + answer.substring(4));
    return answer;
};

Agent.prototype.call = function(line) {
    this.ensureRunning();
    this.exec.StdIn.WriteLine(line);
    return this.read();
};

// Sends several commands, then reads their answers (one round trip for an input batch).
Agent.prototype.callMany = function(lines) {
    var i, errors = [];
    if (lines.length === 0) return errors;
    this.ensureRunning();
    for (i = 0; i < lines.length; i++) this.exec.StdIn.WriteLine(lines[i]);
    for (i = 0; i < lines.length; i++) {
        try { this.read(); } catch (e) { errors.push(e.message); }
    }
    return errors;
};

Agent.prototype.secret = function(length, alphabet) {
    return this.call("SECRET " + length + " " + alphabet).substring(3);
};

Agent.prototype.stop = function() {
    if (!this.exec) return;
    try {
        if (this.exec.Status === 0) {
            this.exec.StdIn.WriteLine("BYE");
            this.exec.StdIn.Close();
        }
    } catch (e) {}
    try { if (this.exec.Status === 0) this.exec.Terminate(); } catch (e) {}
    this.exec = null;
};

// ----------------------------------------------------------------------------
// RemoteControl: the host
// ----------------------------------------------------------------------------

function RemoteControl(options) {
    var k;
    this.options = {};
    for (k in DEFAULTS) if (hasOwn(DEFAULTS, k)) this.options[k] = DEFAULTS[k];
    if (options) for (k in options) if (hasOwn(options, k) && typeof options[k] !== "undefined") this.options[k] = options[k];
    this.agent = new Agent(this.options.agentPath);
    this.server = null;
    this.password = null;
    this.session = null;     // {token, ip, since, last}
    this.failures = {};      // ip -> {count, until}
}

RemoteControl.prototype.log = function(message) {
    console.log("[remotecontrol] " + message);
};

RemoteControl.prototype.endSession = function(reason) {
    if (!this.session) return;
    this.log("Session from " + this.session.ip + " ended (" + reason + ")");
    this.session = null;
};

// Throws 401 unless the request carries the token of the live session from its address.
RemoteControl.prototype.authorize = function(req) {
    var s = this.session;
    if (s && now() - s.last > this.options.sessionTimeout) { this.endSession("timeout"); s = null; }
    var token = req.header("x-rc-token") || "";
    if (!s || !token || !safeEqual(token, s.token) || req.remoteAddress !== s.ip) {
        throw new HTTPServer.HttpError(401, "Not logged in");
    }
    s.last = now();
    return s;
};

RemoteControl.prototype.askHost = function(ip) {
    if (!this.options.confirm) return true;
    // 4 Yes/No + 32 question + 4096 system modal; 6 = Yes, -1 = timed out
    var text = "A remote viewer at " + ip + " wants to control this computer.\n\n"
        + "Allow it to see your screen and use your mouse and keyboard?"
        + (this.session ? "\n\n(The current session from " + this.session.ip + " will end.)" : "");
    var answer = CreateObject("WScript.Shell").Popup(text, this.options.confirmTimeout, "WelsonJS Remote Control", 4 + 32 + 4096);
    return answer === 6;
};

RemoteControl.prototype.login = function(req, res) {
    var ip = req.remoteAddress, t = now(), body = {};
    var f = this.failures[ip];
    if (f && f.until > t) throw new HTTPServer.HttpError(429, "Too many failed logins; try again later");
    try { body = req.json() || {}; } catch (e) { throw new HTTPServer.HttpError(400, "Invalid JSON"); }

    if (!safeEqual(String(body.password || ""), this.password)) {
        if (!f || (f.until && f.until <= t)) f = this.failures[ip] = { count: 0, until: 0 };
        f.count++;
        if (f.count >= this.options.maxLoginFailures) { f.until = t + this.options.lockoutTime; f.count = 0; }
        this.log("Wrong password from " + ip);
        throw new HTTPServer.HttpError(403, "Wrong password");
    }
    delete this.failures[ip];

    this.log("Login request from " + ip + (this.options.confirm ? ", waiting for the host user" : ""));
    if (!this.askHost(ip)) {
        this.log("Login from " + ip + " was denied by the host user");
        throw new HTTPServer.HttpError(403, "The host user denied the connection");
    }
    if (this.session) this.endSession("replaced");
    this.session = { token: this.agent.secret(32, TOKEN_ALPHABET), ip: ip, since: t, last: now() };
    this.log("Session started from " + ip);
    res.json({
        token: this.session.token,
        screen: this.agent.screen,
        viewOnly: !!this.options.viewOnly,
        clipboard: !!this.options.allowClipboard && !this.options.viewOnly,
        quality: this.options.quality,
        scale: this.options.scale
    });
};

// GET /api/frame?q=60&s=1&f=0 -> 200 "w h base64jpeg" (text/plain) or 204 when unchanged.
// Plain text, not JSON: stringifying a large string is slow on JScript's json2.
// The agent also reports the virtual screen of each capture, so input keeps mapping onto
// the right pixels after a resolution or monitor change.
RemoteControl.prototype.frame = function(req, res) {
    this.authorize(req);
    var q = Math.round(clampNumber(req.query.q, 10, 95, this.options.quality));
    var s = clampNumber(req.query.s, 0.25, 1, this.options.scale);
    var answer = this.agent.call("CAP " + q + " " + s + " " + (req.query.f === "1" ? "1" : "0"));
    if (answer === "SAME") { res.status(204); return res.end(); }
    // "IMG <w> <h> <left> <top> <width> <height> <base64>"
    var p = answer.split(" ", 7), n = 0, k;
    if (p.length < 7) throw new Error("Unexpected capture answer from the agent");
    for (k = 0; k < 7; k++) n += p[k].length + 1;
    var left = parseInt(p[3], 10), top = parseInt(p[4], 10), width = parseInt(p[5], 10), height = parseInt(p[6], 10);
    if (p[0] !== "IMG" || isNaN(left) || isNaN(top) || !(width > 0) || !(height > 0)) {
        throw new Error("Unexpected capture answer from the agent");
    }
    this.agent.screen = { left: left, top: top, width: width, height: height };
    res.setHeader("Content-Type", "text/plain; charset=us-ascii");
    res.end(p[1] + " " + p[2] + " " + answer.substring(n));
};

// Viewer coordinates are 0..65535 across the shared screen.
RemoteControl.prototype.toScreen = function(x, y) {
    var sc = this.agent.screen;
    var nx = Math.round(clampNumber(x, 0, 65535, 0) * (sc.width - 1) / 65535);
    var ny = Math.round(clampNumber(y, 0, 65535, 0) * (sc.height - 1) / 65535);
    return (sc.left + nx) + " " + (sc.top + ny);
};

// POST /api/input [{t:"m",x,y}, {t:"b",b:"l|r|m",d:1|0}, {t:"w",d}, {t:"h",d},
//                  {t:"k",vk,d:1|0,e:1|0}, {t:"x",s:base64utf8}]
RemoteControl.prototype.input = function(req, res) {
    this.authorize(req);
    if (this.options.viewOnly) throw new HTTPServer.HttpError(403, "View only");
    var events;
    try { events = req.json(); } catch (e) { throw new HTTPServer.HttpError(400, "Invalid JSON"); }
    if (!events || typeof events.length !== "number") throw new HTTPServer.HttpError(400, "Expected an array");
    if (events.length > 500) throw new HTTPServer.HttpError(413, "Too many events");

    var lines = [], i, ev, vk;
    for (i = 0; i < events.length; i++) {
        ev = events[i];
        if (!ev) continue;
        switch (ev.t) {
            case "m": lines.push("MOVE " + this.toScreen(ev.x, ev.y)); break;
            case "b":
                if (ev.b !== "l" && ev.b !== "r" && ev.b !== "m") break;
                lines.push("BTN " + ev.b + (ev.d ? " down" : " up"));
                break;
            case "w": lines.push("WHEEL " + Math.round(clampNumber(ev.d, -1200, 1200, 0))); break;
            case "h": lines.push("HWHEEL " + Math.round(clampNumber(ev.d, -1200, 1200, 0))); break;
            case "k":
                vk = Math.round(clampNumber(ev.vk, 1, 254, 0));
                if (vk > 0) lines.push("KEY " + vk + (ev.d ? " down " : " up ") + (ev.e ? "1" : "0"));
                break;
            case "x":
                if (typeof ev.s === "string" && ev.s.length <= 65536 && ev.s.length % 4 === 0 && BASE64_RE.test(ev.s)) lines.push("TEXT " + ev.s);
                break;
        }
    }
    var errors = this.agent.callMany(lines);
    if (errors.length > 0) this.log("Input errors: " + errors[0]);
    res.status(204);
    res.end();
};

RemoteControl.prototype.clipboard = function(req, res) {
    this.authorize(req);
    if (this.options.viewOnly || !this.options.allowClipboard) throw new HTTPServer.HttpError(403, "Clipboard is disabled");
    res.setHeader("Content-Type", "text/plain; charset=us-ascii");
    if (req.method === "POST") {
        var data = HTTPServer._internal.utf8Decode(req.body).replace(/^\s+|\s+$/g, "");
        if (data.length > 1048576 || data.length % 4 !== 0 || !BASE64_RE.test(data)) throw new HTTPServer.HttpError(400, "Expected Base64 text");
        this.agent.call("CLIPSET " + data);
        res.status(204);
        return res.end();
    }
    res.end(this.agent.call("CLIPGET").substring(3));
};

RemoteControl.prototype.buildServer = function() {
    var self = this;
    var server = HTTPServer.createServer({ verbose: this.options.verbose });

    server.addEventListener("request", function(e) {
        e.response.setHeader("Cache-Control", "no-store");
        e.response.setHeader("X-Content-Type-Options", "nosniff");
        e.response.setHeader("X-Frame-Options", "DENY");
        e.response.setHeader("Referrer-Policy", "no-referrer");
    });
    server.addEventListener("error", function(e) {
        var msg = e.message || (e.error && (e.error.message || e.error.description)) || "";
        console.error("[remotecontrol] HTTP server error: " + msg);
    });

    server.get("/api/hello", function(req, res) {
        res.json({ name: "WelsonJS Remote Control", version: exports.VERSIONINFO, loggedIn: !!self.session });
    });
    server.post("/api/login", function(req, res) { self.login(req, res); });
    server.post("/api/logout", function(req, res) {
        self.authorize(req);
        self.endSession("logout");
        res.status(204); res.end();
    });
    server.get("/api/frame", function(req, res) { self.frame(req, res); });
    server.post("/api/input", function(req, res) { self.input(req, res); });
    server.get("/api/clipboard", function(req, res) { self.clipboard(req, res); });
    server.post("/api/clipboard", function(req, res) { self.clipboard(req, res); });
    server.serveStatic("/", absolutePath(this.options.wwwRoot));
    return server;
};

RemoteControl.prototype.printBanner = function() {
    var o = this.options, urls = [], ips = [];
    if (o.host === "0.0.0.0" || o.host === "") {
        try { ips = this.agent.call("IPS").substring(3).split(","); } catch (e) {}
        for (var i = 0; i < ips.length; i++) if (ips[i]) urls.push("http://" + ips[i] + ":" + o.port + "/");
        urls.push("http://127.0.0.1:" + o.port + "/");
    } else {
        urls.push("http://" + o.host + ":" + o.port + "/");
    }
    var sc = this.agent.screen;
    console.log("============================================================");
    console.log(" WelsonJS Remote Control is ready");
    console.log("   Open in a browser : " + urls.join("  "));
    console.log("   Password          : " + this.password);
    console.log("   Screen            : " + sc.width + "x" + sc.height + (o.viewOnly ? " (view only)" : ""));
    console.log("   Host confirmation : " + (o.confirm ? "on" : "OFF"));
    console.log(" Plain HTTP: use it on a trusted network or through a tunnel.");
    console.log(" Press Ctrl+C to stop.");
    console.log("============================================================");
};

// Starts the agent and the server, then runs the server loop (blocks until stop()).
RemoteControl.prototype.start = function() {
    this.agent.start();
    try {
        this.password = this.options.password ? String(this.options.password)
            : this.agent.secret(this.options.passwordLength, PASSWORD_ALPHABET);
        this.server = this.buildServer();
        this.server.listen(this.options.port, this.options.host);
        this.printBanner();
        this.server.run();
    } finally {
        this.agent.stop();
    }
};

RemoteControl.prototype.stop = function() {
    this.endSession("host stopped");
    if (this.server) this.server.close();
};

exports.VERSIONINFO = "Remote Control (remotecontrol.js) version 0.1.0";
exports.AUTHOR = "gnh1201@catswords.re.kr";
exports.global = global;
exports.require = global.require;

exports.DEFAULTS = DEFAULTS;
exports.RemoteControl = RemoteControl;
exports.Agent = Agent;
exports.create = function(options) {
    return new RemoteControl(options);
};

// Module Added By Ephinence A. Kwon
