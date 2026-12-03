// TranspilerModules.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Namhyeon Go, Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
using System;

namespace WelsonJS.ManagedObject
{
    // Turns the file a transpiler wrote into the module text that require()
    // evaluates, according to the Module value of the transpilers.ini entry.
    // An empty Module leaves the text as it is. app.js does not shape anything.
    internal static class TranspilerModules
    {
        // The only Module value with a built-in shape, besides an empty one.
        public const string Pas2js = "pas2js";

        public static bool IsKnown(string name)
        {
            if (name == null || name.Length == 0) return true;
            return name.Equals(Pas2js, StringComparison.OrdinalIgnoreCase);
        }

        // Applies the shape for module, or throws if it is not known.
        public static string Shape(string module, string javascript)
        {
            if (module == null || module.Length == 0) return javascript ?? "";
            if (module.Equals(Pas2js, StringComparison.OrdinalIgnoreCase))
                return ShapePas2js(javascript);
            throw new InvalidOperationException("unknown Module=" + module + " (supported: " + Pas2js + ")");
        }

        // The Pascal program runs when main() is called, like the main() of
        // the other languages, not when the module is loaded (a unit has no
        // program to run). exports.pas is the unit table.
        internal static string ShapePas2js(string text)
        {
            if (text == null || text.Length == 0) return "";

            const string runCall = "rtl.run();";
            int runPos = text.LastIndexOf(runCall);
            if (runPos >= 0)
            {
                text = text.Substring(0, runPos)
                    + "exports.main = function(args) { rtl.run(); };"
                    + text.Substring(runPos + runCall.Length);
            }
            return text + "\nexports.pas = pas;";
        }
    }
}
