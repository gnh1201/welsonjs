// TranspilerService.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Namhyeon Go, Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
using System;
using System.Globalization;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

namespace WelsonJS.ManagedObject
{
    // Transpilers registered per file format in transpilers.ini (#586).
    //
    // The service starts no process. app.js asks HasExtension(suffix) in
    // require(); for a registered format it
    //   1. calls Prepare(path): the service finds the entry, verifies the
    //      SHA-256 of the executable (which is required) and keeps it open so
    //      that it cannot be written, renamed or deleted, creates an empty
    //      output folder and returns a TranspilePlan (the verified path, the
    //      arguments, a ready command line, the working directory, the output
    //      file, the timeout and a one-time token);
    //   2. runs the plan with WScript.Shell Exec, stops it with
    //      Exec.Terminate after the timeout and keeps the start of its output;
    //   3. calls Collect(token, exitCode, stdout, stderr[, failure]): the
    //      service reads the output file from the plan's folder only, releases
    //      the executable, deletes the folder and returns a TranspileResult.
    // Dispose(token) gives a plan up without reading anything.
    //
    // A debug callback (a script function) can be passed to Prepare or set
    // with SetDebugCallback; see DebugCallback for when it is called.
    //
    // The configuration is read only from known places, in this order:
    //   1. %APPDATA%\WelsonJS\transpilers.ini
    //   2. <application directory>\transpilers.ini (the folder of app.js,
    //      given to Initialize). A section here replaces a section of the
    //      same name from the first file.
    // There is no runtime registration: a transpiler is added by editing a
    // configuration file, together with its hash.
    [ComVisible(true)]
    [Guid("93a9d77c-764e-42d8-bb30-7c22e003b0cb")]
    [ProgId("WelsonJS.TranspilerService")]
    [ClassInterface(ClassInterfaceType.AutoDual)]
    public class TranspilerService
    {
        // Open plans at a time; Prepare refuses more.
        internal const int MaxOpenPlans = 8;

        // A plan that is neither collected nor disposed this long after its
        // timeout is given up by the next Prepare.
        internal static int StalePlanGraceMilliseconds = 60000;

        private readonly object _syncRoot = new object();
        private List<TranspilerEntry> _entries;
        private Dictionary<string, TranspilerEntry> _byExtension;
        private readonly List<string> _errors = new List<string>();
        private string _applicationDirectory;
        private readonly Dictionary<string, PlanState> _plans = new Dictionary<string, PlanState>(StringComparer.Ordinal);
        private DebugCallback _debugCallback;
        private string _lastCallbackError = "";

        // Loads the configuration with the application directory (the folder
        // of app.js) and returns the number of registered transpilers. It can
        // be called again to reload the files.
        public int Initialize([Optional] object applicationDirectory)
        {
            var events = new DebugEvents();
            int count;
            lock (_syncRoot)
            {
                _applicationDirectory = null;
                string directory = applicationDirectory == null || applicationDirectory is Missing || applicationDirectory is DBNull
                    ? null : Convert.ToString(applicationDirectory).Trim();
                _errors.Clear();
                if (directory != null && directory.Length > 0)
                {
                    if (!TranspilerConfiguration.IsLocalAbsolutePath(directory))
                        _errors.Add("The application directory must be a local path: " + directory);
                    else
                        _applicationDirectory = Path.GetFullPath(directory);
                }
                Load(events);
                count = _entries.Count;
            }
            Deliver(events, null);
            return count;
        }

        // True when a transpiler is registered for the extension (".pas" or
        // "pas"), including one whose entry is invalid: Prepare then reports
        // the error instead of preparing anything.
        public bool HasExtension(string extension)
        {
            if (extension == null) return false;
            string ext = extension.Trim().ToLowerInvariant();
            if (ext.Length == 0) return false;
            if (ext[0] != '.') ext = "." + ext;
            var events = new DebugEvents();
            bool found;
            lock (_syncRoot)
            {
                EnsureLoaded(events);
                found = _byExtension.ContainsKey(ext);
            }
            Deliver(events, null);
            return found;
        }

        // Sets the debug callback for all calls (null removes it). It is
        // called only on the thread that sets it.
        public void SetDebugCallback([Optional] object callback)
        {
            DebugCallback debug = DebugCallback.From(callback);
            lock (_syncRoot)
            {
                _debugCallback = debug;
            }
        }

