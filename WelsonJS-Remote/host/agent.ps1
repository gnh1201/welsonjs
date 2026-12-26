# WelsonJS Remote - host agent (Windows PowerShell 5.1, built into Windows)
#
# Started by host.js through WScript.Shell.Exec. Talks a line protocol on stdin/stdout:
#   CAP <maxWidth> <jpegQuality>   -> FRAME <screenW> <screenH> <imageW> <imageH> <base64 jpeg>
#   SCREEN primary|all             -> OK
#   M <x> <y>                      -> OK   (x, y: 0..1 normalized)
#   D|U <L|R|M> <x> <y>            -> OK   (mouse button down / up)
#   W <delta> <x> <y>              -> OK   (wheel, 120 = one notch, positive = up)
#   KD|KU <vk>                     -> OK   (virtual-key down / up, 1..254)
#   PING                           -> PONG
#   QUIT                           -> BYE
# Any failure replies "ERR <message>". Keep this file ASCII-only.

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class RcNative {
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint uCode, uint uMapType);
}
'@

# Must run before System.Windows.Forms reads screen metrics, otherwise scaled (125%, 150%...)
# displays report virtualized sizes and the capture is cropped.
[void][RcNative]::SetProcessDPIAware()

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

$Invariant = [System.Globalization.CultureInfo]::InvariantCulture
$script:ScreenMode = 'primary'
$JpegCodec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
    Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1

# Keys that need KEYEVENTF_EXTENDEDKEY: PgUp PgDn End Home arrows Ins Del LWin RWin Apps NumDivide NumLock RCtrl RAlt
$ExtendedKeys = @{ 33 = 1; 34 = 1; 35 = 1; 36 = 1; 37 = 1; 38 = 1; 39 = 1; 40 = 1; 45 = 1; 46 = 1;
                   91 = 1; 92 = 1; 93 = 1; 111 = 1; 144 = 1; 163 = 1; 165 = 1 }

# mouse_event flags: [down, up]
$ButtonFlags = @{ 'L' = @(0x0002, 0x0004); 'R' = @(0x0008, 0x0010); 'M' = @(0x0020, 0x0040) }
$MOUSEEVENTF_WHEEL = 0x0800
$KEYEVENTF_EXTENDEDKEY = 0x0001
$KEYEVENTF_KEYUP = 0x0002

