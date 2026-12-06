# TinyCopilotPlus

TinyCopilotPlus is the C++/WinRT local language-model helper for issue [#570](https://github.com/gnh1201/welsonjs/issues/570). It runs as a package-identity process and uses the Windows App SDK 2.7 `Microsoft.Windows.AI.Text.LanguageModel` API. It has no network listener; the launcher will communicate with it over UTF-8 JSON-RPC 2.0 lines on standard input and output.

The helper does not call `TryUnlockFeature` or `EnsureReadyAsync`. It reports the model's ready state, and generation fails with a not-ready error when the model is unavailable. The model's display name and version come from `LanguageModel.ModelName` and `ModelVersion`, so the protocol does not assume that Phi Silica remains the active model. Prompts and responses are never written to stderr.

## Build

Build both architectures with Visual Studio MSBuild:

```powershell
msbuild native\TinyCopilotPlus\TinyCopilotPlus.sln /restore /p:Configuration=Release /p:Platform=x64
msbuild native\TinyCopilotPlus\TinyCopilotPlus.sln /p:Configuration=Release /p:Platform=ARM64
```

The project references `Microsoft.WindowsAppSDK.AI` and `Microsoft.WindowsAppSDK.Foundation` 2.7.0 and `Microsoft.Windows.CppWinRT` 2.0.250303.1. It builds self-contained output into `out\<arch>\<configuration>\`. CI stages the output at `artifacts/TinyCopilotPlus/<arch>/`; SignPath signs the exact x64 and ARM64 executable paths in `.artifact-configuration.xml`.

## Local package-identity smoke test

The Windows AI API requires package identity and the `systemAIModels` capability. For development, `package/AppxManifest.xml` declares the `welsonjs-tinycopilotplus.exe` execution alias. Register a build with `register-loose.ps1` and a `-Folder` containing `TinyCopilotPlus.exe`; loose registration requires Developer Mode, which the script does not change. The release installer will use a sparse package so end users do not need Developer Mode (deployment is a later milestone).

On a supported device with the language model already ready, run:

```powershell
.\native\TinyCopilotPlus\tests\smoke.ps1
```

The smoke script sends `initialize`, `models.list`, one non-streaming `chat.generate`, and `shutdown` through the alias. It checks that a response exists but does not print the prompt or generated text. It never starts a model download.

## Protocol

See [the JSON-RPC protocol](../../docs/tinycopilotplus-protocol.md) for the v0 message shapes, errors, and currently supported methods. Streaming, cancellation, structured output, and launcher integration are later milestones.
