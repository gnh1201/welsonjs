// uri-tests.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Tests of lib/uri.js. ES3: runs on Node.js and on the WSH JScript engine.
//   node tests/modules/uri-tests.js
//   cscript //nologo tests\modules\uri-tests.js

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
var URI = loadLib("lib/uri.js");
function json(v) {   // small, ordered serializer (no JSON in every engine)
    if (v === null) return "null";
    if (v instanceof Array) { var a = []; for (var i = 0; i < v.length; i++) a.push(json(v[i])); return "[" + a.join(",") + "]"; }
    if (typeof v === "object") { var o = []; for (var k in v) if (Object.prototype.hasOwnProperty.call(v, k)) o.push("\"" + k + "\":" + json(v[k])); return "{" + o.join(",") + "}"; }
    if (typeof v === "string") return "\"" + v + "\"";
    return String(v);
}

// --- parseQueryString (earlier behaviour kept) -----------------------------------
eq(json(URI.parseQueryString("?application=app&x=1")), "{\"application\":\"app\",\"x\":\"1\"}", "leading ? (as uriloader.js passes it)");
eq(json(URI.parseQueryString("a=1&a=2&a=3")), "{\"a\":[\"1\",\"2\",\"3\"]}", "repeated names become an array");
eq(json(URI.parseQueryString("b[c]=3&d[]=4&d[]=5")), "{\"b/c\":\"3\",\"d/\":[\"4\",\"5\"]}", "brackets become /");
eq(json(URI.parseQueryString("q=x+y%20z&e=%ED%95%9C")), "{\"q\":\"x y z\",\"e\":\"\uD55C\"}", "+ and %20 are spaces; UTF-8");
eq(json(URI.parseQueryString("flag&empty=&=v")), "{\"flag\":\"\",\"empty\":\"\",\"\":\"v\"}", "names without values");
eq(json(URI.parseQueryString("a=1&&b=2&")), "{\"a\":\"1\",\"b\":\"2\"}", "empty pairs are skipped");
eq(json(URI.parseQueryString("a=1#frag&b=2")), "{\"a\":\"1\"}", "the fragment is ignored");
eq(json(URI.parseQueryString("a=%E0%A4%A&b=%")), "{\"a\":\"%E0%A4%A\",\"b\":\"%\"}", "malformed escapes are kept instead of throwing");
eq(json(URI.parseQueryString("")), "{}", "empty string");
eq(json(URI.parseQueryString(null)), "{}", "null");
eq(json(URI.parseQueryString("x=a=b")), "{\"x\":\"a=b\"}", "= inside a value");
eq(json(URI.parseQueryString("toString=1&hasOwnProperty=2")), "{\"toString\":\"1\",\"hasOwnProperty\":\"2\"}", "names of Object.prototype members");

// --- buildQueryString ------------------------------------------------------------------
eq(URI.buildQueryString({ a: ["1", "2"], q: "x y&z", n: 3, t: true, skip: null, u: undefined, e: "" }), "a=1&a=2&q=x%20y%26z&n=3&t=true&e=", "buildQueryString");
eq(json(URI.parseQueryString(URI.buildQueryString({ k: "\uD55C\uAD6D +&=", list: ["a", "b"] }))), "{\"k\":\"\uD55C\uAD6D +&=\",\"list\":[\"a\",\"b\"]}", "build and parse round-trip");

// --- parse ------------------------------------------------------------------------------
var u = URI.parse("HTTPS://user:p%40ss@Example.com:8443/a/b%20c?x=1&y=2#top");
eq(u.scheme, "https", "parse: scheme (lower-cased)");
eq(u.authority, "user:p%40ss@Example.com:8443", "parse: authority");
eq(u.username + "|" + u.password + "|" + u.host + "|" + u.port, "user|p%40ss|Example.com|8443", "parse: userinfo, host, port");
eq(u.path, "/a/b%20c", "parse: path (not decoded)");
eq(u.queryString + "|" + u.query.y + "|" + u.fragment, "x=1&y=2|2|top", "parse: query and fragment");
eq(URI.format(u), "https://user:p%40ss@Example.com:8443/a/b%20c?x=1&y=2#top", "format(parse()) is the URI (scheme lower-cased)");

