param(
    [string]$AliasPath = (Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\welsonjs-tinycopilotplus.exe'),
    [int]$TimeoutSeconds = 180
)
$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $AliasPath)) {
    throw "TinyCopilotPlus execution alias is missing: $AliasPath"
}

$start = [Diagnostics.ProcessStartInfo]::new()
$start.FileName = $AliasPath
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardInput = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$start.StandardInputEncoding = [Text.UTF8Encoding]::new($false)
$start.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
$start.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)

$process = [Diagnostics.Process]::new()
$process.StartInfo = $start
if (-not $process.Start()) { throw 'TinyCopilotPlus did not start.' }
$stderr = $process.StandardError.ReadToEndAsync()

function Invoke-Rpc([int]$Id, [string]$Method, [hashtable]$Params) {
    $request = @{ jsonrpc = '2.0'; id = $Id; method = $Method; params = $Params }
    $json = $request | ConvertTo-Json -Depth 12 -Compress
    $process.StandardInput.WriteLine($json)
    $process.StandardInput.Flush()
    $task = $process.StandardOutput.ReadLineAsync()
    if (-not $task.Wait([TimeSpan]::FromSeconds($TimeoutSeconds))) {
        throw "Timed out waiting for JSON-RPC method $Method."
    }
    $line = $task.GetAwaiter().GetResult()
    if ([string]::IsNullOrWhiteSpace($line)) { throw "No JSON-RPC response for $Method." }
    $response = $line | ConvertFrom-Json
    if ($response.id -ne $Id) { throw "Unexpected JSON-RPC response id for $Method." }
    if ($null -ne $response.error) {
        throw "JSON-RPC $Method failed with code $($response.error.code): $($response.error.message)"
    }
    return $response.result
}

try {
    $initialized = Invoke-Rpc 1 'initialize' @{ protocolVersion = '0' }
    if ($initialized.protocolVersion -ne '0') { throw 'Protocol negotiation failed.' }
    if ($initialized.server.name -ne 'TinyCopilotPlus') { throw 'Unexpected server identity.' }
    $models = Invoke-Rpc 2 'models.list' @{}
    $model = @($models.models | Where-Object id -eq 'tinycopilotplus' | Select-Object -First 1)
    if ($model.Count -ne 1) { throw 'The backend model was not listed.' }
    if ($model[0].readyState -ne 'Ready') {
        throw "The on-device model is not ready ($($model[0].readyState)); no download was requested."
    }
    $answer = Invoke-Rpc 3 'chat.generate' @{
        requestId = 'm1-smoke-1'
        model = 'tinycopilotplus'
        stream = $false
        messages = @(@{ role = 'user'; content = 'Reply with one short greeting.' })
    }
    if ([string]::IsNullOrWhiteSpace($answer.text)) { throw 'Generation returned no text.' }
    if ($answer.finish_reason -ne 'stop') { throw "Unexpected finish reason: $($answer.finish_reason)" }
    $null = Invoke-Rpc 4 'shutdown' @{}
    $process.StandardInput.Close()
    if (-not $process.WaitForExit([TimeSpan]::FromSeconds(10))) {
        throw 'TinyCopilotPlus did not exit after shutdown.'
    }
    if ($process.ExitCode -ne 0) { throw "TinyCopilotPlus exited with code $($process.ExitCode)." }
    "initialize=ok modelReadyState=$($model[0].readyState) modelDisplayName=$($model[0].displayName)"
    "chat.generate=ok textLength=$($answer.text.Length) finish_reason=$($answer.finish_reason)"
    "shutdown=ok exitCode=$($process.ExitCode)"
}
finally {
    if (-not $process.HasExited) {
        try { $process.Kill($true) } catch { $process.Kill() }
        $process.WaitForExit()
    }
    $process.Dispose()
}
