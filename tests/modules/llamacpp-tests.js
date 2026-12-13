// llamacpp-tests.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Tests of lib/llamacpp.js with a stand-in for lib/http (no launcher, no network): the
// requests that the client sends to the launcher's llama.cpp API, and the System One
// (typed decision) requests for choice, noul and score questions. ES3: runs on Node.js and
// on the WSH JScript engine.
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
    return f(GLOBAL, module.exports, fakeRequire || function(name) { throw new Error("unexpected require(" + name + ")"); }, module);
}
var passed = 0, failed = 0;
function check(ok, name) { if (ok) passed++; else { failed++; print("FAIL " + name); } }
function eq(actual, expected, name) { check(actual === expected, name + " (got " + actual + ", expected " + expected + ")"); }
function throws(fn, pattern, name) {
    try { fn(); check(false, name + " (no error)"); }
    catch (e) { check(pattern.test(e.message), name + " (message: " + e.message + ")"); }
}
function keys(o) { var k = [], p; for (p in o) if (Object.prototype.hasOwnProperty.call(o, p)) k.push(p); return k.join(","); }

// --- a stand-in for lib/http: records each request and answers with the next reply -----
var sent = [];
var replies = [];
function reply() { return replies.length ? replies.shift() : {}; }
var FakeHTTP = {
    get: function(url) {
        sent.push({ method: "get", url: url });
        return reply();
    },
    create: function(engine) {
        var request = { method: null, url: null, contentType: null, body: null, engine: engine };
        var client = {
            responseBody: null,
            setContentType: function(type) { request.contentType = type; return client; },
            setRequestBody: function(body) { request.body = body; return client; },
            open: function(method, url) { request.method = method; request.url = url; return client; },
            send: function() { sent.push(request); client.responseBody = reply(); return client; }
        };
        return client;
    }
};
var LlamaCpp = loadLib("lib/llamacpp.js", function(name) {
    if (name === "lib/http") return FakeHTTP;
    throw new Error("unexpected require(" + name + ")");
});

// --- launcher URL and model ------------------------------------------------------------
var llama = new LlamaCpp();
eq(llama.launcherUrl, "http://localhost:3000/llamacpp", "the default launcher URL");
llama.setLauncherUrl("http://127.0.0.1:3001/");
eq(llama.launcherUrl, "http://127.0.0.1:3001/llamacpp", "setLauncherUrl adds /llamacpp");
throws(function() { llama.systemOne("x", { "q": { "type": "noul", "instructions": "?" } }); }, /model is required/i,
    "systemOne without a model is refused before any request");
eq(sent.length, 0, "no request was sent without a model");

// --- System One: choice, noul and score --------------------------------------------------
llama.setModel("pplx_decider_flash_v1_3");
var questions = {
    "route": {
        "type": "choice",
        "instructions": "Which team should handle this?",
        "criteria": { "billing": null, "shipping": null, "technical": null }
    },
    "angry": { "type": "noul", "instructions": "Is the customer angry?" },
    "urgency": {
        "type": "score",
        "instructions": "How urgent is this?",
        "criteria": ["can wait", "this week", "today", "right now"]
    }
};
replies.push({
    "model": "pplx_decider_flash_v1_3",
    "answers": {
        "route": { "type": "choice", "choice": "billing", "probabilities": { "billing": 0.98, "shipping": 0.01, "technical": 0.01 }, "confidence": 0.97 },
        "angry": { "type": "noul", "noul": 0.63 },
        "urgency": { "type": "score", "score": 2.08, "legend": { "0": "can wait", "1": "this week", "2": "today", "3": "right now" },
            "probabilities": { "0": 0.01, "1": 0.12, "2": 0.67, "3": 0.2 }, "confidence": 0.67 }
    },
    "usage": { "input_tokens": 239, "output_tokens": 0 }
});
var state = "Customer message: I was charged twice for my order last week and nobody has replied.";
var answer = llama.systemOne(state, questions);
var request = sent[sent.length - 1];
eq(request.method, "post", "systemOne posts");
eq(request.url, "http://127.0.0.1:3001/llamacpp/systemone", "systemOne posts to /llamacpp/systemone");
eq(request.contentType, "application/json", "systemOne sends JSON");
eq(keys(request.body), "model,state,questions", "the body has model, state and questions only");
eq(request.body.model, "pplx_decider_flash_v1_3", "the body names setModel's model");
eq(request.body.state, state, "the state is sent as given");
eq(request.body.questions, questions, "the questions are sent as given");
eq(keys(request.body.questions), "route,angry,urgency", "the questions keep their order");
eq(answer.answers.route.choice, "billing", "a choice answer is returned unchanged");
eq(answer.answers.angry.noul, 0.63, "a noul answer is returned unchanged");
eq(answer.answers.urgency.score, 2.08, "a score answer is returned unchanged");
eq(answer.usage.output_tokens, 0, "the usage is returned unchanged");
check(typeof answer.choices === "undefined", "the answer is not turned into a chat completion");

