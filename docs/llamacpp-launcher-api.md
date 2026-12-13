# WelsonJS Launcher llama.cpp API

WelsonJS.Launcher runs one `llama-server.exe` in **router mode** and exposes a local HTTP API for it. The router loads models on demand and unloads the least recently used model when too many are loaded (model hot swap). The editor's Local AI, the LLM guard, and `lib/llamacpp.js` share this one router.

The default launcher prefix is `http://localhost:3000/`. The API starts and stops local processes, so only local callers may use it (other callers get `403`).

## Models

The router reads models from `%APPDATA%\WelsonJS` (`--models-dir`). Each folder there that contains a `.gguf` file is a model named after the folder, which is the installer component:

```
%APPDATA%\WelsonJS
 ├─ hy_mt2_1_8b_1_25bit\Hy-MT2-1.8B-1.25Bit.gguf    → model "hy_mt2_1_8b_1_25bit"
 ├─ frognano_4b_2609\frognano-4b-2609-q4_k_m.gguf   → model "frognano_4b_2609"
 ├─ bitnet_b1_58_2b_4t\ggml-model-i2_s.gguf         → model "bitnet_b1_58_2b_4t"
 ├─ qwen3guard_06b\Qwen3Guard-Gen-0.6B.Q4_K_M.gguf  → model "qwen3guard_06b" (the LLM guard)
 └─ bin\, llamacpp\, ...                            → no .gguf, not a model
```

- The router looks one level deep: a `.gguf` file in a model folder's subfolder is not found.
- A model folder should hold one model file (plus `mmproj*` files or the shards of one model); with several, the router uses one of them.
- The router reads the folder when it starts. Restart the launcher after installing a model.

**Every request that uses a model names it** (`"model": "hy_mt2_1_8b_1_25bit"`). Model names contain only letters, digits, `_`, `.`, and `-`.

## Settings (`WelsonJS.Launcher.exe.config`)

