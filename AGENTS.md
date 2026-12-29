# WelsonJS Agent Architecture Guide

This guide describes the architecture and contributor conventions visible in this repository. Treat the source code and project files as authoritative when behavior changes.

## 1. Runtime overview

WelsonJS is a Windows application framework built around the Windows Script Host (WSH) JScript engine, with an application loader in `app.js`, startup scripts at the repository root, JavaScript modules in `lib/`, and optional .NET components in `native/WelsonJS.Augmented/`.

The runtime is not a general-purpose sandbox. Scripts can reach Windows facilities through COM, JavaScript modules, and installed managed components. Document required privileges and side effects for any such functionality.

### JavaScript runtime and modules

- `app.js` initializes the runtime, exposes the module loader, and dispatches application commands. `require()` resolves project modules, most commonly from `lib/`.
- Root scripts such as `bootstrap.js`, `testloader.js`, `webloader.js`, and `uriloader.js` provide startup and task-specific entry points.
- `lib/` contains the following feature groups. The names below are the current checked-in module names; consult each module for its exact API and runtime requirements.

  | Area | Modules and capabilities |
  | --- | --- |
  | Runtime and common utilities | `std.js` (sleep, repeat/rotation helpers, events, dialogs, resource helpers), `toolkit.js` (shared helper utilities), `managedobject.js` (`WelsonJS.ManagedObject` interface: COM calls with ByRef/output parameters), `config.js` (XML-backed configuration lookup), `jsunit.js` (assertions and test suite support), `doctor.js` (read-only runtime diagnostics report, `examples/doctor.js`), `fakeworker.js` (worker-style scheduling), `fsm.js` (finite-state-machine primitives), `rand.js` (random values, UUID, shuffle/sample helpers), `extramath.js` (similarity, vector and layout helpers), `strings.js` (string helpers), `base64.js`, `punycode.js`, `lz77.js`, `xml.js`, `uri.js`, `filetypes.js`. |
  | Files, data, and persistence | `file.js` (file/folder IO, environment loading, path helpers), `archive.js` (archive operations through configured external tools), `db.js` (ADO database access and BLOB helpers), `credentials.js` (credential values loaded from file or memory), `cookie.js` (cookie helpers), `hosts.js` (hosts file access), `har.js` (HTTP Archive handling), `totp.js` (time-based one-time password helper). |
  | Windows host integration | `system.js` (environment, OS/process/network/system information), `shell.js` (Windows Script Host shell and process operations), `registry.js`, `wmi.js`, `powershell.js`, `virtualinput.js` (virtual keyboard/mouse and dialogs), `security.js` (selected Windows security-setting and antivirus-product operations), `task-scheduler.js`, `task.js` (task/process utilities), `winservice.js`, `winlibs.js` (Windows library helpers), `pipe-ipc.js` and `namedsharedmemory.js` (IPC), `msmq.js` (Microsoft Message Queuing), `wintap.js` (WinTAP integration). |
  | Network and service protocols | `http.js` (HTTP client utilities), `httpserver.js` (HTTP/1.1 server on MSWinsock; reads request bytes through the ByRef support of `managedobject.js`; events through `STD.EventTarget` in `std.js`; tests in `tests/httpserver/`), `websocket.js`, `jsonrpc2.js`, `stdio-server.js`, `router.js`, `sendmail.js`, `ip-reputation.js`, `serp.js`, `catproxy.js` (CatProxy client), `shadowsocks.js`, `tun2socks.js`, `cloudflare.js`, `nmap.js` (Nmap interface), `genisys.js` (client of WelsonJS Genisys, the Android accessibility agent, through its gateway; #97, `docs/genisys.md`), `genisys-mcp.js` (its MCP tools for `mcploader.js`, enabled in `data/genisys.json`). |
  | Browsers, UI, and desktop applications | `browser.js` (embedded browser/DOM helpers), `chrome.js` (Chrome DevTools Protocol and browser automation), `gtk.js` (GTKServer UI), `msoffice.js` (Excel, PowerPoint, Word, Outlook automation), `kakaotalk.js`, `adb.js` (Android Debug Bridge and emulator), `ldplayer.js`, `noxplayer.js`, `ovftool.js` (VMware OVF Tool), `autohotkey.js`, `autoit.js`, `sandboxie.js`. |
  | External runtimes and AI/data services | `python3.js`, `vbscript.js`, `wamr.js` (WebAssembly Micro Runtime), `aviation.js` (aviation data API), `coupang.js` (Coupang search API), `chatgpt.js`, `anthropic.js`, `grok.js`, `groq.js`, and `language-inference-engine.js` (LLM provider integrations), `llamacpp.js` and `crispembed.js` (clients of the launcher's local llama.cpp router and CrispEmbed servers). |
  | Source examples | `fortune.coffee` and `fortune.ls` are CoffeeScript and LiveScript examples rather than JavaScript modules. |

  These libraries are adapters and utilities, not a uniform native-agent layer: some use COM/WSH, some invoke external executables, and some call remote services. Many need local software, credentials, network access, or elevated Windows privileges. In particular, treat `security.js`, `shell.js`, `powershell.js`, `registry.js`, `virtualinput.js`, and service/process modules as host-changing APIs; inspect implementation and authorization requirements before use. Never log credentials or sensitive payloads.
- The engine is legacy JScript. Keep syntax and host API usage compatible with the supported WSH environment. Do not describe ES6+ syntax as generally available just because selected `core-js` shims are present.
- COM and Windows APIs are host capabilities. Managed modules are optional dependencies and are loaded or used where the application and environment provide them.

## 2. Managed projects

The solution `native/WelsonJS.Augmented/WelsonJS.Augmented.sln` contains these projects:

| Project | Role |
| --- | --- |
| `Catswords.Phantomizer` | Assembly loading support. Consult its implementation and README for supported sources, caching, and verification behavior. |
| `WelsonJS.ManagedObject` | Shared managed types and Windows/COM integration helpers used by other projects. `WelsonJS.TranspilerService` (`TranspilerService.cs`) verifies and prepares the transpilers of `transpilers.ini` but starts no process: `Prepare(path, text)` returns a plan (hash-checked executable held open until `CollectExec`/`Dispose`; relative paths are resolved against the application directory; the transpiler compiles a held copy of the verified `text`), `app.js` only starts it with `WScript.Shell` `Exec` and polls `plan.IsRunning` / `plan.IsTimedOut`, and `CollectExec` reads the Exec object, builds the failure text (the streams are read, capped, only after a failure, outside the service lock, on a worker, standard error before standard output, under one wait of at most 5 s; on Windows a `Read` marshalled back to the apartment-bound host thread may still block it, unverified) and returns the module (a still-running process is not collected); its debug events go through the assembly-wide debug callback (`DebugEvents.cs`, `ManagedObject.SetDebugCallback`; called only on the registering thread, `app.js` `setupManagedDebug`). |
| `WelsonJS.Launcher` | Managed application launcher and related startup/UI components. |
| `WelsonJS.Service` | Windows service host and lifecycle support. |
| `WelsonJS.Esent` | ESENT database integration. |
| `WelsonJS.Cryptography` | Managed Korean block ciphers (ARIA, SEED, HIGHT) as `SymmetricAlgorithm` classes, with the modes ECB, CBC, CFB, OFB, CTS, CTR, GCM, CCM and CMAC; see its `README.md`. |
| `WelsonJS.Cryptography.Test` | Checks `WelsonJS.Cryptography` against published test vectors and .NET's AES; exits with 1 on a failure (`dotnet run --project native\WelsonJS.Augmented\WelsonJS.Cryptography.Test`). |

Do not assume every capability is implemented by a managed project: many APIs live in `lib/` and interact directly with WSH, COM, external programs, or optional components. Preserve graceful handling of unavailable optional dependencies where the surrounding API already provides it.

## 3. Contributor principles

- Keep changes scoped to the responsible module or project and use explicit interfaces between runtime and managed code.
- Preserve WSH/JScript compatibility in root scripts and `lib/` unless a file explicitly targets another engine.
- Validate inputs at JavaScript-to-managed or JavaScript-to-COM boundaries, and report errors with enough context to diagnose the failing operation.
- Make OS, privilege, installed-software, network, and user-interaction requirements clear. Avoid claiming a security boundary or fallback unless the implementation provides one.
- Follow the existing project conventions and document externally visible changes near the relevant API or profile.

## 4. Test profiles and runner

Test profiles are JSON files under `data/`, including:

- `data/test-oss-korea-2023.json` — broad legacy profile.
- `data/test-misc.json` — miscellaneous runtime and integration examples.
- `data/test-msoffice.json` — Microsoft Office automation examples.

Profiles use schema version `0.2` and describe tests using metadata and a `tests` array. A profile entry documents a test; it does not by itself implement or execute the test.

`testloader.js` contains a `test_implements` map keyed by test ID. It expects a single test ID and a profile path, looks up that ID in both places, and calls the corresponding implementation. For example:

```text
cscript.exe app.js testloader es5_polyfills data\test-oss-korea-2023.json
```

The runner logs the result and waits before closing. It is an interactive/manual harness, not a profile-wide automated pass/fail runner. Test implementations can have side effects or require Windows features, installed applications, network access, or user interaction; inspect the selected implementation before running it. Keep IDs consistent between the profile and `test_implements`, and describe requirements and effects in the profile entry.

`tests/modules` and `tests/httpserver` test `lib/` modules on Node.js with stand-ins for the host objects (`run-tests.sh`; each `*-tests.js` also runs as `cscript <file>`). `tests/windows/com-probe.js` checks modules against the real COM objects of Windows (`cscript app.js tests/windows/com-probe`, with `app/assets` restored by `restoreAppAssets.ps1`); see its `README.md`.

The cryptography validation project is separate from the JavaScript profile runner. Use the relevant project documentation and build configuration for that suite.

The editor's **Analyze Tactics (MITRE ATT&CK)** is validated against real malware. When its prompts, its model (FrogNano) or its request settings change, re-run the reference samples in `docs/analyze-tactics-validation.md` and compare with the results recorded there. The samples are Stuxnet, Flame, Duqu, Mirai, Gootloader and BPFDoor. Read them as text only: never run them, and do not download binaries.

## 5. Repository map

| Path | Contents |
| --- | --- |
| `app.js` | WSH runtime, module loading, and command dispatch. |
| `lib/` | JavaScript libraries and integrations. |
| `data/` | Configuration, data files, and JSON test profiles. |
| `docs/` | User and developer documentation; `docs/README.md` is the index. Add new documents to it. |
| `native/WelsonJS.Augmented/` | WelsonJS managed solution and projects. |
| `native/ManagedEsent/` | Vendored ManagedEsent source, samples, and tests. |
| `native/chakracore/` | ChakraCore build (pinned commit, resource patch, build script), built on a developer PC for x64, arm64 and x86 and published to the WelsonJS blob storage, from which CI restores it (`native/restore-prebuilt.ps1`); see its `README.md`. |
| `native/crispembed/` | CrispEmbed build for the launcher's embedding and decision servers (pinned commit, build script), built on a developer PC for x64, arm64 and x86 and published to the WelsonJS blob storage, from which CI restores it (`native/restore-prebuilt.ps1`); `build-crispembed.sh` builds the same source on Ubuntu 26.04 LTS for a separate server (not published); see its `README.md`. |
| `native/llamacpp/` | Patched build of upstream llama.cpp with STQ1_0 (AngelSlim 1.25-bit) and BitNet I2_S support, the I2_S code ported from bitnet.cpp's llama.cpp fork (pinned commit, patches, build script), built on a developer PC for x64, arm64 and x86 and published to the WelsonJS blob storage, from which CI restores it (`native/restore-prebuilt.ps1`); `build-llamacpp.sh` builds the same source on Ubuntu 26.04 LTS for a separate server (not published); see its `README.md`. |
| `native/wine/` | Linux Wine prefix for the WelsonJS WSH runtime (#652, #654). Pins Wine 10.0 (`commit.txt`), carries the `ntdll` exports native LTSC 2025 `mshtml.dll` needs as `patches/`, and `setup.sh` extracts `mcr.microsoft.com/windows/server:ltsc2025` locally (those binaries are not committed). `bin/welsonjs-wine` runs `app.js`. See its `README.md`. |
| `native/pas2js/` | pas2js (Free Pascal's Object Pascal to JavaScript transpiler) build for the Pascal work in #586: scripts that build it from the upstream source commits pinned in `source-pins.txt` (verified with `git rev-parse HEAD`), with the WelsonJS version resource and icon in `pas2js.exe` (`resources/`), looking up an already installed Free Pascal (the setup component `pascal` in `setup.iss` / `postInstall.ps1` installs the official Windows 3.2.2 installers listed in `data/DownloadUrls.psd1` and `data/DownloadHashes.txt`; the build scripts do not install Free Pascal), a sample and a Node.js PoC run, and `tests/` (`run-tests.sh`: Mono tests of `TranspilerService` against a real pas2js, plus a Node.js harness of the `app.js` runner; Linux only, see its `README.md`). The sources and the build stay in `native/out/`, not committed; the printed SHA-256 is per build and goes into `transpilers.ini`; `app.js` uses a registered `WelsonJS.TranspilerService` entry (`Module=pas2js`) to run `.pas` files such as `helloworld.pas`; see its `README.md`. |
| `native/LafTest/` | C++/WinRT probe of the Phi Silica Language Model for #570: package identity, the Limited Access Feature unlock of `com.microsoft.windows.ai.languagemodel`, the ready state and one short inference when ready (it never starts a download); self-contained Windows App SDK 1.8, plus `sdk2/LafTest.vcxproj`, the same source against Windows App SDK 2.7.0, where no LAF unlock is needed (output `out/sdk2/`, CI `artifacts/LafTest/sdk2/`); built by CI for x64 and ARM64 and signed through SignPath. `register-loose.ps1` registers a build as a loose package with the identity the LAF token is bound to (`Catswords.WelsonJS.LocalAI_wbnnev551gwxy`; needs Developer Mode, which it does not change); see its `README.md`. Never print or commit the token. |
| `native/TinyCopilotPlus/` | C++/WinRT helper for #570, built by Visual Studio MSBuild with Windows App SDK 2.7.0 for x64 and ARM64, self-contained and signed through SignPath; JSON-RPC 2.0 over stdin/stdout, no network listener, no LAF token, no implicit model preparation, and no prompt or response logging; see its `README.md` and `docs/tinycopilotplus-protocol.md`. It implements initialize, models.list, chat.generate (streamed as chat.delta notifications), cancel and shutdown, plus a standalone command-line mode (`--list-models`, `--prompt`, `--stdin`) on the same generation code, and the launcher serves it as the OpenAI-compatible model `tinycopilotplus` (`TinyCopilotPlusBackend.cs`: `v1/models`, `v1/chat/completions` with real SSE); the loose package registration and smoke test require a supported device with the model ready. `register-loose.ps1` registers the build folder in place (it must stay there), reads the architecture from the executable, re-registers cleanly, and refuses to remove the package while its helper runs unless `-Force`. The identity package for M4 (package with external location, no Developer Mode once signed): `package/identity/AppxManifest.xml`, the `msix` element in `TinyCopilotPlus.exe.manifest`, `pack-identity.ps1` (MakeAppx; CI packs `artifacts/TinyCopilotPlus/TinyCopilotPlus-identity.msix`, signed as `<msix-file>`), and `register-identity.ps1`. |
| `examples/` | Application and integration examples. |

When updating this guide, verify project names, entry-point behavior, and profile paths against the checked-in repository rather than carrying forward outdated architecture descriptions.
