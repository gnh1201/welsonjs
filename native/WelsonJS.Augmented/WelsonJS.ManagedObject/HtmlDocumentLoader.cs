// HtmlDocumentLoader.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Namhyeon Go, Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
// Creates an MSHTML document ("htmlfile") that already holds a page.
//
// On current Windows 11 builds, a new htmlfile created by a script host stays
// "uninitialized", and document.write / document.open fail with 0x80040100
// ("This command is not supported"), so app.js can no longer write its
// <meta http-equiv="X-UA-Compatible"> and <script> elements into it. Loading
// the page through IPersistStreamInit (InitNew, then Load from a stream) still
// works: the scripts run, X-UA-Compatible selects the document mode (IE=edge
// gives document mode 11, with JSON and ES5), and parentWindow.execScript runs
// further code in that mode. Load completes asynchronously, so messages are
// pumped on the calling (STA) thread until readyState is "complete".
//
using System;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace WelsonJS.ManagedObject
{
    internal static class HtmlDocumentLoader
    {
        internal const int DefaultTimeoutMilliseconds = 60000;
        internal const int MaxTimeoutMilliseconds = 600000;

        [ComImport]
        [Guid("7FD52380-4E07-101B-AE2D-08002B2EC713")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IPersistStreamInit
        {
            void GetClassID(out Guid pClassID);
            [PreserveSig] int IsDirty();
            void Load(IStream pStm);
            void Save(IStream pStm, [MarshalAs(UnmanagedType.Bool)] bool fClearDirty);
            void GetSizeMax(out long pcbSize);
            void InitNew();
        }

        [DllImport("ole32.dll")]
        private static extern int CreateStreamOnHGlobal(IntPtr hGlobal, [MarshalAs(UnmanagedType.Bool)] bool fDeleteOnRelease, out IStream ppstm);

        internal static object Load(Guid htmlDocumentClsid, string html, int timeoutMilliseconds)
        {
            if (html == null)
                throw new ArgumentNullException("html");
            if (timeoutMilliseconds <= 0 || timeoutMilliseconds > MaxTimeoutMilliseconds)
                throw new ArgumentOutOfRangeException("timeoutMilliseconds", "1 to " + MaxTimeoutMilliseconds + " ms");
            if (Thread.CurrentThread.GetApartmentState() != ApartmentState.STA)
                throw new InvalidOperationException("An HTML document can be loaded only on an STA thread (the script host's thread).");

            Type type = Type.GetTypeFromCLSID(htmlDocumentClsid, true);
            object doc = Activator.CreateInstance(type);
            bool loaded = false;
            try
            {
                IPersistStreamInit persist = (IPersistStreamInit)doc;
                persist.InitNew();

                IStream stream;
                int hr = CreateStreamOnHGlobal(IntPtr.Zero, true, out stream);
                if (hr < 0)
                    Marshal.ThrowExceptionForHR(hr);
                try
                {
                    // UTF-8 with a BOM, so MSHTML does not guess the encoding.
                    byte[] bom = new byte[] { 0xEF, 0xBB, 0xBF };
                    byte[] bytes = Encoding.UTF8.GetBytes(html);
                    stream.Write(bom, bom.Length, IntPtr.Zero);
                    stream.Write(bytes, bytes.Length, IntPtr.Zero);
                    stream.Seek(0, 0 /* STREAM_SEEK_SET */, IntPtr.Zero);
                    persist.Load(stream);
                }
                finally
                {
                    Marshal.ReleaseComObject(stream);
                }

                DateTime until = DateTime.UtcNow.AddMilliseconds(timeoutMilliseconds);
                string state = ReadyState(doc);
                while (state != "complete")
                {
                    if (DateTime.UtcNow >= until)
                        throw new TimeoutException("The HTML document did not finish loading within " + timeoutMilliseconds + " ms (readyState: " + state + ").");
                    Application.DoEvents();
                    Thread.Sleep(5);
                    state = ReadyState(doc);
                }

                loaded = true;
                return doc;
            }
            finally
            {
                if (!loaded && Marshal.IsComObject(doc))
                    Marshal.ReleaseComObject(doc);
            }
        }

        private static string ReadyState(object doc)
        {
            object value = doc.GetType().InvokeMember("readyState", BindingFlags.GetProperty, null, doc, null);
            return value == null ? "" : value.ToString();
        }
    }
}
