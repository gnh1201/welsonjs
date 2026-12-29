// mcploader.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
// 
var StdioServer = require("lib/stdio-server");
var JsonRpc2 = require("lib/jsonrpc2");
var LLMGuard = require("lib/llm-guard");
var GenisysMcp = require("lib/genisys-mcp");
var Punycode = require("lib/punycode");
var HTTP = require("lib/http");

// Limits of http_request
var HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
var HTTP_DEFAULT_TIMEOUT = 60;         // seconds
var HTTP_MAX_TIMEOUT = 300;
var HTTP_MAX_DOWNLOAD = 10485760;      // bytes
var HTTP_MAX_BODY_LENGTH = 100000;     // characters returned to the client

// Tool results go to the MCP client's LLM, so they pass the launcher's LLM guard
// first (see docs/llm-guard-flow.md). A result that is unsafe, or that cannot be
// checked, is replaced by an error and never returned.
function guardToolResult(result) {
    if (!result || !result.content) return result;

    try {
        for (var i = 0; i < result.content.length; i++) {
            var item = result.content[i];
            if (item && item.type === "text") {
                item.text = LLMGuard.enforce(item.text);
            }
        }
        return result;
    } catch (e) {
        return {
            "content": [{"type": "text", "text": "Error: The tool result was withheld by the LLM guard. " + e.message}],
            "isError": true
        };
    }
}

function main(args) {
    var server = StdioServer.create();

    // Console output must not reach stdout directly: it would bypass the LLM guard
    // (and corrupt the JSON-RPC stream). Messages are still collected in
    // console._messages and returned, guarded, with the tool result.
    console._muted = true;

    // notify
    var _notify = function(message) {
        console.log(message);
    };
    
    server.addEventListener("message", function(e) {
        var message = e.target.receive();
        
        // clear all console messsages
        console.clear();
        
        // response
        e.target.send(JsonRpc2.dispatch(message, _notify));
    });
    
    server.listen();
}

// initialize
JsonRpc2.register("initialize", function (rpc, params, id, callback) {
    return {
        "protocolVersion": "2025-11-25",
        "capabilities": {
            "extensions": {
                "io.modelcontextprotocol/ui": {
                    "mimeTypes": ["text/html;profile=mcp-app"]
                }
            }
        },
        "serverInfo": {
            "name": "WelsonJS MCP",
            "version": "1.2.0"
        },
        "isError": false
    };
});

// notifications/initialized
JsonRpc2.register("notifications/initialized", function (rpc, params, id, callback) {
    return false;
});

