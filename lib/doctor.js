// doctor.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Read-only runtime diagnostics for bug reports.
//
// diagnose(options) inspects the Windows Script Host runtime, the operating
// system and the COM components WelsonJS relies on, and returns a plain object
// with one entry per check. Every check only reads information: nothing is
// written to the registry, the file system or the system configuration.
// Every check runs inside try/catch, so a missing component, a broken COM
// registration or low privileges is reported as a status instead of a crash.
//
// The output is meant to be pasted into a bug report. It never includes API
// keys, tokens, credentials, environment dumps, user names or user paths.
//
// Statuses: "ok", "warn" (works, but worth attention), "missing" (not
// installed or not found), "error" (the check itself failed unexpectedly).
//
// Options:
//   skipLauncher     {boolean} Do not probe WelsonJS.Launcher (default: false)
//   launcherUrl      {string}  Launcher URL (default: "http://localhost:3000/")
//   launcherTimeout  {number}  Timeout in milliseconds of each step of the probe
//                              (resolve, connect, send, receive; default: 1000)
//
// Only the WelsonJS.Launcher probe uses the network, and only to the local
// launcher URL above: it follows no redirect and never sends Windows
// credentials. Directories in PATH on a network share (\\server\share, or a
// mapped network drive) are not checked, so the PATH checks do not connect to other hosts.
//
// Usage: cscript app.js examples/doctor [--json] [--skip-launcher]
//

var STATUS_OK = "ok";
var STATUS_WARN = "warn";
var STATUS_MISSING = "missing";
var STATUS_ERROR = "error";

function _trim(s) {
    return String(s).replace(/^\s+|\s+$/g, "");
}

function _errorMessage(e) {
    if (e && typeof e === "object") {
        if (typeof e.message === "string" && e.message !== "") {
            return e.message;
        }
        if (typeof e.number === "number") {
            return "COM error 0x" + ((e.number < 0 ? e.number + 0x100000000 : e.number).toString(16));
        }
    }
    return String(e);
}

// Creates a COM object directly, without the logging done by CreateObject().
// Returns null if the component cannot be created.
function _createObject(progId) {
    if (typeof progId !== "string" || progId === "") {
        return null;
    }
    try {
        if (typeof WScript !== "undefined" && typeof WScript.CreateObject !== "undefined") {
            return WScript.CreateObject(progId);
        }
        if (typeof ActiveXObject !== "undefined") {
            return new ActiveXObject(progId);
        }
    } catch (e) {}
    return null;
}

function _getShell() {
    if (!_getShell.cache) {
        _getShell.cache = _createObject("WScript.Shell");
    }
    return _getShell.cache;
}

function _getFSO() {
    if (!_getFSO.cache) {
        _getFSO.cache = _createObject("Scripting.FileSystemObject");
    }
    return _getFSO.cache;
}

function _regRead(key) {
    var shell = _getShell();
    if (!shell) return null;
    try {
        return shell.RegRead(key);
    } catch (e) {
        return null;
    }
}

function _env(name, scope) {
    var shell = _getShell();
    if (!shell) return "";
    try {
        return String(shell.Environment(scope || "Process").Item(name) || "");
    } catch (e) {
        return "";
    }
}

function _wmiFirst(query) {
    var service = null;
    try {
        service = GetObject("winmgmts:{impersonationLevel=impersonate}!\\\\.\\root\\cimv2");
    } catch (e) {
        return null;
    }
    if (!service) return null;
    var items = service.ExecQuery(query);
    var e = new Enumerator(items);
    return e.atEnd() ? null : e.item();
}

function _createCheck(id, category, name) {
    return {
        id: id,
        category: category,
        name: name,
        status: STATUS_ERROR,
        detail: ""
    };
}

// Runs one check. fn(check) sets check.status and check.detail; an exception
// thrown by fn becomes an "error" status with its message.
function _run(checks, id, category, name, fn) {
    var check = _createCheck(id, category, name);
    try {
        fn(check);
    } catch (e) {
        check.status = STATUS_ERROR;
        check.detail = _errorMessage(e);
    }
    checks.push(check);
    return check;
}

// package.json in the working directory, or else in the folder of the running
// script (app.js), so the version is found when cscript runs from elsewhere.
function _findPackageJson(fso) {
    if (fso.FileExists("package.json")) return "package.json";
    try {
        if (typeof WScript !== "undefined") {
            var path = fso.BuildPath(fso.GetParentFolderName(String(WScript.ScriptFullName)), "package.json");
            if (fso.FileExists(path)) return path;
        }
    } catch (e) {}
    return "";
}

