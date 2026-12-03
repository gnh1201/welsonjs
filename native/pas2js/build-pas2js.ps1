# WelsonJS pas2js setup script
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
#
# Downloads the official pas2js release in release-archives.txt (the Free
# Pascal project's Object Pascal to JavaScript transpiler, version.txt), checks
# its SHA-256, and unpacks it to <OutDir>\<Platform>. Nothing is compiled from
# source and nothing is installed system-wide. Afterwards, on Windows, the
# script compiles samples\poc.pas as a smoke test (-NoSmokeTest skips it).
#
# The output folder is <OutDir>\<Platform> (win64-x86_64 by default). It holds
# the release as it is (bin\, packages\, demo\, tools\) plus BUILDINFO.txt. The
# archive is unpacked into a staging folder first, and the previous output is
# replaced only once the new one is complete. A run is skipped when
# BUILDINFO.txt records the same archive hash and the compiler is in place
# (-Force repeats it).
#
# Usage:
#   powershell -ExecutionPolicy Bypass -NoProfile -File native\pas2js\build-pas2js.ps1 `
#       [-OutDir <dir>] [-Platform win64-x86_64|linux-x86_64|linux-aarch64] [-Force] [-NoSmokeTest]
#
# Requirements: Windows PowerShell 5.1 or PowerShell 7 and an internet
# connection. The Windows release is 64-bit only (Windows x64).

param(
    [string]$OutDir   = (Join-Path $PSScriptRoot "..\..\out\pas2js"),
    [ValidateSet("win64-x86_64", "linux-x86_64", "linux-aarch64")]
    [string]$Platform = "win64-x86_64",
    [switch]$Force,
    [switch]$NoSmokeTest
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

function Write-Log([string]$Message) { Write-Host "[*] $Message" }

try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }

$version = (Get-Content -LiteralPath (Join-Path $PSScriptRoot "version.txt") -Raw).Trim()
$entry = Get-Content -LiteralPath (Join-Path $PSScriptRoot "release-archives.txt") |
    Where-Object { $_ -match "^$([regex]::Escape($Platform))\s+([0-9a-fA-F]{64})\s+(\S+)\s*$" } |
    Select-Object -First 1
if (-not $entry) { throw "release-archives.txt has no entry for $Platform" }
$null = $entry -match "^\S+\s+([0-9a-fA-F]{64})\s+(\S+)\s*$"
$archiveSha = $Matches[1].ToLowerInvariant()
$archiveUrl = $Matches[2]

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$OutDir = (Resolve-Path -LiteralPath $OutDir).Path
$platformDir = Join-Path $OutDir $Platform
$stageDir = Join-Path $OutDir ".$Platform.stage"
$downloadFile = Join-Path $OutDir ".$Platform.zip"
$exe = if ($Platform -like "win64-*") { "pas2js.exe" } else { "pas2js" }
$buildInfo = Join-Path $platformDir "BUILDINFO.txt"

$upToDate = (-not $Force) -and (Test-Path -LiteralPath $buildInfo) -and
    (Test-Path -LiteralPath (Join-Path $platformDir "bin\$exe")) -and
    ((Get-Content -LiteralPath $buildInfo) -contains "SHA-256: $archiveSha")

if ($upToDate) {
    Write-Log "pas2js $version for $Platform is already in $platformDir (use -Force to repeat)"
}
else {
    foreach ($path in @($stageDir, $downloadFile)) {
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force }
    }

    Write-Log "Downloading $archiveUrl"
    Invoke-WebRequest -UseBasicParsing -Uri $archiveUrl -OutFile $downloadFile
    $actualSha = (Get-FileHash -LiteralPath $downloadFile -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualSha -ne $archiveSha) {
        Remove-Item -LiteralPath $downloadFile -Force
        throw "SHA-256 mismatch for ${archiveUrl}: expected $archiveSha, got $actualSha"
    }
    Write-Log "SHA-256 verified"

    New-Item -ItemType Directory -Force -Path $stageDir | Out-Null
    Expand-Archive -LiteralPath $downloadFile -DestinationPath $stageDir -Force
    # The archive holds one top folder, pas2js-<platform>-<version>.
    $tops = @(Get-ChildItem -LiteralPath $stageDir -Directory)
    if ($tops.Count -ne 1 -or -not (Test-Path -LiteralPath (Join-Path $tops[0].FullName "bin\$exe"))) {
        throw "Unexpected archive layout: no single top folder with bin\$exe"
    }
    $top = $tops[0]
    if (-not $top.Name.EndsWith("-$version")) { throw "The archive is not pas2js ${version}: $($top.Name)" }

    @(
        "pas2js $version built for WelsonJS (unmodified official release)",
        "Source: $archiveUrl",
        "SHA-256: $archiveSha",
        "Platform: $Platform",
        "Fetched: $((Get-Date).ToUniversalTime().ToString('yyyy-MM-dd HH:mm:ss'))Z"
    ) | Set-Content -LiteralPath (Join-Path $top.FullName "BUILDINFO.txt") -Encoding ASCII

    if (Test-Path -LiteralPath $platformDir) { Remove-Item -LiteralPath $platformDir -Recurse -Force }
    Move-Item -LiteralPath $top.FullName -Destination $platformDir
    Remove-Item -LiteralPath $stageDir -Recurse -Force
    Remove-Item -LiteralPath $downloadFile -Force
    Write-Log "pas2js $version unpacked to $platformDir"
}

$onWindows = ($PSVersionTable.PSVersion.Major -lt 6) -or $IsWindows
if ((-not $NoSmokeTest) -and $onWindows -and ($Platform -like "win64-*")) {
    $smokeDir = Join-Path $OutDir "smoke-$Platform"
    if (Test-Path -LiteralPath $smokeDir) { Remove-Item -LiteralPath $smokeDir -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $smokeDir | Out-Null
    $source = Join-Path $PSScriptRoot "samples\poc.pas"
    $log = Join-Path $smokeDir "compile.log"
    $savedPreference = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & (Join-Path $platformDir "bin\$exe") -Tnodejs -Jc -Jirtl.js "-FU$smokeDir" "-FE$smokeDir" $source *> $log
        $exitCode = $LASTEXITCODE
    }
    finally { $ErrorActionPreference = $savedPreference }
    if ($exitCode -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $smokeDir "poc.js"))) {
        Get-Content -LiteralPath $log | Write-Host
        throw "The smoke test failed: pas2js could not compile samples\poc.pas"
    }
    Write-Log "Smoke test: samples\poc.pas compiled to $(Join-Path $smokeDir 'poc.js')"
}
