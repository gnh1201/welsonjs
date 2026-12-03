// TranspilerDebug.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Namhyeon Go, Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;

namespace WelsonJS.ManagedObject
{
    // The debug callback of TranspilerService: a script function (JScript
    // passes it as an IDispatch object) called as callback(level, message,
    // data), with level "debug", "info", "warn" or "error".
    //
    //   * Events of a call are collected while the service works and
    //     delivered at the end of the call, outside its lock, on the thread
    //     that made the call. The callback is never called from another
    //     thread: a callback set with SetDebugCallback is called only on the
    //     thread that set it (the script's STA thread).
    //   * A callback that calls the service again does not get the events of
    //     the inner call (no re-entrant delivery).
    //   * Whatever the callback throws is caught and kept in
    //     TranspilerService.LastCallbackError; it never changes the result.
    internal sealed class DebugEvents
    {
        private readonly List<string[]> _events = new List<string[]>();

        public void Add(string level, string message, string data)
        {
            _events.Add(new string[] { level, message ?? "", data ?? "" });
        }

        public void Debug(string message, string data) { Add("debug", message, data); }
        public void Info(string message, string data) { Add("info", message, data); }
        public void Warn(string message, string data) { Add("warn", message, data); }
        public void Error(string message, string data) { Add("error", message, data); }

        public int Count
        {
            get { return _events.Count; }
        }

        public List<string[]> Items
        {
            get { return _events; }
        }
    }

    internal sealed class DebugCallback
    {
        private readonly object _target;
        private readonly int _threadId;

        [ThreadStatic]
        private static bool _delivering;

        private DebugCallback(object target)
        {
            _target = target;
            _threadId = Thread.CurrentThread.ManagedThreadId;
        }

        // Null for null, Missing, DBNull or an empty value.
        public static DebugCallback From(object target)
        {
            if (target == null || target is Missing || target is DBNull) return null;
            string text = target as string;
            if (text != null) return null;
            return new DebugCallback(target);
        }

        // Calls the callback for each event; returns the last error message or
        // null. Never throws.
        public string Deliver(DebugEvents events)
        {
            if (events == null || events.Count == 0) return null;
            if (Thread.CurrentThread.ManagedThreadId != _threadId) return null;
            if (_delivering) return null;
            string lastError = null;
            _delivering = true;
            try
            {
                foreach (string[] item in events.Items)
                {
                    string error = Invoke(item[0], item[1], item[2]);
                    if (error != null) lastError = error;
                }
            }
            finally
            {
                _delivering = false;
            }
            return lastError;
        }

        private string Invoke(string level, string message, string data)
        {
            try
            {
                object[] args = new object[] { level, message, data };
                Delegate function = _target as Delegate;
                if (function != null)
                    function.DynamicInvoke(args);
                else if (Marshal.IsComObject(_target) || _target.GetType().IsCOMObject)
                    InvokeDispatch(_target, args);
                else
                    // a .NET object with a [DefaultMember] (the tests)
                    _target.GetType().InvokeMember("", BindingFlags.InvokeMethod, null, _target, args);
                return null;
            }
            catch (Exception ex)
            {
                Exception inner = ex;
                while (inner is TargetInvocationException && inner.InnerException != null) inner = inner.InnerException;
                ExternalException external = inner as ExternalException;
                return inner.GetType().Name + (external != null ? " 0x" + external.ErrorCode.ToString("x8") : "") + ": " + inner.Message;
            }
        }

        // A script function is an IDispatch object whose default member
        // (DISPID_VALUE) calls it: InvokeMember("[DISPID=0]") on .NET. A
        // runtime without that (Mono, which Wine uses) gets the same call
        // through IDispatch::Invoke.
        private static void InvokeDispatch(object target, object[] args)
        {
            try
            {
                target.GetType().InvokeMember("[DISPID=0]", BindingFlags.InvokeMethod, null, target, args);
                return;
            }
            catch (MissingMethodException) { }
            catch (MissingMemberException) { }
            catch (NotSupportedException) { }
            catch (NotImplementedException) { }
            Dispatch.Invoke(target, args);
        }
    }

