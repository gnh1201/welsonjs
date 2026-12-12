// cookie-tests.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Tests of lib/cookie.js. ES3: runs on Node.js and on the WSH JScript engine.
//   node tests/modules/cookie-tests.js
//   cscript //nologo tests\modules\cookie-tests.js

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
var C = loadLib("lib/cookie.js");

// A cookie jar that behaves like a browser for one page: after the code writes
// document.cookie, sync() applies the write and puts the visible cookies back.
function FakeDocument() { this.cookie = ""; this.jar = {}; this.order = []; this.writes = []; }
FakeDocument.prototype.sync = function() {
    var line = this.cookie;
    if (line !== this.visible()) {
        this.writes.push(line);
        var parts = line.split(";"), nv = parts[0], eq = nv.indexOf("=");
        var name = nv.substring(0, eq), value = nv.substring(eq + 1), attrs = {};
        for (var i = 1; i < parts.length; i++) {
            var a = parts[i].replace(/^\s+|\s+$/g, ""), e = a.indexOf("=");
            attrs[(e < 0 ? a : a.substring(0, e)).toLowerCase()] = e < 0 ? true : a.substring(e + 1);
        }
        var expired = ("max-age" in attrs && parseInt(attrs["max-age"], 10) <= 0) ||
            ("expires" in attrs && new Date(attrs.expires).getTime() <= new Date().getTime());
        var key = name + "|" + (attrs.path || "/") + "|" + (attrs.domain || "");
        if (expired) {
            delete this.jar[key];
        } else {
            if (!(key in this.jar)) this.order.push(key);
            this.jar[key] = { name: name, value: value, attrs: attrs };
        }
    }
    this.cookie = this.visible();
};
FakeDocument.prototype.visible = function() {
    var out = [];
    for (var i = 0; i < this.order.length; i++) {
        var c = this.jar[this.order[i]];
        if (c) out.push(c.name + "=" + c.value);
    }
    return out.join("; ");
};
FakeDocument.prototype.last = function() { return this.writes[this.writes.length - 1] || ""; };

// --- parse / serialize (no document needed) --------------------------------------
var p = C.parse("a=1; b=hello%20world;c=\"quoted\" ;  d=; e ; a=2");
eq(p.a, "1", "parse: first cookie of a name wins");
eq(p.b, "hello world", "parse: percent-decoded");
eq(p.c, "quoted", "parse: quotes removed");
eq(p.d, "", "parse: empty value");
eq(p.e, "", "parse: name without =");
eq(C.parse("x=%u D55C").x, "%u D55C", "parse: invalid escapes are kept");
eq(C.parse("x=%uD55C%uAD6D").x, "\uD55C\uAD6D", "parse: values written with escape() (%uXXXX)");
eq(C.parse("x=caf%E9").x, "caf\u00E9", "parse: values written with escape() (%E9)");
eq(C.parse("").a, undefined, "parse: empty string");
eq(C.parse(null).a, undefined, "parse: null");

eq(C.serialize("a b", "x;y=z"), "a%20b=x%3By%3Dz; path=/", "serialize: name and value are encoded; default path");
eq(C.serialize("k", "\uD55C"), "k=%ED%95%9C; path=/", "serialize: UTF-8 percent-encoding");
var exp = new Date(Date.UTC(2030, 0, 2, 3, 4, 5));
eq(C.serialize("k", "v", { expires: exp }), "k=v; expires=Wed, 02 Jan 2030 03:04:05 GMT; path=/", "serialize: expires as an HTTP date");
eq(C.serialize("k", "v", { maxAge: 60.9, path: "/app", domain: "example.com", secure: true, sameSite: "lax" }),
    "k=v; max-age=60; path=/app; domain=example.com; samesite=Lax; secure", "serialize: max-age, path, domain, SameSite, secure");
