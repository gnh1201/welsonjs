# LafTest

Small C++/WinRT command-line probe for the Phi Silica Language Model: the Limited Access Feature (LAF) unlock of `com.microsoft.windows.ai.languagemodel` and access to the model itself (related to [#570](https://github.com/gnh1201/welsonjs/issues/570)). CI builds it for x64 and ARM64 and SignPath signs both `LafTest.exe` files (`artifacts/LafTest/<arch>/`).

## Build

Open `LafTest.sln` in Visual Studio 2022 or newer (toolset v143) and build x64 or ARM64, or:

    msbuild native\LafTest\LafTest.sln /restore /p:Configuration=Release /p:Platform=x64

NuGet restore uses only the Windows App SDK components LafTest needs, `Microsoft.WindowsAppSDK.AI` 1.8.79 and `Microsoft.WindowsAppSDK.Foundation` 1.8.260803002 (the versions of the 1.8.260921001 metapackage; the metapackage would add WinUI, Widgets, DWrite and Windows ML, about 100 MB per architecture), and C++/WinRT 2.0.250303.1. The legacy NuGet asset resolver is turned off (`ResolveNuGetPackages=false`), since the one of Visual Studio 2022 fails on this project ("Sequence contains no elements"). The build is self-contained (`WindowsAppSDKSelfContained`): the Windows App SDK runtime files are copied next to `LafTest.exe` in `out\<platform>\<configuration>\`, so the Windows App Runtime does not have to be installed. With Visual Studio 2026 only, pass `/p:PlatformToolset=v145` when the v143 tools are not installed.

## Windows App SDK 2.7 build (`sdk2\`)

`sdk2\LafTest.vcxproj` (in the same solution) builds the same `main.cpp` against `Microsoft.WindowsAppSDK.AI` and `Microsoft.WindowsAppSDK.Foundation` 2.7.0, the latest stable release, into `out\sdk2\<platform>\<configuration>\` (about 35 MB per architecture; the folder is separate because its runtime files differ from the 1.8 ones). Since Windows App SDK 2.6.4 the Language Model APIs no longer require the LAF unlock; package identity, the `systemAIModels` capability, supported hardware, model availability and the user's Windows AI settings are still required. Run it with `--no-token` to test that path; `--token-env` still calls `TryUnlockFeature` for comparison. It prints `WindowsAppSDK=2.7` (the 1.8 build prints `WindowsAppSDK=1.8`) and names the response statuses added in 2.x (`UnsupportedLanguage`, `LanguageMismatch`, `InsufficientVideoRam`, `BlockedByGameMode`). Windows App SDK 2.7.0 also lets the Language Model run on a compatible GPU. Microsoft's Phi Silica page says Aion Instruct replaces Phi Silica (Insider devices from December 2026, retail devices in January 2027, when Phi Silica is removed). The 2.x build reaches whichever model Windows makes active.

Register it like the 1.8 build: `.\register-loose.ps1 -Arch x64 -Sdk2` for a local build, or `-Folder .\sdk2\ARM64` in the CI artifact folder. Both builds use the same package identity, so only one is registered at a time; registering the other one replaces it.

## Package identity

The LAF token is issued for one Package Family Name, `Catswords.WelsonJS.LocalAI_wbnnev551gwxy`, and the Language Model APIs refuse a process without package identity: run unpackaged, `GetReadyState` fails with `0x80070005` (access denied). `register-loose.ps1` registers a build folder as a loose package with that identity (`package\AppxManifest.xml`: Name `Catswords.WelsonJS.LocalAI`, Publisher `CN=SignPath Foundation, O=SignPath Foundation, L=Lewes, S=Delaware, C=US`, which gives that PFN) and the execution alias `welsonjs-laftest.exe`. The manifest declares the `systemAIModels` capability with `MaxVersionTested` 10.0.26226.0; without them the packaged Language Model calls fail with "Not declared by app" (0x80004005):

    .\native\LafTest\register-loose.ps1 -Arch x64                    # out\x64\Release
    .\register-loose.ps1 -Arch arm64 -Folder .\ARM64                 # in the CI artifact folder artifacts\LafTest
    welsonjs-laftest.exe --token-env
    .\native\LafTest\register-loose.ps1 -Unregister

An unsigned loose package needs Developer Mode, which the script does not turn on; turn it on before registering and off after `-Unregister`. The script itself needs no elevation; it writes `AppxManifest.xml` and `Assets\logo.png` into the build folder.

## Run

    welsonjs-laftest.exe --token-env          (token from the WELSONJS_LAF_TOKEN environment variable)
    welsonjs-laftest.exe --token <LAF-token>
    welsonjs-laftest.exe --no-token
    welsonjs-laftest.exe --no-token --stream
    welsonjs-laftest.exe --no-token --cancel-after 8

It first prints `PackageFamilyName=` and whether it matches the LAF request. `--token-env` and `--token` call `TryUnlockFeature` with the approved feature ID and attestation. `Available` means the token was accepted. `AvailableWithoutToken` means access was granted without token validation, so it does **not** prove that the supplied token is valid; a wrong token gives the same result then (seen on a Windows 11 build 26300 PC without an NPU, packaged and unpackaged). `--no-token` skips the LAF call and goes straight to the model API.

Both successful LAF access and the direct path continue to `GetReadyState`, model creation, and one short inference when the model is already ready. The program never calls `EnsureReadyAsync`; a model that is not ready is reported without starting a download. Phi Silica needs a Copilot+ PC with an NPU; elsewhere the ready state is not `Ready`.

`--stream` uses a longer neutral prompt and writes each generated progress value to stdout. Timing and status diagnostics go to stderr; they include time to first progress value, intervals, delta count and whether concatenated progress values match the final response. The generated text is not logged to stderr. This is a diagnostic for M0, not the helper's JSON-RPC protocol. If the final response is blocked after progress has already been emitted, that partial stdout cannot be withdrawn; the final moderation status is reported on stderr.

`--cancel-after N` enables streaming and requests cancellation after the Nth non-empty progress value (N must be between 1 and 100000). Exit code 5 means the WinRT operation observed cancellation; exit code 6 means generation completed despite the cancellation request. Cancellation timing is reported to stderr. This probe never logs prompts or response text to stderr.

## Token handling and exit codes

The token is not printed or written to disk. Prefer `--token-env`: with `--token` the argument buffer is cleared after it is copied, but the original process command line can still be visible to process-inspection tools, and the command may remain in shell history. Avoid putting a production token in a script or repository.

Exit codes: 0 inference succeeded; 2 LAF access was denied or unknown; 3 model is not ready; 4 inference returned a status other than `Complete`; 5 stream operation canceled; 6 stream completed before cancellation took effect; 10 WinRT failure; 11 other native exception; 64 invalid arguments.

LafTest does not install the Windows App Runtime, change security policy or Developer Mode, or create signing certificates; `register-loose.ps1` only registers and removes the loose package.
