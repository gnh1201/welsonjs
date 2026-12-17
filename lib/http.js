// http.js
// Copyright 2019-2025, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
// 
// HTTP REST API client for WelsonJS framework
// 
var SYS = require("lib/system");
var FILE = require("lib/file");
var SHELL = require("lib/shell");
var RAND = require("lib/rand");
var BASE64 = require("lib/base64");
var PipeIPC = require("lib/pipe-ipc");
var JsonRpc2 = require("lib/jsonrpc2");
var SERP = require("lib/serp");

var OS_NAME = SYS.getOS();
var DEVICE_UUID = SYS.getUUID();
var PROCESS_VERSION = SYS.getProcessVersion();
var DEFAULT_USER_AGENT = "WelsonJS/0.2.7 (" + OS_NAME + "; " + PROCESS_VERSION + "; " + DEVICE_UUID + ")";

var AVAILABLE_PROXIES = [
    {
        "type": "file",
        "provider": "",
        "url": "data/available_proxies.json",
        "documentation": ""
    }
];

var HTTPObject = function(engine) {
    this._interface = null;

    this.contentType = "application/x-www-form-urlencoded";
    this.requestBody = null;
    this.responseBody = null;
    this.method = "GET";
    this.headers = {};
    this.status = 0;  // HTTP status of the last response, 0 when there was none
    this.responseText = null;  // the last response body as received, before any JSON parsing
    this.responseHeaderText = null;  // cURL only: the header block of the last response
    this.lastError = null;  // why the last request gave no response
    this.proxyVariables = {};  // the variables that setProxy() has set, with their values
    this.openedRequest = null;  // MSXML only: the method and URL of the last open()
    this.parameters = {};
    this.dataType = null;
    this.userAgent = DEFAULT_USER_AGENT;
    this.isAsync = false;
    this.proxy = {
        "enabled": false,
        "type": "stateful",
        "provider": "",
        "protocol": "http",
        "host": "127.0.0.1",
        "port": 80,
        "credential": null, // e.g. { username: "user", password: "pass" }
        "method": null,  // for stateless only. e.g. GET, POST
        "url": null,  // for stateless only. e.g. http://localhost:8080
        "userAgent": "php-httpproxy/0.1.5 (Client; WelsonJS; abuse@catswords.re.kr)",  // for stateless only
        "rpcMethod": "relay_fetch_url",  // for stateless proxy
        "variables": null  // values for the placeholders in the URL
    };
    this.engine = (typeof(engine) !== "undefined" ? engine : "MSXML");
    this.replacedEngine = null;  // the engine that cURL stands in for because of the proxy

    this.cookie = null;
    this.storedCookie = PipeIPC.connect("volatile");
    this.states = [];
    this.variables = {
        "uuidv4": RAND.uuidv4,
        "base64json": function(v) { // e.g. {base64json VARIABLE_NAME}
            return BASE64.encode(JSON.stringify(v));
        },
        "unixnow": function(diff) { // e.g. {unixnow -300} (seconds)
            var t = parseInt(diff, 10);
            if (isNaN(t)) t = 0;  // e.g. {unixnow}
            return Math.floor(new Date().getTime() / 1000) - t;
        },
        "unixnowms": function(diff) { // e.g. {unixnowms -300000} (milliseconds)
            var t = parseInt(diff, 10);
            if (isNaN(t)) t = 0;  // e.g. {unixnowms}
            return Math.floor(new Date().getTime()) - t;
        },
        "isotime": function() {
            return new Date().toISOString();
        }
    };
    this.connectTimeout = 0;
    this.maxTime = 0;
    this.maxFileSize = 0;  // cURL only: stop when the body is larger (bytes)
    this.allowedProtocols = null;  // cURL only: e.g. "http,https", also applied to redirects
    this.isIsolated = false;  // cURL only: ignore .curlrc and the proxy environment variables
    this.isUseTemplate = true;  // evaluate {variable} in headers, parameters and the body
    this.isDebugging = false;
    this.credential = {
        method: "",
        username: "",
        password: ""
    };
    this.isFollowRedirect = true;
    this.saveTo = null;

    this.isLoggingCookie = false;
    this.debuggingText = '';

    this.curlVersion = "8.12.1_4";
    this.curlOptions = [];

    this.charset = FILE.CdoCharset.CdoUTF_8;
    this.isUseDetectCharset = false;
    this.isVerifySSL = true;
    this.isCompressedResponse = false;

    this.create = function() {
        if (this.engine == "MSXML") {
            this._interface = typeof XMLHttpRequest !== "undefined" ? new XMLHttpRequest() : CreateObject([
                "Microsoft.XMLHTTP",
                "WinHttp.WinHttpRequest.5.1",
                "Msxml3.XMLHTTP",
                "Msxml2.XMLHTTP",
                "Msxml2.XMLHTTP.7.0",
                "Msxml2.XMLHTTP.6.0",
                "Msxml2.XMLHTTP.5.0",
                "Msxml2.XMLHTTP.4.0",
                "Msxml2.XMLHTTP.3.0",
                "Msxml2.XMLHTTP.2.6",
                "Msxml2.ServerXMLHTTP",
                "Msxml2.ServerXMLHTTP.6.0",
                "Msxml2.ServerXMLHTTP.5.0",
                "Msxml2.ServerXMLHTTP.4.0",
                "Msxml2.ServerXMLHTTP.3.0"
            ]);
        } else if (this.engine == "CURL") {
            this._interface = SHELL.create();

            // set cURL executable file location
            this.setBinPath(findCurlPath(this.curlVersion) || resolveAppPath("bin\\x86\\curl.exe"));
            
            // do not clear after calling the `exec`
            this._interface.setIsPreventClear(true);
        } else if (this.engine == "BITS") {
            this._interface = SHELL.create();
            this.setBinPath("bitsadmin.exe");   // the location of BITS binary
        } else if (this.engine == "CERT") {
            this._interface = SHELL.create();
            this.setBinPath("certutil.exe");   // the location of Certutil binary
        }

        return this;
    };

    this.setBinPath = function(binPath) {
        console.info(this.engine, "is use", binPath);
        // the prefix goes into the command line as it is, so quote a path with spaces
        this._interface.setPrefix(/^[^"].*[ ()&]/.test(binPath) ? "\"" + binPath + "\"" : binPath);
    };
    
    this.setCurlVersion = function(curlVersion) {
        this.curlVersion = curlVersion;
        this.setEngine("CURL");
    };

    this.jqEnabled = function() {
        // jQuery knows nothing about this.proxy, so it must not send a proxied request
        return !this.proxy.enabled && (typeof(window) !== "undefined" && typeof(window.jQuery) !== "undefined");
    };

    this.jqAjax = function(url, callback, onError) {
        var options = {
            type: this.getMethod(),
            headers: this.headers,
            url: this.serializeParameters(url),
            data: null,
            contentType: this.contentType,
            success: callback,
            async: this.isAsync,
            error: onError  // f(request, status, error)
        };

        if (["POST", "PUT", "PATCH"].indexOf(this.method) > -1) {
            options['data'] = this.serialize();
        }

        this.setResponseBody(window.jQuery.ajax(options).responseText);
    };

    this.isJSONRequest = function() {
        return /^\s*application\/json\s*(;|$)/i.test(String(this.contentType));
    };

    this.isJSONResponse = function() {
        try {
            if (this.dataType === "json") {
                return true;
            } else if (this.engine == "MSXML") {
                var headers = this.getResponseHeaders();
                for (var key in headers) {
                    var header_key = key.toLowerCase();
                    var header_value = headers[key].toLowerCase();
                    if (header_key === "content-type" && header_value === "application/json") {
                        this.dataType = "json";
                        return true;
                    }
                }
            }
        } catch (e) {
            console.error("HTTPObject.isJSONResponse() -> ", e.message);
        }

        return false;
    };

    this.setEngine = function(engine) {
        this.engine = String(engine).toUpperCase();
        this.replacedEngine = null;
        this.openedRequest = null;
        this.create();
        return this;
    };

    // Picks the engine that can carry out the request:
    // - a "stateful" proxy (HTTP or SOCKS, such as Tor) works with cURL only. The other
    //   engines would silently connect without it, so they are replaced.
    //   The replaced engine comes back when that proxy is no longer used.
    // - the engine "AUTO" is cURL when it is installed, otherwise MSXML.
    this.resolveEngine = function() {
        if (this.proxy.enabled && this.proxy.type == "stateful") {
            if (this.engine != "CURL") {
                if (this.engine != "AUTO") {
                    console.warn("The engine", this.engine, "does not support this proxy. Using cURL...");
                }
                var replaced = this.engine;
                this.setEngine("CURL");
                this.replacedEngine = replaced;
            }
            return this;
        }

        if (this.replacedEngine != null) {
            this.setEngine(this.replacedEngine);
        }
        if (this.engine == "AUTO") {
            this.setEngine(findCurlPath(this.curlVersion) != null ? "CURL" : "MSXML");
        }
        return this;
    };

    // proxy: an object, the name of a proxy in data/available_proxies.json (e.g. "tor"),
    // or the URL of a stateful proxy (e.g. "socks5h://127.0.0.1:9050").
    // The properties of the object take precedence over those of the named proxy.
    this.setProxy = function(proxy) {
        if (typeof proxy === "string") {
            proxy = (proxy.indexOf("://") > -1 ?
                {"enabled": true, "type": "stateful", "url": proxy} :
                {"enabled": true, "provider": proxy});
        }

        // Nothing of this.proxy changes until the settings are known to be valid.
        var settings = {}, defaults = {};

        // set the proxy provider
        if (proxy["provider"]) {
            var availableProxy = findProxy(proxy["provider"], proxy["type"]);

            if (availableProxy != null) {
                for (var k in availableProxy) {
                    if (k != "variables") settings[k] = availableProxy[k];
                }

                // default values of the variables in the URL
                defaults = availableProxy["variables"] || {};

                console.info("See the documentation:", availableProxy.documentation);
            } else if (!proxy["host"] && !proxy["url"]) {
                throw new Error("Unknown proxy: " + proxy["provider"] + (proxy["type"] ? " (" + proxy["type"] + ")" : ""));
            }

            // naming a proxy means using it
            if (!("enabled" in proxy)) settings["enabled"] = true;
        }

        var type = proxy["type"] || settings["type"] || this.proxy["type"];

        // the address of a stateful proxy can be written as a URL
        if (type == "stateful") {
            var url = proxy["url"] || settings["url"];
            if (url) {
                var parsed = parseURL(url);
                if (parsed == null) throw new Error("Invalid proxy URL");
                for (var k in parsed) settings[k] = parsed[k];
            }
        }

        // do not carry over what belongs to the previous proxy, such as the POST method
        // of the JSON-RPC relay
        if (proxy["provider"] || type != this.proxy["type"]) {
            this.proxy.credential = null;
            this.proxy.method = null;
            this.proxy.url = null;
            this.proxy.variables = null;
            for (var k in this.proxyVariables) {
                // unless setVariable() has changed it since
                if (this.variables[k] === this.proxyVariables[k]) delete this.variables[k];
            }
            this.proxyVariables = {};
        }

        // override proxy configurations (the name as it is written in the list)
        var name = settings["provider"] || proxy["provider"];
        for (var k in proxy) settings[k] = proxy[k];
        if (name) settings["provider"] = name;
        for (var k in settings) this.proxy[k] = settings[k];

        for (var k in defaults) {
            if (!(k in this.variables)) {
                this.setVariable(k, defaults[k]);
                this.proxyVariables[k] = this.variables[k];
            }
        }
        for (var k in (proxy["variables"] || {})) {
            this.setVariable(k, proxy["variables"][k]);
            this.proxyVariables[k] = this.variables[k];
        }

        // When JSON-RPC 2.0 based stateless proxy
        if (this.proxy.type == "stateless-jsonrpc2") {
            this.proxy.method = "POST";
        }
        
        // check proxy configuration (without credentials)
        console.info("Proxy Configuration:", JSON.stringify({
            "enabled": this.proxy.enabled,
            "type": this.proxy.type,
            "provider": this.proxy.provider,
            "protocol": this.proxy.protocol,
            "host": this.proxy.host,
            "port": this.proxy.port
        }));

        return this;
    };

    this.setMethod = function(method) {
        this.method = method.toUpperCase();
        return this;
    };
    
    this.getMethod = function() {
        return (this.proxy.enabled && this.proxy.method != null ? this.proxy.method : this.method);
    };

    this.setDataType = function(type) {
        this.dataType = type;
        return this;
    };

    this.setContentType = function(type) {
        this.contentType = type;
        this.setHeader("Content-Type", this.contentType);
        return this;
    };

    this.setCookie = function(cookie) {
        this.cookie = cookie;
        this.setHeader("Cookie", this.cookie);
    };

    this.setRequestBody = function(data) {
        this.requestBody = data;
        return this;
    }

    this.setResponseBody = function(data) {
        this.responseBody = data;
        return this;
    }

    this.setHeader = function(key, value) {
        this.headers[key] = value;
        return this;
    };

    this.setHeaders = function(headers) {
        try {
            var headers = (typeof(headers) !== "undefined") ? headers : {};
            for (var key in headers) {
                var value = headers[key];

                switch (key.toUpperCase()) {
                    case "CONTENT-TYPE":
                        console.warn("Will be forget the previous CONTENT-TYPE");
                        this.setContentType(value);
                        break;
                    case "COOKIE":
                        console.warn("Will be forget the previous COOKIE");
                        this.setCookie(value);
                        break;
                    case "USER-AGENT":
                        // open() writes this header from the property
                        this.setUserAgent(value);
                        break;
                    default:
                        this.setHeader(key, value);
                }
            }
        } catch (e) {
            console.error("Exception on HTTPObject.setHeaders():", e.message);
        }

        return this;
    };

    this.getResponseHeader = function(key) {
        try {
            if (this.engine == "CURL") {
                var headers = this.getResponseHeaders();
                for (var k in headers) {
                    if (k.toLowerCase() === String(key).toLowerCase()) return headers[k];
                }
                return null;
            }
            return this._interface.getResponseHeader(key);
        } catch (e) {
            console.error("Exception on HTTPObject.getResponseHeader():", e.message);
        }
    };

    this.getResponseHeaders = function(callback) {
        try {
            var headers = parseHeaders(this.engine == "CURL" ?
                this.responseHeaderText : this._interface.getAllResponseHeaders());
            
            if (typeof callback !== "function") {
                return headers;
            }
            
            return callback(headers);
        } catch (e) {
            console.error("Exception on HTTPObject.getResponseHeaders():", e.message);
        }
    };
    
    this.getRequestHeader = function(key) {
        return this.headers[key];
    }
    
    this.getRequestHeaders = function(callback) {
        try {
            if (typeof callback !== "function") {
                return this.headers;
            }
            
            return callback(this.headers);
        } catch (e) {
            console.error("Exception on HTTPObject.getRequestHeaders():", e.message);
        }
    };
    
    this.setParameter = function(key, value) {
        this.parameters[key] = value;
        return this;
    };

    this.getParameter = function(key) {
        return this.parameters[key];
    };

    this.setParameters = function(params) {
        try {
            var params = (typeof(params) !== "undefined") ? params : {};
            for (var key in params) {
                var value = params[key];
                this.setParameter(key, value);
            }
        } catch (e) {
            console.error("Exception on HTTPObject.setParameters():", e.message);
        }
        return this;
    };

    this.getParameters = function() {
        return this.parameters;
    };

    this.setBearerAuth = function(token) {
        this.setHeader("Authorization", "Bearer " + token);
        return this;
    };

    this.setUseCache = function(flag) {
        if (flag === false) {
            this.setHeaders({
                //"Pragma": "no-cache",
                //"Cache-Control": "no-cache",
                "If-Modified-Since": "Sat, 1 Jan 2000 00:00:00 GMT"
            });
        }
        return this;
    };

    this.setIsAsynchronous = function(flag) {
        this.isAsync = flag;
        return this;
    }

    this.setUserAgent = function(agent) {
        this.userAgent = agent;
        // open() has already written the header of this request
        if ("User-Agent" in this.headers) {
            this.setHeader("User-Agent", this.evaluate(this.getUserAgent()));
        }
        return this;
    };
    
    this.getUserAgent = function() {
        // An agent that was set explicitly is used, except by the JSON-RPC relay, which
        // has its own. DEFAULT_USER_AGENT holds the device UUID, so it is not sent.
        var isRelay = this.proxy.enabled && this.proxy.type == "stateless-jsonrpc2";
        if (!isRelay && this.userAgent != null && this.userAgent !== DEFAULT_USER_AGENT) {
            return this.userAgent;
        }
        return (this.proxy.userAgent != null ? this.proxy.userAgent : this.userAgent);
    };
    
    this.serialize = function(url) {
        var data = "";
        
        if (this.requestBody == null) {
            data = "";
        } else if (this.isJSONRequest() && typeof this.requestBody === "object") {
            data = JSON.stringify(this.requestBody);
        } else if (typeof this.requestBody === "object") {
            data = this.serializeURL(this.requestBody);
        } else {
            data = this.evaluate(this.requestBody);
        }
        
        if (this.proxy.enabled && this.proxy.type == "stateless-jsonrpc2") {
            data = JSON.stringify(
                JsonRpc2.wrap(this.proxy.rpcMethod, {
                    "method": this.method,
                    "url": url,
                    "headers": this.getRequestHeaders(function(x) {
                        return Object.keys(x).reduce(function(a, k) {
                            a.push(k + ": " + x[k]);
                            return a;
                        }, []);
                    }),
                    "data": data
                }, "")
            );
        }
        
        return data;
    };

    this.serializeURL = function(params) {
        var s = [];
        for (var k in params) {
            if (params.hasOwnProperty(k)) {
                s.push(encodeURIComponent(k) + "=" + encodeURIComponent(this.evaluate(params[k])));
            }
        }
        return s.join("&");
    };

    // Type 1: http://domain?a=1&b=2&c=3
    // Type 2: http://domain/:a/:b/:c
    this.serializeParameters = function(url) {
        console.log(Object.keys(this.parameters).join(","));

        // Bind parameters
        if (Object.keys(this.parameters).length > 0) {
            // Type 2
            var params = {};
            for (var k in this.parameters) {
                if (url.indexOf(':' + k) > -1) {
                    url = url.replace(':' + k, this.evaluate(this.parameters[k]));
                } else {
                    params[k] = this.evaluate(this.parameters[k]);
                }
            }

            // Type 1
            if (Object.keys(params).length > 0) {
                if (url.indexOf('?') > -1) {
                    url += '&' + this.serializeURL(params);
                } else {
                    url += '?' + this.serializeURL(params);
                }
            }
        }

        console.log("Requested URL: " + url);

        return url;
    };

    this.getProxiedUrl = function(url) {
        if (!this.proxy.enabled)
            return url;
        
        if (this.proxy.type == "stateful")
            return url;

        if (this.proxy.type == "serp") {
            var serp = SERP.parseUrl(url);
            var given = this.proxy.variables || {};
            if (!("engine" in given)) this.setVariable("engine", serp.engine);
            if (!("q" in given)) this.setVariable("q", encodeURIComponent(serp.keyword));
        }

        this.setVariable("url", encodeURIComponent(url));
        url = this.evaluate(this.proxy.url, true);

        // the evaluated URL may hold an API key
        console.log("Requested URL (Proxied):", this.proxy.url);

        return url;
    };

    this.open = function(method, url) {
        var url = this.serializeParameters(url);

        this.resolveEngine();
        this.setMethod(method); // set method
        this.pushState(null, null, url); // push state
        this.setHeader("User-Agent", this.evaluate(this.getUserAgent())); // user agent

        try {
            if (this.engine == "MSXML") {
                // Get the proxied URL
                url = this.getProxiedUrl(url);
                this.openedRequest = this.getMethod() + " " + url;

                // Open the URL
                switch (this.getMethod()) {
                    case "POST":
                        this._interface.open("POST", url, this.isAsync);
                        break;

                    case "GET":
                        this._interface.open("GET", url, this.isAsync);
                        break;

                    default:
                        console.warn(this.method, "method not supported. Retrying with cURL...");
                        this.setEngine("CURL");
                        console.log("Use the engine:", this.engine);
                }
            } else {
                console.log("Use the engine:", this.engine);
            }
        } catch (e) {
            console.error("Exception on HTTPObject.open():", e.message);
        }

        return this;
    };

    this.send = function(callback) {
        var responseText = null;
        var debuggingText = null;

        this.status = 0;
        this.responseText = null;
        this.responseHeaderText = null;
        this.lastError = null;

        // the proxy may have been set after open()
        this.resolveEngine();

        // check exists the opened states
        if (this.states.length == 0) {
            console.error("No available states");
            return;
        }
    
        // get opened URL from last states
        var state = this.states[this.states.length - 1];
        var target_url = state.url;
        var url = this.getProxiedUrl(target_url);

        if (this.contentType != null) {
            this.setHeader("Content-Type", this.contentType);
        }

        try {
            if (this.engine == "MSXML") {
                // the proxy was changed after open(), which has bound the request to its URL
                if (this.openedRequest != this.getMethod() + " " + url) {
                    this._interface.open(this.getMethod(), url, this.isAsync);
                    this.openedRequest = this.getMethod() + " " + url;
                }

                for (var key in this.headers) {
                    this._interface.setRequestHeader(key, this.evaluate(this.headers[key]));
                }

                switch (this.getMethod()) {
                    case "GET":
                        this._interface.send();
                        break;

                    default:
                        this._interface.send(this.serialize(target_url));
                }

                // Waiting a response
                while (this._interface.readyState < 4) sleep(100);

                // Get response text
                responseText = this._interface.responseText;
                this.status = this._interface.status;
            } else if (this.engine == "CURL") {
                var result = this.execCurl(target_url, url);
                responseText = result.stdout;
                debuggingText = result.stderr;
            } else if (this.engine == "BITS") {
                var job_name = "welsonjs_" + PipeIPC.UUIDv4.create().substring(0, 8);
                var job_priority = "normal";
                var state = this.states[this.states.length - 1];
                var cmd = ["/transfer", job_name];
                var out = PipeIPC.connect("volatile");

                if (this.getMethod() == "GET") {
                    cmd = cmd.concat(["/download", "/priority", job_priority, url, out.path]);   // build a BITS command
                    this._interface.exec(cmd);   // launch the download job
                    out.reload();    // read the downloaded data
                    responseText = out.read()    // set the downloaded data to response text

                    var err = this._interface.exec(["/geterror", job_name]);    // get error information
                    debuggingText = err.stdout.read();   // set the error information to debugging text

                    out.destroy();   // destroy the downloaded data
                }
            } else if (this.engine == "CERT") {
                var state = this.states[this.states.length - 1];
                var out = PipeIPC.connect("volatile");
                var cmd = ["-urlcache", "-split", "-f", url, out.path];
                this._interface.exec(cmd);
                out.reload();
                responseText = out.read();
                out.destroy();
            }

            this.responseText = responseText;

            if (typeof responseText === "string") {
                console.log("Received", responseText.length, "bytes");
            } else {
                console.log("No received anything");
            }

            if (this.isDebugging && typeof debuggingText === "string") {
                this.debuggingText = debuggingText;
                console.log("Created debugging text", debuggingText.length, "bytes");
            } else {
                console.log("No debugging text");
            }

            if (this.isJSONResponse()) {
                try {
                    var res = JSON.parse(responseText);
                    if (this.proxy.enabled && this.proxy.type == "stateless-jsonrpc2") {
                        this.setResponseBody(res.result.data);
                    } else {
                        this.setResponseBody(res);
                    }
                } catch (e) {
                    console.error("JSON parse error:", e.message);
                    this.setResponseBody({});
                }
            } else {
                this.setResponseBody(responseText);
            }

            if (typeof(callback) === "function") {
                try {
                    callback(this.responseBody);
                } catch (e) {
                    console.log("callback of HTTPObject.send() ->", e.message);
                }
            }
        } catch (e) {
            this.lastError = e.message;
            console.error("HTTPObject.send() ->", e.message);
        }

        return this;
    };

    // The options of the request as a cURL config file (curl --config). They do not go on
    // the command line: cmd.exe would expand %NAME% in them, and credentials would be
    // visible in the process list.
    this.buildCurlConfig = function(target_url, url) {
        var lines = [];
        var add = function(name, value) {
            lines.push(typeof value === "undefined" ? name : name + " = " + quoteCurlValue(value));
        };
        var method = this.getMethod();

        add("silent");
        add("show-error");
        add("globoff");  // [], {} in a URL are not ranges
        if (this.isDebugging) add("verbose");
        if (this.isCompressedResponse) add("compressed");
        if (this.isFollowRedirect) add("location");

        if (this.allowedProtocols != null) {
            add("proto", "=" + this.allowedProtocols);
            add("proto-redir", "=" + this.allowedProtocols);
        }

        // a method that cURL implies is not forced, so that a redirect after POST becomes GET
        if (method == "HEAD") {
            add("head");
        } else if (method != "GET" && method != "POST") {
            add("request", method);
        }

        for (var key in this.headers) {
            var value = this.evaluate(this.headers[key]);
            if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key) || /[\r\n]/.test(value)) {
                throw new Error("Invalid request header: " + key);
            }
            add("header", key + ": " + value);
        }

        if (this.connectTimeout > 0) add("connect-timeout", this.connectTimeout);
        if (this.maxTime > 0) add("max-time", this.maxTime);
        if (this.maxFileSize > 0) add("max-filesize", this.maxFileSize);

        // Add the credential parameters
        switch (String(this.credential.method).toUpperCase()) {
            case "BASIC":
                add("user", this.credential.username + ":" + this.credential.password);
                break;
        }

        // Add the request body
        if (method != "GET" && method != "HEAD") {
            var data = this.serialize(target_url);
            if (data !== "" || method == "POST" || method == "PUT" || method == "PATCH") {
                add("data-raw", data);
            }
        }

        // Add proxy
        if (this.proxy.enabled && this.proxy.type == "stateful") {
            add("proxy", [this.proxy.protocol, "://", this.proxy.host, ":", this.proxy.port].join(""));
            // the NO_PROXY environment variable would make cURL connect without the proxy
            add("noproxy", "");
            if (this.proxy.credential != null) {
                add("proxy-user", [
                    this.evaluate(this.proxy.credential.username, true),
                    this.evaluate(this.proxy.credential.password, true)
                ].join(":"));
            }
        } else if (this.isIsolated) {
            add("noproxy", "*");
        }

        // If not verify SSL
        if (!this.isVerifySSL) {
            if (this.proxy.enabled) add("proxy-insecure");
            add("insecure");
            add("ssl-no-revoke");
        }

        add("url", url);

        return lines.join("\n") + "\n";
    };

    this.execCurl = function(target_url, url) {
        var config = PipeIPC.connect("volatile");
        var head = PipeIPC.connect("volatile");
        var body = PipeIPC.connect("volatile");
        var cmd = [], responseText = null, debuggingText = "";

        try {
            // throws when the file cannot be written, so cURL never runs without it
            writeConfigFile(config.path, this.buildCurlConfig(target_url, url));

            // -q: a .curlrc of the user must not change where a proxied request goes
            if (this.proxy.enabled || this.isIsolated) cmd.push("-q");

            // file names stay on the command line, where they are in the system's encoding
            cmd.push("--config", config.path, "--dump-header", head.path, "--output");
            cmd.push(this.saveTo != null ? this.saveTo : body.path);
            if (this.isLoggingCookie) {
                cmd.push("--cookie-jar", this.storedCookie.path);
            }

            // if the count of this.curlOptions greater than 0
            if (this.curlOptions.length > 0) {
                cmd = cmd.concat(this.curlOptions);
            }

            this._interface.setCharset(this.charset).exec(cmd);
            debuggingText = this._interface.stderr.read();

            // Reload a cookie in the pipe
            if (this.isLoggingCookie) {
                this.storedCookie.reload();
            }

            if (FILE.fileExists(head.path)) {
                this.responseHeaderText = getLastHeaderBlock(
                    readTextFile(head.path, FILE.CdoCharset.CdoUTF_8));
                var matches = this.responseHeaderText.match(/^HTTP\/[0-9.]+ (\d{3})/);
                if (matches) this.status = parseInt(matches[1], 10);
            }

            // Get response text
            if (this.getMethod() == "HEAD") {
                responseText = "";  // cURL writes the headers as the body
            } else if (this.saveTo == null && this.maxFileSize > 0 && getFileSize(body.path) > this.maxFileSize) {
                // an older cURL does not count the bytes of a decompressed response
                this.lastError = "The response is larger than " + this.maxFileSize + " bytes";
            } else if (this.saveTo == null && FILE.fileExists(body.path)) {
                responseText = readTextFile(body.path, this.charset);

                // If enabled the charset(text encoding) detector
                if (this.isUseDetectCharset) {
                    var detectedCharset = this.detectCharset(this.getResponseHeader("Content-Type") + ";")
                        || this.detectCharset(responseText);
                    console.log("Detected charset:", String(detectedCharset));

                    if (isKnownCharset(detectedCharset) && this.charset != detectedCharset) {
                        try {
                            responseText = readTextFile(body.path, detectedCharset);
                        } catch (e) {
                            console.warn("Could not decode the response as", detectedCharset, e.message);
                        }
                    }
                }
            }

            if (this._interface.exitCode !== 0) {
                var errors = debuggingText.match(/^curl: .*$/gm);
                this.lastError = errors ? errors.pop().replace(/\s+$/, "") :
                    "cURL exited with code " + this._interface.exitCode;
                console.error("HTTPObject.execCurl() ->", this.lastError);
            }
        } finally {
            if (this._interface.stdout != null) {
                this._interface.clear();  // clear manually
            }
            config.destroy();
            head.destroy();
            body.destroy();
        }

        return {
            "stdout": responseText == null ? "" : responseText,
            "stderr": debuggingText
        };
    };

    this.get = function(url, callback, onError) {
        try {
            if (this.jqEnabled()) {
                this.setMethod("GET");
                this.jqAjax(url, callback, onError);
                return this;
            } else {
                return this.open("GET", url).send(callback);
            }
        } catch (e) {
            if (typeof onError === "function") onError(this, null, e);
        }
    };

    this.post = function(url, callback, onError) {
        try {
            if (this.jqEnabled()) {
                this.setMethod("POST");
                this.jqAjax(url, callback, onError);
                return this;
            } else {
                return this.open("POST", url).send(callback);
            }
        } catch (e) {
            if (typeof onError === "function") onError(this, null, e);
        }
    };

    this.patch = function(url, callback, onError) {
        try {
            if (this.jqEnabled()) {
                this.setMethod("PATCH");
                this.jqAjax(url, callback, onError);
                return this;
            } else {
                return this.open("PATCH", url).send(callback);
            }
        } catch (e) {
            if (typeof onError === "function") onError(this, null, e);
        }
    };

    this.put = function(url, callback, onError) {
        try {
            if (this.jqEnabled()) {
                this.setMethod("PUT");
                this.jqAjax(url, callback, onError);
                return this;
            } else {
                return this.open("PUT", url).send(callback);
            }
        } catch (e) {
            if (typeof onError === "function") onError(this, null, e);
        }
    };

    this._delete = function(url, callback, onError) {
        try {
            if (this.jqEnabled()) {
                this.setMethod("DELETE");
                this.jqAjax(url, callback, onError);
                return this;
            } else {
                return this.open("DELETE", url).send(callback);
            }
        } catch (e) {
            if (typeof onError === "function") onError(this, null, e);
        }
    };

    this.pushState = function(state, title, url) {
        this.states.push({
            "state": state,
            "title": title,
            "url": url
        });
    };

    this.popState = function() {
        return this.states.pop();
    };

    this.setVariable = function(k, v) {
        this.variables[k] = v;
        return this;
    };

    this.setVariables = function(variables) {
        try {
            var variables = (typeof(variables) !== "undefined") ? variables : {};
            for (var k in variables)
                this.setVariable(k, variables[k]);
        } catch (e) {
            console.error("HTTPObject.setVariables() ->", e.message);
        }
        return this;
    };

    this.evaluate = function(str, isForced) {
        if (typeof str === "undefined" || str == null) return '';
        if (!this.isUseTemplate && isForced !== true) return String(str);

        var str = String(str);
        var L = '{', R = '}';
        var Lpos = str.indexOf(L);
        var Rpos = str.indexOf(R, Lpos + 1);
        var s0 = '',
            s1 = [],
            s2 = null,
            s3, s4;

        // fix #122
        if (str.indexOf(L) == 0) {
            try {
                JSON.parse(str);
                return str;
            } catch (e) {}
        }

        while (Lpos > -1 && Rpos > -1) {
            s0 = str.substring(Lpos + 1, Rpos);
            s2 = '';
            s1 = s0.split(' ');
            while (s1.length > 0) {
                s3 = s1.pop();

                if (s3 in this.variables) {
                    switch (typeof(this.variables[s3])) {
                        case "function":
                            s2 = this.variables[s3](s2);
                            break;

                        case "object":
                            s4 = this.variables[s3];
                            for (var k in s4) {
                                s4[k] = this.evaluate(s4[k]);
                            }
                            s2 = s4;
                            break;

                        default:
                            s2 = this.variables[s3];
                    }
                } else {
                    s2 = s3;
                }
            }
            str = str.substring(0, Lpos) + s2 + str.substring(Rpos + 1);
            Lpos = str.indexOf(L);
            Rpos = str.indexOf(R, Lpos + 1);
        }

        return str;
    };

    this.setConnectTimeout = function(seconds) {
        this.connectTimeout = seconds;
        return this;
    };

    this.setMaxTime = function(seconds) {
        this.maxTime = seconds;
        return this;
    };

    this.setMaxFileSize = function(bytes) {
        this.maxFileSize = bytes;
        return this;
    };

    this.setAllowedProtocols = function(protocols) {
        this.allowedProtocols = protocols;
        return this;
    };

    // Without a stateful proxy the request then goes out directly, whatever the .curlrc and
    // the http_proxy, https_proxy or all_proxy variables of the user say.
    this.setIsIsolated = function(flag) {
        this.isIsolated = flag;
        return this;
    };

    this.setIsUseTemplate = function(flag) {
        this.isUseTemplate = flag;
        return this;
    };

    this.setIsDebugging = function(flag) {
        this.isDebugging = flag;
        return this;
    };

    this.setCredential = function(cred) {
        this.credential = cred;
        return this;
    };

    this.setIsFollowRedirect = function(flag) {
        this.isFollowRedirect = flag;
        return this;
    };

    this.setSaveTo = function(filename) {
        this.saveTo = filename;
    };

    this.parseScripts = function() {
        var scripts = [];

        if (typeof this.responseBody !== "string")
            return scripts;

        var tagName = "script";
        var a = this.responseBody.indexOf('<' + tagName + ' ');
        var b = a < 0 ? -1 : this.responseBody.indexOf('</' + tagName + '>', a);

        while (a > -1 && b > -1) {
            var outerHTML = this.responseBody.substring(a, b + tagName.length + 3);
            var innerHTML = this.responseBody.substring(this.responseBody.indexOf('>', a), b);

            scripts.push({
                'outerHTML': outerHTML,
                'innerHTML': innerHTML
            });

            a = this.responseBody.indexOf('<' + tagName + ' ', b + tagName.length + 3);
            b = a < 0 ? -1 : this.responseBody.indexOf('</' + tagName + '>', a);
        }

        return scripts;
    };

    this.setIsLoggingCookie = function(flag) {
        this.isLoggingCookie = flag;
        return this;
    };

    this.getAllCookies = function() {
        var data = {};

        var rows = splitLn(this.storedCookie.read());
        for (var i = 0; i < rows.length; i++) {
            var cols = rows[i].split("\t");
            if (cols.length == 7) {
                data[cols[5]] = cols[6];
            }
        }

        return data;
    };

    this.getFrameURLs = function() {
        if (typeof this.responseBody !== "string") {
            return [];
        }

        var urls = [];
        var response = this.responseBody;
        var pos = response.indexOf('<iframe ');

        while (pos > -1) {
            var end = response.indexOf('</iframe>', pos);

            if (end < 0) {
                pos = response.indexOf('<iframe ', pos + 8);
                continue;
            }

            var a = response.indexOf('src="', pos);
            var b = response.indexOf('"', a + 5);
            if (a > 0 && b > 0) {
                urls.push(response.substring(a + 5, b));
            }

            pos = response.indexOf('<iframe ', pos + end);
        }

        return urls;
    };

    this.attachDebugger = function(_debugger) {
        this.setProxy({
            "enabled": true,
            "provider": _debugger.toLowerCase()
        });
        this.isVerifySSL = false;

        console.warn("The existing proxy settings have been reset.");

        return this;
    };

    this.setCharset = function(charset) {
        this.charset = charset;
        return this;
    };
    
    this.setIsUseDetectCharset = function(flag) {
        this.isUseDetectCharset = flag;
        return this;
    };

    this.detectCharset = function(content) {
        var charset = null;

        try {
            var s = "charset=";
            var pos = content.toLowerCase().indexOf(s);
            if (pos > -1) {
                var end = [
                    content.indexOf('"', pos + s.length),
                    content.indexOf('\'', pos + s.length),
                    content.indexOf(';', pos + s.length)
                ].reduce(function(a, x) {
                    if (a < 0 || x > 0 && x < a) a = x;
                    return a;
                }, -1);

                if (end > -1) {
                    var detectedCharset = content.substring(pos + s.length, end);
                    if (detectedCharset.length > 0 && detectedCharset.length < 16) {
                        charset = detectedCharset.toLowerCase();
                    }
                }
            }
        } catch (e) {
            charset = null;
        }

        return charset;
    };

    this.detectSSL = function() {
        return (this.debuggingText.indexOf("certificate") > -1);
    };

    this.detectSSLCompleted = function() {
        return this.detectSSL() && (this.debuggingText.indexOf("certificate problem") < 0);
    };

    this.setIsCompressedResponse = function(isCompressedResponse) {
        this.isCompressedResponse = isCompressedResponse;
        return this;
    };

    this.create();
};

