// DeveloperMode.cs
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using Microsoft.Win32;

namespace WelsonJS.Launcher
{
    /// <summary>
    /// Windows Developer Mode (Settings > System > Advanced > For developers): the DWORD
    /// AllowDevelopmentWithoutDevLicense under HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock,
    /// the value that the Settings switch sets. Loose package registration needs it, for example
    /// the TinyCopilotPlus test package (native/TinyCopilotPlus/register-loose.ps1).
    ///
    /// The launcher is a 32-bit process, so the key is read in the 64-bit registry view and
    /// written with reg.exe /reg:64; otherwise both would go to WOW6432Node, which Windows does
    /// not read for this setting. Writing needs administrator rights: SetEnabled starts reg.exe
    /// elevated, so Windows asks for consent (UAC) every time.
    /// </summary>
    public static class DeveloperMode
    {
        private const string KeyPath = @"SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock";
        private const string ValueName = "AllowDevelopmentWithoutDevLicense";
        private const int ErrorCancelled = 1223;   // ERROR_CANCELLED: the user declined the UAC prompt

        /// <summary>True when Developer Mode is on.</summary>
        public static bool IsEnabled()
        {
            using (RegistryKey root = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
            using (RegistryKey key = root.OpenSubKey(KeyPath))
            {
                object value = key?.GetValue(ValueName);
                return value is int && (int)value == 1;
            }
        }

        /// <summary>
        /// Turns Developer Mode on or off. Returns false when the user declined the UAC prompt;
        /// throws when reg.exe could not be started or failed.
        /// </summary>
        public static bool SetEnabled(bool enabled)
        {
            string reg = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "System32", "reg.exe");
            var startInfo = new ProcessStartInfo(reg,
                "add \"HKLM\\" + KeyPath + "\" /v " + ValueName + " /t REG_DWORD /d " + (enabled ? "1" : "0") + " /f /reg:64")
            {
                UseShellExecute = true,
                Verb = "runas",
                WindowStyle = ProcessWindowStyle.Hidden
            };

            try
            {
                using (Process process = Process.Start(startInfo))
                {
                    if (process == null) throw new InvalidOperationException("reg.exe did not start.");
                    if (!process.WaitForExit(30000)) throw new TimeoutException("reg.exe did not finish in time.");
                    if (process.ExitCode != 0) throw new InvalidOperationException("reg.exe failed with exit code " + process.ExitCode + ".");
                }
            }
            catch (Win32Exception ex) when (ex.NativeErrorCode == ErrorCancelled)
            {
                return false;
            }

            if (IsEnabled() != enabled)
                throw new InvalidOperationException("Developer Mode is still " + (enabled ? "off" : "on") + " after the change.");
            return true;
        }
    }
}