        // The last exception a debug callback threw ("" when none), as
        // "<type>: <message>".
        public string LastCallbackError
        {
            get { lock (_syncRoot) return _lastCallbackError; }
        }

        // Plans that are neither collected nor disposed.
        public int OpenPlans
        {
            get { lock (_syncRoot) return _plans.Count; }
        }

        public int MaxOutputChars
        {
            get { return TranspilerFiles.MaxOutputChars; }
        }

        // True when WELSONJS_TRANSPILER_DEBUG is 1 or "true". app.js also
        // honours TRANSPILER_DEBUG and the /transpiler-debug option, which
        // only the script host can see.
        public bool DebugRequested
        {
            get
            {
                string value = Environment.GetEnvironmentVariable("WELSONJS_TRANSPILER_DEBUG");
                if (value == null) return false;
                value = value.Trim();
                return value == "1" || value.Equals("true", StringComparison.OrdinalIgnoreCase);
            }
        }

        // One line for a debug event, as app.js prints it.
        public string FormatDebugEvent(string level, string message, string data)
        {
            if (level == null) level = "";
            if (message == null) message = "";
            return "[transpiler:" + level + "] " + message + (data != null && data.Length > 0 ? ": " + data : "");
        }

        // Prepares the transpile of a local file with the transpiler
        // registered for its extension. Never throws: when Success is false,
        // ErrorMessage says why and nothing is left open. The optional
        // callback receives the debug events of this call and of the
        // Collect or Dispose of the plan, instead of the one set with
        // SetDebugCallback.
        public TranspilePlan Prepare(string sourcePath, [Optional] object debugCallback)
        {
            return PrepareCore(sourcePath, debugCallback, true);
        }

        // The Mono tests use Linux paths, which CheckSourcePath refuses.
        internal TranspilePlan PrepareForTest(string fullPath, object debugCallback)
        {
            return PrepareCore(fullPath, debugCallback, false);
        }

        // The Mono tests give entries with Linux paths, which Parse refuses.
        internal void UseEntriesForTest(List<TranspilerEntry> parsed)
        {
            lock (_syncRoot)
            {
                _errors.Clear();
                Index(parsed, _errors, out _entries, out _byExtension);
            }
        }

        private TranspilePlan PrepareCore(string sourcePath, object debugCallback, bool checkPath)
        {
            DebugCallback callback = DebugCallback.From(debugCallback);
            var events = new DebugEvents();
            var plan = new TranspilePlan();
            lock (_syncRoot)
            {
                EnsureLoaded(events);
                PurgeStale(events);
                PlanState state = null;
                try
                {
                    state = CreatePlan(sourcePath, checkPath, plan, events);
                    if (state != null)
                    {
                        state.Callback = callback;
                        _plans[state.Token] = state;
                        plan.Success = true;
                        events.Info("plan created", "token=" + Short(state.Token) + " open=" + _plans.Count + " commandline=" + plan.CommandLine);
                    }
                }
                catch (Exception ex)
                {
                    plan.ErrorMessage = (plan.Transpiler.Length > 0 ? plan.Transpiler + ": " : "") + ex.Message;
                    if (state != null) state.Release();
                }
                if (!plan.Success)
                {
                    plan.Token = "";
                    events.Error("prepare failed", plan.ErrorMessage);
                }
            }
            Deliver(events, callback);
            return plan;
        }

        // Finishes a plan: exitCode, stdout and stderr are what the process
        // wrote; failure (optional) is a reason already built (tests). app.js
        // uses CollectExec so that those messages, the caps and the ExitCode
        // / Status checks stay here. The token is accepted once. Never throws.
        public TranspileResult Collect(string planToken, int exitCode, string stdout, string stderr, [Optional] object failure)
        {
            return FinishCollect(planToken, exitCode, stdout, stderr, OptionalText(failure));
        }