function create(engine) {
    return new HTTPObject(engine);
}

function get(url, params, headers) {
    return create().setHeaders(headers).setParameters(params).setUseCache(false).get(url).responseBody;
}

function post(url, data, headers, params) {
    return create().setHeaders(headers).setRequestBody(data).setParameters(params).post(url).responseBody;
}

function patch(url, data, headers) {
    return create().setHeaders(headers).setParameters(data).patch(url).responseBody;
}

function put(url, data, headers) {
    return create().setHeaders(headers).setParameters(data).put(url).responseBody;
}

function _delete(url, params, headers) {
    return create().setHeaders(headers).setParameters(params).setUseCache(false)._delete(url).responseBody;
}

// Parses the URL of a proxy: [protocol://][username:password@]host[:port][/]
// Returns null when it is something else.
function parseURL(url) {
    var pattern = /^(?:([a-z][a-z0-9+.\-]*):\/\/)?(?:([^:@\/]+)(?::([^@\/]*))?@)?(\[[0-9a-f:.]+\]|[^:@\/\s\[\]]+)(?::(\d{1,5}))?\/?$/i;
    var matches = String(url).match(pattern);
    if (!matches) return null;

    var decode = function(s) {
        try {
            return decodeURIComponent(s);
        } catch (e) {
            return s;
        }
    };

    var protocol = (matches[1] || 'http').toLowerCase();
    var username = decode(matches[2] || '');
    var password = decode(matches[3] || '');
    var host = matches[4];
    var port = parseInt(matches[5] || (protocol == 'https' ? 443 : (protocol.indexOf('socks') == 0 ? 1080 : 80)), 10);
    var credential = null;

    if (username != '') {
        credential = {
            "username": username,
            "password": password
        };
    }

    return {
        "protocol": protocol,
        "host": host,
        "port": port,
        "credential": credential
    };
}

