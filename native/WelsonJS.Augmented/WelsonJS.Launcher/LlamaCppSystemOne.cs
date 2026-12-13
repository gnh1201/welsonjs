// LlamaCppSystemOne.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace WelsonJS.Launcher
{
    /// <summary>
    /// Typed decisions with a llama.cpp decision model through the TypeSafe-compatible
    /// System One API of llama-server (POST /v1/systemone), for example PPLX Decider Flash.
    ///
    /// The request is {"model", "state", "questions", "files"?, "images"?}: each question has a
    /// "type" (choice, noul or score), "instructions" and, for choice and score, "criteria". The
    /// model's answer ({"answers": {...}, "usage": {...}}) is returned unchanged, not as a chat
    /// completion. The model runs in the launcher's router like a chat model (on-demand load,
    /// least-recently-used unload), so it is a folder under %APPDATA%\WelsonJS.
    ///
    /// The body is sent to the router as it was received, so the questions keep their JSON key
    /// order. This differs from CrispEmbed's POST v1/decisions (CrispEmbedServers), which takes
    /// an embedding model's "workflow" and is answered by crispembed-server.
    ///
    /// The endpoint is in llama-server only when the build has the System One runtime support
    /// (issue #612, native/llamacpp/README.md); an older build answers 404, which is reported
    /// as 501 (not supported by the installed llama-server).
    /// </summary>
    public sealed class LlamaCppSystemOne
    {
        /// <summary>Largest request body: the state and the images (data URLs) of one request.</summary>
        public const long MaxRequestBodyBytes = 16 * 1024 * 1024;

        private static readonly string[] QuestionTypes = { "choice", "noul", "score" };

        // A decision pass on a CPU can take minutes; each call is bounded by the caller's token.
        private static readonly HttpClient Http = new HttpClient { Timeout = Timeout.InfiniteTimeSpan };

        private readonly LlamaCppRouter _router;

        public LlamaCppSystemOne(LlamaCppRouter router)
        {
            if (router == null) throw new ArgumentNullException(nameof(router));
            _router = router;
        }

        /// <summary>
        /// The llama.cpp decision models (LlamaCppDecisionModels setting, comma-separated), which
        /// GET v1/models lists with the type "systemone" when they are installed. Any installed
        /// router model can be asked; a model that is not a decision model answers 501.
        /// </summary>
        public static List<string> DecisionModels
        {
            get
            {
                var models = new List<string>();
                foreach (string item in (Program.GetAppConfig("LlamaCppDecisionModels") ?? "").Split(','))
                {
                    string name = item.Trim();
                    if (name.Length == 0) continue;
                    try { name = LlamaCppRouter.ValidateModelName(name); }
                    catch (ArgumentException) { continue; }
                    if (!models.Contains(name)) models.Add(name);
                }
                return models;
            }
        }

        /// <summary>
        /// Checks a System One request and returns its model name. Throws ArgumentException
        /// (with the message for the caller) when the request is not valid.
        /// </summary>
        public static string ValidateRequest(Dictionary<string, object> input)
        {
            if (input == null) throw new ArgumentException("The request body must be a JSON object.");

            object value;
            string model = input.TryGetValue("model", out value) ? value as string : null;
            string name = LlamaCppRouter.ValidateModelName(model);
            // The body is forwarded unchanged, so the router must read the same name.
            if (!string.Equals(name, model, StringComparison.Ordinal))
                throw new ArgumentException("\"model\" must not have leading or trailing spaces.");

            // TypeSafe requires "state"; some decision models accept null (images only).
            if (!input.ContainsKey("state")) throw new ArgumentException("\"state\" is required (it may be null for models that read images only).");

            var questions = input.TryGetValue("questions", out value) ? value as Dictionary<string, object> : null;
            if (questions == null || questions.Count == 0)
                throw new ArgumentException("\"questions\" must be an object that maps a question id to a question.");
            foreach (KeyValuePair<string, object> question in questions)
            {
                var item = question.Value as Dictionary<string, object>;
                if (item == null) throw new ArgumentException("The question \"" + question.Key + "\" must be an object.");
                // h2o-lightning defaults a missing type to choice; any other type is refused.
                if (item.TryGetValue("type", out value) && value != null &&
                    !QuestionTypes.Contains(value as string ?? "", StringComparer.Ordinal))
                    throw new ArgumentException("The question \"" + question.Key + "\" has an unknown \"type\" (choice, noul or score).");
            }

            foreach (string key in new[] { "files", "images" })
            {
                if (!input.TryGetValue(key, out value) || value == null) continue;
                var files = value as object[];
                if (files == null) throw new ArgumentException("\"" + key + "\" must be an array of data URLs.");
                foreach (object file in files)
                {
                    var url = file as string;
                    if (url == null || !url.StartsWith("data:", StringComparison.OrdinalIgnoreCase))
                        throw new ArgumentException("Each item of \"" + key + "\" must be a data URL (data:image/...;base64,...).");
                }
            }

            if (input.TryGetValue("stream", out value) && true.Equals(value))
                throw new ArgumentException("The System One API does not stream.");

            return name;
        }

        /// <summary>
        /// Loads the model and sends the request body unchanged to POST /v1/systemone of the
        /// router. Returns the llama-server status code and body; a router without the
        /// endpoint (404 from an older build) is reported as 501.
        /// </summary>
        public async Task<KeyValuePair<int, string>> DecideAsync(string model, string body, CancellationToken token)
        {
            if (body == null) throw new ArgumentNullException(nameof(body));
            model = LlamaCppRouter.ValidateModelName(model);
            await _router.LoadAsync(model, token);

            string baseUrl = await _router.EnsureStartedAsync(token);
            using (var content = new StringContent(body, Encoding.UTF8, "application/json"))
            using (HttpResponseMessage response = await Http.PostAsync(baseUrl + "/v1/systemone", content, token))
            {
                int status = (int)response.StatusCode;
                string text = await response.Content.ReadAsStringAsync();
                if (status == 404)
                {
                    return new KeyValuePair<int, string>(501, JsonCodec.Serialize(new Dictionary<string, object>
                    {
                        ["error"] = new Dictionary<string, object>
                        {
                            ["code"] = 501,
                            ["type"] = "not_supported_error",
                            ["message"] = "The installed llama-server has no System One API (POST /v1/systemone). " +
                                "It needs a llama.cpp build with the System One runtime support (see native/llamacpp/README.md)."
                        }
                    }));
                }
                return new KeyValuePair<int, string>(status, text);
            }
        }
    }
}