        // Finishes a plan from the WshScriptExec (or a stand-in) that app.js
        // started. timedOut and startError are why it did not run to its end
        // ("" / false when it did). Reads Status, ExitCode, StdOut and StdErr
        // here, caps the streams, and builds the failure text. Never throws.
        public TranspileResult CollectExec(string planToken, object exec, object timedOut, object startError)
        {
            string started = OptionalText(startError);
            bool timeout = FalseIfEmpty(timedOut) ? false : ToBool(timedOut);
            if (started.Length > 0)
                return FinishCollect(planToken, -1, "", "", "could not be started: " + started);
            if (exec == null || exec is Missing || exec is DBNull)
                return FinishCollect(planToken, -1, "", "", timeout ? null : "could not be started", timeout);
            if (timeout)
                return FinishCollect(planToken, -1, "", "", null, true);

            int exitCode = -1;
            string stdout = "";
            string stderr = "";
            string reason = "";
            try
            {
                Dispatch.TryRefresh(exec);
                int status = Convert.ToInt32(Dispatch.GetProperty(exec, "Status"), CultureInfo.InvariantCulture);
                try
                {
                    exitCode = Convert.ToInt32(Dispatch.GetProperty(exec, "ExitCode"), CultureInfo.InvariantCulture);
                }
                catch (Exception ex)
                {
                    reason = "ended, but its exit code is not available: " + Dispatch.Unwrap(ex).Message;
                    return FinishCollect(planToken, -1, "", "", reason);
                }
                if (status != 1 && exitCode == 0)
                    reason = "failed (WshScriptExec status " + status + ")";
                stdout = ReadExecStream(exec, "StdOut");
                stderr = ReadExecStream(exec, "StdErr");
            }
            catch (Exception ex)
            {
                if (reason.Length == 0)
                    reason = "could not be read: " + Dispatch.Unwrap(ex).Message;
            }
            return FinishCollect(planToken, exitCode, stdout, stderr, reason);
        }

        private TranspileResult FinishCollect(string planToken, int exitCode, string stdout, string stderr, string reason)
        {
            return FinishCollect(planToken, exitCode, stdout, stderr, reason, false);
        }

        private TranspileResult FinishCollect(string planToken, int exitCode, string stdout, string stderr, string reason, bool timedOut)
        {
            var events = new DebugEvents();
            var result = new TranspileResult();
            PlanState state;
            lock (_syncRoot)
            {
                state = Take(planToken, events);
            }
            if (state == null)
            {
                result.ErrorMessage = "Unknown, used or given up transpile plan token";
                Deliver(events, null);
                return result;
            }
            if (timedOut && (reason == null || reason.Length == 0))
                reason = TimedOutMessage(state.TimeoutMilliseconds);
            if (reason == null) reason = "";

            var notes = new StringBuilder();
            string outText = TranspilerFiles.Cap(stdout, "stdout", notes);
            string errText = TranspilerFiles.Cap(stderr, "stderr", notes);
            var diagnostics = new StringBuilder(notes.ToString());
            if (outText.Length > 0) diagnostics.Append(outText.TrimEnd()).Append("\r\n");
            if (errText.Length > 0) diagnostics.Append(errText.TrimEnd()).Append("\r\n");

            result.Transpiler = state.Entry.Name;
            result.Module = state.Entry.Module ?? "";
            result.ExitCode = exitCode;
            events.Info("collect", "token=" + Short(state.Token) + " exit=" + exitCode + " stdout=" + (stdout ?? "").Length + " stderr=" + (stderr ?? "").Length + (reason.Length > 0 ? " failure=" + reason : ""));
            try
            {
                if (reason.Length > 0)
                    result.ErrorMessage = state.Entry.Name + ": " + reason;
                else if (exitCode != 0)
                    result.ErrorMessage = state.Entry.Name + " failed (exit code " + exitCode + ")";
                else if (!File.Exists(state.OutputPath))
                    result.ErrorMessage = state.Entry.Name + " wrote no output (" + state.OutputPath + ")";
                else
                {
                    result.JavaScript = TranspilerModules.Shape(state.Entry.Module, TranspilerFiles.ReadConfined(state.OutDir, state.OutputPath));
                    result.Success = true;
                    events.Debug("output read", state.OutputPath + " (" + result.JavaScript.Length + " characters)");
                }
            }
            catch (Exception ex)
            {
                result.Success = false;
                result.JavaScript = "";
                result.ErrorMessage = state.Entry.Name + ": cannot read the output: " + ex.Message;
            }
            finally
            {
                Cleanup(state, events);
            }
            result.Diagnostics = diagnostics.ToString();
            if (!result.Success) events.Error("transpile failed", result.ErrorMessage);
            Deliver(events, state.Callback);
            return result;
        }

