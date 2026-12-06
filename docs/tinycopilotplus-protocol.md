# TinyCopilotPlus JSON-RPC protocol

This document specifies protocol version `0` between WelsonJS.Launcher and the `TinyCopilotPlus.exe` local helper. It is a private, versioned protocol; both ends are maintained in this repository.

## Transport and privacy

- Start the helper with package identity, with no command-line arguments: by the app execution alias of a loose (development) package, or directly from the folder its identity package (package with external location) is registered with, such as `<app>\tinycopilotplus` of the setup component `tinycopilotplus`. Arguments select the standalone command-line mode described in `native/TinyCopilotPlus/README.md`, which does not speak this protocol.
- Send one UTF-8 JSON object per line to stdin. Each request ends with `\n`.
- Read one UTF-8 JSON-RPC message per line from stdout: responses, and `chat.delta` notifications of streamed requests. Stdout contains protocol JSON only.
- Diagnostics go to stderr. The helper does not log prompts or generated responses.
- The helper opens no network listener. The launcher owns HTTP authentication, local-only access, model routing, and OpenAI response translation.
- One worker runs `initialize`, `models.list`, `chat.generate` and `shutdown` one at a time, in input order; later requests wait in a queue. `cancel` is answered at once by the thread that reads stdin, so it reaches a generation that is running.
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
  "server":{"name":"TinyCopilotPlus","version":"0.3.0"},
  "capabilities":{
    "models":[
      {"id":"tinycopilotplus","displayName":"<Windows model name>","modelVersion":"<Windows model version>","readyState":"Ready","supported":true}
    ],
    "streaming":true,
    "structuredOutput":true,
    "cancel":true
  }
}
```

`streaming` and `cancel` are `true` from server version 0.2.0. A client sends `stream: true` and `cancel` only when they are reported (server version 0.1.0 reported both as `false`). `structuredOutput` is `true` from server version 0.3.0; a client sends `response_format` only when it is reported.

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

The response text is only returned on stdout as JSON-RPC data and is never logged.

`finish_reason` is one of:

- `stop`: the response is complete.
- `content_filter`: Windows content moderation blocked the response; `text` is empty. In a streamed request, deltas may already have been sent; they are withdrawn by this result and must not be shown as the answer.
- `cancelled`: the request was cancelled (`cancel`, `shutdown` or closed stdin); `text` holds what was generated until then (empty when it was cancelled while queued).

#### Streaming

With `stream: true`, the helper sends a `chat.delta` notification for each piece of text that Windows reports, in order, before the result:

```json
{"jsonrpc":"2.0","method":"chat.delta","params":{"requestId":"client-request-1","delta":"<new text>"}}
```

`delta` is only the new text (the progress string of `GenerateResponseAsync`, which measured on a Copilot+ PC as a delta: first delta after about 0.3 s, then token by token). Every delta is sent; none are dropped by polling. The result still carries the whole `text`. A delta that Windows reports after the generation finished is not sent, so a client should send any remainder of `text` beyond the deltas it received when `finish_reason` is `stop`.

#### Structured output

`response_format` takes OpenAI's shape:

- absent or `{"type":"text"}`: plain text;
- `{"type":"json_object"}`: any JSON object (the schema `{"type":"object"}`);
- `{"type":"json_schema","json_schema":{"name":"...","schema":{...},"strict":true}}`: a JSON object that matches `schema` (`name` and `strict` are accepted and not used).

The helper calls `GenerateStructuredJsonResponseAsync(prompt, schema, options)` and returns the JSON text in `text`, with streaming (`chat.delta`) and `cancel` as for plain text. That API takes no context, so a system message is placed at the start of the prompt (`System:\n...`). A response that Windows reports as not matching the schema (`CompleteWithInvalidStructure`) is error `-32041`; another `response_format` is `-32602`.

Unsupported OpenAI parameters, including tools, `n > 1`, images, audio and logprobs, return `-32602` instead of being ignored. `temperature` (0–2) and `top_p` (0–1) map to `LanguageModelOptions`; `top_k` accepts an integer from 0 to 32064.

### `cancel`

Parameters: `{"requestId":"client-request-1"}`.

Cancels the `chat.generate` with that `requestId`: a running generation is cancelled through the Windows operation's `Cancel()`; a queued one is answered without generating. Either way, that `chat.generate` then returns its result with `finish_reason: "cancelled"`. The `cancel` response comes at once and may arrive before or after that result:

```json
{"requestId":"client-request-1","state":"running","cancelled":true}
```

`state` is `running`, `queued`, or `notFound` (finished already or unknown; `cancelled` is then `false`). It is not an error to cancel a request that has finished.

### `shutdown`

No parameters. Cancels the running and queued requests (they return `finish_reason: "cancelled"`), returns an empty object, and exits. Requests after `shutdown` are not read. Closing stdin also cancels the requests and ends the helper, without a response.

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
| `-32020` | Streaming is not supported (server version 0.1.0 only) | 400 |
| `-32040` | Prompt blocked by content moderation | 400 with `content_filter` |
| `-32041` | Structured response does not match the JSON schema (`CompleteWithInvalidStructure`, server version 0.3.0) | 500 |
| `-32000` | Windows AI operation or generation failed | 500 |

Moderation remains enabled by the Windows AI API. A blocked response is returned with `finish_reason: "content_filter"`; a blocked prompt is an error. The helper does not weaken or bypass moderation.

## Later protocol additions

Later milestones add explicit `model.prepare` (with `model.progress` notifications). They will be negotiated through `capabilities` and must keep each stdout line a complete JSON-RPC object.
