// cookie.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
// 
// Cookie API for the HTML application (app.hta) and other pages with a `document`.
//
//   var Cookie = require("lib/cookie").create();
//   Cookie.set("lang", "ko");                          // expires in 90 days (setExpireDays)
//   Cookie.set("session", "abc", { days: 0 });          // a session cookie
//   Cookie.set("token", "x", { maxAge: 3600, secure: true, sameSite: "Strict" });
//   Cookie.get("lang");                                 // "ko" (null if there is none)
//   Cookie.has("lang"); Cookie.keys(); Cookie.getAll();
//   Cookie.remove("lang");
//   Cookie.clear();                                     // removes every cookie this page can see
//
// Names and values are percent-encoded (encodeURIComponent). Values written by earlier
// versions with escape() are still read. Without a document (cscript), the methods
// warn and do nothing. parse() and serialize() work anywhere.

var DAY_MS = 24 * 60 * 60 * 1000;

var WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function pad2(n) { return (n < 10 ? "0" : "") + n; }

// IMF-fixdate ("Wed, 02 Jan 2030 03:04:05 GMT"); toUTCString() differs between engines
function httpDate(d) {
    return WEEKDAYS[d.getUTCDay()] + ", " + pad2(d.getUTCDate()) + " " + MONTHS[d.getUTCMonth()] + " " +
        d.getUTCFullYear() + " " + pad2(d.getUTCHours()) + ":" + pad2(d.getUTCMinutes()) + ":" + pad2(d.getUTCSeconds()) + " GMT";
}

function warn(message) {
    if (typeof console !== "undefined" && console.warn) console.warn(message);
}

function trim(s) {
    return String(s).replace(/^[\s\u00A0]+|[\s\u00A0]+$/g, "");
}

function decode(s) {
    try {
        return decodeURIComponent(s);
    } catch (e) {
        return unescape(s);   // written with escape() (e.g. %uXXXX, %E9)
    }
}

// "a=1; b=2" -> { a: "1", b: "2" } (the first of two cookies with the same name wins)
function parse(cookieString) {
    var result = {}, parts = String(cookieString || "").split(";");
    for (var i = 0; i < parts.length; i++) {
        var part = trim(parts[i]);
        if (part === "") continue;
        var eq = part.indexOf("=");
        var name = decode(trim(eq < 0 ? part : part.substring(0, eq)));
        var value = eq < 0 ? "" : trim(part.substring(eq + 1));
        if (value.length >= 2 && value.charAt(0) === "\"" && value.charAt(value.length - 1) === "\"") {
            value = value.substring(1, value.length - 1);
        }
        if (name !== "" && !Object.prototype.hasOwnProperty.call(result, name)) result[name] = decode(value);
    }
    return result;
}

// A Set-Cookie style string for document.cookie.
// options: days (0: session cookie), expires (Date), maxAge (seconds), path, domain,
// secure, sameSite ("Strict", "Lax" or "None"). Defaults: path "/", no expiry.
function serialize(name, value, options) {
    var o = options || {};
    name = String(name);
    if (name === "") throw new TypeError("A cookie needs a name");
    var out = [encodeURIComponent(name) + "=" + encodeURIComponent(value === null || typeof value === "undefined" ? "" : String(value))];
    var expires = null;
    if (o.expires instanceof Date) {
        expires = o.expires;
    } else if (typeof o.days === "number" && o.days !== 0) {
        expires = new Date(new Date().getTime() + o.days * DAY_MS);
    }
    if (expires) out.push("expires=" + httpDate(expires));
    if (typeof o.maxAge === "number") out.push("max-age=" + Math.floor(o.maxAge));
    var path = typeof o.path === "string" && o.path !== "" ? o.path : "/";
    if (/[;\x00-\x1F\x7F]/.test(path)) throw new TypeError("Invalid cookie path: " + path);
    out.push("path=" + path);
    if (o.domain) {
        if (/[;\s\x00-\x1F\x7F]/.test(o.domain)) throw new TypeError("Invalid cookie domain: " + o.domain);
        out.push("domain=" + o.domain);
    }
    if (o.sameSite) {
        var s = String(o.sameSite).toLowerCase();
        if (s !== "strict" && s !== "lax" && s !== "none") throw new TypeError("Invalid SameSite value: " + o.sameSite);
        out.push("samesite=" + s.charAt(0).toUpperCase() + s.substring(1));
    }
    if (o.secure || (o.sameSite && String(o.sameSite).toLowerCase() === "none")) out.push("secure");
    return out.join("; ");
}