function Get-Bounds {
    if ($script:ScreenMode -eq 'all') {
        return [System.Windows.Forms.SystemInformation]::VirtualScreen
    }
    return [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
}

function ConvertTo-Unit([string]$s) {
    $v = [double]::Parse($s, $Invariant)
    if ($v -lt 0) { $v = 0 } elseif ($v -gt 1) { $v = 1 }
    return $v
}

function Move-Pointer([string]$nx, [string]$ny) {
    $b = Get-Bounds
    $x = $b.X + [int][Math]::Round((ConvertTo-Unit $nx) * ($b.Width - 1))
    $y = $b.Y + [int][Math]::Round((ConvertTo-Unit $ny) * ($b.Height - 1))
    [void][RcNative]::SetCursorPos($x, $y)
}

function Send-MouseButton([string]$btn, [bool]$down) {
    if (-not $ButtonFlags.ContainsKey($btn)) { throw "bad button: $btn" }
    if ($down) { $f = $ButtonFlags[$btn][0] } else { $f = $ButtonFlags[$btn][1] }
    [RcNative]::mouse_event([uint32]$f, 0, 0, 0, [UIntPtr]::Zero)
}

function Send-MouseWheel([int]$delta) {
    if ($delta -lt -1200 -or $delta -gt 1200) { throw "bad wheel delta: $delta" }
    [RcNative]::mouse_event([uint32]$MOUSEEVENTF_WHEEL, 0, 0, $delta, [UIntPtr]::Zero)
}

function Send-Key([int]$vk, [bool]$down) {
    if ($vk -lt 1 -or $vk -gt 254) { throw "bad vk: $vk" }
    $flags = 0
    if ($ExtendedKeys.ContainsKey($vk)) { $flags = $flags -bor $KEYEVENTF_EXTENDEDKEY }
    if (-not $down) { $flags = $flags -bor $KEYEVENTF_KEYUP }
    $scan = [RcNative]::MapVirtualKey([uint32]$vk, 0)
    [RcNative]::keybd_event([byte]$vk, [byte]($scan -band 0xFF), [uint32]$flags, [UIntPtr]::Zero)
}

function Get-Frame([int]$maxWidth, [int]$quality) {
    if ($maxWidth -lt 160) { $maxWidth = 160 }
    if ($maxWidth -gt 7680) { $maxWidth = 7680 }
    if ($quality -lt 10) { $quality = 10 }
    if ($quality -gt 95) { $quality = 95 }

    $b = Get-Bounds
    $src = New-Object System.Drawing.Bitmap -ArgumentList $b.Width, $b.Height
    $g = [System.Drawing.Graphics]::FromImage($src)
    try {
        $g.CopyFromScreen($b.X, $b.Y, 0, 0, $src.Size)
        # CopyFromScreen does not include the mouse cursor; draw a standard arrow at its position.
        $pos = [System.Windows.Forms.Cursor]::Position
        $cur = [System.Windows.Forms.Cursors]::Default
        $rect = New-Object System.Drawing.Rectangle -ArgumentList ($pos.X - $b.X), ($pos.Y - $b.Y), $cur.Size.Width, $cur.Size.Height
        $cur.Draw($g, $rect)
    }
    catch {
        $src.Dispose()
        throw
    }
    finally {
        $g.Dispose()
    }

    if ($b.Width -gt $maxWidth) {
        $iw = $maxWidth
        $ih = [int][Math]::Round($b.Height * $maxWidth / $b.Width)
        $dst = New-Object System.Drawing.Bitmap -ArgumentList $iw, $ih
        $g2 = [System.Drawing.Graphics]::FromImage($dst)
        try {
            $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::Bilinear
            $g2.DrawImage($src, 0, 0, $iw, $ih)
        }
        finally {
            $g2.Dispose()
            $src.Dispose()
        }
    }
    else {
        $iw = $b.Width
        $ih = $b.Height
        $dst = $src
    }

    $ms = New-Object System.IO.MemoryStream
    $ep = New-Object System.Drawing.Imaging.EncoderParameters -ArgumentList 1
    try {
        $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter -ArgumentList ([System.Drawing.Imaging.Encoder]::Quality), ([long]$quality)
        $dst.Save($ms, $JpegCodec, $ep)
        $b64 = [Convert]::ToBase64String($ms.ToArray())
    }
    finally {
        $ep.Dispose()
        $ms.Dispose()
        $dst.Dispose()
    }
    return "FRAME $($b.Width) $($b.Height) $iw $ih $b64"
}

[Console]::Out.WriteLine('READY')
[Console]::Out.Flush()

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $p = $line.Trim().Split(' ')
    $reply = 'OK'
    try {
        switch -CaseSensitive ($p[0]) {
            'CAP'    { $reply = Get-Frame ([int]$p[1]) ([int]$p[2]) }
            'SCREEN' { if ($p[1] -eq 'all') { $script:ScreenMode = 'all' } else { $script:ScreenMode = 'primary' } }
            'M'      { Move-Pointer $p[1] $p[2] }
            'D'      { Move-Pointer $p[2] $p[3]; Send-MouseButton $p[1] $true }
            'U'      { Move-Pointer $p[2] $p[3]; Send-MouseButton $p[1] $false }
            'W'      { Move-Pointer $p[2] $p[3]; Send-MouseWheel ([int]$p[1]) }
            'KD'     { Send-Key ([int]$p[1]) $true }
            'KU'     { Send-Key ([int]$p[1]) $false }
            'PING'   { $reply = 'PONG' }
            'QUIT'   {
                [Console]::Out.WriteLine('BYE')
                [Console]::Out.Flush()
                exit 0
            }
            default  { $reply = 'ERR unknown command' }
        }
    }
    catch {
        $reply = 'ERR ' + ($_.Exception.Message -replace '[\r\n]+', ' ')
    }
    [Console]::Out.WriteLine($reply)
    [Console]::Out.Flush()
}
