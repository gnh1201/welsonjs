// OpenAiCompatible.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace WelsonJS.Launcher.ApiEndpoints
{
    /// <summary>
    /// An OpenAI-compatible API for the launcher's models:
    ///
    ///   POST v1/chat/completions   {"model": "...", "messages": [...], "stream": false}
    ///   POST v1/embeddings         {"model": "...", "input": "..." or [...], "dimensions"?: n}
    ///   POST v1/decisions          {"model": "...", "state": {...}, "questions": {...}, "workflow"?: "..."}
    ///   POST v1/systemone          {"model": "...", "state": ..., "questions": {...}, "files"?: [...], "images"?: [...]}
    ///   GET  v1/models             the models below
    ///
    /// The model is either
    /// - a llama.cpp model (configured in LlamaCppModels or installed), answered by the
    ///   llama.cpp router (LlamaCppChat, with the prompt translation for
    ///   LlamaCppTranslatedModels and its optional "language" and "translate" fields), or
    /// - a web chat service in webchat.js (copilot, chatgpt, claude, ...), answered in the
    ///   launcher's browser (WebChatRunner). Generation parameters do not apply to them, or
    /// - "tinycopilotplus", the Windows AI language model of this PC (Phi Silica or its
    ///   successor), answered by the TinyCopilotPlus helper (TinyCopilotPlusBackend). It is
    ///   listed when the helper's package is registered and Windows supports the model here.
    ///
    /// Embeddings come from an installed llama.cpp embedding model (LlamaCppEmbeddingServers,
    /// for example embeddinggemma_2, the original google/embeddinggemma-2) or a CrispEmbed
    /// embedding model; typed decisions (a WelsonJS extension; OpenAI has no such API) from a
    /// CrispEmbed decision model such as embeddinggemma_2_typed_decision. The model's server
    /// answers the request body unchanged. v1/systemone is the TypeSafe-compatible System One API
    /// of a llama.cpp decision model in the router (LlamaCppSystemOne, for example PPLX Decider
    /// Flash); its answer is returned unchanged and is not a chat completion.
    ///
    /// With "stream": true, tinycopilotplus streams: one chat.completion.chunk per piece of text
    /// the helper sends, then a chunk with the finish reason and [DONE] (StreamTinyCopilotPlusAsync;
    /// a helper that does not report "streaming", before 0.2.0, sends the text only when it has
    /// finished, as one chunk). The other models do not stream: their finished answer is sent as
    /// one chunk with the text, a chunk with the finish reason, then [DONE] (WriteEventStream).
    /// Errors use the OpenAI error object.
    ///
    /// Only local callers may use the API (it runs local processes and the user's signed-in
    /// chats): trusted local requests (ResourceServer.IsTrustedLocalRequest), and other
    /// software on this machine that sends the launcher's API key (ResourceServerApiKey) as
    /// "Authorization: Bearer ...", such as apps built on a browser engine, whose requests
    /// look like requests from another site.
    /// </summary>
    public sealed class OpenAiCompatible : IApiKeyEndpoint
    {
        private const string ChatPath = "v1/chat/completions";
        private const string ModelsPath = "v1/models";
        private const string EmbeddingsPath = "v1/embeddings";
        private const string DecisionsPath = "v1/decisions";
        private const string SystemOnePath = "v1/systemone";
        private static readonly TimeSpan CrispEmbedTimeout = TimeSpan.FromMinutes(5);
        private const long MaxRequestBodyBytes = 1024 * 1024;
        private static readonly TimeSpan LlamaCppTimeout = TimeSpan.FromMinutes(10);
        private static readonly TimeSpan WebChatTimeout = TimeSpan.FromMinutes(15);
        private static readonly TimeSpan TinyCopilotPlusTimeout = TimeSpan.FromMinutes(10);
        private static readonly TimeSpan TinyCopilotPlusListWait = TimeSpan.FromSeconds(15);
        private static readonly DateTime Epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);

        // OpenAI chat parameters the Windows AI language model cannot honour: rejected rather
        // than ignored. response_format (structured output) is passed to a helper that reports
        // structuredOutput, which checks it. For an older helper TinyCopilotPlusBackend leaves out
        // {"type":"text"} (the default answer) and refuses any other format.
        private static readonly string[] TinyCopilotPlusRejected =
        {
            "tools", "tool_choice", "functions", "function_call", "parallel_tool_calls",
            "logprobs", "top_logprobs", "audio", "modalities", "prediction", "logit_bias"
        };

        private readonly LlamaCppChat _llamaCpp;
        private readonly CrispEmbedServers _crispEmbed;
        private readonly LlamaCppEmbeddingServers _llamaCppEmbeddings;
        private readonly LlamaCppSystemOne _systemOne;
        private readonly WebChatRunner _webChat;
        private readonly TinyCopilotPlusBackend _tinyCopilotPlus;
        private readonly ILogger _logger;

        public OpenAiCompatible(ResourceServer server, System.Net.Http.HttpClient httpClient, ILogger logger)
        {
            _llamaCpp = server.LlamaCppChat;
            _crispEmbed = server.CrispEmbedServers;
            _llamaCppEmbeddings = server.LlamaCppEmbeddingServers;
            _systemOne = server.LlamaCppSystemOne;
            _webChat = server.WebChatRunner;
            _tinyCopilotPlus = server.TinyCopilotPlus;
            _logger = logger;
        }

        public bool CanHandle(HttpListenerContext context, string path)
        {
            if (context == null || path == null) return false;
            string method = context.Request.HttpMethod;
            return ((string.Equals(path, ChatPath, StringComparison.OrdinalIgnoreCase) ||
                     string.Equals(path, EmbeddingsPath, StringComparison.OrdinalIgnoreCase) ||
                     string.Equals(path, DecisionsPath, StringComparison.OrdinalIgnoreCase) ||
                     string.Equals(path, SystemOnePath, StringComparison.OrdinalIgnoreCase)) &&
                    string.Equals(method, "POST", StringComparison.OrdinalIgnoreCase)) ||
                (string.Equals(path, ModelsPath, StringComparison.OrdinalIgnoreCase) && string.Equals(method, "GET", StringComparison.OrdinalIgnoreCase));
        }

        public async Task HandleAsync(HttpListenerContext context, string path)
        {
            if (!ResourceServer.IsTrustedLocalRequest(context) && !ResourceServer.HasValidApiKey(context))
            {
                await WriteError(context, 403, "This API is only available to local callers. Other local software can use it with the API key (ResourceServerApiKey).", "permission_error");
                return;
            }

            if (string.Equals(path, ModelsPath, StringComparison.OrdinalIgnoreCase))
            {
                await HandleModelsAsync(context);
                return;
            }
            if (string.Equals(path, EmbeddingsPath, StringComparison.OrdinalIgnoreCase))
            {
                await HandleCrispEmbedAsync(context, "embedding");
                return;
            }
            if (string.Equals(path, DecisionsPath, StringComparison.OrdinalIgnoreCase))
            {
                await HandleCrispEmbedAsync(context, "decision");
                return;
            }
            if (string.Equals(path, SystemOnePath, StringComparison.OrdinalIgnoreCase))
            {
                await HandleSystemOneAsync(context);
                return;
            }

            Dictionary<string, object> input;
            string model;
            bool stream;
            bool droppedNonTextParts;
            try
            {
                input = await LlamaCpp.ReadJsonObject(context, MaxRequestBodyBytes);
                object value;
                model = input.TryGetValue("model", out value) ? value as string : null;
                if (string.IsNullOrWhiteSpace(model)) throw new ArgumentException("\"model\" is required.");
                stream = input.TryGetValue("stream", out value) && true.Equals(value);
                droppedNonTextParts = NormalizeMessages(input);
            }
            catch (Exception ex)
            {
                await WriteError(context, 400, "Invalid request: " + ex.Message, "invalid_request_error");
                return;
            }

            try
            {
                KeyValuePair<int, string> result;
                if (TinyCopilotPlusBackend.IsModel(model))
                {
                    Dictionary<string, object> parameters = TinyCopilotPlusRequest(input, droppedNonTextParts);
                    if (stream)
                    {
                        await StreamTinyCopilotPlusAsync(context, parameters);
                        return;
                    }
                    Dictionary<string, object> generated;
                    using (var cts = new CancellationTokenSource(TinyCopilotPlusTimeout))
                    {
                        generated = await _tinyCopilotPlus.GenerateAsync(parameters, null, cts.Token);
                        if (cts.IsCancellationRequested && "cancelled".Equals(FinishReason(generated)))
                            throw new TimeoutException("The model did not answer in time.");
                    }
                    result = new KeyValuePair<int, string>(200, JsonCodec.Serialize(Completion(TinyCopilotPlusBackend.ModelId,
                        generated.TryGetValue("text", out object text) ? Convert.ToString(text) : "", FinishReason(generated))));
                }
                else if (LlamaCppChat.IsModel(model))
                {
                    using (var cts = new CancellationTokenSource(LlamaCppTimeout))
                        result = await _llamaCpp.CompleteAsync(input, cts.Token);
                }
                else if (_webChat.HasService(model))
                {
                    string answer;
                    using (var cts = new CancellationTokenSource(WebChatTimeout))
                        answer = await _webChat.ChatAsync(model, WebChatRunner.BuildMessage((object[])input["messages"]), cts.Token);
                    result = new KeyValuePair<int, string>(200, JsonCodec.Serialize(Completion(model, answer)));
                }
                else
                {
                    await WriteError(context, 404, "The model '" + model + "' does not exist. See GET /v1/models.", "invalid_request_error", "model_not_found");
                    return;
                }

                if (stream && result.Key >= 200 && result.Key <= 299)
                    await WriteEventStream(context, JsonCodec.DeserializeObject(result.Value));
                else
                    await LlamaCpp.WriteRaw(context, result.Value, result.Key);
            }
            catch (TinyCopilotPlusException ex)
            {
                await WriteTinyCopilotPlusError(context, ex);
            }
            catch (ArgumentException ex)
            {
                await WriteError(context, 400, ex.Message, "invalid_request_error");
            }
            catch (FileNotFoundException ex)
            {
                await WriteError(context, 404, ex.Message, "invalid_request_error", "model_not_found");
            }
            catch (Exception ex) when (ex is TimeoutException || ex is OperationCanceledException)
            {
                await WriteError(context, 504, ex is TimeoutException ? ex.Message : "The model did not answer in time.", "timeout");
            }
            catch (Exception ex)
            {
                _logger.Error("[OpenAI] Chat request failed (" + model + ")", ex);
                await WriteError(context, 503, ex.Message, "server_error");
            }
        }

        private async Task HandleModelsAsync(HttpListenerContext context)
        {
            var data = new List<object>();
            foreach (string name in LlamaCpp.ConfiguredModels.Where(m => LlamaCppRouter.FindModelFile(m) != null))
                data.Add(Model(name, name, "llamacpp"));
            foreach (string name in LlamaCppEmbeddingServers.InstalledModels)
            {
                Dictionary<string, object> model = Model(name, name, "llamacpp");
                model["type"] = "embedding";
                data.Add(model);
            }
            foreach (string name in LlamaCppSystemOne.DecisionModels.Where(m => LlamaCppRouter.FindModelFile(m) != null))
            {
                Dictionary<string, object> model = Model(name, name, "llamacpp");
                model["type"] = "systemone";   // v1/systemone (TypeSafe-compatible System One API)
                data.Add(model);
            }
            foreach (string name in CrispEmbedServers.InstalledModels)
            {
                Dictionary<string, object> model = Model(name, name, "crispembed");
                model["type"] = CrispEmbedServers.ModelKind(name);   // "embedding" (v1/embeddings) or "decision" (v1/decisions)
                data.Add(model);
            }
            // The Windows AI language model, when its helper is registered, answers initialize and
            // reports the model as supported on this PC (it may still be NotReady).
            try
            {
                Dictionary<string, object> windowsModel = await _tinyCopilotPlus.GetModelAsync(TinyCopilotPlusListWait);
                object value;
                if (windowsModel != null && windowsModel.TryGetValue("supported", out value) && true.Equals(value))
                {
                    Dictionary<string, object> model = Model(TinyCopilotPlusBackend.ModelId, TinyCopilotPlusBackend.ModelName(windowsModel), "windowsai");
                    model["description"] = "The Windows AI language model on this PC, through TinyCopilotPlus.";
                    if (windowsModel.TryGetValue("readyState", out value)) model["ready_state"] = value;
                    if (windowsModel.TryGetValue("displayName", out value) && !string.IsNullOrEmpty(value as string)) model["model_name"] = value;
                    if (windowsModel.TryGetValue("modelVersion", out value) && !string.IsNullOrEmpty(value as string)) model["model_version"] = value;
                    data.Add(model);
                }
            }
            catch (Exception ex)
            {
                _logger.Warn("[OpenAI] Could not read the TinyCopilotPlus model: " + ex.Message);
            }
            try
            {
                foreach (KeyValuePair<string, object> service in _webChat.Services)
                {
                    var info = service.Value as Dictionary<string, object>;
                    data.Add(Model(service.Key, info != null ? Convert.ToString(info["name"]) : service.Key, "webchat"));
                }
            }
            catch (Exception ex)
            {
                _logger.Error("[OpenAI] Could not read the web chat services", ex);
            }
            await LlamaCpp.WriteRaw(context, JsonCodec.Serialize(new Dictionary<string, object> { ["object"] = "list", ["data"] = data }), 200);
        }

        // Embeddings (kind "embedding") or typed decisions (kind "decision") with a CrispEmbed
        // model of that kind. The body is sent to the model's crispembed-server as it was
        // received: the server ignores "model", and a decision renders the state and questions
        // in their JSON key order, which parsing and serializing the body again could change.
        private async Task HandleCrispEmbedAsync(HttpListenerContext context, string kind)
        {
            bool decision = kind == "decision";
            string body;
            string model;
            try
            {
                body = await LlamaCpp.ReadBody(context, MaxRequestBodyBytes);
                Dictionary<string, object> input = string.IsNullOrWhiteSpace(body) ? null : JsonCodec.DeserializeObject(body);
                if (input == null) throw new ArgumentException("The request body must be a JSON object.");
                object value;
                model = input.TryGetValue("model", out value) ? value as string : null;
                if (string.IsNullOrWhiteSpace(model)) throw new ArgumentException("\"model\" is required.");
                if (decision)
                {
                    if (!input.TryGetValue("state", out value) || value == null) throw new ArgumentException("\"state\" is required.");
                    if (!input.TryGetValue("questions", out value) || !(value is Dictionary<string, object>)) throw new ArgumentException("\"questions\" must be an object.");
                }
                else if (!input.TryGetValue("input", out value) || value == null)
                {
                    throw new ArgumentException("\"input\" is required.");
                }
            }
            catch (Exception ex)
            {
                await WriteError(context, 400, "Invalid request: " + ex.Message, "invalid_request_error");
                return;
            }

            // A llama.cpp embedding model (the WelsonJS llama.cpp build in embedding mode).
            if (!decision && LlamaCppEmbeddingServers.IsModel(model))
            {
                try
                {
                    KeyValuePair<int, string> embedded;
                    using (var cts = new CancellationTokenSource(CrispEmbedTimeout))
                        embedded = await _llamaCppEmbeddings.EmbedAsync(model, body, cts.Token);
                    if (embedded.Key >= 200 && embedded.Key <= 299)
                        await LlamaCpp.WriteRaw(context, embedded.Value, embedded.Key);
                    else
                        await WriteError(context, embedded.Key, ServerError(embedded.Value), embedded.Key >= 500 ? "server_error" : "invalid_request_error");
                }
                catch (ArgumentException ex)
                {
                    await WriteError(context, 400, ex.Message, "invalid_request_error");
                }
                catch (FileNotFoundException ex)
                {
                    await WriteError(context, 404, ex.Message, "invalid_request_error", "model_not_found");
                }
                catch (Exception ex) when (ex is TimeoutException || ex is OperationCanceledException)
                {
                    await WriteError(context, 504, ex is TimeoutException ? ex.Message : "The model did not answer in time.", "timeout");
                }
                catch (Exception ex)
                {
                    _logger.Error("[OpenAI] Embeddings request failed (" + model + ")", ex);
                    await WriteError(context, 503, ex.Message, "server_error");
                }
                return;
            }

            if (!CrispEmbedServers.IsModel(model))
            {
                await WriteError(context, 404, "The " + kind + " model '" + model + "' is not installed. See GET /v1/models (type \"" + kind + "\").",
                    "invalid_request_error", "model_not_found");
                return;
            }

            try
            {
                CrispEmbedServers.EnsureKind(model, kind);
                KeyValuePair<int, string> result;
                using (var cts = new CancellationTokenSource(CrispEmbedTimeout))
                    result = await _crispEmbed.PostAsync(model, decision ? "/decide" : "/v1/embeddings", body, cts.Token);
                if (result.Key >= 200 && result.Key <= 299)
                    await LlamaCpp.WriteRaw(context, result.Value, result.Key);
                else
                    await WriteError(context, result.Key, ServerError(result.Value), result.Key >= 500 ? "server_error" : "invalid_request_error");
            }
            catch (ArgumentException ex)
            {
                await WriteError(context, 400, ex.Message, "invalid_request_error", "model_not_supported");
            }
            catch (FileNotFoundException ex)
            {
                await WriteError(context, 404, ex.Message, "invalid_request_error", "model_not_found");
            }
            catch (Exception ex) when (ex is TimeoutException || ex is OperationCanceledException)
            {
                await WriteError(context, 504, ex is TimeoutException ? ex.Message : "The model did not answer in time.", "timeout");
            }
            catch (Exception ex)
            {
                _logger.Error("[OpenAI] " + (decision ? "Decision" : "Embeddings") + " request failed (" + model + ")", ex);
                await WriteError(context, 503, ex.Message, "server_error");
            }
        }

        // Typed decisions with a llama.cpp decision model (System One API). The body is sent to
        // the router as it was received, so the questions keep their JSON key order; a CrispEmbed
        // decision model is answered at v1/decisions, which takes another request.
        private async Task HandleSystemOneAsync(HttpListenerContext context)
        {
            string body;
            string model;
            try
            {
                body = await LlamaCpp.ReadBody(context, LlamaCppSystemOne.MaxRequestBodyBytes);
                Dictionary<string, object> input = string.IsNullOrWhiteSpace(body) ? null : JsonCodec.DeserializeObject(body);
                object value;
                string requested = input != null && input.TryGetValue("model", out value) ? value as string : null;
                if (string.IsNullOrWhiteSpace(requested)) throw new ArgumentException("\"model\" is required.");
                if (CrispEmbedServers.IsModel(requested))
                    throw new ArgumentException("'" + requested + "' is a CrispEmbed model: send its decisions to POST /v1/decisions.");
                model = LlamaCppSystemOne.ValidateRequest(input);
            }
            catch (Exception ex)
            {
                await WriteError(context, 400, "Invalid request: " + ex.Message, "invalid_request_error");
                return;
            }

            try
            {
                KeyValuePair<int, string> result;
                using (var cts = new CancellationTokenSource(LlamaCppTimeout))
                    result = await _systemOne.DecideAsync(model, body, cts.Token);
                if (result.Key >= 200 && result.Key <= 299)
                    await LlamaCpp.WriteRaw(context, result.Value, result.Key);
                else
                    await WriteError(context, result.Key, ServerError(result.Value),
                        result.Key == 501 ? "not_supported_error" : result.Key >= 500 ? "server_error" : "invalid_request_error");
            }
            catch (ArgumentException ex)
            {
                await WriteError(context, 400, ex.Message, "invalid_request_error");
            }
            catch (FileNotFoundException ex)
            {
                await WriteError(context, 404, ex.Message, "invalid_request_error", "model_not_found");
            }
            catch (Exception ex) when (ex is TimeoutException || ex is OperationCanceledException)
            {
                await WriteError(context, 504, ex is TimeoutException ? ex.Message : "The model did not answer in time.", "timeout");
            }
            catch (Exception ex)
            {
                _logger.Error("[OpenAI] System One request failed (" + model + ")", ex);
                await WriteError(context, 503, ex.Message, "server_error");
            }
        }

        // The message of a crispembed-server error ({"error": "..."}) or a llama-server error
        // ({"error": {"message": "..."}}), or the body itself.
        private static string ServerError(string body)
        {
            try
            {
                Dictionary<string, object> error = JsonCodec.DeserializeObject(body);
                object message;
                if (error != null && error.TryGetValue("error", out message))
                {
                    if (message is string) return (string)message;
                    var detail = message as Dictionary<string, object>;
                    object text;
                    if (detail != null && detail.TryGetValue("message", out text) && text is string) return (string)text;
                }
            }
            catch (Exception)
            {
                // Not JSON.
            }
            return string.IsNullOrWhiteSpace(body) ? "CrispEmbed returned an error." : body;
        }

        // Accepts content given as an array of parts ([{"type": "text", "text": "..."}]),
        // as some clients send it, by joining the text parts. Returns true when a part that
        // is not text (an image or audio) was left out.
        private static bool NormalizeMessages(Dictionary<string, object> input)
        {
            bool droppedNonTextParts = false;
            object value;
            object[] messages = input.TryGetValue("messages", out value) ? value as object[] : null;
            if (messages == null || messages.Length == 0)
                throw new ArgumentException("\"messages\" must be a non-empty array.");
            foreach (object item in messages)
            {
                var message = item as Dictionary<string, object>;
                if (message == null || !(message.TryGetValue("role", out value) && value is string))
                    throw new ArgumentException("Each message must be an object with a \"role\" string.");
                if (!message.TryGetValue("content", out value) || value == null)
                {
                    message["content"] = "";
                    continue;
                }
                var parts = value as object[];
                if (parts == null) continue;
                if (parts.Any(p => !(p is Dictionary<string, object> part && part.TryGetValue("type", out object type) && "text".Equals(type))))
                    droppedNonTextParts = true;
                message["content"] = string.Join("\n", parts.OfType<Dictionary<string, object>>()
                    .Where(p => p.TryGetValue("type", out object type) && "text".Equals(type))
                    .Select(p => p.TryGetValue("text", out object text) ? Convert.ToString(text) : ""));
            }
            return droppedNonTextParts;
        }

        // The chat.generate parameters of TinyCopilotPlus (docs/tinycopilotplus-protocol.md)
        // for an OpenAI chat request. Text messages with the roles system (or developer, sent
        // as system), user and assistant are passed on; temperature, top_p and top_k as given,
        // checked by the helper. Parameters in TinyCopilotPlusRejected, n other than 1, other
        // roles and non-text content are rejected. Other parameters (max_tokens, stop, seed,
        // penalties, ...) have no Windows AI equivalent and are ignored.
        private static Dictionary<string, object> TinyCopilotPlusRequest(Dictionary<string, object> input, bool droppedNonTextParts)
        {
            object value;
            foreach (string name in TinyCopilotPlusRejected)
            {
                if (input.TryGetValue(name, out value) && value != null && !false.Equals(value) && !(value is object[] list && list.Length == 0))
                    throw new ArgumentException("\"" + name + "\" is not supported by the model '" + TinyCopilotPlusBackend.ModelId + "'.");
            }
            if (input.TryGetValue("n", out value) && value != null && !(value is int && (int)value == 1))
                throw new ArgumentException("Only \"n\": 1 is supported by the model '" + TinyCopilotPlusBackend.ModelId + "'.");
            if (droppedNonTextParts)
                throw new ArgumentException("The model '" + TinyCopilotPlusBackend.ModelId + "' accepts text content only.");

            var messages = new List<object>();
            foreach (Dictionary<string, object> message in ((object[])input["messages"]).Cast<Dictionary<string, object>>())
            {
                string role = (string)message["role"];
                if (role == "developer") role = "system";
                if (role != "system" && role != "user" && role != "assistant")
                    throw new ArgumentException("The model '" + TinyCopilotPlusBackend.ModelId + "' accepts system, user and assistant messages only, not \"" + role + "\".");
                if (!(message["content"] is string))
                    throw new ArgumentException("Message content must be text.");
                messages.Add(new Dictionary<string, object> { ["role"] = role, ["content"] = message["content"] });
            }

            var parameters = new Dictionary<string, object>
            {
                ["requestId"] = "chatcmpl-" + Guid.NewGuid().ToString("N"),
                ["model"] = TinyCopilotPlusBackend.ModelId,
                ["messages"] = messages.ToArray(),
                ["stream"] = false
            };
            foreach (string name in new[] { "temperature", "top_p", "top_k", "response_format" })
            {
                if (input.TryGetValue(name, out value) && value != null) parameters[name] = value;
            }
            return parameters;
        }

        private static string FinishReason(Dictionary<string, object> generated)
        {
            return generated.TryGetValue("finish_reason", out object finish) && finish is string ? (string)finish : "stop";
        }

        // "stream": true with tinycopilotplus: real server-sent events, one chat.completion.chunk
        // per chat.delta of the helper, then a chunk with the finish reason and [DONE]. The
        // response starts with the first delta, so an error before it (model not ready, prompt
        // too long, ...) is still an HTTP error status; an error after it is sent as an event
        // with an OpenAI error object. A client that closes the connection (a write fails) or
        // the timeout cancels the generation in a helper that reports "cancel" (0.2.0 and later);
        // an older helper keeps generating (TinyCopilotPlusBackend.GenerateAsync).
        private async Task StreamTinyCopilotPlusAsync(HttpListenerContext context, Dictionary<string, object> parameters)
        {
            using (var cts = new CancellationTokenSource(TinyCopilotPlusTimeout))
            {
                var events = new ChatEventStream(context, TinyCopilotPlusBackend.ModelId, () => { try { cts.Cancel(); } catch (ObjectDisposedException) { } });
                Dictionary<string, object> generated;
                try
                {
                    generated = await _tinyCopilotPlus.GenerateAsync(parameters, events.EnqueueContent, cts.Token);
                }
                catch (Exception ex)
                {
                    await events.DrainAsync();
                    if (!events.Started) throw;   // answered with an error status by HandleAsync
                    if (!events.Failed)
                    {
                        _logger.Warn("[OpenAI] Streamed tinycopilotplus request failed: " + ex.Message);
                        var tiny = ex as TinyCopilotPlusException;
                        await events.FailAsync(ex is TimeoutException ? "The model did not answer in time." : ex.Message,
                            tiny != null && tiny.HttpStatus < 500 ? "invalid_request_error" : "server_error", tiny?.Status);
                    }
                    return;
                }

                await events.DrainAsync();
                if (events.Failed) return;   // the client went away; the helper was told to cancel
                string finish = FinishReason(generated);
                if (finish == "cancelled")
                {
                    if (events.Started) await events.FailAsync("The model did not answer in time.", "timeout", "timeout");
                    else await WriteError(context, 504, "The model did not answer in time.", "timeout");
                    return;
                }
                if (finish == "stop")
                {
                    // Text that Windows reported after the generation finished is only in the result.
                    string text = generated.TryGetValue("text", out object value) ? Convert.ToString(value) : "";
                    string sent = events.Content;
                    if (text.Length > sent.Length && text.StartsWith(sent, StringComparison.Ordinal))
                        events.EnqueueContent(text.Substring(sent.Length));
                }
                await events.FinishAsync(finish);
            }
        }

        // The server-sent events of one streamed chat completion, written in order on the
        // thread pool, so that the helper's output thread only enqueues.
        private sealed class ChatEventStream
        {
            private readonly HttpListenerContext _context;
            private readonly string _id = "chatcmpl-" + Guid.NewGuid().ToString("N");
            private readonly long _created = Now();
            private readonly string _model;
            private readonly Action _onFailed;
            private readonly object _gate = new object();
            private readonly StringBuilder _content = new StringBuilder();
            private Task _tail = Task.FromResult(true);
            private volatile bool _started;
            private volatile bool _failed;

            public ChatEventStream(HttpListenerContext context, string model, Action onFailed)
            {
                _context = context;
                _model = model;
                _onFailed = onFailed;
            }

            /// <summary>True once the response headers and the first chunk were sent.</summary>
            public bool Started { get { return _started; } }

            /// <summary>True when a write failed (the client closed the connection).</summary>
            public bool Failed { get { return _failed; } }

            /// <summary>The content enqueued so far.</summary>
            public string Content { get { lock (_gate) return _content.ToString(); } }

            public void EnqueueContent(string delta)
            {
                if (string.IsNullOrEmpty(delta)) return;
                lock (_gate) _content.Append(delta);
                Enqueue(() => WriteChunkAsync(new Dictionary<string, object> { ["content"] = delta }, null));
            }

            public Task DrainAsync()
            {
                lock (_gate) return _tail;
            }

            public async Task FinishAsync(string finishReason)
            {
                Enqueue(async () =>
                {
                    await WriteChunkAsync(new Dictionary<string, object>(), finishReason);
                    await WriteAsync("data: [DONE]\n\n");
                    _context.Response.Close();
                });
                await DrainAsync();
            }

            public async Task FailAsync(string message, string type, string code)
            {
                Enqueue(async () =>
                {
                    await StartAsync();
                    await WriteAsync("data: " + JsonCodec.Serialize(new Dictionary<string, object>
                    {
                        ["error"] = new Dictionary<string, object> { ["message"] = message, ["type"] = type, ["param"] = null, ["code"] = code }
                    }) + "\n\ndata: [DONE]\n\n");
                    _context.Response.Close();
                });
                await DrainAsync();
            }

            private void Enqueue(Func<Task> write)
            {
                lock (_gate)
                {
                    _tail = _tail.ContinueWith(async previous =>
                    {
                        if (_failed) return;
                        try
                        {
                            await write();
                        }
                        catch (Exception)
                        {
                            // HttpListenerException, IOException or ObjectDisposedException: the client left.
                            _failed = true;
                            try { _context.Response.Abort(); } catch (Exception) { }
                            _onFailed();
                        }
                    }, CancellationToken.None, TaskContinuationOptions.None, TaskScheduler.Default).Unwrap();
                }
            }

            private async Task StartAsync()
            {
                if (_started) return;
                _started = true;
                _context.Response.StatusCode = 200;
                _context.Response.ContentType = "text/event-stream; charset=utf-8";
                _context.Response.Headers["Cache-Control"] = "no-cache";
                _context.Response.SendChunked = true;
                await WriteAsync(Chunk(new Dictionary<string, object> { ["role"] = "assistant", ["content"] = "" }, null));
            }

            private async Task WriteChunkAsync(Dictionary<string, object> delta, string finishReason)
            {
                await StartAsync();
                await WriteAsync(Chunk(delta, finishReason));
            }

            private string Chunk(Dictionary<string, object> delta, string finishReason)
            {
                return "data: " + JsonCodec.Serialize(new Dictionary<string, object>
                {
                    ["id"] = _id,
                    ["object"] = "chat.completion.chunk",
                    ["created"] = _created,
                    ["model"] = _model,
                    ["choices"] = new object[] { new Dictionary<string, object> { ["index"] = 0, ["delta"] = delta, ["finish_reason"] = finishReason } }
                }) + "\n\n";
            }

            private async Task WriteAsync(string text)
            {
                byte[] bytes = Encoding.UTF8.GetBytes(text);
                await _context.Response.OutputStream.WriteAsync(bytes, 0, bytes.Length);
                await _context.Response.OutputStream.FlushAsync();
            }
        }

        // A TinyCopilotPlus error as an OpenAI error object, with the HTTP status of the
        // protocol's error table (docs/tinycopilotplus-protocol.md).
        private static Task WriteTinyCopilotPlusError(HttpListenerContext context, TinyCopilotPlusException ex)
        {
            int status = ex.HttpStatus;
            string code;
            switch (ex.Code)
            {
                case -32040: code = "content_filter"; break;
                case -32004: code = "context_length_exceeded"; break;
                case -32010: code = "model_not_ready"; break;
                default: code = ex.Status; break;
            }
            string type = status == 403 ? "permission_error" : status >= 500 ? "server_error" : "invalid_request_error";
            string message = ex.Status != null && ex.Code != -32040 && ex.Code != -32004 ? ex.Message + " (" + ex.Status + ")" : ex.Message;
            return WriteError(context, status, message, type, code);
        }

        private static Dictionary<string, object> Completion(string model, string answer, string finishReason = "stop")
        {
            return new Dictionary<string, object>
            {
                ["id"] = "chatcmpl-" + Guid.NewGuid().ToString("N"),
                ["object"] = "chat.completion",
                ["created"] = Now(),
                ["model"] = model,
                ["choices"] = new object[]
                {
                    new Dictionary<string, object>
                    {
                        ["index"] = 0,
                        ["message"] = new Dictionary<string, object> { ["role"] = "assistant", ["content"] = answer },
                        ["finish_reason"] = finishReason
                    }
                },
                // A web chat page and the Windows AI language model do not report token counts.
                ["usage"] = new Dictionary<string, object> { ["prompt_tokens"] = 0, ["completion_tokens"] = 0, ["total_tokens"] = 0 }
            };
        }

        private static Dictionary<string, object> Model(string id, string name, string ownedBy)
        {
            return new Dictionary<string, object> { ["id"] = id, ["object"] = "model", ["created"] = 0, ["owned_by"] = ownedBy, ["name"] = name };
        }

        // The finished completion as server-sent events: one chunk with the message, one
        // with the finish reason, then [DONE].
        private static async Task WriteEventStream(HttpListenerContext context, Dictionary<string, object> completion)
        {
            object id = completion.TryGetValue("id", out object i) ? i : "chatcmpl-" + Guid.NewGuid().ToString("N");
            object created = completion.TryGetValue("created", out object c) ? c : Now();
            object model = completion.TryGetValue("model", out object m) ? m : "";
            object[] choices = completion.TryGetValue("choices", out object ch) ? ch as object[] : null;
            var choice = choices != null && choices.Length > 0 ? choices[0] as Dictionary<string, object> : null;
            var message = choice != null && choice.TryGetValue("message", out object msg) ? msg as Dictionary<string, object> : null;
            object finish = choice != null && choice.TryGetValue("finish_reason", out object f) ? f : "stop";

            var delta = new Dictionary<string, object> { ["role"] = "assistant", ["content"] = message != null && message.TryGetValue("content", out object content) ? content : "" };
            if (message != null && message.TryGetValue("reasoning_content", out object reasoning) && reasoning != null)
                delta["reasoning_content"] = reasoning;

            Func<Dictionary<string, object>, object, string> chunk = (d, reason) => "data: " + JsonCodec.Serialize(new Dictionary<string, object>
            {
                ["id"] = id,
                ["object"] = "chat.completion.chunk",
                ["created"] = created,
                ["model"] = model,
                ["choices"] = new object[] { new Dictionary<string, object> { ["index"] = 0, ["delta"] = d, ["finish_reason"] = reason } }
            }) + "\n\n";

            string body = chunk(delta, null) + chunk(new Dictionary<string, object>(), finish) + "data: [DONE]\n\n";
            byte[] bytes = Encoding.UTF8.GetBytes(body);
            context.Response.StatusCode = 200;
            context.Response.ContentType = "text/event-stream; charset=utf-8";
            context.Response.Headers["Cache-Control"] = "no-cache";
            context.Response.ContentLength64 = bytes.Length;
            await context.Response.OutputStream.WriteAsync(bytes, 0, bytes.Length);
            context.Response.Close();
        }

        private static Task WriteError(HttpListenerContext context, int status, string message, string type, string code = null)
        {
            return LlamaCpp.WriteRaw(context, JsonCodec.Serialize(new Dictionary<string, object>
            {
                ["error"] = new Dictionary<string, object> { ["message"] = message, ["type"] = type, ["param"] = null, ["code"] = code }
            }), status);
        }

        private static long Now()
        {
            return (long)(DateTime.UtcNow - Epoch).TotalSeconds;
        }
    }
}
