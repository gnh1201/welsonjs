// ManagedObject.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Namhyeon Go, Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.InteropServices;

namespace WelsonJS.ManagedObject
{
    [ComVisible(true)]
    [Guid("f63b5f28-e278-497b-8525-2601ee7e8c3d")]
    [ProgId("WelsonJS.ManagedObject")]
    [ClassInterface(ClassInterfaceType.AutoDual)]
    public class ManagedObject
    {
        // CLSID of the MSHTML document object ("htmlfile").
        private static readonly Guid HtmlDocumentClsid =
            new Guid("25336920-03F9-11CF-8FD0-00AA00686F13");   // HTMLDocument (htmlfile), not the DispHTMLDocument IID 3050F55F-...

        // Managed (.NET) objects created by this instance. Wrap() only accepts
        // managed objects listed here, because late-bound reflection over an
        // arbitrary .NET object would expose members a script cannot otherwise
        // reach. While a script holds a managed object, its CCW keeps it alive,
        // so weak references are sufficient and never extend object lifetimes.
        //
        // This project is also built for .NET Framework 2.0 (see .appveyor.yml),
        // where ConditionalWeakTable is not available. Only managed objects are
        // listed (COM objects are not), so a short list is scanned linearly and
        // dead entries are removed when new objects are added.
        private readonly List<WeakReference> _createdManagedObjects =
            new List<WeakReference>();

        private readonly object _syncRoot = new object();

        // COM does not support method overloading (overloads are exported as
        // CreateObject, CreateObject_2, ...). app.js calls CreateObject with two
        // arguments, so a single method with an optional parameter is used.
        public object CreateObject(string progId, [Optional] object serverName)
        {
            if (progId == null || progId.Trim().Length == 0)
            {
                DebugEvents.Emit("managedobject", "error", "CreateObject without a ProgID", "");
                throw new ArgumentException("A ProgID is required.", nameof(progId));
            }

            progId = progId.Trim();
            string server = NormalizeServerName(serverName);

            object obj;
            try
            {
                if (string.Equals(progId, "htmlfile", StringComparison.OrdinalIgnoreCase))
                {
                    obj = CreateFromClsid(HtmlDocumentClsid, server);
                }
                else
                {
                    if (string.Equals(progId, "welsonjs.toolkit", StringComparison.OrdinalIgnoreCase))
                        progId = "WelsonJS.Legacy.Toolkit";

                    Type type = Type.GetTypeFromProgID(progId, server, true);
                    obj = Activator.CreateInstance(type);
                }
            }
            catch (Exception ex)
            {
                Exception cause = (ex is TargetInvocationException && ex.InnerException != null)
                    ? ex.InnerException
                    : ex;

                // Preserve the original HRESULT so scripts can still inspect
                // e.number while getting a message that names the ProgID.
                // Exception.HResult is not public before .NET Framework 4.5.
                string message = BuildCreateErrorMessage(progId, server, cause);
                DebugEvents.Emit("managedobject", "error", "CreateObject failed", message);
                throw new COMException(message, Marshal.GetHRForException(cause));
            }

            DebugEvents.Emit("managedobject", "debug", "CreateObject", progId + (server == null ? "" : " on " + server));
            Track(obj);
            RcwCollector.Observe(obj);

            return obj;
        }

        // Returns a late-binding wrapper that supports ByRef arguments (#429).
        //
        // Any COM object is accepted, regardless of how the script obtained it:
        // WScript.CreateObject (ADO, Scripting, WScript), GetObject, or the
        // return value of another call (WMI services, Office collections,
        // Shell folders). A script can already call these objects directly, so
        // the wrapper only adds ByRef support.
        //
        // Managed objects are accepted only if this instance created them.
        public object Wrap(object obj)
        {
            obj = NormalizeOptional(obj);
            if (obj == null)
                throw new ArgumentNullException(nameof(obj));

            if (obj is ManagedObjectWrapper)
                return obj;

            if (!Marshal.IsComObject(obj) && !IsCreatedManagedObject(obj))
            {
                DebugEvents.Emit("managedobject", "warn", "Wrap refused a managed object", obj.GetType().FullName);
                throw new ArgumentException(
                    "Only COM objects, or managed objects created by ManagedObject, can be wrapped. " +
                    "Received: " + obj.GetType().FullName,
                    nameof(obj)
                );
            }

            RcwCollector.Observe(obj);

            return new ManagedObjectWrapper(obj);
        }

        public object ByRef([Optional] object value)
        {
            return new ByRefArgument(NormalizeOptional(value));
        }

        // Releases COM objects that scripts no longer reference. COM objects
        // that pass through managed code are held by RCWs until the GC runs;
        // collection also runs automatically every CollectThreshold objects.
        // Call this after releasing large COM objects (for example, after
        // Excel.Application.Quit()) to release them immediately.
        public void Collect()
        {
            RcwCollector.Collect();
        }

