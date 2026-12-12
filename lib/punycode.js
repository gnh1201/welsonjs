// punycode.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
// 
// Punycode (RFC 3492) and IDNA host name conversion, in ES3, without a server.
//
// Earlier versions sent the host name to a remote JSON-RPC relay that ran it inside a
// PHP expression (Punycode::encodeHostname('...')). That needed a private server and
// passed unescaped input into code; the conversion now runs here.
//
//   var Punycode = require("lib/punycode");
//   Punycode.encode("\uD55C\uAD6D.com");     // "xn--3e0b707e.com"  (host name)
//   Punycode.decode("xn--3e0b707e.com");      // "\uD55C\uAD6D.com"
//   Punycode.encodeLabel("b\u00FCcher");      // "bcher-kva"         (raw Punycode)
//   Punycode.decodeLabel("bcher-kva");        // "b\u00FCcher"
//
// encode() (toASCII) lower-cases ASCII letters and maps the dots U+3002, U+FF0E and
// U+FF61 to ".". It does not apply Unicode normalization (NFC) or the UTS #46 mapping
// table: pass names that are already in their normal form.

var BASE = 36, TMIN = 1, TMAX = 26, SKEW = 38, DAMP = 700;
var INITIAL_BIAS = 72, INITIAL_N = 128, DELIMITER = "-";
var MAX_INT = 2147483647;
var ACE_PREFIX = "xn--";
var SEPARATORS = /[\u002E\u3002\uFF0E\uFF61]/g;

function PunycodeError(message) {
    this.name = "PunycodeError";
    this.message = message;
}
PunycodeError.prototype = new Error();
PunycodeError.prototype.constructor = PunycodeError;

// UTF-16 string -> array of code points
function ucs2decode(s) {
    var out = [], i = 0, c, d;
    s = String(s);
    while (i < s.length) {
        c = s.charCodeAt(i++);
        if (c >= 0xD800 && c <= 0xDBFF && i < s.length) {
            d = s.charCodeAt(i);
            if (d >= 0xDC00 && d <= 0xDFFF) {
                out.push(((c - 0xD800) * 0x400) + (d - 0xDC00) + 0x10000);
                i++;
                continue;
            }
        }
        out.push(c);
    }
    return out;
}

// array of code points -> UTF-16 string
function ucs2encode(points) {
    var out = [], i, cp;
    for (i = 0; i < points.length; i++) {
        cp = points[i];
        if (cp < 0 || cp > 0x10FFFF) throw new PunycodeError("Invalid code point: " + cp);
        if (cp > 0xFFFF) {
            cp -= 0x10000;
            out.push(String.fromCharCode(0xD800 + Math.floor(cp / 0x400), 0xDC00 + (cp % 0x400)));
        } else {
            out.push(String.fromCharCode(cp));
        }
    }
    return out.join("");
}

function digitToBasic(d) {
    // 0..25 -> a..z, 26..35 -> 0..9
    return String.fromCharCode(d < 26 ? d + 97 : d + 22);
}

function basicToDigit(c) {
    if (c >= 48 && c <= 57) return c - 22;    // 0-9
    if (c >= 65 && c <= 90) return c - 65;    // A-Z
    if (c >= 97 && c <= 122) return c - 97;   // a-z
    return BASE;
}

function adapt(delta, numPoints, firstTime) {
    var k = 0;
    delta = firstTime ? Math.floor(delta / DAMP) : delta >> 1;
    delta += Math.floor(delta / numPoints);
    while (delta > ((BASE - TMIN) * TMAX) >> 1) {
        delta = Math.floor(delta / (BASE - TMIN));
        k += BASE;
    }
    return Math.floor(k + (BASE - TMIN + 1) * delta / (delta + SKEW));
}