function _getWelsonJSVersion() {
    var fso = _getFSO();
    if (!fso) return "";
    var stream = null;
    try {
        var path = _findPackageJson(fso);
        if (path === "") return "";
        stream = fso.OpenTextFile(path, 1, false);
        var text = stream.ReadAll();
        var m = /"version"\s*:\s*"([^"]+)"/.exec(text);
        return m ? m[1] : "";
    } catch (e) {
        return "";
    } finally {
        if (stream) {
            try { stream.Close(); } catch (e) {}
        }
    }
}

function _checkRuntime(checks) {
    _run(checks, "runtime.welsonjs", "Runtime", "WelsonJS version", function(c) {
        var version = _getWelsonJSVersion();
        if (version !== "") {
            c.status = STATUS_OK;
            c.detail = version;
        } else {
            c.status = STATUS_WARN;
            c.detail = "package.json not found in the working directory or next to the script";
        }
    });

    _run(checks, "runtime.host", "Runtime", "Script host", function(c) {
        if (typeof WScript !== "undefined") {
            var name = String(WScript.FullName);
            name = name.substring(Math.max(name.lastIndexOf("\\"), name.lastIndexOf("/")) + 1).toLowerCase();
            c.status = (name === "cscript.exe" || name === "wscript.exe") ? STATUS_OK : STATUS_WARN;
            c.detail = name + " (Windows Script Host " + WScript.Version + ")";
        } else if (typeof window !== "undefined") {
            c.status = STATUS_OK;
            c.detail = "HTML application (mshta.exe)";
        } else {
            c.status = STATUS_WARN;
            c.detail = "Unknown host";
        }
    });

    _run(checks, "runtime.jscript", "Runtime", "JScript engine", function(c) {
        if (typeof ScriptEngine === "function") {
            c.status = STATUS_OK;
            c.detail = ScriptEngine() + " " + ScriptEngineMajorVersion() + "." +
                ScriptEngineMinorVersion() + "." + ScriptEngineBuildVersion();
        } else {
            c.status = STATUS_WARN;
            c.detail = "ScriptEngine() is not available";
        }
    });

    _run(checks, "runtime.arch", "Runtime", "Process architecture", function(c) {
        var arch = _env("PROCESSOR_ARCHITECTURE");
        var wow64 = _env("PROCESSOR_ARCHITEW6432");
        if (arch === "") {
            c.status = STATUS_WARN;
            c.detail = "PROCESSOR_ARCHITECTURE is not set";
            return;
        }
        c.status = STATUS_OK;
        c.detail = arch + (wow64 !== "" ? " (32-bit process on " + wow64 + " Windows, WOW64)" : "");
    });

    _run(checks, "runtime.elevated", "Runtime", "Administrator privileges", function(c) {
        // Same read-only test as lib/system.js isElevated()
        var shell = _getShell();
        if (!shell) {
            c.status = STATUS_ERROR;
            c.detail = "WScript.Shell is not available";
            return;
        }
        // Only "access denied" means "not elevated"; another failure does not
        // establish either result.
        try {
            shell.RegRead("HKEY_USERS\\s-1-5-19\\");
            c.status = STATUS_OK;
            c.detail = "elevated";
        } catch (e) {
            if (e && e.number === -2147024891) { // 0x80070005 E_ACCESSDENIED
                c.status = STATUS_OK;
                c.detail = "not elevated (some modules need administrator privileges)";
            } else {
                c.status = STATUS_WARN;
                c.detail = "could not determine: " + _errorMessage(e);
            }
        }
    });
}

