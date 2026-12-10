// app.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr>, Catswords OSS, WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
// #OPENTOWORK
// 
// Bootstrap code for running a javascript app in windows.  Run as:
// cscript.js app.js <appname> <app arguments> ...
// 
"use strict";

var ALLOW_UNSAFE_EVAL = false; // Verify the evaluator with testEvaluator() before using eval().
var ALLOW_UNSAFE_OUTBOUND = false; // When false, outbound data must pass the launcher's guard. Covers LanguageInferenceEngine requests and MCP tool results only, not other network calls. See docs/llm-guard-flow.md.
var MANAGED_DEBUG = false;  // Print the debug events of every WelsonJS.ManagedObject component: true, or the lowest level to print ("debug", "info", "warn", "error"). Also the /managed-debug option or WELSONJS_MANAGED_DEBUG=1.
var STRICT_INTEGRITY = false;  // When enabled, only scripts matching a trusted integrity hash may execute.
var INTEGRITY_ALGORITHM = "default";  // "default" uses Adler-32; SHA-256/384/512 use the built-in .NET implementation.
var INTEGRITY_ALLOWED_ALGORITHMS = {
    "sha1": false, // Enable only for compatibility with Windows XP and earlier.
    "sha256": true,
    "sha384": true,
    "sha512": true
};
var INTEGRITY_HASHES = {/* // Integrity hashes for the "helloworld" example
    "7b5c4d89": true, "779be011": true, "c9dee731": true,
    "f1f021aa": true, "31868529": true, "33a07569": true,
    "bef1d428": true, "fc87516d": true, "45d5a78b": true,
    "38768236": true, "c51e7fc4": true, "cbd7d9d6": true,
    "8c47c4c5": true, "3b0772dd": true, "2eb51cc4": true,
    "59d846e3": true, "ed349cb7": true, "68b231de": true,
    "5e5157c1": true, "e1de4567": true, "98524d82": true
*/};

/**
 * @param {number} status The exit status code.
 */
var exit = function(status) {
    console.error("Exit", status, "caused");

    if (typeof WScript !== "undefined") {
        WScript.Quit(status);
        return;
    } else if (typeof window !== "undefined") {
        window.close();
        return;
    }

    // to exit completely
    throw new Error("Exit " + status + " caused");
};

/**
 * @param {Function} f The function to execute.
 * @param {any} defaultValue The default value to return if the function throws an error.
 * @param {Function} finalizer The function to execute after the function is executed, regardless of whether it throws an error or not.
 * @param {Function} fallback The function to execute if the function throws an error.
 * @param {Error} error The error object to pass to the fallback function.
 */
var optional = function(f, defaultValue, finalizer, fallback, error) {
    var result = defaultValue;
    var currentError = null;

    try {
        if (typeof f !== "function") {
            throw new Error("The first argument must be a function");
        }
        result = f(error);
    } catch (e) {
        currentError = e;
        if (typeof fallback === "function") {
            result = optional(fallback, defaultValue, null, null, currentError); // call fallback with the error
        }
    } finally {
        if (typeof finalizer === "function") {
            try {
                finalizer(result, currentError);
            } catch (e) {
                return result; // ignore the error in finalizer
            }
        }
    }

    return result;
};

/**
 * @type {Object} console The console object for logging messages.  
 */
var console = {
    _timers: {},
    _counters: {},
    _messages: [],
    _join: function(args, sep) {
        args = args || [];
        sep = sep || ' ';
        var res = '';
        for (var i = args.length - 1; i > -1; i--) {
            res = (i ? sep : '') + args[i] + res;
        }
        return res;
    },
    _muted: (function() {
        return optional(function() {
            return WScript.Arguments.Named.Exists("quiet");
        }, false);
    })(),
    _stderr: typeof WScript !== "undefined" ? WScript.StdErr : null,
    _stdout: typeof WScript !== "undefined" ? WScript.StdOut : null,
	_stdin: typeof WScript !== "undefined" ? WScript.StdIn : null,
    _echoCallback: function(params, type) {
        if (this._muted) return;
        
        if (typeof WScript !== "undefined") {
            if (this._muted) {
                this._stderr.WriteLine("[*] " + params.message);
                return;
            }
            this._stdout.WriteLine("[*] " + params.message);
        }
    },
    _echo: function(args, type) {
        var messages = [];
        var params = {
            type: type,
            scope: [],
            message: '',
            datetime: new Date().toISOString()
        };

        var argl = args.length;
        for (var i = 0; i < argl; i++) {
            switch (typeof args[i]) {
                case "string":
                    messages.push(args[i]);
                    break;
                
                case "number":
                case "boolean":
                    messages.push(String(args[i]));
                    break;
                
                case "object":
                    if ("message" in args[i]) {
                        messages.push(args[i].message);
                        for (var k in args[i]) {
                            params[k] = args[i][k];
                        }
                    } else {
                        messages.push("[object Object]");
                    }
                    break;
                    
                case "unknown":
                    messages.push("[unknown]");
                    break;
            }
        }
        
        params.message = messages.join(' ');
        if (typeof type !== "undefined") {
            params.message = type + ": " + params.message;
        }
        this._echoCallback(params);
        this._messages.push(params.message);
        
        if (params.scope.length > 0) {
            this._echoCallback(params, type);
        }
    },
    assert: function(assertion) {
        if (arguments.length > 1 && assertion === arguments[0]) {
            if(!assertion) {
                this.error("Assertion failed:", this._join(arguments.slice(1)));
            }
        }
    },
    clear: function() {
        this._messages = [];
    },
    log: function() {
        this._echo(arguments);
    },
    error: function() {
        this._echo(arguments, "error");
    },
    info: function() {
        this._echo(arguments, "info");
    },
    warn: function() {
        this._echo(arguments, "warn");
    },
    debug: function() {
        this._echo(arguments, "debug");
    },
    trace: function() {
        try {
            var callee = arguments.callee.caller.caller;
            throw new TraceError("DEBUG", "", callee);
        } catch (e) {
            this.debug(e.message);
        }
    },
    time: function(label) {
        label = label || "default";
        if (!(label in this._timers)) {
            this._timers[label] = new Date();
        }
    },
    timeLog: function(label, end) {
        label = label || "default";
        if (label in this._timers) {
            console.debug(label + ":", ((new Date()).getTime() - this._timers[label].getTime()) + "ms", (end ? " - timer ended" : "")); 
        }
    },
    timeEnd: function(label) {
        label = label || "default";
        if (label in this._timers) {
            this.timeLog();
            delete this._timers[label];
        }
    },
    count: function(label) {
        label = label || "default";
        if (!(label in this._counters)) {
            this._counters[label] = 1;
        }
    },
    countReset: function(label) {
        label = label || "default";
        if (label in this._counters) {
            this.timeLog();
            delete this._counters[label];
        }
    }
};