// The value of an option in a cURL config file
function quoteCurlValue(value) {
    return "\"" + String(value)
        .replace(/\\/g, "\\\\")
        .replace(/"/g, "\\\"")
        .replace(/\t/g, "\\t")
        .replace(/\n/g, "\\n")
        .replace(/\r/g, "\\r")
        .replace(/\x0B/g, "\\v") + "\"";
}

// cURL dumps one header block per response: proxy CONNECT, 1xx, redirects, then the last one
function getLastHeaderBlock(text) {
    var blocks = String(text).split(/\r?\n\r?\n/).filter(function(s) {
        return /^\s*HTTP\//.test(s);
    });
    return blocks.length > 0 ? blocks[blocks.length - 1].replace(/^\s+/, "") : "";
}

// Writes UTF-8 without BOM. FILE.writeFile() retries forever and does not report a failure.
function writeConfigFile(path, text) {
    var stream = CreateObject("ADODB.Stream"), binary = CreateObject("ADODB.Stream");
    stream.Type = PipeIPC.adTypeText;
    stream.Charset = FILE.CdoCharset.CdoUTF_8;
    stream.Open();
    try {
        stream.WriteText(text);
        stream.Position = 3;  // after the BOM
        binary.Type = PipeIPC.adTypeBinary;
        binary.Open();
        try {
            stream.CopyTo(binary);
            binary.SaveToFile(path, PipeIPC.adSaveCreateOverWrite);
        } finally {
            binary.Close();
        }
    } finally {
        stream.Close();
    }
}