function _checkWindows(checks) {
    _run(checks, "windows.os", "Windows", "OS version", function(c) {
        var caption = "", version = "", build = "", arch = "";
        try {
            var os = _wmiFirst("SELECT Caption, Version, BuildNumber, OSArchitecture FROM Win32_OperatingSystem");
            if (os) {
                caption = _trim(os.Caption || "");
                version = String(os.Version || "");
                build = String(os.BuildNumber || "");
                try { arch = String(os.OSArchitecture || ""); } catch (e) {} // not available before Vista
            }
        } catch (e) {}

        if (caption === "") {
            // Fallback when WMI is unavailable: read-only registry lookup
            var key = "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\";
            caption = String(_regRead(key + "ProductName") || "");
            build = String(_regRead(key + "CurrentBuildNumber") || _regRead(key + "CurrentBuild") || "");
            var ubr = _regRead(key + "UBR");
            if (ubr !== null && build !== "") build += "." + ubr;
            // CurrentVersion stays 6.3 on Windows 10 and 11; prefer the
            // major and minor version numbers when they exist.
            var major = _regRead(key + "CurrentMajorVersionNumber");
            var minor = _regRead(key + "CurrentMinorVersionNumber");
            version = (major !== null && minor !== null) ? (major + "." + minor) :
                String(_regRead(key + "CurrentVersion") || "");
        }
        if (arch === "") {
            arch = (_env("PROCESSOR_ARCHITEW6432") || _env("PROCESSOR_ARCHITECTURE"));
        }

        if (caption === "" && build === "") {
            c.status = STATUS_ERROR;
            c.detail = "Could not read the OS version from WMI or the registry";
            return;
        }
        c.status = STATUS_OK;
        c.detail = caption + (version !== "" ? ", version " + version : "") +
            (build !== "" ? ", build " + build : "") + (arch !== "" ? ", " + arch : "");
    });

    _run(checks, "windows.codepage", "Windows", "Code page and locale", function(c) {
        var key = "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage\\";
        var acp = _regRead(key + "ACP");
        var oemcp = _regRead(key + "OEMCP");
        var locale = _regRead("HKCU\\Control Panel\\International\\LocaleName");
        var parts = [];
        if (acp !== null) parts.push("ANSI " + acp);
        if (oemcp !== null) parts.push("OEM " + oemcp);
        if (locale !== null) parts.push("locale " + locale);
        if (parts.length === 0) {
            c.status = STATUS_WARN;
            c.detail = "Could not read the code page or locale";
            return;
        }
        c.status = STATUS_OK;
        c.detail = parts.join(", ");
    });
}

function _checkComponent(checks, id, category, progIds, missingStatus, note) {
    return _run(checks, id, category, progIds.join(" / "), function(c) {
        for (var i = 0; i < progIds.length; i++) {
            var obj = _createObject(progIds[i]);
            if (obj !== null && typeof obj !== "undefined") {
                obj = null;
                c.status = STATUS_OK;
                c.detail = progIds[i] + " is available";
                return;
            }
        }
        c.status = missingStatus;
        c.detail = "Could not create " + progIds.join(" or ") + (note ? " (" + note + ")" : "");
    });
}

function _checkCOM(checks) {
    _checkComponent(checks, "com.wshell", "Core COM", ["WScript.Shell"], STATUS_MISSING);
    _checkComponent(checks, "com.fso", "Core COM", ["Scripting.FileSystemObject"], STATUS_MISSING);
    _checkComponent(checks, "com.adodb", "Core COM", ["ADODB.Stream"], STATUS_MISSING);
    _checkComponent(checks, "com.htmlfile", "Core COM", ["htmlfile"], STATUS_MISSING);

    _run(checks, "com.http", "Core COM", "MSXML2.XMLHTTP / WinHttp.WinHttpRequest.5.1", function(c) {
        var names = ["MSXML2.XMLHTTP", "WinHttp.WinHttpRequest.5.1"];
        var found = [];
        for (var i = 0; i < names.length; i++) {
            if (_createObject(names[i]) !== null) found.push(names[i]);
        }
        if (found.length === names.length) {
            c.status = STATUS_OK;
            c.detail = "both are available";
        } else if (found.length > 0) {
            c.status = STATUS_WARN;
            c.detail = "only " + found.join(", ") + " is available";
        } else {
            c.status = STATUS_MISSING;
            c.detail = "no HTTP client COM component is available";
        }
    });

    _run(checks, "com.wmi", "Core COM", "WMI (winmgmts:)", function(c) {
        var os = _wmiFirst("SELECT BuildNumber FROM Win32_OperatingSystem");
        if (os) {
            c.status = STATUS_OK;
            c.detail = "root\\cimv2 query succeeded";
        } else {
            c.status = STATUS_MISSING;
            c.detail = "Could not connect to WMI";
        }
    });
}

