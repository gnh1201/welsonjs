// TranspilerProcess.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Namhyeon Go, Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

namespace WelsonJS.ManagedObject
{
    // Runs one registered transpiler (see TranspilerService) after checking
    // the SHA-256 of its executable.
    //
    // Binding the check to the run (see ExecutableImage):
    //   * Every folder of the executable's path and the executable itself are
    //     opened without following reparse points, and a symbolic link,
    //     junction or other reparse point anywhere in the path is refused.
    //   * The handles stay open until the run ends. They do not share delete
    //     (and the executable does not share write), so none of those folders
    //     and not the file can be renamed, moved, deleted or written meanwhile.
    //   * The executable is hashed through its handle, and the path that is
    //     started is the one Windows reports for that handle
    //     (GetFinalPathNameByHandle, Windows Vista and later).
    // Only the executable is verified; files it reads (its configuration,
    // runtime and units) are not.
    //
    // The process is created suspended, put in a job object with
    // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE and then resumed, so that nothing it
    // starts escapes the job. When the job cannot be used (on Windows 7 a
    // process that is already in a job cannot join another), the process tree
    // is found with a Toolhelp snapshot and terminated instead. Every wait has
    // a deadline: the run returns at the latest DrainMilliseconds after the
    // timeout, even when something still holds the output pipes.
    internal static class TranspilerProcess
    {
        // Per stream (standard output and standard error).
        internal const int MaxOutputChars = 64 * 1024;

        // How long to wait for the output pipes after the process has exited
        // or was stopped. Tests make it shorter.
        internal static int DrainMilliseconds = 5000;

        public static TranspileResult Run(TranspilerEntry entry, string sourcePath)
        {
            var result = new TranspileResult();
            result.Transpiler = entry.Name;
            result.Module = entry.Module ?? "";

            if (entry.Error != null)
            {
                result.ErrorMessage = "The transpiler is not usable: " + entry.Error;
                return result;
            }

            string outDir = Path.Combine(Path.Combine(Path.GetTempPath(), "welsonjs-transpile"), Guid.NewGuid().ToString("N"));
            try
            {
                Directory.CreateDirectory(outDir);

                var values = new Dictionary<string, string>();
                values["source"] = sourcePath;
                values["sourcedir"] = Path.GetDirectoryName(sourcePath);
                values["name"] = Path.GetFileNameWithoutExtension(sourcePath);
                values["outdir"] = outDir;
                values["exedir"] = Path.GetDirectoryName(entry.Executable);
                values["output"] = "";
                string output = ResolveOutput(entry.Output, values, outDir);
                values["output"] = output;

                var arguments = new StringBuilder();
                foreach (string argument in entry.Arguments)
                {
                    if (arguments.Length > 0) arguments.Append(' ');
                    arguments.Append(TranspilerConfiguration.QuoteArgument(TranspilerConfiguration.Expand(argument, values)));
                }
                string workingDirectory = TranspilerConfiguration.Expand(entry.WorkingDirectory, values);
                if (!Directory.Exists(workingDirectory))
                {
                    result.ErrorMessage = "The working directory does not exist: " + workingDirectory;
                    return result;
                }

                ExecutableImage image;
                try
                {
                    image = ExecutableImage.Open(entry.Executable);
                }
                catch (Exception ex)
                {
                    result.ErrorMessage = "Cannot use the executable " + entry.Executable + ": " + ex.Message + ". The transpiler was not run.";
                    return result;
                }

                using (image)
                {
                    string actual = ComputeSha256(image.Stream);
                    if (!TranspilerConfiguration.HashEquals(actual, entry.Sha256))
                    {
                        result.ErrorMessage = "SHA-256 verification failed for " + entry.Executable +
                            ": expected " + entry.Sha256 + ", got " + actual + ". The transpiler was not run.";
                        return result;
                    }

                    Execute(entry, image.LaunchPath, arguments.ToString(), workingDirectory, result);
                }

                if (result.ExitCode != 0)
                {
                    if (result.ErrorMessage.Length == 0)
                        result.ErrorMessage = entry.Name + " failed (exit code " + result.ExitCode + ")";
                    return result;
                }
                if (!File.Exists(output))
                {
                    result.ErrorMessage = entry.Name + " wrote no output (" + output + ")";
                    return result;
                }

                result.JavaScript = File.ReadAllText(output, Encoding.UTF8);
                result.Success = true;
                return result;
            }
            catch (Exception ex)
            {
                result.Success = false;
                result.JavaScript = "";
                result.ErrorMessage = entry.Name + ": " + ex.Message;
                return result;
            }
            finally
            {
                try { if (Directory.Exists(outDir)) Directory.Delete(outDir, true); }
                catch (Exception) { /* a temporary folder left behind is harmless */ }
            }
        }

