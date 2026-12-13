# CrispEmbed build for WelsonJS

[한국어](README_KO.md)

This folder builds the Windows CrispEmbed that WelsonJS uses. [CrispEmbed](https://github.com/CrispStrobe/CrispEmbed) (MIT) runs GGUF encoder models on the CPU with ggml: text embeddings, typed decisions and other encoder tasks. The launcher runs its `crispembed-server.exe` (see [docs/crispembed-launcher-api.md](../../docs/crispembed-launcher-api.md)).

Like [native/llamacpp](../llamacpp/README.md), the build comes from a pinned source commit instead of the project's release package, so the binaries are built and signed with the rest of WelsonJS.

## Files

| File | Contents |
| --- | --- |
| `build-crispembed.ps1` | The build script. |
| `build-crispembed.sh` | The build script for Linux (Ubuntu 26.04 LTS), for a separate server; see [Linux build](#linux-build-separate-server). |
| `commit.txt` | The CrispEmbed commit that is built, as a full 40-character SHA. The source is fetched by this SHA rather than by a tag, because a tag can move and a commit cannot. |
| `version.txt` | The version label, `<version>.<commit>.1` as for llama.cpp: the version the pinned commit records in its `VERSION` file (or, for a commit without one, the last release before it, without the `v` of its tag), the first seven characters of `commit.txt`, and `.1` for the WelsonJS build (`0.17.21.5180e26.1`). Used in BUILDINFO.txt and the build ID only. |
| `source-archive.txt` | The fallback source archive (`url=`) and its SHA-256 (`sha256=`), used when git cannot fetch the commits. |
| `patches\*.patch` | Patches applied in name order (see [Patches](#patches)). |

Current pin: commit `5180e26ed8376cae28d9c2772c3776dbe22224b6` of `https://github.com/CrispStrobe/CrispEmbed.git` (2026-12-03, `VERSION` 0.17.21, 81 commits after the release `v0.17.21`). Its ggml submodule is `https://github.com/CrispStrobe/ggml.git` at the commit that CrispEmbed commit records (`3a27b6c665b191cb230be367db5c52d81dd3e2ac`); the script reads it from the tree, so it is pinned by `commit.txt` too.

## Build

```powershell
powershell -ExecutionPolicy Bypass -NoProfile -File native\crispembed\build-crispembed.ps1 [-Arch x64|x86|arm64] [-OutDir <dir>] [-WorkDir <dir>] [-LlvmDir <dir>] [-InstallLlvm] [-Force]
```

Requirements: git, and Visual Studio (or Build Tools) with the C++ workload and its CMake. The script uses Visual Studio's own CMake when it finds one, because a CMake found first on `PATH` (for example Strawberry Perl's) may choose another generator. arm64 also needs the MSVC ARM64 build tools and LLVM (clang): `-LlvmDir`, LLVM in Program Files or on `PATH`, or `-InstallLlvm` (`choco install llvm` when clang is missing).

The script:

1. fetches the pinned commit, then the ggml submodule at the commit the tree records, from the URL in `.gitmodules` (which must be the expected one),
   If git fails (`-Source auto`, the default), or with `-Source archive`, it downloads the source archive in `source-archive.txt` instead and uses it only if its SHA-256 matches,
2. applies the patches,
3. configures with MSVC: `-DGGML_NATIVE=OFF` (a fixed x86-64 baseline of SSE4.2, AVX, AVX2, FMA, F16C and BMI2, as CrispEmbed's own Windows release; with `GGML_NATIVE`, MSVC can enable AVX-512, which most consumer CPUs lack), `-DGGML_BLAS=OFF` and `-DCRISPEMBED_BUILD_SHARED=OFF` (the executables link CrispEmbed statically, so `crispembed.dll` is not built),
   `/utf-8` (the sources are UTF-8 without a BOM, which MSVC otherwise reads in the system code page; on Korean Windows that breaks the build), and the icon and version information options of `0001-windows-resources.patch`: the WelsonJS icon (`app\favicon.ico`) in the executables, and in every executable and DLL the WelsonJS version (the launcher's `AssemblyFileVersion`; `-ProductVersion` overrides it), a description that says `CrispEmbed built for WelsonJS`, `CompanyName` `Catswords Research`, and the copyright of CrispEmbed, ggml and WelsonJS,
4. builds `crispembed-server`, `crispembed-cli` (`crispembed.exe`) and `crispembed-quantize`,
5. places them in `<OutDir>\<arch>` with `ggml.dll`, `ggml-base.dll`, `ggml-cpu.dll`, the license and notice files that CrispEmbed's package ships, `BUILDINFO.txt` and `SHA256SUMS.txt`, and fails when an executable or DLL lacks the version information or is not listed for signing in `.artifact-configuration.xml`.

A build is skipped when the output was built from the same inputs (version, product version, commit, patches, the icon and the script: the "Build ID" in `BUILDINFO.txt`) and its files match `SHA256SUMS.txt`.

### Source archive

A GitHub archive of CrispEmbed does not contain the ggml submodule, so the fallback archive is made for WelsonJS and kept in the WelsonJS blob storage: the `git archive` of the CrispEmbed commit and of the ggml commit it records, in one top-level folder `CrispEmbed-<commit>` (ggml in `CrispEmbed-<commit>/ggml`):

```sh
git -c core.autocrlf=false archive --format=zip --prefix=CrispEmbed-<commit>/ -o main.zip <commit>
git -c core.autocrlf=false -C ggml archive --format=zip --prefix=CrispEmbed-<commit>/ggml/ -o ggml.zip HEAD
# merge the two into CrispEmbed-<commit>.zip (one entry per path), upload it to
# packages/archive/, and put its URL and SHA-256 in source-archive.txt
```

`-c core.autocrlf=false` keeps the files as they are in the commit: with `core.autocrlf=true` (the default of Git for Windows), `git archive` writes text files with CRLF, and the patches then fail on the archive.

### Architectures

| `-Arch` | Compiler | CPU baseline |
| --- | --- | --- |
| `x64` (default) | MSVC, Visual Studio generator | SSE4.2, AVX, AVX2, FMA, F16C, BMI2 |
| `x86` | MSVC, Visual Studio generator (Win32) | the same without BMI2 (ggml's BMI2 code uses `_pdep_u64`, which 32-bit MSVC lacks); linked with `/LARGEADDRESSAWARE` (4 GB of address space on 64-bit Windows) |
| `arm64` | clang, cross-compiled on x64 with `cmake\arm64-windows-llvm.cmake` and Ninja in the Visual Studio `x64_arm64` environment | `-march=armv8.7-a`, as the WelsonJS llama.cpp ARM64 build; ggml's thread pool instead of OpenMP |

ggml does not support MSVC on ARM, so arm64 uses clang. CrispEmbed's `CMakeLists.txt` defines `NOMINMAX`, `WIN32_LEAN_AND_MEAN`, `_USE_MATH_DEFINES` and `_CRT_SECURE_NO_WARNINGS` for MSVC only; the toolchain file defines them for clang. The x86 build gives the same decisions as the x64 build (8 of 8 labels, probabilities within 1e-6). The arm64 build was checked for its format (ARM64) and its imports (the VC++ runtime and Windows only), not run.

## Linux build (separate server)

For running `crispembed-server` on a separate Linux server, `build-crispembed.sh` builds the same source (`commit.txt` and the ggml commit it pins) with the same patches on Ubuntu 26.04 LTS, like [native/llamacpp's Linux build](../llamacpp/README.md#linux-build-separate-server):

```bash
native/crispembed/build-crispembed.sh [--out-dir <dir>] [--work-dir <dir>] [--source auto|git|archive] [--jobs <n>] [--install-deps] [--force]
```

- **Requirements:** git, CMake, GCC, binutils, `patchelf`, and Ninja (`make` is used without it); `curl` and `unzip` for the archive source. `--install-deps` installs them with `apt-get` (with `sudo` when not root).
- **Architecture:** the build machine's own, following CrispEmbed's Linux release; there is no cross-compiling and no 32-bit build.
  - `x64`: `GGML_NATIVE=OFF`, the same baseline as the Windows build (SSE4.2, AVX, AVX2, FMA, F16C, BMI2; no AVX-512).
  - `arm64`: `GGML_CPU_ARM_ARCH=armv8.2-a+fp16+dotprod` and `GGML_LLAMAFILE=OFF` (for example AWS Graviton2 or Ampere Altra and newer; older ARM CPUs such as the Raspberry Pi 4 are not supported).
- **Dependencies at run time:** none beyond the C and C++ runtimes: no BLAS (`GGML_BLAS=OFF`) and no OpenMP (`GGML_OPENMP=OFF`, ggml's own thread pool).
- **Output:** `<out-dir>/linux-<arch>` (by default `native/out/crispembed/linux-x64` or `linux-arm64`): `crispembed-server`, `crispembed` (the CLI), `crispembed-quantize`, the ggml shared libraries, the license and notice files, `BUILDINFO.txt` and `SHA256SUMS.txt`.
  - Each library is stored once under its SONAME (for example `libggml.so.0`), without symbolic links. CrispEmbed's executables set their own install RPATH (`$ORIGIN/../lib`), so the script sets `RUNPATH` `$ORIGIN` on every binary with `patchelf`. The folder can be copied anywhere and run from there.
  - The script fails when a binary lacks `RUNPATH` `$ORIGIN`, when `ldd` reports a missing library or resolves a ggml library outside the folder, or when `crispembed-server` does not start (without a model it prints its usage).
- **Differences from the Windows build:** no icon or version information (`0001-windows-resources.patch` applies to Windows only).
- **Work folder, skipping and replacing the output:** the same as the llama.cpp script. The work folder (default `$TMPDIR/welsonjs-crispembed-build`) is deleted on every run, so only a new or empty folder, or one the script created, that belongs to the current user is used, with a lock against a second build. The build is skipped when the build ID (version, commit, architecture, OS release, patches, and the script) and `SHA256SUMS.txt` match. The new output replaces the old one only when every check passes, the old one is kept in `.linux-<arch>.old` until then (and restored after an interrupted run), and a lock on the output folder stops two builds from writing it at once.
- The Linux build is not published to the blob storage or packaged by CI.

The launcher does not connect to a separate server: it runs its own `crispembed-server.exe` ([docs/crispembed-launcher-api.md](../../docs/crispembed-launcher-api.md)). Clients use the Linux build by calling `crispembed-server`'s API directly. Bind it to a trusted network, or put it behind TLS and authentication.

## CI (AppVeyor)

The binaries are not built in CI: building llama.cpp and CrispEmbed for x64, arm64 and x86 takes longer than the 60-minute AppVeyor job limit. They are built on a developer PC with this script, published to the WelsonJS blob storage, and restored by the **Release** job, which packages and signs them with the other artifacts.

1. **Build** each architecture: `-Arch x64`, `-Arch arm64` and `-Arch x86`.
2. **Publish** each build: `native\publish-prebuilt.ps1 -Component crispembed -Arch <arch> -BuildDir <OutDir>\<arch>`.
   - It checks that the folder matches its `SHA256SUMS.txt`, and that `BUILDINFO.txt` names the current `version.txt`, `commit.txt` and architecture.
   - It uploads each file as it is and gzip-compressed (`<file>.gz`) with AzCopy (`azcopy login` first) to `packages/native/crispembed/<version>-<arch>/`, never overwriting an existing blob, so a published build does not change.
   - It copies `SHA256SUMS.txt` to `native\crispembed\prebuilt\<arch>.sha256`.
3. **Commit** the three `prebuilt\<arch>.sha256` files with the change.

The Debug and Release jobs run `native\restore-prebuilt.ps1 -Component crispembed -Arch <arch>` for each architecture, into `artifacts\crispembed\<arch>`. It downloads the files listed in `prebuilt\<arch>.sha256` from `<version>-<arch>` as `<file>.gz` and decompresses them (when a `.gz` cannot be downloaded or used, it downloads the file itself), and uses a file only if its SHA-256 matches, so the repository, not the storage, decides what is shipped. Both packages are signed (Debug with the test-signing policy, Release with release-signing). Each job caches `artifacts\crispembed`, keyed on `version.txt` and the three `prebuilt\<arch>.sha256` files: when they are unchanged, the restored folders match their records and nothing is downloaded.

`.artifact-configuration.xml` lists every executable and DLL of the three architectures by name (no wildcards), and the build script fails when a built binary is not listed, so a new binary cannot be left unsigned. Authenticode signing changes the files, so in the signed package `SHA256SUMS.txt` lists the hashes of the unsigned files.

The current builds (`0.17.21.5180e26.1`) were made with Visual Studio 2026: MSVC 19.50 (toolset 14.50) for x64 and x86, and clang 23 with the MSVC 14.51 libraries for arm64. A PC that runs them needs a Visual C++ 2015-2026 redistributable at least as new as those tools.

## Installation

The setup component `crispembed` selects the artifacts package; `postInstall.ps1` copies `crispembed\<arch>` for the machine (on ARM64 Windows without an arm64 build, `crispembed\x64`, which runs under emulation) from it to `%APPDATA%\WelsonJS\crispembed\`, where the launcher runs `crispembed-server.exe`. The models are separate components (for example `crispembed\embeddinggemma_2_typed_decision`).

## Patches

| File | Contents |
| --- | --- |
| `0001-windows-resources.patch` | Windows icon and version information for every executable and DLL: `cmake/win-resources.cmake`, included at the end of the top-level `CMakeLists.txt`, with the cache options `CRISPEMBED_WIN_ICON`, `CRISPEMBED_WIN_DESCRIPTION`, `CRISPEMBED_WIN_VERSION`, `CRISPEMBED_WIN_COMPANY`, `CRISPEMBED_WIN_COPYRIGHT` and `CRISPEMBED_WIN_COMMIT`. The same mechanism as part 1 of llama.cpp's `0003-windows-build.patch`; with the options empty the build is unchanged. |
| `0002-pplx-decider-systemone.patch` | System One (`--systemone-model`, `/systemone`) for Perplexity's PPLX Decider GGUFs (protocol v4, separate mode; llama.cpp-style `qwen35` GGUFs such as the Q4_K_M of `fxoz/pplx-decider-flash-v1.3-GGUF`): `src/pplx_decider.{h,cpp}`, a CPU ggml runtime that builds the official prompt (escaping every control token of the GGUF in user text, not only the 11 that the official package escapes), tokenizes with the GGUF's vocabulary, runs the Gated DeltaNet and full-attention layers and reads the answer codes from the LM head. It is used only when `CRISPEMBED_PPLX_DECIDER` is set and the GGUF declares a PPLX Decider; `CRISPEMBED_PPLX_DECIDER_MAX_TOKENS` caps the prompt (default 8192) and `CRISPEMBED_PPLX_DECIDER_MAX_QUESTIONS` the questions of one request (default 64). Without the variable the build behaves as before. `tests/pplx-decider/check_reference.cpp` (target `test-pplx-decider`, not built by the script) compares it with a published `reference.json`. The same change is submitted upstream as [CrispStrobe/CrispEmbed#293](https://github.com/CrispStrobe/CrispEmbed/pull/293). |

### PPLX Decider checks

Checked with the Q4_K_M of `fxoz/pplx-decider-flash-v1.3-GGUF` (`pplx-decider-flash-v1.3-Q4_K_M.gguf`, 3,816,314,208 bytes, SHA-256 as in the repository's `SHA256SUMS`), run by `crispembed-server` with `CRISPEMBED_PPLX_DECIDER=1` and `--systemone-model`:

- **x64:** on Windows, the 15 requests of the published `validation/reference.json` (27 questions) give the reference's input token count in all 15, and the reference's top answer in 25 of 27 questions; the mean of each question's largest probability difference is 0.0098 (worst 0.0741); on Linux x64, `test-pplx-decider` gives the same 25 of 27 with a mean of 0.0099. The two other answers are near-ties in the reference itself: a yes/no at 0.467 that comes out at 0.505, and a score whose two top levels are 0.497 and 0.462. The model's own `validation-Q4-CPU.json` (llama.cpp) has 26 of 27 and a largest difference of 0.0595. On Windows the 15 requests take 138 s in all: 3 to 4 s for about 80 tokens, 11 to 27 s for about 270 to 340.
- **Korean:** 9 requests written for this check (no published Korean reference): ticket routing, urgency and frustration, a purchase inquiry with English questions, two facts, sentiment, language, the review of a destructive task and polite speech. All 9 give the expected answer, mostly with a probability above 0.9; the graded questions split between neighboring levels as the wording suggests. Korean prompts use somewhat more tokens than English ones of a similar size (293 to 335 against 273 to 288).
- **x86:** cannot load the Q4_K_M: the runtime allocates the weights as one 3.8 GB buffer, which does not fit in the address space of a 32-bit process (4 GB with `/LARGEADDRESSAWARE`). The server reports `PPLX Decider: weight load failed` and exits.
- **arm64:** not run.

## Updating

1. Set `commit.txt` to the new commit (the commit itself, not a tag object) and `version.txt` to `<VERSION of the commit>.<first seven characters of the commit>.1`. If the commit has no `VERSION` file, use the highest release tag for which `gh api repos/CrispStrobe/CrispEmbed/compare/<tag>...<commit>` reports `behind_by` 0, without its `v`.
2. If the ggml submodule URL changed, check it and update `GgmlRepositoryUrl` in the script.
3. Make the source archive for the new commit (see [Source archive](#source-archive)), upload it, and update `source-archive.txt`.
4. Check that each patch applies (`git -c core.autocrlf=false apply --check`).
5. Build locally for x64, arm64 and x86, also with `-Source archive`, and check that the built files are the ones listed in `.artifact-configuration.xml`, and that `crispembed-server` answers `/health` with the installed models.
6. Publish the three builds (`native\publish-prebuilt.ps1`, see [CI](#ci-appveyor)) and commit with the new `prebuilt\<arch>.sha256` files. The changed files invalidate the CI cache, so CI downloads the new build.
