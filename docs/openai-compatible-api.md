# WelsonJS Launcher OpenAI-compatible API

WelsonJS.Launcher answers OpenAI-style chat completions for its local llama.cpp models and for the web chat services that it drives in its browser, embeddings for its local embedding models, typed decisions for its local CrispEmbed decision models, and the TypeSafe-compatible System One API for its llama.cpp decision models. OpenAI clients and SDKs can use it with the base URL `http://localhost:3000/v1` (the launcher's `ResourceServerPrefix` plus `v1`).

## Access

The API runs local processes and the user's signed-in chat sessions, so only callers on this machine may use it (others get `403`):

- **Local scripts and command-line clients** (Python, PowerShell, curl): allowed without a key.
- **Other local software built on a browser engine** (Electron and similar apps, or tools that send browser headers): their requests look like requests from another site (`Sec-Fetch-Site: cross-site`), which the launcher rejects so that web pages cannot drive the API. Set an API key and configure it in the software:

  ```xml
  <!-- WelsonJS.Launcher.exe.config -->
  <add key="ResourceServerApiKey" value="oss@catswords.re.kr"/>
  ```

  The software then sends `Authorization: Bearer <key>` (the API key field of OpenAI clients). The default value, `oss@catswords.re.kr`, is an example key and is public: replace it with your own (16 characters or more). `ResourceServerApiKey` is the launcher's API key; for now only the OpenAI-compatible API (`/v1/...`) accepts it, and only from this machine. Generate one with PowerShell: `[Convert]::ToBase64String((1..24 | ForEach-Object { Get-Random -Maximum 256 }) -as [byte[]])`. Restart the launcher after changing the setting.
- **A web page on another origin** that calls the API from the browser: add its origin to `ResourceServerAllowOrigins` (comma-separated), which also answers its CORS preflight.

## Models

| Kind | Models | Answered by |
| --- | --- | --- |
| llama.cpp | The models in `LlamaCppModels` that are installed, and any other installed model folder (see [llamacpp-launcher-api.md](llamacpp-launcher-api.md)) | The launcher's llama.cpp router, with the prompt translation for `LlamaCppTranslatedModels` (FrogNano, BitNet) |
| Web chat | `copilot`, `chatgpt`, `grok`, `gemini`, `deepseek`, `perplexity`, `metaai`, `claude`, `mistral`, `qwen`, `kimi`, `zai` (from `webchat.js`) | The service's page in the launcher's browser, through the DevTools protocol |
| Windows AI | `tinycopilotplus`: the Windows AI language model of this PC (Phi Silica, or the model that replaces it). Listed when the TinyCopilotPlus package is registered and Windows supports the model on this PC; `ready_state` says whether it is ready, and `name` / `model_name` give the Windows model name when Windows reports it | The TinyCopilotPlus helper (`native/TinyCopilotPlus`), started through its execution alias and spoken to over JSON-RPC on stdin/stdout ([protocol](tinycopilotplus-protocol.md)) |
| llama.cpp embeddings | The installed llama.cpp embedding models, such as `embeddinggemma_2` (the original google/embeddinggemma-2; `"type": "embedding"`) | The model's own `llama-server --embedding` (see [llamacpp-launcher-api.md](llamacpp-launcher-api.md#embeddings)) |
| llama.cpp decision models | The installed models of `LlamaCppDecisionModels`, such as a PPLX Decider Flash GGUF (`"type": "systemone"`), for `/v1/systemone` | The launcher's llama.cpp router (llama-server's `POST /v1/systemone`) |
| CrispEmbed | The installed CrispEmbed models (see [crispembed-launcher-api.md](crispembed-launcher-api.md)): decision models such as `embeddinggemma_2_typed_decision` for `/v1/decisions`, embedding models for `/v1/embeddings` (`"type": "decision"` or `"embedding"` in `GET /v1/models`) | The model's `crispembed-server` |

`GET /v1/models` lists them:

```json
{"object": "list", "data": [
  {"id": "hy_mt2_1_8b_1_25bit", "object": "model", "created": 0, "owned_by": "llamacpp", "name": "hy_mt2_1_8b_1_25bit"},
  {"id": "chatgpt", "object": "model", "created": 0, "owned_by": "webchat", "name": "ChatGPT"}
]}
```

## Chat completions

```
POST /v1/chat/completions
{"model": "chatgpt", "messages": [{"role": "user", "content": "Hello"}]}
```

The response is an OpenAI `chat.completion` object; the answer is `choices[0].message.content`.

