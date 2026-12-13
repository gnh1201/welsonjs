// crispembed-tests.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Tests of lib/crispembed.js with a stand-in for lib/http (no launcher, no network): the
// requests that the client sends to the launcher's CrispEmbed API, and the System One
// (TypeSafe-compatible) requests for choice, noul and score questions. ES3: runs on Node.js and
// on the WSH JScript engine.
//   node tests/modules/crispembed-tests.js
//   cscript //nologo tests\modules\crispembed-tests.js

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

var CrispEmbed = loadLib("lib/crispembed.js", function(name) {
    if (name === "lib/http") return FakeHTTP;
    throw new Error("unexpected require(" + name + ")");
});

// --- launcher URL and model ------------------------------------------------------------
var crisp = new CrispEmbed();
eq(crisp.launcherUrl, "http://localhost:3000/crispembed", "the default launcher URL");
crisp.setLauncherUrl("http://127.0.0.1:3001/");
eq(crisp.launcherUrl, "http://127.0.0.1:3001/crispembed", "setLauncherUrl adds /crispembed");
throws(function() { crisp.systemOne("x", { "q": { "type": "noul", "instructions": "?" } }); }, /model is required/i,
    "systemOne without a model is refused before any request");
eq(sent.length, 0, "no request was sent without a model");

// --- System One: choice, noul and score --------------------------------------------------
crisp.setModel("josev2b_systemone");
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
    "model": "josev2b_systemone",
    "answers": {
        "route": { "type": "choice", "choice": "billing", "confidence": 0.97 },
        "angry": { "type": "noul", "noul": 0.63 },
        "urgency": { "type": "score", "score": 2.08 }
    }
});
var state = "Customer message: I was charged twice for my order last week and nobody has replied.";
var answer = crisp.systemOne(state, questions);
var request = sent[sent.length - 1];
eq(request.method, "post", "systemOne posts");
eq(request.url, "http://127.0.0.1:3001/crispembed/systemone", "systemOne posts to /crispembed/systemone");
eq(request.contentType, "application/json", "systemOne sends JSON");
eq(keys(request.body), "model,state,questions", "the body has model, state and questions only");
eq(request.body.model, "josev2b_systemone", "the body names setModel's model");
eq(request.body.state, state, "the state is sent as given");
eq(request.body.questions, questions, "the questions are sent as given");
eq(keys(request.body.questions), "route,angry,urgency", "the questions keep their order");
eq(answer.answers.route.choice, "billing", "a choice answer is returned unchanged");
eq(answer.answers.angry.noul, 0.63, "a noul answer is returned unchanged");
eq(answer.answers.urgency.score, 2.08, "a score answer is returned unchanged");
check(typeof answer.choices === "undefined", "the answer is not turned into a chat completion");

// an object state, another model and a record id
replies.push({ "answers": { "has_total": { "type": "noul", "noul": 0.9 } } });
crisp.systemOne({ "document": "invoice" }, { "has_total": { "type": "noul", "instructions": "Does it show a total?" } },
    { "model": "other_systemone", "id": 42 });
request = sent[sent.length - 1];
eq(request.body.model, "other_systemone", "options.model overrides setModel");
eq(request.body.state.document, "invoice", "an object state is sent as an object");
eq(request.body.id, "42", "options.id is sent as a string");
eq(keys(request.body), "model,state,questions,id", "id comes after the questions");
eq(crisp.getModel(), "josev2b_systemone", "options.model does not change setModel's model");

// a missing state is sent as null
replies.push({ "answers": {} });
crisp.systemOne(undefined, { "q": { "type": "noul", "instructions": "?" } });
request = sent[sent.length - 1];
check(request.body.state === null, "an undefined state is sent as null");
check(typeof request.body.id === "undefined", "no id is sent when not given");

var count = sent.length;
throws(function() { crisp.systemOne("x", null); }, /questions must be an object/, "systemOne without questions is refused");
throws(function() { crisp.systemOne("x", [{ "type": "noul" }]); }, /questions must be an object/, "an array of questions is refused");
eq(sent.length, count, "refused questions send no request");

// --- errors from the launcher and from crispembed-server -----------------------------------
replies.push({ "error": "The question \"q\" needs a \"type\": choice, noul or score." });
throws(function() { crisp.systemOne("x", { "q": {} }); }, /needs a "type"/, "a launcher error is thrown");
eq(crisp.getLastError(), "The question \"q\" needs a \"type\": choice, noul or score.", "getLastError has the launcher error");
replies.push({ "error": { "message": "The System One model 'x' is not installed.", "type": "invalid_request_error" } });
throws(function() { crisp.systemOne("x", { "q": { "type": "noul", "instructions": "?" } }); }, /is not installed/,
    "an error object is thrown with its message");

// --- the other launcher requests keep their paths -------------------------------------------
replies.push({ "answers": {} });
crisp.decide({ "a": 1 }, { "q": { "type": "noul", "instructions": "?" } }, { "model": "embeddinggemma_2_typed_decision", "workflow": "w" });
request = sent[sent.length - 1];
eq(request.url, "http://127.0.0.1:3001/crispembed/decide", "decide posts to /crispembed/decide");
eq(request.body.workflow, "w", "decide passes the workflow");
replies.push({ "data": [{ "index": 1, "embedding": [2] }, { "index": 0, "embedding": [1] }] });
var vectors = crisp.embed(["a", "b"], { "model": "some_embedding_model" });
eq(sent[sent.length - 1].url, "http://127.0.0.1:3001/crispembed/embed", "embed posts to /crispembed/embed");
eq(vectors[0][0] + "," + vectors[1][0], "1,2", "embed returns the vectors in input order");

print(passed + " passed, " + failed + " failed");
if (failed > 0) {
    if (IS_NODE) process.exit(1); else WScript.Quit(1);
}
