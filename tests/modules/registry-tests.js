// registry-tests.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Tests of lib/registry.js. ES3: runs on Node.js and on the WSH JScript engine.
//   node tests/modules/registry-tests.js
//   cscript //nologo tests\modules\registry-tests.js

var GLOBAL = this;
var IS_NODE = typeof process !== "undefined" && typeof WScript === "undefined";
function print(s) { if (IS_NODE) process.stdout.write(s + "\n"); else WScript.Echo(s); }
function readText(path) {
    if (IS_NODE) return require("fs").readFileSync(path, "utf8");
    var fso = new ActiveXObject("Scripting.FileSystemObject");   // the files are ASCII
    var f = fso.OpenTextFile(path, 1);
    var t = f.AtEndOfStream ? "" : f.ReadAll();
    f.Close();
    return t;
}
function repoPath(rel) {
    if (IS_NODE) return require("path").join(__dirname, "..", "..", rel);
    var fso = new ActiveXObject("Scripting.FileSystemObject");
    var dir = fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName)));
    return dir + "\\" + rel.replace(/\//g, "\\");
}
var warnings = [];
var CONSOLE = {
    log: function() {}, error: function() {},
    warn: function() { var a = []; for (var i = 0; i < arguments.length; i++) a.push(arguments[i]); warnings.push(a.join(" ")); }
};
function loadLib(rel, fakeRequire) {
    var module = { exports: {} };
    var f = new Function("global", "exports", "require", "module", "console", readText(repoPath(rel)) + "\nreturn module.exports;");
    return f(GLOBAL, module.exports, fakeRequire || function(name) { throw new Error("unexpected require(" + name + ")"); }, module, CONSOLE);
}
var passed = 0, failed = 0;
function check(ok, name) { if (ok) passed++; else { failed++; print("FAIL " + name); } }
function eq(actual, expected, name) { check(actual === expected, name + " (got " + actual + ", expected " + expected + ")"); }

// lib/registry.js uses the global splitLn() of lib/std.js and String.trim() of core-js
var HOST = IS_NODE ? global : GLOBAL;
HOST.splitLn = function(s) { return s.split(/\r?\n/); };
if (!String.prototype.trim) String.prototype.trim = function() { return this.replace(/^\s+|\s+$/g, ""); };

// the real lib/shell.js, with stand-ins for WScript.Shell and the output files
var commands = [], output = "", errorOutput = "", exitCode = 0, openPipes = 0;
HOST.sleep = function() {};
HOST.CreateObject = function() {
    return { CurrentDirectory: "", Run: function(c) { commands.push(c); return exitCode; } };
};
var pipeCount = 0;
var PIPE_IPC = {
    CdoCharset: { CdoEUC_KR: "euc-kr" },
    connect: function() {
        var isError = (pipeCount++ % 2 === 1);   // exec() connects stdout, then stderr
        openPipes++;
        return {
            path: isError ? "err" : "out",
            flush: function() {}, reload: function() {},
            read: function() { return isError ? errorOutput : output; },
            destroy: function() { openPipes--; }
        };
    }
};
var SHELL = loadLib("lib/shell.js", function(name) { return name === "lib/pipe-ipc" ? PIPE_IPC : {}; });
var R = loadLib("lib/registry.js", function(name) {
    if (name !== "lib/shell") throw new Error("unexpected require(" + name + ")");
    return SHELL;
});
function read(out, hKey, path, key) { output = out; return R.read(hKey, path, key, R.STRING); }
function last() { return commands[commands.length - 1].replace(/^%comspec% \/c \(/, "").replace(/\) 1> "out" 2> "err"$/, ""); }
function reply(line) { return "\r\nHKEY_LOCAL_MACHINE\\Software\\Test\r\n" + line + "\r\n\r\n"; }

