# WelsonJS pas2js build script for Windows
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
#
# Builds pas2js.exe (the Free Pascal project's Object Pascal to JavaScript
# transpiler) from source, at the commits pinned in source-pins.txt, with the
# WelsonJS version information and icon:
#
# 1. Fetches the pas2js repository (packages\: RTL and packages) and the parts
#    of the FPC source repository the compiler needs (utils\pas2js,
#    packages\pastojs, fcl-passrc, fcl-js, fcl-json) into <OutDir>\src, as
#    sparse, blob-less git checkouts. Each checkout must be at its pinned commit
#    (git rev-parse HEAD) without local changes, and the version constants in
#    pas2jscompiler.pp must equal the pinned version.
# 2. Writes welsonjs-pas2js.rc from resources\welsonjs-pas2js.rc.in (description,
#    product name, version, pinned commits, copyright, and the icon of
#    WelsonJS.Launcher) and compiles it with windres. Then it compiles the
#    unmodified utils\pas2js\pas2js.pp with fpc (3.2.2 or later), loading
#    resources\welsonjsres.pas first (-FaWelsonJSRes), which links the resource.
#    Upstream's "make all" (fpmake) is not used, so make.exe is not needed: it
#    also builds other tools, and it cannot add the resource.
# 3. Writes <OutDir>\<Target>: bin\pas2js.exe, bin\pas2js.cfg, packages\,
#    rtl\rtl.js, LICENSE, COPYING.txt and BUILDINFO.txt. The new folder is built
#    in a staging folder and replaces the previous one only when it is complete.
#    A build is skipped when BUILDINFO.txt records the same pins, target, FPC
#    version and resource files (-Force repeats it).
# 4. Compiles samples\poc.pas as a smoke test (-NoSmokeTest skips it) and prints
#    the SHA-256 of pas2js.exe for the Sha256 key of transpilers.ini. The hash
#    belongs to this build (it depends on the FPC installation), so register
#    your own.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -NoProfile -File native\pas2js\build-pas2js.ps1 `
#       [-OutDir <dir>] [-Target auto|x86_64-win64|i386-win32] [-Fpc <fpc.exe>] `
#       [-FpcOption <option>,...] [-Windres <windres.exe>] [-FpcDir <dir>] `
#       [-Force] [-NoSmokeTest]
#
# Free Pascal: the script does not install it. It uses the first fpc.exe that is 3.2.2 or
# later, has windres.exe and fpcres.exe (the FPC installer's binutils and Utilities
# components) and can compile for the target. -Fpc alone if given; otherwise PATH, then
# -FpcDir, then the folder the WelsonJS setup writes when its Pascal component is selected
# (%ProgramFiles%\WelsonJS\fpc\3.2.2, and Program Files (x86)), then C:\FPC\<version>,
# C:\lazarus\fpc\<version> and %ProgramFiles%\FPC\<version> (the highest version first).
# -Target auto (the default) builds x86_64-win64 when such an FPC can (the 64-bit FPC, or
# the 32-bit FPC with its x86_64 cross add-on), otherwise i386-win32, which it says.
# windres.exe is taken from -Windres, then the folder of fpc.exe, then PATH.
#
# Requirements: Windows PowerShell 5.1 or PowerShell 7, git (2.25 or later), Free Pascal
# 3.2.2 or later, and an internet connection for the first fetch. Nothing is installed
# system-wide.

