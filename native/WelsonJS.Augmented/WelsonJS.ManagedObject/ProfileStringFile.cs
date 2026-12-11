// ProfileStringFile.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Namhyeon Go, Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

namespace WelsonJS.ManagedObject
{
    [ComVisible(true)]
    [Guid("78cdb1d9-5e10-45ec-b9bb-196815354017")]
    [ProgId("WelsonJS.ProfileString")]
    [ClassInterface(ClassInterfaceType.AutoDual)]
    public class ProfileStringFile
    {
        static readonly Encoding Utf8Bom = new UTF8Encoding(true);
        static readonly Encoding Utf8NoBom = new UTF8Encoding(false);
        static readonly Encoding StrictUtf8 = new UTF8Encoding(false, true);

        readonly FileInfo FileInfo;
        readonly string defaultSection = "Default";
        readonly FileAccess fileAccess;
        readonly object gate = new object();

        public ProfileStringFile(string path = null, FileAccess access = FileAccess.ReadWrite)
        {
            fileAccess = access;
            FileInfo = new FileInfo(path ?? defaultSection);
        }

        // A read or a load-change-store of the file holds a named mutex of its full path, so two
        // objects on the same file, in this process or in another one of this session, cannot
        // interleave and drop each other's change. The name comes from the path string: another
        // Windows session, or another path to the same file (a junction or a hard link), gets a
        // mutex of its own.
        sealed class FileLock : IDisposable
        {
            readonly Mutex mutex;

            public FileLock(string fullPath)
            {
                byte[] hash;
                using (SHA1 sha = SHA1.Create())
                    hash = sha.ComputeHash(Encoding.UTF8.GetBytes(fullPath.ToUpperInvariant()));
                mutex = new Mutex(false, @"Local\WelsonJS.ProfileString." + BitConverter.ToString(hash).Replace("-", ""));
                bool owned;
                try
                {
                    owned = mutex.WaitOne(10000, false);
                }
                catch (AbandonedMutexException)
                {
                    owned = true;  // the previous owner ended without releasing it; the file is ours now
                }
                if (!owned)
                {
                    mutex.Close();
                    throw new IOException("The ini file is in use: " + fullPath);
                }
            }

            public void Dispose()
            {
                mutex.ReleaseMutex();
                mutex.Close();
            }
        }

        // The last section of the name. A missing file or a missing key is an empty string.
        public string Read(string key, string section = null)
        {
            if (fileAccess == FileAccess.Write)
            {
                DebugEvents.Emit("profile", "warn", "Read refused", FileInfo.FullName);
                throw new Exception("Can`t read file! No access!");
            }
            lock (gate)
            using (new FileLock(FileInfo.FullName))
            {
                Encoding encoding;
                IniDocument doc = Load(out encoding);
                if (doc.Errors.Count > 0) DebugEvents.Emit("profile", "warn", "ini", doc.Errors[0]);
                return doc.Get(section ?? defaultSection, key);
            }
        }

        // Writes the key on the last section of the name, creating the section when it is absent.
        // A null value removes the key. Comments and the other sections stay.
        public void Write(string key, string value, string section = null)
        {
            if (fileAccess == FileAccess.Read)
            {
                DebugEvents.Emit("profile", "warn", "Write refused", FileInfo.FullName);
                throw new Exception("Can`t write to file! No access!");
            }
            lock (gate)
            using (new FileLock(FileInfo.FullName))
            {
                bool exists = File.Exists(FileInfo.FullName);
                if (value == null && !exists) return;
                Encoding encoding = Utf8NoBom;
                IniDocument doc = exists ? Load(out encoding) : IniDocument.Parse("", FileInfo.FullName);
                if (!doc.Set(section ?? defaultSection, key, value) && value == null) return;
                Store(doc, encoding);
            }
        }

        public void DeleteKey(string key, string section = null)
        {
            Write(key, null, section ?? defaultSection);
        }

        // Removes every section of this name. A comment before the first of them stays.
        public void DeleteSection(string section = null)
        {
            if (fileAccess == FileAccess.Read)
            {
                DebugEvents.Emit("profile", "warn", "Write refused", FileInfo.FullName);
                throw new Exception("Can`t write to file! No access!");
            }
            string name = section ?? defaultSection;
            lock (gate)
            using (new FileLock(FileInfo.FullName))
            {
                if (!File.Exists(FileInfo.FullName)) return;
                Encoding encoding;
                IniDocument doc = Load(out encoding);
                if (!doc.RemoveSections(name)) return;
                Store(doc, encoding);
            }
        }

        public bool KeyExists(string key, string section = null)
        {
            return Read(key, section).Length > 0;
        }

        // The encoding of the file, kept when it is written again: UTF-8 (with or without a BOM),
        // UTF-16 with a BOM, or else the ANSI code page, which the kernel32 profile functions used
        // for a file that is not UTF-16. A file that is not valid UTF-8 is read as ANSI.
        private IniDocument Load(out Encoding encoding)
        {
            encoding = Utf8NoBom;
            if (!File.Exists(FileInfo.FullName)) return IniDocument.Parse("", FileInfo.FullName);
            byte[] bytes = File.ReadAllBytes(FileInfo.FullName);
            int skip = 0;
            if (bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF) { encoding = Utf8Bom; skip = 3; }
            else if (bytes.Length >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE) { encoding = Encoding.Unicode; skip = 2; }
            else if (bytes.Length >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF) { encoding = Encoding.BigEndianUnicode; skip = 2; }
            string text;
            if (skip == 0)
            {
                try { text = StrictUtf8.GetString(bytes); }
                catch (DecoderFallbackException) { encoding = Encoding.Default; text = encoding.GetString(bytes); }
            }
            else text = encoding.GetString(bytes, skip, bytes.Length - skip);
            return IniDocument.Parse(text, FileInfo.FullName);
        }

        private void Store(IniDocument doc, Encoding encoding)
        {
            string text = doc.ToText();
            // An ANSI file cannot hold a character outside its code page (it would become '?'):
            // such a file is written as UTF-16 with a BOM, which the kernel32 functions also read.
            if (encoding.Equals(Encoding.Default) && encoding.GetString(encoding.GetBytes(text)) != text)
            {
                DebugEvents.Emit("profile", "info", "written as UTF-16: a value is outside the ANSI code page", FileInfo.FullName);
                encoding = Encoding.Unicode;
            }
            string dir = FileInfo.DirectoryName;
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            // Write a temporary file next to it and swap it in, so an interrupted write leaves the
            // previous file instead of an empty or partial one.
            string temp = FileInfo.FullName + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                File.WriteAllText(temp, text, encoding);
                if (File.Exists(FileInfo.FullName))
                    File.Replace(temp, FileInfo.FullName, null, true);
                else
                    File.Move(temp, FileInfo.FullName);
            }
            finally
            {
                if (File.Exists(temp)) File.Delete(temp);
            }
        }
    }
}
