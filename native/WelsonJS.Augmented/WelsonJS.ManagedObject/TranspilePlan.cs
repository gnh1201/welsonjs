// TranspilePlan.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Namhyeon Go, Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
using System;
using System.Globalization;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;

namespace WelsonJS.ManagedObject
{
    // Returned to scripts by TranspilerService.Prepare(): what app.js runs.
    // The values are read-only for scripts; Collect() uses its own copy of
    // the plan, found by Token, so changing nothing here can widen what
    // Collect reads.
    [ComVisible(true)]
    [ClassInterface(ClassInterfaceType.AutoDispatch)]
    public sealed class TranspilePlan
    {
        // True when the plan can be run; otherwise ErrorMessage says why and
        // nothing is held (no token).
        public bool Success { get; internal set; }

        public string ErrorMessage { get; internal set; }

        // Pass to Collect() or Dispose(). 32 hexadecimal digits, used once.
        public string Token { get; internal set; }

        // The section name in transpilers.ini and its Module value.
        public string Transpiler { get; internal set; }
        public string Module { get; internal set; }

        // The verified executable: the path Windows reports for the handle
        // that was hashed. It stays open (no write, rename or delete) until
        // Collect() or Dispose().
        public string Executable { get; internal set; }

        // Its SHA-256 (lower-case hex), as computed and matched.
        public string Sha256 { get; internal set; }

        // The expanded arguments, without the executable.
        public int ArgumentCount
        {
            get { return _arguments.Length; }
        }

        public string GetArgument(int index)
        {
            return _arguments[index];
        }

        // The same as an array (in JScript: new VBArray(plan.Arguments).toArray()).
        public object[] Arguments
        {
            get { return (object[])_arguments.Clone(); }
        }

        // The quoted executable and arguments (CommandLineToArgvW rules), for
        // WScript.Shell Exec. It never contains '%', which Exec would expand.
        public string CommandLine { get; internal set; }

        // Set as the current directory while the process is started.
        public string WorkingDirectory { get; internal set; }

        // The empty folder of this plan ({outdir}) and the file Collect reads.
        public string OutputDirectory { get; internal set; }
        public string OutputPath { get; internal set; }

        // Stop the process after this long (Exec.Terminate); CollectExec
        // then records the timeout.
        public int TimeoutMilliseconds { get; internal set; }

        // How long app.js waits between Status checks.
        public int PollMilliseconds
        {
            get { return 50; }
        }

        // True when elapsedMilliseconds has reached TimeoutMilliseconds.
        // JScript numbers arrive as Double.
        public bool IsTimedOut([Optional] object elapsedMilliseconds)
        {
            if (elapsedMilliseconds == null || elapsedMilliseconds is Missing || elapsedMilliseconds is DBNull)
                return false;
            try
            {
                return Convert.ToDouble(elapsedMilliseconds, CultureInfo.InvariantCulture) >= TimeoutMilliseconds;
            }
            catch (Exception)
            {
                return false;
            }
        }

        // True while the process (a WshScriptExec) is still running (Status 0).
        // An optional Refresh() is called first, so a stand-in can update Status.
        public bool IsRunning([Optional] object exec)
        {
            if (exec == null || exec is Missing || exec is DBNull) return false;
            Dispatch.TryRefresh(exec);
            try
            {
                return Convert.ToInt32(Dispatch.GetProperty(exec, "Status"), CultureInfo.InvariantCulture) == 0;
            }
            catch (Exception)
            {
                return false;
            }
        }

        // Keep at most this many characters of each stream (CollectExec caps).
        public int MaxOutputChars
        {
            get { return TranspilerFiles.MaxOutputChars; }
        }

        private string[] _arguments = new string[0];

        internal void SetArguments(string[] arguments)
        {
            _arguments = arguments;
            var line = new StringBuilder(TranspilerConfiguration.QuoteArgument(Executable));
            foreach (string argument in arguments) line.Append(' ').Append(TranspilerConfiguration.QuoteArgument(argument));
            CommandLine = line.ToString();
        }

        public TranspilePlan()
        {
            ErrorMessage = "";
            Token = "";
            Transpiler = "";
            Module = "";
            Executable = "";
            Sha256 = "";
            CommandLine = "";
            WorkingDirectory = "";
            OutputDirectory = "";
            OutputPath = "";
        }
    }

    // What the service keeps for an open plan.
    internal sealed class PlanState
    {
        public string Token;
        public TranspilerEntry Entry;
        public ExecutableImage Image;
        public PinnedFolder OutDir;
        public string OutputPath;
        public DateTime Created;
        public int TimeoutMilliseconds;
        public DebugCallback Callback;

        // Releases the executable and deletes the output folder. Returns null
        // or the reason the folder could not be deleted.
        public string Release()
        {
            if (Image != null)
            {
                Image.Dispose();
                Image = null;
            }
            string error = null;
            if (OutDir != null)
            {
                error = OutDir.Delete();
                OutDir = null;
            }
            return error;
        }
    }
}