/**
 * 
 * @param {string} severity The severity level of the error (e.g., "ERROR", "WARN", "INFO", "DEBUG").
 * @param {string} message The error message.
 * @param {Function} callee The function that caused the error (optional). 
 */
function TraceError(severity, message, callee) {
    var MAX_DEPTH = 20;

    var SEVERITY_MAP = {
        "": "ERROR",
        "LOG": "INFO",
        "INFO": "INFO",
        "WARN": "WARN",
        "WARNING": "WARN",
        "ERROR": "ERROR",
        "ERR": "ERROR",
        "CRITICAL": "ERROR",
        "FATAL": "ERROR",
        "DEBUG": "DEBUG"
    };

    var CONSOLE_METHOD_MAP = {
        "ERROR": "error",
        "WARN": "warn",
        "INFO": "info",
        "DEBUG": "debug"
    };

    function fnName(fn) {
        return fn ? (fn.__name__ || fn.name || "(anonymous)") : "(null)";
    }

    function normSeverity(s) {
        s = (s == null) ? "" : String(s);
        s = s.toUpperCase();
        return SEVERITY_MAP[s] || (s || "ERROR");
    }

    function callersOf(startFn) {
        var out = [];
        var f = startFn;
        var i = 0;

        while (f && i < MAX_DEPTH) {
            out[out.length] = fnName(f);
            try {
                f = f.caller;
            } catch (e) {
                break;
            }
            i++;
        }
        return out;
    }

    function pickConsoleFn(sev) {
        if (typeof console === "undefined" || !console)
            return null;

        var methodName = CONSOLE_METHOD_MAP[sev] || "log";
        var fn = console[methodName] || console.log;

        if (!fn)
            return null;

        return (function (fns) {
            return function (s) {
                var i = 0,
                    result = false
                ;
                while (!result && i < fns.length) {
                    result = optional(function() {
                        fns[i](s);
                        return true;
                    }, false);
                    i++;
                };
            };
        })([
            function (s) { fn.call(console, s); },  // 1) severity-specific console
            function (s) { console.log(s); },  // 2) generic console.log
            function (s) { WScript.StdOut.WriteLine(s); }  // 3) WSH fallback
        ]);
    }

    function buildMessage(name, sev, msg, chain) {
        var s = name + " [" + sev + "]";
        if (msg) s += ": " + msg;
        if (chain) s += "\r\n" + chain;
        return s;
    }

    this.name = "TraceException";
    this.severity = normSeverity(severity);
    this.message = message || "";
    this.description = this.message; // IE friendly
    this.callee = callee || null;

    this.callers = callersOf(this.callee);
    this.callChain = this.callers.length ? this.callers.join("\r\n  <- ") : "";

    this.fullMessage = buildMessage(this.name, this.severity, this.message, this.callChain);
    this.toString = function () {
        return this.fullMessage;
    };

    this._logFn = pickConsoleFn(this.severity);

    this.log = function () {
        if (this._logFn)
            this._logFn(this.fullMessage);
    };
    
    this.log();
}
TraceError.prototype = new Error;

if (typeof CreateObject === "undefined") {
    var CreateObject = function(progId, serverName, callback) {
        var progIds = (progId instanceof Array ? progId : [progId]);

        // Try to create the object using the provided ProgIDs.
        for (var i = 0; i < progIds.length; i++) {
            try {
                var normalizedProgId = String(progIds[i]).toLowerCase();
                CreateObject.deprecatedWarning(normalizedProgId);

                var progIdPaths = normalizedProgId.split(".");
                // no Array.prototype.indexOf here: the core-js polyfills are not loaded yet
                var unmanaged = false;
                for (var u = 0; u < CreateObject.unmanaged.length; u++) {
                    if (CreateObject.unmanaged[u] === progIdPaths[0]) unmanaged = true;
                }
                var obj = (CreateObject.managed != null && !unmanaged)
                    ? CreateObject.managed.CreateObject(progIds[i], serverName)
                    : CreateObject.make(progIds[i], serverName)
                ;
                if (typeof callback === "function") {
                    callback(obj, progIds[i]);
                }
                return obj;
            } catch (e) {
                console.error(e.message);
            };
        }
    };
    CreateObject.make = function(p, s) {
        if (typeof WScript !== "undefined") {
            if ("CreateObject" in WScript) {
                // WScript.CreateObject rejects a null second argument (type mismatch)
                return (s == null) ? WScript.CreateObject(p) : WScript.CreateObject(p, s);
            } else {
                console.warn("(Chakra) The standalone engine is not supported. Please use the built-in engine.");
                console.warn("(Chakra) hint:", "cscript //NoLogo //E:{1b7cd997-e5ff-4932-a7a6-2a9e636da385} app.js <filename> <...arguments>");
                throw new Error("Could not find a COM loader");
            }
        } else if (typeof ActiveXObject !== "undefined") {
            return new ActiveXObject(p);
        } else {
            throw new Error("Could not find a COM loader");
        }
    };
    CreateObject.managed = (function() {
        try {
            return CreateObject.make("WelsonJS.ManagedObject", null);
        } catch (e) {
            return null;
        }
    })();
    CreateObject.unmanaged = ["scripting", "adodb", "wscript"];
    CreateObject.deprecatedWarning = function(normalizedProgId) {
        if (normalizedProgId === "welsonjs.toolkit") {
            console.warn("WelsonJS.Toolkit has been deprecated since version 0.2.7.60. Please migrate to WelsonJS.ManagedObject.");
            console.warn("https://www.nuget.org/packages/WelsonJS.ManagedObject");
        }
    };
}