param(
    [string]$OutDir = (Join-Path $PSScriptRoot "..\out\pas2js"),
    [ValidateSet("auto", "x86_64-win64", "i386-win32")]
    [string]$Target = "auto",
    [string]$Fpc = "",
    [string[]]$FpcOption = @(),
    [string]$Windres = "",
    [string]$FpcDir = "",
    [switch]$Force,
    [switch]$NoSmokeTest
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

function Write-Log([string]$Message) { Write-Host "[*] $Message" }

# Runs a native command; returns its exit code and writes its output to $LogFile (or returns it in $script:NativeOutput).
function Invoke-Native([string]$Exe, [string[]]$Arguments, [string]$LogFile = "", [string]$WorkingDirectory = "") {
    $savedPreference = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    if ($WorkingDirectory) { Push-Location -LiteralPath $WorkingDirectory }
    try {
        $output = & $Exe @Arguments 2>&1 | ForEach-Object { "$_" }
        $code = $LASTEXITCODE
    }
    finally {
        if ($WorkingDirectory) { Pop-Location }
        $ErrorActionPreference = $savedPreference
    }
    if ($LogFile) { $output | Set-Content -LiteralPath $LogFile -Encoding UTF8 }
    $script:NativeOutput = @($output)
    return $code
}

function Invoke-Git([string]$Dir, [string[]]$Arguments) {
    $code = Invoke-Native "git" (@("-C", $Dir) + $Arguments)
    if ($code -ne 0) { throw "git $($Arguments -join ' ') failed in ${Dir}: $($script:NativeOutput -join "`n")" }
    return ($script:NativeOutput -join "`n").Trim()
}

function Remove-Folder([string]$Path) {
    if (Test-Path -LiteralPath $Path) { Remove-Item -LiteralPath $Path -Recurse -Force }
}

$onWindows = ($PSVersionTable.PSVersion.Major -lt 6) -or $IsWindows
$repoDir = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..\..")).Path

# --- source-pins.txt ---
$pins = @{}
foreach ($line in Get-Content -LiteralPath (Join-Path $PSScriptRoot "source-pins.txt")) {
    if ($line -match '^\s*([A-Za-z0-9-]+)\s+(\S+)\s*$') { $pins[$Matches[1]] = $Matches[2] }
}
foreach ($key in @("pas2js-repository", "pas2js-commit", "fpc-repository", "fpc-commit", "version")) {
    if (-not $pins.ContainsKey($key)) { throw "source-pins.txt has no $key" }
}
$pas2jsRepo = $pins["pas2js-repository"]; $pas2jsCommit = $pins["pas2js-commit"]
$fpcRepo = $pins["fpc-repository"]; $fpcCommit = $pins["fpc-commit"]
$version = $pins["version"]
foreach ($c in @($pas2jsCommit, $fpcCommit)) {
    if ($c -cnotmatch '^[0-9a-f]{40}$') { throw "source-pins.txt: not a full commit hash: $c" }
}
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw "source-pins.txt: bad version: $version" }

# --- Tools ---
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw "git is required (https://git-scm.com/)" }

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$OutDir = (Resolve-Path -LiteralPath $OutDir).Path

