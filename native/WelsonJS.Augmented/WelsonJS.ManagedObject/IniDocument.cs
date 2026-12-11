// IniDocument.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Namhyeon Go, Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
using System;
using System.Collections.Generic;
using System.Text;

namespace WelsonJS.ManagedObject
{
    // One ini grammar for this assembly. UTF-8 text, ';' and '#' comments, and every section in the
    // order it appears, including a later section of the same name. Callers decide what a duplicate
    // name means. Keys are case-insensitive and a later key in the same section replaces an earlier one.
    // A bad line is reported as "path:line: ..." and kept, so a later write does not drop it.
    internal sealed class IniDocument
    {
        internal sealed class Section
        {
            public string Name;
            public Dictionary<string, string> Values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        }

        enum LineKind { Blank, Comment, Section, Key, Other }

        sealed class Line
        {
            public LineKind Kind;
            public string Text;
            public string Name;
            public string Value;
            public Section Section;
        }

        public readonly List<Section> Sections = new List<Section>();
        public readonly List<string> Errors = new List<string>();
        readonly List<Line> _lines = new List<Line>();
        string _newline = "\r\n";

        public static IniDocument Parse(string text, string path)
        {
            var doc = new IniDocument();
            if (text == null) text = "";
            if (text.IndexOf("\r\n", StringComparison.Ordinal) >= 0) doc._newline = "\r\n";
            else if (text.IndexOf('\n') >= 0) doc._newline = "\n";
            if (text.Length == 0) return doc;

            string normalized = text.Replace("\r\n", "\n").Replace('\r', '\n');
            if (normalized.EndsWith("\n")) normalized = normalized.Substring(0, normalized.Length - 1);
            if (normalized.Length == 0) return doc;
            string where = path ?? "";
            Section current = null;
            int n = 0;
            foreach (string raw in normalized.Split('\n'))
            {
                n++;
                string line = raw.Trim();
                if (line.Length == 0)
                {
                    doc._lines.Add(new Line { Kind = LineKind.Blank, Text = raw });
                    continue;
                }
                if (line[0] == ';' || line[0] == '#')
                {
                    doc._lines.Add(new Line { Kind = LineKind.Comment, Text = raw });
                    continue;
                }
                if (line[0] == '[')
                {
                    current = null;
                    if (line.Length < 3 || line[line.Length - 1] != ']')
                    {
                        doc.Errors.Add(where + ":" + n + ": invalid section header");
                        doc._lines.Add(new Line { Kind = LineKind.Other, Text = raw });
                        continue;
                    }
                    var section = new Section();
                    section.Name = line.Substring(1, line.Length - 2).Trim();
                    doc.Sections.Add(section);
                    doc._lines.Add(new Line { Kind = LineKind.Section, Text = raw, Name = section.Name, Section = section });
                    current = section;
                    continue;
                }
                int eq = line.IndexOf('=');
                if (current == null || eq <= 0)
                {
                    doc.Errors.Add(where + ":" + n + ": expected [name] or key=value");
                    doc._lines.Add(new Line { Kind = LineKind.Other, Text = raw });
                    continue;
                }
                string key = line.Substring(0, eq).Trim();
                string value = line.Substring(eq + 1).Trim();
                current.Values[key] = value;
                doc._lines.Add(new Line { Kind = LineKind.Key, Text = raw, Name = key, Value = value, Section = current });
            }
            return doc;
        }

        // The last section of this name. A key that only an earlier section of the name has is absent.
        public string Get(string section, string key)
        {
            Section found = Last(section);
            string value;
            if (found == null || key == null || !found.Values.TryGetValue(key, out value) || value == null) return "";
            return value;
        }

