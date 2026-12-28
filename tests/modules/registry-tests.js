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
function loadLib(rel, fakeRequire) {
    var module = { exports: {} };
    var f = new Function("global", "exports", "require", "module", readText(repoPath(rel)) + "\nreturn module.exports;");
    return f(GLOBAL, module.exports, fakeRequire || function(name) { throw new Error("unexpected require(" + name + ")"); }, module);
}
var passed = 0, failed = 0;
function check(ok, name) { if (ok) passed++; else { failed++; print("FAIL " + name); } }
function eq(actual, expected, name) { check(actual === expected, name + " (got " + actual + ", expected " + expected + ")"); }

// lib/registry.js uses the global splitLn() of lib/std.js and String.trim() of core-js
var HOST = IS_NODE ? global : GLOBAL;
HOST.splitLn = function(s) { return s.split(/\r?\n/); };
if (!String.prototype.trim) String.prototype.trim = function() { return this.replace(/^\s+|\s+$/g, ""); };

// the real build() of lib/shell.js, with exec() replaced by a recorder
HOST.CreateObject = function() { return { CurrentDirectory: "" }; };
var SHELL = loadLib("lib/shell.js", function() { return {}; });
var commands = [], output = "";
var R = loadLib("lib/registry.js", function(name) {
    if (name !== "lib/shell") throw new Error("unexpected require(" + name + ")");
    return { exec: function(cmd) { commands.push(SHELL.build(cmd)); return output; } };
});
function read(out, hKey, path, key) { output = out; return R.read(hKey, path, key, R.STRING); }
function last() { return commands[commands.length - 1]; }
function reply(line) { return "\r\nHKEY_LOCAL_MACHINE\\Software\\Test\r\n" + line + "\r\n\r\n"; }

// --- the command -----------------------------------------------------------------
read("", R.HKLM, "Software\\Test", "Name");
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
var count = commands.length;
eq(read(reply("    Name    REG_SZ    x"), 0x80000003, "Software\\Test", "Name"), "", "unknown hive: empty string");
eq(commands.length, count, "unknown hive: no command");

// --- the output ------------------------------------------------------------------
function data(line) { return read(reply(line), R.HKLM, "Software\\Test", "Name"); }
eq(data("    Name    REG_SZ    here are in"), "here are in", "output: data with spaces");
eq(data("    (Default)    REG_SZ    here are in"), "here are in", "output: default value");
eq(data("    URL Protocol    REG_SZ    x"), "x", "output: name with a space");
eq(data("    REG_NAME    REG_SZ    x"), "x", "output: name that looks like a type");
eq(data("    Name    REG_SZ    the REG_SZ    type"), "the REG_SZ    type", "output: data that looks like a type");
eq(data("    Name    REG_DWORD    0x1"), "0x1", "output: REG_DWORD");
eq(data("    Name    REG_EXPAND_SZ    %SystemRoot%\\system32"), "%SystemRoot%\\system32", "output: REG_EXPAND_SZ");
eq(data("    Name    REG_SZ    "), "", "output: empty data");
eq(data("    Name    REG_SZ"), "", "output: empty data, no separator");
eq(data("\tName\tREG_SZ\tx y"), "x y", "output: tabs");
eq(read("", R.HKLM, "Software\\Missing", "Name"), "", "output: empty (missing key or value)");
eq(read(undefined, R.HKLM, "Software\\Missing", "Name"), "", "output: undefined");

print(passed + " passed, " + failed + " failed");
if (IS_NODE) process.exitCode = failed ? 1 : 0; else WScript.Quit(failed ? 1 : 0);
