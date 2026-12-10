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
                bool bom;
                IniDocument doc = Load(out bom);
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
                bool bom = false;
                IniDocument doc = exists ? Load(out bom) : IniDocument.Parse("", FileInfo.FullName);
                if (!doc.Set(section ?? defaultSection, key, value) && value == null) return;
                Store(doc, bom);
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
                bool bom;
                IniDocument doc = Load(out bom);
                if (!doc.RemoveSections(name)) return;
                Store(doc, bom);
            }
        }

        public bool KeyExists(string key, string section = null)
        {
            return Read(key, section).Length > 0;
        }

        private IniDocument Load(out bool bom)
        {
            bom = false;
            if (!File.Exists(FileInfo.FullName)) return IniDocument.Parse("", FileInfo.FullName);
            byte[] bytes = File.ReadAllBytes(FileInfo.FullName);
            bom = bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF;
            string text = (bom ? Utf8Bom : Utf8NoBom).GetString(bytes);
            if (text.Length > 0 && text[0] == '\uFEFF') text = text.Substring(1);
            return IniDocument.Parse(text, FileInfo.FullName);
        }

        private void Store(IniDocument doc, bool bom)
        {
            string text = doc.ToText();
            string dir = FileInfo.DirectoryName;
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            // Write a temporary file next to it and swap it in, so an interrupted write leaves the
            // previous file instead of an empty or partial one.
            string temp = FileInfo.FullName + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                File.WriteAllText(temp, text, bom ? Utf8Bom : Utf8NoBom);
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
