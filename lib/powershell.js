// powershell.js
// Copyright 2019-2025, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
// 
// Powershell Interface API
// 
var SHELL = require("lib/shell");

var PowershellObject = function() {
    var _interface = SHELL.create();

    this.execType = "ps1";
    this.dataType = -1;
    this.target = null;
    
    this.setExecType = function(execType) {
        this.execType = execType;
        return this;
    };

    this.load = function(script) {
        this.target = script;
        this.dataType = 0;
        return this;
    };

    this.loadCommand = function(command) {
        this.target = command;
        this.dataType = 1;
        return this;
    };

    this.loadFile = function(filename) {
        this.target = filename;
        this.dataType = 2;
        return this;
    };

    this.loadUrl = function(url) {
        this.target = url;
        this.dataType = 3;
        return this;
    };

    // a script encoded in Base64 (UTF-8); PowerShell decodes it
    this.loadBase64 = function(encoded) {
        this.target = encoded;
        this.dataType = 4;
        return this;
    };

    // For example:
    //   file:C:\\a\\b\\c
    //   http://
    //   https://
    //   data:text/plain;base64,SGVsbG8sIFdvcmxkIQ==
    this.loadURI = function(uri) {
        var pos = uri.indexOf(':');
        var scheme = (pos < 0 ? '' : uri.substring(0, pos));
        var target = (pos < 0 ? uri : uri.substring(pos + 1));

        switch (scheme) {
            case 'http':
            case 'https':
                this.loadUrl(uri);  // keep the scheme
                break;

            case 'file':
                this.loadFile(target);
                break;

            case 'data':
                // data:[<mediatype>][;base64],<data>
                var comma = target.indexOf(',');
                var meta = (comma < 0 ? '' : target.substring(0, comma));
                var data = (comma < 0 ? target : target.substring(comma + 1));
                if (/;base64$/i.test(meta)) {
                    // the payload may be percent-encoded (%2B, %2F, %3D) like any URI part
                    try {
                        this.loadBase64(decodeURIComponent(data));
                    } catch (e) {
                        console.error("Invalid data URI: " + (e.message || e.description || e));
                        this.target = null;
                        this.dataType = -1;
                    }
                } else {
                    try {
                        this.load(decodeURIComponent(data));
                    } catch (e) {
                        console.error("Invalid data URI: " + (e.message || e.description || e));
                        this.target = null;  // nothing is loaded: exec() refuses instead of running an earlier target
                        this.dataType = -1;
                    }
                }
                break;

            default:
                console.error("Invalid scheme");
                this.target = null;
                this.dataType = -1;
        }
        return this;
    };
    
    this.build = function(args) {
        // without a target the shell would start an interactive session and wait
        if (this.target == null || this.dataType < 0) {
            throw new Error("Nothing to run: load a script, command, file or URI first");
        }

        if (this.execType != "ps1") {
            console.warn("The execType is not set 'ps1'. Will be forward it to the default shell.");
            return SHELL.build(this.target);
        }

        var cmd = [
            "-NoProfile",
            "-ExecutionPolicy",
            "ByPass",
            "-nologo"
        ];    // default arguments

        switch (this.dataType) {
            case 4:    // dataType: Base64 encoded script(4)
                cmd.push("-Command");
                cmd.push("& {[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + String(this.target).replace(/[^A-Za-z0-9+\/=]/g, '') + "')) | Invoke-Expression}");
                break;

            case 3:    // dataType: URL(3)
                // the script is run as it arrives, so it has to come over TLS
                if (!/^https:\/\//i.test(String(this.target))) {
                    throw new Error("Only an https URL is run: " + String(this.target).replace(/[?#].*$/, ""));
                }
                cmd.push("-Command");
                // Invoke-WebRequest follows redirects: the address it ended at must still be https
                // (ResponseUri in Windows PowerShell, RequestMessage.RequestUri in PowerShell 7)
                cmd.push("& {$r = Invoke-WebRequest -UseBasicParsing -Uri " + psLiteral(this.target) + "; " +
                    "$u = $r.BaseResponse.ResponseUri; if ($u -eq $null) { $u = $r.BaseResponse.RequestMessage.RequestUri }; " +
                    "if ($u -eq $null -or $u.Scheme -ne 'https') { throw ('Not run: the script did not come from an https URL: ' + $u) }; " +
                    "$r.Content | Invoke-Expression}");
                break;
        
            case 2:   // dataType: file(2)
                cmd.push("-file");
                cmd.push(this.target + ".ps1");
                break;
            
            case 1:   // dataType: command(1)
                cmd.push("-Command");
                if (typeof this.target === "string") {
                    cmd.push(scriptBlock(this.target));
                } else {
                    // An array is one PowerShell command: each element is a PowerShell literal
                    // in single quotes (unless it is a plain word or parameter), run with the
                    // call operator. A double quote in an element is written as [char]34, so the
                    // -Command argument holds no double quote and cmd.exe keeps & and | inside
                    // its quotes. PowerShell also ends a single-quoted string at U+2018-U+201B;
                    // each of those is doubled like the apostrophe.
                    cmd.push(this.target.length === 0 ? "& {}" : "& {& " + this.target.map(function(s) {
                        s = String(s);
                        // a plain word or parameter stays as it is; a comma would make an array
                        // and a leading @ would splat a variable, so those are quoted
                        // nor may it start like a number (0x1F, 1e3, 2gb, -5 are numbers to PowerShell)
                        if (/^(?:[A-Za-z_\/\\:]|-[A-Za-z])[A-Za-z0-9_\-.\/:\\+@]*$/.test(s)) return s;
                        var parts = s.split('"');
                        for (var i = 0; i < parts.length; i++) {
                            parts[i] = "'" + parts[i].replace(/['\u2018\u2019\u201A\u201B]/g, "$&$&") + "'";
                        }
                        return parts.length === 1 ? parts[0] : "(" + parts.join(" + [char]34 + ") + ")";
                    }).join(" ") + "}");
                }
                break;

            case 0:   // dataType: script(0)
                cmd.push("-Command");
                cmd.push(scriptBlock(this.target));
                break;
  
            default:
                break;
        }

        if (typeof(args) !== "undefined") {
            cmd = cmd.concat(args);
        }
 
        return cmd;
    };

    this.exec = function(args) {
        return _interface.exec(this.build(args));
    };

    // The PowerShell command (an array) that runAs() runs: Start-Process of cmd with the
    // built command line, elevated.
    this.runAsCommand = function(args) {
        var built = this.build(args);
        if (typeof built !== "string") {
            built = SHELL.build(["powershell.exe"].concat(built));
        }
        // an array command: the double quotes of the built command line become [char]34,
        // so cmd.exe keeps the & of the -Command argument inside its quotes
        return ["Start-Process", "cmd", "/q /c " + built, "-Verb", "RunAs"];
    };

    this.runAs = function(args) {
        return create().loadCommand(this.runAsCommand(args)).exec();
    };

    // set the location of PowerShell runtime
    _interface.setPrefix("powershell.exe");
}

// Runs a script as a script block. A script with a double quote goes as Base64 (UTF-8), as
// cmd.exe would take its quotes as the end of the -Command argument (and & or | after them
// as another command); it runs in the same way, as a script block of its own.
function scriptBlock(script) {
    script = String(script);
    if (script.indexOf('"') < 0) return "& {" + script + "}";
    return "& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" +
        utf8Base64(script) + "'))))";
}

function utf8Base64(s) {
    var bytes = [], i, c, d, out = [];
    var A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    for (i = 0; i < s.length; i++) {
        c = s.charCodeAt(i);
        if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length && (d = s.charCodeAt(i + 1)) >= 0xDC00 && d <= 0xDFFF) {
            c = 0x10000 + ((c - 0xD800) << 10) + (d - 0xDC00); i++;
        } else if (c >= 0xD800 && c <= 0xDFFF) {
            c = 0xFFFD;   // a lone surrogate
        }
        if (c < 0x80) bytes.push(c);
        else if (c < 0x800) bytes.push(0xC0 | (c >> 6), 0x80 | (c & 63));
        else if (c < 0x10000) bytes.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
        else bytes.push(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    for (i = 0; i < bytes.length; i += 3) {
        var n = (bytes[i] << 16) | ((i + 1 < bytes.length ? bytes[i + 1] : 0) << 8) | (i + 2 < bytes.length ? bytes[i + 2] : 0);
        out.push(A.charAt((n >> 18) & 63), A.charAt((n >> 12) & 63),
            i + 1 < bytes.length ? A.charAt((n >> 6) & 63) : "=", i + 2 < bytes.length ? A.charAt(n & 63) : "=");
    }
    return out.join("");
}

// A PowerShell single-quoted string. PowerShell ends one at ' and at U+2018-U+201B
// too, so each of them is doubled.
function psLiteral(s) {
    return "'" + String(s).replace(/['\u2018\u2019\u201A\u201B]/g, "$&$&") + "'";
}

function create() {
	return new PowershellObject();
}

function execScript(scriptName, args) {
    return create().loadFile(scriptName).exec(args);
}

function execCommand(cmd) {
    return create().loadCommand(cmd).exec();
}

function runAs(cmd) {
    return create().setExecType("cmd").loadCommand(cmd).runAs();
}

exports.create = create;
exports.execScript = execScript;
exports.execCommand = execCommand;
exports.runAs = runAs;

exports.VERSIONINFO = "Powershell Interface (powershell.js) version 0.1.5";
exports.AUTHOR = "gnh1201@catswords.re.kr";
exports.global = global;
exports.require = global.require;