function getFileSize(path) {
    return FILE.fileExists(path) ? CreateObject("Scripting.FileSystemObject").GetFile(path).Size : 0;
}

// Throws when the file cannot be read; readTextFromFile() of a pipe returns "" then.
function readTextFile(path, charset) {
    var stream = CreateObject("ADODB.Stream");
    stream.Type = PipeIPC.adTypeText;
    stream.Charset = charset;
    stream.Open();
    try {
        stream.LoadFromFile(path);
        return stream.ReadText();
    } finally {
        stream.Close();
    }
}

// Header lines to an object. A repeated header, in any case, is joined with ", ", but
// Set-Cookie with a line feed, because a cookie can contain a comma.
function parseHeaders(text) {
    var names = {};  // "$" + the name in lower case: the name as it came first
    return String(text == null ? "" : text).split(/[\r\n]+/).reduce(function(acc, line) {
        var pos = line.indexOf(":");
        if (pos > 0) {
            var key = line.substring(0, pos).trim();
            var value = line.substring(pos + 1).trim();
            var id = "$" + key.toLowerCase();
            if (id in names) {
                acc[names[id]] += (id === "$set-cookie" ? "\n" : ", ") + value;
            } else {
                names[id] = key;
                acc[key] = value;
            }
        }
        return acc;
    }, {});
}

