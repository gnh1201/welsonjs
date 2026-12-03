// TranspilerFiles.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Namhyeon Go, Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace WelsonJS.ManagedObject
{
    // File helpers of TranspilerService: hashing, the output folder of a plan
    // and the confined read of the generated file. The service starts no
    // process; app.js runs the plan (see TranspilerService.Prepare).
    internal static class TranspilerFiles
    {
        // Per stream (standard output and standard error) in Collect.
        internal const int MaxOutputChars = 64 * 1024;

        // The largest generated file Collect reads.
        internal const long MaxJavaScriptBytes = 64L * 1024 * 1024;

        internal static bool IsWindows
        {
            get { return Environment.OSVersion.Platform == PlatformID.Win32NT; }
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

        // The output file is always inside the new, empty folder of the plan
        // ({outdir}), so a file from an earlier or a concurrent run is never
        // read. A relative Output is relative to {outdir}.
        internal static string ResolveOutput(string template, Dictionary<string, string> values, string outDir)
        {
            string expanded = TranspilerConfiguration.Expand(template, values);
            string path = Path.GetFullPath(Path.IsPathRooted(expanded) ? expanded : Path.Combine(outDir, expanded));
            if (!IsInside(path, outDir))
                throw new InvalidOperationException("Output must be inside {outdir}: " + path);
            return path;
        }

        internal static bool IsInside(string path, string folder)
        {
            string root = Path.GetFullPath(folder).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            return Path.GetFullPath(path).StartsWith(root, StringComparison.OrdinalIgnoreCase);
        }

        // Keeps the first MaxOutputChars characters of a stream.
        internal static string Cap(string text, string name, StringBuilder notes)
        {
            if (text == null) return "";
            if (text.Length <= MaxOutputChars) return text;
            notes.Append("[" + name + " truncated to " + MaxOutputChars + " characters]\r\n");
            return text.Substring(0, MaxOutputChars);
        }

        // Reads the generated file: a regular file (not a link or other
        // reparse point) inside the plan's output folder, with no reparse
        // point between the folder and the file.
        internal static string ReadConfined(PinnedFolder outDir, string path)
        {
            if (!IsInside(path, outDir.Path))
                throw new IOException("the output is not inside the output folder: " + path);
            string folder = Path.GetDirectoryName(path);
            var between = new List<string>();
            while (folder != null && folder.Length > outDir.Path.TrimEnd(Path.DirectorySeparatorChar).Length)
            {
                between.Insert(0, folder);
                folder = Path.GetDirectoryName(folder);
            }
            if ((File.GetAttributes(outDir.Path) & FileAttributes.ReparsePoint) != 0)
                throw new IOException("the output folder was replaced by a symbolic link, junction or other reparse point: " + outDir.Path);
            foreach (string f in between)
            {
                if ((File.GetAttributes(f) & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("the output path contains a symbolic link, junction or other reparse point: " + f);
            }

            if (IsWindows)
            {
                IntPtr file = Native.CreateFile(path, Native.GENERIC_READ, Native.FILE_SHARE_READ, IntPtr.Zero,
                    Native.OPEN_EXISTING, Native.FILE_FLAG_OPEN_REPARSE_POINT | Native.FILE_FLAG_SEQUENTIAL_SCAN, IntPtr.Zero);
                if (file == Native.INVALID_HANDLE_VALUE)
                    throw Native.Fail("cannot open " + path);
                var handle = new SafeFileHandle(file, true);
                try
                {
                    uint attributes = Native.GetAttributes(file);
                    if ((attributes & (Native.FILE_ATTRIBUTE_REPARSE_POINT | Native.FILE_ATTRIBUTE_DIRECTORY)) != 0)
                        throw new IOException("the output is a link, reparse point or folder: " + path);
                    string final = Native.GetFinalPath(file);
                    if (final != null && outDir.FinalPath != null && !IsInside(final, outDir.FinalPath))
                        throw new IOException("the output resolves outside the output folder: " + final);
                    using (var stream = new FileStream(handle, FileAccess.Read))
                        return ReadText(stream, path);
                }
                finally
                {
                    // closed here too: the folder is deleted right after
                    handle.Close();
                }
            }

            if ((File.GetAttributes(path) & (FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0)
                throw new IOException("the output is a link, reparse point or folder: " + path);
            using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
                return ReadText(stream, path);
        }

        private static string ReadText(FileStream stream, string path)
        {
            if (stream.Length > MaxJavaScriptBytes)
                throw new IOException("the output is larger than " + MaxJavaScriptBytes + " bytes: " + path);
            using (var reader = new StreamReader(stream, Encoding.UTF8, true))
                return reader.ReadToEnd();
        }
    }

    // A folder held open without FILE_SHARE_DELETE (Windows), so it cannot be
    // renamed, moved or deleted while the plan is open.
    internal sealed class PinnedFolder : IDisposable
    {
        public string Path;
        public string FinalPath;
        private IntPtr _handle = IntPtr.Zero;

        public static PinnedFolder Create(string path)
        {
            Directory.CreateDirectory(path);
            var folder = new PinnedFolder();
            folder.Path = path;
            if (TranspilerFiles.IsWindows)
            {
                folder._handle = Native.OpenFolder(path);
                try
                {
                    if ((Native.GetAttributes(folder._handle) & Native.FILE_ATTRIBUTE_REPARSE_POINT) != 0)
                        throw new IOException("the output folder is a reparse point: " + path);
                    folder.FinalPath = Native.GetFinalPath(folder._handle);
                }
                catch
                {
                    folder.Dispose();
                    throw;
                }
            }
            return folder;
        }

        public void Dispose()
        {
            if (_handle != IntPtr.Zero)
            {
                Native.CloseHandle(_handle);
                _handle = IntPtr.Zero;
            }
        }

        // Releases the handle and deletes the folder. Returns null or the reason
        // it could not be deleted.
        public string Delete()
        {
            Dispose();
            try
            {
                if (Directory.Exists(Path)) Directory.Delete(Path, true);
                return null;
            }
            catch (Exception ex)
            {
                return ex.Message;
            }
        }
    }

    // The verified executable, held open with the folders of its path from
    // Prepare until Collect or Dispose of the plan.
    //   * Every folder of the path and the executable itself are opened
    //     without following reparse points, and a symbolic link, junction or
    //     other reparse point anywhere in the path is refused.
    //   * The handles do not share delete (and the executable does not share
    //     write), so none of those folders and not the file can be renamed,
    //     moved, deleted or written while the plan is open. Reading and
    //     running the file stay possible.
    //   * The executable is hashed through its handle, and the path given to
    //     app.js is the one Windows reports for that handle
    //     (GetFinalPathNameByHandle, Windows Vista and later).
    internal sealed class ExecutableImage : IDisposable
    {
        public FileStream Stream;
        public string LaunchPath;
        private SafeFileHandle _file;
        private readonly List<IntPtr> _folders = new List<IntPtr>();

        public static ExecutableImage Open(string path)
        {
            var image = new ExecutableImage();
            try
            {
                if (TranspilerFiles.IsWindows) image.OpenNative(path);
                else image.OpenManaged(path);
                return image;
            }
            catch
            {
                image.Dispose();
                throw;
            }
        }

        public bool IsOpen
        {
            get { return Stream != null; }
        }

        // The folders of a path, from the first one below the root to the
        // folder of the file: C:\a\b\x.exe gives C:\a and C:\a\b.
        internal static List<string> Ancestors(string path)
        {
            var folders = new List<string>();
            string root = System.IO.Path.GetPathRoot(path);
            string folder = System.IO.Path.GetDirectoryName(path);
            while (folder != null && folder.Length > root.Length)
            {
                folders.Insert(0, folder);
                folder = System.IO.Path.GetDirectoryName(folder);
            }
            return folders;
        }

        private void OpenNative(string path)
        {
            foreach (string folder in Ancestors(path))
            {
                IntPtr handle = Native.OpenFolder(folder);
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
            _file = new SafeFileHandle(file, true);
            Stream = new FileStream(_file, FileAccess.Read);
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
            if (_file != null)
            {
                // closed here too: closing the FileStream does not close the
                // handle on every runtime (Mono, which Wine uses)
                _file.Close();
                _file = null;
            }
            foreach (IntPtr handle in _folders) Native.CloseHandle(handle);
            _folders.Clear();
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

        // An exception for the last Win32 error: "<what>: <system message> (<code>)".
        public static Win32Exception Fail(string what)
        {
            int code = Marshal.GetLastWin32Error();
            return new Win32Exception(code, what + ": " + new Win32Exception(code).Message + " (" + code + ")");
        }

        // FILE_LIST_DIRECTORY is a data access, so the share mode is enforced:
        // without FILE_SHARE_DELETE the folder cannot be renamed or deleted
        // while it is open. Reparse points are opened, not followed.
        public static IntPtr OpenFolder(string folder)
        {
            IntPtr handle = CreateFile(folder, FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES,
                FILE_SHARE_READ | FILE_SHARE_WRITE, IntPtr.Zero, OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, IntPtr.Zero);
            if (handle == INVALID_HANDLE_VALUE)
                throw Fail("cannot open the folder " + folder);
            return handle;
        }

        public static uint GetAttributes(IntPtr handle)
        {
            BY_HANDLE_FILE_INFORMATION info;
            if (!GetFileInformationByHandle(handle, out info))
                throw Fail("GetFileInformationByHandle failed");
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

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "CreateFileW")]
        public static extern IntPtr CreateFile(string lpFileName, uint dwDesiredAccess, uint dwShareMode, IntPtr lpSecurityAttributes,
            uint dwCreationDisposition, uint dwFlagsAndAttributes, IntPtr hTemplateFile);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetFileInformationByHandle(IntPtr hFile, out BY_HANDLE_FILE_INFORMATION lpFileInformation);

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "GetFinalPathNameByHandleW")]
        private static extern uint GetFinalPathNameByHandle(IntPtr hFile, StringBuilder lpszFilePath, uint cchFilePath, uint dwFlags);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool CloseHandle(IntPtr hObject);
    }
}