        internal static string TimedOutMessage(int timeoutMilliseconds)
        {
            return "did not finish within " + (timeoutMilliseconds / 1000.0).ToString(CultureInfo.InvariantCulture) + " s and was stopped";
        }

        private static string OptionalText(object value)
        {
            if (value == null || value is Missing || value is DBNull) return "";
            return Convert.ToString(value) ?? "";
        }

        private static bool ToBool(object value)
        {
            if (value == null || value is Missing || value is DBNull) return false;
            if (value is bool) return (bool)value;
            if (value is string)
            {
                string text = ((string)value).Trim();
                if (text.Length == 0) return false;
                if (text == "0") return false;
                if (text.Equals("false", StringComparison.OrdinalIgnoreCase)) return false;
                return true;
            }
            try { return Convert.ToBoolean(value, CultureInfo.InvariantCulture); }
            catch (Exception)
            {
                try { return Convert.ToDouble(value, CultureInfo.InvariantCulture) != 0; }
                catch (Exception) { return false; }
            }
        }

        private static bool FalseIfEmpty(object value)
        {
            return value == null || value is Missing || value is DBNull;
        }

        // At most MaxOutputChars+1, so Cap can tell the stream was cut.
        private static string ReadExecStream(object exec, string name)
        {
            int cap = TranspilerFiles.MaxOutputChars + 1;
            object stream;
            try { stream = Dispatch.GetProperty(exec, name); }
            catch (Exception) { return ""; }
            if (stream == null) return "";
            var text = new StringBuilder();
            try
            {
                while (text.Length < cap)
                {
                    object ended = Dispatch.GetProperty(stream, "AtEndOfStream");
                    if (ended != null && Convert.ToBoolean(ended, CultureInfo.InvariantCulture)) break;
                    int n = cap - text.Length;
                    if (n > 4096) n = 4096;
                    object chunk = Dispatch.CallMethod(stream, "Read", n);
                    if (chunk == null) break;
                    string piece = Convert.ToString(chunk, CultureInfo.InvariantCulture);
                    if (piece.Length == 0) break;
                    text.Append(piece);
                }
            }
            catch (Exception)
            {
                // keep what was read
            }
            return text.ToString();
        }

        // Gives a plan up: releases the executable and deletes the output
        // folder. False for an unknown or used token.
        public bool Dispose(string planToken)
        {
            var events = new DebugEvents();
            PlanState state;
            lock (_syncRoot)
            {
                state = Take(planToken, events);
            }
            if (state == null)
            {
                Deliver(events, null);
                return false;
            }
            events.Info("plan disposed", "token=" + Short(state.Token));
            Cleanup(state, events);
            Deliver(events, state.Callback);
            return true;
        }

        // One line per registered transpiler:
        //   name<TAB>extensions<TAB>executable<TAB>ok or the error
        public string List()
        {
            lock (_syncRoot)
            {
                EnsureLoaded(new DebugEvents());
                var builder = new StringBuilder();
                foreach (TranspilerEntry entry in _entries)
                {
                    builder.Append(entry.Name).Append('\t')
                        .Append(string.Join(",", entry.Extensions.ToArray())).Append('\t')
                        .Append(entry.Executable ?? "").Append('\t')
                        .Append(entry.Error ?? "ok").Append("\r\n");
                }
                return builder.ToString();
            }
        }

        // Problems found while reading the configuration, one per line.
        public string ConfigErrors
        {
            get
            {
                lock (_syncRoot)
                {
                    EnsureLoaded(new DebugEvents());
                    var lines = new List<string>(_errors);
                    foreach (TranspilerEntry entry in _entries)
                    {
                        if (entry.Error != null) lines.Add(entry.Error);
                    }
                    return string.Join("\r\n", lines.ToArray());
                }
            }
        }

        // The configuration files that were read, one per line.
        public string ConfigFiles
        {
            get
            {
                lock (_syncRoot)
                {
                    var files = new List<string>();
                    foreach (string path in CandidateFiles())
                    {
                        if (File.Exists(path)) files.Add(path);
                    }
                    return string.Join("\r\n", files.ToArray());
                }
            }
        }

        // Caller must hold _syncRoot.
        private void EnsureLoaded(DebugEvents events)
        {
            if (_entries == null) Load(events);
        }