// ADODB.Stream fails on an unknown name, so a name that came from a response is checked
function isKnownCharset(charset) {
    if (charset == null) return false;
    for (var k in FILE.CdoCharset) {
        if (FILE.CdoCharset[k] === charset) return true;
    }
    return /^(windows-125[0-8]|windows-874|ks_c_5601-1987|shift_jis|gbk|gb18030)$/.test(charset);
}

// A file in the WelsonJS folder. The current directory is not searched: an MCP client
// starts app.js from a directory of its own, and a curl.exe there must not be run.
function resolveAppPath(path) {
    return SYS.getCurrentScriptDirectory() + "\\" + path;
}

// The newest <directory>\curl-<version>...\bin\curl.exe, or null
function findVersionedCurl(directory) {
    var found = null;
    try {
        if (!FILE.folderExists(directory)) return null;

        var folders = new Enumerator(CreateObject("Scripting.FileSystemObject").GetFolder(directory).SubFolders);
        for (; !folders.atEnd(); folders.moveNext()) {
            var name = String(folders.item().Name);
            var matches = name.match(/^curl-(\d+)\.(\d+)\.(\d+)(?:_(\d+))?/);
            var path = directory + "\\" + name + "\\bin\\curl.exe";
            if (!matches || !FILE.fileExists(path)) continue;

            var version = [matches[1], matches[2], matches[3], matches[4] || 0];
            for (var i = 0; i < 4; i++) {
                var diff = Number(version[i]) - (found == null ? -1 : Number(found.version[i]));
                if (diff != 0) {
                    if (diff > 0) found = {"version": version, "path": path};
                    break;
                }
            }
        }
    } catch (e) {
        console.warn("Could not look for cURL in", directory, e.message);
    }
    return found == null ? null : found.path;
}