function _checkLauncher(checks, options) {
    _run(checks, "optional.launcher", "Optional", "WelsonJS.Launcher (HTTP)", function(c) {
        if (options.skipLauncher) {
            c.status = STATUS_WARN;
            c.detail = "skipped";
            return;
        }
        var url = "http://localhost:3000/";
        var m = (typeof options.launcherUrl === "string") ?
            /^(http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)([\/?].*)?$/i.exec(options.launcherUrl) : null;
        if (m) url = m[1] + (!m[4] ? "/" : (m[4].charAt(0) === "?" ? "/" + m[4] : m[4]));
        // the report names only the origin: a path or query may hold something private
        var origin = /^http:\/\/[^\/]+/i.exec(url)[0];
        var timeout = (typeof options.launcherTimeout === "number" && options.launcherTimeout > 0)
            ? options.launcherTimeout : 1000;
        var req = _createObject("WinHttp.WinHttpRequest.5.1");
        if (req === null) {
            c.status = STATUS_WARN;
            c.detail = "not checked: WinHttp.WinHttpRequest.5.1 is not available";
            return;
        }
        try {
            req.SetTimeouts(timeout, timeout, timeout, timeout);
            req.Open("GET", url, false);
        } catch (e) {
            c.status = STATUS_ERROR;
            c.detail = "could not prepare the request: " + _errorMessage(e);
            return;
        }
        try {
            req.SetAutoLogonPolicy(2);  // AutoLogonPolicy_Never: no Windows credentials
            // WinHttpRequestOption_EnableRedirects (6) = false. Setting a COM property with an
            // argument is JScript-only syntax, so it is compiled at run time to keep this file ES3.
            (new Function("r", "r.Option(6) = false;"))(req);
        } catch (e) {
            // without these settings the probe is not sent
            c.status = STATUS_WARN;
            c.detail = "not checked: could not turn off redirects or automatic logon (" + _errorMessage(e) + ")";
            return;
        }
        try {
            req.Send();
        } catch (e) {
            c.status = STATUS_MISSING;
            c.detail = "not responding at " + origin + " (not running, or blocked)";
            return;
        }
        // This shows that an HTTP service answers there, not that it is the launcher.
        var status = Number(req.Status);
        c.status = (status >= 200 && status < 300) ? STATUS_OK : STATUS_WARN;
        c.detail = "an HTTP service answers at " + origin + " (HTTP " + status + ")";
    });
}

function _checkOptional(checks, options) {
    _run(checks, "optional.managedobject", "Optional", "WelsonJS.ManagedObject", function(c) {
        var managed = (typeof CreateObject !== "undefined" && CreateObject.managed) ? CreateObject.managed : _createObject("WelsonJS.ManagedObject");
        if (managed) {
            c.status = STATUS_OK;
            c.detail = "registered";
            return;
        }
        if (_createObject("WelsonJS.Toolkit") !== null) {
            c.status = STATUS_WARN;
            c.detail = "only the deprecated WelsonJS.Toolkit is registered; migrate to WelsonJS.ManagedObject";
            return;
        }
        c.status = STATUS_MISSING;
        c.detail = "not registered (optional; needed by lib/managedobject.js)";
    });

    _checkLauncher(checks, options);

    var tools = ["curl", "python", "adb"];
    for (var i = 0; i < tools.length; i++) {
        (function(tool) {
            _run(checks, "optional.path." + tool, "Optional", tool + " in PATH", function(c) {
                _findInPath.skipped = 0;
                var found = _findInPath(tool);
                c.status = found ? STATUS_OK : STATUS_MISSING;
                c.detail = found ? "found as " + found : "not found in PATH" +
                    (_findInPath.skipped > 0 ? " (network paths in PATH were not checked)" : "");
            });
        })(tools[i]);
    }
}

// True for a path on a mapped network drive (DriveType 3); reading the drive
// type does not open the share.
function _isNetworkDrive(fso, dir) {
    try {
        var name = fso.GetDriveName(dir);
        return name !== "" && fso.DriveExists(name) && fso.GetDrive(name).DriveType === 3;
    } catch (e) {
        return false;
    }
}

// Returns the file name (never the directory, which may contain the user
// name) of the first match in PATH, or "" if none.
function _findInPath(name) {
    var fso = _getFSO();
    if (!fso) throw new Error("Scripting.FileSystemObject is not available");
    var dirs = _env("PATH").split(";");
    var skipped = 0;
    var exts = (_env("PATHEXT") || ".COM;.EXE;.BAT;.CMD").split(";");
    for (var i = 0; i < dirs.length; i++) {
        var dir = _trim(dirs[i]).replace(/^"|"$/g, "");
        if (dir === "") continue;
        if (dir.indexOf("%") > -1) {
            try { dir = _getShell().ExpandEnvironmentStrings(dir); } catch (e) {}
        }
        // a network share (\\server\share, \\?\UNC\..., a mapped drive) would make Windows connect to that host
        if (/^[\\\/]{2}/.test(dir) || _isNetworkDrive(fso, dir)) {
            skipped++;
            continue;
        }
        for (var j = 0; j < exts.length; j++) {
            var ext = _trim(exts[j]).toLowerCase();
            if (ext === "") continue;
            try {
                if (fso.FileExists(fso.BuildPath(dir, name + ext))) {
                    return name + ext;
                }
            } catch (e) {}
        }
    }
    _findInPath.skipped = skipped;
    return "";
}

