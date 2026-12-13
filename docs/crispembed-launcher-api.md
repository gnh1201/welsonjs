# WelsonJS Launcher CrispEmbed API

WelsonJS.Launcher runs [CrispEmbed](https://github.com/CrispStrobe/CrispEmbed) (`crispembed-server.exe`, MIT) and exposes a local HTTP API for it. CrispEmbed runs GGUF encoder models on the CPU with ggml: text embeddings, typed decisions with a model that has a decision head, and the TypeSafe-compatible System One API with a System One model. Where llama.cpp generates text, CrispEmbed turns text into vectors and calibrated answers.

The default launcher prefix is `http://localhost:3000/`. The API starts and stops local processes, so only local callers may use it (other callers get `403`).

## Installation

Two setup components install it (custom installation):

| Component | Installs |
| --- | --- |
| `crispembed` | The WelsonJS build of CrispEmbed 0.17.20.ad01b21.1 (commit `ad01b21`) for Windows x64, ARM64 and x86 (CPU; the x64 and x86 builds require AVX2 and FMA), from the artifacts package, into `%APPDATA%\WelsonJS\crispembed\`. It is built from a pinned commit on a developer PC, published to the WelsonJS blob storage, restored by CI and signed with the other binaries ([native/crispembed](../native/crispembed/README.md)). Setup installs the build for the machine's architecture. |
| `crispembed\embeddinggemma_2_typed_decision` | [EmbeddingGemma 2 fine-tuned for typed decisions](https://huggingface.co/cstr/embeddinggemma-2-ft-typed-decision-GGUF), Q8_0 (308 MB, Apache-2.0), into `%APPDATA%\WelsonJS\crispembed_models\embeddinggemma_2_typed_decision\`. Selecting it also selects `crispembed`. |

The model download is pinned to a repository revision and checked against `data/DownloadHashes.txt`.

## Models

A model is a folder under `%APPDATA%\WelsonJS\crispembed_models` named after the installer component, holding one `.gguf` file:

```
%APPDATA%\WelsonJS
 ├─ crispembed\crispembed-server.exe, *.dll
 └─ crispembed_models
     └─ embeddinggemma_2_typed_decision\embeddinggemma-2-ft-typed-decision-q8_0.gguf
                                       → model "embeddinggemma_2_typed_decision"
```

The models are kept out of `%APPDATA%\WelsonJS` itself, where the llama.cpp router lists every folder with a `.gguf` file as one of its models. **Every request that uses a model names it**; model names contain only letters, digits, `_`, `.`, and `-`.

A model is one of three kinds:

| Kind | Models | Answers |
| --- | --- | --- |
| Decision | The models in `CrispEmbedDecisionModels` (`embeddinggemma_2_typed_decision`) | Typed decisions only: `POST /v1/decisions`, `POST /crispembed/decide` |
| System One | The models in `CrispEmbedSystemOneModels` (none by default), such as Josev-2B SystemOne | The System One API only: `POST /v1/systemone`, `POST /crispembed/systemone` |
| Embedding | Every other installed model | Embeddings only: `POST /v1/embeddings`, `POST /crispembed/embed` |

A decision model's encoder is fine-tuned together with its decision head, so its vectors are not general-purpose embeddings, and the launcher does not offer them as such (an embedding request for a decision model is answered with `400`). Embeddings come from an embedding model: for EmbeddingGemma 2 that is the original [google/embeddinggemma-2](https://huggingface.co/google/embeddinggemma-2), a separate model. CrispEmbed 0.17.20.ad01b21.1 does not load it (it supports EmbeddingGemma-300m and the decision fine-tune), so it runs in the WelsonJS llama.cpp build instead: the setup component `llamacpp\embeddinggemma_2`, model `embeddinggemma_2` (see [llamacpp-launcher-api.md](llamacpp-launcher-api.md#embeddings)). Setup installs no CrispEmbed embedding model.

## Settings (`WelsonJS.Launcher.exe.config`)

| Key | Default | Meaning |
| --- | --- | --- |
| `CrispEmbedModels` | `embeddinggemma_2_typed_decision` | Models listed first by `/crispembed/models`, comma-separated |
| `CrispEmbedDecisionModels` | `embeddinggemma_2_typed_decision` | Typed-decision models, comma-separated; every other model is an embedding model |
| `CrispEmbedSystemOneModels` | (empty) | System One models, comma-separated (a model in both lists is a System One model) |
| `CrispEmbedModelsMax` | `2` | CrispEmbed servers running at once; starting another stops the least recently used server that is not answering a request |

## Processes

`crispembed-server` serves one embedding model per process, so the launcher runs one server per model. A server starts on the first request that names its model and keeps running until the launcher exits, it is stopped, or `CrispEmbedModelsMax` makes room for another model.

Every local server of the launcher, the llama.cpp router included, is run the same way (`LocalServerProcess`): a launcher-allocated port on `127.0.0.1`, a start that waits until the server is ready and is retried once on a new port if the process exits while starting, the launcher's job object (the server ends with the launcher however it ends), and the last lines of its output kept for errors and status. `GET /localservers/status` reports all of them.

Each CrispEmbed server runs with `--offline` (no model download), `--model-root` set to the models folder, and `--image-root` set to an empty folder, so a request sent to its port cannot make it read files elsewhere. The launcher sets `CRISPEMBED_GEMMA_DECISION=1` (the typed-decision backend is opt-in) and `CRISPEMBED_GEMMA_DECISION_F32_DOT=1` (the Q8_0 model reproduces its published results with FP32 activations); neither changes other models.

A System One model's server is started with `--systemone-model` instead of `-m`, which loads the model with its own engine and enables `crispembed-server`'s `POST /systemone`. CrispEmbed's Josev-2B SystemOne engine is default-off, so the launcher also sets the gates of its packed F32 model for that server only: `CRISPEMBED_QWEN35_OCR` (its backbone is CrispEmbed's qwen35 decoder), `CRISPEMBED_JOSEV_BACKBONE`, `_HEAD`, `_COMPOSED`, `_PACKED`, `_TEXT_FRONTEND` and `_ANSWER_SERIALIZER`. The gates of the quantized files (`CRISPEMBED_JOSEV_QUANT`, `CRISPEMBED_QWEN35_QUANT`) are left off, because CrispEmbed rates those files experimental. The server may take up to 10 minutes to load the model.

## Endpoints

### Status and models

```http
GET /crispembed/status
GET /crispembed/models
```

`/crispembed/status` returns `{"server": {...}, "models": [...]}`: the executable and whether it is installed, the models folder, `modelsMax`, and `servers`, the process state of each server started so far (`running`, `pid`, `baseUrl`, `lastUsedUtc`, `activeUses`, `lastExitCode`, `recentOutput`, ...). `/crispembed/models` returns `{"models": [{"id", "kind", "configured", "installed", "running"}, ...]}`, where `kind` is `decision`, `systemone` or `embedding`.

### Start and stop

```http
POST /crispembed/start
{"model": "embeddinggemma_2_typed_decision"}

POST /crispembed/stop
{"model": "embeddinggemma_2_typed_decision"}
```

`start` waits until the model is loaded (up to 2 minutes, 10 for a System One model) and returns `{"model", "health"}`, where `health` is the server's `/health` report (`dim`, and `typed_decision: true` for a decision model). Requests start the server on demand, so `start` is only needed to load a model in advance. `stop` with `{}` stops every CrispEmbed server.

### Embeddings

```http
POST /crispembed/embed
{"model": "<an embedding model>", "input": ["first text", "second text"]}
```

The model must be an embedding model. The body is the OpenAI embeddings request (`input` is a string or an array of strings, `dimensions` is optional) and the response is the OpenAI embeddings object (`data[i].embedding`). The same request is accepted at `POST /v1/embeddings` (see [openai-compatible-api.md](openai-compatible-api.md)).

### Typed decisions

```http
POST /crispembed/decide
{
  "model": "embeddinggemma_2_typed_decision",
  "state": {"task": "Delete old branches", "constraint_violations": 1},
  "questions": {
    "review": {"type": "noul", "instructions": "Does this require human review?"}
  }
}
```

The model must be a decision model; the same request is accepted at `POST /v1/decisions`. `questions` maps a name to a question of type `choice` (a criteria mapping or list), `score` (ordered levels or numeric-key criteria) or `noul` (yes or no); `workflow` is optional. Each answer carries `kind`, `label`, `value` (a string, integer or boolean), `confidence`, `probabilities` and `expected_level`. The model's head was trained on English schemas; it is a small decision model, not a general classifier, so check it on your own cases before relying on it. See CrispEmbed's [usage and limits](https://github.com/CrispStrobe/CrispEmbed/blob/main/docs/embeddinggemma2-typed-decision.md).

### System One

```http
POST /crispembed/systemone
{
  "model": "josev2b_systemone",
  "state": "Customer message: I was charged twice for my order last week and nobody has replied.",
  "questions": {
    "route": {"type": "choice", "instructions": "Which team should handle this?",
              "criteria": {"billing": null, "shipping": null, "technical": null}},
    "angry": {"type": "noul", "instructions": "Is the customer angry?"},
    "urgency": {"type": "score", "instructions": "How urgent is this?",
                "criteria": ["can wait", "this week", "today", "right now"]}
  }
}
```

The [TypeSafe](https://docs.typesafe.ai/api)-compatible System One API, answered by `crispembed-server`'s `POST /systemone`. The model must be a System One model (`CrispEmbedSystemOneModels`); the same request is accepted at `POST /v1/systemone` (see [openai-compatible-api.md](openai-compatible-api.md#system-one)). The request has `model`, `state` (any JSON value, also `null`), `questions` and an optional `id` (a record id), and nothing else. `questions` maps a question id to a question with a `type` (`choice` with a criteria object, `score` with a list of ordered levels, or `noul`, yes or no), `instructions` and `criteria`. The answer is `crispembed-server`'s, unchanged:

```json
{"model": "josev2b_systemone",
 "answers": {"route": {"type": "choice", "choice": "billing", "confidence": 0.97, "probabilities": {"billing": 0.97, "shipping": 0.02, "technical": 0.01}},
             "angry": {"type": "noul", "noul": 0.63},
             "urgency": {"type": "score", "score": 2.08, "confidence": 0.67, "legend": {"0": "can wait", "1": "this week", "2": "today", "3": "right now"},
                         "probabilities": {"0": 0.01, "1": 0.12, "2": 0.67, "3": 0.2}}},
 "usage": {"input_tokens": 239, "output_tokens": 0}}
```

(Illustrative values, not a measured answer.)

The launcher checks the request before it starts the model's server, since a System One model takes a while to load and starting it can stop another server: an unknown member (for example `images`, `files` or `stream`), a missing `state`, no questions or more than 16, or a question without a known `type` or with another member is answered with `400`. The body must be smaller than 64 KiB, the limit of `crispembed-server`'s `/systemone`. One request is answered at a time, on the CPU; the wait is up to 15 minutes, loading the model included.

**Josev-2B SystemOne.** The System One engine of CrispEmbed 0.17.20.ad01b21.1 is the one for [mayflowergmbh/Josev-2B](https://huggingface.co/mayflowergmbh/Josev-2B) (Apache-2.0), converted to a packed GGUF in [cstr/Josev-2B-SystemOne-GGUF](https://huggingface.co/cstr/Josev-2B-SystemOne-GGUF). It reads text only (the state is cut to fit its 512 tokens), and CrispEmbed recommends its F32 file (7.66 GB); its Q8_0 and Q4_K files are experimental and are not enabled here. Setup does not install it yet: to try it, put the F32 `.gguf` in a folder under `crispembed_models` (for example `crispembed_models\josev2b_systemone\`) and add the folder name to `CrispEmbedSystemOneModels`. Other decision models of the System One API, such as PPLX Decider Flash, are not supported by CrispEmbed yet ([#612](https://github.com/gnh1201/welsonjs/issues/612)).

Embedding, decision and System One request bodies are passed to `crispembed-server` exactly as they were sent (it ignores `"model"`, which the System One answer repeats): a decision renders the state and questions in their JSON key order, which parsing and serializing the body again could change.

Errors are `{"error": "..."}`: `400` for an invalid request, `404` when the model or `crispembed-server.exe` is not installed, `504` when the server does not answer in time, and `503` for other failures (for example a server that exited while starting, with its exit code and last output). Errors from `crispembed-server` are returned with its status code.

## JavaScript client (`lib/crispembed.js`)

```js
var CrispEmbed = require("lib/crispembed");
var crisp = new CrispEmbed().setModel("embeddinggemma_2_typed_decision");

var result = crisp.decide(
    {"task": "Delete old branches", "constraint_violations": 1},
    {"review": {"type": "noul", "instructions": "Does this require human review?"}}
);                                                          // POST /crispembed/decide
console.log(JSON.stringify(result));

// With an embedding model installed:
// var vectors = crisp.embed(["first text", "second text"], {"model": "<an embedding model>"});
// console.log(crisp.cosine(vectors[0], vectors[1]));     // POST /crispembed/embed

// With a System One model installed:
// var answer = crisp.systemOne("Customer message: ...",
//     {"angry": {"type": "noul", "instructions": "Is the customer angry?"}},
//     {"model": "josev2b_systemone"});                     // POST /crispembed/systemone
// console.log(answer.answers.angry.noul);

crisp.listModels();                                         // GET /crispembed/models
crisp.stop();                                               // POST /crispembed/stop
```

## Security and lifecycle

- Only local callers may use the API. Only the embedding, decision and System One routes of `crispembed-server` are forwarded; its OCR, vision and other routes are not.
- JavaScript clients must go through this API; they must not launch `crispembed-server.exe` directly.
- Only the installed `%APPDATA%\WelsonJS\crispembed\crispembed-server.exe` is run, with a fixed command line. A model is selected by name, and the name is checked before it is used.
- `crispembed-server` has no authentication of its own. It binds to `127.0.0.1` on a launcher-allocated port, with the file paths it reads confined as described above.
- The servers are stopped when the launcher exits normally, and the job object ends them when it does not.
