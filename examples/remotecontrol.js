// remotecontrol.js (example)
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Shares this computer's screen, mouse and keyboard with a browser viewer
// (lib/remotecontrol.js; see docs/remotecontrol.md before exposing it to a network).
//
//   cscript app.js examples/remotecontrol [port] [host] [options...]
//
//   port            default 8765
//   host            default 127.0.0.1 (this machine only); 0.0.0.0 for all interfaces
//   --view-only     the viewer can only watch
//   --no-confirm    do not ask the host user to accept each login (unattended access)
//   --no-clipboard  no clipboard transfer
//   --password=...  a fixed password instead of a random one
//
// Then open the printed URL in a browser and enter the password shown here.
var RC = require("lib/remotecontrol");

function main(args) {
    var options = {}, positional = [], i, a;
    for (i = 0; i < args.length; i++) {
        a = String(args[i]);
        if (a === "--view-only") options.viewOnly = true;
        else if (a === "--no-confirm") options.confirm = false;
        else if (a === "--no-clipboard") options.allowClipboard = false;
        else if (a === "--verbose") options.verbose = true;
        else if (a.indexOf("--password=") === 0) options.password = a.substring(11);
        else positional.push(a);
    }
    if (positional[0]) options.port = parseInt(positional[0], 10);
    if (positional[1]) options.host = positional[1];
    if (options.password !== undefined && options.password.length < 8) {
        console.error("The password must have at least 8 characters.");
        return 1;
    }

    RC.create(options).start();
    return 0;
}

exports.main = main;

// Module Added By Ephinence A. Kwon