// tools/list
JsonRpc2.register("tools/list", function (rpc, params, id, callback) {
    return {
        "tools": [
            {
                "name": "add_both_numbers",
                "title": "add both_numbers (add A and B)",
                "description": "add two numbers (add A and B)",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "a": {
                            "type": "number"
                        },
                        "b": {
                            "type": "number"
                        }
                    },
                    "required": ["a", "b"]
                }
            },
            {
                "name": "evaluate_js",
                "title": "Evaluate JavaScript",
                "description": "Evaluate JavaScript for Windows system control and automation. "
                    + "Provides flexible system-level capabilities through WelsonJS. "
                    + "ES3 or ES5-compatible syntax is recommended for maximum compatibility. "
                    + "Set allowUnsafeEval to true to allow execution of the provided script. "
                    + "The specified execution timeout is optional and may be considered when appropriate. "
                    + "Whenever possible, perform operations visibly through the user interface rather than in the background. "
                    + "Unless explicitly instructed otherwise, do not save results or intermediate data to files. "
                    + "Each script execution is independent, so state from previous executions may not be shared. "
                    + "Use `_setState(key, value)` and `_getState(key)` when variables or instances need to be reused across script executions. "
                    + "Use `_hasState(key)`, `_deleteState(key)`, `_listStateKeys()`, and `_clearState()` to manage that state. "
                    + "Make every effort to restore or reacquire any necessary objects or processes. "
                    + "Always convert CJK and other non-ASCII text to Unicode escape sequences before sending the script; write Chinese, Japanese, and Korean content only through `\\uXXXX` escapes. "
                    + "Do not rely on runtime conversion after the script is received, because non-ASCII characters may already have become question marks. "
                    + "Use require(\"lib/shell\") for shell access. "
                    + "Use require(\"lib/msoffice\") to access Microsoft Excel. "
                    + "For math, use the global `numbers` (numbers.js 0.7.0.1, no require needed): "
                    + "numbers.basic (sum, product, max, min, range, factorial, binomial, permutation, gcd, lcm, egcd, divMod, powerMod, modInverse, numbersEqual), "
                    + "numbers.statistic (mean, median, mode, quantile, standardDev and covariance (population), correlation, report, linearRegression, exponentialRegression, rSquared), "
                    + "numbers.matrix on 2D arrays (addition, subtraction, scalar, multiply, transpose, identity, zeros, dotproduct, determinant, inverse, lupDecomposition, rowReduce, vectorNorm, matrixNorm), "
                    + "numbers.prime (simple, factorization, sieve, coprime, millerRabin), "
                    + "numbers.calculus (adaptiveSimpson, Riemann, MonteCarlo, limit, pointDiff, LanczosGamma), "
                    + "new numbers.complex(re, im), numbers.dsp.fft (length a power of 2), numbers.generate (fibonacci, collatz), numbers.random (sample, distribution.normal). "
                    + "Integers are exact only up to 2^53; compare non-integers with a tolerance. "
                    + "Use `_notify(message)` instead of `console.log` when logging is needed. "
                    + "If the outcome cannot be determined programmatically, ask the user for confirmation.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "script": {
                            "type": "string",
                            "description": "JavaScript code to execute."
                        },
                        "allowUnsafeEval": {
                            "type": "boolean",
                            "description": "Set to true to allow execution of the provided JavaScript code. Required unless ALLOW_UNSAFE_EVAL is enabled.",
                            "default": false
                        },
                        "timeout": {
                            "type": "integer",
                            "description": "Maximum execution time in milliseconds.",
                            "default": 900000,
                            "minimum": 180000,
                            "maximum": 900000
                        }
                    },
                    "required": ["script"]
                }
            },
            {
                "name": "evaluate_js_es3",
                "title": "Evaluate JavaScript ES3",
                "description": "Deprecated. Please use evaluate_js instead.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "script": {
                            "type": "string",
                            "description": "JavaScript code"
                        },
                        "allowUnsafeEval": {
                            "type": "boolean",
                            "description": "Set to true to allow execution of the provided JavaScript code. Required unless ALLOW_UNSAFE_EVAL is enabled.",
                            "default": false
                        },
                        "timeout": {
                            "type": "integer",
                            "description": "Maximum execution time in milliseconds.",
                            "default": 900000,
                            "minimum": 180000,
                            "maximum": 900000
                        }
                    },
                    "required": ["script"]
                }
            },
            {
                "name": "http_request",
                "title": "Send an HTTP request",
                "description": "Send one HTTP or HTTPS request, optionally through a proxy, and return JSON with the status, "
                    + "the response headers and the body as text. "
                    + "Use this tool whenever a request has to go through a proxy, "
                    + "instead of a web fetch tool, a shell command or evaluate_js. "
                    + "See data/available_proxies.json for the proxies, their types and their documentation. "
                    + "A .onion address always goes through `tor`, also when `proxy` is not set; another proxy is refused, except a socks5h:// or socks4a:// URL, which must be a tor: that is not verified. The rule is checked for `url`, not for the target of a redirect. "
                    + "Set `proxy` to the name of a proxy or to a proxy URL; how the request is sent follows from the type of the proxy. "
                    + "When the proxy cannot be reached the request fails; it is never retried without the proxy. "
                    + "Needs cURL, which the setup and Windows 10 and later include. "
                    + "Available proxies: " + describeProxies() + ". "
                    + "Write non-ASCII characters in the arguments as JSON `\\uXXXX` escapes.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "url": {
                            "type": "string",
                            "description": "The http:// or https:// URL."
                        },
                        "method": {
                            "type": "string",
                            "enum": HTTP_METHODS,
                            "default": "GET"
                        },
                        "headers": {
                            "type": "object",
                            "description": "Request headers by name.",
                            "additionalProperties": {"type": "string"}
                        },
                        "body": {
                            "description": "Request body. A string is sent as it is (application/x-www-form-urlencoded unless a Content-Type header is given); any other value is sent as JSON. null means no body."
                        },
                        "proxy": {
                            "type": "string",
                            "description": "Name of an available proxy, or a URL such as socks5h://127.0.0.1:9050 or http://127.0.0.1:8888. Omit for a direct connection."
                        },
                        "proxyType": {
                            "type": "string",
                            "enum": ["stateful", "stateless", "stateless-jsonrpc2", "serp"],
                            "description": "Only for a proxy name that has more than one type. The default is stateful, or stateless when the stateful proxy would receive an API key over plain http."
                        },
                        "proxyOptions": {
                            "type": "object",
                            "description": "Values for the placeholders in the URL of a stateless or serp proxy, e.g. {\"country\": \"us\"}."
                        },
                        "followRedirects": {
                            "type": "boolean",
                            "default": true
                        },
                        "timeout": {
                            "type": "integer",
                            "description": "Maximum time in seconds.",
                            "default": HTTP_DEFAULT_TIMEOUT,
                            "minimum": 1,
                            "maximum": HTTP_MAX_TIMEOUT
                        }
                    },
                    "required": ["url"]
                }
            },
            {
                "name": "manage_state",
                "title": "Manage evaluation state",
                "description": "Inspect or modify values shared between evaluate_js calls in this MCP session.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "action": {
                            "type": "string",
                            "enum": ["get", "set", "delete", "list", "clear"]
                        },
                        "key": {
                            "type": "string",
                            "description": "State key; required for get, set, and delete."
                        },
                        "value": {
                            "description": "JSON-compatible value; required for set."
                        }
                    },
                    "required": ["action"]
                }
            }
        // The Android tools (WelsonJS Genisys, #97) that data/genisys.json enables; see docs/genisys.md.
        ].concat(GenisysMcp.tools()),
        "isError": false
    };
});