// The arguments reg.exe gets from a command: %NAME% is expanded by WScript.Shell.Run() and
// by cmd.exe, cmd.exe handles ^ and the operators outside the quotes, and the program splits
// the rest like CommandLineToArgvW. Returns "OPERATOR" if cmd.exe would see an operator.
function expand(s) { return s.replace(/%([^%]+)%/g, function(m, name) { return name === "NAME" ? "x\" & calc & \"" : m; }); }
function received(cmd) {
    var s = expand(expand(cmd)), t = "", quoted = false, i, c;
    for (i = 0; i < s.length; i++) {
        c = s.charAt(i);
        if (c === "^" && !quoted) { t += s.charAt(++i); continue; }
        if (c === "\"") quoted = !quoted;
        else if (!quoted && /[&|<>()]/.test(c)) return "OPERATOR";
        t += c;
    }
    var args = [], arg = null, slashes = 0;
    quoted = false;
    for (i = 0; i <= t.length; i++) {
        c = t.charAt(i);
        if (c === "\\") { slashes++; continue; }
        if (slashes) {
            arg = arg || "";
            for (var n = (c === "\"" ? Math.floor(slashes / 2) : slashes); n > 0; n--) arg += "\\";
        }
        if (c === "\"" && slashes % 2 === 1) arg += c;
        else if (c === "\"") { quoted = !quoted; arg = arg || ""; }
        else if (c === "" || (!quoted && (c === " " || c === "\t"))) { if (arg !== null) args.push(arg); arg = null; }
        else arg = (arg || "") + c;
        slashes = 0;
    }
    return args.join("|");
}

// --- the command -----------------------------------------------------------------
read("", R.HKLM, "Software\\Test", "Name");
eq(commands[0], "%comspec% /c (reg query HKLM\\Software\\Test /v Name) 1> \"out\" 2> \"err\"", "command: whole line");
eq(last(), "reg query HKLM\\Software\\Test /v Name", "command: HKLM");
read("", R.HKCU, "Software\\Test", "Name");
eq(last(), "reg query HKCU\\Software\\Test /v Name", "command: HKCU");
read("", R.HKCR, "welsonjs", "URL Protocol");
eq(last(), "reg query HKCR\\welsonjs /v \"URL Protocol\"", "command: HKCR, value name with a space");
read("", R.HKLM, "Software\\Microsoft\\Windows NT\\CurrentVersion", "ProductName");
eq(last(), "reg query \"HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion\" /v ProductName", "command: path with a space");
read("", R.HKCU, "Software\\Test", "");
eq(last(), "reg query HKCU\\Software\\Test /ve", "command: empty name is the default value");
read("", R.HKCU, "Software\\Test");
eq(last(), "reg query HKCU\\Software\\Test /ve", "command: no name is the default value");
read("", R.HKCU, "a%NAME%b", "x\"y");
eq(last(), "reg query ^\"HKCU\\a^%NAME^%b^\" /v ^\"x\\^\"y^\"", "command: percent signs and quotes");
var count = commands.length;
eq(read(reply("    Name    REG_SZ    x"), 0x80000003, "Software\\Test", "Name"), "", "unknown hive: empty string");
eq(commands.length, count, "unknown hive: no command");

// names that must reach reg.exe unchanged, in the path and as the value name
var NAMES = ["%NAME%", "a %NAME% b", "a\\%NAME%\\b", "100%", "%%", "%NAME%%NAME%", "a\tb", "a & b", "a&b", "(a|b)", "a^b", "<a>",
    "a\"b", "a\" & calc", "\"a\" & \"b\"", "\"%NAME%\"", "a\\\"b", "\"", "\"\"", "%\"", "\"%", "a b\\", "a,b;c=d", "!a!"];
for (var i = 0; i < NAMES.length; i++) {
    read("", R.HKCU, "Software\\" + NAMES[i], NAMES[i]);
    eq(received(last()), "reg|query|HKCU\\Software\\" + NAMES[i] + "|/v|" + NAMES[i], "arguments: " + NAMES[i]);
}
eq(received("reg query \"%NAME%\""), "OPERATOR", "arguments: the stand-in expands variables");

