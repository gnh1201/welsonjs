# Register a TinyCopilotPlus build with package identity as a loose (development) package.
# Run as the same user that will launch the helper. Developer Mode must already be on;
# this script never changes that setting. The release installer will provide the sparse
# package registration path without Developer Mode in a later milestone.
#
#   .\register-loose.ps1 -Folder <folder containing TinyCopilotPlus.exe>
#   .\register-loose.ps1 -Unregister
#
# The registration points at -Folder itself: nothing is copied, so the folder must stay where
# it is for as long as the package is registered (do not use a temporary folder). The script
# writes AppxManifest.xml and Assets\logo.png into that folder; -Unregister removes them.
# -Arch is read from TinyCopilotPlus.exe; when given, it must match the executable.
# Removing a package ends its running processes; an existing registration is removed before
# registering again, so registering and -Unregister refuse while a TinyCopilotPlus helper of
# the package runs, unless -Force is given.
param(
    [ValidateSet('x64', 'arm64')][string]$Arch,
    [string]$Folder,
    [switch]$Unregister,
    [switch]$Force
)
$ErrorActionPreference = 'Stop'
$name = 'Catswords.WelsonJS.TinyCopilotPlus'

function Get-FullPath([string]$path) {
    [IO.Path]::GetFullPath($path).TrimEnd('\')
}

function Get-RunningHelpers($package) {
    $location = Get-FullPath $package.InstallLocation
    @(Get-Process -Name TinyCopilotPlus -ErrorAction SilentlyContinue | Where-Object {
        $_.Path -and (Get-FullPath (Split-Path -Parent $_.Path)) -ieq $location
    })
}

# Removes the packages; refuses while one of their helpers runs, unless -Force.
function Remove-Packages($packages) {
    foreach ($package in $packages) {
        $running = Get-RunningHelpers $package
        if ($running.Count -gt 0 -and -not $Force) {
            throw "$($running.Count) TinyCopilotPlus process(es) of the registered package are running (process id $(($running | ForEach-Object Id) -join ', ')). Removing the package would end them: stop the launcher first, or pass -Force."
        }
    }
    foreach ($package in $packages) {
        $location = $package.InstallLocation
        $package | Remove-AppxPackage
        # The files this script wrote into the folder when it registered the package.
        if ($location -and (Test-Path -LiteralPath (Join-Path $location 'TinyCopilotPlus.exe'))) {
            Remove-Item -LiteralPath (Join-Path $location 'AppxManifest.xml') -Force -ErrorAction SilentlyContinue
            $logo = Join-Path $location 'Assets\logo.png'
            Remove-Item -LiteralPath $logo -Force -ErrorAction SilentlyContinue
            $assets = Join-Path $location 'Assets'
            if ((Test-Path -LiteralPath $assets) -and -not (Get-ChildItem -LiteralPath $assets -Force)) {
                Remove-Item -LiteralPath $assets -Force
            }
        }
    }
}

# The architecture of a PE executable, from its COFF header's Machine field.
function Get-ExecutableArch([string]$path) {
    $bytes = [IO.File]::ReadAllBytes($path)
    $peOffset = [BitConverter]::ToInt32($bytes, 0x3C)
    $machine = [BitConverter]::ToUInt16($bytes, $peOffset + 4)
    switch ($machine) {
        0x8664 { 'x64' }
        0xAA64 { 'arm64' }
        default { throw ('TinyCopilotPlus.exe has an unsupported machine type 0x{0:X4}.' -f $machine) }
    }
}

if ($Unregister) {
    $packages = @(Get-AppxPackage -Name $name)
    Remove-Packages $packages
    "removed $($packages.Count) package(s)"
    return
}

$unlock = Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock' `
    -Name AllowDevelopmentWithoutDevLicense -ErrorAction SilentlyContinue
if (-not $unlock -or $unlock.AllowDevelopmentWithoutDevLicense -ne 1) {
    throw 'Developer Mode is off; enable it in Settings > System > For developers before registering this loose test package.'
}

if (-not $Folder) {
    $platform = if ($Arch -eq 'arm64') { 'ARM64' } else { 'x64' }
    $Folder = Join-Path $PSScriptRoot "out\$platform\Release"
}
$Folder = Get-FullPath (Resolve-Path -LiteralPath $Folder).Path
$exe = Join-Path $Folder 'TinyCopilotPlus.exe'
if (-not (Test-Path -LiteralPath $exe)) {
    throw "TinyCopilotPlus.exe is not in $Folder"
}
$exeArch = Get-ExecutableArch $exe
if ($Arch -and $Arch -ne $exeArch) {
    throw "-Arch $Arch does not match TinyCopilotPlus.exe, which is $exeArch."
}
$Arch = $exeArch

# Registering the same version again does not move a package registered from another folder,
# and Windows PowerShell 5.1 refuses it even from the same folder (0x80073CFB), so remove an
# existing registration first.
$existing = @(Get-AppxPackage -Name $name)
if ($existing.Count -gt 0) {
    Remove-Packages $existing
    "removed the package registered from $($existing[0].InstallLocation)"
}

$template = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'package\AppxManifest.xml'))
$manifest = $template.Replace('$ARCH$', $Arch)
[IO.File]::WriteAllText((Join-Path $Folder 'AppxManifest.xml'), $manifest, (New-Object Text.UTF8Encoding($false)))
$assets = Join-Path $Folder 'Assets'
New-Item -ItemType Directory -Force -Path $assets | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'package\Assets\logo.png') `
    -Destination (Join-Path $assets 'logo.png') -Force

Add-AppxPackage -Register (Join-Path $Folder 'AppxManifest.xml') -ForceUpdateFromAnyVersion
$package = Get-AppxPackage -Name $name
if (-not $package) { throw 'The TinyCopilotPlus package did not register.' }
if ((Get-FullPath $package.InstallLocation) -ine $Folder) {
    throw "The TinyCopilotPlus package is registered from $($package.InstallLocation), not from $Folder."
}
"registered $($package.PackageFamilyName) ($Arch) from $Folder"
'run: welsonjs-tinycopilotplus.exe --help'