// The cURL to use: the one that the setup downloads (component curl), one in bin\,
// then the one of Windows 10 and later. null when there is none.
function findCurlPath(curlVersion) {
    var appDataPath = SYS.getAppDataDir() + "\\curl";
    var arch = String(SYS.getArch()).toLowerCase();
    var isArm = arch.indexOf("arm") > -1;
    var archPath = "bin\\" + (isArm ? "arm64" : (arch.indexOf("64") > -1 ? "x64" : "x86"));
    var suffix = isArm ? "-win64a-mingw" : (arch.indexOf("64") > -1 ? "-win64-mingw" : "-win32-mingw");

    var paths = [
        appDataPath + "\\bin\\curl.exe",
        appDataPath + "\\curl.exe",
        findVersionedCurl(appDataPath),
        resolveAppPath(archPath + "\\curl-" + curlVersion + suffix + "\\bin\\curl.exe"),
        findVersionedCurl(resolveAppPath(archPath)),
        resolveAppPath("bin\\x86\\curl.exe"),
        SYS.getEnvString("WINDIR") + "\\System32\\curl.exe"
    ];
    for (var i = 0; i < paths.length; i++) {
        if (paths[i] != null && FILE.fileExists(paths[i])) return paths[i];
    }
    return null;
}

// A proxy of data/available_proxies.json by name. Some names have more than one type;
// without a type, a stateful one is preferred.
function findProxy(provider, type) {
    var matches = AVAILABLE_PROXIES.filter(function(x) {
        return x.type != "file"
            && String(x.provider).toLowerCase() === String(provider).toLowerCase()
            && (!type || x.type == type);
    });
    for (var i = 0; i < matches.length; i++) {
        if (matches[i].type == "stateful") return matches[i];
    }
    return matches.length > 0 ? matches[0] : null;
}

