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
var TRANSPILER_DEBUG = false;  // Print the debug events of WelsonJS.TranspilerService (also the /transpiler-debug option or WELSONJS_TRANSPILER_DEBUG=1).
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
                var obj = (CreateObject.managed != null && CreateObject.unmanaged.indexOf(progIdPaths[0]) < 0)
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
                return WScript.CreateObject(p, s);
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

    if ('.js$.jse$.coffee$.ls$.ts$.re$.res$.pas$.enc$'.indexOf(suffix + '$') < 0 && !require._hasTranspiler(suffix)) FN += ".js";
    if (cache[FN]) return cache[FN];

    var text = null;
    var sep = ':', pos = FN.indexOf(sep);
    if (pos > -1) {
        var scheme = FN.substring(0, pos);

        // request a script from a remote server
        if (["http", "https"].indexOf(scheme) > -1) {
            require._addScriptProvider(function(url) {
                try {
                    return require("lib/http").get(url);
                } catch (e) {
                    return null;
                }
            });
        }
        
        // request a script from LLM based AI services
        // e.g. ai:Hello, world!
        if (["ai"].indexOf(scheme) > -1) {
            require._addScriptProvider(function(url) {
                try {
                    var text = url.substring(pos + sep.length);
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
        
        // if exists the custom script providers
        if (require._scriptProviders.length > 0) {
            var i = 0;
            while (text == null && i < require._scriptProviders.length) {
                try {
                    text = require._scriptProviders[i](FN) || null;
                    break;
                } catch (e) {
                    text = null;
                }

                i++;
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
                path.join("node_modules", pathname, "index.js"),    // NPM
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
        text = require._transpile(_filename);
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

        case ".pas":  // Pascal (Object Pascal), compiled to ES5 by pas2js (native/pas2js)
            text = require._pas2jsModule(require._pas2js(typeof _filename === "string" ? _filename : null));
            break;

        case ".enc":   // encrypted script (require WelsonJS.ManagedObject native module)
            text = UseObject("WelsonJS.Dialog", function(dialog) {
                try {
                    var s = '', tries = 0, limit = 6;
                    while (tries < limit && (s.length <= 0 || s.length > 16)) {
                        if (tries > 0) {
                            throw new Error("Invalid key length");
                        }
                        s = dialog.Confirm("Please enter the password:", "Encrypted script");
                        tries++;
                        
                        if (tries >= limit) {
                            throw new Error("Too many password attempts. Exiting.");
                        }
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
require._msie9 = function(FN, params, callback) {
    if (typeof FN !== "string" || FN == null) FN = '';
    else if (FN.substring(FN.length - 3) !== '.js') FN += ".js";

    return UseObject("htmlfile", function(htmlfile) {
        var text = require._load("app/assets/js/core-js-3.26.1.minified.js")
            + "\n\n" + require._load("app/assets/js/html5shiv-printshiv-3.7.3.min.js")
            + "\n\n" + require._load("app/assets/js/modernizr-2.8.3.min.js")
            + "\n\n" + require._load(FN);
        htmlfile.write('<meta http-equiv="X-UA-Compatible" content="IE=9">');
        htmlfile.write('<script type="text/javascript">//<!--<![CDATA[\n' + text + '\n//]]>--></script>');

        if (typeof callback === "function") {
            var loadScript = function(FN) {
                if (FN.indexOf('://') > -1) {
                    htmlfile.write('<script type="text/javascript" src="' + FN + '"></script>');
                } else {
                    htmlfile.write('<script type="text/javascript">//<!--<![CDATA[\n' + require._load(FN) + '\n//]]>--></script>');
                }
            };
            //console.log(htmlfile.parentWindow.navigator.userAgent);
            return callback(params, htmlfile.parentWindow, htmlfile.parentWindow.document, loadScript);
        }
    }, null, function(error) {
        var message = error ? (error.description || error.message || String(error)) : "Unknown error";
        var code = error && error.number ? error.number : 0;
        console.error("LOAD ERROR!", code + ",", message + ",", "FN=" + FN);
    });
};

require._modernie = function(FN, params, callback) {
    if (typeof FN !== "string" || FN == null) FN = '';
    else if (FN.substring(FN.length - 3) !== '.js') FN += ".js";

    return UseObject("htmlfile", function(htmlfile) {
        var ua = '', text = '';

        htmlfile.write('<meta http-equiv="X-UA-Compatible" content="IE=edge">');
        htmlfile.write('<script type="text/javascript">//<!--<![CDATA[\n\nfunction __getUserAgent__(){return window.navigator.userAgent}\n\n//]]>--></script>');
        ua = htmlfile.parentWindow.__getUserAgent__();

        if (ua.indexOf('Trident/ ')) {
            text = require._load("app/assets/js/core-js-3.26.1.minified.js")
                + "\n\n" + require._load("app/assets/js/modernizr-2.8.3.min.js")
                + "\n\n" + require._load("app/assets/js/babel-standalone-7.20.6.min.js")
                + "\n\n" + require._load(FN);
        } else {
            text = require._load("app/assets/js/core-js-3.26.1.minified.js")
                + "\n\n" + require._load("app/assets/js/html5shiv-printshiv-3.7.3.min.js")
                + "\n\n" + require._load("app/assets/js/modernizr-2.8.3.min.js")
                + "\n\n" + require._load(FN);
        }
        htmlfile.write('<script type="text/javascript">//<!--<![CDATA[\n' + text + '\n//]]>--></script>');

        if (typeof callback === "function") {
            var loadScript = function(src) {
                if (src.indexOf('://') > -1) {
                    htmlfile.write('<script type="text/javascript" src="' + src + '"></script>');
                } else {
                    htmlfile.write('<script type="text/javascript">//<!--<![CDATA[\n' + require._load(src) + '\n//]]>--></script>');
                }
            };
            //console.log(htmlfile.parentWindow.navigator.userAgent);
            return callback(params, htmlfile.parentWindow, htmlfile.parentWindow.document, loadScript);
        }
    }, null, function(error) {
        var message = error ? (error.description || error.message || String(error)) : "Unknown error";
        var code = error && error.number ? error.number : 0;
        console.error("LOAD ERROR!", code + ",", message + ",", "FN=" + FN);
    });
};

/**
 * Compile a Pascal source file to JavaScript (ES5, for Node.js, one file with the
 * RTL included) with pas2js, the Free Pascal project's Object Pascal to JavaScript
 * transpiler (see native/pas2js/README.md). The compiler is looked up in the
 * WELSONJS_PAS2JS environment variable (the full path of pas2js.exe), then in the
 * output folders of native\pas2js\build-pas2js.ps1: out\pas2js\x86_64-win64\bin and
 * out\pas2js\i386-win32\bin (also under native\pas2js\).
 * The output goes to a temporary folder that is deleted afterwards.
 * @param {string} filename The path of the .pas file, relative to the script directory.
 * @returns {string} The generated JavaScript, or an empty string on failure.
 */
require._pas2js = function(filename) {
    var base = require._getCurrentScriptDirectory();
    var shell = null, fso = null, workDir = null;

    if (filename == null) {
        console.error("LOAD ERROR!", "A Pascal script must be a local file.");
        return '';
    }

    try {
        shell = CreateObject("WScript.Shell");
        fso = CreateObject("Scripting.FileSystemObject");

        // find the compiler
        var candidates = [];
        var configured = shell.Environment("Process")("WELSONJS_PAS2JS");
        if (configured) candidates.push(configured);
        var targets = ["x86_64-win64", "i386-win32"];
        for (var t = 0; t < targets.length; t++) {
            candidates.push(base + "\\out\\pas2js\\" + targets[t] + "\\bin\\pas2js.exe");
            candidates.push(base + "\\native\\pas2js\\out\\pas2js\\" + targets[t] + "\\bin\\pas2js.exe");
        }

        var exe = null;
        for (var i = 0; i < candidates.length && exe == null; i++) {
            if (fso.FileExists(candidates[i])) exe = candidates[i];
        }
        if (exe == null) {
            console.error("LOAD ERROR!", "pas2js is not built yet. Run native\\pas2js\\build-pas2js.ps1, or set WELSONJS_PAS2JS to the full path of pas2js.exe.");
            return '';
        }

        // compile
        var source = base + "\\" + filename;
        if (source.indexOf('%') > -1) {
            // cmd /c would expand %NAME% inside the quoted path
            console.error("LOAD ERROR!", "A Pascal script path must not contain '%' (use transpilers.ini to avoid cmd.exe), FN=" + filename);
            return '';
        }
        var tempRoot = shell.ExpandEnvironmentStrings("%TEMP%") + "\\welsonjs-pas2js";
        if (!fso.FolderExists(tempRoot)) fso.CreateFolder(tempRoot);
        workDir = tempRoot + "\\" + fso.GetTempName();
        fso.CreateFolder(workDir);

        var logfile = workDir + "\\pas2js.log";
        var command = 'cmd /c ""' + exe + '" -Tnodejs -Pecmascript5 -Jc -Jirtl.js "-FU' + workDir + '" "-FE' + workDir + '" "' + source + '" > "' + logfile + '" 2>&1"';
        var status = shell.Run(command, 0, true);

        var output = workDir + "\\" + fso.GetBaseName(source) + ".js";
        if (status !== 0 || !fso.FileExists(output)) {
            var log = fso.FileExists(logfile) ? fso.OpenTextFile(logfile, 1).ReadAll() : '';
            console.error("LOAD ERROR!", "pas2js failed (exit " + status + "), FN=" + filename + "\n" + log);
            return '';
        }

        // load the generated script (UTF-8)
        var js = UseObject("ADODB.Stream", function(stream) {
            stream.charSet = "utf-8";
            stream.open();
            stream.loadFromFile(output);
            return stream.readText();
        });
        return js == null ? '' : js;
    } catch (e) {
        console.error("LOAD ERROR!", e.number + ",", e.description || e.message, "FN=" + filename);
        return '';
    } finally {
        try {
            if (workDir != null && fso.FolderExists(workDir)) fso.DeleteFolder(workDir, true);
        } catch (e) {
            // a temporary folder left behind is harmless
        }
    }
};

/**
 * Turn the output of pas2js into a module: the Pascal program runs when main() is called,
 * like the main() of the other languages, not when the module is loaded (a unit has no
 * program to run), and exports.pas is the unit table.
 * @param {string} text The JavaScript generated by pas2js.
 * @returns {string} The module text, or an empty string for an empty input.
 */
require._pas2jsModule = function(text) {
    if (text == null || text.length == 0) return '';

    var runCall = "rtl.run();";
    var runPos = text.lastIndexOf(runCall);
    if (runPos > -1) {
        text = text.substring(0, runPos)
            + "exports.main = function(args) { rtl.run(); };"
            + text.substring(runPos + runCall.length);
    }
    return text + "\nexports.pas = pas;";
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
        try {
            if (typeof CreateObject !== "undefined" && CreateObject.managed != null) {
                var service = CreateObject.managed.CreateObject("WelsonJS.TranspilerService", null);
                if (require._isTranspilerDebug()) {
                    service.SetDebugCallback(require._transpilerDebugCallback);
                }
                service.Initialize(require._getCurrentScriptDirectory());
                var errors = service.ConfigErrors;
                if (errors) {
                    console.warn("transpilers.ini:", errors);
                }
                require._transpilerService = service;
            }
        } catch (e) {
            require._transpilerService = null;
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
 * @returns {boolean} `true` if the debug events of WelsonJS.TranspilerService are printed:
 * TRANSPILER_DEBUG, the /transpiler-debug option of cscript/wscript, or
 * WELSONJS_TRANSPILER_DEBUG=1 (or "true") in the environment.
 */
require._isTranspilerDebug = function() {
    if (TRANSPILER_DEBUG) return true;
    try {
        if (typeof WScript !== "undefined" && WScript.Arguments.Named.Exists("transpiler-debug")) return true;
    } catch (e) {
        // no named arguments in this host
    }
    try {
        var value = String(CreateObject("WScript.Shell").Environment("Process")("WELSONJS_TRANSPILER_DEBUG") || "");
        return value === "1" || value.toLowerCase() === "true";
    } catch (e) {
        return false;
    }
};

/**
 * The debug callback given to WelsonJS.TranspilerService. The service calls it on this
 * thread only, at the end of Initialize, Prepare, Collect and Dispose; what it throws is
 * ignored by the service (see LastCallbackError).
 * @param {string} level "debug", "info", "warn" or "error".
 * @param {string} message What happened, such as "hash verified".
 * @param {string} data Details, such as a path and a hash ("" when none).
 */
require._transpilerDebugCallback = function(level, message, data) {
    var text = "[transpiler:" + level + "] " + message + (data ? ": " + data : "");
    if (level === "warn" || level === "error") {
        console.warn(text);
    } else {
        console.log(text);
    }
};

/**
 * Transpile a local file with the transpiler registered for its extension:
 * WelsonJS.TranspilerService prepares a plan (it verifies the SHA-256 of the executable from
 * transpilers.ini and keeps the file open so it cannot be replaced), require._runTranspilePlan
 * runs it, and Collect reads the output from the plan's folder and cleans up. When the entry
 * names a Module, the output is passed through require._moduleShapers[Module].
 * @param {string} filename The path of the file, relative to the script directory (or absolute).
 * @returns {string} The module text.
 * @throws {Error} When the file could not be transpiled.
 */
require._transpile = function(filename) {
    var path = /^[A-Za-z]:[\\\/]/.test(filename) ? filename : require._getCurrentScriptDirectory() + "\\" + filename;
    var service = require._getTranspilerService();
    var plan = service.Prepare(path, null);   // every argument is passed: some COM hosts do not fill in optional ones
    if (!plan.Success) {
        throw require._transpileError(plan.ErrorMessage, filename);
    }

    var run = require._runTranspilePlan(plan);
    var result = service.Collect(plan.Token, run.exitCode, run.stdout, run.stderr, run.failure);
    if (!result.Success) {
        throw require._transpileError(result.ErrorMessage, filename, result.Diagnostics);
    }

    var moduleName = String(result.Module || "");
    if (moduleName.length > 0) {
        var shape = require._moduleShapers[moduleName];
        if (typeof shape !== "function") {
            throw require._transpileError("Module=" + moduleName + " of [" + result.Transpiler + "] is not known to app.js", filename);
        }
        return shape(result.JavaScript);
    }
    return result.JavaScript;
};

/**
 * Run a plan of WelsonJS.TranspilerService with WScript.Shell Exec (no cmd.exe): the plan's
 * command line in its working directory, standard input closed, stopped with Exec.Terminate
 * after plan.TimeoutMilliseconds. The output is read after the process has exited, at most
 * plan.MaxOutputChars (+1, so that Collect can tell it was cut) per stream. Never throws.
 * @param {Object} plan The TranspilePlan returned by Prepare.
 * @returns {{exitCode: number, stdout: string, stderr: string, failure: string}} For Collect;
 * failure is "" when the process ran to its end.
 */
require._runTranspilePlan = function(plan) {
    var run = { exitCode: -1, stdout: "", stderr: "", failure: "" };
    var exec = null;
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
        run.failure = "could not be started: " + (e.description || e.message);
        return run;
    }

    try {
        exec.StdIn.Close();
    } catch (e) {
        // nothing to close
    }

    var timeout = plan.TimeoutMilliseconds;
    var started = new Date().getTime();
    while (exec.Status === 0) {   // WshRunning
        if (new Date().getTime() - started >= timeout) {
            try {
                exec.Terminate();
            } catch (e) {
                // it ended meanwhile
            }
            // the pipes are not read: a process it started could keep them open
            run.failure = "did not finish within " + (timeout / 1000) + " s and was stopped";
            return run;
        }
        require._sleepForTranspiler(50);
    }

    // 1 is WshFinished; some hosts report 2 (WshFailed) for a non-zero exit code
    try {
        run.exitCode = exec.ExitCode;
    } catch (e) {
        run.failure = "ended, but its exit code is not available: " + (e.description || e.message);
        return run;
    }
    if (exec.Status !== 1 && run.exitCode === 0) {
        run.failure = "failed (WshScriptExec status " + exec.Status + ")";
    }
    var cap = plan.MaxOutputChars + 1;
    run.stdout = require._readTranspilerStream(exec.StdOut, cap);
    run.stderr = require._readTranspilerStream(exec.StdErr, cap);
    return run;
};

/**
 * @param {Object} stream A TextStream of WshScriptExec.
 * @param {number} cap The most characters to read.
 * @returns {string} The start of the stream.
 */
require._readTranspilerStream = function(stream, cap) {
    var text = "";
    try {
        while (text.length < cap && !stream.AtEndOfStream) {
            text += stream.Read(Math.min(4096, cap - text.length));
        }
    } catch (e) {
        // keep what was read
    }
    return text;
};

/**
 * Wait a little while polling a transpiler: WScript.Sleep, or a short busy wait in hosts
 * without WScript (HTA).
 * @param {number} ms Milliseconds.
 */
require._sleepForTranspiler = function(ms) {
    if (typeof WScript !== "undefined") {
        WScript.Sleep(ms);
        return;
    }
    var until = new Date().getTime() + ms;
    while (new Date().getTime() < until) {
        // busy wait
    }
};

/**
 * Functions that turn the output of a registered transpiler into a module, by the Module
 * value of its transpilers.ini entry.
 * @type {Object.<string, function(string): string>}
 */
require._moduleShapers = {
    "pas2js": function(text) {    // Module=pas2js in transpilers.ini (native/pas2js)
        return require._pas2jsModule(text);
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