| Key | Default | Meaning |
| --- | --- | --- |
| `LlamaCppModels` | `hy_mt2_1_8b_1_25bit,frognano_4b_2609,bitnet_b1_58_2b_4t` | The models the editor offers as Local AI, comma-separated, in the order of its ribbon toggle; reported as `models` by `/llamacpp/status` |
| `LlmGuardModel` | `qwen3guard_06b` | The LLM guard's model |
| `LlamaCppModelsMax` | `3` | Models loaded at once (`--models-max`); beyond it the least recently used model is unloaded. `0` means no limit |
| `LlamaCppTranslatedModels` | `frognano_4b_2609,bitnet_b1_58_2b_4t` | Models that work best in English: their prompts are translated first (see [Chat](#chat)) |
| `LlamaCppTranslationModel` | `hy_mt2_1_8b_1_25bit` | The model that translates those prompts; empty turns the translation off |
| `LlamaCppContextSize` | `8192` | Context size of every model instance (`--ctx-size`) |
| `LlamaCppDecisionModels` | (empty) | llama.cpp decision models, comma-separated, such as a PPLX Decider Flash folder; `GET /v1/models` lists the installed ones with `"type": "systemone"` (see [Typed decisions (System One)](#typed-decisions-system-one)) |
| `LlamaCppEmbeddingModelsMax` | `1` | Embedding servers running at once (see [Embeddings](#embeddings)) |
| `LlamaCppEmbeddingContextSize` | `2048` | Context of an embedding server, which is also the longest input in tokens (up to `8192` for EmbeddingGemma 2) |

With the default of 3, the model in use, the translation model, and the LLM guard stay loaded together; switching between FrogNano and BitNet in the editor swaps them.

## Endpoints

### Status

```http
GET /llamacpp/status
```

```json
{
  "server": {"running": true, "pid": 1234, "host": "127.0.0.1", "port": 50123, "baseUrl": "http://127.0.0.1:50123",
             "modelsDirectory": "C:\\Users\\user\\AppData\\Roaming\\WelsonJS", "modelsMax": 2, "contextSize": 8192, ...},
  "models": [{"id": "hy_mt2_1_8b_1_25bit", "installed": true}, {"id": "frognano_4b_2609", "installed": true},
             {"id": "bitnet_b1_58_2b_4t", "installed": true}],
  "translationModel": "hy_mt2_1_8b_1_25bit",
  "translatedModels": ["frognano_4b_2609", "bitnet_b1_58_2b_4t"],
  "decisionModels": []
}
```

`models` lists `LlamaCppModels` with whether each model is installed. Does not start the router.

### Models

```http
GET /llamacpp/models
```

Starts the router if needed and returns its model list (`GET /models` of llama-server) without the LLM guard's model, which is not a chat model:

```json
{
  "models": [{"id": "hy_mt2_1_8b_1_25bit", "path": "...", "status": {"value": "loaded"}, ...}]
}
```

`status.value` is `unloaded`, `loading`, `loaded`, or `sleeping`; a model that failed to load is `unloaded` with `"failed": true` and its `exit_code`.

### Start and stop

```http
POST /llamacpp/start
POST /llamacpp/stop
Content-Type: application/json

{}
```

`start` starts the router and returns `{"server": {...}}`; requests start it on demand too. `stop` stops the router and every model instance.

### Load and unload

```http
POST /llamacpp/load
POST /llamacpp/unload
Content-Type: application/json

{"model": "hy_mt2_1_8b_1_25bit"}
```

`load` loads the model and waits until it can serve (up to 3 minutes); it answers `{"model": {...}, "server": {...}}`. `unload` answers `{"model": "...", "unloaded": true|false}`. A model that is not installed answers `404`.

### Chat

```http
POST /llamacpp/chat
Content-Type: application/json

{
  "model": "hy_mt2_1_8b_1_25bit",
  "messages": [{"role": "user", "content": "Translate into Korean: Good morning."}],
  "temperature": 0
}
```

An OpenAI-compatible, non-streaming chat completion. `model` is required. The launcher loads the model if needed and returns the llama-server response (status code and body) unchanged. The passed-through parameters are `temperature`, `top_p`, `top_k`, `max_tokens`, `presence_penalty`, `frequency_penalty`, `stop`, `seed`, and `chat_template_kwargs` (for example `{"enable_thinking": false}` for reasoning models).

**Prompt translation.** FrogNano and BitNet work best in English, so for the models in `LlamaCppTranslatedModels` the launcher prepares the request first:

1. The user messages are translated into English with `LlamaCppTranslationModel` (Hy-MT2), in the prompt format of its model card.
   - Fenced code blocks are not translated; only the text between them is. Inline code stays inside its sentence, and a translation that does not keep every inline code span unchanged is discarded (the text is sent as it is).
   - Text without non-ASCII characters is taken to be English already. Translations are cached.
2. The last user message gets `The user's system language is <language>.` There is no instruction about the reply language. (The editor does not add its own language note for these models.)
3. The model answers; the answer is not translated.

The system language is the optional `language` field (a language code such as `ko`; the editor sends the browser's UI language, which follows the Windows display language), or else the launcher's Windows display language. Nothing is changed when it is English. `"translate": false` skips the translation. The response then has a `welsonjs_translation` object with the translation model, the language, the number of translated messages, and the English prompt the model answered. When the translation model is not installed, the prompt is sent as it is.

The editor sends its translation actions (Translate Selection into ...) to the translation model directly when a Local AI model is chosen.

The same models are also available through the launcher's OpenAI-compatible API (`POST /v1/chat/completions`, see [openai-compatible-api.md](openai-compatible-api.md)).

### Typed decisions (System One)

```http
POST /llamacpp/systemone
Content-Type: application/json

{
  "model": "pplx_decider_flash_v1_3",
  "state": "Customer message: I was charged twice for my order last week and nobody has replied.",
  "questions": {
    "route":   {"type": "choice", "instructions": "Which team should handle this?",
                "criteria": {"billing": null, "shipping": null, "technical": null}},
    "angry":   {"type": "noul", "instructions": "Is the customer angry?"},
    "urgency": {"type": "score", "instructions": "How urgent is this?",
                "criteria": ["can wait", "this week", "today", "right now"]}
  }
}
```

Typed decisions with a llama.cpp **decision model** (for example PPLX Decider Flash), through llama-server's TypeSafe-compatible System One API, `POST /v1/systemone`. A decision model does not write an answer: it reads the `state` once and answers each question with probabilities. This is not a chat completion, and the launcher does not turn the answer into one.

- `model` is required: a model folder of the router, as for chat. The launcher loads it if needed (on demand, with the router's least-recently-used unload, like every other model).
- `state` is required: a string, an object or an array (given to the model as JSON text). It may be `null` for a model that reads images only.
- `questions` maps a question id to `{"type", "instructions", "criteria"}`:
  - `choice`: `criteria` maps each option to its description (or `null`); the answer has `choice`, `probabilities` and `confidence`.
  - `noul`: a yes or no question, `criteria` optional (`{"true": ..., "false": ...}`); the answer has `noul`, the probability of true.
  - `score`: `criteria` is 2 to 10 level descriptions, lowest first; the answer has `score` (the expected level), `legend`, `probabilities` and `confidence`.
- `files` (or its alias `images`) is optional: an array of data URLs (`data:image/...;base64,...`), for a model with image input and its `mmproj*` file in the model folder.
- Streaming is not supported. The request body can be up to 16 MB (for the images).

The body is sent to the router as it was received, so the questions keep their order, and the llama-server answer (status code and body, `{"model", "answers": {...}, "usage": {...}}`) is returned unchanged. The launcher checks the request first (`400` with `{"error": "..."}`); a model that is not installed answers `404`. llama-server answers `400` for an invalid request and `501` for a model that is not a decision model, or for images with a model that has no image input or no `mmproj*` file.

**Runtime support.** The endpoint exists only in a llama-server that has the System One runtime support and the decision model's architecture. The bundled build (`native/llamacpp`, pinned to the BitNet fork) does not have it yet; see [native/llamacpp/README.md](../native/llamacpp/README.md#system-one-api-and-decision-models). With such a build the launcher answers `501` (`not_supported_error`, "The installed llama-server has no System One API").

**Compared with CrispEmbed decisions.** CrispEmbed's typed decisions (`POST /crispembed/decide`, `POST /v1/decisions`, see [crispembed-launcher-api.md](crispembed-launcher-api.md#typed-decisions)) use an embedding model with a decision head, run in `crispembed-server`, take an optional `workflow`, and answer `kind`, `label`, `value`, `confidence`, `probabilities` and `expected_level` per question. System One uses a llama.cpp decision model in the router and answers in the TypeSafe format above. The two are not interchangeable: send each model to its own endpoint.

The same request is accepted at `POST /v1/systemone` of the OpenAI-compatible API ([openai-compatible-api.md](openai-compatible-api.md#system-one-typed-decisions)).

### Direct requests to the router

Clients may also send OpenAI-compatible requests to the router itself, at the `baseUrl` from `/llamacpp/status` (or `/llamacpp/start`), for example `POST {baseUrl}/v1/chat/completions`, or `POST {baseUrl}/v1/systemone` with a build that has the System One API. The router requires `"model"` in POST bodies and `?model=` in GET requests, and loads the model on demand. `lib/language-inference-engine.js` does this for the `llamacpp` provider.

## Embeddings

Embedding models run in the same WelsonJS llama.cpp build, but not in the router: every model instance of the router shares its options, and embedding mode cannot be mixed with chat models. Each embedding model gets a `llama-server --embedding` of its own, started on the first request that names it (at most `LlamaCppEmbeddingModelsMax`, stopping the least recently used idle one), with `--ctx-size`, `--batch-size` and `--ubatch-size` set to `LlamaCppEmbeddingContextSize`, since an input is embedded in one batch.

The models are read from `%APPDATA%\WelsonJS\llamacpp_embedding_models`, outside the router's folder:

```
%APPDATA%\WelsonJS\llamacpp_embedding_models
 └─ embeddinggemma_2\embeddinggemma-2-Q8_0.gguf   → model "embeddinggemma_2"
```

| Component | Model |
| --- | --- |
| `llamacpp\embeddinggemma_2` | [google/embeddinggemma-2](https://huggingface.co/google/embeddinggemma-2) (Apache-2.0), the text model of [ggml-org/embeddinggemma-2-GGUF](https://huggingface.co/ggml-org/embeddinggemma-2-GGUF) in Q8_0 (310 MB), pinned to a repository revision. 768 dimensions, mean pooling. It needs the build's `0004-embeddinggemma2.patch` |

```http
POST /llamacpp/embed
{"model": "embeddinggemma_2", "input": ["task: search result | query: capital of France", "title: none | text: Paris is the capital of France."]}
```

The body is the OpenAI embeddings request and the response is the OpenAI embeddings object (`data[i].embedding`); the same request is accepted at `POST /v1/embeddings`. `dimensions` keeps the first values of every vector and normalizes it again (Matryoshka truncation, which llama-server does not do); EmbeddingGemma 2 is trained for 768, 512, 256 and 128. `/llamacpp/status` reports the embedding models and servers as `embeddings`.

EmbeddingGemma 2 expects a task prompt in the text, as its model card describes: `task: search result | query: {query}` for a search query and `title: {title or none} | text: {content}` for a document, `task: classification | query: {content}`, `task: clustering | query: {content}`, `task: sentence similarity | query: {content}`, and so on. Embed queries and documents with the same dimensions.

## LLM guard

The Qwen3Guard classifier runs in the same router as the model `LlmGuardModel`, behind its own endpoint:

```http
POST /llm-guard/inspect
Content-Type: application/json

{
  "text": "data that is about to be sent to an LLM"
}
```

The response is `{"label": "safe|controversial|unsafe", "categories": [...], "raw": "..."}`; any failure is `503` with `{"error": "..."}`. `GET /llm-guard/status` reports the guard model, its file, whether it is installed, and the router state. See [llm-guard-flow.en.md](llm-guard-flow.en.md) for the policy.

## JavaScript client (`lib/llamacpp.js`)

```js
var LlamaCpp = require("lib/llamacpp");
var llama = new LlamaCpp().setModel("hy_mt2_1_8b_1_25bit");
llama.loadModel();                       // POST /llamacpp/load
var reply = llama.chat([{"role": "user", "content": "Hello"}], {"temperature": 0});
console.log(reply.choices[0].message.content);
llama.listModels();                      // GET /llamacpp/models
llama.getConfiguredModels();             // LlamaCppModels, from GET /llamacpp/status
llama.getBaseUrl();                      // the router, for direct requests with "model"
llama.embed(["task: search result | query: capital of France"], {"model": "embeddinggemma_2"});  // POST /llamacpp/embed
var decision = new LlamaCpp().setModel("pplx_decider_flash_v1_3").systemOne(      // POST /llamacpp/systemone
    "Customer message: I was charged twice.",
    {"angry": {"type": "noul", "instructions": "Is the customer angry?"}});
console.log(decision.answers.angry.noul);   // the probability of true
```

See [examples/open_llamacpp.js](../examples/open_llamacpp.js).

## Security and lifecycle

- Only local callers may use the API.
- JavaScript clients must go through this API; they must not launch `llama-server.exe` directly.
- Only the installed `%APPDATA%\WelsonJS\llamacpp\llama-server.exe` is run, with a fixed command line; arbitrary arguments and model paths are not accepted. A model is selected by name, and the name is checked before it is used.
- The router binds to `127.0.0.1` on a launcher-allocated port. Its process is run like every local server of the launcher (`LocalServerProcess`, shared with the CrispEmbed servers, see [crispembed-launcher-api.md](crispembed-launcher-api.md)): the start waits for `/health` and is retried once on a new port if the process exits while starting, the process is in the launcher's job object, and the last lines of its output appear in start errors and in `GET /localservers/status`.
- The router and its model instances are stopped when the launcher exits normally.
