// TranspilerService.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Namhyeon Go, Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32.SafeHandles;

namespace WelsonJS.ManagedObject
{
    // What app.js runs (returned by TranspilerService.Prepare); read-only for scripts.
    [ComVisible(true)]
    [ClassInterface(ClassInterfaceType.AutoDispatch)]
    public sealed class TranspilePlan
    {
        public bool Success { get; internal set; }
        public string ErrorMessage { get; internal set; }
        public string Token { get; internal set; }            // pass to CollectExec or Dispose; used once
        public string CommandLine { get; internal set; }      // quoted, never contains '%' (Exec would expand it)
        public string WorkingDirectory { get; internal set; }
        public int TimeoutMilliseconds { get; internal set; }
        public int PollMilliseconds { get { return 50; } }

        public TranspilePlan() { ErrorMessage = ""; Token = ""; CommandLine = ""; WorkingDirectory = ""; }

        public bool IsTimedOut(object elapsedMilliseconds)
        {
            try { return Convert.ToDouble(elapsedMilliseconds, CultureInfo.InvariantCulture) >= TimeoutMilliseconds; }
            catch (Exception) { return false; }
        }

        // True while the WshScriptExec is running (Status 0). When Status cannot be read it is assumed to be
        // running, so that app.js keeps waiting (the timeout still ends it) instead of collecting a live process.
        public bool IsRunning(object exec)
        {
            if (exec == null) return false;
            try { return Convert.ToInt32(TranspilerService.Get(exec, "Status"), CultureInfo.InvariantCulture) == 0; }
            catch (Exception) { return true; }
        }
    }

    // Returned by TranspilerService.CollectExec.
    [ComVisible(true)]
    [ClassInterface(ClassInterfaceType.AutoDispatch)]
    public sealed class TranspileResult
    {
        public bool Success { get; internal set; }
        public string JavaScript { get; internal set; }       // the module text, "" on failure
        public string ErrorMessage { get; internal set; }
        public string Diagnostics { get; internal set; }      // the transpiler's stdout and stderr, only after a failure

        public TranspileResult() { JavaScript = ""; ErrorMessage = ""; Diagnostics = ""; }
    }

    // Transpilers registered per file format in transpilers.ini (#586). The service starts no process:
    //   Prepare(path, text)  finds the entry for the extension, hashes its executable through a handle that
    //                  stays open (no write, rename or delete of the file or its folders; no reparse point in
    //                  the path), creates an empty output folder (with a held copy of text, when it is given,
    //                  that the transpiler compiles instead of the file) and returns a TranspilePlan with a
    //                  one-time token;
    //   app.js         runs plan.CommandLine with WScript.Shell Exec and stops it at plan.IsTimedOut;
    //   CollectExec    reads Status and ExitCode (and, only after a failure, the streams, outside the
    //                  service lock on a worker, standard error before standard output, under one wait
    //                  of at most 5 s), reads the output from
    //                  the plan's folder only, shapes it by the entry's Module, releases the executable
    //                  and deletes the folder. A still-running process is not collected: the plan stays held.
    // The configuration is %APPDATA%\WelsonJS\transpilers.ini, then <application directory>\transpilers.ini
    // (a section of the same name replaces the earlier one). There is no run-time registration.
    [ComVisible(true)]
    [Guid("93a9d77c-764e-42d8-bb30-7c22e003b0cb")]
    [ProgId("WelsonJS.TranspilerService")]
    [ClassInterface(ClassInterfaceType.AutoDual)]
    public class TranspilerService
    {
        internal const int MaxOpenPlans = 8;
        internal const int MaxStreamChars = 64 * 1024;
        // Shared deadline for the failure-path stream reads: standard error, then standard output
        // (tests may lower this). A blocked standard output must not use it up first.
        internal static int StreamReadMilliseconds = 5000;
        // Reads that do not return are not cancelled. This caps how many of them can be left running.
        internal static int MaxStreamReaders = 16;
        private static int _streamReaders;
        internal const long MaxOutputBytes = 64L * 1024 * 1024;
        internal const string Pas2js = "pas2js";

        // The Mono tests use POSIX paths instead of drive paths.
        internal static bool PosixPathsForTests;

        internal sealed class Entry
        {
            public string Name, ConfigPath, Executable, Sha256, Output, WorkingDirectory, Module = "", Error;
            public List<string> Extensions = new List<string>(), Arguments = new List<string>();
            public int TimeoutSeconds = 60;
        }

        private sealed class Plan
        {
            public string Token, OutDir, OutFinal, OutputPath;
            public Entry Entry;
            public FileStream Exe, Source;
            public List<SafeFileHandle> Handles = new List<SafeFileHandle>();

            // Releases the executable and the folders, deletes the output folder; null or why it was not deleted.
            public string Release()
            {
                if (Exe != null) { try { Exe.Close(); } catch (Exception) { } Exe = null; }
                if (Source != null) { try { Source.Close(); } catch (Exception) { } Source = null; }
                foreach (SafeFileHandle h in Handles) try { h.Close(); } catch (Exception) { }   // closing the FileStream does not close it on every runtime
                Handles.Clear();
                try { if (OutDir != null && Directory.Exists(OutDir)) Directory.Delete(OutDir, true); return null; }
                catch (Exception ex) { return ex.Message; }
            }
        }

