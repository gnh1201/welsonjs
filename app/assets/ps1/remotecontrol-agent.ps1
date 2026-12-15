# remotecontrol-agent.ps1
# Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
# SPDX-License-Identifier: GPL-3.0-or-later
# https://github.com/gnh1201/welsonjs
#
# Screen capture and input helper for lib/remotecontrol.js.
# lib/remotecontrol.js starts it once with WScript.Shell Exec and talks to it over
# stdin/stdout, one command line in, one answer line out (ASCII only; text is Base64):
#
#   HELLO                      -> OK <left> <top> <width> <height>   (virtual screen, physical px)
#   CAP <quality> <scale> <f>  -> SAME | IMG <w> <h> <left> <top> <width> <height> <base64 jpeg>
#                                 (f=1: send even if unchanged; left..height: the virtual screen now)
#   MOVE <x> <y>               -> OK   (virtual screen px)
#   BTN <l|r|m> <down|up>      -> OK
#   WHEEL <delta>              -> OK   (vertical; HWHEEL for horizontal)
#   KEY <vk> <down|up> <ext>   -> OK   (ext=1: extended key)
#   TEXT <base64 utf-8>        -> OK   (typed as Unicode characters)
#   CLIPGET                    -> OK <base64 utf-8>
#   CLIPSET <base64 utf-8>     -> OK
#   SECRET <length> <alphabet> -> OK <random string>   (RNGCryptoServiceProvider)
#   IPS                        -> OK <ipv4,ipv4,...>
#   BYE                        -> OK, then exits
# Errors come back as: ERR <message>
#
# It runs as the signed-in user, in that user's desktop session; it cannot see the
# secure desktop (UAC prompts, Ctrl+Alt+Del screen) or the lock screen.

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class WelsonRC {
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);

    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }

    const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
    const uint KEYEVENTF_EXTENDEDKEY = 1, KEYEVENTF_KEYUP = 2, KEYEVENTF_UNICODE = 4;

    static void Send(INPUT i) {
        INPUT[] a = new INPUT[] { i };
        SendInput(1, a, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void Mouse(uint flags, int data) {
        INPUT i = new INPUT();
        i.type = INPUT_MOUSE;
        i.u.mi.dwFlags = flags;
        i.u.mi.mouseData = unchecked((uint)data);
        Send(i);
    }

    public static void Key(ushort vk, bool up, bool ext) {
        INPUT i = new INPUT();
        i.type = INPUT_KEYBOARD;
        i.u.ki.wVk = vk;
        i.u.ki.dwFlags = (up ? KEYEVENTF_KEYUP : 0) | (ext ? KEYEVENTF_EXTENDEDKEY : 0);
        Send(i);
    }

    public static void Text(string s) {
        foreach (char c in s) {
            for (int k = 0; k < 2; k++) {
                INPUT i = new INPUT();
                i.type = INPUT_KEYBOARD;
                i.u.ki.wScan = c;
                i.u.ki.dwFlags = KEYEVENTF_UNICODE | (k == 1 ? KEYEVENTF_KEYUP : 0);
                Send(i);
            }
        }
    }
}
"@

[void][WelsonRC]::SetProcessDPIAware()

$utf8 = New-Object System.Text.UTF8Encoding($false)
$md5 = [System.Security.Cryptography.MD5]::Create()
$rng = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
$jpegCodec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq "image/jpeg" }
$lastHash = ""

function Get-Screen {
    # SM_XVIRTUALSCREEN 76, SM_YVIRTUALSCREEN 77, SM_CXVIRTUALSCREEN 78, SM_CYVIRTUALSCREEN 79
    return @([WelsonRC]::GetSystemMetrics(76), [WelsonRC]::GetSystemMetrics(77),
             [WelsonRC]::GetSystemMetrics(78), [WelsonRC]::GetSystemMetrics(79))
}

