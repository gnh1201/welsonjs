// LlamaCppRouter.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

namespace WelsonJS.Launcher
{
    /// <summary>
    /// The launcher's single llama-server, run in router mode (model hot swap).
    ///
    /// The router is started on first use on a launcher-allocated localhost port, with
    /// --models-dir %APPDATA%\WelsonJS: each folder there that holds a .gguf file is a
    /// model named after the folder, which is the installer component name (for example
    /// hy_mt2_1_8b_1_25bit). Every request names its model; the router loads it on
    /// demand and unloads the least recently used model when more than
    /// LlamaCppModelsMax models are loaded. The editor, the LLM guard and
    /// lib/llamacpp.js all share this one router.
    ///
    /// The process itself (port, start, readiness, job object, output, stop) is a
    /// LocalServerProcess, the same as every local server the launcher runs.
    ///
    /// NPU: when LlamaCppNpu is auto (the default) and the installed llama-server lists
    /// an NPU device (a Hexagon HTP device, from a llama.cpp build with the ggml-hexagon
    /// backend; the published WelsonJS builds have none), the models of LlamaCppNpuModels
    /// are started on it (--models-preset: device and n-gpu-layers for those models only).
    /// A model that fails to load there is marked and loaded again on the CPU, which
    /// restarts the router. Other models stay on the CPU: the NPU has no kernels for
    /// STQ1_0 and I2_S, so those models run slower on it.
    /// </summary>
    public sealed class LlamaCppRouter
    {
        private static readonly TimeSpan LoadTimeout = TimeSpan.FromSeconds(180);
        /// <summary>
        /// The time for a load request: a model that fails on the NPU is loaded again on the
        /// CPU, so two load timeouts (3 minutes each), the device listing (30 seconds) and the
        /// starts of the router (1 minute each).
        /// </summary>
        public static readonly TimeSpan LoadRequestTimeout = TimeSpan.FromMinutes(12);
        private const int MaxLoadAttempts = 5;
        private static readonly TimeSpan ListDevicesTimeout = TimeSpan.FromSeconds(30);
        private static readonly Regex ModelNamePattern = new Regex(@"^[A-Za-z0-9][A-Za-z0-9_.\-]{0,127}$");
        // A device line of llama-server --list-devices, for example "  HTP0: Hexagon (0 MiB, 0 MiB free)"
        private static readonly Regex NpuDevicePattern = new Regex(@"^\s*(HTP\d+):", RegexOptions.Multiline);

        // Generation on a CPU can take minutes; each call is bounded by the caller's token.
        private static readonly HttpClient Http = new HttpClient { Timeout = Timeout.InfiniteTimeSpan };

        private const string HtpLibDirVariable = "GGML_HEXAGON_LIBHTP_DIR";

        private readonly LocalServerProcess _server;
        private readonly LocalServerOptions _serverOptions;
        private readonly object _npuSync = new object();
        private readonly HashSet<string> _npuFailedModels = new HashSet<string>(StringComparer.Ordinal);
        private HashSet<string> _npuStartedModels = new HashSet<string>(StringComparer.Ordinal);
        private bool _npuDetected;
        private string _npuDevice;
        private string _npuDetectError;

        public LlamaCppRouter(LocalServerRegistry registry)
        {
            _serverOptions = new LocalServerOptions
            {
                Name = "llama-server",
                ExecutablePath = ExecutablePath,
                MissingExecutableMessage = "llama-server.exe was not found (install the setup component llamacpp).",
                // Read at every start, so changed settings apply after a restart of the router.
                BuildArguments = (host, port) =>
                {
                    var arguments = new List<string>
                    {
                        "--host", host,
                        "--port", port.ToString(),
                        "--models-dir", ModelsDirectory,
                        "--models-max", ModelsMax.ToString(),
                        "--ctx-size", ContextSize.ToString()
                    };
                    arguments.AddRange(NpuArguments());
                    return arguments;
                },
                ReadyPath = "/health",
                ReadyTimeout = TimeSpan.FromSeconds(60)
            };
            _server = new LocalServerProcess(_serverOptions);
            if (registry != null) registry.Register(_server);
        }

