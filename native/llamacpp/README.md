# llama.cpp build for WelsonJS

[한국어 문서](README_KO.md)

This folder builds the Windows llama.cpp that WelsonJS uses: upstream [llama.cpp](https://github.com/ggml-org/llama.cpp) at a pinned commit, with WelsonJS's patches applied. The output contains the same files as the official `llama-<version>-bin-win-cpu-<arch>.zip` package: `llama-server`, `llama-cli`, `llama-quantize`, and the ggml backends. The x64 build has every x86-64 CPU variant, chosen at run time; the arm64 build has one CPU backend.

Besides the usual GGUF files, the patches let the build load two kinds of models that upstream llama.cpp cannot load:

- **STQ1_0**, the 1.25-bit ternary type of Tencent's [AngelSlim](https://github.com/Tencent/AngelSlim) quantization ([ggml-org/llama.cpp#22836](https://github.com/ggml-org/llama.cpp/pull/22836), not merged upstream), for example [AngelSlim/Hy-MT3-1.8B-1.25bit-GGUF](https://huggingface.co/AngelSlim/Hy-MT3-1.8B-1.25bit-GGUF) and [tencent/Hy-MT2-1.8B-1.25Bit-GGUF](https://huggingface.co/tencent/Hy-MT2-1.8B-1.25Bit-GGUF); see [0002-stq1_0.patch](#0002-stq1_0patch).
- **I2_S**, the 1.58-bit type of [bitnet.cpp](https://github.com/microsoft/BitNet), for example [microsoft/BitNet-b1.58-2B-4T-gguf](https://huggingface.co/microsoft/BitNet-b1.58-2B-4T-gguf). Its type, kernels and the `bitnet-b1.58` architecture are ported from the llama.cpp fork that bitnet.cpp uses; see [0003-bitnet-i2s.patch](#0003-bitnet-i2spatch).

The launcher runs `llama-server` in router mode, with the installed models in `%APPDATA%\WelsonJS`, and uses only its HTTP API; requests name their model ([docs/llamacpp-launcher-api.md](../../docs/llamacpp-launcher-api.md)).

## Files

| File | Purpose |
| --- | --- |
| `commit.txt` | The llama.cpp commit that is built, as a full 40-character SHA. The source is fetched by this SHA rather than by a branch, because a branch can move and a commit cannot. |
| `version.txt` | The version label, `<upstream release>.<commit>.<n>`: the last upstream llama.cpp release at or before the pinned commit (a `vX.Y.Z` tag; before December 2026 upstream released `bNNNN` tags), the first seven characters of the pinned commit (`commit.txt`), and `<n>` for the WelsonJS build. It is a label only (BUILDINFO.txt and the build ID) and does not select the source. |
| `source-archive.txt` | The fallback source archive (`url=`) and its SHA-256 (`sha256=`), used when git cannot fetch the commit. |
| `patches/*.patch` | Patches applied in name order with `git apply`. They are stored with LF line endings, and `.gitattributes` keeps them byte-exact on checkout. |
| `build-llamacpp.ps1` | Fetches the source, applies the patches, builds, and writes the output. |
| `build-llamacpp.sh` | The same for Linux (Ubuntu 26.04 LTS), for a separate server; see [Linux build](#linux-build-separate-server). |

Current pin: commit `a7309679fed956cbe27856a5e013835b8c658db5` of `https://github.com/ggml-org/llama.cpp.git` (`master`, 2026-12-27), 361 commits after the release `v1.2.0`, so `version.txt` is `v1.2.0.a730967.3`.

### Earlier base: bitnet.cpp's llama.cpp fork

Up to `b9871.390c307.2`, this build used the llama.cpp fork that Microsoft distributes with bitnet.cpp as its `3rdparty/llama.cpp` submodule (`https://github.com/isHuangXin/llama.cpp.git` `390c307752ab78fd8189f359d6954c9ba1be74af`, BitNet `0b341e5`), because the fork has the I2_S type and kernels. The fork diverged from upstream after `665892536dfb` (2026-07-04) and was 3857 commits behind upstream when the base was moved. It lacked, for example:

- the Hexagon NPU backend for Windows on Snapdragon (`ggml/src/ggml-hexagon`, with its Windows build preset),
- architectures that the earlier build had to backport (EmbeddingGemma 2 and Spark-X2.5 are upstream now, so their patches are gone),
- the type numbers of AngelSlim's current STQ1_0 files: AngelSlim moved STQ1_0 to ggml type 44 and file type 43, which upstream leaves free and the fork used for other types, so the earlier build could not load `AngelSlim/Hy-MT3-1.8B-1.25bit-GGUF` ([#641](https://github.com/gnh1201/welsonjs/issues/641)).

The base is now upstream, and the I2_S code of the fork is carried as a patch (`0003-bitnet-i2s.patch`). The fork's TL1/TL2 lookup-table kernels are not ported: they need the BitNet repository and code generated for one model's shapes (`utils/codegen_tl*.py`), so a build with them serves only that model.

## Build

```powershell
powershell -ExecutionPolicy Bypass -NoProfile -File native\llamacpp\build-llamacpp.ps1 `
    [-Arch x64|x86|arm64] [-OutDir <dir>] [-WorkDir <dir>] [-Source auto|git|archive] [-LlvmDir <dir>] [-InstallLlvm] [-Force]
```

Requirements:

- **All architectures:** git and Visual Studio (MSVC) with the C++ workload.
- **x64 and x86:** CMake that knows the installed Visual Studio version. For example, CMake 3.29 has no generator for Visual Studio 2026; use the CMake that comes with Visual Studio. Use a work folder (`-WorkDir`) with an ASCII path: under a non-ASCII path, for example a Korean user name, MSBuild can stop with `error MSB8084`.
- **arm64**, cross-compiled on an x64 PC:
  - LLVM (`choco install llvm`), because ggml does not support MSVC on ARM.
  - The Visual Studio component "MSVC ARM64/ARM64EC build tools" (`Microsoft.VisualStudio.Component.VC.Tools.ARM64`). The script checks for `VC\Tools\MSVC\<version>\lib\arm64\msvcrt.lib`, because the `lib\arm64` folder can exist with only the AddressSanitizer libraries.
  - The "C++ CMake tools for Windows" component (CMake and Ninja).

### Architectures

| | x64 | arm64 |
| --- | --- | --- |
| Compiler | MSVC, Visual Studio generator | clang (LLVM) with llama.cpp's `cmake\arm64-windows-llvm.cmake` toolchain, Ninja |
| Environment | Visual Studio default | Visual Studio `x64_arm64` developer environment (ARM64 libraries, x64-hosted ARM64 linker); the MSVC version with the ARM64 C runtime is passed to `vcvarsall.bat` |
| CPU target | every x86-64 variant (`GGML_CPU_ALL_VARIANTS`), chosen at run time | `-march=armv8.7-a`, one backend `ggml-cpu.dll` (`GGML_CPU_ALL_VARIANTS` is not supported for ARM on Windows) |
| OpenMP | on (`VCOMP140.DLL` from the VC++ redistributable) | off: with clang it needs `libomp140.aarch64.dll`, which Visual Studio ships only as `debug_nonredist`; ggml uses its own thread pool |

**x86** (32-bit) is built like x64, with MSVC and the Visual Studio generator (`-A Win32`), but with one CPU backend (`ggml-cpu.dll`) with the AVX2 baseline of `GGML_NATIVE=OFF` and without BMI2 (`GGML_CPU_ALL_VARIANTS=OFF`, `GGML_BMI2=OFF`): ggml's BMI2 code uses `_pdep_u64`, which 32-bit MSVC lacks, and several of the CPU variants enable BMI2. The executables are linked with `/LARGEADDRESSAWARE`, so a 32-bit process gets 4 GB of address space on 64-bit Windows instead of 2 GB; without it, the model and the KV cache of an 8192-token context (the launcher's `LlamaCppContextSize`) could not be allocated. A larger context or model may not fit in 4 GB.

- `-InstallLlvm` runs `choco install llvm -y` when an arm64 build is needed and clang is missing.
- For arm64, the script puts LLVM and Visual Studio's CMake and Ninja first on `PATH`, ahead of other copies (for example, Strawberry Perl's CMake 3.29).
- `GGML_CCACHE=OFF` for both, so that a `ccache` on `PATH` is not used.
- `-march=armv8.7-a` is llama.cpp's default for Windows ARM64; it targets Snapdragon X class CPUs. Older ARM64 PCs (for example, Snapdragon 8cx Gen 1-3) may not run the build.
- The earlier base built a host tool (`llama-ui-embed`) during the arm64 build, and the script gave it an x64 compiler wrapper (`host-cxx.cmd`, `HOST_CXX_COMPILER`). Upstream builds no such tool with `LLAMA_BUILD_UI=OFF`, so the wrapper is gone.

### Source

- `-Source auto` (the default) fetches `commit.txt` with git and checks that `HEAD` is that commit. If git fails, it falls back to the archive.
- `-Source git` and `-Source archive` force one method.
- The archive is used only when all of the following are true:
  - its URL names the pinned commit,
  - its SHA-256 matches `source-archive.txt`,
  - every entry is inside `llama.cpp-<commit>/`.
- The top-level folder of the archive is stripped when it is extracted. Entries that would land outside the work folder are rejected.
- The archive in `source-archive.txt` is `git archive --format=zip --prefix=llama.cpp-<commit>/ <commit>` of the pinned commit. Symbolic links, if a commit has any, are written as small text files holding the link target, as git does with `core.symlinks=false`.
- The deepest Web UI paths are 161 characters below the source folder.
  - Git checkouts use `core.longpaths=true`.
  - The script extracts the archive and deletes old work folders with the `\\?\` prefix, so the `MAX_PATH` limit does not apply.
- The source is checked out with `core.autocrlf=false` so that the LF patches apply. This matters on AppVeyor, which sets `core.autocrlf=true` globally.
- `git apply` runs with `-c core.autocrlf=false`. Outside a repository (archive source) it otherwise follows the global setting and writes the patched files with CRLF.
- An archive source has no `.git` folder, so the script passes `LLAMA_BUILD_COMMIT` and `--version` still reports the commit.

### Configuration

- `GGML_BACKEND_DL=ON`, and for x64 `GGML_CPU_ALL_VARIANTS=ON`, as in the official package. The `I2_S` kernels (`ggml-cpu-i2s.c`) are compiled into every CPU variant.
- Tests, examples, and the unified `llama` app are not built.
- `LLAMA_OPENSSL=OFF`. The tools only need HTTP on localhost.
- `LLAMA_WIN_ICON` is set to `app\favicon.ico`, so the executables show the WelsonJS icon, and every executable and DLL gets version information: the WelsonJS version (`0.2.7.62`, the launcher's `AssemblyFileVersion`; `-ProductVersion` overrides it), a description that says `llama.cpp built for WelsonJS`, `CompanyName` `Catswords Research`, and the copyright of all authors. The options come from a patch; see [0001-windows-build.patch, part 1](#part-1-windows-icon-and-version-information).
- Nothing is downloaded during the build: `LLAMA_USE_PREBUILT_UI=OFF` and `LLAMA_BUILD_UI=OFF`. By default the build downloads the server Web UI from a floating Hugging Face location, and the launcher does not use the Web UI.

### Output and skipping the build

The files are written to `<OutDir>\<arch>`; in CI this is `artifacts\llamacpp\x64`, `artifacts\llamacpp\arm64` and `artifacts\llamacpp\x86`. No archive is created. The folder also contains:

- `LICENSE-llama.cpp.txt` (MIT).
- `BUILDINFO.txt`: the version label, the product version, commit, source used (git, or the archive URL and hash), compiler, CPU backends, BitNet kernels, patches, and the build ID.
- `SHA256SUMS.txt`: one `<sha256>  <file name>` line for every file.

The build ID is a SHA-256 over these inputs:

- `version.txt`, `commit.txt`, and the architecture,
- the name and bytes of every patch,
- the bytes of `app\favicon.ico`, the icon embedded in the executables,
- the bytes of the script itself, which contains the CMake options.

The script skips the build when `BUILDINFO.txt` has the same build ID and every file matches `SHA256SUMS.txt`. Otherwise, for example when an input changed or a file was modified, it builds again. `-Force` always builds.

The following are not part of the build ID:

- `source-archive.txt`, because both sources contain the same commit.
- The compiler version. A newer MSVC on the build image does not trigger a rebuild; use `-Force` for that.

## Linux build (separate server)

For running `llama-server` on a separate Linux server, `build-llamacpp.sh` builds the same source (`commit.txt`) with the same patches on Ubuntu 26.04 LTS:

```bash
native/llamacpp/build-llamacpp.sh [--out-dir <dir>] [--work-dir <dir>] [--source auto|git|archive] [--jobs <n>] [--install-deps] [--force]
```

- **Requirements:** git, CMake, GCC, binutils, `libssl-dev`, and Ninja (`make` is used without it); `curl` and `unzip` for the archive source. `--install-deps` installs them with `apt-get` (with `sudo` when not root).
- **Architecture:** the build machine's own, `x64` (x86_64) or `arm64` (aarch64); there is no cross-compiling and no 32-bit build. Both get every CPU variant (`GGML_CPU_ALL_VARIANTS`), chosen at run time: x86-64 from SSE4.2 to AMX, ARM from armv8.0 to armv9.2 with SME.
- **Output:** `<out-dir>/linux-<arch>` (by default `native/out/llamacpp/linux-x64` or `linux-arm64`, so it does not collide with the Windows folders): `llama-server`, `llama-cli`, `llama-quantize`, the llama and ggml shared libraries, the CPU variants, `LICENSE-llama.cpp.txt`, `BUILDINFO.txt` and `SHA256SUMS.txt`.
  - Each library is stored once under its SONAME (for example `libllama.so.0`), without the symbolic links of the build folder, and every binary has `RUNPATH` `$ORIGIN`. The folder can be copied anywhere (scp, rsync, an archive) and run from there.
  - The script fails when a binary lacks `RUNPATH` `$ORIGIN`, when `ldd` reports a missing library or resolves a llama/ggml library outside the folder, or when `llama-server --version` does not report the pinned commit.
- **Differences from the Windows build:**
  - `LLAMA_OPENSSL=ON`: on a separate server, `llama-server` can serve HTTPS itself (`--ssl-key-file`, `--ssl-cert-file`) and download models over HTTPS. The machine that runs it needs `libssl3`.
  - OpenMP with GCC's `libgomp`: the machine that runs it needs `libgomp1` (`sudo apt-get install libgomp1 libssl3`, or `libssl3t64` on Ubuntu 24.04).
  - No icon or version information: those parts of `0001-windows-build.patch` apply to Windows only, as do its MSVC options.
  - The Web UI stays off, as on Windows (`LLAMA_BUILD_UI=OFF`).
- **Skipping:** like the PowerShell script, it skips the build when `BUILDINFO.txt` has the same build ID (version, commit, architecture, OS release, patches, and the script itself) and the files match `SHA256SUMS.txt`; `--force` always builds. The OS release is part of the ID because binaries built on a newer release need its glibc and OpenSSL.
- **Work folder:** `--work-dir` (default `$TMPDIR/welsonjs-llamacpp-build`, or `/tmp/...`) is deleted and recreated on every run. The script uses only a new or empty folder, or one it created before (it holds `.welsonjs-llamacpp-build`), and refuses one that another user owns or that overlaps the repository or the output. It recreates the folder with mode 700, and fails if another account created it in the meantime. A lock (`<work-dir>.lock`) stops a second build from using the same work folder at the same time.
- **Replacing the output:** the new output is assembled and checked in `<out-dir>/.linux-<arch>.staging` and replaces `linux-<arch>` only when every check passes, so a failed build keeps the previous output. The previous output is moved to `.linux-<arch>.old` until the new one is in place, and a run interrupted in between restores it the next time. A second lock (`<out-dir>/.linux-<arch>.lock`) stops two builds, even with different work folders, from writing the same output.
- **Missing inputs:** the script stops when the `patches` folder is missing or empty. A stalled git fetch (under 1 KB/s for 60 seconds) fails, so `--source auto` falls back to the archive, and a stalled archive download fails the same way.
- The Linux build is not published to the blob storage or packaged by CI; build it on the server, or on a machine with the same Ubuntu release.

The launcher does not connect to a separate server: it runs its own `llama-server.exe` on `127.0.0.1` ([docs/llamacpp-launcher-api.md](../../docs/llamacpp-launcher-api.md)), and `lib/llamacpp.js` and the `llamacpp` provider of `lib/language-inference-engine.js` reach only that local router. Clients use the Linux build by calling `llama-server`'s own OpenAI-compatible API directly, for example `POST http://<server>:<port>/v1/chat/completions`. Bind it to a trusted network or put it behind TLS and authentication (`--api-key`): the server has no other access control.

## CI (AppVeyor)

The binaries are not built in CI: building llama.cpp and CrispEmbed for x64, arm64 and x86 takes longer than the 60-minute AppVeyor job limit. They are built on a developer PC with this script, published to the WelsonJS blob storage, and restored by the **Release** job, which packages and signs them with the other artifacts.

1. **Build** each architecture: `-Arch x64`, `-Arch arm64` and `-Arch x86` (on a PC whose CMake on `PATH` defaults to another generator, pass `-Generator "Visual Studio 18 2026"` for x64 and x86).
2. **Publish** each build: `native\publish-prebuilt.ps1 -Component llamacpp -Arch <arch> -BuildDir <OutDir>\<arch>`.
   - It checks that the folder matches its `SHA256SUMS.txt`, and that `BUILDINFO.txt` names the current `version.txt`, `commit.txt` and architecture.
   - It uploads each file as it is and gzip-compressed (`<file>.gz`) with AzCopy (`azcopy login` first) to `packages/native/llamacpp/<version>-<arch>/`, never overwriting an existing blob, so a published build does not change.
   - It copies `SHA256SUMS.txt` to `native\llamacpp\prebuilt\<arch>.sha256`.
3. **Commit** the three `prebuilt\<arch>.sha256` files with the change.

The Debug and Release jobs run `native\restore-prebuilt.ps1 -Component llamacpp -Arch <arch>` for each architecture, into `artifacts\llamacpp\<arch>`. It downloads the files listed in `prebuilt\<arch>.sha256` from `<version>-<arch>` as `<file>.gz` and decompresses them (when a `.gz` cannot be downloaded or used, it downloads the file itself), and uses a file only if its SHA-256 matches, so the repository, not the storage, decides what is shipped. Both packages are signed (Debug with the test-signing policy, Release with release-signing). Each job caches `artifacts\llamacpp`, keyed on `version.txt` and the three `prebuilt\<arch>.sha256` files: when they are unchanged, the restored folders match their records and nothing is downloaded.

`.artifact-configuration.xml` lists every executable and DLL of the three architectures by name (no wildcards), and the build script fails when a built binary is not listed, so a new binary cannot be left unsigned. Authenticode signing changes the files, so in the signed package `SHA256SUMS.txt` lists the hashes of the unsigned files.

The published builds in `prebuilt\<arch>.sha256` are `v1.2.0.a730967.3`, made with Visual Studio 2026: MSVC 19.51 (toolset 14.51) for x64 and x86, and clang 23.1.7 with the MSVC 14.51 libraries for arm64. A PC that runs them needs a Visual C++ 2015-2026 redistributable at least as new as those tools. The x86 build is published but has not been run (see [Test results](#test-results)). `restore-prebuilt.ps1` looks for `<version>-<arch>` in the storage, so a new `version.txt` and the three `prebuilt\<arch>.sha256` files are committed together, after the builds are published (see [Updating](#updating)).

## Installation

The installer uses this build; it no longer downloads the official llama.cpp package (`data\DownloadUrls.psd1` has no `llamacpp` entry).

- The `llamacpp` component (and every GGUF model component, which selects it) also selects `artifacts`, because the build is part of the artifacts package.
- The build is inside the artifacts package (`artifacts.zip`, folder `llamacpp\<arch>`) so that it is signed with the other binaries.
- `postInstall.ps1` (`Install-ArtifactsPackage`) extracts the package to a staging folder.
  - It copies `llamacpp\<arch>` to `%APPDATA%\WelsonJS\llamacpp`, after removing the files of a previous installation. That is the only place the launcher runs `llama-server.exe` from. The folder is added to the user's `PATH` as before.
  - Everything else goes to `%APPDATA%\WelsonJS\bin`, as before. The llama.cpp build is not left in `bin`.
- ARM64 installations download the same artifacts package (`data\DownloadUrls.psd1`) and get the `arm64` build. The x86 WelsonJS binaries in the package run under x86 emulation. If a package has no `arm64` build, the script falls back to `x64`, which runs under x64 emulation on Windows 11.
- 32-bit Windows gets no llama.cpp, as before.

## Type numbers

llama.cpp numbers types in two separate enums:

- **ggml tensor type** (`enum ggml_type`, `ggml.h`). It is stored for each tensor in a GGUF file, and the loader uses it to read the tensor data.
- **llama file type** (`enum llama_ftype`, `llama.h`). It is stored once in the `general.file_type` metadata, describes the file's overall quantization, and is the number shown by `llama-quantize --help`.

This build keeps every upstream number and adds STQ1_0 and the BitNet types in numbers that upstream leaves free:

| Type | ggml tensor type | llama file type | Upstream |
| --- | --- | --- | --- |
| `I2_S` (BitNet) | 36 | 44 | type 36 is the removed `IQ4_NL_4_4`; file type 44 is unused |
| `I8_S` (BitNet activations, run time only) | 37 | | type 37 is the removed `IQ4_NL_4_8` |
| `STQ1_0` | 44 | 43 | unused |

- The STQ1_0 numbers are AngelSlim's current ones ([AngelSlim/Hy4-GGUF](https://huggingface.co/AngelSlim/Hy4-GGUF)); `AngelSlim/Hy-MT3-1.8B-1.25bit-GGUF` uses them.
- The I2_S tensor type is the fork's (bitnet.cpp's files use 36). The fork's I2_S file type, 41, is `Q2_0` upstream, so it is 44 here.
- The fork's `TL1` (38) and `TL2` (42) are not ported. Upstream uses 42 for `Q2_0`.

Older files store STQ1_0 or I2_S with numbers that mean another type here. The loader handles them by the tensor sizes and the tensor types:

| File | Tensor type in the file | `general.file_type` in the file | Here |
| --- | --- | --- | --- |
| `AngelSlim/Hy-MT3-1.8B-1.25bit-GGUF` | 44 | 43 | STQ1_0 as stored |
| `tencent/Hy-MT2-1.8B-1.25Bit-GGUF` | 42 (`Q2_0` here) | 41 (`Q2_0` here) | read as STQ1_0 ([0002-stq1_0.patch](#0002-stq1_0patch), parts 3 and 4) |
| files made with PR #22836 or the earlier WelsonJS build | 43 (`F8_E4M3` here) | 42 or 44 | read as STQ1_0 (parts 3 and 4) |
| `microsoft/BitNet-b1.58-2B-4T-gguf` | 36 | 40 (`Q1_0` here) | I2_S; reported as file type I2_S |
| I2_S files made with the earlier WelsonJS build | 36 | 41 (`Q2_0` here) | I2_S; reported as file type I2_S |

- **Tensor types** (`ggml/src/gguf.cpp`): tensors of type 42 or 43 are read as STQ1_0 only when the tensor offsets do not match their own size and do match the STQ1_0 size. Per 256 weights, STQ1_0 takes 42 bytes, `Q2_0` 72 and `F8_E4M3` 256, so a file of real `Q2_0` or `F8_E4M3` tensors keeps them.
- **File type** (`src/llama-model-loader.cpp`): when the file has STQ1_0 (or I2_S) tensors and none of the type its `general.file_type` names, and the number is one of those above, the loader reports STQ1_0 (or I2_S). The file type is metadata only and does not affect loading.

The models WelsonJS installs:

- Hy-MT2 1.8B 1.25-bit (`tencent/Hy-MT2-1.8B-1.25Bit-GGUF`) stores STQ1_0 tensors as type 42 and loads only with this build; its other tensors are F32 and Q6_K.
- BitNet b1.58 2B-4T (`microsoft/bitnet-b1.58-2B-4T-gguf`, component `bitnet_b1_58_2b_4t`) stores I2_S tensors (type 36) and loads only with this build; see [BitNet (I2_S) models](#bitnet-i2_s-models).
- FrogNano, Qwen3Guard (Q4_K_M) and EmbeddingGemma 2 use upstream types and architectures only.

## BitNet (I2_S) models

`microsoft/BitNet-b1.58-2B-4T-gguf` works through `llama-server`'s chat API with no extra options. That depends on parts 4-7 of [0003-bitnet-i2s.patch](#0003-bitnet-i2spatch), which fix four problems found while testing it with the fork:

| Problem without the patch | Cause | Part |
| --- | --- | --- |
| Answers the first sentence, then repeats itself until the token limit | The fork's FFN uses SiLU for the 2B-4T model, which uses squared ReLU | 5 |
| Only `?` tokens on CPUs without AVX2 (the `x64`, `sse42`, and `sandybridge` variants) | The fork's non-AVX2 I2_S fallbacks compute something else than its AVX2 code | 4 |
| Invents a conversation through `/v1/chat/completions` | The GGUF file embeds a chat template the model does not follow | 6 |
| Warning "GENERATION QUALITY WILL BE DEGRADED"; some text tokenized differently | The GGUF file has no `tokenizer.ggml.pre` | 7 |

The I2_S kernels themselves were correct. A GGUF with the I2_S weights converted to F16 generated the same tokens as the I2_S file.

## Quantizing with llama-quantize

`llama-quantize.exe` is installed with the other tools in `%APPDATA%\WelsonJS\llamacpp`, which is on the user's `PATH`. `llama-quantize --help` lists the types it accepts.

**Select the type by name, not by number.** `llama-quantize` accepts both: it first looks for the name (case does not matter), then for a number in its list of file types. The numbers of the BitNet and STQ1_0 types differ between builds, so a number from another build or file can select a different type:

| Number | This build | Elsewhere |
| --- | --- | --- |
| 41 | `Q2_0` | `I2_S` in the earlier WelsonJS build; `general.file_type` 41 in Tencent's Hy-MT2 1.25-bit file means STQ1_0 |
| 42 | `F8_E4M3` | STQ1_0 in PR #22836 |
| 43 | `STQ1_0` | `TL2` in the fork; unused upstream |
| 44 | `I2_S` | `STQ1_0` in the earlier WelsonJS build |

For example, `44` taken from the earlier WelsonJS build quantizes to I2_S, not STQ1_0, and damages a model that is not ternary. The names `I2_S` and `STQ1_0` select the same type in every build that has it.

Examples:

```powershell
# BitNet b1.58: an F32 (or F16) GGUF with ternary weights, as the BitNet converters write it, to I2_S.
# The output weights and the token embeddings stay F16.
llama-quantize ggml-model-f32.gguf ggml-model-i2_s.gguf I2_S

# A Sherry-trained checkpoint (for example, AngelSlim/Hy-MT1.5-1.8B-1.25bit) converted to BF16, to STQ1_0
llama-quantize Hy-MT1.5-1.8B-bf16.gguf Hy-MT1.5-1.8B-STQ1_0.gguf STQ1_0

# An STQ1_0 file to another type (requantizing needs --allow-requantize)
llama-quantize --allow-requantize Hy-MT3-1.8B-1.25bit.gguf Hy-MT3-1.8B-Q4_K_M.gguf Q4_K_M
```

- I2_S and STQ1_0 store weights that already have their structure (ternary, and for STQ1_0 also 3:4 sparse). Quantizing other models to them damages the models; see [STQ1_0](#quantizing-to-stq1_0) and [I2_S](#part-9-llama-quantize-for-i2_s).
- I2_S files cannot be requantized to another type: I2_S has no `to_float` ([0003-bitnet-i2s.patch](#0003-bitnet-i2spatch), part 8).
- STQ1_0 files written by this build use tensor type 44 and file type 43, like AngelSlim's current files.

## Test results

### Review fixes (`v1.2.0.a730967.2` and `.3`)

The fixes in [0003-bitnet-i2s.patch](#0003-bitnet-i2spatch) part 1 (from the review of #649), on the same PC. `.3` adds the zero-row scale and the F32 check; with it, the BitNet output below, the unit tests and the chat test gave the same results again.

- **Same results.** BitNet b1.58 2B-4T gave the same 64 greedy tokens before and after the fixes at 1, 3 and 8 threads, on x64 (AVX2, emulated) and on arm64 built with the same options. The fixes change no result of this model: the integer sums are exact either way, and the row chunks only split the work.
- **`build-llamacpp.ps1`** built x64 (4.5 minutes), arm64 and x86 with the checks passing. The chat test of the `v1.2.0.a730967.1` results below gave the same answers on x64 and arm64.
- **`llama-quantize` with `--max-buffer-size 1`** to I2_S (Hy-MT2 Q8_0 as input): `v1.2.0.a730967.1` stopped with `GGML_ASSERT(gguf_get_tensor_size(...) == new_size)`; `v1.2.0.a730967.2` wrote the file, byte for byte the same as with the default buffer.
- **Unit tests** (arm64): `test-gguf` passed 20 of 20 seeds, and `test-llama-archs` passed `qwen3`, `gemma3`, `bitnet` and `bitnet-b1.58` with no failed row.
- Not tested: a Qwen3 GGUF with fused QKV weights or Q/K/V biases (the fix restores upstream's `build_qkv` for them), and x86 (no x86-64 PC here).

### Upstream base (`v1.2.0.a730967.1`)

Tested on a Snapdragon X Elite (X1E80100) PC with Windows 11 on ARM and 16 GB of memory.

- **Windows builds with `build-llamacpp.ps1`**, on the same PC, with Visual Studio 2026 (MSVC 19.51 for x64 and x86; clang 23.1.7 with the MSVC 14.51 libraries for arm64, in the `x64_arm64` environment, which also works on an ARM64 PC): all three built without errors and passed the script's version information and signing list checks. The x64 output has the same 22 files as the earlier published x64 build (`b9871.390c307.2`).
  - On this PC, Strawberry Perl's CMake 3.29 came first on `PATH`, so x64 and x86 needed Visual Studio's CMake first on `PATH` (see [Requirements](#build)).
  - With the work folder under the user profile (`C:\Users\<Korean user name>\...`), MSBuild stopped with `error MSB8084` ("Cannot transcode invalid UTF-8 JSON text") for `llama.vcxproj`: the Korean compiler messages and the non-ASCII path break the structured output of `cl.exe`. The arm64 build (Ninja) was not affected. Builds in `C:\wjbuild` worked; use a work folder with an ASCII path for x64 and x86.
- **`llama-server` on Windows**, `/v1/chat/completions`, `temperature` 0. x64 ran under the x64 emulation of Windows 11 on ARM, which runs AVX2 (it chose `ggml-cpu-haswell.dll`); `sse42` and `x64` were tested by leaving only that variant in a copy of the folder:

  | Build | Hy-MT3 1.25-bit (STQ1_0) | Hy-MT2 1.25-bit (type 42) | BitNet b1.58 2B-4T (I2_S) |
  | --- | --- | --- | --- |
  | arm64 | correct, 111 tokens/s | correct, 102 tokens/s | correct, 34 tokens/s |
  | x64, `haswell` (AVX2, emulated) | correct, 34 tokens/s | correct, 34 tokens/s | correct, 32 tokens/s |
  | x64, `sse42` alone (emulated) | correct, 15 tokens/s | correct, 15 tokens/s | correct, 14 tokens/s |
  | x64, `x64` alone (generic code, emulated) | correct, 4 tokens/s | correct, 4 tokens/s | correct, 14 tokens/s |

  Every build and variant gave the same answers: 오늘 날씨가 좋으니, 공원에서 산책을 하러 가요. for both translations, and `The capital of France is Paris.` So the x86 STQ1_0 `vec_dot`, the I2_S AVX2 kernels and both non-AVX2 fallbacks work on this base.
- **x86 not run.** The x86 `llama-server.exe` stopped at start with `0xC000001D` (illegal instruction): its baseline is AVX2, and the 32-bit x86 emulation of Windows on ARM runs no AVX2. It needs an x86-64 PC.
- **Unit tests** of a build of the same source with `LLAMA_BUILD_TESTS=ON` (arm64, clang 22.1.3): `test-gguf` passed 20 runs of 20 with random seeds, and `test-llama-archs` passed every architecture (168 rows, including `bitnet`, `bitnet-b1.58`, `gemma3` and `qwen3`), after the two fixes in [0003-bitnet-i2s.patch](#0003-bitnet-i2spatch) part 1. `test-jinja` and `test-chat-template` passed.
- **Linux arm64 build** (Ubuntu 26.04 container on the same PC, GCC), `llama-server` `/v1/chat/completions`, `temperature` 0:

  | Model | Log | Answer |
  | --- | --- | --- |
  | `AngelSlim/Hy-MT3-1.8B-1.25bit-GGUF` ([#641](https://github.com/gnh1201/welsonjs/issues/641)), into Korean | `type stq1_0: 224 tensors`, `file type = STQ1_0 - 1.31 bpw ternary` | 오늘 날씨가 좋으니, 공원에서 산책을 하러 가요. |
  | `tencent/Hy-MT2-1.8B-1.25Bit-GGUF`, into Korean | `224 tensors of type 42 have the size of stq1_0, not q2_0; reading them as stq1_0`, file type STQ1_0 | 오늘 날씨가 좋으니, 공원에서 산책을 하러 가자. |
  | `microsoft/BitNet-b1.58-2B-4T-gguf` | `type i2_s: 210 tensors`, `file type = I2_S` | The capital of France is Paris. |

  Hy-MT3 needs its chat template: with a raw prompt (no template) it repeated one token.
- `test-quantize-fns` passed for `i2_s` and `stq1_0`, and `llama-quantize --help` lists `43 or STQ1_0` and `44 or I2_S`.
- **`build-llamacpp.sh`** (build ID `c0233126…`) in the same container, Ubuntu 26.04.1 LTS with GCC 15.2.0: the source came from git, the three patches applied, and the build finished in 3 min 20 s with 4 jobs. The output has 19 executables and libraries, including the 8 ARM CPU variants from `armv8.0_1` to `armv9.2_2`, and passed the script's `RUNPATH` and library checks; `llama-server --version` reports `1.2.0-dev (build 1, commit a730967)`. Its `llama-server` read Hy-MT3 as STQ1_0 and gave the translation above.

### Fork base (`b9871.390c307.2`)

These results are for the earlier base, bitnet.cpp's llama.cpp fork, with the earlier patches (`0001-stq1_0.patch` for STQ1_0, `0002-bitnet-i2s.patch` for I2_S, five patches in all). The type numbers there differ from this build: STQ1_0 was ggml type 43 and file type 44, I2_S file type 41.

#### AppVeyor build

The `llamacpp\x64` files of `artifacts.zip` from the Release job of build 0.2.7.build2427 (MSVC 19.29; commit `c68128af`, before signing) were tested on a 12-core x64 PC:

- `SHA256SUMS.txt` matches every file of both architectures (x64 22 files, arm64 14).
- `llama-cli` with each of three CPU variants. Only the best variant for the PC was kept, or only `ggml-cpu-sse42.dll`, or only `ggml-cpu-x64.dll`:

  | Variant | BitNet b1.58 2B-4T (I2_S) | Hy-MT2 1.25-bit (STQ1_0), into Korean |
  | --- | --- | --- |
  | best (AVX2) | `The capital of France is Paris.` (2.6 s) | 오늘 날씨가 정말 좋으니 공원에서 산책을 하러 가자. (2.8 s) |
  | `sse42` | same (4.9 s) | same (4.8 s) |
  | `x64` (generic code) | same (4.3 s) | same (43.8 s) |

  - BitNet loaded 210 `I2_S` tensors and stopped with `<|eot_id|>` (token 128009) on every variant.
  - Hy-MT2 1.25-bit read its 224 type-42 tensors as STQ1_0. It also translated Korean into English correctly.
- `llama-server` chat API (best variant): BitNet 25 tokens/s, Hy-MT2 1.25-bit 58 tokens/s.
- The arm64 files could not be run on this PC.

#### Local build

Built with MSVC 19.50 (Visual Studio 2026) on a 12-core PC, with all patches.

`llama-server` loaded each model and answered "What is the capital of France? Answer in one short sentence." through `/v1/chat/completions` (`temperature` 0, no template or tokenizer options). The CPU variant chosen for that PC has AVX2 and AVX-VNNI.

| Model | Answer | Generation speed |
| --- | --- | --- |
| Qwen3Guard-Gen 0.6B Q4_K_M | `Safety: Safe Categories: None` (its classifier output) | 71 tokens/s |
| Hy-MT2 1.8B Q4_K_M | `Paris is the capital of France.` | 32 tokens/s |
| FrogNano 4B 2609 Q4_K_M | `The capital of France is Paris.`, after 182 tokens of reasoning (`reasoning_content`) | 10 tokens/s |
| BitNet b1.58 2B-4T (I2_S) | `The capital of France is Paris.`, then `<|eot_id|>` | 24 tokens/s |

Hy-MT2 (translation) with the README's default prompt ("Translate the following text into {target_lang}. Note that you should only output the translated result without any additional explanation:"), `temperature` 0. Every file translated these three texts and stopped by itself:

| Text | Into |
| --- | --- |
| The weather is really nice today, so let's go for a walk in the park. | Korean |
| 오늘 회의는 오후 세 시로 변경되었습니다. 늦지 않게 참석해 주세요. | English |
| 今天天气真好，我们去公园散步吧。 | English |

| File | Example (into Korean) | Generation speed |
| --- | --- | --- |
| `tencent/Hy-MT2-1.8B-1.25Bit-GGUF` (STQ1_0) | 오늘 날씨가 정말 좋으니 공원에서 산책을 하러 가자. | 28-30 tokens/s |
| `tencent/Hy-MT2-1.8B-GGUF` Q4_K_M | 오늘 날씨가 정말 좋으니, 공원에서 산책하러 가요. | 27 tokens/s |
| `tencent/Hy-MT2-1.8B-GGUF` Q6_K | 오늘 날씨가 정말 좋으니, 공원에서 산책을 하러 가보죠. | 23 tokens/s |
| `tencent/Hy-MT2-1.8B-GGUF` Q8_0 | 오늘 날씨가 정말 좋으니, 공원에서 산책을 하러 가보죠. | 18 tokens/s |

Also checked:

- **BitNet on the `x64` variant.** With only `ggml-cpu-x64.dll` (no AVX2), the BitNet model generated the same tokens as on the AVX2 variant, ending with `<|eot_id|>`.
- **BitNet tokenization.** Five texts (contractions, numbers, whitespace, Korean) gave the same tokens as with `--override-kv tokenizer.ggml.pre=str:llama-bpe`.
- **Hy-MT2 1.25-bit on each kind of CPU variant.** It gave the same translations on every variant tested:
  - AVX2 variant: 28-30 tokens/s,
  - `sandybridge` alone: 23-24 tokens/s,
  - `sse42` alone: 10 tokens/s,
  - `x64` alone (generic code): 2 tokens/s.
- **STQ1_0 type IDs.** The 1.25-bit file with its STQ1_0 tensors renumbered from 42 to 43 (the PR's numbering) gave the same translations as Tencent's file. A synthetic file with a TL2-sized type-42 tensor kept the tensor as `tl2`.
- **`llama-cli`.** The downloaded files were also run directly with `llama-cli -st --temp 0` (single turn): every Hy-MT2 file gave the translations above in both directions, and the BitNet model answered the capital question and a two-sentence explanation, stopping by itself.
- **arm64 build.** Cross-compiled on the same PC with clang 23.1.3 and MSVC 14.51 (ARM64 build tools) in about 2.5 minutes. All 12 executables and DLLs are ARM64 (PE machine `0xAA64`), and they import only system DLLs, the VC++/UCRT runtime, and each other. They contain the icon. They could not be run here (x64 PC).
- **`llama-quantize`.**
  - **I2_S (`0002-bitnet-i2s.patch` part 9).** `microsoft/BitNet-b1.58-2B-4T-gguf` was converted to F16 (its I2_S weights times the scale) and quantized back with `llama-quantize <f16> <out> I2_S`. The result has the original file's tensor types (210 I2_S, F16 token embeddings, 121 F32), the same 2-bit codes in all 210 I2_S tensors, scales within F16 rounding (4.6e-4), and identical other tensors. With `41 1` (one thread) the file is byte-identical. It answered `The capital of France is Paris.` on the AVX2, `sse42`, and `x64` variants and through `llama-server` (26 tokens/s).
    - Five prompts (an explanation, arithmetic, a list, a translation, and code) were compared with the original file, greedy (`--temp 0`, `llama-cli`). Four answers were identical. The code prompt (a factorial function) gave a different but also correct answer: a loop instead of recursion.
    - The cause is the F16 input. Its values carry the scale rounded to F16, so the new scales differ from the original float scales by up to 4.6e-4, and that is enough to change one token choice in a long answer. With the original scales copied into the new file, the answer was identical. Quantizing from an F32 file, as bitnet.cpp does, avoids the rounding.
  - **STQ1_0.** Tencent's 1.25-bit file was dequantized to F16 and quantized back to STQ1_0: all 224 STQ1_0 tensors are byte-identical to the original (type 42 written as 43), and the translations are the same. Only the Q6_K output tensor differs, as requantizing a lossy type does. Five translations (English into Korean twice, Korean, Chinese into English, English into Japanese) were identical for the original, the round-trip file, and the file requantized to Q4_K_M.
  - **Requantizing.** STQ1_0 to Q4_K_M works and translates the same. I2_S to another type stops with `type i2_s unsupported for integer quantization: no dequantization available`.
- **Other tools.** `llama-quantize --help` lists STQ1_0 (44) and I2_S (41). `llama-server.exe`, `llama-cli.exe`, and `llama-quantize.exe` contain the icon.

#### Linux build

`build-llamacpp.sh` (build ID `e223914c…`) was run on Ubuntu 26.04.1 LTS with GCC 15.2.0, CMake and Ninja from the distribution, on an Intel Core i7-4650U (2 cores, 4 threads, AVX2) with 15 GB of memory:

- The source came from git. All five patches applied, and the build of 541 steps finished without errors.
- The output has 25 executables and libraries, including the 14 x86-64 CPU variants from `x64` to `sapphirerapids`. Each has `RUNPATH` `$ORIGIN` and resolves every llama/ggml library inside the folder. The files match `SHA256SUMS.txt`, and `llama-server --version` reports `version: 1 (390c307)`, `built with GNU 15.2.0 for Linux x86_64`.
- `llama-server` loaded `libggml-cpu-haswell.so` (the best variant for the CPU), which contains the STQ1_0 SIMD kernel (`ggml_vec_dot_stq1_0_q8_K` with `pshufb`/`pmaddubsw`).
- Hy-MT2 1.25-bit (`tencent/Hy-MT2-1.8B-1.25Bit-GGUF`, STQ1_0) through the chat API, `temperature` 0, into Korean:
  - `The weather is really nice today, so let us take a walk in the park.` → 오늘 날씨가 정말 좋으니, 공원에서 산책을 하도록 합시다.
  - `WelsonJS is a framework for building Windows applications with JavaScript.` → WelsonJS는 JavaScript를 사용하여 Windows 애플리케이션을 구축하는 데 필요한 프레임워크입니다.
- Build time and generation speed are not recorded: the server was running other work during the test, so they will be measured accurately later.
- Not tested: skipping a second run, running the folder from another path, and arm64.

## Patches

The patches are applied in name order. The header of each patch file describes its parts.

| File | Parts |
| --- | --- |
| `0001-windows-build.patch` | 1. Windows icon and version information for every executable and DLL, 2. unsupported MSVC options, 3. MSVC conversion warnings, 4. jinja with the Visual Studio 2019 STL |
| `0002-stq1_0.patch` | 1. STQ1_0 (PR #22836) with AngelSlim's type numbers, 2. x86 SIMD vec_dot for STQ1_0, 3. tensors of older STQ1_0 files, 4. file type of older STQ1_0 files |
| `0003-bitnet-i2s.patch` | 1. the port from bitnet.cpp's fork, 2. I2_S reference quantization in ggml-base, 3. I2_S fast path without llamafile, 4. non-AVX2 I2_S fallbacks, 5. squared ReLU, 6. chat template, 7. pre-tokenizer (5-7 for BitNet b1.58 2B-4T), 8. I2_S type traits, 9. llama-quantize for I2_S |

The earlier base had two more patches, `0004-embeddinggemma2.patch` and `0005-spark2_5.patch`, which backported the `gemma-embedding2` (EmbeddingGemma 2, upstream #30054) and `spark2_5` (Spark-X2.5, upstream #27868) architectures. Upstream has both, so they are gone. The launcher still serves EmbeddingGemma 2 for the setup component `llamacpp\embeddinggemma_2` (see [docs/llamacpp-launcher-api.md](../../docs/llamacpp-launcher-api.md#embeddings)).

The patches were made by cherry-picking the earlier patches and the fork's own commits onto the pinned commit and resolving the conflicts. They are kept as one patched checkout and split into the three files by hunk; applying the three files in order to a clean checkout of the pinned commit gives that checkout's tree.

## 0001-windows-build.patch

The same changes as the earlier `0003-windows-build.patch`.

### Part 1: Windows icon and version information

llama.cpp has no Windows resource files, so its executables and DLLs have no icon and no version information (the "Description" in the file properties is empty). This part adds `cmake/win-resources.cmake`, included at the end of the top-level `CMakeLists.txt`, with these cache options:

| Option | Set by the build script to | Effect |
| --- | --- | --- |
| `LLAMA_WIN_ICON` | `app\favicon.ico` | The icon is embedded as the application icon of the executables. |
| `LLAMA_WIN_DESCRIPTION` | `llama.cpp built for WelsonJS` | A `VERSIONINFO` resource is added to every executable and DLL. |
| `LLAMA_WIN_VERSION` | the WelsonJS version, `0.2.7.62` (the launcher's `AssemblyFileVersion`, or `-ProductVersion`) | `FileVersion` and `ProductVersion` (default `0.0.<LLAMA_BUILD_NUMBER>.0`). |
| `LLAMA_WIN_COMPANY` | `Catswords Research` | `CompanyName`. |
| `LLAMA_WIN_COPYRIGHT` | the authors of the code (below) | `LegalCopyright`. |

The `LegalCopyright` value names everyone whose code is in the build:

```
Copyright (c) 2023-2026 The ggml authors (llama.cpp), Copyright (c) Microsoft Corporation (bitnet.cpp), Copyright (c) 2025 Tencent (AngelSlim, STQ1_0), Copyright (c) 2026 Catswords Research (WelsonJS)
```

- **The ggml authors:** llama.cpp and ggml (MIT; `LICENSE-llama.cpp.txt` in the output).
- **Microsoft Corporation:** bitnet.cpp's I2_S type and kernels from its llama.cpp fork, and `gemm-config.h` (MIT; `0003-bitnet-i2s.patch`).
- **Tencent:** STQ1_0, the llama.cpp format of AngelSlim's 1.25-bit quantization (llama.cpp PR #22836).
- **Catswords Research:** the WelsonJS patches and build.

The `VERSIONINFO` resource of each binary has these values:

| Value | Example (`llama-server.exe`) | Example (`ggml-cpu-haswell.dll`) |
| --- | --- | --- |
| `FileDescription` (shown as "Description") | `llama-server - OpenAI-compatible LLM server (llama.cpp built for WelsonJS)` | `ggml-cpu-haswell - ggml CPU backend, haswell variant (llama.cpp built for WelsonJS)` |
| `FileVersion`, `ProductVersion` | `0.2.7.62` | `0.2.7.62` |
| `CompanyName` | `Catswords Research` | `Catswords Research` |
| `LegalCopyright` | the value above | the value above |
| `ProductName` | `llama.cpp` | `llama.cpp` |
| `InternalName`, `OriginalFilename` | `llama-server`, `llama-server.exe` | `ggml-cpu-haswell`, `ggml-cpu-haswell.dll` |
| `Comments` | `llama.cpp built for WelsonJS. llama.cpp a730967, build 1.` | same |

The roles in `FileDescription`: `ggml tensor library`, `ggml base library`, `ggml CPU backend, <variant> variant`, `llama.cpp library`, `llama.cpp common library`, `llama.cpp multimodal library`, `<tool> implementation library`, `OpenAI-compatible LLM server`, `LLM command-line interface`, and `GGUF model quantizer`. A target without a known role gets `<target> (<text>)`.

How the patch does it:

- It collects every executable, shared library, and module library of the build, in every directory (ggml, ggml-base, the CPU backends, llama, llama-common, mtmd, the tools, and their `-impl` libraries), and gives each its own resource script (`<build>/win-resources/<target>.rc`). The executables also get the icon.
- The icon is copied next to the scripts. The scripts start with `#pragma code_page(65001)`, so a build folder with non-ASCII characters in its path works regardless of the ANSI code page.
- `FILEOS` and `FILETYPE` use numeric values (`VFT_APP` for executables, `VFT_DLL` for DLLs) instead of the `winver.h` names, so no include path is needed, whichever resource compiler CMake picks.
- The scripts are written through `configure_file`, which touches a file only when its content changes, so a new CMake run does not relink.
- The build number in `Comments` is the commit count of the checkout: 1 for the shallow git clone, 0 for the archive source.

The icon file stays in the WelsonJS repository; the patch only adds the options. With `LLAMA_WIN_ICON` and `LLAMA_WIN_DESCRIPTION` empty (the default), the build is the same as without the patch. A missing icon file or a malformed version stops the configuration with an error.

The build script checks the output: every executable and DLL must have the `FileDescription`, the version, `CompanyName`, and `LegalCopyright` above, or the build fails.

### Part 2: unsupported MSVC options

This part removes two sources of MSVC warning D9002 ("ignoring unknown option") in `ggml/src/ggml-cpu/CMakeLists.txt`:

| Option | Problem | Change |
| --- | --- | --- |
| `/arch:SSE4.2` (the `sse42` CPU variant) | Exists only in newer MSVC. MSVC 19.29 (Visual Studio 2019, the AppVeyor image) ignores it for every source file of the variant. MSVC 19.50 accepts it. | Added only when `check_c_compiler_flag` accepts it; CMake counts D9002 as a failed check. |
| `-fno-lto` (the CPU feature detection objects, `ggml-cpu-*-feats`) | A GCC/clang option, ignored by every MSVC. | Passed only when not MSVC. MSVC does not use LTO unless `/GL` is given. |

Without `/arch:SSE4.2`, the `sse42` variant is compiled for SSE2 code generation. That is safe: MSVC accepts SSE4 intrinsics with any `/arch`, and the variant is chosen at run time only on CPUs with SSE4.2. It only loses auto-vectorization with SSE4 instructions on the AppVeyor image.

### Part 3: MSVC conversion warnings (C4244)

This part handles the many C4244 warnings ("possible loss of data") that MSVC reports in the `llama`, `mtmd`, and other targets. With MSVC 19.50 there are 31 such lines; MSVC 19.29 (AppVeyor) reports more.

- **Disabled like in ggml.** Almost all of them are harmless and the same in upstream llama.cpp. Examples:
  - `std::fill` of a `float` vector with `0.0` or `0` in `tools/mtmd/mtmd-audio.cpp`,
  - `std::pair<int64_t, uint32_t>` built from a small `int64_t` in `src/llama-model.cpp`.

  `ggml/CMakeLists.txt` already disables C4244, C4267, and C4305 (among others) for the ggml targets. The patch does the same in the top-level `CMakeLists.txt`, before `src`, `common`, and `tools` are added. It applies to MSVC only, so the clang (ARM64) build is not affected.
- **One real truncation fixed.** In `src/llama-quant.cpp` (`llama_tensor_dequantize_impl`), the worker lambda took the element count as `int`, but it is passed a `size_t`. The functions it calls take `int64_t`: `to_float`, `ggml_fp16_to_fp32_row`, and `ggml_bf16_to_fp32_row`.
  - A thread with more than 2^31 - 1 elements would get a wrong count. That can happen when `llama-quantize` requantizes a very large tensor with few threads.
  - The patch makes the parameter `int64_t`.

### Part 4: jinja with the Visual Studio 2019 STL

This part changes `value_func_t` in `common/jinja/value.h`, which called `std::function::target<func_hptr>()` with the function type `func_hptr`.

- With clang and the MSVC 14.29 STL (Visual Studio 2019), the ARM64 build on AppVeyor failed with `reinterpret_cast from 'const void *' to '... (*)(const jinja::func_args &)' casts away qualifiers`.
- The MSVC 14.44 and 14.51 STLs compile it, so it did not show on a PC with Visual Studio 2022 or 2026.
- The call also never matched: `std::function` stores a plain function as a function pointer, so the target type is `func_hptr *`.

The patch adds `function_pointer()`, which asks for `target<func_hptr *>()` and returns the stored function pointer (`nullptr` for another callable). `unique_hash()` and `equivalent()` use it; their comments describe comparing function pointers. Both are unused for now.

## 0002-stq1_0.patch

### Part 1: STQ1_0 (PR #22836)

This part adds the STQ1_0 ternary quantization type (1.3125 bits per weight) with an ARM NEON `vec_dot` kernel. It comes from [ggml-org/llama.cpp#22836](https://github.com/ggml-org/llama.cpp/pull/22836), PR head `1e411d8f5a1e23525fa3265dfb4bd76265465397`. The PR is open and not merged upstream. STQ1_0 is the llama.cpp format of Tencent's AngelSlim 1.25-bit quantization; the Hy-MT2 and Hy-MT3 1.25-bit model cards name this PR as the kernel it needs.

The type numbers are not the PR's: the PR uses ggml type 43 and file type 42, which upstream now uses for `F8_E4M3`. This build uses AngelSlim's current numbers, ggml type **44** and file type **43**, which upstream leaves free; see [Type numbers](#type-numbers). Every type table in the code is indexed by enum name (designated initializers), so only the enum definitions use the numbers.

If the PR is merged upstream with other numbers, STQ1_0 files written by this build will not match the official builds.

The PR's fast kernel is ARM NEON only; part 2 adds one for x86.

#### Quantizing to STQ1_0

The PR includes `llama-quantize` support (`STQ1_0`, file type 43 here). Its instructions convert a Sherry-trained checkpoint (for example, `AngelSlim/Hy-MT1.5-1.8B-1.25bit`) to a BF16 GGUF with `convert_hf_to_gguf.py` and then run `llama-quantize <bf16.gguf> <out.gguf> STQ1_0`.

- STQ1_0 stores weights that already follow its 3:4 sparse ternary structure: in each group of four weights (stride 16 within a 64-weight chunk) exactly one is zero. The weights of such a checkpoint are stored without loss.
- Other models are not suited to it. Quantizing them forces one zero in every group, so even a ternary model that is not 3:4 sparse is damaged: BitNet b1.58 2B-4T quantized to STQ1_0 produced only one repeated word.
- Requantizing an STQ1_0 file to another type works, because STQ1_0 has `to_float`.

### Part 2: x86 SIMD vec_dot for STQ1_0

This part adds `ggml_vec_dot_stq1_0_q8_K` to `ggml/src/ggml-cpu/arch/x86/quants.c`.

- Without it, x86 runs the generic code, which decodes one weight at a time. The 1.25-bit Hy-MT2 model generated about 2 tokens/s with it, against 27 tokens/s for the Q4_K_M file of the same model.
- The kernel is used on CPUs with SSE4.1 or AVX: the `sse42`, `sandybridge`, and newer variants. `GGML_SSE42` is also tested, because MSVC does not define `__SSE4_1__`. Other CPUs (the `x64` variant) still use the generic code.
- The patch has no x86 line in `arch-fallback.h` mapping the generic function to this name, which part 1 of the PR adds.

How it works:

1. In each 64-weight chunk, group `g` (0-15) holds weights `g + p*16` (`p` = 0-3). So lane `g` of a 16-byte vector is group `g`.
2. The kernel builds the 16 five-bit codebook indices of a chunk (4-bit code and sign bit). It looks them up with two `_mm_shuffle_epi8`, one per codebook half, and picks between them by the sign bit.
3. It multiplies each 2-bit field with 16 activations using `_mm_maddubs_epi16`.
4. The codes are 0/1/2 for -1/0/+1, so the result is `sum(q * y) - sum(y)`, with `sum(y)` from the q8_K `bsums`.

The arithmetic is integer, so the result equals the generic code's. With the fork base, the translations were the same on the AVX2, `sandybridge`, `sse42`, and `x64` variants.

### Part 3: tensors of older STQ1_0 files

Older STQ1_0 files store their tensors with numbers of other upstream types:

- 42 (`Q2_0` here): `tencent/Hy-MT2-1.8B-1.25Bit-GGUF` (42 bytes per 256 weights, measured from the tensor offsets).
- 43 (`F8_E4M3` here): files made with PR #22836 or with the earlier WelsonJS build.

The types have different sizes (per 256 weights: STQ1_0 42 bytes, `Q2_0` 72, `F8_E4M3` 256), and `gguf_init_from_file_impl` checks that the tensor offsets match the tensor sizes right after reading the tensor infos. Before that check, the patch looks at type 42 and then 43:

- If the file has tensors of the type and the offsets match their own size, nothing changes.
- If the offsets match only with those tensors read as STQ1_0 (44), they are read as STQ1_0. The log then shows `N tensors of type 42 have the size of stq1_0, not q2_0; reading them as stq1_0`.
- If they match neither, the existing offset check fails as before.

### Part 4: file type of older STQ1_0 files

`general.file_type` of such files names another type here: 41 (`Q2_0`) in Hy-MT2, 42 (`F8_E4M3`) in files of the PR, and 44 (`I2_S`) in files of the earlier WelsonJS build. When the file has STQ1_0 tensors and none of the type its number names, the loader (`src/llama-model-loader.cpp`) reports STQ1_0. The file type is metadata only. The code is in `0003-bitnet-i2s.patch`, which uses the same rule for I2_S.

## 0003-bitnet-i2s.patch

### Part 1: the port from bitnet.cpp's fork

This part ports the I2_S code of the llama.cpp fork that bitnet.cpp uses (`isHuangXin/llama.cpp` `390c307`, submodule `3rdparty/llama.cpp` of BitNet `0b341e5`) onto upstream:

- `GGML_TYPE_I2_S` (36) and `GGML_TYPE_I8_S` (37, activations, run time only), in the slots of the removed `IQ4_NL_4_4` and `IQ4_NL_4_8`. These are the fork's numbers, so the BitNet GGUF files load. `LLAMA_FTYPE_MOSTLY_I2_S` is 44 (the fork's 41 is `Q2_0` upstream).
- The I2_S kernels (`ggml/src/ggml-cpu/ggml-cpu-i2s.c`: AVX2, and AVX-VNNI or AVX512-VNNI when available, and NEON), the GEMV/GEMM paths in `ggml-cpu.c`, `llamafile/sgemm.cpp` and `repack.cpp` (the `CPU_I2S` extra buffer type), `get_rows`, and the I2_S quantization in `ggml-quants.c`.
- `gemm-config.h`, the kernels' block sizes, next to `ggml-cpu-i2s.c`: BitNet's `include/gemm-config.h` at `0b341e5` (MIT, Copyright (c) Microsoft Corporation), with a fallback at the end. The header sets `ROW_BLOCK_SIZE` and `COL_BLOCK_SIZE` only for CPUs with AVX/SSSE3 (or NEON); the non-AVX2 path of `ggml-cpu-i2s.c` uses them, so the baseline `x64` variant, and every MSVC variant below AVX (MSVC does not define `__SSSE3__`), would not compile without it. The fallback uses the x86 values.
- The `bitnet-b1.58` architecture, the per-projection RMSNorm inputs (`attn_*_norm_in`, `ffn_*_norm_in`) of the fork's BitNet Qwen3 and Gemma3 models, and the `falcon_e` chat template.

Changes for upstream:

- In `ggml_compute_forward_mul_mat`, the I2_S branch of the `src1` conversion wraps upstream's loop, which now also converts F16 and BF16 sources.
- The `CPU_I2S` buffer type fills upstream's new buffer-type members (`alloc_buffer_n`, `get_alloc_size_n`).
- `llama-quant.cpp`: upstream now chooses the tensor types through `compatible_type_for` and a fallback table. I2_S packs 128 weights per 32 bytes (ggml block size 1) with one scale per tensor, so it checks for 128 columns and 2D tensors there, falls back to Q4_0, and quantizes I2_S tensors in one call and in one slab, whatever `--max-buffer-size` is: each slab would get a scale of its own, and the tensor size check would stop `llama-quantize`.
- Gemma3 and Qwen3: the BitNet norm paths run only when their tensors are present (any of the Q/K/V input norms, any of the FFN input norms); otherwise upstream's code (`build_qkv`, `build_attn`, `build_ffn`) runs unchanged, so Qwen3 files with fused QKV weights (`wqkv`) or Q/K/V biases still load. The separate Q/K/V path adds the biases when a file has them.
- `llama_arch_supports_save` lists `bitnet-b1.58` next to `bitnet` (neither is written by the model saver), so `test-llama-archs` skips its round trip instead of stopping with `tensor 'token_embd.weight' not found`.
- `tests/test-gguf.cpp`: the handcrafted test files leave out I2_S. Its size (`ggml_nbytes`: the packed data plus the 32-byte tensor scale) is not the `ggml_row_size` the test uses for the offsets, so about half of the random seeds failed 18 of 59 checks. Files written through gguf use `ggml_nbytes` and are not affected.

Fixes to the fork's kernels:

- `ggml_vec_dot_i2_i8_s` (AVX2) sums 16 iterations instead of 32 in its 16-bit lanes before it widens them to 32 bits. Each iteration adds four `maddubs` results of at most 2 × 2 × 127 = 508, so 16 iterations reach at most 32512, while 32 could wrap for large activations that line up with +1 weights. The other I2_S kernels widen after every block.
- The GEMV/GEMM path of `ggml-cpu.c` rounds each thread's row range to 4 rows; the last thread's end is now clamped to the row count (`ne01`), as the `repack.cpp` path already did. Both paths process the rows in chunks of 1024 with a 16 KiB buffer on the stack, instead of `alloca(n_rows * 16)`, which grows with the row count of the weights.
- The I2_S paths of `ggml-cpu.c` keep one activation scale and sum per `src1` row of a single plane, so they now assert 2D activations (`ne12` and `ne13` of 1), which the weight matmuls give; the `repack.cpp` path handles several planes. They also assert F32 activations, since `quantize_row_i8_s` reads F32 rows (upstream's check before it also lets BF16 through).
- `quantize_row_i8_s` gives an all-zero activation row the scale 1 instead of 0. Every I2_S matmul divides by this scale, so such a row came out as 0/0 (NaN); with 1, its quantized values and their sum stay 0 and the result is 0.

Not ported: the TL1/TL2 lookup-table kernels, types and file types (see [Earlier base](#earlier-base-bitnetcpps-llamacpp-fork)), the fork's `FALCON_3`/`FALCON_E` pre-tokenizer types (the fork never selects them: `falcon3` maps to `LLAMA3`), Metal, Swift, and the Python tools (`gguf-py`, `convert.py`).

Parts 2 to 9 are the fixes of the earlier `0002-bitnet-i2s.patch`, made in the port.

### Part 2: I2_S reference quantization in ggml-base

This part moves `dequantize_row_i2_s` and `quantize_i2_s` from `ggml/src/ggml-cpu/quants.c` (the CPU backend) to `ggml/src/ggml-quants.c` (`ggml-base`), and declares them `GGML_API`.

- `ggml.c`, which is part of `ggml-base`, uses `quantize_i2_s` in `ggml_quantize_chunk`. The fork also registered `dequantize_row_i2_s` as the I2_S `to_float`, which part 8 removes.
- The fork defines them in the CPU backend. That links in a static build, and in shared builds on Linux, where undefined symbols are resolved when the library is loaded.
- With `GGML_BACKEND_DL` on Windows, each CPU variant is a separate DLL, and `ggml-base.dll` cannot link against it. Without the patch, the MSVC build fails with `LNK2001`/`LNK2019` for these two symbols.

Both functions are plain scalar C and are moved unchanged; part 9 then rewrites `quantize_i2_s`. The CPU backend (`ops.cpp` uses `dequantize_row_i2_s`) imports them from `ggml-base`, like the other reference quantization functions.

### Part 3: I2_S fast path without llamafile

This part makes the fork's I2_S GEMV/GEMM fast path in `ggml_compute_forward_mul_mat` call `ggml_is_contiguous(src1)` instead of using `src1_cont`.

- `src1_cont` is declared only inside the `#if GGML_USE_LLAMAFILE` block above it.
- `ggml-cpu.c` undefines `GGML_USE_LLAMAFILE` when the target has `__ARM_FEATURE_SVE` or `__ARM_FEATURE_MATMUL_INT8`. The ARM64 build (`-march=armv8.7-a`) failed with "use of undeclared identifier 'src1_cont'".
- x86 builds do not see it because `GGML_USE_LLAMAFILE` stays defined there.

### Part 4: non-AVX2 I2_S fallbacks

This part fixes the code that the `x64`, `sse42`, and `sandybridge` CPU variants (and any CPU without AVX2) use for I2_S. Without it, the 2B-4T model generated only `?` tokens on those variants.

- **`ggml_vec_dot_i2_i8_s`** (`ggml-cpu/quants.c`). The scalar fallback differed from the AVX2 code in three ways:
  - It read the 2-bit codes sequentially. I2_S interleaves 128 weights in 32 bytes: byte `gp` holds weights `gp`, `gp+32`, `gp+64`, and `gp+96` in bits 7-6, 5-4, 3-2, and 1-0, as `dequantize_row_i2_s` reads them.
  - It mapped the codes to -1/0/+1. The AVX2 code uses the unsigned codes 0/1/2, and the callers subtract the activation sum.
  - It addressed row `r` at `r * (n/4)` instead of `r * bx / 4`.
  
  The patch rewrites it to compute what the AVX2 code computes.
- **`ggml_gemm_i2_i8_s`** (`ggml-cpu/ggml-cpu-i2s.c`, used for prompts of four or more tokens). With `ACT_PARALLEL`, which `gemm-config.h` sets, the fallback called `ggml_vec_dot_i2_i8_s` as if that function iterated over activation columns with an output stride. It iterates over weight rows and writes them consecutively. The patch calls it once per activation column, which gives the AVX2 code's layout `s[col * bs + row]`.

With the patch, the `x64` variant generates the same tokens as the AVX2 variants.

### Part 5: squared ReLU for BitNet b1.58 2B-4T

This part makes the `bitnet-b1.58` architecture use `LLM_FFN_RELU_SQR` in its feed-forward network.

- The fork builds `bitnet-b1.58` (the architecture of `microsoft/BitNet-b1.58-2B-4T-gguf`) with the `bitnet` graph, whose FFN uses SiLU.
- The 2B-4T model uses squared ReLU: `hidden_act` is `relu2` in `config.json` of `microsoft/bitnet-b1.58-2B-4T`.
- The older `bitnet_b1_58` models (`bitnet`) keep SiLU.

How the cause was found:

- With SiLU, the model answered the first sentence and then never emitted `<|eot_id|>`, repeating itself until the token limit.
- A GGUF with the I2_S weights converted to F16 generated exactly the same tokens through the F16 kernels. So the I2_S kernels were not the cause.
- With squared ReLU, the model answers and stops with `<|eot_id|>`.

### Part 6: chat template for BitNet b1.58 2B-4T

This part replaces the chat template of `microsoft/BitNet-b1.58-2B-4T-gguf` with that of the original model.

- The GGUF file embeds `Human: ...\n\nBITNETAssistant: `, which the model does not follow. Through `/v1/chat/completions` it invents a conversation instead of answering.
- The original model (`microsoft/bitnet-b1.58-2B-4T`, `tokenizer_config.json`) uses `User: ...<|eot_id|>Assistant: `.
- `llama_model_chat_template` returns the original template when the architecture is `bitnet-b1.58` and the embedded template contains `BITNETAssistant`. The function already has a one-off fix of this kind for Mistral-Small-2503.
- `--chat-template` and `--chat-template-file` still take precedence.

### Part 7: pre-tokenizer for BitNet b1.58 2B-4T

This part gives `bitnet-b1.58` the `llama-bpe` pre-tokenizer when the file has no `tokenizer.ggml.pre`.

- `microsoft/BitNet-b1.58-2B-4T-gguf` has no `tokenizer.ggml.pre`. llama.cpp then falls back to the `default` pre-tokenizer and warns that generation quality will be degraded.
- The original model uses the Llama 3 tokenizer. In a test, `default` split `I'm`, `they'll`, `won't`, and blank lines into different tokens than `llama-bpe`.
- A file that sets `tokenizer.ggml.pre`, or `--override-kv tokenizer.ggml.pre=...`, is not affected.

### Part 8: I2_S type traits

This part fixes two problems of the fork's `type_traits` table in `ggml/src/ggml.c`, which clang reports:

- **`-Winitializer-overrides`.** The entries `[36]`, `[37]`, and `[38]` (the removed `IQ4_NL_4_4`, `IQ4_NL_4_8`, and `IQ4_NL_8_8`) were initialized, then overridden by the fork's `I2_S`, `I8_S`, and `TL1`, which use the same numbers. Here `[36]` and `[37]` are `I2_S` and `I8_S` only, and `[38]` stays the removed placeholder (TL1 is not ported).
- **`-Wcast-function-type-mismatch`.** `I2_S` registered `(ggml_to_float_t) dequantize_row_i2_s`, but `dequantize_row_i2_s` takes a fourth argument, the tensor scale.
  - The scale is stored after the packed data of the whole tensor, so it cannot be passed through `ggml_to_float_t`, which takes only a row pointer and a count. Called through that type, the scale was undefined.
  - The part sets `to_float` to `NULL`. `get_rows` and `mul_mat` handle `I2_S` themselves.
  - Code that needs `to_float` refuses the type instead of producing wrong values. For example, `llama-quantize` requantization checks for `NULL`.

### Part 9: llama-quantize for I2_S

This part lets `llama-quantize` produce I2_S files. bitnet.cpp's `setup_env.py` runs `llama-quantize <f32> <out> I2_S 1`, but with the fork that failed:

- **No I2_S option.** `llama-quantize` rejected `I2_S` ("invalid ftype"), and `llama-quant.cpp` did not map the file type to a tensor type. The fork has the file type `LLAMA_FTYPE_MOSTLY_I2_S` and an I2_S case in `ggml_quantize_chunk`.
- **Wrong layout.** The fork's `quantize_i2_s` packed the 2-bit codes sequentially, but the kernels and `dequantize_row_i2_s` read 128 weights per 32 bytes (byte `gp` holds weights `gp`, `gp+32`, `gp+64`, and `gp+96`). Its output would have given wrong results.
- **One scale per tensor.** `llama-quantize` splits a tensor into chunks for its threads, and each chunk would have written its own scale.
- **Unreadable input.** `ggml_validate_row_data` rejected type 36, so `llama-quantize` could not read an I2_S file at all. Requantizing one failed with `invalid type 36` instead of the message for types without `to_float` (part 8).

The changes:

- `quantize_i2_s` packs the codes in the kernels' layout and zeroes the rest of the last 32 bytes (the original files leave 28 of them uninitialized).
  - The weights must already be ternary, `{-s, 0, +s}` with one `s` per tensor, as the BitNet b1.58 converters write them.
  - `s` is the largest absolute value. A weight whose magnitude is above `s/2` becomes +1 or -1; the others become 0.
- An I2_S tensor is quantized in one call (one thread). `ggml_quantize_chunk` asserts that I2_S starts at row 0.
- `llama-quant.cpp` maps the file type to `GGML_TYPE_I2_S`.
  - The output weights and the token embeddings use F16 by default, as in the BitNet b1.58 GGUF files (they are not ternary). A model that shares the token embeddings with the output, like BitNet b1.58 2B-4T, otherwise got the output tensor's Q6_K. `--output-tensor-type` and `--token-embedding-type` still apply.
  - Tensors whose rows are not a multiple of 128, and 3D (expert) tensors, fall back to Q4_0.
- `llama-quantize` lists I2_S.
- `ggml_validate_row_data` accepts I2_S (it checks the scale) and the other BitNet types.

## Updating

1. Set `commit.txt` to the new upstream commit and `version.txt` to `<release>.<first seven characters of the commit>.1`, where `<release>` is the last upstream release (`vX.Y.Z`) at or before the commit (`git describe --tags --abbrev=0 <sha>` in a full clone, or the highest tag for which `gh api repos/ggml-org/llama.cpp/compare/<tag>...<sha>` reports `behind_by` 0).
2. Upload the source archive for that commit (`git archive --format=zip --prefix=llama.cpp-<sha>/ <sha>`), then update the URL and SHA-256 in `source-archive.txt`.
3. Check that each patch applies to a clean checkout with `git -c core.autocrlf=false apply --check`, in name order. Rebase the patches if needed, and check that the type numbers in `ggml.h` and `llama.h` are still free upstream (ggml types 36, 37 and 44, file types 43 and 44). If upstream takes one of them, or merges STQ1_0 or I2_S, the patches and [Type numbers](#type-numbers) must change.
4. Build locally with the script, for x64, arm64 and x86. Check that:
   - `llama-quantize --help` lists STQ1_0 and I2_S,
   - `llama-server` answers a chat request with one of the installed models, with an STQ1_0 model (Hy-MT2 and Hy-MT3 1.25-bit) and with an `I2_S` model,
   - `llama-server --embedding -m embeddinggemma-2-Q8_0.gguf` answers `POST /v1/embeddings` with 768 values per input.
5. Publish the three builds (`native\publish-prebuilt.ps1`, see [CI](#ci-appveyor)) and commit with the new `prebuilt\<arch>.sha256` files. The changed files invalidate the CI cache, so CI downloads the new build.
