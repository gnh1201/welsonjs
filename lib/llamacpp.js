// llamacpp.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Client of the launcher's llama.cpp router (docs/llamacpp-launcher-api.md). The
// launcher runs one llama-server in router mode; every request names its model, which
// is the installer component (the folder under %APPDATA%\WelsonJS), for example
// "hy_mt2_1_8b_1_25bit". The router loads a model on demand and unloads the least
// recently used one when too many are loaded (hot swap).

var HTTP = require("lib/http");

function LlamaCpp() {
    this.model = "";
    this.launcherUrl = "http://localhost:3000/llamacpp";
    this.baseUrl = null;
    this.lastError = null;

    this.create = function() {
        return this;
    };

    this.setLauncherUrl = function(url) {
        if (!url) throw new Error("Launcher URL is required");
        url = String(url).replace(/\/$/, "");
        this.launcherUrl = /\/llamacpp$/i.test(url) ? url : url + "/llamacpp";
        this.baseUrl = null;
        return this;
    };

    // The model that requests name, for example "hy_mt2_1_8b_1_25bit".
    this.setModel = function(model) {
        this.model = String(model || "");
        return this;
    };

    this.getModel = function() {
        return this.model;
    };

    this._request = function(method, path, body) {
        var response = method === "get"
            ? HTTP.get(this.launcherUrl + path)
            : HTTP.create("MSXML")
                .setContentType("application/json")
                .setRequestBody(body || {})
                .open("post", this.launcherUrl + path)
                .send().responseBody;
        if (typeof response === "string") response = JSON.parse(response);
        if (!response || response.error) {
            // Launcher errors are {error: "..."}; llama-server errors are {error: {message}}.
            var error = response && response.error;
            this.lastError = !error ? "Launcher request failed: " + path
                : (typeof error === "string" ? error : (error.message || JSON.stringify(error)));
            throw new Error(this.lastError);
        }
        return response;
    };

    this._requireModel = function(model) {
        var name = String(model || this.model || "");
        if (!name) throw new Error("A model is required: call setModel() or pass the model name");
        return name;
    };

    // Starts the router (if needed) and returns its base URL.
    this.startServer = function() {
        var response = this._request("post", "/start", {});
        this.baseUrl = response.server && response.server.baseUrl;
        if (!this.baseUrl) throw new Error("The launcher returned no llama.cpp router address");
        return this.baseUrl;
    };

    // Stops the router and every loaded model.
    this.stopServer = function() {
        this._request("post", "/stop", {});
        this.baseUrl = null;
        return true;
    };

    // Loads a model (the given one, or setModel's) and waits until it is ready.
    this.loadModel = function(model) {
        var name = this._requireModel(model);
        var response = this._request("post", "/load", {"model": name});
        this.model = name;
        this.baseUrl = response.server && response.server.baseUrl || this.baseUrl;
        return response.model;
    };

    this.unloadModel = function(model) {
        return this._request("post", "/unload", {"model": this._requireModel(model)}).unloaded === true;
    };

    // Installed models and their state ({id, status: {value: "loaded" | "unloaded" | ...}, ...}).
    this.listModels = function() {
        return this._request("get", "/models").models || [];
    };

    // The models the launcher's editor offers as Local AI (LlamaCppModels setting), in
    // order: [{id, installed}, ...].
    this.getConfiguredModels = function() {
        return this._request("get", "/status").models || [];
    };

    // The router's base URL for direct OpenAI-compatible requests, which must
    // include "model" (for example the engine in lib/language-inference-engine).
    this.getBaseUrl = function() {
        if (!this.baseUrl) {
            var status = this._request("get", "/status");
            this.baseUrl = status.server && status.server.running ? status.server.baseUrl : null;
        }
        return this.baseUrl || this.startServer();
    };

    this.isRunning = function() {
        try {
            var status = this._request("get", "/status");
            return !!(status.server && status.server.running);
        } catch (e) {
            this.lastError = e.message;
            return false;
        }
    };

    // Chat completion through the launcher with the given messages
    // ([{role, content}, ...]). options: temperature, max_tokens, model, ...
    this.chat = function(messages, options) {
        var body = {};
        options = options || {};
        for (var key in options) {
            if (Object.prototype.hasOwnProperty.call(options, key)) body[key] = options[key];
        }
        body.model = this._requireModel(options.model);
        body.messages = messages;
        return this._request("post", "/chat", body);
    };

    // Embeddings of one text or an array of texts with a llama.cpp embedding model (for
    // example "embeddinggemma_2", the original google/embeddinggemma-2), as arrays of
    // numbers in input order. EmbeddingGemma 2 expects its task prompts in the text, for
    // example "task: search result | query: ..." or "title: none | text: ...".
    // options: model, dimensions (keep the first n values, renormalized: 768, 512, 256 or 128).
    this.embed = function(input, options) {
        options = options || {};
        var body = {"model": this._requireModel(options.model), "input": input};
        if (typeof options.dimensions === "number") body.dimensions = options.dimensions;
        var response = this._request("post", "/embed", body);
        var vectors = [];
        var data = response.data || [];
        for (var i = 0; i < data.length; i++) {
            vectors[typeof data[i].index === "number" ? data[i].index : i] = data[i].embedding;
        }
        return vectors;
    };

    // Typed decisions with a llama.cpp decision model (for example PPLX Decider Flash),
    // through the TypeSafe-compatible System One API (POST /llamacpp/systemone, which the
    // launcher sends to llama-server's POST /v1/systemone). This is not a chat completion:
    // each question is answered with probabilities.
    //   state:     the content to evaluate (a string, an object or an array; null for models
    //              that read images only)
    //   questions: {id: {"type": "choice" | "noul" | "score", "instructions": "...",
    //              "criteria": {option: description} (choice) or ["low", ..., "high"] (score)}}
    //   options:   model, files or images (data URLs, for models with image input)
    // Returns {"answers": {id: {...}}, "usage": {...}}: a choice answer has "choice",
    // "probabilities" and "confidence", a noul answer "noul" (the probability of true), a
    // score answer "score", "legend", "probabilities" and "confidence".
    this.systemOne = function(state, questions, options) {
        options = options || {};
        if (!questions || typeof questions !== "object") throw new Error("questions must be an object of {id: question}");
        var body = {"model": this._requireModel(options.model), "state": typeof state === "undefined" ? null : state, "questions": questions};
        if (options.files) body.files = options.files;
        if (options.images) body.images = options.images;
        return this._request("post", "/systemone", body);
    };

    this.getLastError = function() {
        return this.lastError;
    };

    this.create();
}

module.exports = LlamaCpp;
