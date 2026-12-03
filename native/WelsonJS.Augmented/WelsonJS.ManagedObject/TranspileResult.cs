// TranspileResult.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Namhyeon Go, Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
using System.Runtime.InteropServices;

namespace WelsonJS.ManagedObject
{
    // Returned to scripts by TranspilerService.Transpile(). It must be COM
    // visible, otherwise scripts cannot read its properties through IDispatch.
    [ComVisible(true)]
    [ClassInterface(ClassInterfaceType.AutoDispatch)]
    public sealed class TranspileResult
    {
        // True when the transpiler ran, exited with 0 and wrote its output.
        public bool Success { get; set; }

        // The generated JavaScript ("" on failure).
        public string JavaScript { get; set; }

        // Why it failed ("" on success).
        public string ErrorMessage { get; set; }

        // What the transpiler wrote to standard output and error, and notes
        // such as a job object that could not be used.
        public string Diagnostics { get; set; }

        // The transpiler's exit code, or -1 when it was not started.
        public int ExitCode { get; set; }

        // The section name in transpilers.ini ("" when none matched).
        public string Transpiler { get; set; }

        // The Module value of the entry ("" when not set): tells app.js how to
        // turn the generated JavaScript into a module, for example "pas2js".
        public string Module { get; set; }

        public TranspileResult()
        {
            JavaScript = "";
            ErrorMessage = "";
            Diagnostics = "";
            ExitCode = -1;
            Transpiler = "";
            Module = "";
        }
    }
}