        /// <summary>
        /// Whether the router may use an NPU (LlamaCppNpu: auto, the default, or off). Any
        /// other value, such as false or disabled, counts as off.
        /// </summary>
        public static bool NpuEnabled
        {
            get
            {
                return string.Equals((Program.GetAppConfig("LlamaCppNpu") ?? "auto").Trim(), "auto", StringComparison.OrdinalIgnoreCase);
            }
        }

        /// <summary>The models started on the NPU when one is found (LlamaCppNpuModels, comma-separated).</summary>
        public static IList<string> NpuModels
        {
            get
            {
                string value = Program.GetAppConfig("LlamaCppNpuModels") ?? "";
                return value.Split(',').Select(m => m.Trim()).Where(m => m.Length > 0 && ModelNamePattern.IsMatch(m)).Distinct().ToList();
            }
        }

        /// <summary>The folder the router reads models from (%APPDATA%\WelsonJS).</summary>
        public static string ModelsDirectory
        {
            get { return Program.GetAppDataPath(); }
        }

        /// <summary>The installed llama-server.exe.</summary>
        public static string ExecutablePath
        {
            get { return Path.Combine(Program.GetAppDataPath(), "llamacpp", "llama-server.exe"); }
        }

        /// <summary>Maximum number of models loaded at once (LlamaCppModelsMax, default 3).</summary>
        public static int ModelsMax
        {
            get { return GetIntSetting("LlamaCppModelsMax", 3, 0); }
        }

        /// <summary>Context size passed to every model instance (LlamaCppContextSize, default 8192).</summary>
        public static int ContextSize
        {
            get { return GetIntSetting("LlamaCppContextSize", 8192, 512); }
        }

        /// <summary>
        /// Checks a model name. A name selects a folder under ModelsDirectory, so only
        /// letters, digits, '_', '.' and '-' are accepted.
        /// </summary>
        public static string ValidateModelName(string name)
        {
            if (string.IsNullOrWhiteSpace(name))
                throw new ArgumentException("A model name is required (the installer component, for example hy_mt2_1_8b_1_25bit).");
            name = name.Trim();
            if (!ModelNamePattern.IsMatch(name))
                throw new ArgumentException("Invalid model name: " + name);
            return name;
        }

        /// <summary>
        /// The GGUF file the router uses for a model, found as the router finds it: a
        /// non-mmproj .gguf directly inside ModelsDirectory\name. Null when not installed.
        /// </summary>
        public static string FindModelFile(string name)
        {
            string folder = Path.Combine(ModelsDirectory, ValidateModelName(name));
            if (!Directory.Exists(folder)) return null;
            return Directory.GetFiles(folder, "*.gguf")
                .Where(f => Path.GetFileName(f).IndexOf("mmproj", StringComparison.OrdinalIgnoreCase) < 0)
                .OrderBy(f => f, StringComparer.OrdinalIgnoreCase)
                .FirstOrDefault();
        }

        /// <summary>Throws a clear error when a model is not installed.</summary>
        public static void EnsureInstalled(string name)
        {
            if (FindModelFile(name) == null)
                throw new FileNotFoundException("The llama.cpp model '" + name + "' is not installed: no .gguf file in " +
                    Path.Combine(ModelsDirectory, name) + " (install the setup component llamacpp\\" + name + ").");
        }

        /// <summary>The router process state (null values when it is not running).</summary>
        public Dictionary<string, object> Status()
        {
            Dictionary<string, object> status = _server.Status();
            status["modelsDirectory"] = ModelsDirectory;
            status["modelsMax"] = ModelsMax;
            status["contextSize"] = ContextSize;
            lock (_npuSync)
            {
                status["npu"] = new Dictionary<string, object>
                {
                    ["enabled"] = NpuEnabled,
                    ["detected"] = _npuDetected,
                    ["device"] = _npuDevice,
                    ["error"] = _npuDetectError,
                    ["models"] = NpuModels.ToArray(),
                    // the models the running router (or its last start) runs on the NPU
                    ["startedModels"] = _npuStartedModels.OrderBy(m => m, StringComparer.Ordinal).ToArray(),
                    ["failedModels"] = _npuFailedModels.OrderBy(m => m, StringComparer.Ordinal).ToArray()
                };
            }
            return status;
        }

