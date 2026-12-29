// bootstrap.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
// 
var STD = require("lib/std");
var PS = require("lib/powershell");
var REG = require("lib/registry");
var SYS = require("lib/system");
var SHELL = require("lib/shell");

var appName = "welsonjs";
var isDisabledRegisterURIScheme = false;

function main(args) {
    //console.trace();
    
    // unlock file
    console.log("Starting unlock files...");
    PS.execCommand("dir | Unblock-File");

    // Register HTA file association
    console.log("Registering HTA file association...");
    REG.execFile("app\\assets\\reg\\Default_HTA.reg");

    // Register URI scheme
    if (!isDisabledRegisterURIScheme) {
        console.log("Registering URI scheme...");
        REG.write(REG.HKCR, appName, "", "URL:" + appName, REG.STRING);
        REG.write(REG.HKCR, appName, "URL Protocol", "", REG.STRING);
        REG.write(REG.HKCR, appName + "\\DefaultIcon", "", SYS.getCurrentScriptDirectory() + "\\app\\favicon.ico,0", REG.STRING);
        REG.write(REG.HKCR, appName + "\\shell\\open\\command", "", "cmd.exe /c cscript " + SYS.getCurrentScriptDirectory() + "\\app.js uriloader \"%1\"", REG.STRING);
    } else {
        console.log("Skipped register URI scheme");
    }

    // open web application
    console.log("Trying open GUI...");

    // detect old process
    var processList = SYS.getProcessList();
    for (var i = 0; i < processList.length; i++) {
        try {
            var process = processList[i];
            // welsonjs-hta.exe exits after starting one of these viewers
            if ([
                "welsonjs-hta-mshtml.exe",
                "welsonjs-hta-webview2.exe",
                "welsonjs-hta-edgehtml.exe"
            ].indexOf(process.Caption) > -1) {
                //console.warn("Will be kill process ID:", process.ProcessID);
                //SYS.killProcess(process.ProcessID);
                //sleep(1000);
                STD.alert("Please close the running application (PID: " + process.processID + ")");
                return 0;
            }
        } catch (e) {
            console.warn(e.message);
        }
    }

    // Opening HTML application
    // Use the bundled viewer when it is built, otherwise the system mshta.exe
    var viewer = "bin\\x86\\welsonjs-hta.exe";
    var fso = CreateObject("Scripting.FileSystemObject");
    if (!fso.FileExists(SYS.getCurrentScriptDirectory() + "\\" + viewer)) {
        console.warn(viewer + " not found. Falling back to mshta.exe");
        viewer = "mshta.exe";
    }
    var command = [viewer, "app.hta"];
    if (typeof args !== "undefined") {
        SHELL.run(command.concat(args));
    } else {
        SHELL.run(command);
    }

    // print welcome
    console.log("welcome");
};

//exports.main = __export__(main, "main");
exports.main = main;
