# Packs the TinyCopilotPlus identity package (package with external location) with MakeAppx.
# The package holds only AppxManifest.xml and Assets\logo.png; TinyCopilotPlus.exe stays in the
# folder it is registered with (register-identity.ps1). The output is unsigned: CI signs it through
# SignPath (<msix-file> in .artifact-configuration.xml), and Windows registers it without Developer
# Mode only when it is signed with a trusted certificate.
#
#   .\pack-identity.ps1 -Version 0.2.7.2703 -OutFile <path>\TinyCopilotPlus-identity.msix
#
# -Version also accepts a WelsonJS build version such as 0.2.7.build2703 (non-digits are dropped).
param(
    [Parameter(Mandatory = $true)][string]$Version,
    [Parameter(Mandatory = $true)][string]$OutFile
)
$ErrorActionPreference = 'Stop'

$normalized = ($Version -replace '[^0-9.]', '') -replace '\.{2,}', '.'
if ($normalized -notmatch '^\d+\.\d+\.\d+\.\d+$' -or ($normalized.Split('.') | Where-Object { [int64]$_ -gt 65535 })) {
    throw "Version '$Version' does not give a package version of four numbers from 0 to 65535."
}

# MakeAppx of the newest Windows SDK, for the machine's architecture.
$hostArch = switch ($env:PROCESSOR_ARCHITECTURE) { 'AMD64' { 'x64' } 'ARM64' { 'arm64' } default { 'x86' } }
$kits = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
$makeAppx = Get-ChildItem -LiteralPath $kits -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^10\.' } | Sort-Object { [version]$_.Name } -Descending |
    ForEach-Object { Join-Path $_.FullName "$hostArch\makeappx.exe" } |
    Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $makeAppx) { throw "makeappx.exe was not found under $kits; install the Windows SDK." }

$staging = Join-Path ([IO.Path]::GetTempPath()) ("TinyCopilotPlus-identity-" + [guid]::NewGuid().ToString('N'))
try {
    New-Item -ItemType Directory -Force -Path (Join-Path $staging 'Assets') | Out-Null
    $template = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'package\identity\AppxManifest.xml'))
    [IO.File]::WriteAllText((Join-Path $staging 'AppxManifest.xml'), $template.Replace('$VERSION$', $normalized),
        (New-Object Text.UTF8Encoding($false)))
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'package\Assets\logo.png') -Destination (Join-Path $staging 'Assets\logo.png')

    # Relative to the PowerShell location: [IO.Path]::GetFullPath uses the working directory of the
    # process, which is C:\Windows\system32 in an AppVeyor "ps:" step.
    $OutFile = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutFile)
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $OutFile) | Out-Null
    # /nv: TinyCopilotPlus.exe, which the manifest names, is in the external location, not in the package.
    $output = & $makeAppx pack /o /d $staging /nv /p $OutFile 2>&1
    if ($LASTEXITCODE -ne 0) { throw "makeappx failed with exit code ${LASTEXITCODE}:`n$($output -join "`n")" }
    "packed $OutFile (version $normalized)"
}
finally {
    Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue
}