        /// <summary>Starts the router if needed and returns its base URL.</summary>
        public Task<string> EnsureStartedAsync(CancellationToken token)
        {
            return _server.EnsureStartedAsync(token);
        }

        /// <summary>The router's model list (GET /models), as returned by llama-server.</summary>
        public async Task<object[]> ListModelsAsync(CancellationToken token)
        {
            return await ListModelsAsync(await EnsureStartedAsync(token), token);
        }

        private static async Task<object[]> ListModelsAsync(string baseUrl, CancellationToken token)
        {
            using (HttpResponseMessage response = await Http.GetAsync(baseUrl + "/models", token))
            {
                string text = await response.Content.ReadAsStringAsync();
                if (!response.IsSuccessStatusCode)
                    throw new InvalidOperationException("llama-server /models failed with HTTP " + (int)response.StatusCode + ": " + text);
                Dictionary<string, object> result = JsonCodec.DeserializeObject(text);
                object data;
                return result.TryGetValue("data", out data) && data is object[] ? (object[])data : new object[0];
            }
        }

        /// <summary>
        /// Loads a model and waits until it can serve. Requests also load a model on
        /// demand; loading first gives a clear error (for example the instance's exit
        /// code) instead of a failed request.
        /// </summary>
        public async Task<Dictionary<string, object>> LoadAsync(string name, CancellationToken token)
        {
            name = ValidateModelName(name);
            EnsureInstalled(name);
            int stops = _server.StopCount;
            for (int attempt = 1; ; attempt++)
            {
                int start = 0;
                try
                {
                    await EnsureStartedAsync(token);
                    start = _server.StartCount;
                    try
                    {
                        return await LoadOnceAsync(name, start, token);
                    }
                    catch (HttpRequestException)
                    {
                        // The connection of an exiting router can close just before its process ends.
                        for (int i = 0; i < 10 && _server.IsCurrent(start); i++) await Task.Delay(100, token);
                        throw;
                    }
                }
                catch (Exception ex) when (attempt < MaxLoadAttempts && stops == _server.StopCount && IsRouterGone(start, ex) &&
                                           (_server.WasReplaced(start) || !IsStartedOnNpu(name)))
                {
                    // The router was replaced while this model loaded (another model failed on
                    // the NPU), or it exited while this model loaded on the CPU, so this is not
                    // a failure of the model: load it on the new one.
                    Trace.TraceInformation("llama-server was restarted while '" + name + "' loaded; loading it again.");
                }
                catch (Exception ex) when (stops == _server.StopCount && IsStartedOnNpu(name) &&
                                           (ex is ModelLoadException || ex is LocalServerExitedException || ex is TimeoutException || IsRouterGone(start, ex)))
                {
                    // Try the CPU: mark the model, so the next start leaves it out of the NPU
                    // preset, and restart the router (it reads the preset when it starts).
                    lock (_npuSync) _npuFailedModels.Add(name);
                    Trace.TraceWarning("llama-server could not load '" + name + "' on the NPU (" + ex.Message + "); loading it on the CPU.");
                    _server.Stop(start);
                }
            }
        }

        // Whether a load failed because the router process of that start ended.
        private bool IsRouterGone(int start, Exception ex)
        {
            return start != 0 && !_server.IsCurrent(start) &&
                (ex is HttpRequestException || ex is InvalidOperationException || ex is TimeoutException);
        }