        // Sets the key on the last section of this name, appending the section when it is missing.
        // A null value removes the key. Returns false when a removal changed nothing.
        public bool Set(string section, string key, string value)
        {
            if (section == null) section = "";
            if (key == null || key.Length == 0) throw new ArgumentException("The ini key is empty.");
            // a key is written as key=value and read back trimmed, up to the first '='
            if (key.IndexOf('=') >= 0 || key.IndexOf('\r') >= 0 || key.IndexOf('\n') >= 0 || key.Trim() != key ||
                key[0] == ';' || key[0] == '#' || key[0] == '[')
                throw new ArgumentException("An ini key cannot contain '=' or a line break, start with ';', '#' or '[', or have spaces around it.");
            // [] is not a section header when the file is read again
            if (section.Trim().Length == 0) throw new ArgumentException("The ini section name is empty.");
            // Parse trims a section name, so a padded one would not be found again
            if (section.Trim() != section) throw new ArgumentException("An ini section name cannot have spaces around it.");
            if (value != null && (value.IndexOf('\r') >= 0 || value.IndexOf('\n') >= 0)) throw new ArgumentException("An ini value cannot contain a line break.");
            if (section.IndexOf('\r') >= 0 || section.IndexOf('\n') >= 0 || section.IndexOf(']') >= 0) throw new ArgumentException("An ini section name cannot contain a line break or ']'.");

            Section target = Last(section);
            if (value == null)
            {
                if (target == null) return false;
                return RemoveKey(target, key);
            }
            if (target == null)
            {
                target = new Section();
                target.Name = section;
                Sections.Add(target);
                _lines.Add(new Line { Kind = LineKind.Section, Text = "[" + section + "]", Name = section, Section = target });
                _lines.Add(new Line { Kind = LineKind.Key, Text = key + "=" + value, Name = key, Value = value, Section = target });
                target.Values[key] = value;
                return true;
            }

            int header = HeaderIndex(target);
            int end = _lines.Count;
            int lastKey = -1;
            for (int i = header + 1; i < _lines.Count; i++)
            {
                if (_lines[i].Kind == LineKind.Section) { end = i; break; }
                if (_lines[i].Kind == LineKind.Key && string.Equals(_lines[i].Name, key, StringComparison.OrdinalIgnoreCase)) lastKey = i;
            }
            if (lastKey >= 0)
            {
                Line line = _lines[lastKey];
                int eq = line.Text.IndexOf('=');
                line.Text = (eq >= 0 ? line.Text.Substring(0, eq + 1) : key + "=") + value;
                line.Value = value;
                target.Values[key] = value;
                return true;
            }
            _lines.Insert(end, new Line { Kind = LineKind.Key, Text = key + "=" + value, Name = key, Value = value, Section = target });
            target.Values[key] = value;
            return true;
        }

        // Removes every section of this name, including the lines that follow each header until the next header.
        public bool RemoveSections(string section)
        {
            bool changed = false;
            int i = 0;
            while (i < _lines.Count)
            {
                Line line = _lines[i];
                if (line.Kind == LineKind.Section && string.Equals(line.Name, section ?? "", StringComparison.OrdinalIgnoreCase))
                {
                    int end = i + 1;
                    while (end < _lines.Count && _lines[end].Kind != LineKind.Section) end++;
                    Sections.Remove(line.Section);
                    _lines.RemoveRange(i, end - i);
                    changed = true;
                    continue;
                }
                i++;
            }
            return changed;
        }

        public string ToText()
        {
            if (_lines.Count == 0) return "";
            var sb = new StringBuilder();
            for (int i = 0; i < _lines.Count; i++)
            {
                if (i > 0) sb.Append(_newline);
                sb.Append(_lines[i].Text ?? "");
            }
            sb.Append(_newline);
            return sb.ToString();
        }

        Section Last(string section)
        {
            Section found = null;
            foreach (Section s in Sections)
                if (string.Equals(s.Name, section ?? "", StringComparison.OrdinalIgnoreCase)) found = s;
            return found;
        }

        int HeaderIndex(Section section)
        {
            for (int i = 0; i < _lines.Count; i++)
                if (_lines[i].Kind == LineKind.Section && _lines[i].Section == section) return i;
            return -1;
        }

        // Removes every line of the key in the section: the last one is the value (Set), so an
        // earlier duplicate left in place would become the value again.
        bool RemoveKey(Section section, string key)
        {
            int header = HeaderIndex(section);
            int end = _lines.Count;
            for (int i = header + 1; i < _lines.Count; i++)
            {
                if (_lines[i].Kind == LineKind.Section) { end = i; break; }
            }
            bool removed = false;
            for (int i = end - 1; i > header; i--)
            {
                if (_lines[i].Kind == LineKind.Key && string.Equals(_lines[i].Name, key, StringComparison.OrdinalIgnoreCase))
                {
                    _lines.RemoveAt(i);
                    end--;
                    removed = true;
                }
            }
            if (!removed) return false;
            section.Values.Clear();
            for (int i = header + 1; i < end; i++)
            {
                Line line = _lines[i];
                if (line.Kind == LineKind.Key && line.Section == section) section.Values[line.Name] = line.Value;
            }
            return true;
        }
    }
}
