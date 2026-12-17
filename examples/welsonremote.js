// welsonremote.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Controls a WelsonRemote host agent through its local control API (lib/welsonremote).
// Start the host first, for example:
//   welsonremote-host.exe --server wss://remote.example.com/ws --accept api --control-port 47800
//
// Usage:
//   cscript app.js examples/welsonremote status             ID, password, pending requests, session
//   cscript app.js examples/welsonremote accept [session]   accept a pending request (default: the oldest)
//   cscript app.js examples/welsonremote reject [session]
//   cscript app.js examples/welsonremote stop               end the active session
//   cscript app.js examples/welsonremote rotate             new one-time password
//   cscript app.js examples/welsonremote watch [seconds]    accept every request that arrives (unattended use)
// Options: --port <n> (default 47800)
//          --token <token>   (default: the host's token file; prefer the file, because other
//                             processes can read command-line arguments)
//          --show-password   print the one-time password in status/rotate output (hidden by default)
//
var WelsonRemote = require("lib/welsonremote");

function main(args) {
    var wr = WelsonRemote.create();
    var positional = [];
    var token = null;
    var showPassword = false;

    args = args || [];
    for (var i = 0; i < args.length; i++) {
        var arg = String(args[i]);
        if (arg === "--port" && i + 1 < args.length) {
            wr.setPort(args[++i]);
        } else if (arg === "--token" && i + 1 < args.length) {
            token = String(args[++i]);
        } else if (arg === "--show-password") {
            showPassword = true;
        } else {
            positional.push(arg);
        }
    }

    var mask = function(pw) {
        return showPassword ? pw : (pw ? "(hidden, use --show-password)" : pw);
    };

    try {
        if (token) wr.setToken(token); else wr.loadTokenFromFile();

        var command = (positional[0] || "status").toLowerCase();
        if (command === "status") {
            var st = wr.getStatus();
            console.info("ID:", st.id, "password:", mask(st.password), "server connected:", st.server_connected);
            console.info("pending requests:", (st.pending_requests || []).length,
                "session:", st.session ? st.session.session_id + " (" + st.session.state + ")" : "none");
        } else if (command === "accept") {
            console.info("accepted:", wr.accept(positional[1]));
        } else if (command === "reject") {
            console.info("rejected:", wr.reject(positional[1]));
        } else if (command === "stop") {
            console.info("stopped:", wr.stopSession());
        } else if (command === "rotate") {
            console.info("new password:", mask(wr.rotatePassword()));
        } else if (command === "watch") {
            var seconds = Number(positional[1] || "3600");
            if (!(seconds > 0 && seconds % 1 === 0)) {
                console.error("watch: the seconds must be a positive integer:", positional[1]);
                return 1;
            }
            var deadline = new Date().getTime() + seconds * 1000;
            while (new Date().getTime() < deadline) {
                var req = wr.waitForRequest(Math.max(0, Math.min(60000, deadline - new Date().getTime())), 1000);
                if (!req) continue;
                try {
                    console.info("accepted:", wr.accept(req.session_id));
                } catch (e) {
                    // Another controller may have accepted or rejected it first, or it expired.
                    console.warn("could not accept", req.session_id + ":", e.message);
                }
            }
        } else {
            console.error("unknown command:", command);
            return 1;
        }
    } catch (e) {
        console.error("WelsonRemote control failed:", e.message);
        return 1;
    }
    return 0;
}

exports.main = main;