        // Loads a model on the router process of one start (LocalServerProcess.StartCount).
        private async Task<Dictionary<string, object>> LoadOnceAsync(string name, int start, CancellationToken token)
        {
            string baseUrl = BaseUrl;

            Dictionary<string, object> model = await FindModelAsync(baseUrl, name, token);
            if (model == null)
                throw new InvalidOperationException("llama-server does not list the model '" + name + "'. Restart the launcher after installing a model.");

            if (StatusValue(model) == "loaded") return model;
            if (StatusValue(model) == "unloaded" || StatusValue(model) == "sleeping")
            {
                await PostAsync(baseUrl + "/models/load", new Dictionary<string, object> { ["model"] = name }, token, allowAlreadyRunning: true);
            }

            DateTime deadline = DateTime.UtcNow + LoadTimeout;
            while (true)
            {
                await Task.Delay(300, token);
                if (!_server.IsCurrent(start))
                    throw new InvalidOperationException("llama-server was stopped while the model '" + name + "' loaded.");
                model = await FindModelAsync(baseUrl, name, token);
                string status = model == null ? null : StatusValue(model);
                if (status == "loaded") return model;
                if (status == "unloaded" && IsFailed(model))
                    throw new ModelLoadException("llama-server could not load the model '" + name + "' (exit code " + ExitCode(model) + ").");
                if (DateTime.UtcNow > deadline)
                    throw new TimeoutException("The model '" + name + "' was not loaded in " + LoadTimeout.TotalSeconds + " seconds.");
            }
        }

        // The model's instance ended while it loaded; other errors (an HTTP error, a model
        // that is not listed) say nothing about the NPU.
        private sealed class ModelLoadException : InvalidOperationException
        {
            public ModelLoadException(string message) : base(message) { }
        }

        /// <summary>Unloads a model. Returns false when it was not loaded.</summary>
        public async Task<bool> UnloadAsync(string name, CancellationToken token)
        {
            name = ValidateModelName(name);
            string baseUrl = _server.BaseUrl;
            if (baseUrl == null) return false;
            Dictionary<string, object> model = await FindModelAsync(baseUrl, name, token);
            if (model == null || StatusValue(model) == "unloaded") return false;
            await PostAsync(baseUrl + "/models/unload", new Dictionary<string, object> { ["model"] = name }, token, allowAlreadyRunning: false);
            return true;
        }

        /// <summary>
        /// Sends an OpenAI-compatible chat completion (non-streaming) to the named model and
        /// returns the llama-server status code and JSON body unchanged.
        /// </summary>
        public async Task<KeyValuePair<int, string>> ChatAsync(string name, Dictionary<string, object> request, CancellationToken token)
        {
            if (request == null) throw new ArgumentNullException(nameof(request));
            name = ValidateModelName(name);
            await LoadAsync(name, token);

            request["model"] = name;
            request["stream"] = false;
            using (var content = new StringContent(JsonCodec.Serialize(request), Encoding.UTF8, "application/json"))
            using (HttpResponseMessage response = await Http.PostAsync(BaseUrl + "/v1/chat/completions", content, token))
            {
                return new KeyValuePair<int, string>((int)response.StatusCode, await response.Content.ReadAsStringAsync());
            }
        }

        /// <summary>Stops the router and every model instance it started (its child processes).</summary>
        public void Stop()
        {
            _server.Stop();
        }

        public void Shutdown()
        {
            Stop();
        }

        // The running router's address; requests are sent after EnsureStartedAsync.
        private string BaseUrl
        {
            get
            {
                string baseUrl = _server.BaseUrl;
                if (baseUrl == null) throw new InvalidOperationException("The llama-server router is not running.");
                return baseUrl;
            }
        }

        private static async Task<Dictionary<string, object>> FindModelAsync(string baseUrl, string name, CancellationToken token)
        {
            foreach (object item in await ListModelsAsync(baseUrl, token))
            {
                var model = item as Dictionary<string, object>;
                object id;
                if (model != null && model.TryGetValue("id", out id) && string.Equals(Convert.ToString(id), name, StringComparison.Ordinal))
                    return model;
            }
            return null;
        }

        private static async Task PostAsync(string url, Dictionary<string, object> body, CancellationToken token, bool allowAlreadyRunning)
        {
            using (var content = new StringContent(JsonCodec.Serialize(body), Encoding.UTF8, "application/json"))
            using (HttpResponseMessage response = await Http.PostAsync(url, content, token))
            {
                if (response.IsSuccessStatusCode) return;
                string text = await response.Content.ReadAsStringAsync();
                // A request may have started loading the model in the meantime.
                if (allowAlreadyRunning && text.IndexOf("already running", StringComparison.OrdinalIgnoreCase) >= 0) return;
                throw new InvalidOperationException("llama-server " + new Uri(url).AbsolutePath + " failed with HTTP " + (int)response.StatusCode + ": " + text);
            }
        }

