// uri.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
// 
// URI library (RFC 3986), ES3.
//
//   var URI = require("lib/uri");
//   var u = URI.parse("https://user:pw@example.com:8443/a/b?x=1&y=2#top");
//   // u.scheme "https", u.username "user", u.password "pw", u.host "example.com", u.port 8443,
//   // u.path "/a/b", u.queryString "x=1&y=2", u.query {x: "1", y: "2"}, u.fragment "top"
//   URI.format(u);                                     // the same URI again
//   URI.resolve("http://a/b/c/d;p?q", "../g");          // "http://a/b/g"
//   URI.parseQueryString("?a=1&a=2&b[c]=3&d=x+y");     // {a: ["1", "2"], "b/c": "3", d: "x y"}
//   URI.buildQueryString({ a: ["1", "2"], q: "x y" }); // "a=1&a=2&q=x%20y"
//
// Absent parts are null (an empty query "?" or fragment "#" is ""). parse() lower-cases
// the scheme and keeps the other parts as written; it does not decode the path.

var URI_RE = /^(?:([^:\/?#]+):)?(?:\/\/([^\/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#([\s\S]*))?$/;   // RFC 3986 appendix B

function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

function decodeComponent(s) {
    s = String(s).replace(/\+/g, " ");
    try {
        return decodeURIComponent(s);
    } catch (e) {
        return s;   // malformed percent-encoding: keep the text
    }
}

/////////////////////////////////////////////////////////////////////////////////
// Query strings
/////////////////////////////////////////////////////////////////////////////////

// "a=1&a=2&b[c]=3" -> {a: ["1", "2"], "b/c": "3"}: a repeated name gives an array, and
// brackets become "/" ("b[c]" -> "b/c", "d[]" -> "d/"), as in earlier versions.
// "+" is a space; a leading "?" and a "#fragment" are ignored.
function parseQueryString(queryString) {
    var query = {};
    var s = queryString === null || typeof queryString === "undefined" ? "" : String(queryString);
    var hash = s.indexOf("#");
    if (hash >= 0) s = s.substring(0, hash);
    if (s.charAt(0) === "?") s = s.substring(1);
    if (s === "") return query;

    var pairs = s.split("&");
    for (var i = 0; i < pairs.length; i++) {
        if (pairs[i] === "") continue;
        var eq = pairs[i].indexOf("=");
        var _k = decodeComponent(eq < 0 ? pairs[i] : pairs[i].substring(0, eq));
        var _v = eq < 0 ? "" : decodeComponent(pairs[i].substring(eq + 1));
        var parts = _k.split("["), names = [];
        for (var j = 0; j < parts.length; j++) {
            var p = parts[j];
            names.push(p.indexOf("]") < 0 ? p : p.substring(0, p.length - 1));
        }
        var path = names.join("/");

        if (hasOwn(query, path)) {
            if (query[path] instanceof Array) {
                query[path].push(_v);
            } else {
                query[path] = [query[path], _v];
            }
        } else {
            query[path] = _v;
        }
    }

    return query;
}

// {a: ["1", "2"], q: "x y", flag: true, skip: null} -> "a=1&a=2&q=x%20y&flag=true"
// (null and undefined values are left out; the order is the order of the keys)
function buildQueryString(query) {
    var out = [];
    for (var k in query) {
        if (!hasOwn(query, k)) continue;
        var v = query[k], list = v instanceof Array ? v : [v];
        for (var i = 0; i < list.length; i++) {
            if (list[i] === null || typeof list[i] === "undefined") continue;
            out.push(encodeURIComponent(k) + "=" + encodeURIComponent(String(list[i])));
        }
    }
    return out.join("&");
}

/////////////////////////////////////////////////////////////////////////////////
// Parse, format and resolve
/////////////////////////////////////////////////////////////////////////////////

function parseAuthority(authority, u) {
    var at = authority.lastIndexOf("@"), hostPort = authority;
    if (at >= 0) {
        var userinfo = authority.substring(0, at), colon = userinfo.indexOf(":");
        u.userinfo = userinfo;
        u.username = colon < 0 ? userinfo : userinfo.substring(0, colon);
        u.password = colon < 0 ? null : userinfo.substring(colon + 1);
        hostPort = authority.substring(at + 1);
    }
    var m = /^(\[[^\]]*\]|[^:]*)(?::(\d*))?$/.exec(hostPort);
    if (!m) throw new URIError("Invalid authority: " + authority);
    u.host = m[1];
    u.port = m[2] ? parseInt(m[2], 10) : null;
}

function parse(uri) {
    var s = String(uri);
    var m = URI_RE.exec(s);
    var u = {
        href: s,
        scheme: m[1] ? m[1].toLowerCase() : null,
        authority: null,
        userinfo: null,
        username: null,
        password: null,
        host: null,
        port: null,
        path: m[3] || "",
        queryString: null,
        query: {},
        fragment: null
    };
    // ES3 engines give "" instead of undefined for groups that did not take part,
    // so whether a part is present is read from the string itself
    var rest = m[1] ? s.substring(m[1].length + 1) : s;
    if (rest.substring(0, 2) === "//") u.authority = m[2] || "";
    var q = s.indexOf("?"), h = s.indexOf("#");
    if (q >= 0 && (h < 0 || q < h)) {
        u.queryString = m[4] || "";
        u.query = parseQueryString(u.queryString);
    }
    if (h >= 0) u.fragment = m[5] || "";
    if (u.authority !== null) parseAuthority(u.authority, u);
    return u;
}

// The parts of parse() back to a string (RFC 3986 section 5.3). host, port and
// userinfo (or username and password) are used when authority is not given.
function format(u) {
    var out = "";
    if (u.scheme) out += u.scheme + ":";
    var authority = typeof u.authority === "string" ? u.authority : null;
    if (authority === null && typeof u.host === "string") {
        authority = "";
        if (typeof u.userinfo === "string") authority += u.userinfo + "@";
        else if (typeof u.username === "string") authority += u.username + (typeof u.password === "string" ? ":" + u.password : "") + "@";
        authority += u.host;
        if (u.port !== null && typeof u.port !== "undefined" && u.port !== "") authority += ":" + u.port;
    }
    var path = u.path || "";
    if (authority !== null) {
        out += "//" + authority;
        if (path !== "" && path.charAt(0) !== "/") path = "/" + path;
    }
    out += path;
    var qs = typeof u.queryString === "string" ? u.queryString : null;
    if (qs === null && u.query && typeof u.query === "object") {
        var built = buildQueryString(u.query);
        if (built !== "") qs = built;
    }
    if (qs !== null) out += "?" + qs;
    if (typeof u.fragment === "string") out += "#" + u.fragment;
    return out;
}

// RFC 3986 section 5.2.4
function removeDotSegments(path) {
    var input = String(path), output = [];
    while (input.length) {
        if (input.substring(0, 3) === "../") input = input.substring(3);
        else if (input.substring(0, 2) === "./") input = input.substring(2);
        else if (input.substring(0, 3) === "/./") input = input.substring(2);
        else if (input === "/.") input = "/";
        else if (input.substring(0, 4) === "/../") { input = input.substring(3); output.pop(); }
        else if (input === "/..") { input = "/"; output.pop(); }
        else if (input === "." || input === "..") input = "";
        else {
            var start = input.charAt(0) === "/" ? 1 : 0;
            var next = input.indexOf("/", start);
            if (next < 0) next = input.length;
            output.push(input.substring(0, next));
            input = input.substring(next);
        }
    }
    return output.join("");
}

function mergePaths(base, ref) {
    if (base.authority !== null && base.path === "") return "/" + ref;
    var slash = base.path.lastIndexOf("/");
    return (slash < 0 ? "" : base.path.substring(0, slash + 1)) + ref;
}

// RFC 3986 section 5.2.2 (strict): a reference resolved against a base URI
function resolve(base, reference) {
    var b = typeof base === "string" ? parse(base) : base;
    var r = parse(reference), t = {};
    if (r.scheme !== null) {
        t.scheme = r.scheme; t.authority = r.authority; t.path = removeDotSegments(r.path); t.queryString = r.queryString;
    } else {
        if (r.authority !== null) {
            t.authority = r.authority; t.path = removeDotSegments(r.path); t.queryString = r.queryString;
        } else {
            if (r.path === "") {
                t.path = b.path;
                t.queryString = r.queryString !== null ? r.queryString : b.queryString;
            } else {
                t.path = r.path.charAt(0) === "/" ? removeDotSegments(r.path) : removeDotSegments(mergePaths(b, r.path));
                t.queryString = r.queryString;
            }
            t.authority = b.authority;
        }
        t.scheme = b.scheme;
    }
    t.fragment = r.fragment;
    return format(t);
}

exports.parseQueryString = parseQueryString;
exports.buildQueryString = buildQueryString;
exports.parse = parse;
exports.format = format;
exports.resolve = resolve;
exports.removeDotSegments = removeDotSegments;

exports.VERSIONINFO = "URI Lib (uri.js) version 0.2";
exports.global = global;
exports.require = global.require;