# Builds in one output folder run one after another: a second run would delete the first one's build and staging
# folders. The lock file is held until the script ends.
$buildLock = $null
$lockPath = Join-Path $OutDir ".build.lock"
$lockUntil = (Get-Date).AddMinutes(30)
while (-not $buildLock) {
    try { $buildLock = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None) }
    catch [IO.IOException] {
        if ((Get-Date) -gt $lockUntil) { throw "Another build in $OutDir did not finish within 30 minutes (lock: $lockPath)" }
        Start-Sleep -Seconds 2
    }
}
try {
$srcDir = Join-Path $OutDir "src"

function Get-FpcVersion([string]$Path) {
    if ((Invoke-Native $Path @("-iV")) -ne 0) { return $null }
    $text = ($script:NativeOutput -join "").Trim()
    if ($text -match '^\d+\.\d+\.\d+$') { return [version]$text }
    return $null
}

# Can this fpc compile for the target (compiler and units present)?
function Test-FpcTarget([string]$FpcPath, [string]$Name) {
    $cpu, $os = $Name.Split("-", 2)
    $probeDir = Join-Path $OutDir "build\probe-$Name"
    Remove-Folder $probeDir
    New-Item -ItemType Directory -Force -Path $probeDir | Out-Null
    Set-Content -LiteralPath (Join-Path $probeDir "probe.pp") -Value "program probe;`r`nbegin`r`nend." -Encoding ASCII
    $code = Invoke-Native $FpcPath (@("-T$os", "-P$cpu") + $FpcOption + @("-FU$probeDir", "-FE$probeDir", (Join-Path $probeDir "probe.pp")))
    $script:ProbeOutput = $script:NativeOutput
    Remove-Folder $probeDir
    return ($code -eq 0)
}

# windres.exe (the FPC installer puts it next to fpc.exe) and fpcres.exe (turns the resource into an object file).
function Get-WindresFor([string]$FpcPath) {
    if ($Windres) {
        $given = Get-Command $Windres -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        return $(if ($given) { $given.Source } else { $Windres })
    }
    $fpcBin = Split-Path -Parent $FpcPath
    foreach ($name in @("windres.exe", "windres")) {
        $candidate = Join-Path $fpcBin $name
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
    }
    $found = Get-Command windres -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found) { return $found.Source }
    return $null
}
function Test-FpcresFor([string]$FpcPath) {
    $fpcBin = Split-Path -Parent $FpcPath
    foreach ($name in @("fpcres.exe", "fpcres")) {
        if (Test-Path -LiteralPath (Join-Path $fpcBin $name) -PathType Leaf) { return $true }
    }
    return [bool](Get-Command fpcres -ErrorAction SilentlyContinue)
}