        private readonly object _lock = new object();
        private readonly List<string> _errors = new List<string>();
        private readonly Dictionary<string, Plan> _plans = new Dictionary<string, Plan>(StringComparer.Ordinal);
        private List<Entry> _entries = new List<Entry>();
        private Dictionary<string, Entry> _byExt = new Dictionary<string, Entry>(StringComparer.OrdinalIgnoreCase);
        private string _appDir;

        // Loads the configuration (applicationDirectory is the folder of app.js) and returns the number of
        // sections. Call it again to reload.
        public int Initialize(string applicationDirectory)
        {
            lock (_lock)
            {
                _errors.Clear();
                _appDir = null;
                if (!string.IsNullOrEmpty(applicationDirectory))
                {
                    if (IsLocalPath(applicationDirectory)) _appDir = Path.GetFullPath(applicationDirectory);
                    else _errors.Add("The application directory must be a local path: " + applicationDirectory);
                }

                var parsed = new List<Entry>();
                var files = new List<string>();
                string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
                if (!string.IsNullOrEmpty(appData)) files.Add(Path.Combine(Path.Combine(appData, "WelsonJS"), "transpilers.ini"));
                if (_appDir != null) files.Add(Path.Combine(_appDir, "transpilers.ini"));
                foreach (string path in files)
                {
                    if (!File.Exists(path)) continue;
                    try
                    {
                        List<Entry> found = Parse(File.ReadAllText(path, Encoding.UTF8), path, _errors);
                        parsed.AddRange(found);
                        Log("info", "config loaded", path + " (" + found.Count + " sections)");
                    }
                    catch (Exception ex) { _errors.Add(path + ": " + ex.Message); }
                }

                // The last section of a name wins. An invalid one also takes over the extensions of the one it
                // replaces, and an extension claimed by an invalid section is never handed to a valid one, so
                // a broken entry refuses its files instead of falling back to something unverified.
                var last = new Dictionary<string, Entry>(StringComparer.OrdinalIgnoreCase);
                foreach (Entry e in parsed)
                {
                    Entry old;
                    if (last.TryGetValue(e.Name, out old))
                    {
                        if (e.Error != null)
                        {
                            foreach (string x in old.Extensions) if (!e.Extensions.Contains(x)) e.Extensions.Add(x);
                        }
                        else if (old.Error != null)
                        {
                            // Not a change of behaviour: the dropped extensions are simply no longer claimed. Say so.
                            var dropped = new List<string>();
                            foreach (string ox in old.Extensions) if (!e.Extensions.Contains(ox)) dropped.Add(ox);
                            if (dropped.Count > 0)
                                _errors.Add(e.ConfigPath + ": [" + e.Name + "] replaces an invalid section of the same name (" + old.ConfigPath + ") and does not claim " + string.Join(", ", dropped.ToArray()) + ", which that section claimed; those extensions are no longer registered, so their files are not transpiled");
                        }
                    }
                    last[e.Name] = e;
                }
                _entries = new List<Entry>();
                _byExt = new Dictionary<string, Entry>(StringComparer.OrdinalIgnoreCase);
                foreach (Entry e in parsed)
                {
                    if (last[e.Name] != e) continue;
                    _entries.Add(e);
                    foreach (string x in e.Extensions)
                    {
                        Entry other;
                        if (!(_byExt.TryGetValue(x, out other) && other.Error != null && e.Error == null)) _byExt[x] = e;
                    }
                    if (e.Error != null) Log("warn", "config error", e.Error);
                }
                return _entries.Count;
            }
        }

        // Problems found in the configuration, one per line (invalid sections included).
        public string ConfigErrors
        {
            get
            {
                lock (_lock)
                {
                    var lines = new List<string>(_errors);
                    foreach (Entry e in _entries) if (e.Error != null) lines.Add(e.Error);
                    return string.Join("\r\n", lines.ToArray());
                }
            }
        }

        // True when a section registers the extension (".pas" or "pas"), even an invalid one: Prepare then
        // reports the error.
        public bool HasExtension(string extension)
        {
            string x = (extension ?? "").Trim().ToLowerInvariant();
            if (x.Length > 0 && x[0] != '.') x = "." + x;
            lock (_lock) return x.Length > 0 && _byExt.ContainsKey(x);
        }

        public int OpenPlans { get { lock (_lock) return _plans.Count; } }

        // Prepares the transpile of a local file (a path relative to the application directory is resolved
        // there). With sourceText (the text the caller has read, and verified), the transpiler compiles a
        // held copy of exactly that text ({source}; {sourcedir} is still the file's folder) instead of
        // reading the file again; null compiles the file in place. Never throws: when Success is false
        // nothing is left open.
        public TranspilePlan Prepare(string sourcePath, string sourceText)
        {
            var plan = new TranspilePlan();
            lock (_lock)
            {
                try
                {
                    Plan state = Open(sourcePath, sourceText, plan);
                    state.Token = plan.Token = Hex(Random(16));
                    _plans[state.Token] = state;
                    plan.Success = true;
                    Log("info", "plan created", "token=" + plan.Token.Substring(0, 8) + " open=" + _plans.Count + " transpiler=" + state.Entry.Name + " executable=" + state.Entry.Executable + " (arguments are not logged)");
                }
                catch (Exception ex)
                {
                    plan.Token = "";
                    plan.ErrorMessage = ex.Message;
                    Log("error", "prepare failed", ex.Message);
                }
            }
            return plan;
        }