// an object state, another model, and images
replies.push({ "answers": { "has_table": { "type": "noul", "noul": 0.9 } } });
llama.systemOne({ "document": "invoice" }, { "has_table": { "type": "noul", "instructions": "Does the image contain a table?" } },
    { "model": "other_decider", "images": ["data:image/png;base64,AAAA"] });
request = sent[sent.length - 1];
eq(request.body.model, "other_decider", "options.model overrides setModel");
eq(request.body.state.document, "invoice", "an object state is sent as an object");
eq(request.body.images.length, 1, "images are sent");
check(typeof request.body.files === "undefined", "files are not sent when not given");
eq(llama.getModel(), "pplx_decider_flash_v1_3", "options.model does not change setModel's model");

// a missing state is sent as null (models that read images only)
replies.push({ "answers": {} });
llama.systemOne(undefined, { "q": { "type": "noul", "instructions": "?" } }, { "files": ["data:image/png;base64,AAAA"] });
request = sent[sent.length - 1];
check(request.body.state === null, "an undefined state is sent as null");
eq(request.body.files.length, 1, "files are sent");

throws(function() { llama.systemOne("x", null); }, /questions must be an object/, "systemOne without questions is refused");

// --- errors from the launcher and from llama-server ---------------------------------------
replies.push({ "error": "Invalid System One request: \"questions\" must be an object" });
throws(function() { llama.systemOne("x", { "q": {} }); }, /Invalid System One request/, "a launcher error is thrown");
eq(llama.getLastError(), "Invalid System One request: \"questions\" must be an object", "getLastError has the launcher error");
replies.push({ "error": { "code": 501, "type": "not_supported_error", "message": "The installed llama-server has no System One API" } });
throws(function() { llama.systemOne("x", { "q": { "type": "noul", "instructions": "?" } }); }, /no System One API/,
    "a llama-server error object is thrown with its message");

// --- the other launcher requests keep their paths -------------------------------------------
replies.push({ "model": { "id": "pplx_decider_flash_v1_3" }, "server": { "baseUrl": "http://127.0.0.1:50123" } });
llama.loadModel();
request = sent[sent.length - 1];
eq(request.url, "http://127.0.0.1:3001/llamacpp/load", "loadModel posts to /llamacpp/load");
eq(request.body.model, "pplx_decider_flash_v1_3", "loadModel names the model");
eq(llama.baseUrl, "http://127.0.0.1:50123", "loadModel keeps the router address");
replies.push({ "choices": [{ "message": { "content": "hi" } }] });
llama.chat([{ "role": "user", "content": "Hello" }], { "temperature": 0 });
request = sent[sent.length - 1];
eq(request.url, "http://127.0.0.1:3001/llamacpp/chat", "chat posts to /llamacpp/chat");
eq(request.body.temperature, 0, "chat passes its options");
replies.push({ "data": [{ "index": 1, "embedding": [2] }, { "index": 0, "embedding": [1] }] });
var vectors = llama.embed(["a", "b"], { "model": "embeddinggemma_2" });
eq(sent[sent.length - 1].url, "http://127.0.0.1:3001/llamacpp/embed", "embed posts to /llamacpp/embed");
eq(vectors[0][0] + "," + vectors[1][0], "1,2", "embed returns the vectors in input order");

print(passed + " passed, " + failed + " failed");
if (failed > 0) {
    if (IS_NODE) process.exit(1); else WScript.Quit(1);
}