        // Caller must hold _syncRoot.
        private void Load(DebugEvents events)
        {
            var parsed = new List<TranspilerEntry>();
            foreach (string path in CandidateFiles())
            {
                if (!File.Exists(path))
                {
                    events.Debug("config not found", path);
                    continue;
                }
                try
                {
                    string text = File.ReadAllText(path, Encoding.UTF8);
                    List<TranspilerEntry> found = TranspilerConfiguration.Parse(text, path, _errors);
                    parsed.AddRange(found);
                    events.Info("config loaded", path + " (" + found.Count + " sections)");
                }
                catch (Exception ex)
                {
                    _errors.Add(path + ": " + ex.Message);
                }
            }
            Index(parsed, _errors, out _entries, out _byExtension);
            foreach (string error in _errors) events.Warn("config error", error);
            foreach (TranspilerEntry entry in _entries)
            {
                if (entry.Error != null) events.Warn("config error", entry.Error);
            }
        }

        // Caller must hold _syncRoot. Returns null and sets plan.ErrorMessage
        // when the plan cannot be made.
        private PlanState CreatePlan(string sourcePath, bool checkPath, TranspilePlan plan, DebugEvents events)
        {
            string path = ResolveSourcePath(sourcePath, _applicationDirectory);
            string error = checkPath ? CheckSourcePath(path, out path)
                : (File.Exists(path) ? null : "The file does not exist: " + path);
            if (error != null)
            {
                plan.ErrorMessage = error;
                return null;
            }
            TranspilerEntry entry;
            string ext = Path.GetExtension(path).ToLowerInvariant();
            if (!_byExtension.TryGetValue(ext, out entry))
            {
                plan.ErrorMessage = "No transpiler is registered for " + Path.GetExtension(path) + " files";
                return null;
            }
            plan.Transpiler = entry.Name;
            plan.Module = entry.Module ?? "";
            events.Info("format matched", ext + " -> [" + entry.Name + "] " + (entry.ConfigPath ?? ""));
            if (entry.Error != null)
            {
                plan.ErrorMessage = "The transpiler is not usable: " + entry.Error;
                return null;
            }
            if (_plans.Count >= MaxOpenPlans)
            {
                plan.ErrorMessage = "Too many open transpile plans (" + _plans.Count + "); collect or dispose them first";
                return null;
            }

            var state = new PlanState();
            state.Entry = entry;
            state.Created = DateTime.UtcNow;
            state.TimeoutMilliseconds = entry.TimeoutSeconds * 1000;
            try
            {
                state.OutDir = PinnedFolder.Create(Path.Combine(Path.Combine(Path.GetTempPath(), "welsonjs-transpile"), Guid.NewGuid().ToString("N")));
                string outDir = state.OutDir.Path;
                events.Debug("output folder created", outDir);

                var values = new Dictionary<string, string>();
                values["source"] = path;
                values["sourcedir"] = Path.GetDirectoryName(path);
                values["name"] = Path.GetFileNameWithoutExtension(path);
                values["outdir"] = outDir;
                values["exedir"] = Path.GetDirectoryName(entry.Executable);
                values["output"] = "";
                state.OutputPath = TranspilerFiles.ResolveOutput(entry.Output, values, outDir);
                values["output"] = state.OutputPath;

                var arguments = new List<string>();
                foreach (string argument in entry.Arguments) arguments.Add(TranspilerConfiguration.Expand(argument, values));
                string workingDirectory = TranspilerConfiguration.Expand(entry.WorkingDirectory, values);
                if (!Directory.Exists(workingDirectory))
                {
                    plan.ErrorMessage = "The working directory does not exist: " + workingDirectory;
                    state.Release();
                    return null;
                }

                try
                {
                    state.Image = ExecutableImage.Open(entry.Executable);
                }
                catch (Exception ex)
                {
                    plan.ErrorMessage = "Cannot use the executable " + entry.Executable + ": " + ex.Message + ". Nothing was prepared.";
                    state.Release();
                    return null;
                }
                string actual = TranspilerFiles.ComputeSha256(state.Image.Stream);
                if (!TranspilerConfiguration.HashEquals(actual, entry.Sha256))
                {
                    events.Error("hash mismatch", entry.Executable + " expected=" + entry.Sha256 + " actual=" + actual);
                    plan.ErrorMessage = "SHA-256 verification failed for " + entry.Executable +
                        ": expected " + entry.Sha256 + ", got " + actual + ". Nothing was prepared.";
                    state.Release();
                    return null;
                }
                events.Info("hash verified", state.Image.LaunchPath + " sha256=" + actual);

                plan.Executable = state.Image.LaunchPath;
                plan.Sha256 = actual;
                plan.SetArguments(arguments.ToArray());
                if (plan.CommandLine.IndexOf('%') >= 0)
                {
                    // WScript.Shell Exec expands %NAME% in the command line
                    plan.ErrorMessage = "The command line contains '%', which WScript.Shell Exec would expand: " + plan.CommandLine;
                    state.Release();
                    return null;
                }
                plan.WorkingDirectory = workingDirectory;
                plan.OutputDirectory = outDir;
                plan.OutputPath = state.OutputPath;
                plan.TimeoutMilliseconds = state.TimeoutMilliseconds;
                state.Token = NewToken();
                plan.Token = state.Token;
                return state;
            }
            catch
            {
                state.Release();
                throw;
            }
        }