        // Finishes a plan with the WshScriptExec app.js started (null when it could not start). The token is
        // accepted once. timedOut and startError say why it did not run to its end. Never throws. If Status
        // says the process is still running, the plan is left held and nothing is released.
        public TranspileResult CollectExec(string planToken, object exec, bool timedOut, string startError)
        {
            var result = new TranspileResult();
            Plan s;
            string name, error = null;
            int exit = -1;
            bool ran = false;
            var diagnostics = new StringBuilder();
            lock (_lock)
            {
                if (planToken == null || !_plans.TryGetValue(planToken, out s))
                {
                    Log("warn", "unknown plan token", planToken ?? "(null)");
                    result.ErrorMessage = "Unknown, used or given up transpile plan token";
                    return result;
                }
                name = s.Entry.Name;
                string start = startError;
                if (string.IsNullOrEmpty(start) || start.Equals("false", StringComparison.OrdinalIgnoreCase)) start = null;
                // A live process must not lose its pinned executable or output folder. Status 0 is a
                // confirmed running state; an unreadable Status is handled below, not treated as running here.
                if (start == null && exec != null && StatusIsRunning(exec))
                {
                    result.ErrorMessage = name + ": the process is still running; the plan was not collected";
                    Log("warn", "collect", "token=" + planToken.Substring(0, 8) + " still running, plan kept");
                    return result;
                }
                _plans.Remove(planToken);

                string reason = null;
                try
                {
                    if (start != null) reason = "could not be started: " + start;
                    else if (timedOut)
                    {
                        reason = "did not finish within " + s.Entry.TimeoutSeconds + " s and was stopped";
                        ran = exec != null;   // it did run: its output still explains the timeout
                    }
                    else if (exec == null) reason = "could not be started";
                    else
                    {
                        int status = Convert.ToInt32(Get(exec, "Status"), CultureInfo.InvariantCulture);
                        exit = Convert.ToInt32(Get(exec, "ExitCode"), CultureInfo.InvariantCulture);
                        if (status != 1 && exit == 0) reason = "failed (WshScriptExec status " + status + ")";
                        ran = true;
                    }
                }
                catch (Exception ex) { reason = "could not be read: " + Unwrap(ex).Message; }

                try
                {
                    if (reason != null) error = name + ": " + reason;
                    else if (exit != 0) error = name + " failed (exit code " + exit + ")";
                    else if (!File.Exists(s.OutputPath)) error = name + " wrote no output (" + s.OutputPath + ")";
                    else result.JavaScript = Shape(s.Entry.Module, ReadOutput(s));
                }
                catch (Exception ex) { error = name + ": cannot read the output: " + ex.Message; }
            }

            // Only to explain a failure, and never under _lock: a child that still holds the pipe
            // must not block other service calls. Each Read is on a worker; the wait for both is bounded by one
            // shared deadline, standard error first. On Windows the WSH TextStream is apartment-bound, so a Read
            // marshalled back to the host thread can still block the host; that is not verified on real Windows.
            // A failure here must not skip Release: the token is already removed, so this method would otherwise
            // throw and leave the executable and the output folder held.
            if (error != null && ran)
            {
                try { AppendStreams(diagnostics, exec); }
                catch (Exception ex) { diagnostics.Append("[streams not read: ").Append(Unwrap(ex).Message).Append("]\r\n"); }
            }

            string notDeleted;
            try { notDeleted = s.Release(); }
            catch (Exception ex) { notDeleted = Unwrap(ex).Message; }
            if (notDeleted != null) Log("warn", "cleanup", "the output folder " + s.OutDir + " was not deleted: " + notDeleted);
            result.Success = error == null;
            result.ErrorMessage = error ?? "";
            result.Diagnostics = diagnostics.ToString();
            Log(result.Success ? "info" : "error", "collect", "token=" + planToken.Substring(0, 8) + " exit=" + exit + (error == null ? "" : " " + error));
            return result;
        }

        // Gives a plan up (releases the executable, deletes the output folder); false for an unknown token.
        public bool Dispose(string planToken)
        {
            lock (_lock)
            {
                Plan s;
                if (planToken == null || !_plans.TryGetValue(planToken, out s)) return false;
                _plans.Remove(planToken);
                s.Release();
                return true;
            }
        }

