// com-probe.js
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Checks lib/ modules against the real COM objects and programs of Windows: WMI,
// Task Scheduler, ADODB, cmd.exe and PowerShell. Windows only; see README.md.
// It changes nothing: it reads, runs echo-like commands and writes two files in
// %TEMP% that it deletes again. No window is opened and nothing is elevated.
//
// Usage (from the WelsonJS folder, with app/assets restored):
//   cscript app.js tests/windows/com-probe
var passed = 0, failed = 0;
function check(ok, name, detail) {
    if (ok) { passed++; WScript.StdOut.WriteLine("ok   " + name); }
    else { failed++; WScript.StdOut.WriteLine("FAIL " + name + (detail ? ": " + detail : "")); }
}
function attempt(name, f) {
    try { f(); } catch (e) { check(false, name, "threw " + (e.message || e.description || e)); }
}

function main(args) {
    var fso = new ActiveXObject("Scripting.FileSystemObject");
    var tmp = fso.GetSpecialFolder(2).Path;

    attempt("fsm: require", function() {
        var FSM = require("lib/fsm");
        check(typeof FSM === "object" && FSM !== null, "fsm: require");
    });

    attempt("system: getPIDList (WMI)", function() {
        var SYS = require("lib/system");
        var pids = SYS.getPIDList();
        check(pids.length > 0 && typeof pids[0] === "number", "system: getPIDList (WMI)", "got " + pids.length);
    });

    attempt("wmi: execQuery", function() {
        var WMI = require("lib/wmi");
        var os = WMI.execQuery("SELECT Caption FROM Win32_OperatingSystem").fetch().get("Caption");
        check(/Windows/.test(os), "wmi: execQuery", os);
    });

    attempt("wmi: setClass + method (StdRegProv.GetStringValue)", function() {
        var WMI = require("lib/wmi");
        var v = WMI.setClass("StdRegProv").setMethod("GetStringValue").setParameters({
            hDefKey: 0x80000002,
            sSubKeyName: "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion",
            sValueName: "ProductName"
        }).execute().get("sValue");
        check(/Windows/.test(v), "wmi: setClass + method (StdRegProv.GetStringValue)", v);
    });

    attempt("task-scheduler: connect + root folder", function() {
        var TS = require("lib/task-scheduler");
        var service = TS.connect();
        check(TS.getRootFolder(service).Path === "\\", "task-scheduler: connect + root folder");
    });

    // a binary value: "hello" in UTF-8
    var bin = (function() {
        var s = new ActiveXObject("ADODB.Stream");
        s.Type = 2; s.Charset = "utf-8"; s.Open(); s.WriteText("hello");
        s.Position = 0; s.Type = 1; s.Position = 3;  // skip the UTF-8 BOM
        var b = s.Read(); s.Close(); return b;
    })();

    attempt("file: writeBinaryFile", function() {
        var FILE = require("lib/file");
        var p = tmp + "\\welsonjs-probe-" + new Date().getTime() + ".bin";
        FILE.writeBinaryFile(p, bin);
        var ok = fso.FileExists(p) && fso.GetFile(p).Size === 5;
        if (fso.FileExists(p)) fso.DeleteFile(p);
        check(ok, "file: writeBinaryFile");
    });

    attempt("db: blob2Text and saveBlob (fabricated recordset)", function() {
        var DB = require("lib/db");
        var rs = new ActiveXObject("ADODB.Recordset");
        rs.Fields.Append("b", 205, 100);  // adLongVarBinary
        rs.Open();
        rs.AddNew();
        rs.Fields("b").AppendChunk(bin);
        rs.Update();
        check(DB.blob2Text(rs.Fields("b").Value, "utf-8") === "hello", "db: blob2Text");
        var p = tmp + "\\welsonjs-probe-" + new Date().getTime() + ".blob";
        DB.saveBlob(p, rs.Fields("b").Value);
        var ok = fso.FileExists(p) && fso.GetFile(p).Size === 5;
        if (fso.FileExists(p)) fso.DeleteFile(p);
        check(ok, "db: saveBlob");
        rs.Close();
    });

    attempt("db: open with a bad connection string throws", function() {
        var DB = require("lib/db");
        var threw = false;
        try { DB.open("Provider=NoSuchProvider.1;"); } catch (e) { threw = true; }
        check(threw, "db: open with a bad connection string throws");
    });

    attempt("shell: exec quotes & and |", function() {
        var SHELL = require("lib/shell");
        var out = String(SHELL.exec(["cmd", "/c", "echo", "a&b|c"]));
        check(out.indexOf("a&b|c") > -1, "shell: exec quotes & and |", out);
    });

    attempt("powershell: execCommand with | in an element", function() {
        var PS = require("lib/powershell");
        var out = String(PS.execCommand(["Write-Output", "a|b c"]));
        check(/a\|b c/.test(out), "powershell: execCommand with | in an element", out);
    });

    attempt("powershell: a URL with U+2019 stays one -Uri literal", function() {
        var PS = require("lib/powershell");
        // nothing listens on port 9, so the request fails at once; the rest must not run
        var out = String(PS.create().loadURI("https://127.0.0.1:9/a\u2019).Content; Write-Output INJECTED; (\u2019b").exec());
        check(out.indexOf("INJECTED") < 0, "powershell: a URL with U+2019 stays one -Uri literal", out);
    });

    attempt("powershell: a malformed data: URI does not throw", function() {
        var PS = require("lib/powershell");
        PS.create().loadURI("data:text/plain,100%");
        check(true, "powershell: a malformed data: URI does not throw");
    });

    attempt("powershell: the runAs command line, run without elevation", function() {
        // the command runAs() runs, with Write-Output in place of Start-Process: it prints the
        // argument that Start-Process would get, which must be the whole cmd command line
        var PS = require("lib/powershell");
        var o = PS.create().loadCommand(["Write-Output", "a b", "c&d"]);
        var cmd = o.runAsCommand();
        var out = String(PS.create().loadCommand(["Write-Output", cmd[2]]).exec()).replace(/[\r\n]+$/, "");
        check(cmd[0] === "Start-Process" && cmd[1] === "cmd" && cmd[3] === "-Verb" && cmd[4] === "RunAs" &&
            out === cmd[2] && out.indexOf("/q /c powershell.exe") === 0 && out.indexOf("c&d") > 0,
            "powershell: the runAs command line, run without elevation", out);
    });

    attempt("powershell: a comma or a leading @ in an element stays one literal", function() {
        var PS = require("lib/powershell");
        var out = String(PS.create().loadCommand(["Write-Output", "a,b", "@x"]).exec()).replace(/\r/g, "");
        check(out.indexOf("a,b\n@x") >= 0, "powershell: a comma or a leading @ in an element stays one literal", out);
    });

    attempt("powershell: a word that looks like a number stays a string", function() {
        var PS = require("lib/powershell");
        var out = String(PS.create().loadCommand(["Write-Output", "0x1F", "1e3", "2gb"]).exec()).replace(/\r/g, "");
        check(out.indexOf("0x1F\n1e3\n2gb") >= 0, "powershell: a word that looks like a number stays a string", out);
    });

    attempt("powershell: a URL that is not https is not run", function() {
        var PS = require("lib/powershell");
        var threw = false;
        try { PS.create().loadURI("http://127.0.0.1:9/x").exec(); } catch (e) { threw = /https/.test(e.message); }
        check(threw, "powershell: a URL that is not https is not run");
    });

    attempt("powershell: after a malformed data: URI, exec() runs nothing", function() {
        var PS = require("lib/powershell");
        var o = PS.create().loadCommand("Write-Output EARLIER").loadURI("data:text/plain,100%");
        var out = "", threw = false;
        try { out = String(o.exec()); } catch (e) { threw = true; }
        check(threw && out.indexOf("EARLIER") < 0, "powershell: after a malformed data: URI, exec() runs nothing", out);
    });

    attempt("powershell: a script with double quotes runs", function() {
        var PS = require("lib/powershell");
        var out = String(PS.create().load('$x = "a & b | c"; Write-Output "[$x] " ("한글".Length)').exec()).replace(/\r/g, "");
        check(out.indexOf("[a & b | c] ") >= 0 && /^2$/m.test(out), "powershell: a script with double quotes runs", out);
        out = String(PS.create().loadURI("data:,Write-Output%20%22hi%22").exec());
        check(out.indexOf("hi") >= 0, "powershell: a data: URI with double quotes runs", out);
    });

    attempt("powershell: a percent-encoded base64 data: URI decodes", function() {
        var PS = require("lib/powershell");
        // "Write-Output 'ok?>'" is V3JpdGUtT3V0cHV0ICdvaz8+Jw== in base64; + and = given as %2B and %3D
        var out = String(PS.create().loadURI("data:;base64,V3JpdGUtT3V0cHV0ICdvaz8%2BJw%3D%3D").exec());
        check(out.indexOf("ok?>") >= 0, "powershell: a percent-encoded base64 data: URI decodes", out);
    });

    WScript.StdOut.WriteLine(passed + " passed, " + failed + " failed");
    return failed > 0 ? 1 : undefined;
}

exports.main = main;