    // IDispatch::Invoke(DISPID_VALUE, DISPATCH_METHOD) with string arguments.
    internal static class Dispatch
    {
        [ComImport]
        [Guid("00020400-0000-0000-C000-000000000046")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IDispatchRaw
        {
            [PreserveSig] int GetTypeInfoCount(out uint count);
            [PreserveSig] int GetTypeInfo(uint index, uint lcid, out IntPtr typeInfo);
            [PreserveSig] int GetIDsOfNames(ref Guid riid, IntPtr names, uint count, uint lcid, IntPtr dispIds);
            [PreserveSig] int Invoke(int dispId, ref Guid riid, uint lcid, ushort flags, ref DISPPARAMS parameters,
                IntPtr result, IntPtr exceptionInfo, IntPtr argumentError);
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct DISPPARAMS
        {
            public IntPtr rgvarg;
            public IntPtr rgdispidNamedArgs;
            public int cArgs;
            public int cNamedArgs;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct EXCEPINFO
        {
            public ushort wCode;
            public ushort wReserved;
            public IntPtr bstrSource;
            public IntPtr bstrDescription;
            public IntPtr bstrHelpFile;
            public uint dwHelpContext;
            public IntPtr pvReserved;
            public IntPtr pfnDeferredFillIn;
            public int scode;
        }

        private const ushort DISPATCH_METHOD = 1;
        private const ushort DISPATCH_PROPERTYGET = 2;
        private const int DISP_E_EXCEPTION = unchecked((int)0x80020009);

        [DllImport("oleaut32.dll")]
        private static extern int VariantClear(IntPtr variant);

        public static void Invoke(object target, object[] args)
        {
            InvokeDispId(target, 0, DISPATCH_METHOD, args);
        }

        // A property of a WshScriptExec, a TextStream, or a script object.
        public static object GetProperty(object target, string name)
        {
            try
            {
                return target.GetType().InvokeMember(name, BindingFlags.GetProperty | BindingFlags.GetField | BindingFlags.Public | BindingFlags.Instance, null, target, null);
            }
            catch (MissingMethodException) { }
            catch (MissingMemberException) { }
            catch (NotSupportedException) { }
            catch (NotImplementedException) { }
            catch (TargetInvocationException ex)
            {
                throw Unwrap(ex);
            }
            if (IsCom(target))
                return InvokeNamed(target, name, DISPATCH_PROPERTYGET, new object[0]);
            throw new MissingMemberException(target.GetType().FullName + " has no property " + name);
        }

        public static object CallMethod(object target, string name, params object[] args)
        {
            try
            {
                return target.GetType().InvokeMember(name, BindingFlags.InvokeMethod | BindingFlags.Public | BindingFlags.Instance, null, target, args);
            }
            catch (MissingMethodException) { }
            catch (MissingMemberException) { }
            catch (NotSupportedException) { }
            catch (NotImplementedException) { }
            catch (TargetInvocationException ex)
            {
                throw Unwrap(ex);
            }
            if (IsCom(target))
                return InvokeNamed(target, name, DISPATCH_METHOD, args ?? new object[0]);
            throw new MissingMethodException(target.GetType().FullName + " has no method " + name);
        }

        private static bool IsCom(object target)
        {
            try { return Marshal.IsComObject(target) || target.GetType().IsCOMObject; }
            catch (Exception) { return false; }
        }

        public static void TryRefresh(object exec)
        {
            if (exec == null) return;
            try { CallMethod(exec, "Refresh"); return; } catch (Exception) { }
            try { CallMethod(exec, "refresh"); } catch (Exception) { }
        }

        internal static Exception Unwrap(Exception ex)
        {
            Exception inner = ex;
            while (inner is TargetInvocationException && inner.InnerException != null) inner = inner.InnerException;
            return inner;
        }

        private static object InvokeNamed(object target, string name, ushort flags, object[] args)
        {
            IDispatchRaw dispatch = (IDispatchRaw)target;
            Guid none = Guid.Empty;
            IntPtr namePtr = Marshal.StringToCoTaskMemUni(name);
            IntPtr names = Marshal.AllocCoTaskMem(IntPtr.Size);
            IntPtr ids = Marshal.AllocCoTaskMem(4);
            try
            {
                Marshal.WriteIntPtr(names, namePtr);
                int hr = dispatch.GetIDsOfNames(ref none, names, 1, 0, ids);
                if (hr < 0) Marshal.ThrowExceptionForHR(hr);
                return InvokeDispId(target, Marshal.ReadInt32(ids), flags, args);
            }
            finally
            {
                Marshal.FreeCoTaskMem(ids);
                Marshal.FreeCoTaskMem(names);
                Marshal.FreeCoTaskMem(namePtr);
            }
        }

        private static object InvokeDispId(object target, int dispId, ushort flags, object[] args)
        {
            IDispatchRaw dispatch = (IDispatchRaw)target;
            if (args == null) args = new object[0];
            int size = IntPtr.Size == 8 ? 24 : 16;   // sizeof(VARIANT)
            IntPtr variants = Marshal.AllocCoTaskMem(size * (args.Length + 1));
            IntPtr exception = Marshal.AllocCoTaskMem(Marshal.SizeOf(typeof(EXCEPINFO)));
            int filled = 0;
            try
            {
                for (int i = 0; i < (args.Length + 1) * size; i++) Marshal.WriteByte(variants, i, 0);
                for (int i = 0; i < Marshal.SizeOf(typeof(EXCEPINFO)); i++) Marshal.WriteByte(exception, i, 0);
                // the arguments go in reverse order; the last VARIANT is the result
                for (int i = 0; i < args.Length; i++)
                {
                    Marshal.GetNativeVariantForObject(args[args.Length - 1 - i], new IntPtr(variants.ToInt64() + i * size));
                    filled++;
                }
                IntPtr result = new IntPtr(variants.ToInt64() + args.Length * size);
                var parameters = new DISPPARAMS();
                parameters.rgvarg = variants;
                parameters.cArgs = args.Length;
                Guid none = Guid.Empty;
                int hr = dispatch.Invoke(dispId, ref none, 0, flags, ref parameters, result, exception, IntPtr.Zero);
                object value = null;
                try { value = Marshal.GetObjectForNativeVariant(result); }
                catch (Exception) { }
                VariantClear(result);
                if (hr == DISP_E_EXCEPTION)
                {
                    var info = (EXCEPINFO)Marshal.PtrToStructure(exception, typeof(EXCEPINFO));
                    string description = info.bstrDescription != IntPtr.Zero ? Marshal.PtrToStringBSTR(info.bstrDescription) : "";
                    if (info.bstrSource != IntPtr.Zero) Marshal.FreeBSTR(info.bstrSource);
                    if (info.bstrDescription != IntPtr.Zero) Marshal.FreeBSTR(info.bstrDescription);
                    if (info.bstrHelpFile != IntPtr.Zero) Marshal.FreeBSTR(info.bstrHelpFile);
                    throw new COMException((description != null && description.Length > 0 ? description : "the IDispatch call failed"), hr);
                }
                if (hr < 0) Marshal.ThrowExceptionForHR(hr);
                return value;
            }
            finally
            {
                for (int i = 0; i < filled; i++) VariantClear(new IntPtr(variants.ToInt64() + i * size));
                Marshal.FreeCoTaskMem(variants);
                Marshal.FreeCoTaskMem(exception);
            }
        }
    }
}
