# TinyCopilotPlus JSON-RPC protocol

This document specifies protocol version `0` between WelsonJS.Launcher and the `TinyCopilotPlus.exe` local helper. It is a private, versioned protocol; both ends are maintained in this repository.

## Transport and privacy

- Start the helper by its registered app execution alias so Windows supplies package identity, with no command-line arguments. Arguments select the standalone command-line mode described in `native/TinyCopilotPlus/README.md`, which does not speak this protocol.
- Send one UTF-8 JSON object per line to stdin. Each request ends with `\n`.
- Read one UTF-8 JSON-RPC response per line from stdout. Stdout contains protocol JSON only.
- Diagnostics go to stderr. The helper does not log prompts or generated responses.
- The helper opens no network listener. The launcher owns HTTP authentication, local-only access, model routing, and OpenAI response translation.
- The request loop handles one operation at a time, in input order.
- The helper never calls `TryUnlockFeature` or `EnsureReadyAsync`. `models.list` reports readiness. A future explicit `model.prepare` request may ask Windows to prepare a model after user consent.

## JSON-RPC envelope

Requests use JSON-RPC 2.0 with an object-valued `params`:

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"0"}}
```

Responses preserve the request `id` and contain exactly one of `result` or `error`. Notifications omit `id` and do not receive a response. The server accepts string, number, or null request IDs.

## Methods

### `initialize`

Parameters:

```json
{"protocolVersion":"0"}
```

Result:

```json
{
  "protocolVersion":"0",
  "server":{"name":"TinyCopilotPlus","version":"0.1.0"},
  "capabilities":{
    "models":[
      {"id":"tinycopilotplus","displayName":"<Windows model name>","modelVersion":"<Windows model version>","readyState":"Ready","supported":true}
    ],
    "streaming":false,
    "structuredOutput":false,
    "cancel":false
  }
}
```

`displayName` and `modelVersion` are returned only when Windows reports the model ready. The stable backend ID is `tinycopilotplus`; the active Windows model name is obtained from the API and may change independently.

An unsupported protocol version returns JSON-RPC error `-32002`.

### `models.list`

No parameters. Returns `{ "models": [...] }`. Each item has the stable `id`, a `readyState` (`Ready`, `NotReady`, `NotSupportedOnCurrentSystem`, or `DisabledByUser`), and `supported`. When ready, it also contains the Windows-provided `displayName` and `modelVersion`.

### `chat.generate`

Parameters:

```json
{
  "requestId":"client-request-1",
  "model":"tinycopilotplus",
  "messages":[
    {"role":"system","content":"Answer clearly."},
    {"role":"user","content":"Summarize this text."}
  ],
  "stream":false,
  "temperature":0.2,
  "top_p":0.9,
  "top_k":40
}
```

`requestId`, `model`, and a non-empty `messages` array are required. Message content is plain text. `system` messages become the Windows language-model context; `user` and `assistant` messages are flattened into a role-labelled prompt. At least one `user` message is required. The helper checks the usable context length before generation.

The result is:

```json
{"requestId":"client-request-1","model":"tinycopilotplus","text":"<generated text>","finish_reason":"stop"}
```

The response text is only returned on stdout as JSON-RPC data and is never logged. This milestone supports non-streaming generation. A request with `stream: true` returns `-32020` until the streaming milestone is implemented.

Unsupported OpenAI parameters, including tools, `n > 1`, images, audio, logprobs, and `response_format`, return `-32602` instead of being ignored. `temperature` (0–2) and `top_p` (0–1) map to `LanguageModelOptions`; `top_k` accepts an integer from 0 to 32064.

### `shutdown`

No parameters. Returns an empty object and exits after writing the response. Closing stdin also ends the helper.

## Errors

JSON-RPC errors use `{ "code": number, "message": string, "data"?: object }`.

| Code | Meaning | HTTP mapping for launcher |
| --- | --- | --- |
| `-32600` | Invalid JSON-RPC request | 400 |
| `-32601` | Unknown method | 404 |
| `-32602` | Invalid or unsupported parameters | 400 |
| `-32700` | Invalid JSON | 400 |
| `-32001` | `initialize` has not completed | 503 |
| `-32002` | Unsupported protocol version | 400 |
| `-32004` | Prompt exceeds usable context | 400 |
| `-32010` | Model is not ready, unsupported, or disabled | 503 (403 when disabled by user) |
| `-32020` | Streaming is not implemented in this milestone | 400 |
| `-32040` | Prompt blocked by content moderation | 400 with `content_filter` |
| `-32000` | Windows AI operation or generation failed | 500 |

Moderation remains enabled by the Windows AI API. A blocked response is returned with `finish_reason: "content_filter"`; a blocked prompt is an error. The helper does not weaken or bypass moderation.

## Later protocol additions

Later milestones add explicit `model.prepare`, `chat.delta` notifications and cancellation. They will be negotiated through `capabilities` and must keep each stdout line a complete JSON-RPC object.