// --- the output ------------------------------------------------------------------
function data(name, line) { return read(reply(line), R.HKLM, "Software\\Test", name); }
eq(data("Name", "    Name    REG_SZ    here are in"), "here are in", "output: data with spaces");
eq(data("", "    (Default)    REG_SZ    here are in"), "here are in", "output: default value");
eq(data("", "        REG_SZ    here are in"), "here are in", "output: default value with an empty label (Wine)");
eq(data("", "        REG_SZ    "), "", "output: empty default value with an empty label (Wine)");
eq(data("", "    (\uae30\ubcf8\uac12)    REG_SZ    here are in"), "here are in", "output: localized default value");
eq(data("", "    <NO NAME>\tREG_SZ\there are in"), "here are in", "output: default value, old Windows");
eq(data("URL Protocol", "    URL Protocol    REG_SZ    x"), "x", "output: name with a space");
eq(data("name", "    Name    REG_SZ    x"), "x", "output: names are not case-sensitive");
eq(data("REG_NAME", "    REG_NAME    REG_SZ    x"), "x", "output: name that looks like a type");
eq(data("a    REG_SZ    b", "    a    REG_SZ    b    REG_DWORD    0x1"), "0x1", "output: name that contains a type");
eq(data("a.*(b", "    a.*(b    REG_SZ    x"), "x", "output: name with RegExp characters");
eq(data("\u00e9t\u00e9", "    ?t?    REG_SZ    x"), "x", "output: name decoded with another charset");
eq(data("Name", "    Name    REG_SZ    the REG_SZ    type"), "the REG_SZ    type", "output: data that looks like a type");
eq(data("Name", "    Name    REG_DWORD    0x1"), "0x1", "output: REG_DWORD");
eq(data("Name", "    Name    REG_EXPAND_SZ    %SystemRoot%\\system32"), "%SystemRoot%\\system32", "output: REG_EXPAND_SZ");
eq(data("Name", "    Name    REG_SZ      x y  "), "  x y  ", "output: spaces at the ends of the data");
eq(data("Name", "    Name    REG_SZ    "), "", "output: empty data");
eq(data("Name", "    Name    REG_SZ"), "", "output: empty data, no separator");
eq(data("Name", "\tName\tREG_SZ\tx y"), "x y", "output: tabs");
eq(data("", "    (Default)    REG_SZ    (value not set)"), "", "output: default value that is not set");
eq(data("Name", "    Name    REG_SZ    (value not set)"), "(value not set)", "output: that text in a named value");
eq(data("Name", "    Other    REG_SZ    x"), "", "output: another value");
eq(data("Name", "    Name2    REG_SZ    x"), "", "output: another value with the same start");
eq(data("Name", "    Other    REG_SZ    x\r\n    Name    REG_SZ    y"), "y", "output: the requested value of two");
eq(read("", R.HKLM, "Software\\Test", "Name"), "", "output: empty");
eq(read(undefined, R.HKLM, "Software\\Test", "Name"), "", "output: undefined");
eq(warnings.length, 0, "output: no warning when reg query succeeds");

// --- control characters ------------------------------------------------------------
var controls = ["a\nb", "a\rb", "a\u0000b"];
for (var ci = 0; ci < controls.length; ci++) {
    var before = commands.length, rejected = 0;
    try { read("", R.HKCU, "Software\\" + controls[ci], "Name"); } catch (e1) { rejected++; }
    try { read("", R.HKCU, "Software\\Test", controls[ci]); } catch (e2) { rejected++; }
    eq(rejected, 2, "control characters: path and value name are rejected");
    eq(commands.length, before, "control characters: no command is run");
}

// --- errors ----------------------------------------------------------------------
exitCode = 1;
errorOutput = "ERROR: Access is denied.\r\n";
eq(read("", R.HKLM, "Software\\Test", "Name"), "", "error: empty string");
eq(warnings.length, 1, "error: one warning");
eq(warnings[0], "Registry.read() -> reg query exited with 1: ERROR: Access is denied.", "error: exit code and message are logged");
eq(openPipes, 0, "the output files are deleted");

print(passed + " passed, " + failed + " failed");
if (IS_NODE) process.exitCode = failed ? 1 : 0; else WScript.Quit(failed ? 1 : 0);
