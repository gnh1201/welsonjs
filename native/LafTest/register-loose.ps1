# Registers a LafTest build as a loose package with the identity of the Phi Silica LAF request
# (Catswords.WelsonJS.LocalAI_wbnnev551gwxy), so that TryUnlockFeature and the Language Model APIs
# see that package identity. Run it as the user who will run LafTest (no elevation needed), with
# Developer Mode already on; the script does not change Developer Mode. -Unregister removes the package.
#
#   .\register-loose.ps1 -Arch x64                       # native\LafTest\out\x64\Release
#   .\register-loose.ps1 -Arch x64 -Sdk2                 # native\LafTest\out\sdk2\x64\Release (Windows App SDK 2.7)
#   .\register-loose.ps1 -Arch arm64 -Folder <folder>    # a folder with LafTest.exe (e.g. the CI artifact)
#   welsonjs-laftest.exe --token-env
#   .\register-loose.ps1 -Unregister
param(
    [ValidateSet('x64', 'arm64')][string]$Arch = 'x64',
    [string]$Configuration = 'Release',
    [string]$Folder,
    [switch]$Sdk2,
    [switch]$Unregister
)
$ErrorActionPreference = 'Stop'
$name = 'Catswords.WelsonJS.LocalAI'

if ($Unregister) {
    $packages = @(Get-AppxPackage -Name $name)
    $packages | Remove-AppxPackage
    "removed $($packages.Count) package(s)"
    return
}

$unlock = Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock' -Name AllowDevelopmentWithoutDevLicense -ErrorAction SilentlyContinue
if (-not $unlock -or $unlock.AllowDevelopmentWithoutDevLicense -ne 1) {
    throw 'Developer Mode is off; turn it on (Settings > System > For developers) to register an unsigned loose package, and off again afterwards.'
}

if (-not $Folder) {
    $platform = if ($Arch -eq 'arm64') { 'ARM64' } else { 'x64' }
    $sub = if ($Sdk2) { "sdk2\$platform" } else { $platform }
    $Folder = Join-Path $PSScriptRoot "out\$sub\$Configuration"
}
$Folder = (Resolve-Path $Folder).Path
if (-not (Test-Path (Join-Path $Folder 'LafTest.exe'))) { throw "LafTest.exe is not in $Folder" }

$template = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'package\AppxManifest.xml'))
[IO.File]::WriteAllText((Join-Path $Folder 'AppxManifest.xml'), $template.Replace('$ARCH$', $Arch), (New-Object Text.UTF8Encoding($false)))
New-Item -ItemType Directory -Force (Join-Path $Folder 'Assets') | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'package\Assets\logo.png') (Join-Path $Folder 'Assets\logo.png') -Force

Add-AppxPackage -Register (Join-Path $Folder 'AppxManifest.xml') -ForceUpdateFromAnyVersion
$package = Get-AppxPackage -Name $name
"registered $($package.PackageFamilyName) from $Folder"
if ($package.PackageFamilyName -ne 'Catswords.WelsonJS.LocalAI_wbnnev551gwxy') {
    Write-Warning 'The Package Family Name differs from the LAF request; the token will not match.'
}
'run: welsonjs-laftest.exe --token-env   (with WELSONJS_LAF_TOKEN set), or --no-token'