- **llama.cpp models:** the request is handled as `POST /llamacpp/chat`: the generation parameters (`temperature`, `top_p`, `top_k`, `max_tokens`, `presence_penalty`, `frequency_penalty`, `stop`, `seed`, `chat_template_kwargs`) and the optional `language` and `translate` fields apply, and the llama-server response is returned.
- **Web chat services:**
  - A single user message is sent as it is. A conversation is sent as one message, since a chat page receives one message per turn: system messages as notes at the top, then each message as `[role]` and its content.
  - The launcher uses an open page of the service, or opens one in an app window of its browser (`--app`: no tabs or address bar, 1000×800, like the editor's popup window), starting the browser with remote debugging when it is not running. The window may stay behind other windows, but do not minimize it while it answers: a minimized page stops rendering. Sign in to the service in that window when it asks; the launcher waits for the message box for 3 minutes.
  - Location access is granted in advance to the service's sites (`Browser.grantPermissions`), so the page does not stop at a permission prompt. The grant lasts while the browser runs and is not saved in the profile.
  - One request runs at a time per service. An answer can take up to 5 minutes (DeepSeek: 10 minutes).
  - Generation parameters do not apply, and `usage` is reported as 0.
- **`tinycopilotplus` (Windows AI):**
  - Needs a Copilot+ PC (or another PC on which Windows supports the model), the TinyCopilotPlus package, and the model already downloaded and enabled in Windows. The setup component `tinycopilotplus` installs the helper in `<app>\tinycopilotplus` and registers its signed identity package for all users (no Developer Mode); a loose development package is used instead when its alias exists, and the `TinyCopilotPlusPath` setting overrides both. The launcher never downloads or prepares the model.
  - `system` (and `developer`) messages become the model's context; `user` and `assistant` messages are sent as one role-labelled prompt. `temperature` (0–2), `top_p` (0–1) and `top_k` (0–32064) apply. `max_tokens`, `stop`, `seed` and the penalties have no Windows AI equivalent and are ignored.
  - Rejected with `400`: `tools` and function calling, `n` other than 1, `logprobs`, audio, and content parts that are not text.
  - `response_format` (`text`, `json_object`, or `json_schema` with a `schema`) is structured output through the Windows AI API; the answer's `content` is the JSON text. A response that Windows reports as not matching the schema is `500` with code `CompleteWithInvalidStructure`.
  - One request runs at a time; others wait in order. An answer can take up to 10 minutes; at the timeout the generation is cancelled in the helper and the request gets `504`. A helper older than 0.2.0 cannot be cancelled: it keeps generating after the timeout, and later requests wait until it has finished.
  - `"stream": true` is real streaming: one `chat.completion.chunk` per piece of text the model generates (the first after about 0.3 s on a Copilot+ PC), a chunk with the finish reason, then `data: [DONE]`. The response starts with the first piece, so an error before it is still an HTTP error status; an error after it (including the timeout) is sent as an event with an OpenAI error object, then `[DONE]`. A response that content moderation blocks after pieces were sent ends with `finish_reason: "content_filter"`: discard the text received. Closing the connection cancels the generation (noticed at the next piece the launcher writes; not with a helper older than 0.2.0, which finishes it).
  - Errors: `503` (`model_not_ready`) when the model is not ready or not supported, `403` when the user turned it off in Windows, `400` (`context_length_exceeded`) for a prompt longer than the model's context, `400` (`content_filter`) for a prompt blocked by content moderation. A response blocked by moderation is returned with `finish_reason: "content_filter"` and empty content. Windows content moderation is never turned off.
  - `usage` is reported as 0.
- `content` can also be an array of parts; the text parts are joined.
- Responses of the other models are not streamed. With `"stream": true` the finished answer is sent as one server-sent event chunk, a chunk with the finish reason, and `data: [DONE]`.

Errors use the OpenAI error object, `{"error": {"message", "type", "param", "code"}}`: `400` for an invalid request, `404` (`model_not_found`) for an unknown or missing model, `504` when the model does not answer in time, the `tinycopilotplus` errors above, and `503` for other failures (for example a chat page that could not be used).

## Decisions

```
POST /v1/decisions
{"model": "embeddinggemma_2_typed_decision",
 "state": {"task": "Delete old branches", "constraint_violations": 1},
 "questions": {"review": {"type": "noul", "instructions": "Does this require human review?"}}}
```

A WelsonJS extension in the style of this API (OpenAI has no decisions endpoint) for typed-decision models (`"type": "decision"` in `GET /v1/models`). `questions` maps a name to a `choice`, `score` or `noul` (yes or no) question, and `workflow` is optional. The response is `crispembed-server`'s answer, with `kind`, `label`, `value`, `confidence`, `probabilities` and `expected_level` for each question; see [crispembed-launcher-api.md](crispembed-launcher-api.md#typed-decisions).

## System One (typed decisions)

```
POST /v1/systemone
{"model": "pplx_decider_flash_v1_3",
 "state": "Customer message: I was charged twice for my order last week and nobody has replied.",
 "questions": {"route": {"type": "choice", "instructions": "Which team should handle this?",
                         "criteria": {"billing": null, "shipping": null, "technical": null}},
               "angry": {"type": "noul", "instructions": "Is the customer angry?"},
               "urgency": {"type": "score", "instructions": "How urgent is this?",
                           "criteria": ["can wait", "this week", "today", "right now"]}}}
```

The [TypeSafe](https://docs.typesafe.ai/api)-compatible System One API of llama-server, for llama.cpp decision models such as PPLX Decider Flash. `model` names a model folder of the llama.cpp router (it is loaded on demand); `state`, `questions` and the optional `files` or `images` (data URLs) are as in [llamacpp-launcher-api.md](llamacpp-launcher-api.md#typed-decisions-system-one), which the request is handled as. The response is llama-server's answer, unchanged and not a chat completion:

```json
{"model": "pplx_decider_flash_v1_3",
 "answers": {"route": {"type": "choice", "choice": "billing", "probabilities": {"billing": 0.9998, "shipping": 0.0001, "technical": 0.0001}, "confidence": 0.9997},
             "angry": {"type": "noul", "noul": 0.6328},
             "urgency": {"type": "score", "score": 2.0858, "legend": {"0": "can wait", "1": "this week", "2": "today", "3": "right now"},
                         "probabilities": {"0": 0.0023, "1": 0.116, "2": 0.6753, "3": 0.2064}, "confidence": 0.673}},
 "usage": {"input_tokens": 239, "output_tokens": 0}}
```

(Example values from the llama.cpp server documentation.)

**Model discovery.** `GET /v1/models` lists the installed models of `LlamaCppDecisionModels` with `"type": "systemone"`. Any other installed router model can also be named; a model that is not a decision model answers `501`. llama-server builds with the System One API also report `"decisions"` in `architecture.output_modalities` of the router's `GET /models` (`GET /llamacpp/models`).

**How it differs from `/v1/decisions`.** `/v1/decisions` is a WelsonJS extension for CrispEmbed decision models (`"type": "decision"`), answered by `crispembed-server` with its own answer format (`kind`, `label`, `value`, ...) and an optional `workflow`. `/v1/systemone` follows the TypeSafe API and is answered by a llama.cpp decision model in the router. A CrispEmbed model sent to `/v1/systemone` is answered with `400` and a pointer to `/v1/decisions`.

Errors use the OpenAI error object: `400` for an invalid request, `404` (`model_not_found`) for a model that is not installed, `501` (`not_supported_error`) when the model is not a decision model or when the installed llama-server has no System One API (the bundled build does not have it yet, see [native/llamacpp/README.md](../native/llamacpp/README.md#system-one-api-and-decision-models)), `504` when the model does not answer in time (10 minutes), and `503` for other failures. Streaming is not supported.

## Embeddings

```
POST /v1/embeddings
{"model": "embeddinggemma_2", "input": ["task: search result | query: capital of France", "title: none | text: Paris is the capital of France."]}
```

The model must be an installed embedding model (`"type": "embedding"` in `GET /v1/models`): a llama.cpp embedding model such as `embeddinggemma_2`, the original google/embeddinggemma-2 in the WelsonJS llama.cpp build, or a CrispEmbed embedding model. A decision model is answered with `400` (`model_not_supported`), because its encoder is fine-tuned for its decision head. The response is the OpenAI embeddings object, with `data[i].embedding`; `input` is a string or an array of strings, and `dimensions` asks for a smaller output size (for `embeddinggemma_2`: 768, 512, 256 or 128, applied by the launcher). EmbeddingGemma 2 expects its task prompts in the text; see [llamacpp-launcher-api.md](llamacpp-launcher-api.md#embeddings).

Decision and embedding bodies are passed to the model's server as they were sent (it is started on demand). Errors use the OpenAI error object, as above.

## Examples

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:3000/v1", api_key="unused")
reply = client.chat.completions.create(model="frognano_4b_2609", messages=[{"role": "user", "content": "Hello"}])
print(reply.choices[0].message.content)
```

```powershell
$body = @{ model = "claude"; messages = @(@{ role = "user"; content = "Hello" }) } | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post -Uri http://localhost:3000/v1/chat/completions -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes($body))
```

## Web chat services (`webchat.js`)

`native/WelsonJS.Augmented/WelsonJS.Launcher/webchat.js` defines the services: the page URL and hosts, the message box and send button selectors, and the scripts that put the text into the message box and read the answer. The launcher evaluates it in its own JavaScript engine (ChakraCore), and the editor loads it (`/webchat.js`) for its AI service toggle; the editor's web chat requests also use `/v1/chat/completions`. The web pages change over time; update the service entry when one does.