function diagnose(options) {
    options = (options && typeof options === "object") ? options : {};
    var checks = [];
    var sections = [_checkRuntime, _checkWindows, _checkCOM, _checkOptional];

    for (var i = 0; i < sections.length; i++) {
        try {
            sections[i](checks, options);
        } catch (e) {
            var c = _createCheck("doctor.section" + i, "Doctor", "Diagnostics");
            c.detail = _errorMessage(e);
            checks.push(c);
        }
    }

    var summary = { ok: 0, warn: 0, missing: 0, error: 0 };
    var version = "";
    for (var k = 0; k < checks.length; k++) {
        if (checks[k].status in summary) summary[checks[k].status]++;
        if (checks[k].id === "runtime.welsonjs" && checks[k].status === STATUS_OK) version = checks[k].detail;
    }

    return {
        tool: "WelsonJS doctor",
        version: version,
        createdAt: _isoDate(new Date()),
        summary: summary,
        checks: checks
    };
}

function _pad2(n) {
    return (n < 10 ? "0" : "") + n;
}

function _isoDate(d) {
    return d.getUTCFullYear() + "-" + _pad2(d.getUTCMonth() + 1) + "-" + _pad2(d.getUTCDate()) +
        "T" + _pad2(d.getUTCHours()) + ":" + _pad2(d.getUTCMinutes()) + ":" + _pad2(d.getUTCSeconds()) + "Z";
}

function formatText(result) {
    var lines = [];
    var labels = { ok: "[ OK ]", warn: "[WARN]", missing: "[MISS]", error: "[ERR ]" };
    var category = null;

    lines.push((result.tool || "WelsonJS doctor") + (result.version ? " - WelsonJS " + result.version : "") +
        (result.createdAt ? " - " + result.createdAt : ""));

    var checks = result.checks || [];
    for (var i = 0; i < checks.length; i++) {
        var c = checks[i];
        if (c.category !== category) {
            category = c.category;
            lines.push("");
            lines.push(category);
        }
        lines.push("  " + (labels[c.status] || "[ ?? ]") + " " + c.name + (c.detail ? ": " + c.detail : ""));
    }

    var s = result.summary || {};
    lines.push("");
    lines.push("Summary: " + (s.ok || 0) + " ok, " + (s.warn || 0) + " warn, " +
        (s.missing || 0) + " missing, " + (s.error || 0) + " error");
    return lines.join("\r\n");
}

function _quote(s) {
    return '"' + String(s).replace(/[\\"\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, function(ch) {
        switch (ch) {
            case '"': return '\\"';
            case "\\": return "\\\\";
            case "\n": return "\\n";
            case "\r": return "\\r";
            case "\t": return "\\t";
        }
        var hex = ch.charCodeAt(0).toString(16);
        return "\\u" + "0000".substring(hex.length) + hex;
    }) + '"';
}

// Minimal JSON serializer, so the output does not depend on a JSON polyfill.
function _stringify(value, indent) {
    var pad = indent || "";
    var next = pad + "  ";
    var i, parts;

    if (value === null || typeof value === "undefined") return "null";
    switch (typeof value) {
        case "string": return _quote(value);
        case "number": return isFinite(value) ? String(value) : "null";
        case "boolean": return value ? "true" : "false";
    }
    if (value instanceof Array) {
        if (value.length === 0) return "[]";
        parts = [];
        for (i = 0; i < value.length; i++) parts.push(next + _stringify(value[i], next));
        return "[\n" + parts.join(",\n") + "\n" + pad + "]";
    }
    parts = [];
    for (var key in value) {
        if (Object.prototype.hasOwnProperty.call(value, key) && typeof value[key] !== "function") {
            parts.push(next + _quote(key) + ": " + _stringify(value[key], next));
        }
    }
    return parts.length === 0 ? "{}" : "{\n" + parts.join(",\n") + "\n" + pad + "}";
}

function formatJSON(result) {
    return _stringify(result, "");
}

exports.diagnose = diagnose;
exports.formatText = formatText;
exports.formatJSON = formatJSON;
exports.STATUS_OK = STATUS_OK;
exports.STATUS_WARN = STATUS_WARN;
exports.STATUS_MISSING = STATUS_MISSING;
exports.STATUS_ERROR = STATUS_ERROR;

exports.VERSIONINFO = "Runtime diagnostics (doctor.js) version 0.1.0";
exports.AUTHOR = "gnh1201@catswords.re.kr";
exports.global = global;
exports.require = global.require;
