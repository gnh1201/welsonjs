/*
 * WelsonJS Remote - host (Windows Script Host / JScript / ES3)
 *
 * Run:  cscript //nologo host.wsf
 *
 * Uses only components shipped with Windows:
 *   cscript.exe, WScript.Shell, Scripting.FileSystemObject,
 *   MSXML2.ServerXMLHTTP.6.0, powershell.exe (agent.ps1)
 *
 * Keep this file ASCII-only: WSH reads .js files in the system ANSI code page.
 */
var RemoteHost = (function () {
    var shell = new ActiveXObject("WScript.Shell");
    var fso = new ActiveXObject("Scripting.FileSystemObject");
    var cfg = RC_CONFIG;
    var agent = null;

    // Same whitelist the relay produces; anything else is dropped.
    var COMMAND_RE = /^(M [0-9.]+ [0-9.]+|[DU] [LRM] [0-9.]+ [0-9.]+|W -?[0-9]{1,4} [0-9.]+ [0-9.]+|K[DU] [0-9]{1,3})$/;

    function pad(n) {
        return (n < 10 ? "0" : "") + n;
    }

    function log(msg) {
        var d = new Date();
        WScript.StdOut.WriteLine("[" + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" +
            pad(d.getSeconds()) + "] " + msg);
    }

    function errText(e) {
        if (e && e.message) {
            return e.message;
        }
        return String(e);
    }

    function trim(s) {
        return String(s).replace(/^\s+|\s+$/g, "");
    }

    // WScript.StdOut and Exec pipes need the console host.
    function ensureConsoleHost() {
        var engine = fso.GetFileName(WScript.FullName).toLowerCase();
        if (engine !== "cscript.exe") {
            shell.Run("cscript.exe //nologo \"" + WScript.ScriptFullName + "\"", 1, false);
            WScript.Quit(0);
        }
    }

    function validateConfig() {
        cfg.serverUrl = trim(cfg.serverUrl).replace(/\/+$/, "");
        if (!/^https?:\/\/[^\s\/]+/i.test(cfg.serverUrl)) {
            throw new Error("config: serverUrl is invalid");
        }
        if (!/^[A-Za-z0-9_\-]{3,64}$/.test(cfg.sessionId)) {
            throw new Error("config: sessionId must be 3-64 chars of A-Z a-z 0-9 _ -");
        }
        if (typeof cfg.sessionKey !== "string" || !/^[\x21-\x7e]{8,256}$/.test(cfg.sessionKey)) {
            throw new Error("config: sessionKey must be 8-256 printable ASCII chars (no spaces)");
        }
        if (cfg.sessionKey === "CHANGE-ME-to-a-long-random-key") {
            throw new Error("config: change sessionKey in config.js before running");
        }
    }

    function stopAgent() {
        if (agent === null) {
            return;
        }
        try {
            if (agent.Status === 0) {
                agent.StdIn.WriteLine("QUIT");
            }
        } catch (e) {
        }
        try {
            WScript.Sleep(300);
            if (agent.Status === 0) {
                agent.Terminate();
            }
        } catch (e2) {
        }
        agent = null;
    }

    function startAgent() {
        var dir, ps1, cmd, first = "", err = "";
        stopAgent();
        dir = fso.GetParentFolderName(WScript.ScriptFullName);
        ps1 = fso.BuildPath(dir, "agent.ps1");
        if (!fso.FileExists(ps1)) {
            throw new Error("agent.ps1 not found: " + ps1);
        }
        cmd = "powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"" + ps1 + "\"";
        agent = shell.Exec(cmd);
        try {
            first = agent.StdOut.ReadLine();
        } catch (e) {
            first = "";
        }
        if (first !== "READY") {
            try {
                err = agent.StdErr.ReadAll();
            } catch (e2) {
            }
            stopAgent();
            throw new Error("agent failed to start: " + first + " " + err);
        }
        log("agent started (pid " + agent.ProcessID + ")");
        call("SCREEN " + (cfg.screen === "all" ? "all" : "primary"));
    }

    // Send one line to the agent and read one reply line.
    function call(line) {
        if (agent === null || agent.Status !== 0) {
            startAgent();
        }
        agent.StdIn.WriteLine(line);
        return agent.StdOut.ReadLine();
    }

    function request(method, path, body) {
        var x = new ActiveXObject("MSXML2.ServerXMLHTTP.6.0");
        var t = cfg.requestTimeoutMs;
        var url = cfg.serverUrl + path + (path.indexOf("?") < 0 ? "?" : "&") +
            "sid=" + encodeURIComponent(cfg.sessionId);
        x.setTimeouts(t, t, t, t);
        x.open(method, url, false);
        x.setRequestHeader("X-RC-Key", cfg.sessionKey);
        x.setRequestHeader("Cache-Control", "no-cache");
        if (cfg.registerToken) {
            x.setRequestHeader("X-RC-Register", cfg.registerToken);
        }
        if (body !== null) {
            x.setRequestHeader("Content-Type", "text/plain");
            x.send(body);
        } else {
            x.send();
        }
        return { status: x.status, text: x.responseText };
    }

    function runCommands(text) {
        var lines, i, line, reply, count = 0;
        if (!text) {
            return 0;
        }
        lines = text.split("\n");
        for (i = 0; i < lines.length; i++) {
            line = trim(lines[i]);
            if (line === "") {
                continue;
            }
            if (!COMMAND_RE.test(line)) {
                log("rejected command: " + line.substring(0, 40));
                continue;
            }
            reply = call(line);
            if (reply !== "OK") {
                log("agent: " + reply);
            }
            count++;
        }
        return count;
    }

    function handleResponse(res) {
        if (res.status === 200) {
            runCommands(res.text);
            return;
        }
        if (res.status === 403 || res.status === 429) {
            log("relay rejected credentials (HTTP " + res.status + "): " + res.text);
            WScript.Sleep(10000);
            return;
        }
        log("relay returned HTTP " + res.status + ": " + String(res.text).substring(0, 200));
        WScript.Sleep(1000);
    }

    function run() {
        var now, frame, lastFrame = "", lastFrameAt = 0, lastSentAt = 0;
        var failures = 0, lastCaptureError = "";

        ensureConsoleHost();
        validateConfig();
        log("WelsonJS Remote host starting");
        log("relay=" + cfg.serverUrl + " session=" + cfg.sessionId + " screen=" + cfg.screen);
        startAgent();

        while (true) {
            try {
                now = new Date().getTime();
                if (now - lastFrameAt >= cfg.frameIntervalMs) {
                    lastFrameAt = now;
                    frame = call("CAP " + cfg.maxWidth + " " + cfg.jpegQuality);
                    if (frame.indexOf("FRAME ") === 0) {
                        if (lastCaptureError !== "") {
                            log("capture resumed");
                            lastCaptureError = "";
                        }
                        if (frame !== lastFrame || now - lastSentAt >= cfg.keyframeIntervalMs) {
                            handleResponse(request("POST", "/api/host/frame", frame));
                            lastFrame = frame;
                            lastSentAt = now;
                        } else {
                            handleResponse(request("GET", "/api/host/poll", null));
                        }
                    } else {
                        // e.g. locked workstation / secure desktop: CopyFromScreen fails
                        if (frame !== lastCaptureError) {
                            log("capture failed: " + frame.substring(0, 200));
                            lastCaptureError = frame;
                        }
                        handleResponse(request("GET", "/api/host/poll", null));
                    }
                } else {
                    handleResponse(request("GET", "/api/host/poll", null));
                }
                if (failures > 0) {
                    log("connection restored");
                    failures = 0;
                }
            } catch (e) {
                failures++;
                if (failures === 1 || failures % 30 === 0) {
                    log("error (" + failures + "): " + errText(e));
                }
                WScript.Sleep(Math.min(5000, 500 * failures));
            }
            WScript.Sleep(cfg.pollIntervalMs);
        }
    }

    return {
        run: run,
        stop: stopAgent,
        log: log,
        errText: errText
    };
})();

try {
    RemoteHost.run();
} catch (fatal) {
    RemoteHost.log("fatal: " + RemoteHost.errText(fatal));
    RemoteHost.stop();
    WScript.Quit(1);
}