# -FpcDir is another folder to look in. "C:" alone is the current folder of that drive, not its root.
if ($FpcDir) {
    $FpcDir = $FpcDir.TrimEnd('\', '/')
    if ($FpcDir -match '^[A-Za-z]:$') { $FpcDir += '\' }
}

# The folder the WelsonJS setup writes when the Pascal component is selected (postInstall.ps1).
function Get-PascalComponentDir {
    $programFiles = if ($env:ProgramW6432) { $env:ProgramW6432 } elseif ($env:ProgramFiles) { $env:ProgramFiles } else { [Environment]::GetFolderPath("ProgramFiles") }
    if (-not $programFiles) { $programFiles = "C:\Program Files" }
    return (Join-Path $programFiles "WelsonJS\fpc\3.2.2")
}

# Every fpc.exe that could be used, in the order of preference: -Fpc alone; otherwise PATH, -FpcDir,
# the Pascal component's folder, then the usual install folders (the highest version first).
function Get-FpcCandidates {
    if ($Fpc) {
        # A bare name ("fpc.exe") or a relative path is resolved here: the folder of the compiler is needed for its tools.
        $given = Get-Command $Fpc -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        return @($(if ($given) { $given.Source } else { $Fpc }))
    }
    $list = New-Object System.Collections.Generic.List[string]
    foreach ($found in @(Get-Command fpc -All -ErrorAction SilentlyContinue)) {
        if ($found.CommandType -eq "Application") { $list.Add($found.Source) }
    }
    if ($onWindows) {
        $roots = @()
        if ($FpcDir) { $roots += $FpcDir }
        $roots += (Get-PascalComponentDir)
        foreach ($base in @($env:ProgramW6432, $env:ProgramFiles, ${env:ProgramFiles(x86)})) {
            if ($base) {
                $roots += (Join-Path $base "WelsonJS\fpc")
                $roots += (Join-Path $base "FPC")
            }
        }
        $roots += @("C:\FPC", "C:\lazarus\fpc")
        $scanned = @()
        foreach ($root in ($roots | Select-Object -Unique)) {
            if (-not ($root -and (Test-Path -LiteralPath $root))) { continue }
            foreach ($path in @((Join-Path $root "bin\*\fpc.exe"), (Join-Path $root "*\bin\*\fpc.exe"), (Join-Path $root "fpc.exe"))) {
                $scanned += @(Get-ChildItem -Path $path -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
            }
        }
        $withVersion = @()
        foreach ($path in ($scanned | Select-Object -Unique)) {
            $v = Get-FpcVersion $path
            if ($v) { $withVersion += [pscustomobject]@{ Path = $path; Version = $v } }
        }
        foreach ($item in ($withVersion | Sort-Object Version -Descending)) { $list.Add($item.Path) }
    }
    return @($list | Select-Object -Unique)
}

# Picks the first fpc that is 3.2.2 or later, has windres and fpcres, and can compile for the target
# ("auto": x86_64-win64 first, then i386-win32). Returns $null when there is none.
function Select-Fpc([string]$Wanted) {
    $order = if ($Wanted -eq "auto") { @("x86_64-win64", "i386-win32") } else { @($Wanted) }
    $usable = @()
    $skipped = @()
    foreach ($candidate in (Get-FpcCandidates)) {
        $v = Get-FpcVersion $candidate
        if (-not $v) { $skipped += "$candidate (does not run: -iV failed)"; continue }
        if ($v -lt [version]"3.2.2") { $skipped += "$candidate (FPC $v is older than 3.2.2)"; continue }
        $w = Get-WindresFor $candidate
        if (-not $w) { $skipped += "$candidate (no windres.exe next to it or on PATH)"; continue }
        if (-not (Test-FpcresFor $candidate)) { $skipped += "$candidate (no fpcres.exe next to it or on PATH; the FPC installer's Utilities component has it)"; continue }
        $usable += [pscustomobject]@{ Path = $candidate; Version = $v; Windres = $w }
    }
    foreach ($name in $order) {
        foreach ($u in $usable) {
            if (Test-FpcTarget $u.Path $name) {
                return [pscustomobject]@{ Fpc = $u.Path; Version = $u.Version; Windres = $u.Windres; Target = $name }
            }
            $skipped += "$($u.Path) (cannot compile for $name)"
        }
    }
    $script:SkippedFpc = $skipped
    return $null
}

$sel = Select-Fpc $Target
if (-not $sel) {
    $detail = if ($script:SkippedFpc) { "`nChecked:`n  " + ($script:SkippedFpc -join "`n  ") } else { "" }
    $why = if ($script:ProbeOutput) { "`n" + ($script:ProbeOutput -join "`n") } else { "" }
    $where = if ($onWindows) { " The WelsonJS setup installs it into $(Get-PascalComponentDir) when the Pascal component is selected." } else { "" }
    throw "No suitable fpc.exe was found for $Target (3.2.2 or later, windres.exe and fpcres.exe, units for the target).$where Install Free Pascal (https://www.freepascal.org/download.html), put its bin\<target> folder on PATH, or use -Fpc or -FpcDir.$detail$why"
}
$Fpc = $sel.Fpc
$fpcVersion = $sel.Version
$Windres = $sel.Windres
Write-Log "FPC $fpcVersion ($Fpc)"
# fpc finds fpcres.exe and the binutils through PATH too.
$env:PATH = "$(Split-Path -Parent $Fpc)$([IO.Path]::PathSeparator)$env:PATH"
if ($Target -eq "auto") {
    $Target = $sel.Target
    if ($Target -eq "i386-win32") {
        Write-Host "[!] This FPC cannot compile for x86_64-win64 (no ppcx64/ppcrossx64 or win64 units), so a 32-bit i386-win32 pas2js.exe is built. It runs on 64-bit Windows too; for a 64-bit one, install the 64-bit FPC or the x86_64 cross add-on (or use -Fpc/-Target x86_64-win64 with a folder that has it)." -ForegroundColor Yellow
    }
}
$icon = Join-Path $repoDir "native\WelsonJS.Augmented\WelsonJS.Launcher\favicon.ico"
if (-not (Test-Path -LiteralPath $icon)) { throw "The WelsonJS icon was not found: $icon" }

$cpu, $os = $Target.Split("-", 2)
$buildDir = Join-Path $OutDir "build\$Target"
$targetDir = Join-Path $OutDir $Target
$stageDir = Join-Path $OutDir ".$Target.stage"
$exePath = Join-Path $targetDir "bin\pas2js.exe"
$buildInfo = Join-Path $targetDir "BUILDINFO.txt"

# --- Sources ---
function Sync-Checkout([string]$Dir, [string]$Repo, [string]$Commit, [string[]]$Paths) {
    if (-not (Test-Path -LiteralPath (Join-Path $Dir ".git"))) {
        Remove-Folder $Dir
        New-Item -ItemType Directory -Force -Path $Dir | Out-Null
        Invoke-Git $Dir @("init", "-q") | Out-Null
        Invoke-Git $Dir @("remote", "add", "origin", $Repo) | Out-Null
    }
    if ((Invoke-Git $Dir @("remote", "get-url", "origin")) -ne $Repo) { Invoke-Git $Dir @("remote", "set-url", "origin", $Repo) | Out-Null }
    Invoke-Git $Dir (@("sparse-checkout", "set", "--cone") + $Paths) | Out-Null
    $head = ""
    if ((Invoke-Native "git" @("-C", $Dir, "rev-parse", "-q", "--verify", "HEAD")) -eq 0) { $head = ($script:NativeOutput -join "").Trim() }
    if ($head -ne $Commit) {
        # --force would drop tracked edits. Refuse them before the checkout, while they can still be kept.
        if ($head -and (Invoke-Git $Dir @("status", "--porcelain", "--untracked-files=normal"))) {
            throw "$Dir has local changes; remove the folder or run git -C `"$Dir`" checkout -- . before fetching another pin"
        }
        Write-Log "Fetching $Repo $Commit"
        Invoke-Git $Dir @("fetch", "-q", "--depth", "1", "--filter=blob:none", "origin", $Commit) | Out-Null
        Invoke-Git $Dir @("-c", "advice.detachedHead=false", "checkout", "-q", "--force", $Commit) | Out-Null
    }
    $head = Invoke-Git $Dir @("rev-parse", "HEAD")
    if ($head -ne $Commit) { throw "$Dir is at $head, not the pinned $Commit" }
    if (Invoke-Git $Dir @("status", "--porcelain", "--untracked-files=normal")) {
        throw "$Dir has local changes; remove the folder or run git -C `"$Dir`" checkout -- ."
    }
    Write-Log "$(Split-Path -Leaf $Dir): $head (verified)"
}
$pas2jsSrc = Join-Path $srcDir "pas2js"
$fpcSrc = Join-Path $srcDir "fpc"
Sync-Checkout $pas2jsSrc $pas2jsRepo $pas2jsCommit @("packages")
Sync-Checkout $fpcSrc $fpcRepo $fpcCommit @("utils/pas2js", "packages/pastojs", "packages/fcl-passrc", "packages/fcl-js", "packages/fcl-json")

$compilerPp = Join-Path $fpcSrc "packages\pastojs\src\pas2jscompiler.pp"
$parts = @()
foreach ($name in @("Major", "Minor", "Release")) {
    $m = Select-String -LiteralPath $compilerPp -Pattern "^\s*Version$name\s*=\s*(\d+);" | Select-Object -First 1
    if (-not $m) { throw "Version$name was not found in $compilerPp" }
    $parts += $m.Matches[0].Groups[1].Value
}
$sourceVersion = $parts -join "."
if ($sourceVersion -ne $version) { throw "pas2jscompiler.pp says version $sourceVersion, source-pins.txt says $version" }

# --- Up to date? ---
$resourceFiles = @((Join-Path $PSScriptRoot "resources\welsonjsres.pas"), (Join-Path $PSScriptRoot "resources\welsonjs-pas2js.rc.in"), $icon)
$sha = [Security.Cryptography.SHA256]::Create()
$bytes = New-Object System.Collections.Generic.List[byte]
foreach ($f in $resourceFiles) { $bytes.AddRange([IO.File]::ReadAllBytes($f)) }
$resourceSum = ([BitConverter]::ToString($sha.ComputeHash($bytes.ToArray())) -replace "-", "").ToLowerInvariant()
# The compiler's build (its date, fpc -iD: another build of the same version can give other bytes) and the windres
# that makes the resource are part of the key too.
$fpcDate = (& $Fpc -iD 2>$null | Select-Object -First 1)
$windresId = (& $Windres --version 2>$null | Select-Object -First 1)
$buildKey = "pas2js $pas2jsCommit fpc $fpcCommit target $Target fpc-version $fpcVersion tools fpc $fpcVersion $fpcDate windres $windresId resources $resourceSum options $($FpcOption -join ' ')"

$upToDate = (-not $Force) -and (Test-Path -LiteralPath $buildInfo) -and (Test-Path -LiteralPath $exePath) -and
    (Test-Path -LiteralPath (Join-Path $targetDir "bin\pas2js.cfg")) -and (Test-Path -LiteralPath (Join-Path $targetDir "rtl\rtl.js")) -and
    (Test-Path -LiteralPath (Join-Path $targetDir "packages") -PathType Container) -and
    ((Get-Content -LiteralPath $buildInfo) -contains "Key: $buildKey")
if ($upToDate) {
    Write-Log "pas2js $version for $Target is already built in $targetDir (use -Force to rebuild)"
}
else {
    Remove-Folder $buildDir
    Remove-Folder $stageDir
    New-Item -ItemType Directory -Force -Path (Join-Path $buildDir "units"), (Join-Path $buildDir "bin") | Out-Null

    # --- Resource ---
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot "resources\welsonjsres.pas") -Destination (Join-Path $buildDir "welsonjsres.pas")
    Copy-Item -LiteralPath $icon -Destination (Join-Path $buildDir "welsonjs.ico")
    $rc = Get-Content -LiteralPath (Join-Path $PSScriptRoot "resources\welsonjs-pas2js.rc.in") -Raw
    $values = [ordered]@{
        "@VERSION_COMMAS@" = $version.Replace(".", ",")
        "@VERSION@" = $version
        "@PAS2JS_REPOSITORY@" = $pas2jsRepo
        "@PAS2JS_COMMIT@" = $pas2jsCommit
        "@PAS2JS_SHORT@" = $pas2jsCommit.Substring(0, 10)
        "@FPC_REPOSITORY@" = $fpcRepo
        "@FPC_COMMIT@" = $fpcCommit
        "@FPC_SHORT@" = $fpcCommit.Substring(0, 10)
        "@TARGET@" = $Target
    }
    foreach ($key in $values.Keys) { $rc = $rc.Replace($key, $values[$key]) }
    if ($rc -match '@[A-Z_]+@') { throw "welsonjs-pas2js.rc still has a placeholder: $($Matches[0])" }
    Set-Content -LiteralPath (Join-Path $buildDir "welsonjs-pas2js.rc") -Value $rc -Encoding ASCII
    # windres 2.28 (FPC 3.2.2) runs its default preprocessor through cmd.exe with
    # the unquoted path of its own folder, which fails under Program Files, and
    # that default is gcc, which needs a cc1 the FPC installer does not ship. When
    # cpp.exe is next to windres, it is named instead and found through PATH (the
    # windres folder put first only for this call), so no path is quoted.
    $windresArgs = @("-O", "res", "-i", "welsonjs-pas2js.rc", "-o", "welsonjs-pas2js.res")
    $windresDir = Split-Path -Parent $Windres
    $savedPath = $env:Path
    if ($windresDir -and (Test-Path -LiteralPath (Join-Path $windresDir "cpp.exe") -PathType Leaf)) {
        $windresArgs = @("--preprocessor=cpp.exe", "--preprocessor-arg=-DRC_INVOKED") + $windresArgs
        $env:Path = "$windresDir;$savedPath"
    }
    try {
        $code = Invoke-Native $Windres $windresArgs (Join-Path $buildDir "windres.log") $buildDir
    }
    finally {
        $env:Path = $savedPath
    }
    if ($code -ne 0) { throw "windres could not compile welsonjs-pas2js.rc:`n$($script:NativeOutput -join "`n")" }

    # --- Compile ---
    # The pinned source folders come first: fpc searches the -Fu folders in the
    # order they are given, so an older precompiled pastojs/fcl-passrc/fcl-js/
    # fcl-json from the FPC installation or from -FpcOption is not used.
    Write-Log "Compiling pas2js $version for $Target"
    $fpcArgs = @("-T$os", "-P$cpu", "-B", "-Sc", "-O2", "-Xs", "-XX", "-CX", "-vew",
        "-Fu$(Join-Path $fpcSrc 'utils\pas2js')", "-Fu$(Join-Path $fpcSrc 'packages\pastojs\src')",
        "-Fu$(Join-Path $fpcSrc 'packages\fcl-passrc\src')", "-Fu$(Join-Path $fpcSrc 'packages\fcl-js\src')",
        "-Fu$(Join-Path $fpcSrc 'packages\fcl-json\src')", "-Fi$(Join-Path $fpcSrc 'packages\pastojs\src')",
        "-Fu$buildDir", "-FaWelsonJSRes") + $FpcOption + @(
        "-FU$(Join-Path $buildDir 'units')", "-FE$(Join-Path $buildDir 'bin')",
        "-o$(Join-Path $buildDir 'bin\pas2js.exe')",
        (Join-Path $fpcSrc "utils\pas2js\pas2js.pp"))
    $log = Join-Path $buildDir "compile.log"
    $code = Invoke-Native $Fpc $fpcArgs $log $buildDir
    if ($code -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $buildDir "bin\pas2js.exe"))) {
        $script:NativeOutput | Select-Object -Last 30 | ForEach-Object { Write-Host $_ }
        throw "fpc could not compile pas2js (log: $log)"
    }
    # Every unit of the compiler must have been compiled from the pinned sources.
    foreach ($unit in @("pas2jscompiler", "pas2jsfscompiler", "fppas2js", "pasresolver", "pparser", "pscanner", "pastree", "jswriter", "jstree", "fpjson", "jsonparser")) {
        if (-not (Test-Path -LiteralPath (Join-Path $buildDir "units\$unit.ppu"))) {
            throw "$unit was not compiled from the pinned sources (an installed or -FpcOption unit was used instead); check the -Fu folders"
        }
    }

    # --- Assemble ---
    New-Item -ItemType Directory -Force -Path (Join-Path $stageDir "bin"), (Join-Path $stageDir "rtl") | Out-Null
    Copy-Item -LiteralPath (Join-Path $buildDir "bin\pas2js.exe") -Destination (Join-Path $stageDir "bin\pas2js.exe")
    Copy-Item -LiteralPath (Join-Path $pas2jsSrc "packages") -Destination (Join-Path $stageDir "packages") -Recurse
    Copy-Item -LiteralPath (Join-Path $fpcSrc "utils\pas2js\dist\rtl.js") -Destination (Join-Path $stageDir "rtl\rtl.js")
    Copy-Item -LiteralPath (Join-Path $pas2jsSrc "LICENSE") -Destination (Join-Path $stageDir "LICENSE")
    Copy-Item -LiteralPath (Join-Path $pas2jsSrc "COPYING.txt") -Destination (Join-Path $stageDir "COPYING.txt")
    # The same settings as the pas2js.cfg of upstream's fpmake, for this layout.
    @(
        "#",
        "# pas2js.cfg written by WelsonJS native/pas2js/build-pas2js (the same settings",
        "# as the minimal config file of upstream's fpmake, for this folder layout)",
        "#",
        "# Write always a nice logo ;)",
        "-l",
        "",
        "# Display Warnings, Notes and Hints",
        "-vwnh",
        "",
        "# Allow C-operators",
        "-Sc",
        "",
        "#IFDEF FPC_SUBTARGET_NAMESPACED",
        "-Fu`$CfgDir/../packages/*/namespaced",
        "-Fi`$CfgDir/../packages/*/src",
        "#else",
        "-Fu`$CfgDir/../packages/*/src",
        "#endif",
        "-Fu`$CfgDir/../rtl",
        "",
        "#IFDEF nodejs",
        "-Jirtl.js",
        "#ENDIF",
        "",
        "# Put all generated JavaScript into one file",
        "-Jc",
        "",
        "# end."
    ) | Set-Content -LiteralPath (Join-Path $stageDir "bin\pas2js.cfg") -Encoding ASCII
    $exeSha = (Get-FileHash -LiteralPath (Join-Path $stageDir "bin\pas2js.exe") -Algorithm SHA256).Hash.ToLowerInvariant()
    @(
        "pas2js $version built from source for WelsonJS (native/pas2js/build-pas2js.ps1)",
        "Target: $Target",
        "pas2js: $pas2jsRepo $pas2jsCommit",
        "FPC source: $fpcRepo $fpcCommit",
        "Built with: FPC $fpcVersion ($Fpc)",
        "Resource: native/pas2js/resources/welsonjs-pas2js.rc.in, icon native/WelsonJS.Augmented/WelsonJS.Launcher/favicon.ico (windres: $Windres)",
        "Built: $((Get-Date).ToUniversalTime().ToString('yyyy-MM-dd HH:mm:ss'))Z",
        "SHA-256 (pas2js.exe): $exeSha",
        "Key: $buildKey"
    ) | Set-Content -LiteralPath (Join-Path $stageDir "BUILDINFO.txt") -Encoding ASCII

    Remove-Folder $targetDir
    Move-Item -LiteralPath $stageDir -Destination $targetDir
    Write-Log "pas2js $version built in $targetDir"
}

# --- Smoke test ---
$canRun = $onWindows -and (($Target -eq "i386-win32") -or [Environment]::Is64BitOperatingSystem)
if ((-not $NoSmokeTest) -and $canRun) {
    $smokeDir = Join-Path $OutDir "smoke-$Target"
    Remove-Folder $smokeDir
    New-Item -ItemType Directory -Force -Path $smokeDir | Out-Null
    $log = Join-Path $smokeDir "compile.log"
    $code = Invoke-Native $exePath @("-Tnodejs", "-Jc", "-Jirtl.js", "-FU$smokeDir", "-FE$smokeDir", (Join-Path $PSScriptRoot "samples\poc.pas")) $log
    if ($code -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $smokeDir "poc.js"))) {
        Get-Content -LiteralPath $log | ForEach-Object { Write-Host $_ }
        throw "The smoke test failed: pas2js could not compile samples\poc.pas"
    }
    Write-Log "Smoke test: samples\poc.pas compiled to $(Join-Path $smokeDir 'poc.js')"
}

$exeSha = (Get-FileHash -LiteralPath $exePath -Algorithm SHA256).Hash.ToLowerInvariant()
$relative = if ($targetDir.StartsWith($repoDir, [StringComparison]::OrdinalIgnoreCase)) { $targetDir.Substring($repoDir.Length).TrimStart('\', '/') -replace '/', '\' } else { $targetDir }
Write-Host ""
Write-Host "Compiler: $exePath"
Write-Host "SHA-256:  $exeSha"
Write-Host ""
Write-Host "Register this build in transpilers.ini (see transpilers.example.ini):"
Write-Host "  Executable=$relative\bin\pas2js.exe"
Write-Host "  Sha256=$exeSha  pas2js.exe"
}
finally { $buildLock.Dispose() }