eq(C.serialize("k", "v", { sameSite: "None" }), "k=v; path=/; samesite=None; secure", "serialize: SameSite=None implies secure");
check(/expires=/.test(C.serialize("k", "v", { days: 1 })), "serialize: days");
check(!/expires=/.test(C.serialize("k", "v", { days: 0 })), "serialize: days 0 is a session cookie");
eq(C.serialize("k", null), "k=; path=/", "serialize: null value");
function throwsType(fn) { try { fn(); } catch (e) { return e instanceof TypeError; } return false; }
check(throwsType(function() { C.serialize("", "v"); }), "serialize: empty name throws");
check(throwsType(function() { C.serialize("k", "v", { path: "/a; domain=evil" }); }), "serialize: ';' in the path throws");
check(throwsType(function() { C.serialize("k", "v", { domain: "a.com; secure" }); }), "serialize: ';' in the domain throws");
check(throwsType(function() { C.serialize("k", "v", { sameSite: "sometimes" }); }), "serialize: invalid SameSite throws");

// --- CookieObject on a document ---------------------------------------------------
var doc = new FakeDocument();
var jar = C.create(doc);
check(jar.isEnabled(), "isEnabled() with a document");
eq(jar.set("lang", "ko"), true, "set() returns true");
doc.sync();
check(/^lang=ko; expires=.* GMT; path=\/$/.test(doc.last()), "set(): 90 days by default: " + doc.last());
var days = (new Date(doc.last().replace(/^.*expires=([^;]*);.*$/, "$1")).getTime() - new Date().getTime()) / 86400000;
check(days > 89.9 && days <= 90.01, "set(): expiry about 90 days from now (" + days + ")");
eq(jar.get("lang"), "ko", "get()");
eq(jar.get("missing"), null, "get(): null when missing");
jar.add("name", "\uD55C\uAD6D\uC5B4 ; = text"); doc.sync();
eq(jar.get("name"), "\uD55C\uAD6D\uC5B4 ; = text", "add() (earlier name) round-trips special characters and UTF-8");
check(jar.has("lang") && !jar.has("missing"), "has()");
eq(jar.keys().join(","), "lang,name", "keys()");
eq(jar.getAll().lang, "ko", "getAll()");

jar.setExpireDays(1).setPath("/app").setSecure(true).setSameSite("Strict");
jar.set("pref", "1"); doc.sync();
check(/path=\/app; samesite=Strict; secure$/.test(doc.last()), "defaults from the setters: " + doc.last());
jar.set("s", "x", { days: 0, path: "/", secure: false, sameSite: "" }); doc.sync();
eq(doc.last(), "s=x; path=/", "per-call options override the defaults");

eq(jar.remove("lang", { path: "/" }), true, "remove() returns true");
doc.sync();
check(/^lang=; expires=Thu, 01 Jan 1970 00:00:00 GMT; max-age=0; path=\/; samesite=Strict; secure$/.test(doc.last()), "remove(): expired cookie: " + doc.last());
eq(jar.get("lang"), null, "remove(): gone");

doc.cookie = "legacy=%uD55C%20x"; doc.sync();
eq(jar.get("legacy"), "\uD55C x", "get(): reads a value written with escape() by version 0.1");

var removed = jar.clear({ path: "/" });
doc.sync();
check(removed >= 1, "clear() returns the number of cookies removed (" + removed + ")");

// --- without a document -------------------------------------------------------------
var G = IS_NODE ? global : GLOBAL;
var savedConsole = G.console, warnings = [];
G.console = { warn: function(m) { warnings.push(m); }, log: function() {}, error: function() {} };
var none = new C.CookieObject(null);
none.document = null;
var r1 = none.isEnabled(), r2 = none.set("a", "b"), r3 = none.get("a"), r4 = none.remove("a"), r5 = none.keys().length;
G.console = savedConsole;
check(!r1 && r2 === false && r3 === null && r4 === false && r5 === 0, "without a document: nothing is written, get() is null");
check(warnings.length >= 3 && /not supported|does not supported/.test(warnings[0]), "without a document: warnings");

print(passed + " passed, " + failed + " failed");
if (IS_NODE) process.exitCode = failed ? 1 : 0; else WScript.Quit(failed ? 1 : 0);