function Invoke-Capture([int]$quality, [double]$scale, [bool]$force) {
    $s = Get-Screen
    $bmp = New-Object System.Drawing.Bitmap($s[2], $s[3])
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
        $g.CopyFromScreen($s[0], $s[1], 0, 0, $bmp.Size)
    } finally { $g.Dispose() }

    $out = $bmp
    if ($scale -gt 0 -and $scale -lt 1) {
        $w = [Math]::Max(1, [int]($s[2] * $scale)); $h = [Math]::Max(1, [int]($s[3] * $scale))
        $out = New-Object System.Drawing.Bitmap($w, $h)
        $g2 = [System.Drawing.Graphics]::FromImage($out)
        $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::Bilinear
        $g2.DrawImage($bmp, 0, 0, $w, $h)
        $g2.Dispose(); $bmp.Dispose()
    }

    $params = New-Object System.Drawing.Imaging.EncoderParameters(1)
    $params.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]$quality)
    $ms = New-Object System.IO.MemoryStream
    try {
        $out.Save($ms, $jpegCodec, $params)
        $bytes = $ms.ToArray()
    } finally { $ms.Dispose(); $w = $out.Width; $h = $out.Height; $out.Dispose() }

    $hash = [BitConverter]::ToString($md5.ComputeHash($bytes))
    if (-not $force -and $hash -eq $script:lastHash) { return "SAME" }
    $script:lastHash = $hash
    return "IMG $w $h " + ($s -join " ") + " " + [Convert]::ToBase64String($bytes)
}

function From-B64([string]$s) { if ($s) { return $utf8.GetString([Convert]::FromBase64String($s)) } else { return "" } }
function To-B64([string]$s) { return [Convert]::ToBase64String($utf8.GetBytes([string]$s)) }

function Get-Secret([int]$length, [string]$alphabet) {
    $buf = New-Object byte[] 1
    $sb = New-Object System.Text.StringBuilder
    $limit = 256 - (256 % $alphabet.Length)   # no modulo bias
    while ($sb.Length -lt $length) {
        $rng.GetBytes($buf)
        if ($buf[0] -lt $limit) { [void]$sb.Append($alphabet[$buf[0] % $alphabet.Length]) }
    }
    return $sb.ToString()
}

# MOUSEEVENTF_*: LEFTDOWN 2, LEFTUP 4, RIGHTDOWN 8, RIGHTUP 0x10, MIDDLEDOWN 0x20, MIDDLEUP 0x40, WHEEL 0x800, HWHEEL 0x1000
$buttons = @{ "l" = @(2, 4); "r" = @(8, 16); "m" = @(32, 64) }

$stdin = [Console]::In
$stdout = [Console]::Out

while ($true) {
    $line = $stdin.ReadLine()
    if ($null -eq $line) { break }
    $p = $line.Split(" ")
    $answer = "OK"
    try {
        switch ($p[0]) {
            "HELLO"   { $s = Get-Screen; $answer = "OK " + ($s -join " ") }
            "CAP"     { $answer = Invoke-Capture ([int]$p[1]) ([double]::Parse($p[2], [Globalization.CultureInfo]::InvariantCulture)) ($p[3] -eq "1") }
            "MOVE"    { [void][WelsonRC]::SetCursorPos([int]$p[1], [int]$p[2]) }
            "BTN"     { $b = $buttons[$p[1]]; if (-not $b) { throw "unknown button" }
                        [WelsonRC]::Mouse($(if ($p[2] -eq "up") { $b[1] } else { $b[0] }), 0) }
            "WHEEL"   { [WelsonRC]::Mouse(0x800, [int]$p[1]) }
            "HWHEEL"  { [WelsonRC]::Mouse(0x1000, [int]$p[1]) }
            "KEY"     { [WelsonRC]::Key([uint16]$p[1], ($p[2] -eq "up"), ($p[3] -eq "1")) }
            "TEXT"    { [WelsonRC]::Text((From-B64 $p[1])) }
            "CLIPGET" { $t = [System.Windows.Forms.Clipboard]::GetText(); $answer = "OK " + (To-B64 $t) }
            "CLIPSET" { $t = From-B64 $p[1]; if ($t) { [System.Windows.Forms.Clipboard]::SetText($t) } else { [System.Windows.Forms.Clipboard]::Clear() } }
            "SECRET"  { $answer = "OK " + (Get-Secret ([int]$p[1]) $p[2]) }
            "IPS"     { $ips = [System.Net.Dns]::GetHostAddresses([System.Net.Dns]::GetHostName()) |
                            Where-Object { $_.AddressFamily -eq "InterNetwork" } | ForEach-Object { $_.ToString() }
                        $answer = "OK " + (@($ips) -join ",") }
            "BYE"     { $stdout.WriteLine("OK"); $stdout.Flush(); exit 0 }
            default   { $answer = "ERR unknown command" }
        }
    } catch {
        $answer = "ERR " + ($_.Exception.Message -replace "[\r\n]+", " ")
    }
    $stdout.WriteLine($answer)
    $stdout.Flush()
}