        // Caller must hold _syncRoot. Removes and returns the plan of a token,
        // or null.
        private PlanState Take(string token, DebugEvents events)
        {
            PlanState state;
            if (token == null || !_plans.TryGetValue(token, out state))
            {
                events.Warn("unknown plan token", token == null ? "(null)" : Short(token));
                return null;
            }
            _plans.Remove(token);
            return state;
        }

        // Caller must hold _syncRoot. Gives up plans that are long past their
        // timeout (a script that never called Collect or Dispose).
        private void PurgeStale(DebugEvents events)
        {
            var stale = new List<string>();
            DateTime now = DateTime.UtcNow;
            foreach (KeyValuePair<string, PlanState> pair in _plans)
            {
                if ((now - pair.Value.Created).TotalMilliseconds > pair.Value.TimeoutMilliseconds + StalePlanGraceMilliseconds)
                    stale.Add(pair.Key);
            }
            foreach (string token in stale)
            {
                PlanState state = _plans[token];
                _plans.Remove(token);
                events.Warn("stale plan given up", "token=" + Short(token));
                Cleanup(state, events);
            }
        }

        private static void Cleanup(PlanState state, DebugEvents events)
        {
            string folder = state.OutDir != null ? state.OutDir.Path : "";
            string error = state.Release();
            if (error == null) events.Debug("cleanup", "executable released, output folder deleted " + folder);
            else events.Warn("cleanup", "executable released; the output folder " + folder + " was not deleted: " + error);
        }

        private void Deliver(DebugEvents events, DebugCallback callback)
        {
            DebugCallback target = callback;
            if (target == null)
            {
                lock (_syncRoot) target = _debugCallback;
            }
            if (target == null) return;
            string error = target.Deliver(events);
            if (error != null)
            {
                lock (_syncRoot) _lastCallbackError = error;
            }
        }

        // RNGCryptoServiceProvider is thread-safe (and not IDisposable in .NET 2.0).
        private static readonly RandomNumberGenerator Random = new RNGCryptoServiceProvider();

        private static string NewToken()
        {
            var bytes = new byte[16];
            Random.GetBytes(bytes);
            var builder = new StringBuilder(32);
            foreach (byte b in bytes) builder.Append(b.ToString("x2"));
            return builder.ToString();
        }

        // The first 8 digits of a token, for messages.
        private static string Short(string token)
        {
            return token.Length > 8 ? token.Substring(0, 8) + "..." : token;
        }