var CookieObject = function(doc) {
    this.document = doc || (typeof document !== "undefined" ? document : null);
    this.expireDays = 90;
    this.path = "/";
    this.domain = "";
    this.secure = false;
    this.sameSite = "";

    this.setExpireDays = function(days) {
        this.expireDays = days;
        return this;
    };

    this.setPath = function(path) {
        this.path = path;
        return this;
    };

    this.setDomain = function(domain) {
        this.domain = domain;
        return this;
    };

    this.setSecure = function(secure) {
        this.secure = !!secure;
        return this;
    };

    this.setSameSite = function(sameSite) {
        this.sameSite = sameSite;
        return this;
    };

    this.isEnabled = function() {
        return this.document !== null && typeof this.document === "object" && typeof this.document.cookie !== "undefined";
    };

    this.options = function(options) {
        var o = options || {}, r = {};
        r.days = typeof o.days === "number" ? o.days : this.expireDays;
        if (o.expires instanceof Date) r.expires = o.expires;
        if (typeof o.maxAge === "number") r.maxAge = o.maxAge;
        r.path = typeof o.path === "string" ? o.path : this.path;
        r.domain = typeof o.domain === "string" ? o.domain : this.domain;
        r.secure = typeof o.secure === "boolean" ? o.secure : this.secure;
        r.sameSite = typeof o.sameSite === "string" ? o.sameSite : this.sameSite;
        return r;
    };

    this.set = function(key, value, options) {
        if (!this.isEnabled()) {
            warn("CookieObject.set() -> cookies are not supported here (no document)");
            return false;
        }
        this.document.cookie = serialize(key, value, this.options(options));
        return true;
    };

    this.add = this.set;   // earlier name

    this.getAll = function() {
        if (!this.isEnabled()) {
            warn("CookieObject.getAll() -> cookies are not supported here (no document)");
            return {};
        }
        return parse(this.document.cookie);
    };

    this.get = function(key) {
        var all = this.getAll();
        return Object.prototype.hasOwnProperty.call(all, String(key)) ? all[String(key)] : null;
    };

    this.has = function(key) {
        return this.get(key) !== null;
    };

    this.keys = function() {
        var all = this.getAll(), keys = [];
        for (var k in all) if (Object.prototype.hasOwnProperty.call(all, k)) keys.push(k);
        return keys;
    };

    // The path and domain must be those the cookie was set with.
    this.remove = function(key, options) {
        if (!this.isEnabled()) {
            warn("CookieObject.remove() -> cookies are not supported here (no document)");
            return false;
        }
        var o = this.options(options);
        o.days = 0;
        o.maxAge = 0;
        o.expires = new Date(0);
        this.document.cookie = serialize(key, "", o);
        return true;
    };

    this.clear = function(options) {
        var keys = this.keys();
        for (var i = 0; i < keys.length; i++) this.remove(keys[i], options);
        return keys.length;
    };
};

exports.CookieObject = CookieObject;
exports.create = function(doc) {
    return new CookieObject(doc);
};
exports.parse = parse;
exports.serialize = serialize;

exports.VERSIONINFO = "Cookie API (cookie.js) version 0.2";
exports.AUTHOR = "gnh1201@catswords.re.kr";
exports.global = global;
exports.require = global.require;
