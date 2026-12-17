// welsonremote.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Client of the WelsonRemote host agent's local control API
// (https://github.com/avelankwon/WelsonRemote, crates/host/src/control.rs).
// The host listens on 127.0.0.1 only when started with --control-port, and every
// request carries "Authorization: Bearer <token>". Without --control-token the host
// writes a new token at each start to %LOCALAPPDATA%\WelsonRemote\control-token.
// Only GET and POST are used, so the MSXML engine of lib/http works.
//
// Responses are JSON: {ok: true, ...} or {ok: false, error: "..."}.
//   GET  /api/v1/status            id, password, server_connected, accept_mode,
//                                  pending_requests [{session_id, received_at}], session
//   POST /api/v1/requests/accept   {session_id} (optional: the oldest pending request)
//   POST /api/v1/requests/reject   {session_id} (optional: the oldest pending request)
//   POST /api/v1/session/stop
//   POST /api/v1/password/rotate   -> {password}

var HTTP = require("lib/http");

function WelsonRemote() {
    this.baseUrl = "http://127.0.0.1:47800";
    this.token = "";
    this.lastError = null;

    this.create = function() {
        return this;
    };

    // The control API listens on the loopback interface only. Any other host is refused,
    // so the bearer token is never sent off this computer.
    this.setBaseUrl = function(url) {
        if (!url) throw new Error("Base URL is required");
        var u = String(url).replace(/\/+$/, "");
        if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/i.test(u)) {
            throw new Error("Base URL must be a loopback address (http://127.0.0.1:<port>): " + url);
        }
        this.baseUrl = u;
        return this;
    };

    this.setPort = function(port) {
        var text = String(port).replace(/^\s+|\s+$/g, "");
        var n = /^\d{1,5}$/.test(text) ? parseInt(text, 10) : NaN;
        if (!(n > 0 && n < 65536)) throw new Error("Invalid port: " + port);
        return this.setBaseUrl("http://127.0.0.1:" + n);
    };

    this.setToken = function(token) {
        this.token = String(token || "").replace(/^\s+|\s+$/g, "");
        return this;
    };

    // The token file the host writes when it is started without --control-token.
    this.getDefaultTokenPath = function() {
        var SYS = require("lib/system");
        return SYS.getEnvString("LOCALAPPDATA") + "\\WelsonRemote\\control-token";
    };

    this.loadTokenFromFile = function(path) {
        var FILE = require("lib/file");
        var p = path || this.getDefaultTokenPath();
        if (!FILE.fileExists(p)) throw new Error("Token file not found: " + p);
        return this.setToken(FILE.readFile(p, FILE.CdoCharset.CdoUTF_8));
    };

    this._request = function(method, path, body) {
        if (!this.token) throw new Error("A token is required: call setToken() or loadTokenFromFile()");
        var client = HTTP.create("MSXML")
            .setIsUseTemplate(false)  // the token is sent as it is
            .setBearerAuth(this.token)
            .setContentType("application/json")
            .setHeader("Cache-Control", "no-cache");
        if (method === "post") client.setRequestBody(body || {});
        var response = client.open(method, this.baseUrl + path).send().responseBody;
        if (typeof response === "string") {
            try {
                response = JSON.parse(response);
            } catch (e) {
                response = null;
            }
        }
        if (!response || response.ok !== true) {
            this.lastError = (response && response.error) ? response.error
                : "WelsonRemote host did not answer: " + method.toUpperCase() + " " + path;
            throw new Error(this.lastError);
        }
        this.lastError = null;
        return response;
    };

    this.getStatus = function() {
        return this._request("get", "/api/v1/status");
    };

    // The 9-digit ID the signaling server gave this host, or null before it registered.
    this.getId = function() {
        return this.getStatus().id || null;
    };

    this.getPassword = function() {
        return this.getStatus().password;
    };

    this.isServerConnected = function() {
        try {
            return this.getStatus().server_connected === true;
        } catch (e) {
            this.lastError = e.message;
            return false;
        }
    };

    // Requests whose password was correct and that wait to be accepted
    // (host started with --accept api or --accept console).
    this.getPendingRequests = function() {
        return this.getStatus().pending_requests || [];
    };

    // The active session ({session_id, state, started_at, width, height, encoder}) or null.
    this.getSession = function() {
        return this.getStatus().session || null;
    };

    this.accept = function(sessionId) {
        return this._request("post", "/api/v1/requests/accept", sessionId ? {"session_id": String(sessionId)} : {}).session_id;
    };

    this.reject = function(sessionId) {
        return this._request("post", "/api/v1/requests/reject", sessionId ? {"session_id": String(sessionId)} : {}).session_id;
    };

    this.stopSession = function() {
        return this._request("post", "/api/v1/session/stop", {}).session_id;
    };

    this.rotatePassword = function() {
        return this._request("post", "/api/v1/password/rotate", {}).password;
    };

    // Milliseconds since the epoch; a separate method so tests can replace the clock.
    this._now = function() {
        return new Date().getTime();
    };

    this._sleep = function(ms) {
        if (typeof sleep === "function") sleep(ms); else WScript.Sleep(ms);
    };

    // Polls until a request waits to be accepted and returns it, or null once timeoutMs
    // (default 60000) of wall-clock time has passed. intervalMs defaults to 1000.
    // Each status request is a blocking local HTTP call, so the last poll can end
    // slightly after the deadline.
    this.waitForRequest = function(timeoutMs, intervalMs) {
        var limit = (typeof timeoutMs === "undefined" || timeoutMs === null) ? 60000 : timeoutMs;
        var step = (typeof intervalMs === "undefined" || intervalMs === null) ? 1000 : intervalMs;
        if (typeof limit !== "number" || !isFinite(limit) || limit < 0) throw new Error("Invalid timeout: " + timeoutMs);
        if (typeof step !== "number" || !isFinite(step) || step <= 0) throw new Error("Invalid interval: " + intervalMs);
        var deadline = this._now() + limit;
        while (true) {
            var pending = this.getPendingRequests();
            if (pending.length > 0) return pending[0];
            var left = deadline - this._now();
            if (left <= 0) return null;
            this._sleep(Math.min(step, left));
        }
    };

    this.getLastError = function() {
        return this.lastError;
    };

    this.create();
}

exports.create = function() {
    return new WelsonRemote();
};
exports.WelsonRemote = WelsonRemote;

exports.VERSIONINFO = "WelsonRemote control API client (welsonremote.js) version 0.1.0";
exports.AUTHOR = "gnh1201@catswords.re.kr";
exports.global = global;
exports.require = global.require;
