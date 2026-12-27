// llamacpp-tests.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Tests of lib/llamacpp.js. ES3: runs on Node.js and on the WSH JScript engine.
//   node tests/modules/llamacpp-tests.js
//   cscript //nologo tests\modules\llamacpp-tests.js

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
    return f(GLOBAL, module.exports, fakeRequire, module);
}
var passed = 0, failed = 0;
function check(ok, name) { if (ok) passed++; else { failed++; print("FAIL " + name); } }
function eq(actual, expected, name) { check(actual === expected, name + " (got " + actual + ", expected " + expected + ")"); }

// a launcher stand-in: the router's port, or 0 while it is not running
var port = 0, calls = [];
function server() { return port ? { running: true, baseUrl: "http://127.0.0.1:" + port } : { running: false, baseUrl: null }; }
var HTTP = {
    get: function(url) { calls.push("get " + url); return { server: server(), models: [] }; },
    create: function() {
        var request = {
            setContentType: function() { return request; },
            setRequestBody: function(body) { request.body = body; return request; },
            open: function(method, url) { request.url = url; return request; },
            send: function() {
                calls.push("post " + request.url + " " + (request.body.model || ""));
                if (/\/start$/.test(request.url)) port = 50001;
                if (/\/load$/.test(request.url)) port = 50002;   // failed on the NPU: restarted
                request.responseBody = { server: server(), model: { id: request.body.model } };
                return request;
            }
        };
        return request;
    }
};
var LlamaCpp = loadLib("lib/llamacpp.js", function(name) {
    if (name === "lib/http") return HTTP;
    throw new Error("unexpected require(" + name + ")");
});

var llama = new LlamaCpp();
eq(llama.getBaseUrl(), "http://127.0.0.1:50001", "getBaseUrl() starts a router that is not running");
eq(calls.join(","), "get http://localhost:3000/llamacpp/status,post http://localhost:3000/llamacpp/start ", "status, then start");
port = 50009;
eq(llama.getBaseUrl(), "http://127.0.0.1:50009", "getBaseUrl() follows a router restarted on another port");
eq(llama.loadModel("frognano_4b_2609").id, "frognano_4b_2609", "loadModel() returns the model");
eq(llama.getModel(), "frognano_4b_2609", "loadModel() selects the model");
eq(llama.baseUrl, "http://127.0.0.1:50002", "loadModel() keeps the address of the router that loaded it");

print(passed + " passed, " + failed + " failed");
if (failed) { if (IS_NODE) process.exit(1); else WScript.Quit(1); }