u = URI.parse("welsonjs:///?application=app");
eq(u.scheme + "|" + u.authority + "|" + u.host + "|" + u.path + "|" + u.query.application, "welsonjs|||/|app", "parse: empty authority (welsonjs:///)");
u = URI.parse("mailto:someone@example.com");
eq(u.scheme + "|" + u.authority + "|" + u.path, "mailto|null|someone@example.com", "parse: no authority");
u = URI.parse("http://[::1]:8080/x");
eq(u.host + "|" + u.port, "[::1]|8080", "parse: IPv6 literal");
u = URI.parse("http://example.com");
eq(u.path + "|" + u.port + "|" + u.queryString + "|" + u.fragment, "|null|null|null", "parse: absent parts are null");
u = URI.parse("http://example.com/?#");
eq(u.queryString + "|" + u.fragment, "|", "parse: empty query and fragment are \"\"");
u = URI.parse("/relative/path?q#f?not-query");
eq(u.scheme + "|" + u.authority + "|" + u.path + "|" + u.queryString + "|" + u.fragment, "null|null|/relative/path|q|f?not-query", "parse: relative reference");
u = URI.parse("//cdn.example.com/lib.js");
eq(u.scheme + "|" + u.host + "|" + u.path, "null|cdn.example.com|/lib.js", "parse: network-path reference");
u = URI.parse("http://user@host:/p");
eq(u.username + "|" + u.password + "|" + u.port, "user|null|null", "parse: user without password, empty port");
var threw = false;
try { URI.parse("http://host:80x/"); } catch (e) { threw = e instanceof URIError; }
check(threw, "parse: invalid port throws a URIError");

eq(URI.format({ scheme: "http", host: "example.com", port: 8080, path: "a", query: { q: "1 2" }, fragment: "f" }), "http://example.com:8080/a?q=1%202#f", "format from parts (host, port, query object)");
eq(URI.format({ scheme: "http", username: "u", password: "p", host: "h" }), "http://u:p@h", "format: username and password");

// --- resolve: RFC 3986 section 5.4 ----------------------------------------------------------
var base = "http://a/b/c/d;p?q";
var normal = [
    ["g:h", "g:h"], ["g", "http://a/b/c/g"], ["./g", "http://a/b/c/g"], ["g/", "http://a/b/c/g/"],
    ["/g", "http://a/g"], ["//g", "http://g"], ["?y", "http://a/b/c/d;p?y"], ["g?y", "http://a/b/c/g?y"],
    ["#s", "http://a/b/c/d;p?q#s"], ["g#s", "http://a/b/c/g#s"], ["g?y#s", "http://a/b/c/g?y#s"],
    [";x", "http://a/b/c/;x"], ["g;x", "http://a/b/c/g;x"], ["g;x?y#s", "http://a/b/c/g;x?y#s"],
    ["", "http://a/b/c/d;p?q"], [".", "http://a/b/c/"], ["./", "http://a/b/c/"], ["..", "http://a/b/"],
    ["../", "http://a/b/"], ["../g", "http://a/b/g"], ["../..", "http://a/"], ["../../", "http://a/"],
    ["../../g", "http://a/g"]
];
var abnormal = [
    ["../../../g", "http://a/g"], ["../../../../g", "http://a/g"], ["/./g", "http://a/g"], ["/../g", "http://a/g"],
    ["g.", "http://a/b/c/g."], [".g", "http://a/b/c/.g"], ["g..", "http://a/b/c/g.."], ["..g", "http://a/b/c/..g"],
    ["./../g", "http://a/b/g"], ["./g/.", "http://a/b/c/g/"], ["g/./h", "http://a/b/c/g/h"], ["g/../h", "http://a/b/c/h"],
    ["g;x=1/./y", "http://a/b/c/g;x=1/y"], ["g;x=1/../y", "http://a/b/c/y"], ["g?y/./x", "http://a/b/c/g?y/./x"],
    ["g?y/../x", "http://a/b/c/g?y/../x"], ["g#s/./x", "http://a/b/c/g#s/./x"], ["g#s/../x", "http://a/b/c/g#s/../x"],
    ["http:g", "http:g"]
];
var i;
for (i = 0; i < normal.length; i++) eq(URI.resolve(base, normal[i][0]), normal[i][1], "RFC 3986 5.4.1 \"" + normal[i][0] + "\"");
for (i = 0; i < abnormal.length; i++) eq(URI.resolve(base, abnormal[i][0]), abnormal[i][1], "RFC 3986 5.4.2 \"" + abnormal[i][0] + "\"");
eq(URI.resolve("http://example.com", "x"), "http://example.com/x", "resolve: base with an empty path");
eq(URI.removeDotSegments("/a/b/c/./../../g"), "/a/g", "removeDotSegments (RFC 3986 5.2.4 example)");
eq(URI.removeDotSegments("mid/content=5/../6"), "mid/6", "removeDotSegments (relative)");

print(passed + " passed, " + failed + " failed");
if (IS_NODE) process.exitCode = failed ? 1 : 0; else WScript.Quit(failed ? 1 : 0);
