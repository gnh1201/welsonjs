// DebugEvents.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Namhyeon Go, Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
using System;
using System.Reflection;
using System.Threading;

namespace WelsonJS.ManagedObject
{
    // One process-wide debug channel for every component of this assembly. A script registers a callback
    // with ManagedObject.SetDebugCallback(fn, level); components call Emit(source, level, message, data).
    // The callback gets (source, level, message, data), level being debug, info, warn or error. It is called
    // only on the thread that registered it (events from other threads are dropped and counted), never
    // nested, and what it throws is kept in LastError. Emitting never throws and never changes a result.
    internal static class DebugEvents
    {
        private static readonly object Gate = new object();
        private static readonly string[] Levels = { "debug", "info", "warn", "error" };
        private static object _callback;
        private static int _thread, _minLevel, _dropped;
        private static bool _inCallback;
        private static string _lastError = "";

        public static void SetCallback(object callback, string level)
        {
            lock (Gate)
            {
                _callback = callback == null || callback is string || callback is Missing || callback is DBNull ? null : callback;
                _thread = Thread.CurrentThread.ManagedThreadId;
                _minLevel = Math.Max(0, Array.IndexOf(Levels, (level ?? "").Trim().ToLowerInvariant()));   // unknown: everything
                _dropped = 0;
            }
        }

        public static string LastError { get { lock (Gate) return _lastError; } }
        public static int Dropped { get { lock (Gate) return _dropped; } }

        // WELSONJS_MANAGED_DEBUG is 1 or true.
        public static bool Requested
        {
            get
            {
                string v = (Environment.GetEnvironmentVariable("WELSONJS_MANAGED_DEBUG") ?? "").Trim();
                return v == "1" || v.Equals("true", StringComparison.OrdinalIgnoreCase);
            }
        }

        public static string Format(string source, string level, string message, string data)
        {
            return "[" + source + ":" + level + "] " + message + (string.IsNullOrEmpty(data) ? "" : ": " + data);
        }

        public static void Emit(string source, string level, string message, string data)
        {
            object callback;
            lock (Gate)
            {
                if (_callback == null || Math.Max(0, Array.IndexOf(Levels, level)) < _minLevel) return;
                if (Thread.CurrentThread.ManagedThreadId != _thread) { _dropped++; return; }
                if (_inCallback) return;
                _inCallback = true;
                callback = _callback;
            }
            try
            {
                var args = new object[] { source ?? "", level ?? "", message ?? "", data ?? "" };
                Delegate function = callback as Delegate;
                if (function != null) function.DynamicInvoke(args);
                else callback.GetType().InvokeMember("[DISPID=0]", BindingFlags.InvokeMethod, null, callback, args);   // a script function
            }
            catch (Exception ex)
            {
                while (ex is TargetInvocationException && ex.InnerException != null) ex = ex.InnerException;
                lock (Gate) _lastError = ex.GetType().Name + ": " + ex.Message;
            }
            finally { lock (Gate) _inCallback = false; }
        }
    }
}