// "tor (stateful, socks5h), serpapi (serp, https), ..."
function describeProxies() {
    return HTTP.getAvailableProxies().map(function(x) {
        return x.provider + " (" + x.type + ", " + x.protocol + ")";
    }).join(", ");
}

// Splits an http(s) URL and writes its host in ASCII. cURL would map a host such as
// "x.\uFF4Fnion" (a full-width letter) to "x.onion" on its own, so that the host that is
// checked here would not be the one that is requested.
function parseRequestURL(url) {
    var matches = url.match(/^(https?:\/\/)([^\/?#]+)([\s\S]*)$/i);
    if (!matches || /[\s\\]/.test(matches[2])) {
        throw new Error("url must be an http:// or https:// URL");
    }
    var pos = matches[2].lastIndexOf("@") + 1;
    var address = matches[2].substring(pos).match(/^(\[[0-9a-f:.%]+\]|[^:]+)(:\d*)?$/i);
    var host = null;
    try {
        host = address[1].charAt(0) == "[" ? address[1] : decodeURIComponent(address[1]).toLowerCase();
    } catch (e) { /* reported below */ }
    // a DNS name has at most 253 characters, and its Punycode form is not shorter
    if (host === null || host.length > 254) {
        throw new Error("Invalid host in url");
    }
    if (/[\u0300-\u036F\u1100-\u11FF]/.test(host)) {
        // Punycode.encode() does not compose them, so this would be another name
        throw new Error("The host in url has combining characters: write it in composed form (NFC) or in Punycode");
    }
    if (host.charAt(0) != "[") host = Punycode.encode(host);
    if (!/^(\[.*\]|[a-z0-9._~-]+)$/i.test(host)) {
        throw new Error("Invalid host in url");
    }

    // percent-encode what a request line cannot carry
    var encode = function(s) { return s.replace(/[^\x21-\x7E]+/g, encodeURIComponent); };
    return {
        "host": host,
        "url": matches[1] + encode(matches[2].substring(0, pos)) + host + (address[2] || "") + encode(matches[3])
    };
}

// Sends the request of the http_request tool. Throws when there is no response.
function sendHttpRequest(args) {
    args = args || {};

    var target = parseRequestURL(String(args.url || ""));
    var url = target.url;

    var method = String(args.method || "GET").toUpperCase();
    if (HTTP_METHODS.indexOf(method) < 0) throw new Error("Unsupported method: " + method);

    var timeout = typeof args.timeout === "undefined" || args.timeout === null ? HTTP_DEFAULT_TIMEOUT : Number(args.timeout);
    if (!(timeout >= 1 && timeout <= HTTP_MAX_TIMEOUT)) {
        throw new Error("timeout must be between 1 and " + HTTP_MAX_TIMEOUT + " seconds");
    }

    // The arguments are sent as they are: no {variable} in them is evaluated.
    var http = HTTP.create("AUTO")
        .setIsUseTemplate(false)
        .setIsIsolated(true)
        .setAllowedProtocols("http,https")
        .setMaxFileSize(HTTP_MAX_DOWNLOAD)
        .setMaxTime(Math.ceil(timeout))
        .setIsFollowRedirect(args.followRedirects !== false)
        .setIsCompressedResponse(true)
        .setIsUseDetectCharset(true);

    var hasBody = typeof args.body !== "undefined" && args.body !== null;
    if (hasBody && (method == "GET" || method == "HEAD")) {
        throw new Error("A " + method + " request cannot have a body");
    }
    if (!hasBody) {
        http.contentType = null;
    } else if (typeof args.body === "string") {
        http.setRequestBody(args.body);
    } else {
        http.setContentType("application/json").setRequestBody(JSON.stringify(args.body));
    }
    for (var name in (args.headers || {})) {
        // setHeaders() only logs an error, so check here
        if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || /[\r\n]/.test(String(args.headers[name]))) {
            throw new Error("Invalid request header: " + name);
        }
        var header = {};
        header[name] = String(args.headers[name]);
        http.setHeaders(header);
    }

    if (/\.onion\.*$/.test(target.host)) {
        // Only tor can resolve the name, and any other proxy would learn the address.
        // socks5h and socks4a leave the name to the proxy: a tor on another address or port.
        var onionProxy = String(args.proxy || "tor");
        if (!/^(tor$|socks5h:\/\/|socks4a:\/\/)/i.test(onionProxy)) {
            throw new Error("A .onion address can only be requested through tor: leave out proxy or set it to tor");
        }
        setRequestProxy(http, onionProxy);
    } else if (args.proxy) {
        setRequestProxy(http, String(args.proxy), args.proxyType, args.proxyOptions);
    }

    // MSXML has no timeout, size limit or check of the protocol of a redirect, so a request
    // without cURL is refused
    if (http.resolveEngine().engine != "CURL" || !HTTP.findCurlPath(http.curlVersion)) {
        throw new Error("http_request needs cURL, which was not found (setup component curl)");
    }
    if (args.followRedirects === false && http.proxy.enabled && http.proxy.type != "stateful") {
        throw new Error("followRedirects: false is not supported by this proxy, which sends the request itself");
    }
    http.open(method, url).send();

    if (http.lastError || !http.status) {
        var message = http.lastError || "No response";
        // 7: cURL could not connect to the proxy
        if (http.proxy.enabled && http.proxy.provider == "tor" && /^curl: \(7\)/.test(message)) {
            message += " (is tor running on " + http.proxy.host + ":" + http.proxy.port + "?)";
        }
        throw new Error(message);
    }

    var result = {
        "status": http.status,
        "proxy": "none",
        "engine": http.engine,
        "headers": http.getResponseHeaders() || {},
        "body": http.responseText == null ? "" : String(http.responseText)
    };
    if (http.proxy.enabled) {
        result.proxy = http.proxy.type == "stateful" ?
            http.proxy.protocol + "://" + http.proxy.host + ":" + http.proxy.port : http.proxy.provider;
    }

    for (var key in result.headers) {
        if (key.toLowerCase() === "set-cookie") result.headers[key] = result.headers[key].split("\n");
    }

    // the relay answers with the response of the target inside its own
    if (http.proxy.enabled && http.proxy.type == "stateless-jsonrpc2") {
        var answer;
        try {
            answer = JSON.parse(result.body);
        } catch (e) {
            throw new Error("The proxy did not answer with JSON-RPC 2.0 (HTTP " + http.status + ")");
        }
        if (!answer || answer.error || !answer.result) {
            throw new Error("The proxy reported an error: " + JSON.stringify(answer && answer.error));
        }
        // the HTTP status is that of the relay; the target's is null when the relay gives none
        result.proxyStatus = result.status;
        result.status = typeof answer.result.status === "number" ? answer.result.status : null;
        result.headers = {};
        var data = answer.result.data;
        result.body = typeof data === "string" ? data : (typeof data === "undefined" ? "" : JSON.stringify(data));
    }

    if (result.body.length > HTTP_MAX_BODY_LENGTH) {
        result.bodyLength = result.body.length;
        result.truncated = true;
        result.body = result.body.substring(0, HTTP_MAX_BODY_LENGTH);
    }

    return result;
}

function setRequestProxy(http, proxy, type, options) {
    if (proxy.indexOf("://") > -1) {
        if (!/^(https?|socks4a?|socks5h?):\/\//i.test(proxy)) {
            throw new Error("Unsupported proxy protocol");
        }
        http.setProxy(proxy);
        return;
    }

    var settings = {"enabled": true, "provider": proxy};
    if (type) {
        settings["type"] = type;
    } else {
        // Some providers take the API key at a plain http proxy or at an https API. The key
        // is sent unencrypted only when the caller asks for the proxy with proxyType.
        var entry = HTTP.findProxy(proxy);
        if (entry && entry.type == "stateful" && entry.protocol == "http"
            && entry.url.indexOf("{api_key}") > -1 && HTTP.findProxy(proxy, "stateless")) {
            settings["type"] = "stateless";
        }
    }
    http.setProxy(settings);

    var template = String(http.proxy.url), variables = {};
    for (var name in (options || {})) {
        if (name == "url" || name == "api_key" || template.indexOf("{" + name + "}") < 0) {
            throw new Error("The proxy " + proxy + " has no option " + name);
        }
        variables[name] = encodeURIComponent(String(options[name]));
    }
    http.setProxy({"variables": variables});

    if (template.indexOf("{api_key}") > -1) {
        // loaded here, because only these proxies need it
        var key = require("lib/credentials").get("apikey", http.proxy.provider);
        if (!key) {
            throw new Error("The proxy " + proxy + " needs an API key (see data/apikey.json)");
        }
        key = String(key).replace(/^\s+|\s+$/g, "");
        http.setVariable("api_key", http.proxy.type == "stateful" ? key : encodeURIComponent(key));
    }
}

// tools/call
JsonRpc2.register("tools/call", function (rpc, params, id, callback) {
    var result;
    try {
        result = callTool(rpc, params, id, callback);
    } catch (e) {
        // An exception message can carry data too, so return it as a guarded result.
        result = {"content": [{"type": "text", "text": "Error: " + e.message}], "isError": true};
    }
    return guardToolResult(result);
});

function callTool(rpc, params, id, callback) {
    var _notify = typeof callback === "function" ? callback : console.log;
    var _getState = typeof rpc.getState === "function" ? function(key) { return rpc.getState(key); } : null; // `_getState(key);`
    var _setState = typeof rpc.setState === "function" ? function(key, value) { rpc.setState(key, value); } : null; // `_setState(key, state);`
    var _hasState = typeof rpc.hasState === "function" ? function(key) { return rpc.hasState(key); } : null;
    var _deleteState = typeof rpc.deleteState === "function" ? function(key) { return rpc.deleteState(key); } : null;
    var _listStateKeys = typeof rpc.listStateKeys === "function" ? function() { return rpc.listStateKeys(); } : null;
    var _clearState = typeof rpc.clearState === "function" ? function() { return rpc.clearState(); } : null;
    
    var function_calling_name = params.name;
    if (GenisysMcp.isTool(function_calling_name)) {
        return GenisysMcp.call(function_calling_name, params.arguments);
    }

    if (function_calling_name == "add_both_numbers") {
        return {
            "content": [
                {
                    "type": "text",
                    "text": "Result is " + (parseFloat(params.arguments.a) + parseFloat(params.arguments.b))
                }
            ],
            "isError": false
        };
    }
    
    if (function_calling_name == "evaluate_js" || function_calling_name == "evaluate_js_es3") {
        var isError = false;
        var allowUnsafeEval = params.arguments
            && ("allowUnsafeEval" in params.arguments)
            ? params.arguments.allowUnsafeEval
            : false;
        
        return {
            "content": [
                {
                    "type": "text",
                    "text": (function(script) {
                        var text = "";
                        
                        try {
                            if (!ALLOW_UNSAFE_EVAL && !allowUnsafeEval) {
                                throw new Error("Unsafe eval is not allowed. Please set ALLOW_UNSAFE_EVAL to true if you want to allow it.");
                            }
                            var evaluate = new Function("_notify", "_getState", "_setState", "_hasState", "_deleteState", "_listStateKeys", "_clearState", script);
                            text += String(evaluate(_notify, _getState, _setState, _hasState, _deleteState, _listStateKeys, _clearState));
                            if (console._messages.length > 0) {
                                text += "\r\n\r\n" + console._messages.join("\r\n");
                            }
                        } catch (e) {
                            isError = true;
                            text += "Error: " + e.message;
                        }
                        
                        return text;
                    })(params.arguments.script)
                }
            ],
            "isError": isError
        }
    }

    if (function_calling_name == "http_request") {
        return {
            "content": [{"type": "text", "text": JSON.stringify(sendHttpRequest(params.arguments))}],
            "isError": false
        };
    }

    if (function_calling_name == "manage_state") {
        var argumentsObject = params && params.arguments ? params.arguments : {};
        var action = argumentsObject.action;
        var key = argumentsObject.key;
        var result;

        try {
            if (action == "get") {
                if (!_hasState(key)) throw new Error("State key does not exist");
                result = {"key": String(key), "value": _getState(key)};
            } else if (action == "set") {
                if (typeof key !== "string" || !("value" in argumentsObject)) throw new Error("set requires key and value");
                _setState(key, argumentsObject.value);
                result = {"key": key, "value": argumentsObject.value};
            } else if (action == "delete") {
                result = {"key": String(key), "deleted": _deleteState(key)};
            } else if (action == "list") {
                result = {"keys": _listStateKeys()};
            } else if (action == "clear") {
                result = {"deleted": _clearState()};
            } else {
                throw new Error("Unknown state action: " + action);
            }
            return {"content": [{"type": "text", "text": JSON.stringify(result)}], "isError": false};
        } catch (e) {
            return {"content": [{"type": "text", "text": "Error: " + e.message}], "isError": true};
        }
    }
}

exports.main = main;
