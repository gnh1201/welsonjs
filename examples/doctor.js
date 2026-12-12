// doctor.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Read-only check of the WelsonJS runtime environment, for bug reports.
//
// Usage:
//   cscript app.js examples/doctor                  readable summary
//   cscript app.js examples/doctor --json           JSON output
//   cscript app.js examples/doctor --skip-launcher  do not probe WelsonJS.Launcher (localhost:3000)
//
var DOCTOR = require("lib/doctor");

function _writeRaw(text) {
    // console.log() adds a "[*] " prefix to every line; write the report unprefixed
    if (typeof WScript !== "undefined") {
        try {
            WScript.StdOut.WriteLine(text);
            return;
        } catch (e) {}
        // wscript.exe has no standard output: show the report in a message box
        try {
            WScript.Echo(text);
            return;
        } catch (e) {}
    }
    console.log(text);
}

function main(args) {
    var asJSON = false;
    var options = {};

    args = args || [];
    for (var i = 0; i < args.length; i++) {
        var arg = String(args[i]).toLowerCase();
        if (arg === "--json") {
            asJSON = true;
        } else if (arg === "--skip-launcher") {
            options.skipLauncher = true;
        }
    }

    var result = DOCTOR.diagnose(options);
    _writeRaw(asJSON ? DOCTOR.formatJSON(result) : DOCTOR.formatText(result));

    // no return value: app.js would log "Exit 0 caused" after the report
}

exports.main = main;
