// http-tests.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Tests of lib/http.js with stand-ins for the modules it loads: proxy settings, the choice
// of the engine and the cURL config file. No request is sent.
// ES3: runs on Node.js and on the WSH JScript engine.
//   node tests/modules/http-tests.js
//   cscript //nologo tests\modules\http-tests.js

var GLOBAL = this;
var IS_NODE = typeof process !== "undefined" && typeof WScript === "undefined";
function print(s) { if (IS_NODE) process.stdout.write(s + "\n"); else WScript.Echo(s); }
function readText(rel) {
    if (IS_NODE) return require("fs").readFileSync(require("path").join(__dirname, "..", "..", rel), "utf8");
    var fso = new ActiveXObject("Scripting.FileSystemObject");
    var dir = fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName)));
    var f = fso.OpenTextFile(dir + "\\" + rel.replace(/\//g, "\\"), 1);
    var t = f.ReadAll();
    f.Close();
    return t;
}
var passed = 0, failed = 0;
function check(ok, name) { if (ok) passed++; else { failed++; print("FAIL " + name); } }
function eq(actual, expected, name) { check(actual === expected, name + " (got " + actual + ", expected " + expected + ")"); }
function throws(fn, pattern, name) {
    try { fn(); check(false, name + " (no error)"); }
    catch (e) { check(pattern.test(e.message), name + " (message: " + e.message + ")"); }
}

// the ES5 functions that app.js gives lib/ on JScript
if (!Object.keys) Object.keys = function(o) { var a = []; for (var k in o) if (o.hasOwnProperty(k)) a.push(k); return a; };
if (!String.prototype.trim) String.prototype.trim = function() { return this.replace(/^\s+|\s+$/g, ""); };
if (!Array.prototype.forEach) Array.prototype.forEach = function(f) { for (var i = 0; i < this.length; i++) f(this[i], i); };
if (!Array.prototype.filter) Array.prototype.filter = function(f) { var a = []; for (var i = 0; i < this.length; i++) if (f(this[i], i)) a.push(this[i]); return a; };
if (!Array.prototype.reduce) Array.prototype.reduce = function(f, v) { for (var i = 0; i < this.length; i++) v = f(v, this[i], i); return v; };

// --- stand-ins ----------------------------------------------------------------------
var logs = [];
function log() { for (var i = 0; i < arguments.length; i++) logs.push(String(arguments[i])); }
var fakeConsole = { log: log, info: log, warn: log, error: log };
// JScript outside app.js has no JSON; the proxy list is plain JSON without surprises
var fakeJSON = typeof JSON !== "undefined" ? JSON : {
    parse: function(s) { return (new Function("return (" + s + ");"))(); },
    stringify: function(o) { var a = []; for (var k in o) a.push(k + "=" + o[k]); return a.join(","); }
};
var APPDATA_CURL = "C:\\Users\\A B\\AppData\\Roaming\\welsonjs\\curl\\bin\\curl.exe";
var files = {};
files["C:\\welsonjs\\data/available_proxies.json"] = true;
files[APPDATA_CURL] = true;
var prefix = null;
var modules = {
    "lib/file": {
        CdoCharset: { CdoUTF_8: "utf-8", CdoEUC_KR: "euc-kr" },
        fileExists: function(p) { return files[p] === true; },
        folderExists: function() { return false; },
        readFile: function(p) { return readText(p.replace("C:\\welsonjs\\", "")); }
    },
    "lib/system": {
        getOS: function() { return "OS"; }, getUUID: function() { return "DEVICE-UUID"; },
        getProcessVersion: function() { return "1"; }, getArch: function() { return "x64"; },
        getAppDataDir: function() { return "C:\\Users\\A B\\AppData\\Roaming\\welsonjs"; },
        getEnvString: function() { return "C:\\Windows"; },
        getCurrentScriptDirectory: function() { return "C:\\welsonjs"; }
    },
    "lib/shell": { create: function() { return {
        setPrefix: function(p) { prefix = p; return this; },
        setIsPreventClear: function() { return this; }
    }; } },
    "lib/pipe-ipc": { connect: function() { return {}; } },
    "lib/rand": { uuidv4: function() { return "uuid"; } },
    "lib/base64": {},
    "lib/jsonrpc2": { wrap: function(m, p) { return { method: m, params: p }; } },
    "lib/serp": { parseUrl: function() { return { engine: "google", keyword: "a b" }; } }
};
function fakeRequire(name) {
    if (!(name in modules)) throw new Error("unexpected require(" + name + ")");
    return modules[name];
}
fakeRequire.toString = function() { return "require"; };
var moduleExports = {};
(new Function("global", "exports", "require", "console", "JSON", "CreateObject", readText("lib/http.js")))(
    { require: null }, moduleExports, fakeRequire, fakeConsole, fakeJSON, function() { return { open: function() {} }; });
var HTTP = moduleExports;
function has(config, line) { return ("\n" + config).indexOf("\n" + line + "\n") > -1; }
function config(http, url) { return http.buildCurlConfig(url || "http://x/", url || "http://x/"); }

// --- parseURL, parseHeaders ------------------------------------------------------------
var u = HTTP.parseURL("socks5h://127.0.0.1:9050");
check(u.protocol === "socks5h" && u.host === "127.0.0.1" && u.port === 9050 && u.credential === null, "parseURL socks5h");
u = HTTP.parseURL("http://user:p%40ss@host.example/");
check(u.host === "host.example" && u.port === 80 && u.credential.username === "user" && u.credential.password === "p@ss", "parseURL credentials");
eq(HTTP.parseURL("https://h").port, 443, "parseURL https port");
eq(HTTP.parseURL("socks5://h").port, 1080, "parseURL socks port");
eq(HTTP.parseURL("http://[::1]:81").host, "[::1]", "parseURL IPv6");
eq(HTTP.parseURL("http://h:1/path"), null, "parseURL refuses a path");
var h = HTTP.parseHeaders("HTTP/1.1 200 OK\r\nA: b: c\r\nE:\r\nV: 1\r\nV: 2\r\n");
check(h.A === "b: c" && h.E === "" && h.V === "1, 2", "parseHeaders");
h = HTTP.parseHeaders("X-Tag: a\r\nx-tag: b\r\nSet-Cookie: a=1; Expires=Thu, 01 Jan\r\nset-cookie: b=2\r\n");
check(h["X-Tag"] === "a, b" && h["x-tag"] === undefined && h["Set-Cookie"] === "a=1; Expires=Thu, 01 Jan\nb=2", "parseHeaders, repeated names");

// --- the proxy list ----------------------------------------------------------------------
var proxies = HTTP.getAvailableProxies();
check(proxies.length > 10, "proxies are loaded");
for (var i = 0; i < proxies.length; i++) {
    eq(proxies[i].url.split("://")[0], proxies[i].protocol, "protocol of " + proxies[i].provider);
    check(typeof proxies[i].documentation === "string", "documentation of " + proxies[i].provider);
}

// --- setProxy ------------------------------------------------------------------------------
var http = HTTP.create().setProxy("tor");
check(http.proxy.enabled && http.proxy.protocol === "socks5h" && http.proxy.host === "127.0.0.1" && http.proxy.port === 9050, "tor by name");
http = HTTP.create().setProxy({ provider: "tor", port: 9150 });
check(http.proxy.enabled && http.proxy.port === 9150, "a property overrides the named proxy");
eq(HTTP.create().setProxy({ enabled: false, provider: "tor" }).proxy.enabled, false, "enabled: false is kept");
http = HTTP.create().setProxy("http://u:secret@h:8080");
check(http.proxy.credential.password === "secret" && logs.join("\n").indexOf("secret") < 0, "credentials are not logged");
http.setProxy("fiddler");
check(http.proxy.credential === null && http.proxy.port === 8888, "nothing is carried over");
eq(HTTP.create().setProxy({ enabled: true, provider: "scrapeops" }).proxy.type, "stateful", "stateful is preferred");
eq(HTTP.create().setProxy("librey").proxy.type, "serp", "the type comes from the list");
throws(function() { HTTP.create().setProxy("nope"); }, /Unknown proxy/, "unknown name");
throws(function() { HTTP.create().setProxy("http://h:1/path"); }, /Invalid proxy URL/, "invalid URL");
eq(HTTP.create().setProxy({ enabled: true, provider: "mine", host: "h", port: 1 }).proxy.host, "h", "own proxy with a host");
http = HTTP.create().setProxy({ provider: "github.com/gnh1201/caterpillar", type: "stateless-jsonrpc2" });
eq(http.getMethod(), "POST", "the JSON-RPC relay uses POST");
eq(http.setProxy("tor").getMethod(), "GET", "the method of the relay is dropped");
function relay() { return HTTP.create().setProxy({ provider: "github.com/gnh1201/caterpillar", type: "stateless-jsonrpc2" }); }
eq(relay().setProxy("socks5h://h:1").getMethod(), "GET", "also by a proxy URL");
eq(relay().setProxy({ type: "stateful", host: "h", port: 1 }).getMethod(), "GET", "also by another type");
http = HTTP.create().setProxy("http://u:p@h:1");
throws(function() { http.setProxy({ provider: "tor", url: "http://h:1/path" }); }, /Invalid proxy URL/, "invalid override");
check(http.proxy.credential.username === "u" && http.proxy.port === 1, "a refused proxy changes nothing");
eq(HTTP.create().setProxy("TOR").proxy.provider, "tor", "the name as it is in the list");
http = HTTP.create().setProxy({ provider: "serpapi", type: "serp", variables: { q: "given" } });
eq(HTTP.create().setProxy({ provider: "scrapeops", type: "stateless", variables: { country: "jp" } }).setProxy({ provider: "scrapeops", type: "stateless" }).variables.country, "us", "variables of the previous proxy are dropped");
eq(HTTP.create().setVariable("country", "kr").setProxy("scrapeops").setProxy("scrapeops").variables.country, "kr", "variables of the caller are kept");
check(/engine=google&q=given$/.test(http.getProxiedUrl("http://x/")), "a given variable is not derived from the URL");
http = HTTP.create().setProxy({ credential: { username: "u", password: "p" } }).setProxy({ host: "h", port: 1 });
eq(http.proxy.credential.username, "u", "settings of the same type are added up");

// --- engine --------------------------------------------------------------------------------
eq(HTTP.create().engine, "MSXML", "default engine");
eq(HTTP.create().setProxy("tor").resolveEngine().engine, "CURL", "MSXML cannot use a stateful proxy");
eq(HTTP.create("BITS").setProxy("tor").resolveEngine().engine, "CURL", "BITS cannot use a stateful proxy");
eq(HTTP.create().setProxy("librey").resolveEngine().engine, "MSXML", "a serp proxy keeps the engine");
eq(HTTP.create("AUTO").resolveEngine().engine, "CURL", "AUTO with cURL");
eq(prefix, "\"" + APPDATA_CURL + "\"", "a path with a space is quoted");
files[APPDATA_CURL] = false;
eq(HTTP.create("AUTO").resolveEngine().engine, "MSXML", "AUTO without cURL");
eq(HTTP.create("AUTO").setProxy("tor").resolveEngine().engine, "CURL", "tor without cURL does not fall back");
files[APPDATA_CURL] = true;

files["bin\\x86\\curl.exe"] = true;
files[APPDATA_CURL] = false;
eq(HTTP.create("AUTO").resolveEngine().engine, "MSXML", "a curl.exe in the current directory is not used");
files[APPDATA_CURL] = true;

// a proxy set after open(): MSXML is opened again with the new URL
var opened = [];
http = HTTP.create();
http._interface = { open: function(m, u) { opened.push(m + " " + u); }, setRequestHeader: function() {}, send: function() {}, readyState: 4, responseText: "", status: 200, getAllResponseHeaders: function() { return ""; } };
http.open("GET", "http://x/?q=1").setProxy("librey").send();
check(opened.length === 2 && opened[1] === "GET https://serp.catswords.net/librex/api.php?q=a%20b&p=1&t=0", "late proxy (" + opened.join(" | ") + ")");
opened.length = 0;
http.setProxy({ enabled: false }).open("GET", "http://x/").send();
eq(opened.length, 1, "no second open() without a change");

// the engine that a stateful proxy replaces comes back
http = HTTP.create("MSXML").setProxy("tor").resolveEngine();
eq(http.engine, "CURL", "MSXML is replaced for a stateful proxy");
eq(http.resolveEngine().setProxy({ enabled: false }).resolveEngine().engine, "MSXML", "and comes back without the proxy");
eq(HTTP.create("MSXML").setProxy("tor").resolveEngine().setEngine("CURL").setProxy({ enabled: false }).resolveEngine().engine, "CURL", "unless cURL was chosen");

// --- cURL config ----------------------------------------------------------------------------
var c = config(HTTP.create("CURL").setProxy("tor"), "http://x/a%PATH%?a=1&b=[1-2]");
check(has(c, "proxy = \"socks5h://127.0.0.1:9050\""), "config: proxy");
check(has(c, "noproxy = \"\""), "config: NO_PROXY is overridden");
check(has(c, "url = \"http://x/a%PATH%?a=1&b=[1-2]\"") && has(c, "globoff"), "config: url");
check(c.indexOf("request =") < 0 && c.indexOf("data-raw") < 0, "config: GET");
check(config(HTTP.create("CURL")).indexOf("proxy") < 0, "config: no proxy");
check(has(config(HTTP.create("CURL").setIsIsolated(true)), "noproxy = \"*\""), "config: isolated without a proxy");
check(has(config(HTTP.create("CURL").setIsIsolated(true).setProxy("tor")), "noproxy = \"\""), "config: isolated with a proxy");
http = HTTP.create("CURL").setProxy({ provider: "scrapeops", type: "stateful" }).setVariable("api_key", "KEY");
check(has(config(http), "proxy-user = \"scrapeops:KEY\""), "config: proxy credentials with a variable");
http = HTTP.create("CURL").setRequestBody("@a \"b\" \\ \n{uuidv4}").setMethod("POST");
check(has(config(http), "data-raw = \"@a \\\"b\\\" \\\\ \\nuuid\""), "config: body, templates on");
check(has(config(http.setIsUseTemplate(false)), "data-raw = \"@a \\\"b\\\" \\\\ \\n{uuidv4}\""), "config: body, templates off");
check(has(config(HTTP.create("CURL").setMethod("PATCH")), "request = \"PATCH\""), "config: PATCH");
check(has(config(HTTP.create("CURL").setMethod("HEAD")), "head"), "config: HEAD");
check(has(config(HTTP.create("CURL").setAllowedProtocols("http,https")), "proto-redir = \"=http,https\""), "config: protocols");
throws(function() { config(HTTP.create("CURL").setHeader("A", "b\r\nC: d")); }, /Invalid request header/, "config: CR LF in a header");
throws(function() { config(HTTP.create("CURL").setHeader("@file", "b")); }, /Invalid request header/, "config: header name");

// --- user agent -------------------------------------------------------------------------------
check(HTTP.create().getUserAgent().indexOf("DEVICE-UUID") < 0, "the device UUID is not sent");
eq(HTTP.create().setHeaders({ "user-agent": "UA/1" }).getUserAgent(), "UA/1", "User-Agent header");
eq(HTTP.create("CURL").open("GET", "http://x/").setHeaders({ "User-Agent": "UA/2" }).headers["User-Agent"], "UA/2", "User-Agent header after open()");

print(passed + " passed, " + failed + " failed");
if (IS_NODE) process.exit(failed ? 1 : 0); else WScript.Quit(failed ? 1 : 0);