/**
 * Registers one debug callback for every component of WelsonJS.ManagedObject (CreateObject failures,
 * the transpiler service, ProcessControl, Dialog, ...) when MANAGED_DEBUG, /managed-debug or
 * WELSONJS_MANAGED_DEBUG=1 asks for it. It prints warnings and errors with console.warn.
 * It never throws and, with debugging off, touches nothing but DebugRequested: an older
 * WelsonJS.ManagedObject has no debug members, which just leaves debugging off. It is called after
 * the polyfills (console needs Date.prototype.toISOString), and even a failure is reported only when
 * the console works.
 */
function setupManagedDebug() {
    try {
        var managed = typeof CreateObject !== "undefined" ? CreateObject.managed : null;
        if (managed == null) return;
        var wanted = !!MANAGED_DEBUG;
        try { wanted = wanted || WScript.Arguments.Named.Exists("managed-debug"); } catch (e) {}
        try { wanted = wanted || !!managed.DebugRequested; } catch (e) {}   // not in an older ManagedObject
        if (!wanted) return;
        managed.SetDebugCallback(function(source, level, message, data) {
            var text = managed.FormatDebugEvent(source, level, message, data);
            if (level === "warn" || level === "error") console.warn(text);
            else console.log(text);
        }, typeof MANAGED_DEBUG === "string" ? MANAGED_DEBUG : "debug");
    } catch (e) {
        try { console.warn("This WelsonJS.ManagedObject has no debug callback, so debugging is off:", e.description || e.message); } catch (e2) {}
    }
}

if (typeof UseObject === "undefined") {
    var UseObject = function(progId, callback, dispose, fallback) {
        if (typeof callback !== "function") {
            return null;
        }

        if (typeof dispose !== "function") {
            dispose = function(obj) {
                obj.Close();
                obj = null;
            };
        }

        return optional(function() {
            var obj = CreateObject(progId);
            return callback(obj);
        }, null, function() {
            dispose(obj);
        }, fallback);
    }
}

/**
 * @param {Function} evaluator The evaluator function to test.
 * @returns {boolean} `true` if the evaluator is the built-in `eval` function; otherwise, `false`.
 */
function testEvaluator(evaluator) {
    return (ALLOW_UNSAFE_EVAL && evaluator === eval);
}

/**
 * @param {string} filename The file name.
 * @param {boolean} ignoreUnsafeEval Whether to ignore unsafe eval checks.
 */
function evaluateFile(filename, ignoreUnsafeEval) {
    try {
        var evaluate = eval;
        if (!testEvaluator(evaluate) && !ignoreUnsafeEval) {
            throw new Error("Unsafe eval is not allowed. Please set ALLOW_UNSAFE_EVAL to true.");
        }
        return evaluate(require._load(filename));
    } catch (e) {
        console.error(e.message);
    }
}

/**
 * 
 * @param {string} filename The file name.
 */
function __evalFile__(filename) {
    return evaluateFile(filename, true);
}

/**
 * @param {Function} f A function object.
 * @param {string} name The name of the exported function.
 */
function __export__(f, name) {
    if (typeof f !== "function") {
        return f; // not a function, return as is
    }

    if (typeof name !== "string" || name == null) {
        name = "(anonymous)";
    }

    var ignoreException = function(e) {
        void(e);
    }

    try {
        f.__name__ = name;
    } catch (e) {
        ignoreException(e);
    }
    
    try {
        f.name = name;
    } catch (e) {
        ignoreException(e);
    }

    var wrapped = function () {
        try {
            return f.apply(this, arguments);
        } catch (e) {
            if (typeof TraceError === "function") {
                throw new TraceError(
                    "ERROR",
                    (e && (e.message || e.description)) ? (e.message || e.description) : "error",
                    arguments.callee
                );
            }
        }
    };
    wrapped.__name__ = name;
    wrapped.__target__ = f;

    return wrapped;
}

/**
 * Computes the Adler-32 checksum (RFC 1950).
 *
 * @param {string} str Input string.
 * @returns {number} Unsigned 32-bit Adler-32 checksum.
 * @private
 */
function __hash_adler32__(str) {
    var BASE = 65521;
    var NMAX = 5552;

    var a = 1;
    var b = 0;

    var i = 0;
    var len = str.length;
    var n;

    while (len > 0) {
        n = (len > NMAX) ? NMAX : len;
        len -= n;

        while (n--) {
            a += str.charCodeAt(i++);
            b += a;
        }

        a %= BASE;
        b %= BASE;
    }

    return ((b << 16) | a) >>> 0;
}

/**
 * Computes a cryptographic hash using the .NET Framework managed
 * cryptography classes exposed through COM.
 *
 * Supported algorithms:
 * - sha256
 * - sha384
 * - sha512
 *
 * @param {string} str Input string to hash.
 * @param {string} algorithm Hash algorithm identifier ("sha256", "sha384", or "sha512").
 * @returns {string} Lowercase hexadecimal hash string.
 * @throws {Error} If the specified algorithm is not supported.
 * @private
 */
function __hash_dotnetfx_managed__(str, algorithm) {
    algorithm = String(algorithm || "").toLowerCase();
    
    var allowed_algorithm = INTEGRITY_ALLOWED_ALGORITHMS;
    var encoding = "utf-8";

    if (!(algorithm in allowed_algorithm && allowed_algorithm[algorithm])) {
        throw new Error("Unsupported hash algorithm: " + algorithm);
    }

    var resolveProgId = function(alias) {
        var map = {
            "sha1": "System.Security.Cryptography.SHA1Managed",
            "sha256": "System.Security.Cryptography.SHA256Managed",
            "sha384": "System.Security.Cryptography.SHA384Managed",
            "sha512": "System.Security.Cryptography.SHA512Managed",
            "utf-8": "System.Text.UTF8Encoding"
        };

        alias = (alias || "").toLowerCase();

        if (alias in map) {
            return map[alias];
        }

        throw new Error("Not supported algorithm: " + alias);
    };
    
    return UseObject(resolveProgId(algorithm), function(hasher) {
        return UseObject(resolveProgId(encoding), function(encoder) {
            return UseObject("MSXML2.DOMDocument", function(xml) {
                var bytes = encoder.GetBytes_4(str);
                var digest = hasher.ComputeHash_2(bytes);

                var node = xml.createElement("hash");
                node.dataType = "bin.hex";
                node.nodeTypedValue = digest;

                return node.text.toLowerCase();
            });
        });
    }, null, function(error) {
        return __hash_capicom__(str, algorithm);
    });
}