        private static Dictionary<string, object> StatusObject(Dictionary<string, object> model)
        {
            object status;
            return model.TryGetValue("status", out status) ? status as Dictionary<string, object> : null;
        }

        private static string StatusValue(Dictionary<string, object> model)
        {
            Dictionary<string, object> status = StatusObject(model);
            object value;
            return status != null && status.TryGetValue("value", out value) ? Convert.ToString(value) : null;
        }

        private static bool IsFailed(Dictionary<string, object> model)
        {
            Dictionary<string, object> status = StatusObject(model);
            object failed;
            return status != null && status.TryGetValue("failed", out failed) && true.Equals(failed);
        }

        private static string ExitCode(Dictionary<string, object> model)
        {
            Dictionary<string, object> status = StatusObject(model);
            object code;
            return status != null && status.TryGetValue("exit_code", out code) ? Convert.ToString(code) : "unknown";
        }

        private bool IsStartedOnNpu(string name)
        {
            lock (_npuSync) return _npuStartedModels.Contains(name);
        }

        /// <summary>
        /// The router's NPU arguments: --models-preset with a written preset when the
        /// installed llama-server lists an NPU, none when it lists none, and --device none
        /// (every model on the CPU) when LlamaCppNpu is off or the devices could not be
        /// listed. Called at every start of the router.
        /// The NPU is a GPU-type device, which llama-server would offload every model to by
        /// default, so the preset keeps all models on the CPU ([*] device = none) except
        /// the installed LlamaCppNpuModels that have not failed there.
        /// </summary>
        private IList<string> NpuArguments()
        {
            lock (_npuSync) _npuStartedModels = new HashSet<string>(StringComparer.Ordinal);

            _serverOptions.Environment.Remove(HtpLibDirVariable);
            if (!NpuEnabled) return new[] { "--device", "none" };
            string device = DetectNpuDevice();
            if (device == null)
            {
                // Without a device list there may still be an NPU, which llama-server would use.
                lock (_npuSync) return _npuDetectError == null ? new string[0] : new[] { "--device", "none" };
            }

            List<string> candidates;
            lock (_npuSync)
            {
                // a preset section of a model that is not installed would need a model path
                candidates = NpuModels.Where(m => !_npuFailedModels.Contains(m) && IsReadable(m)).ToList();
            }

            if (candidates.Count > 0)
            {
                string htpDir = PrepareHtpLibraryDirectory();
                if (htpDir != null) _serverOptions.Environment[HtpLibDirVariable] = htpDir;
            }

            try
            {
                string folder = Path.Combine(Path.GetTempPath(), "WelsonJS.Launcher");
                Directory.CreateDirectory(folder);
                string path = Path.Combine(folder, "llamacpp-npu.ini");
                var ini = new StringBuilder();
                ini.Append("version = 1\n\n[*]\ndevice = none\n");
                foreach (string model in candidates)
                {
                    ini.Append("\n[").Append(model).Append("]\n");
                    ini.Append("device = ").Append(device).Append('\n');
                    ini.Append("n-gpu-layers = 999\n");
                }
                File.WriteAllText(path, ini.ToString(), new UTF8Encoding(false));
                lock (_npuSync) _npuStartedModels = new HashSet<string>(candidates, StringComparer.Ordinal);
                Trace.TraceInformation("llama-server found the NPU " + device + "; models on it: " +
                    (candidates.Count == 0 ? "none" : string.Join(", ", candidates)) + ".");
                return new[] { "--models-preset", path };
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
            {
                // the command line applies to every model, so this keeps all of them off the NPU
                Trace.TraceWarning("The llama-server NPU preset could not be written; every model runs on the CPU: " + ex.Message);
                return new[] { "--device", "none" };
            }
        }

        // Whether a model is installed; one whose folder cannot be read is left out of the
        // preset instead of failing the start of the router.
        private static bool IsReadable(string model)
        {
            try { return FindModelFile(model) != null; }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
            {
                Trace.TraceWarning("The model '" + model + "' cannot be read and is not started on the NPU: " + ex.Message);
                return false;
            }
        }

        /// <summary>
        /// The NPU libraries (libggml-htp-v*.so, run on the NPU, and their catalog
        /// libggml-htp.cat) must be in a folder whose path is ASCII without spaces: the
        /// FastRPC driver takes a narrow path, and ggml-hexagon skips other folders unless
        /// they have such an 8.3 short name, which the profile folder of a non-ASCII user
        /// name often has not (8.3 names are off on newer volumes). Then this
        /// copies them to %ProgramData%\WelsonJS-llamacpp-htp-SID, a folder only the
        /// current user and SYSTEM can write, and returns it for GGML_HEXAGON_LIBHTP_DIR.
        /// It is directly in %ProgramData%, where users can add folders but not replace those
        /// of others; whoever made a folder in between could replace it.
        /// Returns null when the installed folder works as it is or no copy can be made.
        /// </summary>
        private static string PrepareHtpLibraryDirectory()
        {
            string source = Path.GetDirectoryName(ExecutablePath);
            if (IsUsableHtpPath(source) || IsUsableHtpPath(ShortPath(source))) return null;

            try
            {
                string[] files = Directory.GetFiles(source, "libggml-htp*")
                    .Where(f => f.EndsWith(".so", StringComparison.OrdinalIgnoreCase) || f.EndsWith(".cat", StringComparison.OrdinalIgnoreCase))
                    .ToArray();
                if (files.Length == 0) return null;

                string programData = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
                SecurityIdentifier user = WindowsIdentity.GetCurrent().User;
                string target = Path.Combine(programData, "WelsonJS-llamacpp-htp-" + user.Value);
                if (!IsUsableHtpPath(target))
                {
                    Trace.TraceWarning("The NPU libraries are in a non-ASCII folder and " + target + " cannot hold them; the NPU will not open.");
                    return null;
                }

                if (!Directory.Exists(target))
                {
                    var security = new DirectorySecurity();
                    security.SetAccessRuleProtection(true, false);
                    security.SetOwner(user);
                    foreach (SecurityIdentifier sid in new[] { user, new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null) })
                        security.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.FullControl,
                            InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
                    Directory.CreateDirectory(target, security);
                }
                // a folder made by someone else could hold other libraries
                if (!user.Equals(GetOwnerWithoutFollowingLinks(target)))
                {
                    Trace.TraceWarning(target + " is not owned by the current user; the NPU libraries are not copied there.");
                    return null;
                }

                foreach (string file in files)
                {
                    string copy = Path.Combine(target, Path.GetFileName(file));
                    if (!File.Exists(copy) || !SameContent(file, copy)) File.Copy(file, copy, true);
                }
                // libraries of an earlier llama.cpp build that the installed one does not have
                foreach (string copy in Directory.GetFiles(target, "libggml-htp*"))
                {
                    if (!files.Any(f => string.Equals(Path.GetFileName(f), Path.GetFileName(copy), StringComparison.OrdinalIgnoreCase)))
                        File.Delete(copy);
                }
                return target;
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException || ex is InvalidOperationException ||
                                       ex is NotSupportedException || ex is System.Security.SecurityException || ex is IdentityNotMappedException)
            {
                Trace.TraceWarning("The NPU libraries could not be copied to an ASCII folder: " + ex.Message);
                return null;
            }
        }