        // Number of COM objects passing through ManagedObject after which a
        // collection runs automatically (process-wide). 0 disables it.
        public int CollectThreshold
        {
            get { return RcwCollector.Threshold; }
            set { RcwCollector.Threshold = value; }
        }

        // Debug events of every component of this assembly (CreateObject, Wrap, the transpiler service,
        // ProcessControl, Dialog, ...), process-wide: SetDebugCallback(function(source, level, message, data) {...},
        // level) registers a script function (omit it, or pass null, to remove it); level is the lowest one
        // delivered: debug (default), info, warn or error. It is called only on the thread that registered it,
        // never nested, and what it throws is kept in LastDebugError; it never changes a result. Events from
        // other threads are dropped (DroppedDebugEvents).
        public void SetDebugCallback([Optional] object callback, [Optional] object level)
        {
            object lv = NormalizeOptional(level);
            DebugEvents.SetCallback(NormalizeOptional(callback), lv == null ? null : Convert.ToString(lv));
        }

        public void EmitDebug(string source, string level, string message, [Optional] object data)
        {
            object d = NormalizeOptional(data);
            DebugEvents.Emit(source, level, message, d == null ? "" : Convert.ToString(d));
        }

        public string FormatDebugEvent(string source, string level, string message, [Optional] object data)
        {
            object d = NormalizeOptional(data);
            return DebugEvents.Format(source, level, message, d == null ? "" : Convert.ToString(d));
        }

        public string LastDebugError { get { return DebugEvents.LastError; } }

        public int DroppedDebugEvents { get { return DebugEvents.Dropped; } }

        // True when the environment variable WELSONJS_MANAGED_DEBUG is 1 or true.
        public bool DebugRequested { get { return DebugEvents.Requested; } }

        public bool IsByRef([Optional] object value)
        {
            return value is ByRefArgument;
        }

        // Returns an MSHTML document ("htmlfile") that has loaded the given page (its scripts have run),
        // for hosts where document.write on a new htmlfile fails with 0x80040100 (see HtmlDocumentLoader).
        // timeoutMilliseconds: optional, 1 to 600000 (default 60000).
        public object CreateHtmlDocument(string html, [Optional] object timeoutMilliseconds)
        {
            object value = NormalizeOptional(timeoutMilliseconds);
            int timeout = value == null
                ? HtmlDocumentLoader.DefaultTimeoutMilliseconds
                : Convert.ToInt32(value, System.Globalization.CultureInfo.InvariantCulture);
            try
            {
                object doc = HtmlDocumentLoader.Load(HtmlDocumentClsid, html, timeout);
                DebugEvents.Emit("managedobject", "debug", "CreateHtmlDocument loaded", (html ?? "").Length + " characters");
                return doc;
            }
            catch (Exception ex)
            {
                DebugEvents.Emit("managedobject", "error", "CreateHtmlDocument failed", ex.Message);
                throw;
            }
        }

        private void Track(object obj)
        {
            // COM objects need no tracking; see Wrap().
            if (obj == null || Marshal.IsComObject(obj))
                return;

            lock (_syncRoot)
            {
                // Remove entries whose objects have been collected.
                _createdManagedObjects.RemoveAll(delegate (WeakReference entry) { return !entry.IsAlive; });

                if (FindCreatedManagedObject(obj) < 0)
                    _createdManagedObjects.Add(new WeakReference(obj));
            }
        }

        private bool IsCreatedManagedObject(object obj)
        {
            lock (_syncRoot)
                return FindCreatedManagedObject(obj) >= 0;
        }

        // Caller must hold _syncRoot.
        private int FindCreatedManagedObject(object obj)
        {
            for (int i = 0; i < _createdManagedObjects.Count; i++)
            {
                if (Object.ReferenceEquals(_createdManagedObjects[i].Target, obj))
                    return i;
            }

            return -1;
        }

        private static object CreateFromClsid(Guid clsid, string server)
        {
            Type type = Type.GetTypeFromCLSID(clsid, server, true);
            return Activator.CreateInstance(type);
        }

        private static string NormalizeServerName(object serverName)
        {
            object value = NormalizeOptional(serverName);
            if (value == null)
                return null;

            string server = Convert.ToString(value).Trim();
            return server.Length == 0 ? null : server;
        }

        // Script engines pass omitted or undefined arguments as
        // Missing, DBNull, or VT_EMPTY (null).
        private static object NormalizeOptional(object value)
        {
            if (value == null || value is Missing || value is DBNull)
                return null;

            return value;
        }

        private static string BuildCreateErrorMessage(string progId, string server, Exception ex)
        {
            string target = server == null
                ? "\"" + progId + "\""
                : "\"" + progId + "\" on server \"" + server + "\"";

            return "Failed to create the COM object " + target + ": " + ex.Message;
        }
    }
}
