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
// Options: --port <n> (default 47800), --token <token> (default: the host's token file)
//
var WelsonRemote = require("lib/welsonremote");

function main(args) {
    var wr = WelsonRemote.create();
    var positional = [];
    var token = null;

    args = args || [];
    for (var i = 0; i < args.length; i++) {
        var arg = String(args[i]);
        if (arg === "--port" && i + 1 < args.length) {
            wr.setPort(args[++i]);
        } else if (arg === "--token" && i + 1 < args.length) {
            token = String(args[++i]);
        } else {
            positional.push(arg);
        }
    }

    try {
        if (token) wr.setToken(token); else wr.loadTokenFromFile();

        var command = (positional[0] || "status").toLowerCase();
        if (command === "status") {
            var st = wr.getStatus();
            console.info("ID:", st.id, "password:", st.password, "server connected:", st.server_connected);
            console.info("pending requests:", (st.pending_requests || []).length,
                "session:", st.session ? st.session.session_id + " (" + st.session.state + ")" : "none");
        } else if (command === "accept") {
            console.info("accepted:", wr.accept(positional[1]));
        } else if (command === "reject") {
            console.info("rejected:", wr.reject(positional[1]));
        } else if (command === "stop") {
            console.info("stopped:", wr.stopSession());
        } else if (command === "rotate") {
            console.info("new password:", wr.rotatePassword());
        } else if (command === "watch") {
            var seconds = parseInt(positional[1] || "3600", 10);
            var deadline = new Date().getTime() + seconds * 1000;
            while (new Date().getTime() < deadline) {
                var req = wr.waitForRequest(Math.min(60000, deadline - new Date().getTime()), 1000);
                if (req) console.info("accepted:", wr.accept(req.session_id));
            }
        } else {
            console.error("unknown command:", command);
        }
    } catch (e) {
        console.error("WelsonRemote control failed:", e.message);
    }
}

exports.main = main;
