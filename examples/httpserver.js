// httpserver.js (example)
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// A small HTTP/1.1 server on lib/httpserver.js.
//   cscript app.js examples/httpserver [port] [host] [static folder]
// Defaults: port 8080, host 127.0.0.1 (this machine only), no static folder.
// Needs MSWinsock (MSWINSCK.OCX) and WelsonJS.ManagedObject; see lib/httpserver.js.
// Try:
//   curl http://127.0.0.1:8080/
//   curl http://127.0.0.1:8080/hello/world
//   curl --data-binary @file.bin http://127.0.0.1:8080/echo -o copy.bin
//   curl http://127.0.0.1:8080/shutdown
var HTTPServer = require("lib/httpserver");

function main(args) {
    var port = parseInt(args[0] || "8080", 10);
    var host = args[1] || "127.0.0.1";
    var root = args[2] || null;

    var server = HTTPServer.createServer({ verbose: true });

    server.get("/", function(req, res) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end("<h1>WelsonJS HTTP server</h1><p>Try /hello/name, POST /echo, /time"
            + (root ? ", /static/" : "") + " or /shutdown.</p>");
    });

    server.get("/hello/:name", function(req, res) {
        res.json({ hello: req.params.name, query: req.query });
    });

    server.get("/time", function(req, res) {
        return new Date().toString();
    });

    server.post("/echo", function(req, res) {
        res.setHeader("Content-Type", req.header("content-type") || "application/octet-stream");
        res.end(HTTPServer.Bytes(req.body));   // the request body, byte for byte
    });

    server.get("/shutdown", function(req, res) {
        if (req.remoteAddress !== "127.0.0.1") {
            throw new HTTPServer.HttpError(403, "Only from this machine");
        }
        server.close();
        return "Bye\n";
    });

    if (root) {
        server.serveStatic("/static", root);
    }

    server.addEventListener("listening", function(e) {
        console.log("Listening on http://" + e.host + ":" + e.port + "/ (GET /shutdown to stop)");
    });
    server.addEventListener("error", function(e) {
        var msg = e.message || (e.error && (e.error.message || e.error.description)) || e.description || "";
        console.error("HTTP server error: " + msg);
    });
    server.addEventListener("close", function() {
        console.log("Stopped");
    });

    server.listen(port, host);
    server.run();
}

exports.main = main;