/**
 * Computes the hash of a string using CAPICOM.
 *
 * The input string is encoded as UTF-8 before hashing. Since ADODB.Stream
 * prepends a UTF-8 BOM, the BOM is skipped to ensure the hash is computed
 * over the raw UTF-8 byte sequence.
 *
 * Supported algorithms:
 * - sha1
 * - sha256
 * - sha384
 * - sha512
 *
 * @param {string} str The input string to hash.
 * @param {string} algorithm The hash algorithm (e.g. "sha1", "sha256",
 *   "sha384", or "sha512").
 * @returns {string} The hexadecimal hash digest in lowercase.
 * @throws {Error} If the specified algorithm is not supported.
 */
function __hash_capicom__(str, algorithm) {
    algorithm = String(algorithm || "").toLowerCase();

    var allowed_algorithm = INTEGRITY_ALLOWED_ALGORITHMS;
    var encoding = "utf-8";
    var is_encoding_utf8 = true;

    if (!(algorithm in allowed_algorithm && allowed_algorithm[algorithm])) {
        throw new Error("Unsupported hash algorithm: " + algorithm);
    }
    
    var resolveAlgorithm = function(alias) {
        var map = {
            "sha1": 0,    // CAPICOM_HASH_ALGORITHM_SHA1
            "sha256": 4,  // CAPICOM_HASH_ALGORITHM_SHA_256
            "sha384": 5,  // CAPICOM_HASH_ALGORITHM_SHA_384
            "sha512": 6   // CAPICOM_HASH_ALGORITHM_SHA_512
        };
        
        alias = (alias || "").toLowerCase();

        if (alias in map) {
            return map[alias];
        }
        
        throw new Error("Not supported algorithm: " + alias);
    };
    
    return UseObject("ADODB.Stream", function(stream) {
        stream.Type = 2;            // Text
        stream.Charset = encoding;
        stream.Open();
        stream.WriteText(str);
        
        stream.Position = 0;
        stream.Type = 1;            // Binary
        if (is_encoding_utf8) {
            stream.Position = 3;    // Skip UTF-8 BOM
        }
        
        var bytes = stream.Position < stream.Size ? stream.Read() : null;
        
        return UseObject("CAPICOM.Utilities", function(util) {
            return UseObject("CAPICOM.HashedData", function(hashed) {
                hashed.Algorithm = resolveAlgorithm(algorithm);
                hashed.Hash(bytes !== null ? util.ByteArrayToBinaryString(bytes) : "");
                return hashed.Value.toLowerCase();
            });
        });
    });
}

/**
 * @param {string} pathname The path of the module to require.
 */