        // The output file is always inside the new, empty folder of this run
        // ({outdir}), so a file from an earlier or a concurrent run is never
        // read. A relative Output is relative to {outdir}.
        internal static string ResolveOutput(string template, Dictionary<string, string> values, string outDir)
        {
            string expanded = TranspilerConfiguration.Expand(template, values);
            string path = Path.GetFullPath(Path.IsPathRooted(expanded) ? expanded : Path.Combine(outDir, expanded));
            string root = Path.GetFullPath(outDir).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            if (!path.StartsWith(root, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Output must be inside {outdir}: " + path);
            return path;
        }

        public static string ComputeSha256(Stream stream)
        {
            byte[] hash;
            using (SHA256 sha = SHA256.Create())
            {
                hash = sha.ComputeHash(stream);
            }
            var builder = new StringBuilder(64);
            foreach (byte b in hash) builder.Append(b.ToString("x2"));
            return builder.ToString();
        }

        internal static bool IsWindows
        {
            get { return Environment.OSVersion.Platform == PlatformID.Win32NT; }
        }

        private static void Execute(TranspilerEntry entry, string launchPath, string arguments, string workingDirectory, TranspileResult result)
        {
            var notes = new StringBuilder();
            OutputReader stdout = null, stderr = null;
            int timeoutMs = entry.TimeoutSeconds * 1000;
            bool timedOut = false;
            try
            {
                if (IsWindows)
                    NativeRunner.Run(launchPath, arguments, workingDirectory, timeoutMs, notes, result, ref timedOut, out stdout, out stderr);
                else
                    ManagedRun(launchPath, arguments, workingDirectory, timeoutMs, notes, result, ref timedOut, out stdout, out stderr);

                if (timedOut)
                {
                    result.ExitCode = -1;
                    result.ErrorMessage = entry.Name + " did not finish in " + entry.TimeoutSeconds + " seconds and was stopped";
                }
            }
            finally
            {
                var diagnostics = new StringBuilder();
                diagnostics.Append(notes.ToString());
                if (stdout != null) diagnostics.Append(stdout.Text);
                if (stderr != null) diagnostics.Append(stderr.Text);
                result.Diagnostics = diagnostics.ToString();
            }
        }

        // Waits for both readers until the deadline. Readers that are still
        // blocked (something outside the process tree holds the pipe) are
        // left behind as background threads.
        internal static void Drain(OutputReader stdout, OutputReader stderr, StringBuilder notes)
        {
            DateTime deadline = DateTime.UtcNow.AddMilliseconds(DrainMilliseconds);
            bool complete = true;
            foreach (OutputReader reader in new OutputReader[] { stdout, stderr })
            {
                if (reader == null) continue;
                int left = (int)Math.Max(0, (deadline - DateTime.UtcNow).TotalMilliseconds);
                if (!reader.Join(left)) complete = false;
            }
            if (!complete)
                notes.Append("[the output pipes were still open " + (DrainMilliseconds / 1000.0) + " s after the process ended; the output may be incomplete]\r\n");
        }

        // Outside Windows (the Mono tests): System.Diagnostics.Process, with the
        // same bounded readers and waits. There is no job object or process
        // tree here; only the process itself is stopped on a timeout.
        private static void ManagedRun(string launchPath, string arguments, string workingDirectory, int timeoutMs,
            StringBuilder notes, TranspileResult result, ref bool timedOut, out OutputReader stdout, out OutputReader stderr)
        {
            stdout = null;
            stderr = null;
            var startInfo = new ProcessStartInfo(launchPath, arguments);
            startInfo.UseShellExecute = false;
            startInfo.CreateNoWindow = true;
            startInfo.RedirectStandardOutput = true;
            startInfo.RedirectStandardError = true;
            startInfo.RedirectStandardInput = true;
            startInfo.WorkingDirectory = workingDirectory;
            notes.Append("[no job object outside Windows: only the process itself is stopped on a timeout]\r\n");

            using (var process = Process.Start(startInfo))
            {
                try { process.StandardInput.Close(); } catch (Exception) { }
                stdout = OutputReader.Start(process.StandardOutput.BaseStream, "stdout");
                stderr = OutputReader.Start(process.StandardError.BaseStream, "stderr");

                if (process.WaitForExit(timeoutMs))
                {
                    result.ExitCode = process.ExitCode;
                }
                else
                {
                    try { process.Kill(); } catch (Exception) { }
                    process.WaitForExit(DrainMilliseconds);
                    timedOut = true;
                }
                Drain(stdout, stderr, notes);
            }
        }
    }

    // Reads one output pipe on a background thread in fixed-size chunks and
    // keeps at most MaxOutputChars characters; the rest is read and dropped,
    // so the transpiler never blocks on a full pipe.
    internal sealed class OutputReader
    {
        private readonly Stream _stream;
        private readonly StringBuilder _text = new StringBuilder();
        private readonly Decoder _decoder;
        private readonly Thread _thread;
        private readonly object _sync = new object();
        private bool _truncated;
        private readonly string _name;

        private OutputReader(Stream stream, string name)
        {
            _stream = stream;
            _name = name;
            _decoder = Encoding.Default.GetDecoder();
            _thread = new Thread(Loop);
            _thread.IsBackground = true;
            _thread.Name = "WelsonJS transpiler " + name;
        }

        public static OutputReader Start(Stream stream, string name)
        {
            var reader = new OutputReader(stream, name);
            reader._thread.Start();
            return reader;
        }

        public bool Join(int milliseconds)
        {
            return _thread.Join(milliseconds);
        }

        public string Text
        {
            get
            {
                lock (_sync)
                {
                    string text = _text.ToString();
                    if (_truncated) text += "\r\n[" + _name + " truncated at " + TranspilerProcess.MaxOutputChars + " characters]\r\n";
                    return text;
                }
            }
        }

        internal void Append(char[] chars, int count)
        {
            lock (_sync)
            {
                int room = TranspilerProcess.MaxOutputChars - _text.Length;
                if (count > room)
                {
                    _truncated = true;
                    count = Math.Max(0, room);
                }
                if (count > 0) _text.Append(chars, 0, count);
            }
        }

        private void Loop()
        {
            var buffer = new byte[4096];
            var chars = new char[Encoding.Default.GetMaxCharCount(buffer.Length)];
            try
            {
                int read;
                while ((read = _stream.Read(buffer, 0, buffer.Length)) > 0)
                {
                    int count = _decoder.GetChars(buffer, 0, read, chars, 0);
                    Append(chars, count);
                }
            }
            catch (Exception)
            {
                // the pipe was closed or broken: the output ends here
            }
            finally
            {
                try { _stream.Close(); } catch (Exception) { }
            }
        }

        // For tests: a reader that is fed directly.
        internal static OutputReader ForTest(string name)
        {
            return new OutputReader(Stream.Null, name);
        }
    }

    // The verified executable, held open with the folders of its path for the
    // duration of the run (see TranspilerProcess).
    internal sealed class ExecutableImage : IDisposable
    {
        public FileStream Stream;
        public string LaunchPath;
        private readonly List<IntPtr> _folders = new List<IntPtr>();

        public static ExecutableImage Open(string path)
        {
            var image = new ExecutableImage();
            try
            {
                if (TranspilerProcess.IsWindows) image.OpenNative(path);
                else image.OpenManaged(path);
                return image;
            }
            catch
            {
                image.Dispose();
                throw;
            }
        }

        // The folders of a path, from the first one below the root to the
        // folder of the file: C:\a\b\x.exe gives C:\a and C:\a\b.
        internal static List<string> Ancestors(string path)
        {
            var folders = new List<string>();
            string root = Path.GetPathRoot(path);
            string folder = Path.GetDirectoryName(path);
            while (folder != null && folder.Length > root.Length)
            {
                folders.Insert(0, folder);
                folder = Path.GetDirectoryName(folder);
            }
            return folders;
        }

        private void OpenNative(string path)
        {
            foreach (string folder in Ancestors(path))
            {
                // FILE_LIST_DIRECTORY is a data access, so the share mode is
                // enforced: without FILE_SHARE_DELETE the folder cannot be
                // renamed or deleted while it is open.
                IntPtr handle = Native.CreateFile(folder, Native.FILE_LIST_DIRECTORY | Native.FILE_READ_ATTRIBUTES,
                    Native.FILE_SHARE_READ | Native.FILE_SHARE_WRITE, IntPtr.Zero, Native.OPEN_EXISTING,
                    Native.FILE_FLAG_BACKUP_SEMANTICS | Native.FILE_FLAG_OPEN_REPARSE_POINT, IntPtr.Zero);
                if (handle == Native.INVALID_HANDLE_VALUE)
                    throw Native.Fail("cannot open the folder " + folder);
                _folders.Add(handle);
                uint attributes = Native.GetAttributes(handle);
                if ((attributes & Native.FILE_ATTRIBUTE_REPARSE_POINT) != 0)
                    throw new IOException("the path contains a symbolic link, junction or other reparse point: " + folder);
                if ((attributes & Native.FILE_ATTRIBUTE_DIRECTORY) == 0)
                    throw new IOException("not a folder: " + folder);
            }

            IntPtr file = Native.CreateFile(path, Native.GENERIC_READ, Native.FILE_SHARE_READ, IntPtr.Zero,
                Native.OPEN_EXISTING, Native.FILE_FLAG_OPEN_REPARSE_POINT | Native.FILE_FLAG_SEQUENTIAL_SCAN, IntPtr.Zero);
            if (file == Native.INVALID_HANDLE_VALUE)
                throw Native.Fail("cannot open " + path);
            var safe = new SafeFileHandle(file, true);
            Stream = new FileStream(safe, FileAccess.Read);
            uint fileAttributes = Native.GetAttributes(file);
            if ((fileAttributes & Native.FILE_ATTRIBUTE_REPARSE_POINT) != 0)
                throw new IOException("the executable is a symbolic link or other reparse point");
            if ((fileAttributes & Native.FILE_ATTRIBUTE_DIRECTORY) != 0)
                throw new IOException("the executable is a folder");

            LaunchPath = Native.GetFinalPath(file) ?? path;
            if (!TranspilerConfiguration.IsLocalAbsolutePath(LaunchPath))
                throw new IOException("the executable resolves to a path that is not local: " + LaunchPath);
        }

        // Outside Windows (the Mono tests): the same checks with file
        // attributes, which Mono reports as ReparsePoint for symbolic links.
        private void OpenManaged(string path)
        {
            foreach (string folder in Ancestors(path))
            {
                if ((File.GetAttributes(folder) & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("the path contains a symbolic link, junction or other reparse point: " + folder);
            }
            if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
                throw new IOException("the executable is a symbolic link or other reparse point");
            Stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
            LaunchPath = path;
        }

        public void Dispose()
        {
            if (Stream != null)
            {
                try { Stream.Close(); } catch (Exception) { }
                Stream = null;
            }
            foreach (IntPtr handle in _folders) Native.CloseHandle(handle);
            _folders.Clear();
        }
    }

    // Windows: CreateProcess (suspended), job object, pipes, process tree.
    internal static class NativeRunner
    {
        public static void Run(string launchPath, string arguments, string workingDirectory, int timeoutMs,
            StringBuilder notes, TranspileResult result, ref bool timedOut, out OutputReader stdout, out OutputReader stderr)
        {
            stdout = null;
            stderr = null;
            bool finished = false;
            IntPtr outRead = IntPtr.Zero, outWrite = IntPtr.Zero, errRead = IntPtr.Zero, errWrite = IntPtr.Zero;
            IntPtr inRead = IntPtr.Zero, inWrite = IntPtr.Zero;
            IntPtr job = IntPtr.Zero;
            var pi = new Native.PROCESS_INFORMATION();
            try
            {
                Native.CreateInheritablePipe(out outRead, out outWrite, true);
                Native.CreateInheritablePipe(out errRead, out errWrite, true);
                Native.CreateInheritablePipe(out inRead, out inWrite, false);

                try { job = TranspilerJob.Create(); }
                catch (Exception ex) { notes.Append("[job object not used: " + ex.Message + "]\r\n"); }

                var si = new Native.STARTUPINFO();
                si.cb = Marshal.SizeOf(typeof(Native.STARTUPINFO));
                si.dwFlags = Native.STARTF_USESTDHANDLES | Native.STARTF_USESHOWWINDOW;
                si.wShowWindow = 0; // SW_HIDE
                si.hStdInput = inRead;
                si.hStdOutput = outWrite;
                si.hStdError = errWrite;

                var commandLine = new StringBuilder(TranspilerConfiguration.QuoteArgument(launchPath));
                if (arguments.Length > 0) commandLine.Append(' ').Append(arguments);

                if (!Native.CreateProcess(launchPath, commandLine, IntPtr.Zero, IntPtr.Zero, true,
                        Native.CREATE_SUSPENDED | Native.CREATE_NO_WINDOW, IntPtr.Zero, workingDirectory, ref si, out pi))
                    throw Native.Fail("CreateProcess failed for " + launchPath);

                // The child has its copies; close ours so the pipes end with it.
                Native.CloseAndClear(ref outWrite);
                Native.CloseAndClear(ref errWrite);
                Native.CloseAndClear(ref inRead);
                Native.CloseAndClear(ref inWrite);

                if (job != IntPtr.Zero)
                {
                    try { TranspilerJob.Assign(job, pi.hProcess); }
                    catch (Exception ex)
                    {
                        notes.Append("[job object not used: " + ex.Message + "; the process tree is stopped by process ID instead]\r\n");
                        TranspilerJob.Close(job);
                        job = IntPtr.Zero;
                    }
                }
                long rootCreated = Native.GetCreationTime(pi.hProcess);

                stdout = OutputReader.Start(new FileStream(new SafeFileHandle(outRead, true), FileAccess.Read, 4096, false), "stdout");
                outRead = IntPtr.Zero;
                stderr = OutputReader.Start(new FileStream(new SafeFileHandle(errRead, true), FileAccess.Read, 4096, false), "stderr");
                errRead = IntPtr.Zero;

                Native.ResumeThread(pi.hThread);

                uint wait = Native.WaitForSingleObject(pi.hProcess, (uint)timeoutMs);
                timedOut = wait != Native.WAIT_OBJECT_0;

                // Stop what is left: everything on a timeout, and anything the
                // transpiler started and left running when it has exited.
                if (job != IntPtr.Zero) Native.TerminateJobObject(job, 1);
                else ProcessTree.Terminate(pi.dwProcessId, rootCreated, notes);
                if (timedOut)
                {
                    Native.TerminateProcess(pi.hProcess, 1);
                    Native.WaitForSingleObject(pi.hProcess, (uint)TranspilerProcess.DrainMilliseconds);
                }
                else
                {
                    uint code;
                    result.ExitCode = Native.GetExitCodeProcess(pi.hProcess, out code) ? unchecked((int)code) : -1;
                }

                finished = true;
                TranspilerProcess.Drain(stdout, stderr, notes);
            }
            finally
            {
                // A process left suspended or running by an exception is stopped.
                if (!finished && pi.hProcess != IntPtr.Zero) Native.TerminateProcess(pi.hProcess, 1);
                TranspilerJob.Close(job);
                Native.CloseAndClear(ref pi.hThread);
                Native.CloseAndClear(ref pi.hProcess);
                Native.CloseAndClear(ref outRead);
                Native.CloseAndClear(ref outWrite);
                Native.CloseAndClear(ref errRead);
                Native.CloseAndClear(ref errWrite);
                Native.CloseAndClear(ref inRead);
                Native.CloseAndClear(ref inWrite);
            }
        }
    }

    // Without a job object: the descendants of the transpiler, found with a
    // Toolhelp snapshot (parent process IDs, checked against creation times
    // so that a reused process ID is not followed), are terminated. A
    // descendant whose parent has already exited cannot be found this way.
    internal static class ProcessTree
    {
        public static void Terminate(int rootId, long rootCreated, StringBuilder notes)
        {
            try
            {
                var parents = Native.SnapshotParents();
                var created = new Dictionary<int, long>();
                var tree = new List<int>();
                var pending = new List<int>();
                pending.Add(rootId);
                created[rootId] = rootCreated;
                for (int next = 0; next < pending.Count; next++)
                {
                    int parent = pending[next];
                    foreach (KeyValuePair<int, int> pair in parents)
                    {
                        if (pair.Value != parent || pair.Key == parent || created.ContainsKey(pair.Key)) continue;
                        long time = Native.GetCreationTime(pair.Key);
                        if (time == 0 || time < created[parent]) continue; // gone, or a reused ID
                        created[pair.Key] = time;
                        tree.Add(pair.Key);
                        pending.Add(pair.Key);
                    }
                }
                foreach (int id in tree) Native.TerminateProcessById(id);
            }
            catch (Exception ex)
            {
                notes.Append("[could not stop the processes started by the transpiler: " + ex.Message + "]\r\n");
            }
        }
    }

    internal static class Native
    {
        public static readonly IntPtr INVALID_HANDLE_VALUE = new IntPtr(-1);
        public const uint GENERIC_READ = 0x80000000;
        public const uint FILE_LIST_DIRECTORY = 0x0001;
        public const uint FILE_READ_ATTRIBUTES = 0x0080;
        public const uint FILE_SHARE_READ = 0x1;
        public const uint FILE_SHARE_WRITE = 0x2;
        public const uint OPEN_EXISTING = 3;
        public const uint FILE_FLAG_BACKUP_SEMANTICS = 0x02000000;
        public const uint FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000;
        public const uint FILE_FLAG_SEQUENTIAL_SCAN = 0x08000000;
        public const uint FILE_ATTRIBUTE_DIRECTORY = 0x10;
        public const uint FILE_ATTRIBUTE_REPARSE_POINT = 0x400;
        public const uint CREATE_SUSPENDED = 0x00000004;
        public const uint CREATE_NO_WINDOW = 0x08000000;
        public const int STARTF_USESHOWWINDOW = 0x00000001;
        public const int STARTF_USESTDHANDLES = 0x00000100;
        public const uint WAIT_OBJECT_0 = 0;
        public const uint HANDLE_FLAG_INHERIT = 1;
        public const uint PROCESS_TERMINATE = 0x0001;
        public const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
        public const uint PROCESS_QUERY_INFORMATION = 0x0400;
        public const uint TH32CS_SNAPPROCESS = 0x2;

        [StructLayout(LayoutKind.Sequential)]
        public struct SECURITY_ATTRIBUTES
        {
            public int nLength;
            public IntPtr lpSecurityDescriptor;
            public int bInheritHandle;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        public struct STARTUPINFO
        {
            public int cb;
            public string lpReserved;
            public string lpDesktop;
            public string lpTitle;
            public int dwX;
            public int dwY;
            public int dwXSize;
            public int dwYSize;
            public int dwXCountChars;
            public int dwYCountChars;
            public int dwFillAttribute;
            public int dwFlags;
            public short wShowWindow;
            public short cbReserved2;
            public IntPtr lpReserved2;
            public IntPtr hStdInput;
            public IntPtr hStdOutput;
            public IntPtr hStdError;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct PROCESS_INFORMATION
        {
            public IntPtr hProcess;
            public IntPtr hThread;
            public int dwProcessId;
            public int dwThreadId;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct BY_HANDLE_FILE_INFORMATION
        {
            public uint dwFileAttributes;
            public uint ftCreationTimeLow, ftCreationTimeHigh;
            public uint ftLastAccessTimeLow, ftLastAccessTimeHigh;
            public uint ftLastWriteTimeLow, ftLastWriteTimeHigh;
            public uint dwVolumeSerialNumber;
            public uint nFileSizeHigh, nFileSizeLow;
            public uint nNumberOfLinks;
            public uint nFileIndexHigh, nFileIndexLow;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct PROCESSENTRY32
        {
            public uint dwSize;
            public uint cntUsage;
            public int th32ProcessID;
            public IntPtr th32DefaultHeapID;
            public uint th32ModuleID;
            public uint cntThreads;
            public int th32ParentProcessID;
            public int pcPriClassBase;
            public uint dwFlags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
            public string szExeFile;
        }

        // An exception for the last Win32 error: "<what>: <system message> (<code>)".
        public static Win32Exception Fail(string what)
        {
            int code = Marshal.GetLastWin32Error();
            return new Win32Exception(code, what + ": " + new Win32Exception(code).Message + " (" + code + ")");
        }

        public static uint GetAttributes(IntPtr handle)
        {
            BY_HANDLE_FILE_INFORMATION info;
            if (!GetFileInformationByHandle(handle, out info))
                throw Native.Fail("GetFileInformationByHandle failed");
            return info.dwFileAttributes;
        }

        // The path of an open file as Windows resolves it, without the \\?\
        // prefix, or null before Windows Vista or when it cannot be read.
        public static string GetFinalPath(IntPtr handle)
        {
            try
            {
                var buffer = new StringBuilder(1024);
                uint length = GetFinalPathNameByHandle(handle, buffer, (uint)buffer.Capacity, 0);
                if (length == 0 || length >= buffer.Capacity)
                    return null; // the folders are pinned, so the configured path names the same file
                string path = buffer.ToString();
                if (path.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) return @"\\" + path.Substring(8);
                if (path.StartsWith(@"\\?\", StringComparison.Ordinal)) return path.Substring(4);
                return path;
            }
            catch (EntryPointNotFoundException)
            {
                return null;
            }
        }

        public static void CreateInheritablePipe(out IntPtr read, out IntPtr write, bool parentReads)
        {
            var sa = new SECURITY_ATTRIBUTES();
            sa.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES));
            sa.bInheritHandle = 1;
            if (!CreatePipe(out read, out write, ref sa, 0))
                throw Native.Fail("CreatePipe failed");
            // only the child's end is inherited
            if (!SetHandleInformation(parentReads ? read : write, HANDLE_FLAG_INHERIT, 0))
                throw Native.Fail("SetHandleInformation failed");
        }

        public static void CloseAndClear(ref IntPtr handle)
        {
            if (handle != IntPtr.Zero && handle != INVALID_HANDLE_VALUE) CloseHandle(handle);
            handle = IntPtr.Zero;
        }

        public static long GetCreationTime(IntPtr process)
        {
            long creation, exit, kernel, user;
            return GetProcessTimes(process, out creation, out exit, out kernel, out user) ? creation : 0;
        }

        public static long GetCreationTime(int processId)
        {
            IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId);
            if (process == IntPtr.Zero) process = OpenProcess(PROCESS_QUERY_INFORMATION, false, processId);
            if (process == IntPtr.Zero) return 0;
            try { return GetCreationTime(process); }
            finally { CloseHandle(process); }
        }

        public static void TerminateProcessById(int processId)
        {
            IntPtr process = OpenProcess(PROCESS_TERMINATE, false, processId);
            if (process == IntPtr.Zero) return;
            try { TerminateProcess(process, 1); }
            finally { CloseHandle(process); }
        }

        // process ID -> parent process ID
        public static Dictionary<int, int> SnapshotParents()
        {
            var parents = new Dictionary<int, int>();
            IntPtr snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if (snapshot == INVALID_HANDLE_VALUE)
                throw Native.Fail("CreateToolhelp32Snapshot failed");
            try
            {
                var entry = new PROCESSENTRY32();
                entry.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
                if (Process32First(snapshot, ref entry))
                {
                    do { parents[entry.th32ProcessID] = entry.th32ParentProcessID; }
                    while (Process32Next(snapshot, ref entry));
                }
            }
            finally
            {
                CloseHandle(snapshot);
            }
            return parents;
        }

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "CreateFileW")]
        public static extern IntPtr CreateFile(string lpFileName, uint dwDesiredAccess, uint dwShareMode, IntPtr lpSecurityAttributes,
            uint dwCreationDisposition, uint dwFlagsAndAttributes, IntPtr hTemplateFile);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetFileInformationByHandle(IntPtr hFile, out BY_HANDLE_FILE_INFORMATION lpFileInformation);

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "GetFinalPathNameByHandleW")]
        private static extern uint GetFinalPathNameByHandle(IntPtr hFile, StringBuilder lpszFilePath, uint cchFilePath, uint dwFlags);

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "CreateProcessW")]
        public static extern bool CreateProcess(string lpApplicationName, StringBuilder lpCommandLine, IntPtr lpProcessAttributes,
            IntPtr lpThreadAttributes, bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory,
            ref STARTUPINFO lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CreatePipe(out IntPtr hReadPipe, out IntPtr hWritePipe, ref SECURITY_ATTRIBUTES lpPipeAttributes, uint nSize);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetHandleInformation(IntPtr hObject, uint dwMask, uint dwFlags);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern uint ResumeThread(IntPtr hThread);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool TerminateJobObject(IntPtr hJob, uint uExitCode);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, int dwProcessId);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetProcessTimes(IntPtr hProcess, out long lpCreationTime, out long lpExitTime, out long lpKernelTime, out long lpUserTime);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "Process32FirstW")]
        private static extern bool Process32First(IntPtr hSnapshot, ref PROCESSENTRY32 lppe);

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "Process32NextW")]
        private static extern bool Process32Next(IntPtr hSnapshot, ref PROCESSENTRY32 lppe);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool CloseHandle(IntPtr hObject);
    }

    // A job object per run with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: the
    // transpiler and the processes it starts end when the job is closed, and
    // when the host process (cscript, mshta) ends without closing it. On
    // Windows 7 and earlier a process that is already in a job (for example one
    // started by the launcher) cannot join another; the process tree is then
    // stopped by process ID (ProcessTree) and the Diagnostics say so.
    internal static class TranspilerJob
    {
        private const int JobObjectExtendedLimitInformation = 9;
        private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;

        public static IntPtr Create()
        {
            IntPtr job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero) throw Native.Fail("CreateJobObject failed");

            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            int length = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr buffer = Marshal.AllocHGlobal(length);
            try
            {
                Marshal.StructureToPtr(info, buffer, false);
                if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, buffer, (uint)length))
                {
                    int error = Marshal.GetLastWin32Error();
                    CloseHandle(job);
                    throw new Win32Exception(error, "SetInformationJobObject failed");
                }
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
            return job;
        }

        public static void Assign(IntPtr job, IntPtr process)
        {
            if (!AssignProcessToJobObject(job, process))
                throw Native.Fail("AssignProcessToJobObject failed");
        }

        public static void Close(IntPtr job)
        {
            if (job != IntPtr.Zero) CloseHandle(job);
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "CreateJobObjectW")]
        private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(IntPtr hJob, int jobObjectInfoClass, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);
    }
}