function getAvailableProxies() {
    return AVAILABLE_PROXIES.filter(function(x) {
        return x.type != "file";
    });
}

// Check an available proxies
AVAILABLE_PROXIES.forEach(function(proxy) {
    if (proxy.type == "file") {
        var path = resolveAppPath(proxy.url);
        if (FILE.fileExists(path)) {
            try {
                var fileContents = FILE.readFile(path, FILE.CdoCharset.CdoUTF_8);
                var data = JSON.parse(fileContents);
                data.forEach(function(x) {
                    AVAILABLE_PROXIES.push(x);
                });
            } catch (e) {
                console.warn(proxy.url, "is not a valid file");
            }
        } else {
            console.warn(proxy.url, "does not exists");
        }
    }
});

exports.create = create;
exports.get = get;
exports.post = post;
exports.patch = patch;
exports.put = put;
exports._delete = _delete;

exports.parseURL = parseURL;
exports.parseHeaders = parseHeaders;
exports.findProxy = findProxy;
exports.findCurlPath = findCurlPath;
exports.getAvailableProxies = getAvailableProxies;
exports.DEFAULT_USER_AGENT = DEFAULT_USER_AGENT;
exports.defaultUserAgent = DEFAULT_USER_AGENT;    // compatible

exports.VERSIONINFO = "WelsonJS HTTP client (http.js) version 0.7.51";
exports.AUTHOR = "gnh1201@catswords.re.kr";
exports.global = global;
exports.require = global.require;