        private static bool IsUsableHtpPath(string path)
        {
            return !string.IsNullOrEmpty(path) && path.All(c => c < 0x80 && c != ' ');
        }

        private static string ShortPath(string path)
        {
            var buffer = new StringBuilder(1024);
            uint length = GetShortPathName(path, buffer, (uint)buffer.Capacity);
            return length > 0 && length < buffer.Capacity ? buffer.ToString() : null;
        }

        private static bool SameContent(string a, string b)
        {
            if (new FileInfo(a).Length != new FileInfo(b).Length) return false;
            using (SHA256 sha = SHA256.Create())
            {
                byte[] hashA, hashB;
                using (FileStream fa = File.OpenRead(a)) hashA = sha.ComputeHash(fa);
                using (FileStream fb = File.OpenRead(b)) hashB = sha.ComputeHash(fb);
                return hashA.SequenceEqual(hashB);
            }
        }

        // The owner of the folder itself: for a junction or symbolic link that is the link's
        // owner, not the owner of the folder it points to (which GetAccessControl returns).
        private static SecurityIdentifier GetOwnerWithoutFollowingLinks(string path)
        {
            const uint ReadControl = 0x00020000, ShareAll = 7, OpenExisting = 3;
            const uint BackupSemantics = 0x02000000, OpenReparsePoint = 0x00200000;
            using (SafeFileHandle handle = CreateFile(path, ReadControl, ShareAll, IntPtr.Zero, OpenExisting,
                BackupSemantics | OpenReparsePoint, IntPtr.Zero))
            {
                if (handle.IsInvalid)
                    throw new IOException("Could not open " + path + " (error " + Marshal.GetLastWin32Error() + ").");
                IntPtr owner, group, dacl, sacl, descriptor;
                const int FileObject = 1, OwnerInformation = 1;
                uint error = GetSecurityInfo(handle, FileObject, OwnerInformation, out owner, out group, out dacl, out sacl, out descriptor);
                if (error != 0) throw new IOException("Could not read the owner of " + path + " (error " + error + ").");
                try { return new SecurityIdentifier(owner); }
                finally { LocalFree(descriptor); }
            }
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "CreateFileW")]
        private static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

