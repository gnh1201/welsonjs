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

namespace WelsonJS.ManagedObject
{
    // Runs one registered transpiler (see TranspilerService) after checking
    // the SHA-256 of its executable.
    //
    // The executable is opened with FileShare.Read (no write, rename or
    // delete by others), hashed through that handle, and the handle is kept
    // open until the process has exited. So the file that was verified is the
    // file that runs: it cannot be replaced between the check and the start.
    // Only the executable is verified; files it reads (for example its
    // configuration and units) are not.
    internal static class TranspilerProcess
    {
        private const int MaxDiagnosticsChars = 64 * 1024;

        public static TranspileResult Run(TranspilerEntry entry, string sourcePath)
        {
            var result = new TranspileResult();
            result.Transpiler = entry.Name;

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
                string output = Path.GetFullPath(TranspilerConfiguration.Expand(entry.Output, values));
                values["output"] = output;

                var arguments = new StringBuilder();
                foreach (string argument in entry.Arguments)
                {
                    if (arguments.Length > 0) arguments.Append(' ');
                    arguments.Append(TranspilerConfiguration.QuoteArgument(TranspilerConfiguration.Expand(argument, values)));
                }
                string workingDirectory = TranspilerConfiguration.Expand(entry.WorkingDirectory, values);

                FileStream image;
                try
                {
                    image = new FileStream(entry.Executable, FileMode.Open, FileAccess.Read, FileShare.Read);
                }
                catch (Exception ex)
                {
                    result.ErrorMessage = "Cannot open the executable " + entry.Executable + ": " + ex.Message;
                    return result;
                }

                using (image)
                {
                    string actual = ComputeSha256(image);
                    if (!TranspilerConfiguration.HashEquals(actual, entry.Sha256))
                    {
                        result.ErrorMessage = "SHA-256 verification failed for " + entry.Executable +
                            ": expected " + entry.Sha256 + ", got " + actual + ". The transpiler was not run.";
                        return result;
                    }

                    Execute(entry, arguments.ToString(), workingDirectory, result);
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

        private static void Execute(TranspilerEntry entry, string arguments, string workingDirectory, TranspileResult result)
        {
            var diagnostics = new StringBuilder();
            var sync = new object();
            DataReceivedEventHandler keep = delegate (object sender, DataReceivedEventArgs e)
            {
                if (e.Data == null) return;
                lock (sync)
                {
                    if (diagnostics.Length < MaxDiagnosticsChars) diagnostics.AppendLine(e.Data);
                }
            };

            var startInfo = new ProcessStartInfo(entry.Executable, arguments);
            startInfo.UseShellExecute = false;
            startInfo.CreateNoWindow = true;
            startInfo.RedirectStandardOutput = true;
            startInfo.RedirectStandardError = true;
            startInfo.RedirectStandardInput = true;
            startInfo.WorkingDirectory = workingDirectory;

            IntPtr job = IntPtr.Zero;
            using (var process = new Process())
            {
                process.StartInfo = startInfo;
                process.OutputDataReceived += keep;
                process.ErrorDataReceived += keep;
                try
                {
                    job = TranspilerJob.Create();
                }
                catch (Exception ex)
                {
                    lock (sync) diagnostics.AppendLine("[job object not used: " + ex.Message + "]");
                }

                try
                {
                    process.Start();
                    if (job != IntPtr.Zero)
                    {
                        try { TranspilerJob.Assign(job, process.Handle); }
                        catch (Exception ex) { lock (sync) diagnostics.AppendLine("[job object not used: " + ex.Message + "]"); }
                    }
                    try { process.StandardInput.Close(); } catch (Exception) { }
                    process.BeginOutputReadLine();
                    process.BeginErrorReadLine();

                    if (!process.WaitForExit(entry.TimeoutSeconds * 1000))
                    {
                        try { process.Kill(); } catch (Exception) { }
                        result.ErrorMessage = entry.Name + " did not finish in " + entry.TimeoutSeconds + " seconds and was stopped";
                        result.ExitCode = -1;
                    }
                    else
                    {
                        result.ExitCode = process.ExitCode;
                    }
                }
                finally
                {
                    // Closing the job ends anything the transpiler left running,
                    // which also closes the output pipes for the wait below.
                    TranspilerJob.Close(job);
                }
                try { process.WaitForExit(); } catch (Exception) { }
            }
            lock (sync) result.Diagnostics = diagnostics.ToString();
        }
    }

    // A job object per run with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: the
    // transpiler and the processes it starts end when the job is closed, and
    // when the host process (cscript, mshta) ends without closing it. On
    // Windows 7 and earlier a process that is already in a job (for example one
    // started by the launcher) cannot join another; the run then continues
    // without it and the Diagnostics say so.
    internal static class TranspilerJob
    {
        private const int JobObjectExtendedLimitInformation = 9;
        private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;

        public static IntPtr Create()
        {
            IntPtr job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateJobObject failed");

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
                throw new Win32Exception(Marshal.GetLastWin32Error(), "AssignProcessToJobObject failed");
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
