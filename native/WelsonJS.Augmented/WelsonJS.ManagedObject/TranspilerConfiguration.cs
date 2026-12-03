// TranspilerConfiguration.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Namhyeon Go, Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace WelsonJS.ManagedObject
{
    // One transpiler registered in transpilers.ini (see TranspilerService).
    internal sealed class TranspilerEntry
    {
        public string Name;
        public string ConfigPath;
        public List<string> Extensions = new List<string>();
        public string Executable;            // canonical full path
        public string Sha256;                // 64 lower-case hex digits
        public List<string> Arguments = new List<string>();
        public string Output;                // template, default {outdir}\{name}.js
        public string WorkingDirectory;      // template, default {sourcedir}
        public string Module = "";           // how the service shapes the output ("" = as it is)
        public int TimeoutSeconds = TranspilerConfiguration.DefaultTimeoutSeconds;

        // Set when the entry is invalid. An invalid entry still claims its
        // extensions, so that a file of that format is never run through
        // another, unverified path: Transpile() reports this error instead.
        public string Error;
    }

    // Reads transpilers.ini files: one section per transpiler.
    //
    //   [pas2js]
    //   Extensions=.pas,.pp
    //   Executable=out\pas2js\x86_64-win64\bin\pas2js.exe
    //   Sha256=<SHA-256 of the executable, required>
    //   Arguments=-Tnodejs -Pecmascript5 -Jc -Jirtl.js -FU{outdir} -FE{outdir} {source}
    //   Output={outdir}\{name}.js
    //   Timeout=60
    //   Module=pas2js
    //
    // Lines starting with ';' or '#' are comments. Values are not unquoted,
    // except that Arguments is split into arguments (see SplitArguments).
    internal static class TranspilerConfiguration
    {
        public const string FileName = "transpilers.ini";
        public const int DefaultTimeoutSeconds = 60;
        public const int MaxTimeoutSeconds = 600;

        private static readonly string[] Placeholders = {
            "source", "sourcedir", "name", "outdir", "output", "exedir"
        };

        // Parses one file. Sections with the same name replace earlier ones
        // (in the order of the files given to Merge).
        public static List<TranspilerEntry> Parse(string text, string configPath, List<string> errors)
        {
            var entries = new List<TranspilerEntry>();
            TranspilerEntry current = null;
            Dictionary<string, string> values = null;
            string[] lines = text.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n');

            for (int i = 0; i < lines.Length; i++)
            {
                string line = lines[i].Trim();
                if (i == 0 && line.Length > 0 && line[0] == '\uFEFF') line = line.Substring(1).Trim();
                if (line.Length == 0 || line[0] == ';' || line[0] == '#') continue;

                if (line[0] == '[')
                {
                    if (current != null) entries.Add(Build(current, values, configPath));
                    if (line[line.Length - 1] != ']' || line.Length < 3)
                    {
                        errors.Add(configPath + ":" + (i + 1) + ": invalid section header");
                        current = null;
                        continue;
                    }
                    current = new TranspilerEntry();
                    current.Name = line.Substring(1, line.Length - 2).Trim();
                    current.ConfigPath = configPath;
                    values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                    continue;
                }

                int eq = line.IndexOf('=');
                if (current == null || eq <= 0)
                {
                    errors.Add(configPath + ":" + (i + 1) + ": expected [name] or key=value");
                    continue;
                }
                values[line.Substring(0, eq).Trim()] = line.Substring(eq + 1).Trim();
            }
            if (current != null) entries.Add(Build(current, values, configPath));
            return entries;
        }

        private static TranspilerEntry Build(TranspilerEntry entry, Dictionary<string, string> values, string configPath)
        {
            try
            {
                string value;

                if (!values.TryGetValue("Extensions", out value) || value.Length == 0)
                    throw new FormatException("Extensions is required");
                foreach (string item in value.Split(','))
                {
                    string ext = item.Trim().ToLowerInvariant();
                    if (ext.Length == 0) continue;
                    if (ext[0] != '.') ext = "." + ext;
                    if (ext == ".js" || !IsExtension(ext))
                        throw new FormatException("invalid extension (one part such as .pas, letters, digits and _ only; not .js): " + item.Trim());
                    if (!entry.Extensions.Contains(ext)) entry.Extensions.Add(ext);
                }
                if (entry.Extensions.Count == 0) throw new FormatException("Extensions is required");

                // Claim the extensions before the other checks, so that an entry
                // with a bad hash or path still refuses to run (see Error).
                if (!values.TryGetValue("Sha256", out value) || !IsSha256(value))
                    throw new FormatException("Sha256 is required: the SHA-256 of the executable, 64 hexadecimal digits");
                entry.Sha256 = value.ToLowerInvariant();

                if (!values.TryGetValue("Arguments", out value) || value.Length == 0)
                    throw new FormatException("Arguments is required");
                entry.Arguments = SplitArguments(value);
                foreach (string argument in entry.Arguments) CheckPlaceholders(argument);

                entry.Output = values.TryGetValue("Output", out value) && value.Length > 0 ? value : "{outdir}\\{name}.js";
                CheckPlaceholders(entry.Output);
                CheckOutput(entry.Output);
                entry.WorkingDirectory = values.TryGetValue("WorkingDirectory", out value) && value.Length > 0 ? value : "{sourcedir}";
                CheckPlaceholders(entry.WorkingDirectory);

                if (values.TryGetValue("Module", out value) && value.Length > 0)
                {
                    if (!IsName(value)) throw new FormatException("invalid Module (letters, digits, _ and - only): " + value);
                    if (!TranspilerModules.IsKnown(value)) throw new FormatException("unknown Module (supported: " + TranspilerModules.Pas2js + "): " + value);
                    entry.Module = value.ToLowerInvariant();
                }

                if (values.TryGetValue("Timeout", out value) && value.Length > 0)
                {
                    int seconds;
                    if (!int.TryParse(value, out seconds) || seconds < 1 || seconds > MaxTimeoutSeconds)
                        throw new FormatException("Timeout must be 1 to " + MaxTimeoutSeconds + " seconds");
                    entry.TimeoutSeconds = seconds;
                }

                if (!values.TryGetValue("Executable", out value) || value.Length == 0)
                    throw new FormatException("Executable is required");
                entry.Executable = ResolveExecutable(value, Path.GetDirectoryName(configPath));
            }
            catch (Exception ex)
            {
                entry.Error = configPath + ": [" + entry.Name + "] " + ex.Message;
            }
            return entry;
        }

        // One extension part: '.', then ASCII letters, digits or '_' (the same
        // rule as require._hasTranspiler in app.js).
        public static bool IsExtension(string ext)
        {
            if (ext == null || ext.Length < 2 || ext[0] != '.') return false;
            for (int i = 1; i < ext.Length; i++)
            {
                char c = ext[i];
                if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_')) return false;
            }
            return true;
        }

        private static bool IsName(string value)
        {
            if (value == null || value.Length == 0) return false;
            foreach (char c in value)
            {
                if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-')) return false;
            }
            return true;
        }

        // Output must be in the folder of the run: "{outdir}\..." or a path
        // relative to {outdir}, without "..".
        private static void CheckOutput(string template)
        {
            string rest = template;
            if (rest.StartsWith("{outdir}", StringComparison.OrdinalIgnoreCase))
            {
                rest = rest.Substring("{outdir}".Length);
                if (rest.Length == 0 || (rest[0] != '\\' && rest[0] != '/'))
                    throw new FormatException("Output must name a file inside {outdir}: " + template);
                rest = rest.Substring(1);
            }
            else if (rest.Length == 0 || rest[0] == '\\' || rest[0] == '/' || rest.IndexOf(':') >= 0 || rest[0] == '{' && !rest.StartsWith("{name}", StringComparison.OrdinalIgnoreCase))
            {
                throw new FormatException("Output must be {outdir}\\... or a path relative to {outdir}: " + template);
            }
            if (rest.IndexOf("{outdir}", StringComparison.OrdinalIgnoreCase) >= 0 || rest.IndexOf("{source", StringComparison.OrdinalIgnoreCase) >= 0
                || rest.IndexOf("{exedir}", StringComparison.OrdinalIgnoreCase) >= 0 || rest.IndexOf("{output}", StringComparison.OrdinalIgnoreCase) >= 0)
                throw new FormatException("Output may use only {outdir} at the start and {name}: " + template);
            foreach (string part in rest.Split('\\', '/'))
            {
                if (part == "..") throw new FormatException("Output must not contain '..': " + template);
            }
        }

        public static bool IsSha256(string value)
        {
            if (value == null || value.Length != 64) return false;
            foreach (char c in value)
            {
                if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'))) return false;
            }
            return true;
        }

        // Compares two hexadecimal hashes without stopping at the first
        // difference, ignoring case.
        public static bool HashEquals(string a, string b)
        {
            if (a == null || b == null) return false;
            int diff = a.Length ^ b.Length;
            int n = Math.Max(a.Length, b.Length);
            for (int i = 0; i < n; i++)
            {
                int x = i < a.Length ? char.ToLowerInvariant(a[i]) : 0;
                int y = i < b.Length ? char.ToLowerInvariant(b[i]) : 0;
                diff |= x ^ y;
            }
            return diff == 0;
        }

        // A local path: a drive letter, then '\' or '/'. UNC paths (\\server\share),
        // device paths (\\?\, \\.\), URLs and "ai:" prompts are rejected.
        public static bool IsLocalAbsolutePath(string path)
        {
            if (path == null || path.Length < 3) return false;
            if (path.IndexOf("://", StringComparison.Ordinal) >= 0) return false;
            char d = path[0];
            if (!((d >= 'A' && d <= 'Z') || (d >= 'a' && d <= 'z'))) return false;
            return path[1] == ':' && (path[2] == '\\' || path[2] == '/');
        }

        public static string ResolveExecutable(string value, string configDirectory)
        {
            string path = Environment.ExpandEnvironmentVariables(value);
            if (!IsLocalAbsolutePath(path))
            {
                if (path.StartsWith("\\\\") || path.StartsWith("//") || path.IndexOf(':') >= 0)
                    throw new FormatException("Executable must be a local path: " + value);
                path = Path.Combine(configDirectory, path);
            }
            path = Path.GetFullPath(path);
            if (!IsLocalAbsolutePath(path))
                throw new FormatException("Executable must be a local path: " + value);
            if (!path.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
                throw new FormatException("Executable must be an .exe file: " + value);
            return path;
        }

        // Splits an argument template at spaces; "double quotes" group an
        // argument and are removed. Placeholders are replaced per argument
        // afterwards, so a path with spaces stays one argument.
        public static List<string> SplitArguments(string template)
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

        private static void CheckPlaceholders(string template)
        {
            int start = 0;
            while ((start = template.IndexOf('{', start)) >= 0)
            {
                int end = template.IndexOf('}', start);
                if (end < 0) throw new FormatException("unclosed placeholder in: " + template);
                string name = template.Substring(start + 1, end - start - 1);
                if (Array.IndexOf(Placeholders, name.ToLowerInvariant()) < 0)
                    throw new FormatException("unknown placeholder {" + name + "} in: " + template);
                start = end + 1;
            }
        }

        public static string Expand(string template, Dictionary<string, string> values)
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
                if (end < 0 || !values.TryGetValue(template.Substring(start + 1, end - start - 1).ToLowerInvariant(), out value))
                    throw new FormatException("unknown placeholder in: " + template);
                result.Append(value);
                pos = end + 1;
            }
            return result.ToString();
        }

        // Quotes one argument for the Windows command line (CommandLineToArgvW
        // rules), the same way as the launcher's LocalServerProcess.
        public static string QuoteArgument(string value)
        {
            if (value == null) return "\"\"";
            if (value.Length > 0 && value.IndexOfAny(new char[] { ' ', '\t', '"' }) < 0) return value;

            var builder = new StringBuilder("\"");
            int backslashes = 0;
            foreach (char c in value)
            {
                if (c == '\\') { backslashes++; continue; }
                if (c == '"') builder.Append('\\', backslashes * 2 + 1);
                else builder.Append('\\', backslashes);
                backslashes = 0;
                builder.Append(c);
            }
            builder.Append('\\', backslashes * 2);
            builder.Append('"');
            return builder.ToString();
        }
    }
}
