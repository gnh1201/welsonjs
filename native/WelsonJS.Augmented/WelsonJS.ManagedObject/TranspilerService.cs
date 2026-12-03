// TranspilerService.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Namhyeon Go, Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;

namespace WelsonJS.ManagedObject
{
    // Transpilers registered per file format in transpilers.ini (#586).
    //
    // app.js asks HasExtension(suffix) in require(); for a registered format it
    // calls Transpile(path) and evaluates the returned JavaScript like the
    // output of its built-in transpilers. Each entry names an executable, its
    // arguments and the SHA-256 of the executable, which is required: the
    // executable runs only when its hash matches (see TranspilerProcess).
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
        private readonly object _syncRoot = new object();
        private List<TranspilerEntry> _entries;
        private Dictionary<string, TranspilerEntry> _byExtension;
        private readonly List<string> _errors = new List<string>();
        private string _applicationDirectory;

        // Loads the configuration with the application directory (the folder
        // of app.js) and returns the number of registered transpilers. It can
        // be called again to reload the files.
        public int Initialize([Optional] object applicationDirectory)
        {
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
                Load();
                return _entries.Count;
            }
        }

        // True when a transpiler is registered for the extension (".pas" or
        // "pas"), including one whose entry is invalid: Transpile then reports
        // the error instead of running anything.
        public bool HasExtension(string extension)
        {
            if (extension == null) return false;
            string ext = extension.Trim().ToLowerInvariant();
            if (ext.Length == 0) return false;
            if (ext[0] != '.') ext = "." + ext;
            lock (_syncRoot)
            {
                EnsureLoaded();
                return _byExtension.ContainsKey(ext);
            }
        }

        // Transpiles a local file with the transpiler registered for its
        // extension. Never throws: failures are in the result.
        public TranspileResult Transpile(string sourcePath)
        {
            TranspilerEntry entry;
            string path;
            var result = new TranspileResult();

            lock (_syncRoot)
            {
                EnsureLoaded();
                string error = CheckSourcePath(sourcePath, out path);
                if (error != null)
                {
                    result.ErrorMessage = error;
                    return result;
                }
                if (!_byExtension.TryGetValue(Path.GetExtension(path).ToLowerInvariant(), out entry))
                {
                    result.ErrorMessage = "No transpiler is registered for " + Path.GetExtension(path) + " files";
                    return result;
                }
            }
            return TranspilerProcess.Run(entry, path);
        }

        // One line per registered transpiler:
        //   name<TAB>extensions<TAB>executable<TAB>ok or the error
        public string List()
        {
            lock (_syncRoot)
            {
                EnsureLoaded();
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
                    EnsureLoaded();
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
        private void EnsureLoaded()
        {
            if (_entries == null) Load();
        }

        // Caller must hold _syncRoot.
        private void Load()
        {
            var byName = new Dictionary<string, TranspilerEntry>(StringComparer.OrdinalIgnoreCase);
            var order = new List<string>();

            foreach (string path in CandidateFiles())
            {
                if (!File.Exists(path)) continue;
                try
                {
                    string text = File.ReadAllText(path, Encoding.UTF8);
                    foreach (TranspilerEntry entry in TranspilerConfiguration.Parse(text, path, _errors))
                    {
                        if (!byName.ContainsKey(entry.Name)) order.Add(entry.Name);
                        byName[entry.Name] = entry;
                    }
                }
                catch (Exception ex)
                {
                    _errors.Add(path + ": " + ex.Message);
                }
            }

            _entries = new List<TranspilerEntry>();
            _byExtension = new Dictionary<string, TranspilerEntry>(StringComparer.OrdinalIgnoreCase);
            foreach (string name in order)
            {
                TranspilerEntry entry = byName[name];
                _entries.Add(entry);
                foreach (string ext in entry.Extensions)
                {
                    TranspilerEntry other;
                    if (_byExtension.TryGetValue(ext, out other))
                        _errors.Add(ext + " is registered by both [" + other.Name + "] and [" + entry.Name + "]; [" + entry.Name + "] is used");
                    _byExtension[ext] = entry;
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
