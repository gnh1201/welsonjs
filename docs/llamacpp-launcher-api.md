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
| `LlamaCppNpu` | `auto` | `auto` runs `LlamaCppNpuModels` on the NPU when there is one (see [NPU](#npu)); `off`, or any other value, keeps every model on the CPU. An empty value is the default, as for every setting |
| `LlamaCppNpuModels` | `frognano_4b_2609` | The models run on the NPU, comma-separated |
| `LlamaCppEmbeddingModelsMax` | `1` | Embedding servers running at once (see [Embeddings](#embeddings)) |
| `LlamaCppEmbeddingContextSize` | `2048` | Context of an embedding server, which is also the longest input in tokens (up to `8192` for EmbeddingGemma 2) |

With the default of 3, the model in use, the translation model, and the LLM guard stay loaded together; switching between FrogNano and BitNet in the editor swaps them.

### NPU

When the router starts, the launcher asks the installed `llama-server.exe` for its devices (`--list-devices`, once per launcher run). If it lists an NPU (`HTP0`, a Hexagon NPU of a Snapdragon PC), the router starts with a preset (`--models-preset`, the file `%TEMP%\WelsonJS.Launcher\llamacpp-npu.ini`):

```ini
version = 1

[*]
device = none

[frognano_4b_2609]
device = HTP0
n-gpu-layers = 999
```

- Only the installed models of `LlamaCppNpuModels` run on the NPU; every other model stays on the CPU (`device = none`), since llama-server would otherwise offload every model to the NPU, a GPU-type device. With `LlamaCppNpu` set to `off`, or when the devices cannot be listed, the router starts with `--device none` and every model stays on the CPU (`off` does not ask for the devices).
- FrogNano (Q4_K_M) is the default: on a Snapdragon X Elite, Analyze Tactics took 29 s on the NPU and 106 s on the CPU. The NPU has no kernels for STQ1_0 and I2_S, so Hy-MT2 1.25-bit and BitNet run 3 to 4 times slower there. The NPU's answers can differ from the CPU's.
- A model that fails to load on the NPU (its process or the router exits, or the load timeout passes; not an HTTP error of the router) is loaded again on the CPU for the rest of the launcher run. The router reads the preset when it starts, so this restarts the router, which ends the other loaded models and the requests they are answering; models that were loading are loaded again on the new router. Only loading through the launcher (`/llamacpp/load`, `/llamacpp/chat`) does this, not a direct request to the router.
- The NPU libraries (`libggml-htp-v*.so`, which run on the NPU, and their catalog `libggml-htp.cat`) must be in a folder whose path is ASCII without spaces, or has such an 8.3 short name; the profile folder of a non-ASCII user name (for example a Korean one) often has none, and then the NPU does not open (`0x80000406`). In that case the launcher copies them to `%ProgramData%\WelsonJS-llamacpp-htp-<user SID>`, a folder that only the current user and SYSTEM can access (it is not used when someone else owns it), and points `GGML_HEXAGON_LIBHTP_DIR` there.
- The published WelsonJS llama.cpp builds have no NPU backend, so they list no NPU and nothing changes. An NPU needs a llama.cpp build with the `ggml-hexagon` backend, and its NPU libraries must be signed so that Windows loads them (a self-signed build needs test-signing mode).
- `/llamacpp/status` reports the state as `server.npu`: `enabled`, `detected`, `device` (null when there is none), `error`, `models`, `startedModels` (the models the router started on the NPU) and `failedModels`.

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
  "translatedModels": ["frognano_4b_2609", "bitnet_b1_58_2b_4t"]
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

`load` loads the model and waits until it can serve (3 minutes for each try; a load is tried again when a model fails on the NPU and the router restarts, so the request can take up to 12 minutes); it answers `{"model": {...}, "server": {...}}`. `unload` answers `{"model": "...", "unloaded": true|false}`. A model that is not installed answers `404`.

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

### Direct requests to the router

Clients may also send OpenAI-compatible requests to the router itself, at the `baseUrl` from `/llamacpp/status` (or `/llamacpp/start`), for example `POST {baseUrl}/v1/chat/completions`. The router requires `"model"` in POST bodies and `?model=` in GET requests, and loads the model on demand. `lib/language-inference-engine.js` does this for the `llamacpp` provider, after `POST /llamacpp/load`. Load the model that way first, and read `baseUrl` again before each request: the router gets another port when it restarts.

## Embeddings

Embedding models run in the same WelsonJS llama.cpp build, but not in the router: every model instance of the router shares its options, and embedding mode cannot be mixed with chat models. Each embedding model gets a `llama-server --embedding` of its own, started on the first request that names it (at most `LlamaCppEmbeddingModelsMax`, stopping the least recently used idle one), with `--ctx-size`, `--batch-size` and `--ubatch-size` set to `LlamaCppEmbeddingContextSize`, since an input is embedded in one batch.

The models are read from `%APPDATA%\WelsonJS\llamacpp_embedding_models`, outside the router's folder:

```
%APPDATA%\WelsonJS\llamacpp_embedding_models
 └─ embeddinggemma_2\embeddinggemma-2-Q8_0.gguf   → model "embeddinggemma_2"
```

| Component | Model |
| --- | --- |
| `llamacpp\embeddinggemma_2` | [google/embeddinggemma-2](https://huggingface.co/google/embeddinggemma-2) (Apache-2.0), the text model of [ggml-org/embeddinggemma-2-GGUF](https://huggingface.co/ggml-org/embeddinggemma-2-GGUF) in Q8_0 (310 MB), pinned to a repository revision. 768 dimensions, mean pooling. Upstream llama.cpp supports it (`gemma-embedding2`); the earlier fork-based builds needed a backport patch. |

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
```

See [examples/open_llamacpp.js](../examples/open_llamacpp.js).

## Security and lifecycle

- Only local callers may use the API.
- JavaScript clients must go through this API; they must not launch `llama-server.exe` directly.
- Only the installed `%APPDATA%\WelsonJS\llamacpp\llama-server.exe` is run, with a fixed command line; arbitrary arguments and model paths are not accepted. A model is selected by name, and the name is checked before it is used.
- The router binds to `127.0.0.1` on a launcher-allocated port. Its process is run like every local server of the launcher (`LocalServerProcess`, shared with the CrispEmbed servers, see [crispembed-launcher-api.md](crispembed-launcher-api.md)): the start waits for `/health` and is retried once on a new port if the process exits while starting, the process is in the launcher's job object, and the last lines of its output appear in start errors and in `GET /localservers/status`.
- The router and its model instances are stopped when the launcher exits normally.