        // Caller holds _lock. Throws, with the plan released, when the plan cannot be made.
        private Plan Open(string sourcePath, string sourceText, TranspilePlan plan)
        {
            string path = (sourcePath ?? "").Trim();
            if (path.Length > 0 && !IsLocalPath(path) && _appDir != null && path.IndexOf(':') < 0 && !path.StartsWith("\\\\") && !path.StartsWith("//"))
                path = Path.Combine(_appDir, path);
            if (!IsLocalPath(path)) throw new InvalidOperationException("Only local files can be transpiled (not a URL, \"ai:\" or UNC path): " + path);
            path = Path.GetFullPath(path);
            if (!File.Exists(path)) throw new InvalidOperationException("The file does not exist: " + path);

            Entry entry;
            if (!_byExt.TryGetValue(Path.GetExtension(path), out entry)) throw new InvalidOperationException("No transpiler is registered for " + Path.GetExtension(path) + " files");
            if (entry.Error != null) throw new InvalidOperationException("The transpiler is not usable: " + entry.Error);
            if (_plans.Count >= MaxOpenPlans) throw new InvalidOperationException("Too many open transpile plans (" + _plans.Count + "); collect or dispose them first");

            var s = new Plan();
            s.Entry = entry;
            try
            {
                s.OutDir = Path.Combine(Path.Combine(Path.GetTempPath(), "welsonjs-transpile"), Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(s.OutDir);
                if (IsWindows)
                {
                    SafeFileHandle h = Win.OpenFolder(s.OutDir);
                    s.Handles.Add(h);
                    if ((Win.Attributes(h) & Win.ReparsePoint) != 0) throw new IOException("the output folder is a reparse point: " + s.OutDir);
                    s.OutFinal = Win.FinalPath(h);
                }

                var values = new Dictionary<string, string>();
                string source = path;
                if (sourceText != null)
                {
                    // The copy is written exclusively, then held open (read-only for others) and compared, so what
                    // the transpiler reads is the verified text and nothing can change it before Release.
                    byte[] bytes = new UTF8Encoding(false).GetBytes(sourceText);
                    if (bytes.Length > MaxOutputBytes) throw new IOException("the source is larger than " + MaxOutputBytes + " bytes");
                    source = Path.Combine(s.OutDir, Path.GetFileName(path));
                    using (var w = new FileStream(source, FileMode.CreateNew, FileAccess.Write, FileShare.None)) w.Write(bytes, 0, bytes.Length);
                    s.Source = new FileStream(source, FileMode.Open, FileAccess.Read, FileShare.Read);
                    var held = new byte[bytes.Length + 1];
                    int n = 0, got;
                    while (n < held.Length && (got = s.Source.Read(held, n, held.Length - n)) > 0) n += got;
                    bool same = n == bytes.Length;
                    for (int i = 0; same && i < n; i++) same = held[i] == bytes[i];
                    if (!same) throw new IOException("the copy of the source changed while it was written: " + source);
                }
                values["source"] = source;
                values["sourcedir"] = Path.GetDirectoryName(path);
                values["name"] = Path.GetFileNameWithoutExtension(path);
                values["outdir"] = s.OutDir;
                values["exedir"] = Path.GetDirectoryName(entry.Executable);
                string output = Expand(entry.Output, values);
                s.OutputPath = Path.GetFullPath(Path.IsPathRooted(output) ? output : Path.Combine(s.OutDir, output));
                if (!Inside(s.OutputPath, s.OutDir)) throw new InvalidOperationException(entry.Name + ": Output must be inside {outdir}: " + s.OutputPath);
                if (string.Equals(s.OutputPath, source, StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException(entry.Name + ": Output is the source copy: " + s.OutputPath);
                values["output"] = s.OutputPath;
                string workingDirectory = Expand(entry.WorkingDirectory, values);
                if (!Directory.Exists(workingDirectory)) throw new InvalidOperationException("The working directory does not exist: " + workingDirectory);

                string launch;
                string actual;
                try
                {
                    launch = OpenExecutable(s, entry.Executable);
                    using (SHA256 sha = SHA256.Create()) actual = Hex(sha.ComputeHash(s.Exe));
                }
                catch (Exception ex)
                {
                    throw new InvalidOperationException("Cannot use the executable " + entry.Executable + ": " + ex.Message + ". Nothing was prepared.");
                }
                if (!actual.Equals(entry.Sha256, StringComparison.OrdinalIgnoreCase))
                {
                    Log("error", "hash mismatch", entry.Executable + " expected=" + entry.Sha256 + " actual=" + actual);
                    throw new InvalidOperationException("SHA-256 verification failed for " + entry.Executable + ": expected " + entry.Sha256 + ", got " + actual + ". Nothing was prepared.");
                }

                var line = new StringBuilder(Quote(launch));
                foreach (string a in entry.Arguments) line.Append(' ').Append(Quote(Expand(a, values)));
                if (line.ToString().IndexOf('%') >= 0) throw new InvalidOperationException(entry.Name + ": the command line contains '%', which WScript.Shell Exec would expand (check Arguments and the paths)");
                plan.CommandLine = line.ToString();
                plan.WorkingDirectory = workingDirectory;
                plan.TimeoutMilliseconds = entry.TimeoutSeconds * 1000;
                return s;
            }
            catch (Exception ex)
            {
                s.Release();
                throw new InvalidOperationException(ex is InvalidOperationException ? ex.Message : entry.Name + ": " + ex.Message);
            }
        }

        // Opens and holds the executable (and, on Windows, every folder of its path) without following
        // reparse points; share modes keep them from being renamed, deleted or (the file) written until
        // Release. Returns the path to run: the one Windows reports for the handle that is hashed.
        private static string OpenExecutable(Plan s, string path)
        {
            var folders = new List<string>();
            string root = Path.GetPathRoot(path);
            for (string f = Path.GetDirectoryName(path); f != null && f.Length > root.Length; f = Path.GetDirectoryName(f)) folders.Insert(0, f);

            if (!IsWindows)   // the Mono tests: the same checks with file attributes
            {
                folders.Add(path);
                foreach (string f in folders)
                    if ((File.GetAttributes(f) & FileAttributes.ReparsePoint) != 0) throw new IOException("the path contains a symbolic link or other reparse point: " + f);
                s.Exe = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
                return path;
            }

            foreach (string f in folders)
            {
                SafeFileHandle h = Win.OpenFolder(f);
                s.Handles.Add(h);
                if ((Win.Attributes(h) & Win.ReparsePoint) != 0) throw new IOException("the path contains a symbolic link, junction or other reparse point: " + f);
            }
            SafeFileHandle file = Win.CreateFile(path, Win.GenericRead, Win.ShareRead, IntPtr.Zero, Win.OpenExisting, Win.OpenReparsePoint | Win.SequentialScan, IntPtr.Zero);
            if (file.IsInvalid) throw Win.Fail(path);
            s.Handles.Add(file);
            if ((Win.Attributes(file) & (Win.ReparsePoint | Win.Directory)) != 0) throw new IOException("the executable is a link, reparse point or folder");
            s.Exe = new FileStream(file, FileAccess.Read);
            string launch = Win.FinalPath(file) ?? path;
            if (!IsLocalPath(launch)) throw new IOException("the executable resolves to a path that is not local: " + launch);
            return launch;
        }

        // The generated file: a regular file inside the plan's folder, whose resolved path is inside it too.
        private static string ReadOutput(Plan s)
        {
            Stream stream;
            if (IsWindows)
            {
                SafeFileHandle h = Win.CreateFile(s.OutputPath, Win.GenericRead, Win.ShareRead, IntPtr.Zero, Win.OpenExisting, Win.OpenReparsePoint | Win.SequentialScan, IntPtr.Zero);
                if (h.IsInvalid) throw Win.Fail(s.OutputPath);
                s.Handles.Add(h);
                if ((Win.Attributes(h) & (Win.ReparsePoint | Win.Directory)) != 0) throw new IOException("the output is a link, reparse point or folder");
                string final = Win.FinalPath(h);
                // Without GetFinalPathNameByHandle (before Vista) only a file directly in the folder is accepted.
                bool inside = final != null && s.OutFinal != null ? Inside(final, s.OutFinal) : string.Equals(Path.GetDirectoryName(s.OutputPath), s.OutDir, StringComparison.OrdinalIgnoreCase);
                if (!inside) throw new IOException("the output resolves outside the output folder: " + (final ?? s.OutputPath));
                stream = new FileStream(h, FileAccess.Read);
            }
            else
            {
                if ((File.GetAttributes(s.OutputPath) & (FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0) throw new IOException("the output is a link or folder");
                stream = new FileStream(s.OutputPath, FileMode.Open, FileAccess.Read, FileShare.Read);
            }
            using (stream)
            {
                if (stream.Length > MaxOutputBytes) throw new IOException("the output is larger than " + MaxOutputBytes + " bytes");
                return new StreamReader(stream, Encoding.UTF8, true).ReadToEnd();
            }
        }

        // Module=pas2js: the Pascal program runs when main() is called, not when the module loads (a unit has
        // no program, so no main); exports.pas is the unit table. Other Module values are refused at parse.
        internal static string Shape(string module, string text)
        {
            if (string.IsNullOrEmpty(text) || module != Pas2js) return text ?? "";
            const string run = "rtl.run();";
            int i = text.LastIndexOf(run, StringComparison.Ordinal);
            if (i >= 0) text = text.Substring(0, i) + "exports.main = function(args) { rtl.run(); };" + text.Substring(i + run.Length);
            return text + "\nexports.pas = pas;";
        }

        // Status 0 means the WshScriptExec is still running; unreadable Status is not treated as running here.
        private static bool StatusIsRunning(object exec)
        {
            try { return Convert.ToInt32(Get(exec, "Status"), CultureInfo.InvariantCulture) == 0; }
            catch (Exception) { return false; }
        }

        // Reads StdErr, then StdOut, up to one shared StreamReadMilliseconds (after a failure only).
        // Standard error is first: a compiler's messages are there, and a Read that does not return
        // must not use up the deadline before they are collected.
        private static void AppendStreams(StringBuilder to, object exec)
        {
            int start = Environment.TickCount;
            int budget = StreamReadMilliseconds;
            AppendStream(to, exec, "StdErr", start, budget);
            AppendStream(to, exec, "StdOut", start, budget);
        }

        // Reads up to MaxStreamChars of an Exec stream on a worker thread; the caller must not hold _lock.
        // The wait for the worker ends at the deadline and the (background) worker is left to finish if its
        // Read does not return. At most MaxStreamReaders such reads stay running; a later one is skipped.
        // This bounds the wait only when the Read runs on the worker (free-threaded
        // streams, as in the tests). The WSH TextStream is apartment-bound on Windows: the Read is then
        // marshalled to the host thread, which can block in it, and the deadline cannot fire. Unverified on
        // real Windows. The wait pumps COM messages so that the marshalled call can run at all.
        private static void AppendStream(StringBuilder to, object exec, string name, int start, int budget)
        {
            int left = budget - unchecked(Environment.TickCount - start);
            if (left <= 0)
            {
                to.Append("[" + name.ToLowerInvariant() + " not read: timed out after " + budget + " ms]\r\n");
                return;
            }
            if (Interlocked.Increment(ref _streamReaders) > MaxStreamReaders)
            {
                Interlocked.Decrement(ref _streamReaders);
                to.Append("[" + name.ToLowerInvariant() + " not read: too many stream reads are still running]\r\n");
                return;
            }
            var text = new StringBuilder();
            bool started = false;
            try
            {
                using (var done = new ManualResetEvent(false))
                {
                    Thread t = new Thread((ThreadStart)delegate
                    {
                        try
                        {
                            object stream = Get(exec, name);
                            while (text.Length <= MaxStreamChars && !Convert.ToBoolean(Get(stream, "AtEndOfStream"), CultureInfo.InvariantCulture))
                            {
                                string piece = Convert.ToString(stream.GetType().InvokeMember("Read", BindingFlags.InvokeMethod | BindingFlags.Public | BindingFlags.Instance, null, stream, new object[] { 4096 }), CultureInfo.InvariantCulture);
                                if (string.IsNullOrEmpty(piece)) break;
                                text.Append(piece);
                            }
                        }
                        catch (Exception) { }   // keep what was read
                        finally
                        {
                            Interlocked.Decrement(ref _streamReaders);
                            try { done.Set(); } catch (Exception) { }
                        }
                    });
                    t.IsBackground = true;
                    t.Start();
                    started = true;
                    if (!WaitForStreamRead(done, left))
                    {
                        to.Append("[" + name.ToLowerInvariant() + " not read: timed out after " + budget + " ms]\r\n");
                        return;
                    }
                }
            }
            catch (Exception)
            {
                if (started) throw;   // the worker decrements; CollectExec still releases the plan
                Interlocked.Decrement(ref _streamReaders);   // the worker never ran, so it will not decrement
                to.Append("[" + name.ToLowerInvariant() + " not read: the reader could not be started]\r\n");
                return;
            }
            if (text.Length > MaxStreamChars)
            {
                text.Length = MaxStreamChars;
                to.Append("[" + name.ToLowerInvariant() + " truncated to " + MaxStreamChars + " characters]\r\n");
            }
            if (text.Length > 0) to.Append(text.ToString().TrimEnd()).Append("\r\n");
        }

        private static bool WaitForStreamRead(WaitHandle ev, int milliseconds)
        {
            if (milliseconds <= 0) return ev.WaitOne(0, false);
            if (!IsWindows) return ev.WaitOne(milliseconds, false);
            int start = Environment.TickCount;
            while (true)
            {
                if (ev.WaitOne(0, false)) return true;
                int remain = milliseconds - unchecked(Environment.TickCount - start);
                if (remain <= 0) return ev.WaitOne(0, false);
                ev.WaitOne(remain < 50 ? remain : 50, false);
                Win.Pump();
            }
        }

        // A property or field of a WshScriptExec, a TextStream or a script object.
        internal static object Get(object target, string name)
        {
            try { return target.GetType().InvokeMember(name, BindingFlags.GetProperty | BindingFlags.GetField | BindingFlags.Public | BindingFlags.Instance, null, target, null); }
            catch (TargetInvocationException ex) { throw Unwrap(ex); }
        }

        private static Exception Unwrap(Exception ex)
        {
            while (ex is TargetInvocationException && ex.InnerException != null) ex = ex.InnerException;
            return ex;
        }

        private static void Log(string level, string message, string data) { DebugEvents.Emit("transpiler", level, message, data); }

        // transpilers.ini: see transpilers.example.ini. ; and # start comments.

        internal static List<Entry> Parse(string text, string path, List<string> errors)
        {
            var list = new List<Entry>();
            Entry current = null;
            Dictionary<string, string> values = null;
            int n = 0;
            foreach (string raw in text.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n'))
            {
                n++;
                string line = raw.Trim();
                if (line.Length == 0 || line[0] == ';' || line[0] == '#') continue;
                if (line[0] == '[')
                {
                    if (current != null) list.Add(Build(current, values));
                    current = null;
                    if (line.Length < 3 || line[line.Length - 1] != ']') { errors.Add(path + ":" + n + ": invalid section header"); continue; }
                    current = new Entry();
                    current.Name = line.Substring(1, line.Length - 2).Trim();
                    current.ConfigPath = path;
                    values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                    continue;
                }
                int eq = line.IndexOf('=');
                if (current == null || eq <= 0) errors.Add(path + ":" + n + ": expected [name] or key=value");
                else values[line.Substring(0, eq).Trim()] = line.Substring(eq + 1).Trim();
            }
            if (current != null) list.Add(Build(current, values));
            return list;
        }

        // An invalid section keeps its extensions (parsed first), so its files are refused.
        private static Entry Build(Entry e, Dictionary<string, string> kv)
        {
            try
            {
                string v;
                if (!kv.TryGetValue("Extensions", out v) || v.Length == 0) throw new FormatException("Extensions is required");
                string badExtension = null;   // every valid one is kept, so a typo in one does not unclaim the others
                foreach (string item in v.Split(','))
                {
                    string x = item.Trim().ToLowerInvariant();
                    if (x.Length == 0) continue;
                    if (x[0] != '.') x = "." + x;
                    if (x == ".js" || !Regex.IsMatch(x, "^\\.[a-z0-9_]+$")) { if (badExtension == null) badExtension = item.Trim(); }
                    else if (!e.Extensions.Contains(x)) e.Extensions.Add(x);
                }
                if (badExtension != null) throw new FormatException("invalid extension (one part such as .pas, letters, digits and _ only; not .js): " + badExtension);
                if (e.Extensions.Count == 0) throw new FormatException("Extensions is required");
                if (!kv.TryGetValue("Sha256", out v) || v.Length == 0) throw new FormatException("Sha256 is required: the SHA-256 of the executable, 64 hexadecimal digits (a sha256sum line is also accepted)");
                v = v.Trim();
                if (v.Length > 64 && v[64] == ' ') v = v.Substring(0, 64);   // "<hash>  name" or "<hash> *name"
                if (!Regex.IsMatch(v, "^[0-9a-fA-F]{64}$")) throw new FormatException("Sha256 is required: the SHA-256 of the executable, 64 hexadecimal digits (a sha256sum line is also accepted)");
                e.Sha256 = v.ToLowerInvariant();
                if (!kv.TryGetValue("Arguments", out v) || v.Length == 0) throw new FormatException("Arguments is required");
                e.Arguments = SplitArguments(v);
                e.Output = kv.TryGetValue("Output", out v) && v.Length > 0 ? v : "{outdir}\\{name}.js";
                e.WorkingDirectory = kv.TryGetValue("WorkingDirectory", out v) && v.Length > 0 ? v : "{sourcedir}";
                var probe = new Dictionary<string, string>();   // unknown placeholders are errors now, not at the first run
                foreach (string k in new string[] { "source", "sourcedir", "name", "outdir", "exedir" }) probe[k] = "x";
                Expand(e.Output, probe);   // Output is expanded before {output} exists
                probe["output"] = "x";
                Expand(e.WorkingDirectory, probe);
                foreach (string a in e.Arguments) Expand(a, probe);
                if (kv.TryGetValue("Module", out v) && v.Length > 0)
                {
                    if (!v.Equals(Pas2js, StringComparison.OrdinalIgnoreCase)) throw new FormatException("unknown Module (supported: " + Pas2js + "): " + v);
                    e.Module = Pas2js;
                }
                if (kv.TryGetValue("Timeout", out v) && v.Length > 0 && (!int.TryParse(v, out e.TimeoutSeconds) || e.TimeoutSeconds < 1 || e.TimeoutSeconds > 600))
                    throw new FormatException("Timeout must be 1 to 600 seconds");
                if (!kv.TryGetValue("Executable", out v) || v.Length == 0) throw new FormatException("Executable is required");
                string exe = Environment.ExpandEnvironmentVariables(v);
                if (!IsLocalPath(exe))
                {
                    if (exe.IndexOf(':') >= 0 || exe.StartsWith("\\\\") || exe.StartsWith("//")) throw new FormatException("Executable must be a local path: " + v);
                    exe = Path.Combine(Path.GetDirectoryName(e.ConfigPath), exe);
                }
                e.Executable = Path.GetFullPath(exe);
                if (!IsLocalPath(e.Executable) || !e.Executable.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) throw new FormatException("Executable must be a local .exe file: " + v);
            }
            catch (Exception ex) { e.Error = e.ConfigPath + ": [" + e.Name + "] " + ex.Message; }
            return e;
        }

        // Splits at spaces; "double quotes" group an argument and are removed.
        internal static List<string> SplitArguments(string template)
        {
            var result = new List<string>();
            var current = new StringBuilder();
            bool quoted = false, any = false;
            foreach (char c in template)
            {
                if (c == '"') { quoted = !quoted; any = true; continue; }
                if (!quoted && (c == ' ' || c == '\t'))
                {
                    if (any) { result.Add(current.ToString()); current.Length = 0; any = false; }
                    continue;
                }
                current.Append(c);
                any = true;
            }
            if (quoted) throw new FormatException("unbalanced quote in Arguments");
            if (any) result.Add(current.ToString());
            return result;
        }

        internal static string Expand(string template, Dictionary<string, string> values)
        {
            var result = new StringBuilder();
            int pos = 0;
            while (pos < template.Length)
            {
                int start = template.IndexOf('{', pos);
                if (start < 0) { result.Append(template, pos, template.Length - pos); break; }
                int end = template.IndexOf('}', start);
                result.Append(template, pos, start - pos);
                string value;
                if (end < 0) throw new FormatException("unclosed placeholder");
                string placeholder = template.Substring(start + 1, end - start - 1);
                // The name is reported so the typo can be found. A huge name is shortened: it would otherwise
                // be copied into ConfigErrors, and it is never one of the known placeholders.
                if (placeholder.Length > 64 || !values.TryGetValue(placeholder.ToLowerInvariant(), out value))
                {
                    string shown = placeholder.Length > 64 ? placeholder.Substring(0, 64) + "..." : placeholder;
                    throw new FormatException("unknown placeholder: {" + shown + "}");
                }
                result.Append(value);
                pos = end + 1;
            }
            return result.ToString();
        }

        // One argument for the Windows command line (CommandLineToArgvW rules).
        internal static string Quote(string value)
        {
            if (value.Length > 0 && value.IndexOfAny(new char[] { ' ', '\t', '"' }) < 0) return value;
            var b = new StringBuilder("\"");
            int backslashes = 0;
            foreach (char c in value)
            {
                if (c == '\\') { backslashes++; continue; }
                b.Append('\\', c == '"' ? backslashes * 2 + 1 : backslashes);
                backslashes = 0;
                b.Append(c);
            }
            return b.Append('\\', backslashes * 2).Append('"').ToString();
        }

        // A drive path (C:\... or C:/...); UNC and device paths, URLs and "ai:" prompts are not local.
        internal static bool IsLocalPath(string p)
        {
            if (p == null) return false;
            if (PosixPathsForTests) return p.Length > 1 && p[0] == '/' && p[1] != '/';
            return Regex.IsMatch(p, "^[A-Za-z]:[\\\\/]");
        }

        private static bool Inside(string path, string folder)
        {
            string root = Path.GetFullPath(folder).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            return Path.GetFullPath(path).StartsWith(root, StringComparison.OrdinalIgnoreCase);
        }

        private static bool IsWindows { get { return Environment.OSVersion.Platform == PlatformID.Win32NT; } }

        private static byte[] Random(int n) { var b = new byte[n]; new RNGCryptoServiceProvider().GetBytes(b); return b; }

        private static string Hex(byte[] bytes) { return BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant(); }

        // Win32 calls, used only on Windows. Folders are opened with FILE_LIST_DIRECTORY (a data access, so
        // the share mode is enforced) and without FILE_SHARE_DELETE; reparse points are opened, not followed.
        private static class Win
        {
            public const uint GenericRead = 0x80000000, ShareRead = 1, OpenExisting = 3, ReparsePoint = 0x400, Directory = 0x10;
            public const uint OpenReparsePoint = 0x00200000, SequentialScan = 0x08000000;

            [StructLayout(LayoutKind.Sequential)]
            private struct Info { public uint Attributes, T1, T2, T3, T4, T5, T6, Serial, SizeHigh, SizeLow, Links, IndexHigh, IndexLow; }

            [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "CreateFileW")]
            public static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

            [DllImport("kernel32.dll", SetLastError = true)]
            private static extern bool GetFileInformationByHandle(SafeFileHandle file, out Info info);

            [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "GetFinalPathNameByHandleW")]
            private static extern uint GetFinalPathNameByHandle(SafeFileHandle file, StringBuilder path, uint length, uint flags);

            public static Win32Exception Fail(string what)
            {
                int code = Marshal.GetLastWin32Error();
                return new Win32Exception(code, new Win32Exception(code).Message + " (" + code + "): " + what);
            }

            public static SafeFileHandle OpenFolder(string folder)
            {
                SafeFileHandle h = CreateFile(folder, 0x1 | 0x80, 3, IntPtr.Zero, OpenExisting, 0x02000000 | OpenReparsePoint, IntPtr.Zero);
                if (h.IsInvalid) throw Fail(folder);
                return h;
            }

            public static uint Attributes(SafeFileHandle h)
            {
                Info info;
                if (!GetFileInformationByHandle(h, out info)) throw Fail("GetFileInformationByHandle");
                return info.Attributes;
            }

            // The path Windows reports for an open handle, without \\?\; null when it cannot be read (before Vista).
            public static string FinalPath(SafeFileHandle h)
            {
                try
                {
                    var b = new StringBuilder(1024);
                    uint n = GetFinalPathNameByHandle(h, b, (uint)b.Capacity, 0);
                    if (n == 0 || n >= b.Capacity) return null;
                    string p = b.ToString();
                    if (p.StartsWith("\\\\?\\UNC\\", StringComparison.OrdinalIgnoreCase)) return "\\\\" + p.Substring(8);
                    return p.StartsWith("\\\\?\\", StringComparison.Ordinal) ? p.Substring(4) : p;
                }
                catch (EntryPointNotFoundException) { return null; }
            }

            [StructLayout(LayoutKind.Sequential)]
            private struct Msg
            {
                public IntPtr hWnd;
                public uint message;
                public IntPtr wParam, lParam;
                public uint time;
                public int x, y;
            }

            [DllImport("user32.dll")]
            private static extern int PeekMessage(out Msg msg, IntPtr hWnd, uint min, uint max, uint remove);
            [DllImport("user32.dll")]
            private static extern int TranslateMessage(ref Msg msg);
            [DllImport("user32.dll")]
            private static extern IntPtr DispatchMessage(ref Msg msg);

            // Dispatch queued messages so a COM marshal back to this thread can finish while we wait.
            public static void Pump()
            {
                try
                {
                    Msg msg;
                    while (PeekMessage(out msg, IntPtr.Zero, 0, 0, 1) != 0)
                    {
                        TranslateMessage(ref msg);
                        DispatchMessage(ref msg);
                    }
                }
                catch (Exception) { }
            }
        }
    }
}
