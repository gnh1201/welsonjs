# Registers the TinyCopilotPlus identity package (package with external location) for the folder
# that holds TinyCopilotPlus.exe. Started from that folder, TinyCopilotPlus.exe then has package
# identity, without an execution alias and, with a signed package, without Developer Mode.
#
#   .\register-identity.ps1 -Package <signed TinyCopilotPlus-identity.msix> -Folder <folder with TinyCopilotPlus.exe>
#   .\register-identity.ps1 -Package <msix> -Folder <folder> -AllUsers      # elevated: stage and provision for all users
#   .\register-identity.ps1 -Development -Folder <folder>                  # unsigned manifest; needs Developer Mode
#   .\register-identity.ps1 -Unregister [-AllUsers]
#
# The folder is used in place and must stay where it is. An existing registration of the package
# (identity or loose) is removed first. Removing a package ends its running processes, so the script
# refuses while a TinyCopilotPlus process runs, unless -Force.
# -Development registers package\identity\AppxManifest.xml directly (Add-AppxPackage -Register
# -ExternalLocation), from a copy under %LOCALAPPDATA%\WelsonJS\TinyCopilotPlus-identity, to test
# the identity package before it is signed.
param(
    [string]$Package,
    [string]$Folder,
    [switch]$AllUsers,
    [switch]$Development,
    [switch]$Unregister,
    [switch]$Force
)
$ErrorActionPreference = 'Stop'
$name = 'Catswords.WelsonJS.TinyCopilotPlus'

function Assert-NotRunning {
    $running = @(Get-Process -Name TinyCopilotPlus -ErrorAction SilentlyContinue)
    if ($running.Count -gt 0 -and -not $Force) {
        throw "$($running.Count) TinyCopilotPlus process(es) are running (process id $(($running | ForEach-Object Id) -join ', ')). Removing the package would end them: stop the launcher first, or pass -Force."
    }
}

function Assert-Elevated {
    $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw '-AllUsers needs an elevated PowerShell.'
    }
}

function Remove-Registrations {
    if ($AllUsers) {
        # Check for a running helper before anything is removed, so a refusal leaves both the
        # provisioning and the registration in place.
        $provisioned = @(Get-AppxProvisionedPackage -Online | Where-Object { $_.DisplayName -eq $name })
        $packages = @(Get-AppxPackage -AllUsers -Name $name)
        if ($packages.Count -gt 0) { Assert-NotRunning }
        foreach ($p in $provisioned) { Remove-AppxProvisionedPackage -Online -PackageName $p.PackageName | Out-Null }
        foreach ($p in $packages) { Remove-AppxPackage -Package $p.PackageFullName -AllUsers }
        return $packages.Count + $provisioned.Count
    }
    $packages = @(Get-AppxPackage -Name $name)
    if ($packages.Count -gt 0) { Assert-NotRunning }
    $packages | Remove-AppxPackage
    return $packages.Count
}

if ($AllUsers) { Assert-Elevated }

if ($Unregister) {
    $count = Remove-Registrations
    "removed $count registration(s)"
    return
}

if (-not $Folder) { throw 'Give -Folder, the folder that holds TinyCopilotPlus.exe.' }
$Folder = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $Folder).Path).TrimEnd('\')
if (-not (Test-Path -LiteralPath (Join-Path $Folder 'TinyCopilotPlus.exe'))) { throw "TinyCopilotPlus.exe is not in $Folder" }

if ($Development) {
    if ($Package) { throw '-Development registers the manifest of this folder; do not give -Package.' }
    if ($AllUsers) { throw '-Development registers for the current user only.' }
    $unlock = Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock' `
        -Name AllowDevelopmentWithoutDevLicense -ErrorAction SilentlyContinue
    if (-not $unlock -or $unlock.AllowDevelopmentWithoutDevLicense -ne 1) {
        throw 'Developer Mode is off; -Development needs it (a signed package does not).'
    }
} else {
    if (-not $Package) { throw 'Give -Package, the signed TinyCopilotPlus-identity.msix, or -Development.' }
    $Package = (Resolve-Path -LiteralPath $Package).Path
    $signature = Get-AuthenticodeSignature -LiteralPath $Package
    if ($signature.Status -ne 'Valid') {
        throw "$Package is not validly signed ($($signature.Status)). Windows registers an unsigned identity package only with -Development."
    }
}

$removed = Remove-Registrations
if ($removed -gt 0) { "removed $removed existing registration(s)" }

if ($Development) {
    $manifestFolder = Join-Path $env:LOCALAPPDATA 'WelsonJS\TinyCopilotPlus-identity'
    New-Item -ItemType Directory -Force -Path (Join-Path $manifestFolder 'Assets') | Out-Null
    $template = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'package\identity\AppxManifest.xml'))
    [IO.File]::WriteAllText((Join-Path $manifestFolder 'AppxManifest.xml'), $template.Replace('$VERSION$', '0.0.1.0'),
        (New-Object Text.UTF8Encoding($false)))
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'package\Assets\logo.png') -Destination (Join-Path $manifestFolder 'Assets\logo.png') -Force
    Add-AppxPackage -Register (Join-Path $manifestFolder 'AppxManifest.xml') -ExternalLocation $Folder
} elseif ($AllUsers) {
    Add-AppxPackage -Stage $Package -ExternalLocation $Folder
    Add-AppxProvisionedPackage -Online -PackagePath $Package -SkipLicense | Out-Null
} else {
    Add-AppxPackage -Path $Package -ExternalLocation $Folder
}

$registered = if ($AllUsers) { Get-AppxPackage -AllUsers -Name $name } else { Get-AppxPackage -Name $name }
if (-not $registered) { throw 'The TinyCopilotPlus identity package did not register.' }
"registered $(@($registered)[0].PackageFullName) for $Folder"
"run: `"$Folder\TinyCopilotPlus.exe`" --list-models"
