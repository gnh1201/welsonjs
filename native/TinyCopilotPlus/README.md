# TinyCopilotPlus

TinyCopilotPlus is the C++/WinRT local language-model helper for issue [#570](https://github.com/gnh1201/welsonjs/issues/570). It runs as a package-identity process and uses the Windows App SDK 2.7 `Microsoft.Windows.AI.Text.LanguageModel` API. It has no network listener; the launcher (`TinyCopilotPlusBackend`) communicates with it over UTF-8 JSON-RPC 2.0 lines on standard input and output and serves it as the model `tinycopilotplus` of its OpenAI-compatible API (see `docs/openai-compatible-api.md`).

The helper does not call `TryUnlockFeature` or `EnsureReadyAsync`. It reports the model's ready state, and generation fails with a not-ready error when the model is unavailable. The model's display name and version come from `LanguageModel.ModelName` and `ModelVersion`, so the protocol does not assume that Phi Silica remains the active model. Prompts and responses are never written to stderr.

## Build

Build both architectures with Visual Studio MSBuild:

```powershell
msbuild native\TinyCopilotPlus\TinyCopilotPlus.sln /restore /p:Configuration=Release /p:Platform=x64
msbuild native\TinyCopilotPlus\TinyCopilotPlus.sln /p:Configuration=Release /p:Platform=ARM64
```

The project references `Microsoft.WindowsAppSDK.AI` and `Microsoft.WindowsAppSDK.Foundation` 2.7.0 and `Microsoft.Windows.CppWinRT` 2.0.250303.1. It builds self-contained output into `out\<arch>\<configuration>\`. CI stages the output at `artifacts/TinyCopilotPlus/<arch>/`; SignPath signs the exact x64 and ARM64 executable paths in `.artifact-configuration.xml`.

## Registration (package identity)

The Windows AI API requires package identity and the `systemAIModels` capability, so `TinyCopilotPlus.exe` started directly from its folder cannot generate: it exits with code 2 and asks to be started through its execution alias. For development and testing, register a build as a loose package with `register-loose.ps1`; `package/AppxManifest.xml` declares the package `Catswords.WelsonJS.TinyCopilotPlus` and the alias `welsonjs-tinycopilotplus.exe`. The release installer will use a sparse package so end users do not need Developer Mode (deployment is a later milestone).

The script, the manifest and the logo are also in CI's signed artifact (`artifacts/TinyCopilotPlus/`), so a signed build can be registered without the repository:

1. Turn on Developer Mode (Settings > System > For developers, or the launcher's Developer Mode menu item). The script refuses without it and never changes it.
2. Put the build folder (`ARM64` or `x64`, with `TinyCopilotPlus.exe` and its Windows App SDK files) where it can stay, such as `%LOCALAPPDATA%\Programs\WelsonJS\TinyCopilotPlus\ARM64`. The registration points at the folder itself and copies nothing: if the folder is moved or deleted, the alias stops working. Do not register from a temporary folder.
3. Register it, as the user who will run the helper (no elevation needed):

   ```powershell
   .\register-loose.ps1 -Folder <folder containing TinyCopilotPlus.exe>
   ```

   The architecture is read from `TinyCopilotPlus.exe`; `-Arch x64|arm64` may be given, and must then match the executable. The script writes `AppxManifest.xml` and `Assets\logo.png` into the folder, removes an existing registration of the package first (Windows keeps a package where it is when the same version is registered from another folder, and Windows PowerShell 5.1 refuses to register the same version again), then checks that the package is registered from the given folder.
4. Start it through the alias, which `%LOCALAPPDATA%\Microsoft\WindowsApps` (on `PATH`, in a new terminal) provides: `welsonjs-tinycopilotplus.exe --list-models`. The launcher finds the helper through the same alias, or through `TinyCopilotPlusPath` in its configuration.

To unregister:

```powershell
.\register-loose.ps1 -Unregister
```

This removes the package and the alias, and deletes the `AppxManifest.xml` and `Assets\logo.png` it wrote into the folder. The build files stay.

Removing a package ends its running processes, including a helper the launcher has started, which would end a response in progress. Registering again (step 3) and `-Unregister` therefore refuse while a TinyCopilotPlus process of the registered package is running, and name the process ids; quit the launcher first, or pass `-Force` to end them.

## Identity package (without Developer Mode)

The release path is an identity package, a [package with external location](https://learn.microsoft.com/en-us/windows/apps/desktop/modernize/grant-identity-to-nonpackaged-apps) (formerly "sparse package"). It gives `TinyCopilotPlus.exe` package identity when the exe is started directly from the folder the package is registered with, so no execution alias and, once the package is signed, no Developer Mode are needed. Work in progress for M4 of #570.

- `package/identity/AppxManifest.xml`: the same identity (`Catswords.WelsonJS.TinyCopilotPlus`, SignPath Foundation publisher, application `TinyCopilotPlus`), `ProcessorArchitecture="neutral"` (one package for x64 and ARM64), `uap10:AllowExternalContent`, `runFullTrust`, `unvirtualizedResources` and `systemAIModels`, and an application with `uap10:TrustLevel="mediumIL"` and `uap10:RuntimeBehavior="win32App"`.
- `TinyCopilotPlus.exe.manifest`, merged into the executable: its `msix` element (`publisher`, `packageName`, `applicationId`) links the exe to that package. Without a registered identity package the exe runs as before; the loose package still gives identity through its alias.
- `pack-identity.ps1 -Version <version> -OutFile <msix>` packs the manifest and the logo with the Windows SDK's MakeAppx (`/nv`, since the exe is in the external location). CI packs `artifacts/TinyCopilotPlus/TinyCopilotPlus-identity.msix` with the build version, and SignPath signs it (`<msix-file>` in `.artifact-configuration.xml`, `<authenticode-sign/>`; the manifest's `Publisher` must be the certificate's subject).
- `register-identity.ps1` registers it for a folder holding `TinyCopilotPlus.exe`, which must stay where it is:

  ```powershell
  .\register-identity.ps1 -Package <signed TinyCopilotPlus-identity.msix> -Folder <folder>            # current user
  .\register-identity.ps1 -Package <signed msix> -Folder <folder> -AllUsers                          # elevated: stage and provision
  .\register-identity.ps1 -Development -Folder <folder>                                              # unsigned manifest, Developer Mode
  .\register-identity.ps1 -Unregister [-AllUsers]
  ```

  It removes an existing registration of the package first (loose or identity: they share the package name), refuses while a TinyCopilotPlus process runs unless `-Force`, and refuses an unsigned `-Package`. `-Development` registers the manifest from `%LOCALAPPDATA%\WelsonJS\TinyCopilotPlus-identity` with `-ExternalLocation`, to test the identity package before it is signed.

Then start the executable itself: `"<folder>\TinyCopilotPlus.exe" --list-models`, or `tests\smoke.ps1 -ExePath "<folder>\TinyCopilotPlus.exe"`.

**Setup.** The setup component `tinycopilotplus` (custom type; it pulls in `artifacts`) has `postInstall.ps1` copy the build for the machine (x64 or ARM64; Windows 11 24H2, build 26100, or later) to `<app>\tinycopilotplus` (`Program Files (x86)\WelsonJS\tinycopilotplus`, outside the user profile), check that `TinyCopilotPlus-identity.msix` is validly signed, remove an earlier registration, and register the package for that folder for all users (`Add-AppxPackage -Stage -ExternalLocation` and `Add-AppxProvisionedPackage`; provisioning reaches other users at their next sign-in) and for the installing user. The uninstaller removes the registration (all users and provisioned) before it deletes the folder.

**Launcher.** `TinyCopilotPlusBackend` starts, in this order: the `TinyCopilotPlusPath` setting; the alias of a loose package, when it exists (development); `<app>\tinycopilotplus\TinyCopilotPlus.exe`, found next to the launcher's `<app>\bin\x86` or in `Program Files (x86)\WelsonJS`.

## Local package-identity smoke test

On a supported device with the language model already ready and the package registered, run:

```powershell
.\native\TinyCopilotPlus\tests\smoke.ps1
```

The smoke script sends `initialize`, `models.list`, one non-streaming `chat.generate`, one streamed `chat.generate` (it checks that several deltas arrive and match the final text), one streamed request cancelled after its first delta (it checks `finish_reason: "cancelled"`), and, when the helper reports `structuredOutput` (server version 0.3.0), one `json_schema` request (it checks that the text parses as JSON with the required properties) and one invalid `response_format` (it expects `-32602`), then `shutdown`, through the alias or `-ExePath`. It prints counts, timings, lengths and property names, never the prompt or the generated text. It never starts a model download.

## Command-line mode

Started with no arguments, TinyCopilotPlus serves JSON-RPC on stdin/stdout for the launcher. Started with arguments, it runs one command and exits, so the model can be checked by hand without writing JSON-RPC messages. Both modes share the same validation, model instance and generation code.

```powershell
welsonjs-tinycopilotplus.exe --help
welsonjs-tinycopilotplus.exe --list-models
welsonjs-tinycopilotplus.exe --prompt "Say hello in one sentence." --system "Answer briefly." --temperature 0.2
Get-Content .\prompt.txt -Raw -Encoding UTF8 | welsonjs-tinycopilotplus.exe --stdin --top-p 0.9 --top-k 40
```

| Option | Meaning |
| --- | --- |
| `--list-models` | Print one tab-separated line per model: id, `readyState`, `supported`, and, when ready, `displayName` and `modelVersion`. |
| `--prompt <text>` | Generate a response to `<text>`. |
| `--stdin` | Read the prompt from standard input as UTF-8 (a leading BOM is ignored). Use it instead of `--prompt`. |
| `--system <text>` | System prompt (the language-model context). |
| `--temperature <n>`, `--top-p <n>`, `--top-k <n>` | Sampling options, with the ranges of `chat.generate`. |
| `--stream` | Write the response as it is generated (with `--prompt` or `--stdin`). A response that content moderation blocks after text was written ends with exit code `3`: discard the text. |
| `--help` | Show usage. |

The generated text goes to stdout, followed by a newline; errors go to stderr. Neither the prompt nor the response is written to stderr. Exit codes: `0` success, `1` usage or invalid input, `2` model not ready, unsupported or no package identity, `3` blocked by content moderation, `4` prompt exceeds the usable context, `5` Windows AI operation or generation failed. As in JSON-RPC mode, the command never downloads or prepares the model.

Run it through the execution alias: started directly from its folder, the process has no package identity, and generation fails with exit code `2`.

## Protocol

See [the JSON-RPC protocol](../../docs/tinycopilotplus-protocol.md) for the v0 message shapes, errors, and currently supported methods. Structured output and `model.prepare` are later milestones.
