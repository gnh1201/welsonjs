// TinyCopilotPlusBackend.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace WelsonJS.Launcher
{
    /// <summary>
    /// A JSON-RPC error returned by TinyCopilotPlus (docs/tinycopilotplus-protocol.md), with
    /// the HTTP status the launcher answers it with.
    /// </summary>
    public sealed class TinyCopilotPlusException : Exception
    {
        public TinyCopilotPlusException(int code, string message, Dictionary<string, object> data)
            : base(message)
        {
            Code = code;
            ErrorData = data;
            object value;
            Status = data != null && data.TryGetValue("status", out value) ? value as string : null;
            HttpStatus = data != null && data.TryGetValue("httpStatus", out value) && (value is int || value is long)
                ? Convert.ToInt32(value)
                : DefaultHttpStatus(code);
        }

        /// <summary>The JSON-RPC error code, for example -32010 (model not ready).</summary>
        public int Code { get; }

        /// <summary>The error's data object, or null.</summary>
        public Dictionary<string, object> ErrorData { get; }

        /// <summary>The Windows status name in data.status (for example "NotReady"), or null.</summary>
        public string Status { get; }

        public int HttpStatus { get; }

        private static int DefaultHttpStatus(int code)
        {
            switch (code)
            {
                case -32600:
                case -32602:
                case -32700:
                case -32002:
                case -32004:
                case -32020:
                case -32040:
                    return 400;
                case -32601:
                    return 404;
                case -32001:
                case -32010:
                    return 503;
                default:
                    return 500;
            }
        }
    }

    /// <summary>
    /// The launcher's client of TinyCopilotPlus (native/TinyCopilotPlus), the packaged helper
    /// that runs the Windows AI language model (Microsoft.Windows.AI.Text.LanguageModel):
    ///
    /// - The helper is started on first use with package identity, which the API needs: through
    ///   the app execution alias of a loose (development) package (welsonjs-tinycopilotplus.exe in
    ///   %LOCALAPPDATA%\Microsoft\WindowsApps), or directly from &lt;app&gt;\tinycopilotplus, where the
    ///   setup registers its identity package (package with external location); the
    ///   TinyCopilotPlusPath setting overrides both (see ExecutablePath).
    ///   It has no network listener: requests and responses are JSON-RPC 2.0 lines on its
    ///   standard input and output (protocol version 0, docs/tinycopilotplus-protocol.md).
    /// - It joins the launcher's job object (ChildProcessJob), so it ends with the launcher.
    ///   Shutdown sends "shutdown" and ends it if it does not exit in time.
    /// - After it exits it is started again on the next request, at most MaxStarts times in
    ///   StartWindow; past that it stays stopped until the window has passed, so a helper that
    ///   crashes at once is not started in a loop.
    /// - The helper answers one request at a time, in order. A request that is cancelled here
    ///   (timeout, or a streaming client that went away) is cancelled in the helper with
    ///   "cancel" when the helper reports it, so it stops generating and the next request can start.
    /// - Streamed requests receive the helper's chat.delta notifications (see GenerateAsync).
    /// - The helper writes diagnostics, never prompts or responses, to standard error; they are
    ///   logged. The launcher does not log prompts or responses either.
    /// - It never asks Windows to download or prepare the model: a model that is not ready is
    ///   reported, and chat requests fail with 503 until it is.
    /// </summary>
    public sealed class TinyCopilotPlusBackend
    {
        public const string ModelId = "tinycopilotplus";
        private const string ProtocolVersion = "0";
        private const string AliasName = "welsonjs-tinycopilotplus.exe";
        private const int MaxStarts = 3;
        private static readonly TimeSpan StartWindow = TimeSpan.FromMinutes(10);
        private static readonly TimeSpan InitializeTimeout = TimeSpan.FromSeconds(60);
        private static readonly TimeSpan ShutdownTimeout = TimeSpan.FromSeconds(3);
        private static readonly TimeSpan CancelGrace = TimeSpan.FromSeconds(15);
        private const int KeptErrorLines = 20;

        private readonly ILogger _logger;
        private readonly object _sync = new object();
        private readonly SemaphoreSlim _startLock = new SemaphoreSlim(1, 1);
        private Task _startTask;   // the start in progress, shared by the requests that wait for it
        private readonly SemaphoreSlim _writeLock = new SemaphoreSlim(1, 1);
        private readonly Dictionary<long, TaskCompletionSource<Dictionary<string, object>>> _pending =
            new Dictionary<long, TaskCompletionSource<Dictionary<string, object>>>();
        private readonly Queue<DateTime> _starts = new Queue<DateTime>();
        private readonly Queue<string> _errorLines = new Queue<string>();
        private Process _process;
        private StreamWriter _input;
        private bool _initialized;
        private bool _stopped;
        private long _nextId;
        private Dictionary<string, object> _model;
        private bool _supportsStreaming;
        private bool _supportsCancel;
        private bool _supportsStructuredOutput;
        private readonly Dictionary<string, Action<string>> _deltaHandlers = new Dictionary<string, Action<string>>();

        public TinyCopilotPlusBackend(ILogger logger)
        {
            _logger = logger;
        }

        public static bool IsModel(string model)
        {
            return string.Equals(model, ModelId, StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>
        /// The helper to start: the TinyCopilotPlusPath setting; else the execution alias of a loose
        /// (development) package when it is registered; else TinyCopilotPlus.exe installed by the setup
        /// component tinycopilotplus (&lt;app&gt;\tinycopilotplus, which its identity package gives package
        /// identity when the exe is started directly). When none exists, the alias path, for messages.
        /// </summary>
        public static string ExecutablePath
        {
            get
            {
                string configured = (Program.GetAppConfig("TinyCopilotPlusPath") ?? "").Trim();
                if (configured.Length > 0) return Environment.ExpandEnvironmentVariables(configured);

                string alias = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "Microsoft", "WindowsApps", AliasName);
                if (File.Exists(alias)) return alias;

                foreach (string installed in InstalledExecutableCandidates())
                {
                    if (File.Exists(installed)) return installed;
                }
                return alias;
            }
        }

        /// <summary>Where the setup installs TinyCopilotPlus.exe: &lt;app&gt;\tinycopilotplus.</summary>
        private static IEnumerable<string> InstalledExecutableCandidates()
        {
            // The setup installs the launcher in <app>\bin\x86.
            string fromLauncher = null;
            try
            {
                fromLauncher = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,
                    "..", "..", "tinycopilotplus", "TinyCopilotPlus.exe"));
            }
            catch (Exception) { }
            if (fromLauncher != null) yield return fromLauncher;

            // The setup's fixed folder, for a launcher started from another place.
            string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            if (string.IsNullOrEmpty(programFiles)) programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            if (!string.IsNullOrEmpty(programFiles))
                yield return Path.Combine(programFiles, "WelsonJS", "tinycopilotplus", "TinyCopilotPlus.exe");
        }

        /// <summary>True when the helper's package (its execution alias) is registered.</summary>
        public static bool IsInstalled
        {
            get
            {
                try { return File.Exists(ExecutablePath); }
                catch (Exception) { return false; }
            }
        }

        private bool IsRunning
        {
            get
            {
                lock (_sync) return _process != null && _initialized && !_process.HasExited;
            }
        }

        /// <summary>
        /// The model as models.list reports it ({id, readyState, supported, displayName?,
        /// modelVersion?}), or null when the helper is not installed or does not answer within
        /// <paramref name="wait"/>. A start that takes longer goes on in the background.
        /// </summary>
        public async Task<Dictionary<string, object>> GetModelAsync(TimeSpan wait)
        {
            if (!IsInstalled) return null;
            Task<Dictionary<string, object>> list = ListModelAsync();
            Task finished = await Task.WhenAny(list, Task.Delay(wait)).ConfigureAwait(false);
            if (finished == list && list.Status == TaskStatus.RanToCompletion) return list.Result;

            // Observe a later failure, so it is logged once and not left unobserved.
            _ = list.ContinueWith(t => _logger.Warn("[TinyCopilotPlus] models.list failed: " + t.Exception.GetBaseException().Message),
                TaskContinuationOptions.OnlyOnFaulted);
            lock (_sync) return IsRunningUnlocked() ? _model : null;
        }

        private async Task<Dictionary<string, object>> ListModelAsync()
        {
            Dictionary<string, object> result = await CallAsync("models.list", new Dictionary<string, object>(), InitializeTimeout, CancellationToken.None).ConfigureAwait(false);
            object value;
            object[] models = result.TryGetValue("models", out value) ? value as object[] : null;
            Dictionary<string, object> model = models?.OfType<Dictionary<string, object>>()
                .FirstOrDefault(m => m.TryGetValue("id", out object id) && IsModel(id as string));
            if (model != null) lock (_sync) _model = model;
            return model;
        }

        /// <summary>
        /// Runs chat.generate with the given parameters (requestId, model, messages, and the
        /// optional sampling parameters) and returns its result ({requestId, model, text,
        /// finish_reason}). Throws TinyCopilotPlusException for a JSON-RPC error.
        ///
        /// With <paramref name="onDelta"/>, the request is streamed when the helper supports it:
        /// onDelta receives each chat.delta, in order, on the helper's output thread (keep it
        /// short). The result's text is the whole response; a delta that Windows reported after
        /// the generation finished is only in the result, so compare it with what was received.
        ///
        /// When <paramref name="cancellationToken"/> is cancelled, a helper that reports "cancel"
        /// (0.2.0 and later) is sent "cancel" for the request, and the result (finish_reason
        /// "cancelled", with the text so far) is still awaited for CancelGrace; a helper that does
        /// not answer by then gives a TimeoutException. A helper without "cancel" is sent nothing:
        /// its request keeps running, and a TimeoutException says so after CancelGrace.
        /// </summary>
        public async Task<Dictionary<string, object>> GenerateAsync(Dictionary<string, object> parameters, Action<string> onDelta,
            CancellationToken cancellationToken)
        {
            if (parameters == null) throw new ArgumentNullException(nameof(parameters));
            string requestId = parameters.TryGetValue("requestId", out object id) ? id as string : null;
            if (string.IsNullOrEmpty(requestId)) throw new ArgumentException("requestId is required.");

            await EnsureStartedAsync(cancellationToken).ConfigureAwait(false);
            bool streaming, cancel;
            lock (_sync)
            {
                // response_format goes only to a helper that reports structuredOutput (0.3.0 and
                // later); without it, the answer would not be the JSON the client asked for.
                // {"type":"text"} is the default answer, so it is left out instead.
                object format;
                if (!_supportsStructuredOutput && parameters.TryGetValue("response_format", out format))
                {
                    var formatObject = format as Dictionary<string, object>;
                    object formatType = null;
                    if (formatObject != null && formatObject.Count == 1 && formatObject.TryGetValue("type", out formatType) && "text".Equals(formatType))
                        parameters.Remove("response_format");
                    else throw new ArgumentException("This TinyCopilotPlus helper does not support \"response_format\" (it needs version 0.3.0 or later); update it.");
                }
                streaming = onDelta != null && _supportsStreaming;
                cancel = _supportsCancel;
                if (streaming) _deltaHandlers[requestId] = onDelta;
            }
            parameters["stream"] = streaming;

            try
            {
                Task<Dictionary<string, object>> generate = SendAsync("chat.generate", parameters, Timeout.InfiniteTimeSpan, CancellationToken.None);
                var cancelled = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                using (cancellationToken.Register(() => cancelled.TrySetResult(true)))
                {
                    if (await Task.WhenAny(generate, cancelled.Task).ConfigureAwait(false) == generate)
                        return await generate.ConfigureAwait(false);
                }

                // Cancelled here: stop the generation in the helper, then wait for its result.
                if (cancel) _ = CancelInHelperAsync(requestId);
                if (await Task.WhenAny(generate, Task.Delay(CancelGrace)).ConfigureAwait(false) == generate)
                    return await generate.ConfigureAwait(false);
                _ = generate.ContinueWith(t => { var ignored = t.Exception; }, TaskContinuationOptions.OnlyOnFaulted);
                throw new TimeoutException(cancel
                    ? "TinyCopilotPlus did not stop the cancelled request in time."
                    : "TinyCopilotPlus does not support cancel; the request keeps running in the helper.");
            }
            finally
            {
                if (streaming) lock (_sync) _deltaHandlers.Remove(requestId);
            }
        }

        private async Task CancelInHelperAsync(string requestId)
        {
            try
            {
                await SendAsync("cancel", new Dictionary<string, object> { ["requestId"] = requestId }, CancelGrace, CancellationToken.None).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                _logger.Debug("[TinyCopilotPlus] cancel failed: " + ex.Message);
            }
        }

        /// <summary>Sends "shutdown" and ends the helper if it does not exit in time. Called when the launcher exits.</summary>
        public void Shutdown()
        {
            Process process;
            StreamWriter input;
            lock (_sync)
            {
                _stopped = true;
                process = _process;
                input = _input;
            }
            if (process == null) return;

            try
            {
                if (!process.HasExited && input != null)
                {
                    string line = JsonCodec.Serialize(new Dictionary<string, object>
                    {
                        ["jsonrpc"] = "2.0",
                        ["id"] = Interlocked.Increment(ref _nextId),
                        ["method"] = "shutdown",
                        ["params"] = new Dictionary<string, object>()
                    });
                    // The helper reads it at once (its stdin has a reader thread), but runs shutdown
                    // on its worker after the running request; the wait below ends it then.
                    Task write = Task.Run(async () =>
                    {
                        await _writeLock.WaitAsync().ConfigureAwait(false);
                        try { await input.WriteAsync(line + "\n").ConfigureAwait(false); await input.FlushAsync().ConfigureAwait(false); }
                        finally { _writeLock.Release(); }
                    });
                    write.Wait(ShutdownTimeout);
                }
                if (!process.WaitForExit((int)ShutdownTimeout.TotalMilliseconds)) process.Kill();
            }
            catch (Exception ex)
            {
                // Already exited, or the pipe closed; the job object ends it in any case.
                _logger.Debug("[TinyCopilotPlus] Shutdown: " + ex.Message);
                try { if (!process.HasExited) process.Kill(); } catch (Exception) { }
            }
        }

        private async Task<Dictionary<string, object>> CallAsync(string method, Dictionary<string, object> parameters,
            TimeSpan timeout, CancellationToken cancellationToken)
        {
            await EnsureStartedAsync(cancellationToken).ConfigureAwait(false);
            return await SendAsync(method, parameters, timeout, cancellationToken).ConfigureAwait(false);
        }

        private async Task<Dictionary<string, object>> SendAsync(string method, Dictionary<string, object> parameters,
            TimeSpan timeout, CancellationToken cancellationToken)
        {
            long id = Interlocked.Increment(ref _nextId);
            var completion = new TaskCompletionSource<Dictionary<string, object>>(TaskCreationOptions.RunContinuationsAsynchronously);
            string line = JsonCodec.Serialize(new Dictionary<string, object>
            {
                ["jsonrpc"] = "2.0",
                ["id"] = id,
                ["method"] = method,
                ["params"] = parameters ?? new Dictionary<string, object>()
            });

            StreamWriter input;
            lock (_sync)
            {
                if (_process == null || _input == null) throw new IOException("TinyCopilotPlus is not running.");
                input = _input;
                _pending[id] = completion;
            }

            try
            {
                // The helper reads stdin on a reader thread of its own and answers cancel at once;
                // only its worker runs one request at a time. Lines are written one at a time so
                // that two requests never interleave on the pipe.
                await _writeLock.WaitAsync(cancellationToken).ConfigureAwait(false);
                try
                {
                    await input.WriteAsync(line + "\n").ConfigureAwait(false);
                    await input.FlushAsync().ConfigureAwait(false);
                }
                catch (IOException ex)
                {
                    // only a failed write; a helper that exits after it is reported by OnExited
                    throw new IOException("Could not send " + method + " to TinyCopilotPlus: " + ex.Message, ex);
                }
                finally
                {
                    _writeLock.Release();
                }

                using (var timeoutSource = timeout == Timeout.InfiniteTimeSpan ? new CancellationTokenSource() : new CancellationTokenSource(timeout))
                using (var linked = CancellationTokenSource.CreateLinkedTokenSource(timeoutSource.Token, cancellationToken))
                using (linked.Token.Register(() => completion.TrySetCanceled()))
                {
                    try
                    {
                        return await completion.Task.ConfigureAwait(false);
                    }
                    catch (OperationCanceledException) when (timeoutSource.IsCancellationRequested && !cancellationToken.IsCancellationRequested)
                    {
                        throw new TimeoutException("TinyCopilotPlus did not answer " + method + " in time.");
                    }
                }
            }
            finally
            {
                lock (_sync) _pending.Remove(id);
            }
        }

        // One start is shared by every request that needs it, and each request waits for it with
        // its own token: a request that is cancelled returns at once (and sends nothing), while the
        // start goes on for the others, so a helper that is starting fine is not ended and does not
        // use another of its MaxStarts. The start has its own limit, InitializeTimeout.
        private async Task EnsureStartedAsync(CancellationToken cancellationToken)
        {
            if (IsRunning) return;
            Task start;
            lock (_sync)
            {
                if (_startTask == null || _startTask.IsCompleted)
                {
                    _startTask = StartAsync();
                    // observed here, so a start nobody waits for any more does not leave an unobserved exception
                    _startTask.ContinueWith(t => { var unused = t.Exception; }, TaskContinuationOptions.OnlyOnFaulted);
                }
                start = _startTask;
            }
            if (cancellationToken.CanBeCanceled)
            {
                var cancelled = new TaskCompletionSource<bool>();
                using (cancellationToken.Register(() => cancelled.TrySetResult(true)))
                {
                    if (await Task.WhenAny(start, cancelled.Task).ConfigureAwait(false) != start)
                        cancellationToken.ThrowIfCancellationRequested();
                }
            }
            await start.ConfigureAwait(false);
        }

        private async Task StartAsync()
        {
            await _startLock.WaitAsync().ConfigureAwait(false);
            try
            {
                if (IsRunning) return;
                string path = ExecutablePath;
                if (!File.Exists(path))
                    throw new FileNotFoundException("TinyCopilotPlus is not installed (" + path + " is missing). Register its package to use the model '" + ModelId + "'.", path);
                lock (_sync)
                {
                    if (_stopped) throw new InvalidOperationException("The launcher is shutting down.");
                    DateTime now = DateTime.UtcNow;
                    while (_starts.Count > 0 && now - _starts.Peek() > StartWindow) _starts.Dequeue();
                    if (_starts.Count >= MaxStarts)
                        throw new InvalidOperationException("TinyCopilotPlus stopped " + _starts.Count + " times in " + StartWindow.TotalMinutes +
                            " minutes and is not started again until " + (_starts.Peek() + StartWindow).ToLocalTime().ToString("HH:mm") + "." + LastErrors());
                    _starts.Enqueue(now);
                }

                Start(path);
                try
                {
                    // not a request's token: the start is shared (see EnsureStartedAsync)
                    Dictionary<string, object> result = await SendAsync("initialize",
                        new Dictionary<string, object> { ["protocolVersion"] = ProtocolVersion }, InitializeTimeout, CancellationToken.None).ConfigureAwait(false);
                    object value;
                    if (!(result.TryGetValue("protocolVersion", out value) && ProtocolVersion.Equals(value)))
                        throw new InvalidOperationException("TinyCopilotPlus answered an unexpected protocol version.");
                    var capabilities = result.TryGetValue("capabilities", out value) ? value as Dictionary<string, object> : null;
                    object[] models = capabilities != null && capabilities.TryGetValue("models", out value) ? value as object[] : null;
                    lock (_sync)
                    {
                        _model = models?.OfType<Dictionary<string, object>>().FirstOrDefault(m => m.TryGetValue("id", out object id) && IsModel(id as string));
                        _supportsStreaming = capabilities != null && capabilities.TryGetValue("streaming", out value) && true.Equals(value);
                        _supportsCancel = capabilities != null && capabilities.TryGetValue("cancel", out value) && true.Equals(value);
                        _supportsStructuredOutput = capabilities != null && capabilities.TryGetValue("structuredOutput", out value) && true.Equals(value);
                        _initialized = true;
                    }
                    _logger.Info("[TinyCopilotPlus] Started (" + DescribeModel(_model) + ").");
                }
                catch (Exception)
                {
                    StopProcess();
                    throw;
                }
            }
            finally
            {
                _startLock.Release();
            }
        }

        private void Start(string path)
        {
            var startInfo = new ProcessStartInfo(path)
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = new UTF8Encoding(false),
                StandardErrorEncoding = new UTF8Encoding(false),
                WorkingDirectory = Path.GetDirectoryName(path) ?? ""
            };
            var process = new Process { StartInfo = startInfo };
            if (!process.Start()) throw new InvalidOperationException("TinyCopilotPlus did not start.");
            try
            {
                ChildProcessJob.Add(process);
            }
            catch (Exception ex)
            {
                // The launcher still stops it in Shutdown; only an abnormal exit would leave it running.
                _logger.Warn("[TinyCopilotPlus] Could not add the helper to the launcher's job object: " + ex.Message);
            }

            // .NET Framework has no StandardInputEncoding: write UTF-8 without a BOM to the pipe directly.
            var input = new StreamWriter(process.StandardInput.BaseStream, new UTF8Encoding(false)) { AutoFlush = false };
            List<TaskCompletionSource<Dictionary<string, object>>> stale;
            lock (_sync)
            {
                // Requests still waiting belong to a helper that exited before its OnExited ran;
                // that OnExited finds itself replaced and leaves them, so they fail here.
                stale = _pending.Values.ToList();
                _pending.Clear();
                _process = process;
                _input = input;
                _initialized = false;
                _errorLines.Clear();
            }
            var exited = new IOException("TinyCopilotPlus exited before it answered.");
            foreach (TaskCompletionSource<Dictionary<string, object>> completion in stale) completion.TrySetException(exited);
            Task.Run(() => ReadOutputAsync(process));
            Task.Run(() => ReadErrorsAsync(process));
        }

        private async Task ReadOutputAsync(Process process)
        {
            try
            {
                string line;
                while ((line = await process.StandardOutput.ReadLineAsync().ConfigureAwait(false)) != null)
                {
                    if (line.Length > 0) HandleLine(line);
                }
            }
            catch (Exception ex)
            {
                _logger.Debug("[TinyCopilotPlus] Output closed: " + ex.Message);
            }
            OnExited(process);
        }

        private void HandleLine(string line)
        {
            Dictionary<string, object> message;
            try
            {
                message = JsonCodec.DeserializeObject(line);
            }
            catch (Exception)
            {
                _logger.Warn("[TinyCopilotPlus] Ignored a line that is not a JSON object.");
                return;
            }

            object value;
            if (!message.TryGetValue("id", out value) || !(value is int || value is long))
            {
                if (message.TryGetValue("method", out value) && "chat.delta".Equals(value))
                {
                    HandleDelta(message.TryGetValue("params", out value) ? value as Dictionary<string, object> : null);
                    return;
                }
                // model.progress belongs to a later protocol milestone.
                if (message.TryGetValue("method", out value)) _logger.Debug("[TinyCopilotPlus] Ignored notification " + value + ".");
                else if (message.ContainsKey("error")) _logger.Warn("[TinyCopilotPlus] " + ErrorMessage(message["error"] as Dictionary<string, object>));
                return;
            }

            TaskCompletionSource<Dictionary<string, object>> completion;
            lock (_sync)
            {
                if (!_pending.TryGetValue(Convert.ToInt64(value), out completion)) return;   // timed out or cancelled
            }

            var error = message.TryGetValue("error", out value) ? value as Dictionary<string, object> : null;
            if (error != null)
            {
                object code;
                int errorCode = error.TryGetValue("code", out code) && (code is int || code is long) ? Convert.ToInt32(code) : -32000;
                completion.TrySetException(new TinyCopilotPlusException(errorCode, ErrorMessage(error),
                    error.TryGetValue("data", out value) ? value as Dictionary<string, object> : null));
            }
            else
            {
                completion.TrySetResult(message.TryGetValue("result", out value) && value is Dictionary<string, object>
                    ? (Dictionary<string, object>)value
                    : new Dictionary<string, object>());
            }
        }

        // chat.delta {requestId, delta}: passed to the request's handler, in the order received.
        // A delta of a request that is no longer waiting (cancelled, timed out) is dropped.
        private void HandleDelta(Dictionary<string, object> parameters)
        {
            object value;
            string requestId = parameters != null && parameters.TryGetValue("requestId", out value) ? value as string : null;
            string delta = parameters != null && parameters.TryGetValue("delta", out value) ? value as string : null;
            if (requestId == null || string.IsNullOrEmpty(delta)) return;

            Action<string> handler;
            lock (_sync)
            {
                if (!_deltaHandlers.TryGetValue(requestId, out handler)) return;
            }
            try
            {
                handler(delta);
            }
            catch (Exception ex)
            {
                _logger.Warn("[TinyCopilotPlus] A delta handler failed: " + ex.Message);
            }
        }

        private async Task ReadErrorsAsync(Process process)
        {
            try
            {
                string line;
                while ((line = await process.StandardError.ReadLineAsync().ConfigureAwait(false)) != null)
                {
                    if (line.Length == 0) continue;
                    lock (_sync)
                    {
                        _errorLines.Enqueue(line);
                        while (_errorLines.Count > KeptErrorLines) _errorLines.Dequeue();
                    }
                    _logger.Warn("[TinyCopilotPlus] " + line);
                }
            }
            catch (Exception)
            {
                // The process ended.
            }
        }

        private void OnExited(Process process)
        {
            List<TaskCompletionSource<Dictionary<string, object>>> pending;
            string exitCode = "";
            try
            {
                if (process.WaitForExit(2000)) exitCode = " with exit code " + process.ExitCode;
            }
            catch (Exception) { }

            lock (_sync)
            {
                if (!ReferenceEquals(_process, process))
                {
                    // A process that failed to initialize and has already been replaced.
                    process.Dispose();
                    return;
                }
                _process = null;
                _input = null;
                _initialized = false;
                pending = _pending.Values.ToList();
                _pending.Clear();
                if (!_stopped) _logger.Warn("[TinyCopilotPlus] The helper exited" + exitCode + "." + LastErrors());
            }
            var error = new IOException("TinyCopilotPlus exited" + exitCode + " before it answered.");
            foreach (TaskCompletionSource<Dictionary<string, object>> completion in pending) completion.TrySetException(error);
            process.Dispose();
        }

        private void StopProcess()
        {
            Process process;
            lock (_sync) process = _process;
            if (process == null) return;
            try { if (!process.HasExited) process.Kill(); }
            catch (Exception ex) { _logger.Debug("[TinyCopilotPlus] Could not end the helper: " + ex.Message); }
        }

        private bool IsRunningUnlocked()
        {
            return _process != null && _initialized && !_process.HasExited;
        }

        // The helper's last diagnostic lines, for an error message (they never contain prompts).
        private string LastErrors()
        {
            return _errorLines.Count == 0 ? "" : " Last messages: " + string.Join(" | ", _errorLines);
        }

        private static string ErrorMessage(Dictionary<string, object> error)
        {
            object message;
            return error != null && error.TryGetValue("message", out message) && message is string
                ? (string)message
                : "TinyCopilotPlus returned an error.";
        }

        /// <summary>
        /// The model's name for v1/models: the Windows model name when the helper reports one
        /// (Windows may report an empty name), otherwise a generic name. The ready state is not
        /// part of it; v1/models gives it separately.
        /// </summary>
        public static string ModelName(Dictionary<string, object> model)
        {
            object value;
            string name = model != null && model.TryGetValue("displayName", out value) ? value as string : null;
            return string.IsNullOrWhiteSpace(name) ? "Windows AI language model" : name;
        }

        /// <summary>The model's name and ready state, for the launcher's log.</summary>
        public static string DescribeModel(Dictionary<string, object> model)
        {
            if (model == null) return "no model reported";
            object value;
            string state = model.TryGetValue("readyState", out value) ? value as string : null;
            return ModelName(model) + (state != null ? ", " + state : "");
        }
    }
}