        [DllImport("advapi32.dll")]
        private static extern uint GetSecurityInfo(SafeFileHandle handle, int objectType, int information,
            out IntPtr owner, out IntPtr group, out IntPtr dacl, out IntPtr sacl, out IntPtr descriptor);

        [DllImport("kernel32.dll")]
        private static extern IntPtr LocalFree(IntPtr memory);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "GetShortPathNameW")]
        private static extern uint GetShortPathName(string longPath, StringBuilder shortPath, uint bufferLength);

        /// <summary>
        /// The first NPU device that the installed llama-server lists (--list-devices), for
        /// example HTP0, or null. Asked once per launcher run.
        /// </summary>
        private string DetectNpuDevice()
        {
            lock (_npuSync)
            {
                if (_npuDetected) return _npuDevice;
            }

            string device = null;
            string error = null;
            try
            {
                var startInfo = new ProcessStartInfo
                {
                    FileName = ExecutablePath,
                    Arguments = "--list-devices",
                    WorkingDirectory = Path.GetDirectoryName(ExecutablePath),
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    StandardOutputEncoding = Encoding.UTF8,
                    StandardErrorEncoding = Encoding.UTF8
                };
                using (Process process = Process.Start(startInfo))
                {
                    // End it with the launcher, like the servers.
                    try { ChildProcessJob.Add(process); }
                    catch (Exception ex) { Trace.TraceWarning("llama-server --list-devices is not in the launcher's job: " + ex.Message); }

                    Task<string> output = process.StandardOutput.ReadToEndAsync();
                    Task<string> errors = process.StandardError.ReadToEndAsync();
                    if (!process.WaitForExit((int)ListDevicesTimeout.TotalMilliseconds))
                    {
                        try { process.Kill(); } catch (InvalidOperationException) { }
                        error = "llama-server --list-devices did not finish in " + ListDevicesTimeout.TotalSeconds + " seconds";
                    }
                    else
                    {
                        Match match = NpuDevicePattern.Match(output.Result + "\n" + errors.Result);
                        if (match.Success) device = match.Groups[1].Value;
                        else if (process.ExitCode != 0) error = "llama-server --list-devices failed with exit code " + process.ExitCode;
                    }
                }
            }
            catch (Exception ex) when (ex is System.ComponentModel.Win32Exception || ex is IOException || ex is InvalidOperationException)
            {
                error = "llama-server --list-devices failed: " + ex.Message;
            }
            if (error != null) Trace.TraceWarning(error + "; every model runs on the CPU.");

            lock (_npuSync)
            {
                _npuDetected = true;
                _npuDevice = device;
                _npuDetectError = error;
            }
            return device;
        }

        private static int GetIntSetting(string key, int fallback, int minimum)
        {
            int value;
            return int.TryParse(Program.GetAppConfig(key), out value) && value >= minimum ? value : fallback;
        }
    }
}
