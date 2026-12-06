# Register a TinyCopilotPlus build with package identity for a local M1 smoke test.
# Run as the same user that will launch the helper. Developer Mode must already be on;
# this script never changes that setting. The release installer will provide the sparse
# package registration path without Developer Mode in a later milestone.
#
#   .\register-loose.ps1 -Arch arm64 -Folder <folder containing TinyCopilotPlus.exe>
#   .\register-loose.ps1 -Unregister
param(
    [ValidateSet('x64', 'arm64')][string]$Arch = 'x64',
    [string]$Folder,
    [switch]$Unregister
)
$ErrorActionPreference = 'Stop'
$name = 'Catswords.WelsonJS.TinyCopilotPlus'

if ($Unregister) {
    $packages = @(Get-AppxPackage -Name $name)
    $packages | Remove-AppxPackage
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
$Folder = (Resolve-Path -LiteralPath $Folder).Path
if (-not (Test-Path -LiteralPath (Join-Path $Folder 'TinyCopilotPlus.exe'))) {
    throw "TinyCopilotPlus.exe is not in $Folder"
}

$template = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'package\AppxManifest.xml'))
$manifest = $template.Replace('$ARCH$', $Arch)
[IO.File]::WriteAllText((Join-Path $Folder 'AppxManifest.xml'), $manifest, [Text.UTF8Encoding]::new($false))
$assets = Join-Path $Folder 'Assets'
New-Item -ItemType Directory -Force -Path $assets | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'package\Assets\logo.png') `
    -Destination (Join-Path $assets 'logo.png') -Force

Add-AppxPackage -Register (Join-Path $Folder 'AppxManifest.xml') -ForceUpdateFromAnyVersion
$package = Get-AppxPackage -Name $name
if (-not $package) { throw 'The TinyCopilotPlus package did not register.' }
"registered $($package.PackageFamilyName) from $Folder"
'run: welsonjs-tinycopilotplus.exe <JSON-RPC input on stdin>'
