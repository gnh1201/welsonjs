# WelsonJS application asset restore script
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
#
# Restores the application assets under app/assets that are not stored in the
# repository. Currently these are the third-party (vendor) JavaScript files under
# app/assets/js.
#
# Every asset has a sidecar file "<file name>.integrity" that holds its
# Subresource Integrity digest (for example, "sha384-..."). The digest is looked
# up in app/assets/integrity.json to find the download URL. A downloaded file is saved
# only if its digest matches; an existing file is kept if it already matches.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -NoProfile -File restoreAppAssets.ps1
#   powershell -ExecutionPolicy Bypass -NoProfile -File restoreAppAssets.ps1 -Force
#
# Requirements: Windows PowerShell 5.1 or later, and HTTPS access to the asset URLs.
# Exit code: 0 on success, 1 if any asset could not be downloaded or verified.

param(
    [string]$Root  = $PSScriptRoot,   # WelsonJS application root
    [switch]$Force                    # Download every asset again
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath $Root -PathType Container)) {
    Write-Host "[ERROR] The application root was not found: $Root"
    exit 1
}
$Root = (Resolve-Path -LiteralPath $Root).Path.TrimEnd("\")

$IndexPath     = Join-Path $Root "app\assets\integrity.json"
$AssetsPath    = Join-Path $Root "app\assets\js"
$SidecarSuffix = ".integrity"
$MaxRetries    = 3
# app/assets/retired-assets.txt lists the digests of assets that are no longer
# used ("#" starts a comment). An upgrade keeps the files and sidecars of an
# earlier version; a sidecar whose digest is listed there, and not in the index,
# is skipped: nothing is removed or downloaded for it.
$RetiredListPath = Join-Path $Root "app\assets\retired-assets.txt"

# Windows PowerShell 5.1 may default to older TLS versions.
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

# ISO-8859-1 maps every byte to one character, so CRLF can be replaced without decoding the text.
$Latin1 = [Text.Encoding]::GetEncoding(28591)

function Get-Digest {
    param([byte[]]$Bytes, [string]$Algorithm)

    $hasher = switch ($Algorithm) {
        "sha256" { [Security.Cryptography.SHA256]::Create() }
        "sha384" { [Security.Cryptography.SHA384]::Create() }
        "sha512" { [Security.Cryptography.SHA512]::Create() }
        default  { throw "Unsupported integrity algorithm: $Algorithm" }
    }

    try {
        return "$Algorithm-" + [Convert]::ToBase64String($hasher.ComputeHash($Bytes))
    }
    finally {
        $hasher.Dispose()
    }
}

function Get-Algorithm {
    param([string]$Integrity)
    return $Integrity.Split("-")[0].ToLowerInvariant()
}

# Digests are computed over LF line endings. Git may check text files out with
# CRLF (core.autocrlf), so an existing file is also accepted if it matches after
# normalizing CRLF to LF.
function Test-AssetFile {
    param([string]$Path, [string]$Integrity)

    $algorithm = Get-Algorithm $Integrity
    $bytes = [IO.File]::ReadAllBytes($Path)
    if ((Get-Digest $bytes $algorithm) -ceq $Integrity) {
        return $true
    }

    $normalized = $Latin1.GetBytes($Latin1.GetString($bytes).Replace("`r`n", "`n"))
    return (Get-Digest $normalized $algorithm) -ceq $Integrity
}

function Get-RemoteBytes {
    param([string]$Url)

    if ($Url -notmatch '^https://') {
        throw "Only HTTPS URLs are allowed: $Url"
    }

    $attempt = 0
    while ($true) {
        $attempt++
        $client = New-Object Net.WebClient
        try {
            return $client.DownloadData($Url)
        }
        catch {
            if ($attempt -ge $MaxRetries) {
                throw "Download failed after $MaxRetries attempts: $Url ($($_.Exception.Message))"
            }
            Write-Host "[WARN] Download failed (attempt $attempt of $MaxRetries): $Url"
            Start-Sleep -Seconds 2
        }
        finally {
            $client.Dispose()
        }
    }
}

# ================================
# MAIN
# ================================
if (-not (Test-Path -LiteralPath $IndexPath -PathType Leaf)) {
    Write-Host "[ERROR] The integrity index was not found: $IndexPath"
    exit 1
}
if (-not (Test-Path -LiteralPath $AssetsPath -PathType Container)) {
    Write-Host "[ERROR] The asset folder was not found: $AssetsPath"
    exit 1
}

$retiredDigests = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::Ordinal)
if (Test-Path -LiteralPath $RetiredListPath -PathType Leaf) {
    foreach ($line in @(Get-Content -LiteralPath $RetiredListPath -Encoding UTF8)) {
        $line = $line.Trim()
        if (-not $line -or $line.StartsWith("#")) { continue }
        if ($line -notmatch '^sha(256|384|512)-[A-Za-z0-9+/]+={0,2}$') {
            Write-Host "[WARN] Ignored an entry of app\assets\retired-assets.txt that is not a digest: $line"
            continue
        }
        [void]$retiredDigests.Add($line)
    }
}

$hashes   = (Get-Content -LiteralPath $IndexPath -Raw -Encoding UTF8 | ConvertFrom-Json).hashes
$sidecars = @(Get-ChildItem -LiteralPath $AssetsPath -Recurse -File -Filter "*$SidecarSuffix" | Sort-Object FullName)
$rootFull = (Resolve-Path -LiteralPath $Root).Path.TrimEnd("\")

$kept = 0; $downloaded = 0; $failed = 0; $retired = 0

Write-Host "[*] Integrity index : $IndexPath"
Write-Host "[*] Assets          : $($sidecars.Count) ($AssetsPath)"

foreach ($sidecar in $sidecars) {
    $target = $sidecar.FullName.Substring(0, $sidecar.FullName.Length - $SidecarSuffix.Length)
    $name   = $target.Substring($rootFull.Length + 1)

    try {
        $integrity = (Get-Content -LiteralPath $sidecar.FullName -Raw -Encoding UTF8).Trim()
        $entry = $hashes.PSObject.Properties[$integrity]
        if ($null -eq $entry -and $retiredDigests.Contains($integrity)) {
            # An asset of an earlier version that the application no longer loads.
            $retired++
            continue
        }
        if ($null -eq $entry) {
            throw "The digest is not listed in app\assets\integrity.json: $integrity"
        }

        if (-not $Force -and (Test-Path -LiteralPath $target -PathType Leaf) -and (Test-AssetFile $target $integrity)) {
            $kept++
            continue
        }

        $url    = $entry.Value.url
        $bytes  = Get-RemoteBytes $url
        $actual = Get-Digest $bytes (Get-Algorithm $integrity)
        if ($actual -cne $integrity) {
            throw "Integrity verification failed (expected $integrity, got $actual): $url"
        }

        [IO.File]::WriteAllBytes($target, $bytes)
        $downloaded++
        Write-Host "[*] Downloaded: $name"
    }
    catch {
        $failed++
        Write-Host "[ERROR] ${name}: $($_.Exception.Message)"
    }
}

Write-Host "[*] Done: $downloaded downloaded, $kept already valid, $retired retired (skipped), $failed failed"
if ($failed -gt 0) { exit 1 }
exit 0