        // Merges the entries of all files, in file order. A section replaces
        // an earlier section with the same name; an extension registered twice
        // goes to the later section. An invalid entry is never dropped in favor
        // of something that would run: an invalid section that replaces another
        // also takes over the extensions of the one it replaces, and an
        // extension claimed by an invalid section stays with it.
        internal static void Index(List<TranspilerEntry> parsed, List<string> errors,
            out List<TranspilerEntry> entries, out Dictionary<string, TranspilerEntry> byExtension)
        {
            var byName = new Dictionary<string, TranspilerEntry>(StringComparer.OrdinalIgnoreCase);
            var order = new List<string>();
            foreach (TranspilerEntry entry in parsed)
            {
                TranspilerEntry replaced;
                if (byName.TryGetValue(entry.Name, out replaced))
                {
                    if (entry.Error != null)
                    {
                        foreach (string ext in replaced.Extensions)
                        {
                            if (!entry.Extensions.Contains(ext)) entry.Extensions.Add(ext);
                        }
                    }
                }
                else
                {
                    order.Add(entry.Name);
                }
                byName[entry.Name] = entry;
            }

            entries = new List<TranspilerEntry>();
            byExtension = new Dictionary<string, TranspilerEntry>(StringComparer.OrdinalIgnoreCase);
            foreach (string name in order)
            {
                TranspilerEntry entry = byName[name];
                entries.Add(entry);
                foreach (string ext in entry.Extensions)
                {
                    TranspilerEntry other;
                    if (byExtension.TryGetValue(ext, out other))
                    {
                        if (other.Error != null && entry.Error == null)
                        {
                            errors.Add(ext + " is registered by both [" + other.Name + "] and [" + entry.Name + "]; [" + other.Name + "] is invalid, so " + ext + " files are refused");
                            continue;
                        }
                        errors.Add(ext + " is registered by both [" + other.Name + "] and [" + entry.Name + "]; [" + entry.Name + "] is used");
                    }
                    byExtension[ext] = entry;
                }
            }
        }

        private List<string> CandidateFiles()
        {
            var files = new List<string>();
            string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            if (appData != null && appData.Length > 0)
                files.Add(Path.Combine(Path.Combine(appData, "WelsonJS"), TranspilerConfiguration.FileName));
            if (_applicationDirectory != null)
                files.Add(Path.Combine(_applicationDirectory, TranspilerConfiguration.FileName));
            return files;
        }

        // A relative path such as "hello.pas", not a URL, "ai:" prompt, UNC
        // or device path, and not already a drive path.
        internal static bool IsRelativeLocalPath(string path)
        {
            if (path == null || path.Length == 0) return false;
            if (path.IndexOf("://", StringComparison.Ordinal) >= 0) return false;
            if (path.StartsWith("ai:", StringComparison.OrdinalIgnoreCase)) return false;
            if (path.Length >= 2 && ((path[0] == '\\' && path[1] == '\\') || (path[0] == '/' && path[1] == '/')))
                return false;
            return !TranspilerConfiguration.IsLocalAbsolutePath(path);
        }

        // Resolves a path relative to the application directory (the folder
        // of app.js). Drive paths, URLs and UNC paths are left as they are.
        internal static string ResolveSourcePath(string sourcePath, string applicationDirectory)
        {
            if (sourcePath == null) return sourcePath;
            string path = sourcePath.Trim();
            if (path.Length == 0 || TranspilerConfiguration.IsLocalAbsolutePath(path)) return path;
            if (applicationDirectory == null || applicationDirectory.Length == 0) return path;
            if (!IsRelativeLocalPath(path)) return path;
            try
            {
                if (TranspilerFiles.IsWindows)
                    return Path.GetFullPath(Path.Combine(applicationDirectory, path));
                if (TranspilerConfiguration.IsLocalAbsolutePath(applicationDirectory))
                    return applicationDirectory.TrimEnd('\\', '/') + "\\" + path.Replace('/', '\\').TrimStart('\\', '/');
                return Path.GetFullPath(Path.Combine(applicationDirectory, path));
            }
            catch (Exception)
            {
                return path;
            }
        }

        // A local file that exists. URLs ("http:", "https:"), "ai:" prompts,
        // UNC and device paths are rejected.
        internal static string CheckSourcePath(string sourcePath, out string fullPath)
        {
            fullPath = null;
            if (sourcePath == null || sourcePath.Trim().Length == 0)
                return "A source file is required";
            string path = sourcePath.Trim();
            if (!TranspilerConfiguration.IsLocalAbsolutePath(path))
                return "Only local files can be transpiled (an absolute path such as C:\\app\\main.pas, not a URL, \"ai:\" or UNC path): " + path;
            try
            {
                fullPath = Path.GetFullPath(path);
            }
            catch (Exception ex)
            {
                return "Invalid path " + path + ": " + ex.Message;
            }
            if (!TranspilerConfiguration.IsLocalAbsolutePath(fullPath))
                return "Only local files can be transpiled: " + path;
            if (!File.Exists(fullPath))
                return "The file does not exist: " + fullPath;
            return null;
        }
    }
}