// RFC 3492 section 6.3: Unicode string -> Punycode (without the "xn--" prefix)
function encodeLabel(input) {
    var points = ucs2decode(input), output = [], i, cp;
    var n = INITIAL_N, delta = 0, bias = INITIAL_BIAS;
    for (i = 0; i < points.length; i++) {
        if (points[i] < 0x80) output.push(String.fromCharCode(points[i]));
    }
    var basicLength = output.length, handled = basicLength;
    if (basicLength) output.push(DELIMITER);
    while (handled < points.length) {
        var m = MAX_INT;
        for (i = 0; i < points.length; i++) {
            cp = points[i];
            if (cp >= n && cp < m) m = cp;
        }
        if (m - n > Math.floor((MAX_INT - delta) / (handled + 1))) throw new PunycodeError("Overflow");
        delta += (m - n) * (handled + 1);
        n = m;
        for (i = 0; i < points.length; i++) {
            cp = points[i];
            if (cp < n && ++delta > MAX_INT) throw new PunycodeError("Overflow");
            if (cp === n) {
                var q = delta;
                for (var k = BASE; ; k += BASE) {
                    var t = k <= bias ? TMIN : (k >= bias + TMAX ? TMAX : k - bias);
                    if (q < t) break;
                    output.push(digitToBasic(t + (q - t) % (BASE - t)));
                    q = Math.floor((q - t) / (BASE - t));
                }
                output.push(digitToBasic(q));
                bias = adapt(delta, handled + 1, handled === basicLength);
                delta = 0;
                handled++;
            }
        }
        delta++;
        n++;
    }
    return output.join("");
}

// RFC 3492 section 6.2: Punycode (without the "xn--" prefix) -> Unicode string
function decodeLabel(input) {
    input = String(input);
    var output = [], i = 0, n = INITIAL_N, bias = INITIAL_BIAS, j;
    var basic = input.lastIndexOf(DELIMITER);
    if (basic < 0) basic = 0;
    for (j = 0; j < basic; j++) {
        if (input.charCodeAt(j) >= 0x80) throw new PunycodeError("Not a basic code point: " + input.charAt(j));
        output.push(input.charCodeAt(j));
    }
    for (var index = basic > 0 ? basic + 1 : 0; index < input.length; ) {
        var oldi = i, w = 1;
        for (var k = BASE; ; k += BASE) {
            if (index >= input.length) throw new PunycodeError("Invalid input: " + input);
            var digit = basicToDigit(input.charCodeAt(index++));
            if (digit >= BASE) throw new PunycodeError("Invalid digit in: " + input);
            if (digit > Math.floor((MAX_INT - i) / w)) throw new PunycodeError("Overflow");
            i += digit * w;
            var t = k <= bias ? TMIN : (k >= bias + TMAX ? TMAX : k - bias);
            if (digit < t) break;
            if (w > Math.floor(MAX_INT / (BASE - t))) throw new PunycodeError("Overflow");
            w *= BASE - t;
        }
        var len = output.length + 1;
        bias = adapt(i - oldi, len, oldi === 0);
        if (Math.floor(i / len) > MAX_INT - n) throw new PunycodeError("Overflow");
        n += Math.floor(i / len);
        i %= len;
        if (n > 0x10FFFF || (n >= 0xD800 && n <= 0xDFFF)) throw new PunycodeError("Invalid code point: " + n);
        output.splice(i++, 0, n);
    }
    return ucs2encode(output);
}

function mapLabels(domain, fn) {
    domain = String(domain);
    // keep a "user@" part of an e-mail address as it is
    var at = domain.lastIndexOf("@"), prefix = "";
    if (at >= 0) {
        prefix = domain.substring(0, at + 1);
        domain = domain.substring(at + 1);
    }
    var labels = domain.replace(SEPARATORS, ".").split("."), out = [];
    for (var i = 0; i < labels.length; i++) out.push(fn(labels[i]));
    return prefix + out.join(".");
}

function hasNonAscii(s) {
    return /[^\x00-\x7F]/.test(s);
}

// toASCII: host name (or e-mail address) -> ASCII ("xn--" labels where needed)
function encode(domain) {
    return mapLabels(domain, function(label) {
        if (!hasNonAscii(label)) return label.toLowerCase();
        var lower = label.replace(/[A-Z]+/g, function(s) { return s.toLowerCase(); });
        return ACE_PREFIX + encodeLabel(lower);
    });
}

// toUnicode: decodes the "xn--" labels of a host name (or e-mail address)
function decode(domain) {
    return mapLabels(domain, function(label) {
        if (label.substring(0, 4).toLowerCase() === ACE_PREFIX) return decodeLabel(label.substring(4).toLowerCase());
        return label;
    });
}

exports.encode = encode;
exports.decode = decode;
exports.toASCII = encode;
exports.toUnicode = decode;
exports.encodeLabel = encodeLabel;
exports.decodeLabel = decodeLabel;
exports.ucs2decode = ucs2decode;
exports.ucs2encode = ucs2encode;
exports.PunycodeError = PunycodeError;

exports.VERSIONINFO = "Punycode Conversion (punycode.js) version 0.3";
exports.AUTHOR = "gnh1201@catswords.re.kr";
exports.global = global;
exports.require = global.require;