function require(pathname) {
    var cache = require._cache = require._cache || {};
    var suffix = (function(pos, s) {
        return pos < 0 ? '.' : s.substring(pos);
    })(pathname.lastIndexOf('.'), pathname);
    var FN = pathname;

    if ('.js$.jse$.coffee$.ls$.ts$.re$.res$.enc$'.indexOf(suffix + '$') < 0 && !require._hasTranspiler(suffix)) FN += ".js";
    if (cache[FN]) return cache[FN];

    var text = null;
    var sep = ':', pos = FN.indexOf(sep);
    if (pos > -1) {
        var scheme = FN.substring(0, pos);

        // request a script from a remote server
        // The built-in providers are added once each and answer only their own scheme.
        if (["http", "https"].indexOf(scheme) > -1 && !require._scriptProviders.http) {
            require._scriptProviders.http = true;
            require._addScriptProvider(function(url) {
                if (!/^https?:/i.test(url)) return null;
                try {
                    return require("lib/http").get(url);
                } catch (e) {
                    return null;
                }
            });
        }
        
        // request a script from LLM based AI services
        // e.g. ai:Hello, world!
        if (["ai"].indexOf(scheme) > -1 && !require._scriptProviders.ai) {
            require._scriptProviders.ai = true;
            require._addScriptProvider(function(url) {
                if (!/^ai:/i.test(url)) return null;
                try {
                    var text = url.substring(3);
                    return require("lib/language-inference-engine")
                        .create()
                        .setProvider("openai")
                        .inference(text, 0)
                        .join(' ')
                    ;
                } catch (e) {
                    return null;
                }
            });
        }
        
        // ask each script provider in turn until one returns the script
        for (var i = 0; text == null && i < require._scriptProviders.length; i++) {
            try {
                text = require._scriptProviders[i](FN) || null;
            } catch (e) {
                text = null;
            }
        }
    } else {
        // load script from a local server
        var _filename = (function(fs, path) {
            var filepaths = [
                FN,    // default
                path.join(pathname, "index.js"),    // default
                path.join(FN + '.enc'),    // default (encrypted)
                path.join(pathname, 'index.js.enc'),    // default (encrypted)
                path.join("Scripts", FN),    // NuGet
                path.join("Scripts", pathname, "index.js"),    // NuGet
                path.join("bower_components", FN),    // Bower
                path.join("bower_components", pathname, "index.js"),    // Bower
                path.join("node_modules", FN),    // NPM
                path.join("node_modules", pathname, "index.js")    // NPM (no trailing comma: JScript would add an undefined element)
            ];
            var filename = filepaths[0];

            var i = 0;
            while (!fs.existsSync(filename) && i < filepaths.length) {
                filename = filepaths[i];
                i++;
            }

            return filename;
        })({
            existsSync: function(filename) {
                return UseObject("Scripting.FileSystemObject", function(fso) {
                    return fso.FileExists(require._getCurrentScriptDirectory() + "\\" + filename);
                });
            }
        }, {
            join: function() {
                var result = arguments[0];
                for (var i = 1; i < arguments.length; i++) {
                    result += "\\" + arguments[i];
                }
                return result;
            }
        });
        var _dirname = (function(dirname) { 
            var currentScriptDirectory = require._getCurrentScriptDirectory();
            return dirname.length > 0 ? currentScriptDirectory + "\\" + dirname : currentScriptDirectory;
        })(require._getDirectoryName(_filename));

        text = require._load(_filename);

        // check the suffix again
        suffix = (function(pos, s) {
            return pos < 0 ? '.' : s.substring(pos);
        })(_filename.lastIndexOf('.'), _filename);
    }

    // transpile: a format registered in transpilers.ini (WelsonJS.TranspilerService) first,
    // then the built-in transpilers below. A failure throws, so nothing is cached and a
    // later require() tries again.
    var transpiled = false;
    if (require._hasTranspiler(suffix)) {
        if (typeof _filename !== "string") {
            throw require._transpileError("Only local files can be transpiled (" + suffix + " is registered in transpilers.ini)", FN);
        }
        if (text == null) {
            // not loaded, or rejected by the integrity check (STRICT_INTEGRITY)
            throw require._transpileError("The source was not loaded, so it is not transpiled", _filename);
        }
        // the transpiler compiles exactly this text (a held copy), not the file read again
        text = require._transpile(_filename, text);
        transpiled = true;
    }

    switch (transpiled ? "(transpiled)" : suffix) {
        case '.coffee':  // CoffeeScript 2
            text = require._msie9("app/assets/js/coffeescript-legacy-2.7.0.min", [text], function(p, w, d, l) {
                return w.CoffeeScript.compile(p[0], {
                    "header": true,
                    "sourceMap": false,
                    "bare": true
                });
            });
            break;

        case ".ls":  // LiveScript
            text = require._msie9("app/assets/js/livescript-1.6.1.min", [text, "app/assets/ls/prelude.ls"], function(p, w, d, l) {
                return w.require("livescript").compile(require._load(p[1]) + "\n\n" + p[0], {
                    "header": true,
                    "bare": true
                });
            });
            break;

        case ".ts":  // TypeScript
            text = require._modernie("app/assets/js/typescript-4.9.4", [text], function(p, w, d, l) {
                return w.ts.transpile(p[0]);
            });
            break;

        case ".re":  // Rescript (aka. BuckleScript, ReasonML)
        case ".res":
            text = require._modernie("app/assets/js/rescript-compiler-10.1.2", [text], function(p, w, d, l) {
                var compiler = w.rescript_compiler.make();
                var result = compiler.rescript.compile(p[0]);
                return result.js_code;
            });
            break;

        case ".enc":   // encrypted script (require WelsonJS.ManagedObject native module)
            text = UseObject("WelsonJS.Dialog", function(dialog) {
                try {
                    var s = '', tries = 0, limit = 6;

                    while (tries < limit) {
                        s = dialog.Confirm("Please enter the password:", "Encrypted script");
                        tries++;

                        if (s === null || s === false) {
                            throw new Error("Password entry cancelled.");
                        }

                        if (s.length > 0 && s.length <= 16) {
                            break;
                        }
                    }

                    if (s.length <= 0 || s.length > 16) {
                        throw new Error("Invalid key length. Too many password attempts. Exiting.");
                    }

                    return UseObject("WelsonJS.Legacy.Cipher", function(cipher) {
                        return cipher.DecryptString(s, text);
                    });
                } catch (e) {
                    console.error("Failed to load:", e.message);
                    return '';
                }
            });
            break;
    }

    var compiled = new Function(
        "global",
        "exports",
        "require",
        "module",
        "__filename",
        "__dirname",
        '"use strict";\n'
        + text
        + "\n\nreturn module.exports;"
        + "\n//# sourceURL=" + FN
    );

    // execute
    try {
        var module = new require.__Module__();

        cache[FN] = compiled(
            require._global,
            module.exports,
            require,
            module,
            _filename,
            _dirname
        );
    } catch (e) {
        console.error("PARSE ERROR!", e.number + ",", e.description + ",", "FN=" + FN);
    }

    // print VERSIONINFO and AUTHOR
    if (typeof cache[FN] === "object") {
        if ("VERSIONINFO" in cache[FN]) {
            if ("AUTHOR" in cache[FN]) {
                console.log(cache[FN].VERSIONINFO + " by " + cache[FN].AUTHOR);
            } else {
                console.log(cache[FN].VERSIONINFO);
            }
        }
    }

    return cache[FN];
}
require.__Module__ = function() {
    this.exports = {};
};
require._global = this;
require._getDirectoryName = function(path) {
    var pos = Math.max.apply(null, [path.lastIndexOf("\\"), path.lastIndexOf("/")]);
    return (pos > -1 ? path.substring(0, pos) : "");
};
require._getCurrentScriptDirectory = function() {
    try {
        if (typeof WScript !== "undefined") {
            if ("ScriptFullName" in WScript) {
                return require._getDirectoryName(WScript.ScriptFullName);
            } else {
                throw new Error("No detected an absolute path.");
            }
        } else if (typeof document !== "undefined") {
            return (function(dirpath) {
                if (dirpath.charAt(0) == '/') {
                    // A file: URL path is percent-encoded; mshta returns a plain path.
                    return decodeURIComponent(dirpath.substring(1)).replace(/\//g, "\\");
                }
                return dirpath;
            })(require._getDirectoryName(document.location.pathname));
        } else {
            throw new Error("No detected an absolute path.");
        }
    } catch (e) {
        console.warn(e.message, "Use the relative path.");
    }

    return ".";
};
require._load = function(FN) {
    // if empty
    if (FN == '') return '';
    
    // get filename
    var _filename = require._getCurrentScriptDirectory() + "\\" + FN;

    // load script file
    // use ADODB.Stream instead of Scripting.FileSystemObject, because of supporting UTF-8 (Unicode)
    return UseObject("ADODB.Stream", function(stream) {
        var text = null;
        
        stream.charSet = "utf-8";
        stream.open();
        stream.loadFromFile(_filename);
        text = stream.readText();

        // integrity verification
        if (STRICT_INTEGRITY) {
            var computed_hash = (function(algorithm) {
                return algorithm == "default"
                    ? ("00000000" + __hash_adler32__(text).toString(16)).slice(-8)
                    : __hash_dotnetfx_managed__(text, algorithm)
                ;
            })(String(INTEGRITY_ALGORITHM).toLowerCase());
            var existed_hash = (computed_hash in INTEGRITY_HASHES);
            var enabled_hash = existed_hash ? INTEGRITY_HASHES[computed_hash] : false;
            if (!enabled_hash) {
                throw new Error("Integrity verification failed (" + computed_hash + ")");
            }
        }
        
        return text;
    }, null, function(error) {
        var message = error ? (error.description || error.message || String(error)) : "Unknown error";
        var code = error && error.number ? error.number : 0;
        console.error("LOAD ERROR!", code + ",", message + ",", "FN=" + FN);
    });
};
/**
 * Run code with an MSHTML document ("htmlfile") in the given document mode.
 * WelsonJS.ManagedObject loads the page with IPersistStreamInit (CreateHtmlDocument), because
 * current Windows 11 builds refuse document.write on a new htmlfile (0x80040100, "This command
 * is not supported"); without ManagedObject (or with an older one) the page is written as before.
 * @param {string} mode The X-UA-Compatible document mode, such as "IE=9" or "IE=edge".
 * @param {Function} callback Called with (document, addScript); addScript(text) runs a script in
 *     the document's global scope, addScript(null, url) loads one from a URL.
 * @param {Function} fallback Called with the error when the document could not be used.
 */
require._useHtmlDocument = function(mode, callback, fallback) {
    var meta = '<meta http-equiv="X-UA-Compatible" content="' + mode + '">';
    var doc = null;
    if (typeof CreateObject !== "undefined" && CreateObject.managed != null) {
        try {
            doc = CreateObject.managed.CreateHtmlDocument('<!DOCTYPE html><html><head>' + meta + '</head><body></body></html>');
        } catch (e) {
            doc = null;
        }
    }
    if (doc != null) {
        return optional(function() {
            return callback(doc, function(text, src) {
                var script = doc.createElement("script");
                script.type = "text/javascript";
                if (typeof src === "string") {
                    script.src = src;
                } else {
                    script.text = text;
                }
                doc.getElementsByTagName("head")[0].appendChild(script);
            });
        }, null, function() {
            try { doc.close(); } catch (e) {}
            doc = null;
        }, fallback);
    }
    return UseObject("htmlfile", function(htmlfile) {
        htmlfile.write(meta);
        return callback(htmlfile, function(text, src) {
            if (typeof src === "string") {
                htmlfile.write('<script type="text/javascript" src="' + src + '"></script>');
            } else {
                htmlfile.write('<script type="text/javascript">//<!--<![CDATA[\n' + text + '\n//]]>--></script>');
            }
        });
    }, null, fallback);
};

require._msie9 = function(FN, params, callback) {
    if (typeof FN !== "string" || FN == null) FN = '';
    else if (FN.substring(FN.length - 3) !== '.js') FN += ".js";

    return require._useHtmlDocument("IE=9", function(htmlfile, addScript) {
        var text = require._load("app/assets/js/core-js-3.49.0.1.js")
            + "\n\n" + require._load("app/assets/js/html5shiv-printshiv-3.7.3.min.js")
            + "\n\n" + require._load("app/assets/js/modernizr-2.8.3.min.js")
            + "\n\n" + require._load(FN);
        addScript(text);

        if (typeof callback === "function") {
            var loadScript = function(FN) {
                if (FN.indexOf('://') > -1) {
                    addScript(null, FN);
                } else {
                    addScript(require._load(FN));
                }
            };
            //console.log(htmlfile.parentWindow.navigator.userAgent);
            return callback(params, htmlfile.parentWindow, htmlfile.parentWindow.document, loadScript);
        }
    }, function(error) {
        var message = error ? (error.description || error.message || String(error)) : "Unknown error";
        var code = error && error.number ? error.number : 0;
        console.error("LOAD ERROR!", code + ",", message + ",", "FN=" + FN);
    });
};

require._modernie = function(FN, params, callback) {
    if (typeof FN !== "string" || FN == null) FN = '';
    else if (FN.substring(FN.length - 3) !== '.js') FN += ".js";

    return require._useHtmlDocument("IE=edge", function(htmlfile, addScript) {
        var ua = '', text = '';

        addScript('function __getUserAgent__(){return window.navigator.userAgent}');
        ua = htmlfile.parentWindow.__getUserAgent__();

        if (ua.indexOf('Trident/') < 0) {
            text = require._load("app/assets/js/core-js-3.49.0.1.js")
                + "\n\n" + require._load("app/assets/js/modernizr-2.8.3.min.js")
                + "\n\n" + require._load("app/assets/js/babel-standalone-7.20.6.min.js")
                + "\n\n" + require._load(FN);
        } else {
            text = require._load("app/assets/js/core-js-3.49.0.1.js")
                + "\n\n" + require._load("app/assets/js/html5shiv-printshiv-3.7.3.min.js")
                + "\n\n" + require._load("app/assets/js/modernizr-2.8.3.min.js")
                + "\n\n" + require._load(FN);
        }
        addScript(text);

        if (typeof callback === "function") {
            var loadScript = function(src) {
                if (src.indexOf('://') > -1) {
                    addScript(null, src);
                } else {
                    addScript(require._load(src));
                }
            };
            //console.log(htmlfile.parentWindow.navigator.userAgent);
            return callback(params, htmlfile.parentWindow, htmlfile.parentWindow.document, loadScript);
        }
    }, function(error) {
        var message = error ? (error.description || error.message || String(error)) : "Unknown error";
        var code = error && error.number ? error.number : 0;
        console.error("LOAD ERROR!", code + ",", message + ",", "FN=" + FN);
    });
};

/**
 * The WelsonJS.TranspilerService object (transpilers per file format, registered with the
 * SHA-256 of their executable in transpilers.ini), or null when WelsonJS.ManagedObject is
 * not registered or has no TranspilerService. Created once.
 * @returns {Object} The service, or null.
 */
require._getTranspilerService = function() {
    if (typeof require._transpilerService === "undefined") {
        require._transpilerService = null;
        var created = false;
        try {
            if (typeof CreateObject !== "undefined" && CreateObject.managed != null) {
                var service = CreateObject.managed.CreateObject("WelsonJS.TranspilerService", null);
                created = true;
                service.Initialize(require._getCurrentScriptDirectory());
                var errors = service.ConfigErrors;
                if (errors) {
                    console.warn("transpilers.ini:", errors);
                }
                require._transpilerService = service;
            }
        } catch (e) {
            require._transpilerService = null;
            if (created) console.warn("WelsonJS.TranspilerService could not be initialized, so transpilers.ini is not used:", e.description || e.message);
        }
    }
    return require._transpilerService;
};

/**
 * @param {string} suffix The file extension, such as ".pas".
 * @returns {boolean} `true` if transpilers.ini registers a transpiler for the extension.
 */
require._hasTranspiler = function(suffix) {
    if (suffix === ".js" || !/^\.[A-Za-z0-9_]+$/.test(suffix)) return false;

    var service = require._getTranspilerService();
    try {
        return service != null && service.HasExtension(suffix);
    } catch (e) {
        return false;
    }
};

/**
 * Transpile a local file with the transpiler registered for its extension.
 * WelsonJS.TranspilerService prepares the plan and later collects the output;
 * this function only starts the plan with WScript.Shell Exec, waits (or stops
 * it at the plan's timeout) and passes the Exec object back. The service
 * returns the module text ready for require() to evaluate. After Terminate it
 * waits up to one second. CollectExec is not called, and the plan stays held,
 * only when the process is still running after that wait (including when
 * Terminate throws). If the process exits during the wait, CollectExec still
 * runs. If an unexpected error happens before CollectExec, the plan is disposed.
 * @param {string} filename The path of the file, relative to the script directory (or absolute).
 * @param {string} source The text of the file that was read (and passed the integrity check): the
 *     service compiles a held copy of it, so the compiler cannot read anything else. null: the file itself.
 * @returns {string} The module text.
 * @throws {Error} When the file could not be transpiled.
 */
require._transpile = function(filename, source) {
    var service = require._getTranspilerService();
    var plan = null, collected = false, keepOpen = false;
    try {
        plan = service.Prepare(filename, typeof source === "string" ? source : null);
        if (!plan.Success) {
            throw require._transpileError(plan.ErrorMessage, filename);
        }

        var exec = null, timedOut = false, startError = "";
        try {
            var shell = CreateObject("WScript.Shell");
            var previous = shell.CurrentDirectory;
            shell.CurrentDirectory = plan.WorkingDirectory;
            try {
                exec = shell.Exec(plan.CommandLine);
            } finally {
                shell.CurrentDirectory = previous;
            }
        } catch (e) {
            startError = e.description || e.message || String(e);
        }
        if (exec != null) {
            try { exec.StdIn.Close(); } catch (e) {}
            var started = new Date().getTime();
            while (plan.IsRunning(exec)) {
                if (plan.IsTimedOut(new Date().getTime() - started)) {
                    var stopError = "";
                    try { exec.Terminate(); } catch (e) {
                        stopError = e.description || e.message || String(e);
                    }
                    var stopWait = new Date().getTime();
                    while (plan.IsRunning(exec) && (new Date().getTime() - stopWait) < 1000) {
                        var waitStop = plan.PollMilliseconds;
                        if (typeof WScript !== "undefined") {
                            WScript.Sleep(waitStop);
                        } else {
                            var untilStop = new Date().getTime() + waitStop;
                            while (new Date().getTime() < untilStop) {}
                        }
                    }
                    if (plan.IsRunning(exec)) {
                        keepOpen = true;
                        throw require._transpileError(
                            stopError
                                ? "did not finish within the timeout and could not be stopped: " + stopError
                                : "did not finish within the timeout and is still running",
                            filename);
                    }
                    timedOut = true;
                    break;
                }
                var wait = plan.PollMilliseconds;
                if (typeof WScript !== "undefined") {
                    WScript.Sleep(wait);
                } else {
                    var until = new Date().getTime() + wait;
                    while (new Date().getTime() < until) {}
                }
            }
        }
        var result = service.CollectExec(plan.Token, exec, timedOut, startError);
        collected = true;
        if (!result.Success) {
            throw require._transpileError(result.ErrorMessage, filename, result.Diagnostics);
        }
        return result.JavaScript;
    } finally {
        if (plan && plan.Token && !collected && !keepOpen) {
            try { service.Dispose(plan.Token); } catch (e) {}
        }
    }
};

/**
 * Print a transpile error and return it as an Error to throw.
 * @param {string} message The reason.
 * @param {string} filename The file.
 * @param {string} [diagnostics] The output of the transpiler.
 * @returns {Error}
 */
require._transpileError = function(message, filename, diagnostics) {
    console.error("TRANSPILE ERROR!", message + ",", "FN=" + filename + (diagnostics ? "\n" + diagnostics : ""));
    return new Error("TRANSPILE ERROR! " + message + ", FN=" + filename);
};

require._scriptProviders = [];
require._addScriptProvider = function(f) {
    if (typeof f === "function") {
        require._scriptProviders.push(f);
    } else {
        console.error("This is not an function");
    }
};

/**
 * @param {string} name The name of the application module to load.
 */
function initializeConsole() {
    if (typeof WScript === "undefined") {
        console.error("This is not a console application");
        return;
    }
    
    var args = (function(acc, length) {
        for (var i = 0; i < length; i++)
            acc.push(WScript.arguments(i));
        return acc;
    })([], WScript.arguments.length);
    
    if (args.length > 0) {
        var name = args.shift();
        var app = require(name);
        if (app) {
            if (app.main) {
                var status = app.main.call(this, args);
                if (typeof status !== "undefined") {
                    exit(status);
                }
            } else {
                console.error("Error, missing main entry point in", name);
            }
        } else {
            console.error("Error, cannot find", name);
        }
    }
}

/**
 * 
 * @param {string} name The name of the application module to load.
 * @param {Array} args The arguments to pass to the application module.
 * @param {number} w The width of the window.
 * @param {number} h The height of the window.
 */
function initializeWindow(name, args, w, h) {
    if (typeof window === "undefined") {
        console.error("This is not a GUI application");
        return;
    }
    var app = require(name);

    // set default size of window
    if (typeof w !== "undefined" && typeof h !== "undefined") {
        window.resizeTo(w, h);
    }

    // load the application
    if (app) {
        if (app.main) {
            var status = app.main.call(app, args);
            if (status > 0) {
                exit(status);
            }
        } else {
            console.error("Missing main entry point in", name + ".js");
            return;
        }
    } else {
        console.error("Could not find", name + ".js");
        return;
    }
}

/**
 * 
 * @param {string} name The name of the application module to load.
 * @param {string} eventType The type of the event to dispatch.
 * @param {Function} w_args A function that returns the arguments to pass to the event handler.
 * @param {number} w_argl The number of arguments to pass to the event handler.
 */
function dispatchServiceEvent(name, eventType, w_args, w_argl) {
    var app = require(name);
    var args = (function(acc, length) {
        for (var i = 0; i < w_argl; i++)
            acc.push(w_args(i));
        return acc;
    })([], w_argl);

    if (!app) {
        console.error("Could not find", name + ".js");
        return;
    }
    
    var bind = function(eventType) {
        var event_callback_name = "on" + eventType;

        if (event_callback_name in app && typeof app[event_callback_name] === "function")
            return app[event_callback_name];

        return null;
    };

    return (function(action) {
        if (eventType in action) {
            try {
                return (function(f) {
                    return (typeof f !== "function" ? null : f(args));
                })(action[eventType]);
            } catch (e) {
                console.error(
                    "Failed to dispatch service event",
                    eventType,
                    "in module",
                    name,
                    e.message
                );
            }
        }
    })({
        start: bind("ServiceStart"),
        stop: bind("ServiceStop"),
        elapsedTime: bind("ServiceElapsedTime"),
        screenNextTemplate: bind("ScreenNextTemplate"),
        screenTemplateMatched: bind("ScreenTemplateMatched"),
        fileCreated: bind("FileCreated"),
        networkConnected: bind("NetworkConnected"),
        registryModified: bind("RegistryModified"),
        avScanResult: bind("AvScanResult")
    });
}

// Date.prototype.toISOString() polyfills for MSScriptControl.ScriptControl
if (!Date.prototype.toISOString) {
    Date.prototype.toISOString = function() {
        var pad = function(number) {
            return number < 10 ? ('0' + number) : number;
        };
        return this.getUTCFullYear() +
            '-' + pad(this.getUTCMonth() + 1) +
            '-' + pad(this.getUTCDate()) +
            'T' + pad(this.getUTCHours()) +
            ':' + pad(this.getUTCMinutes()) +
            ':' + pad(this.getUTCSeconds()) +
            '.' + (this.getUTCMilliseconds() / 1000).toFixed(3).slice(2, 5) +
            'Z';
    };
}

// WelsonJS.ManagedObject debug events (after the Date polyfill: the console needs it)
setupManagedDebug();

// JSON 2
if (typeof JSON === "undefined") {
    __evalFile__("app/assets/js/json2.js");
}

// core-js (polyfills)
require("app/assets/js/core-js-3.49.0.1");

// Squel.js SQL query string builder for Javascript
var squel = require("app/assets/js/squel-basic-5.13.0.1");

// JavaScript YAML parser and dumper. 
var yaml = require("app/assets/js/js-yaml-4.1.0.1");

// is.js Micro check library: is.js 0.9.0.2, the release 0.9.0 with is.url() fixed for
// CVE-2020-26302 (ReDoS), is.email() fixed the same way and is.ipv6() working in JScript
var is = require("app/assets/js/is-0.9.0.2");

// Intl (ECMA-402) polyfill
//var Intl = require("app/assets/js/Intl-1.2.5-e93b114.min");
//console.log(new Intl.NumberFormat().format(1234567890.123456));

// numbers.js - Advanced Mathematics Library for Node.js and JavaScript
var numbers = require("app/assets/js/numbers-0.7.0.1");

// linq.js - LINQ for JavaScript
var Enumerable = require("app/assets/js/linq-4.0.2.1")._default;

// PEG.js: Parser generator for JavaScript
var PEG = require("app/assets/js/peg-0.10.0");

// Dive into entrypoint
function __main__() {
    console.log("");
    console.log(" __        __   _                     _ ____  ");
    console.log(" \\ \\      / /__| |___  ___  _ __     | / ___| ");
    console.log("  \\ \\ /\\ / / _ \\ / __|/ _ \\| '_ \\ _  | \\___ \\ ");
    console.log("   \\ V  V /  __/ \\__ \\ (_) | | | | |_| |___) |");
    console.log("    \\_/\\_/ \\___|_|___/\\___/|_| |_|\\___/|____/ ");
    console.log("");
    console.log(" WelsonJS - Build a Windows app on the Windows built-in JavaScript engine");
    console.log(" C-2021-000237, 10.5281/zenodo.11382385, 2023-A0562, 284757291, 2025-02-08-1952, Codename Macadamia");
    console.log(" This software is distributed as open source under the GPL 3.0 or MS-RL licenses.");
    console.log(" Please support this project: https://github.com/sponsors/gnh1201");
    console.log(" Source code available: https://github.com/gnh1201/welsonjs");
    console.log(" #OPENTOWORK");
    console.log("");

    if (typeof window === "undefined") {
        initializeConsole();
    } else {
        console.log("welcome");
    }
}

__main__();
