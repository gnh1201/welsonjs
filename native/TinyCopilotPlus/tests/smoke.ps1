param(
    # The execution alias of the loose package, or TinyCopilotPlus.exe in the folder of a registered
    # identity package (-ExePath).
    [Alias('ExePath')][string]$AliasPath = (Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\welsonjs-tinycopilotplus.exe'),
    [int]$TimeoutSeconds = 180
)
$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $AliasPath)) {
    throw "TinyCopilotPlus is missing: $AliasPath"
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

function Send-Rpc([int]$Id, [string]$Method, [hashtable]$Params) {
    $request = @{ jsonrpc = '2.0'; id = $Id; method = $Method; params = $Params }
    $json = $request | ConvertTo-Json -Depth 12 -Compress
    $process.StandardInput.WriteLine($json)
    $process.StandardInput.Flush()
}

# The next stdout line as an object: a response or a notification (chat.delta).
function Read-Message([string]$Waiting) {
    $task = $process.StandardOutput.ReadLineAsync()
    if (-not $task.Wait([TimeSpan]::FromSeconds($TimeoutSeconds))) {
        throw "Timed out waiting for $Waiting."
    }
    $line = $task.GetAwaiter().GetResult()
    if ([string]::IsNullOrWhiteSpace($line)) { throw "No JSON-RPC message while waiting for $Waiting." }
    return $line | ConvertFrom-Json
}

function Get-Result($Response, [string]$Method) {
    if ($null -ne $Response.error) {
        throw "JSON-RPC $Method failed with code $($Response.error.code): $($Response.error.message)"
    }
    return $Response.result
}

function Invoke-Rpc([int]$Id, [string]$Method, [hashtable]$Params) {
    Send-Rpc $Id $Method $Params
    $response = Read-Message $Method
    if ($response.id -ne $Id) { throw "Unexpected JSON-RPC response id for $Method." }
    return Get-Result $response $Method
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

    # Streaming: chat.delta notifications precede the result, and together they are the text
    # (a delta Windows reports after the generation finished is only in the result).
    if (-not $initialized.capabilities.streaming) { throw 'The helper does not report streaming.' }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    Send-Rpc 5 'chat.generate' @{
        requestId = 'm3-stream-1'
        model = 'tinycopilotplus'
        stream = $true
        messages = @(@{ role = 'user'; content = 'Write three short sentences about the sea.' })
    }
    $streamed = [Text.StringBuilder]::new()
    $deltaCount = 0
    $firstDeltaMs = -1
    while ($true) {
        $message = Read-Message 'the streamed chat.generate'
        if ($message.method -eq 'chat.delta') {
            if ($message.params.requestId -ne 'm3-stream-1') { throw 'A delta named another request.' }
            if ($firstDeltaMs -lt 0) { $firstDeltaMs = $clock.ElapsedMilliseconds }
            $null = $streamed.Append($message.params.delta)
            $deltaCount++
            continue
        }
        if ($message.id -ne 5) { throw 'Unexpected JSON-RPC response id for the streamed chat.generate.' }
        $streamedAnswer = Get-Result $message 'chat.generate'
        break
    }
    if ($streamedAnswer.finish_reason -ne 'stop') { throw "Unexpected streamed finish reason: $($streamedAnswer.finish_reason)" }
    if ($deltaCount -lt 2) { throw "Expected incremental deltas, received $deltaCount." }
    if (-not $streamedAnswer.text.StartsWith($streamed.ToString(), [StringComparison]::Ordinal)) {
        throw 'The deltas do not match the final text.'
    }

    # Cancellation: cancel after the first delta; the cancel answer and the cancelled result
    # can arrive in either order.
    Send-Rpc 6 'chat.generate' @{
        requestId = 'm3-cancel-1'
        model = 'tinycopilotplus'
        stream = $true
        messages = @(@{ role = 'user'; content = 'Write about 300 words about the history of maps.' })
    }
    $cancelSentMs = -1
    $cancelResult = $null
    $cancelledAnswer = $null
    $clock.Restart()
    while ($null -eq $cancelResult -or $null -eq $cancelledAnswer) {
        $message = Read-Message 'the cancelled chat.generate'
        if ($message.method -eq 'chat.delta') {
            if ($cancelSentMs -lt 0) {
                Send-Rpc 7 'cancel' @{ requestId = 'm3-cancel-1' }
                $cancelSentMs = $clock.ElapsedMilliseconds
            }
            continue
        }
        if ($message.id -eq 7) { $cancelResult = Get-Result $message 'cancel' }
        elseif ($message.id -eq 6) {
            $cancelledAnswer = Get-Result $message 'chat.generate'
            $cancelledMs = $clock.ElapsedMilliseconds
            if ($cancelSentMs -lt 0) { throw 'The generation finished before its first delta, so cancel was not tested.' }
        }
        else { throw 'Unexpected JSON-RPC response id during cancellation.' }
    }
    if ($cancelResult.state -ne 'running') { throw "cancel found the request in state $($cancelResult.state)." }
    if ($cancelledAnswer.finish_reason -ne 'cancelled') { throw "Unexpected finish reason after cancel: $($cancelledAnswer.finish_reason)" }

    # Structured output (server version 0.3.0 and later): the text must parse as JSON with the
    # schema's required properties. An invalid response_format must be rejected with -32602.
    $structuredReport = @()
    if ($initialized.capabilities.structuredOutput -eq $true) {
        $clock.Restart()
        $structured = Invoke-Rpc 9 'chat.generate' @{
            requestId = 'm4-structured-1'
            model = 'tinycopilotplus'
            messages = @(@{ role = 'user'; content = 'Name one primary color and say how many letters its English name has.' })
            response_format = @{
                type = 'json_schema'
                json_schema = @{
                    name = 'color'
                    schema = @{
                        type = 'object'
                        properties = @{ color = @{ type = 'string' }; letters = @{ type = 'integer' } }
                        required = @('color', 'letters')
                    }
                }
            }
        }
        $structuredMs = $clock.ElapsedMilliseconds
        if ($structured.finish_reason -ne 'stop') { throw "Unexpected structured finish reason: $($structured.finish_reason)" }
        try { $parsed = $structured.text | ConvertFrom-Json } catch { throw 'The structured response is not valid JSON.' }
        if ($null -eq $parsed.color -or $null -eq $parsed.letters) { throw 'The structured response lacks a required property.' }
        $structuredReport += "chat.generate(json_schema)=ok ms=$structuredMs textLength=$($structured.text.Length) properties=$(($parsed.PSObject.Properties.Name | Sort-Object) -join ',')"

        Send-Rpc 10 'chat.generate' @{ requestId = 'm4-structured-2'; model = 'tinycopilotplus'
            messages = @(@{ role = 'user'; content = 'x' }); response_format = @{ type = 'xml' } }
        $rejected = Read-Message 'an invalid response_format'
        if ($rejected.id -ne 10 -or $rejected.error.code -ne -32602) { throw 'An invalid response_format was not rejected with -32602.' }
        $structuredReport += "chat.generate(invalid response_format)=rejected code=$($rejected.error.code)"
    }
    else {
        $structuredReport += 'chat.generate(json_schema)=skipped (structuredOutput is not reported)'
    }

    $null = Invoke-Rpc 8 'shutdown' @{}
    $process.StandardInput.Close()
    if (-not $process.WaitForExit([TimeSpan]::FromSeconds(10))) {
        throw 'TinyCopilotPlus did not exit after shutdown.'
    }
    if ($process.ExitCode -ne 0) { throw "TinyCopilotPlus exited with code $($process.ExitCode)." }
    "initialize=ok modelReadyState=$($model[0].readyState) modelDisplayName=$($model[0].displayName)"
    "chat.generate=ok textLength=$($answer.text.Length) finish_reason=$($answer.finish_reason)"
    "chat.generate(stream)=ok deltas=$deltaCount firstDeltaMs=$firstDeltaMs textLength=$($streamedAnswer.text.Length)"
    "cancel=ok state=$($cancelResult.state) finish_reason=$($cancelledAnswer.finish_reason) latencyMs=$($cancelledMs - $cancelSentMs)"
    $structuredReport
    "shutdown=ok exitCode=$($process.ExitCode)"
}
finally {
    if (-not $process.HasExited) {
        try { $process.Kill($true) } catch { $process.Kill() }
        $process.WaitForExit()
    }
    $process.Dispose()
}
