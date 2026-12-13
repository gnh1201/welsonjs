# WelsonJS용 CrispEmbed 빌드

[English](README.md)

이 폴더는 WelsonJS가 쓰는 Windows용 CrispEmbed를 빌드합니다. [CrispEmbed](https://github.com/CrispStrobe/CrispEmbed)(MIT)는 GGUF 인코더 모델을 ggml로 CPU에서 실행합니다. 텍스트 임베딩, 타입 지정 판단 같은 인코더 작업을 합니다. 런처는 그 `crispembed-server.exe`를 실행합니다([docs/crispembed-launcher-api.md](../../docs/crispembed-launcher-api.md) 참고).

[native/llamacpp](../llamacpp/README_KO.md)처럼, 프로젝트의 릴리스 패키지 대신 고정한 소스 커밋에서 빌드하므로 바이너리가 WelsonJS의 다른 파일과 함께 빌드되고 서명됩니다.

## 파일

| 파일 | 내용 |
| --- | --- |
| `build-crispembed.ps1` | 빌드 스크립트 |
| `build-crispembed.sh` | Linux(Ubuntu 26.04 LTS)용 빌드 스크립트. 별도 서버용입니다. [Linux 빌드](#linux-빌드별도-서버)를 보세요. |
| `commit.txt` | 빌드할 CrispEmbed 커밋(40자 SHA 전체). 태그는 옮겨질 수 있지만 커밋은 그렇지 않으므로 태그 대신 이 SHA로 소스를 받습니다. |
| `version.txt` | llama.cpp와 같은 형식의 버전 이름표 `<버전>.<커밋>.1`. 고정한 커밋이 `VERSION` 파일에 적은 버전(이 파일이 없는 커밋이면 그 이전의 마지막 릴리스에서 태그의 `v`를 뺀 것), `commit.txt`의 앞 일곱 글자, WelsonJS 빌드를 뜻하는 `.1`입니다(`0.17.21.5180e26.1`). BUILDINFO.txt와 빌드 ID에만 씁니다. |
| `source-archive.txt` | git으로 커밋을 받지 못할 때 쓰는 소스 압축 파일(`url=`)과 그 SHA-256(`sha256=`) |
| `patches\*.patch` | 이름 순서로 적용하는 패치([패치](#패치) 참고) |

현재 고정: `https://github.com/CrispStrobe/CrispEmbed.git`의 커밋 `5180e26ed8376cae28d9c2772c3776dbe22224b6`(2026-12-03, `VERSION` 0.17.21, 릴리스 `v0.17.21` 이후 81개 커밋). ggml 서브모듈은 `https://github.com/CrispStrobe/ggml.git`이며, 그 CrispEmbed 커밋이 기록한 커밋(`3a27b6c665b191cb230be367db5c52d81dd3e2ac`)을 씁니다. 스크립트가 트리에서 읽으므로 이것도 `commit.txt`로 고정됩니다.

## 빌드

```powershell
powershell -ExecutionPolicy Bypass -NoProfile -File native\crispembed\build-crispembed.ps1 [-Arch x64|x86|arm64] [-OutDir <폴더>] [-WorkDir <폴더>] [-LlvmDir <폴더>] [-InstallLlvm] [-Force]
```

필요한 것: git, 그리고 C++ 워크로드와 CMake가 있는 Visual Studio(또는 Build Tools). `PATH`에서 먼저 찾은 CMake(예: Strawberry Perl의 것)는 다른 생성기를 고를 수 있으므로, 스크립트는 Visual Studio에 들어 있는 CMake를 찾으면 그것을 씁니다. arm64에는 MSVC ARM64 빌드 도구와 LLVM(clang)도 필요합니다: `-LlvmDir`, Program Files나 `PATH`의 LLVM, 또는 `-InstallLlvm`(clang이 없으면 `choco install llvm`).

스크립트가 하는 일:

1. 고정한 커밋을 받고, 트리가 기록한 커밋의 ggml 서브모듈을 `.gitmodules`의 URL(예상한 URL이어야 함)에서 받습니다.
   git이 실패하면(`-Source auto`, 기본값) 또는 `-Source archive`이면 `source-archive.txt`의 소스 압축 파일을 대신 받고, SHA-256이 일치할 때만 씁니다.
2. 패치를 적용합니다.
3. MSVC로 구성합니다. `-DGGML_NATIVE=OFF`(CrispEmbed의 Windows 릴리스처럼 SSE4.2, AVX, AVX2, FMA, F16C, BMI2로 고정한 x86-64 기준. `GGML_NATIVE`를 켜면 MSVC가 대부분의 일반 PC CPU에 없는 AVX-512를 켤 수 있음), `-DGGML_BLAS=OFF`, `-DCRISPEMBED_BUILD_SHARED=OFF`(실행 파일이 CrispEmbed를 정적으로 링크하므로 `crispembed.dll`은 빌드하지 않음).
   `/utf-8`(소스가 BOM 없는 UTF-8이라 이 옵션이 없으면 MSVC가 시스템 코드 페이지로 읽으며, 한국어 Windows에서는 빌드가 깨짐)과 `0001-windows-resources.patch`의 아이콘·파일 정보 옵션도 넘깁니다. 실행 파일에는 WelsonJS 아이콘(`app\favicon.ico`)이, 모든 실행 파일과 DLL에는 WelsonJS 버전(런처의 `AssemblyFileVersion`, `-ProductVersion`으로 바꿀 수 있음), `CrispEmbed built for WelsonJS`라는 설명, `CompanyName` `Catswords Research`, CrispEmbed·ggml·WelsonJS의 저작권이 들어갑니다.
4. `crispembed-server`, `crispembed-cli`(`crispembed.exe`), `crispembed-quantize`를 빌드합니다.
5. `ggml.dll`, `ggml-base.dll`, `ggml-cpu.dll`, CrispEmbed 패키지에 들어 있는 라이선스와 고지 파일, `BUILDINFO.txt`, `SHA256SUMS.txt`와 함께 `<OutDir>\<arch>`에 둡니다. 실행 파일이나 DLL에 파일 정보가 없거나 `.artifact-configuration.xml`의 서명 목록에 없으면 실패합니다.

출력이 같은 입력(버전, 제품 버전, 커밋, 패치, 아이콘, 스크립트: `BUILDINFO.txt`의 "Build ID")으로 빌드되었고 파일이 `SHA256SUMS.txt`와 일치하면 빌드를 건너뜁니다.

### 소스 압축 파일

CrispEmbed의 GitHub 압축 파일에는 ggml 서브모듈이 들어 있지 않으므로, 대체용 압축 파일은 WelsonJS용으로 만들어 WelsonJS blob 스토리지에 둡니다. CrispEmbed 커밋과 그 커밋이 기록한 ggml 커밋의 `git archive`를 최상위 폴더 하나(`CrispEmbed-<커밋>`, ggml은 `CrispEmbed-<커밋>/ggml`)에 담습니다.

```sh
git -c core.autocrlf=false archive --format=zip --prefix=CrispEmbed-<커밋>/ -o main.zip <커밋>
git -c core.autocrlf=false -C ggml archive --format=zip --prefix=CrispEmbed-<커밋>/ggml/ -o ggml.zip HEAD
# 두 파일을 경로마다 항목 하나씩 CrispEmbed-<커밋>.zip으로 합치고, packages/archive/에 올린 뒤
# 그 URL과 SHA-256을 source-archive.txt에 적습니다.
```

`-c core.autocrlf=false`는 파일을 커밋에 있는 그대로 둡니다. `core.autocrlf=true`(Git for Windows의 기본값)이면 `git archive`가 텍스트 파일을 CRLF로 쓰므로, 그 압축 파일에는 패치가 적용되지 않습니다.

### 아키텍처

| `-Arch` | 컴파일러 | CPU 기준 |
| --- | --- | --- |
| `x64`(기본값) | MSVC, Visual Studio 생성기 | SSE4.2, AVX, AVX2, FMA, F16C, BMI2 |
| `x86` | MSVC, Visual Studio 생성기(Win32) | 위와 같되 BMI2 제외(ggml의 BMI2 코드가 32비트 MSVC에 없는 `_pdep_u64`를 씀). `/LARGEADDRESSAWARE`로 링크(64비트 Windows에서 4GB 주소 공간) |
| `arm64` | clang. x64에서 `cmake\arm64-windows-llvm.cmake`와 Ninja로 Visual Studio `x64_arm64` 환경에서 교차 컴파일 | WelsonJS llama.cpp ARM64 빌드와 같은 `-march=armv8.7-a`. OpenMP 대신 ggml의 스레드 풀 |

ggml은 ARM용 MSVC를 지원하지 않으므로 arm64는 clang을 씁니다. CrispEmbed의 `CMakeLists.txt`는 `NOMINMAX`, `WIN32_LEAN_AND_MEAN`, `_USE_MATH_DEFINES`, `_CRT_SECURE_NO_WARNINGS`를 MSVC에서만 정의하므로, 툴체인 파일이 clang용으로 정의합니다. x86 빌드는 x64 빌드와 같은 판단을 냅니다(라벨 8개 모두 같고 확률 차이 1e-6 이내). arm64 빌드는 형식(ARM64)과 가져오는 DLL(VC++ 런타임과 Windows만)을 확인했고, 실행해 보지는 않았습니다.

## Linux 빌드(별도 서버)

`crispembed-server`를 별도의 Linux 서버에서 돌리려면, [native/llamacpp의 Linux 빌드](../llamacpp/README_KO.md#linux-빌드별도-서버)처럼 `build-crispembed.sh`로 같은 소스(`commit.txt`와 그 커밋이 고정한 ggml 커밋)를 같은 패치와 함께 Ubuntu 26.04 LTS에서 빌드합니다.

```bash
native/crispembed/build-crispembed.sh [--out-dir <dir>] [--work-dir <dir>] [--source auto|git|archive] [--jobs <n>] [--install-deps] [--force]
```

- **요구 사항:** git, CMake, GCC, binutils, `patchelf`, Ninja(없으면 `make`를 씁니다). 아카이브 소스에는 `curl`과 `unzip`도 필요합니다. `--install-deps`는 이것들을 `apt-get`으로 설치합니다(root가 아니면 `sudo`로).
- **아키텍처:** 빌드하는 머신의 아키텍처이며, CrispEmbed의 Linux 릴리스를 따릅니다. 크로스 컴파일과 32비트 빌드는 없습니다.
  - `x64`: `GGML_NATIVE=OFF`, Windows 빌드와 같은 기준선(SSE4.2, AVX, AVX2, FMA, F16C, BMI2, AVX-512 없음).
  - `arm64`: `GGML_CPU_ARM_ARCH=armv8.2-a+fp16+dotprod`, `GGML_LLAMAFILE=OFF`(예: AWS Graviton2, Ampere Altra 이후. Raspberry Pi 4 같은 오래된 ARM CPU는 지원하지 않습니다).
- **실행 시 의존성:** C/C++ 런타임 외에는 없습니다. BLAS(`GGML_BLAS=OFF`)와 OpenMP(`GGML_OPENMP=OFF`, ggml 자체 스레드 풀)를 쓰지 않습니다.
- **출력:** `<out-dir>/linux-<arch>`(기본값 `native/out/crispembed/linux-x64` 또는 `linux-arm64`). `crispembed-server`, `crispembed`(CLI), `crispembed-quantize`, ggml 공유 라이브러리, 라이선스와 고지 파일, `BUILDINFO.txt`, `SHA256SUMS.txt`가 들어 있습니다.
  - 각 라이브러리는 SONAME(예: `libggml.so.0`)으로 한 번만 저장하고 심볼릭 링크는 넣지 않습니다. CrispEmbed의 실행 파일은 자체 설치 RPATH(`$ORIGIN/../lib`)를 지정하므로, 스크립트가 `patchelf`로 모든 바이너리의 `RUNPATH`를 `$ORIGIN`으로 바꿉니다. 폴더를 어디로 복사하든 그 자리에서 실행됩니다.
  - 바이너리에 `RUNPATH` `$ORIGIN`이 없거나, `ldd`가 찾지 못한 라이브러리를 보고하거나 ggml 라이브러리를 폴더 밖에서 찾거나, `crispembed-server`가 시작하지 않으면(모델 없이 실행하면 사용법을 출력합니다) 스크립트가 실패합니다.
- **Windows 빌드와 다른 점:** 아이콘과 버전 정보는 없습니다(`0001-windows-resources.patch`는 Windows에만 적용됩니다).
- **작업 폴더, 건너뛰기, 출력 교체:** llama.cpp 스크립트와 같습니다. 작업 폴더(기본값 `$TMPDIR/welsonjs-crispembed-build`)는 실행할 때마다 지우므로, 현재 사용자가 소유한 새 폴더나 빈 폴더, 또는 스크립트가 만든 폴더만 쓰고, 두 번째 빌드는 잠금으로 막습니다. 빌드 ID(버전, 커밋, 아키텍처, OS 릴리스, 패치, 스크립트)와 `SHA256SUMS.txt`가 맞으면 빌드를 건너뜁니다. 새 출력은 검사를 모두 통과해야 이전 출력을 교체하며, 그때까지 이전 출력은 `.linux-<arch>.old`에 두었다가 중단된 실행 뒤에는 되살립니다. 출력 폴더 잠금으로 두 빌드가 같은 출력에 동시에 쓰지 못합니다.
- Linux 빌드는 blob 스토리지에 올리지 않고 CI가 패키징하지도 않습니다.

런처는 별도 서버에 접속하지 않습니다. 런처는 자기 `crispembed-server.exe`를 실행합니다([docs/crispembed-launcher-api.md](../../docs/crispembed-launcher-api.md)). Linux 빌드는 클라이언트가 `crispembed-server`의 API를 직접 호출해서 씁니다. 신뢰할 수 있는 네트워크에만 바인딩하거나 TLS와 인증 뒤에 두세요.

## CI(AppVeyor)

CI에서는 빌드하지 않습니다. llama.cpp와 CrispEmbed를 x64, arm64, x86으로 빌드하면 AppVeyor 작업 제한 60분을 넘기 때문입니다. 개발자 PC에서 이 스크립트로 빌드해 WelsonJS blob 스토리지에 올리고, **Release** 작업이 이를 복원해 다른 산출물과 함께 패키징하고 서명합니다.

1. 아키텍처마다 **빌드**합니다: `-Arch x64`, `-Arch arm64`, `-Arch x86`.
2. 빌드마다 **게시**합니다: `native\publish-prebuilt.ps1 -Component crispembed -Arch <arch> -BuildDir <OutDir>\<arch>`.
   - 폴더가 `SHA256SUMS.txt`와 맞는지, `BUILDINFO.txt`가 현재 `version.txt`, `commit.txt`, 아키텍처를 적고 있는지 확인합니다.
   - 각 파일을 그대로, 그리고 gzip으로 압축한 `<file>.gz`로 AzCopy(먼저 `azcopy login`)를 써서 `packages/native/crispembed/<version>-<arch>/`에 올립니다. 이미 있는 blob은 덮어쓰지 않으므로 게시한 빌드는 바뀌지 않습니다.
   - `SHA256SUMS.txt`를 `native\crispembed\prebuilt\<arch>.sha256`으로 복사합니다.
3. 세 `prebuilt\<arch>.sha256` 파일을 변경과 함께 **커밋**합니다.

Debug와 Release 작업은 아키텍처마다 `native\restore-prebuilt.ps1 -Component crispembed -Arch <arch>`를 실행해 `artifacts\crispembed\<arch>`에 둡니다. `prebuilt\<arch>.sha256`에 적힌 파일을 `<version>-<arch>`에서 `<file>.gz`로 받아 압축을 풀고(`.gz`를 받지 못하거나 쓸 수 없으면 원본 파일을 받음), SHA-256이 맞을 때만 쓰므로, 무엇을 배포할지는 스토리지가 아니라 저장소가 정합니다. 두 패키지 모두 서명합니다(Debug는 test-signing 정책, Release는 release-signing 정책). 각 작업은 `version.txt`와 세 `prebuilt\<arch>.sha256` 파일을 키로 `artifacts\crispembed`를 캐시하므로, 이 파일들이 그대로면 복원된 폴더가 기록과 맞아 아무것도 받지 않습니다.

`.artifact-configuration.xml`은 세 아키텍처의 실행 파일과 DLL을 모두 이름으로 하나씩 적고(와일드카드 없음), 빌드 스크립트는 목록에 없는 바이너리가 있으면 실패하므로 새 바이너리가 서명되지 않은 채 남을 수 없습니다. Authenticode 서명은 파일을 바꾸므로, 서명된 패키지의 `SHA256SUMS.txt`는 서명 전 파일의 해시입니다.

현재 빌드(`0.17.21.5180e26.1`)는 Visual Studio 2026으로 만들었습니다. x64와 x86은 MSVC 19.50(도구 집합 14.50), arm64는 MSVC 14.51 라이브러리와 clang 23입니다. 이를 실행하는 PC에는 이 도구보다 오래되지 않은 Visual C++ 2015-2026 재배포 패키지가 필요합니다.

## 설치

설치 구성 요소 `crispembed`를 고르면 artifacts 패키지가 함께 선택되고, `postInstall.ps1`이 그 안에서 컴퓨터에 맞는 `crispembed\<아키텍처>`(arm64 빌드가 없는 ARM64 Windows에서는 에뮬레이션으로 실행되는 `crispembed\x64`)를 런처가 `crispembed-server.exe`를 실행하는 `%APPDATA%\WelsonJS\crispembed\`로 복사합니다. 모델은 별도 구성 요소입니다(예: `crispembed\embeddinggemma_2_typed_decision`).

## 패치

| 파일 | 내용 |
| --- | --- |
| `0001-windows-resources.patch` | 모든 실행 파일과 DLL의 Windows 아이콘과 버전 정보. 최상위 `CMakeLists.txt` 끝에서 포함하는 `cmake/win-resources.cmake`와 캐시 옵션 `CRISPEMBED_WIN_ICON`, `CRISPEMBED_WIN_DESCRIPTION`, `CRISPEMBED_WIN_VERSION`, `CRISPEMBED_WIN_COMPANY`, `CRISPEMBED_WIN_COPYRIGHT`, `CRISPEMBED_WIN_COMMIT`. llama.cpp `0003-windows-build.patch` 파트 1과 같은 방식이며, 옵션이 비어 있으면 빌드가 달라지지 않습니다. |
| `0002-pplx-decider-systemone.patch` | Perplexity PPLX Decider GGUF(프로토콜 v4, separate 모드. `fxoz/pplx-decider-flash-v1.3-GGUF`의 Q4_K_M 같은 llama.cpp 형식 `qwen35` GGUF)를 System One(`--systemone-model`, `/systemone`)으로 실행합니다. `src/pplx_decider.{h,cpp}`는 공식 프롬프트를 만들고(사용자 글 속 제어 토큰은 공식 패키지가 바꿔 쓰는 11개뿐 아니라 GGUF의 제어 토큰 모두를 바꿔 씀), GGUF의 어휘로 토큰화하고, Gated DeltaNet 층과 전체 어텐션 층을 실행한 뒤 LM 헤드에서 답 코드를 읽는 CPU ggml 런타임입니다. `CRISPEMBED_PPLX_DECIDER`가 설정되어 있고 GGUF가 PPLX Decider라고 밝힐 때만 쓰며, `CRISPEMBED_PPLX_DECIDER_MAX_TOKENS`로 프롬프트 길이(기본 8192), `CRISPEMBED_PPLX_DECIDER_MAX_QUESTIONS`로 한 요청의 질문 수(기본 64)를 제한합니다. 이 변수가 없으면 빌드는 이전과 같이 동작합니다. `tests/pplx-decider/check_reference.cpp`(대상 `test-pplx-decider`, 스크립트는 빌드하지 않음)는 공개된 `reference.json`과 비교합니다. 같은 변경을 원본 저장소에 [CrispStrobe/CrispEmbed#293](https://github.com/CrispStrobe/CrispEmbed/pull/293)으로 제출했습니다. |

### PPLX Decider 확인

`fxoz/pplx-decider-flash-v1.3-GGUF`의 Q4_K_M(`pplx-decider-flash-v1.3-Q4_K_M.gguf`, 3,816,314,208바이트, SHA-256은 저장소의 `SHA256SUMS`와 같음)을 `CRISPEMBED_PPLX_DECIDER=1`과 `--systemone-model`로 `crispembed-server`에서 실행해 확인했습니다.

- **x64:** Windows에서 공개된 `validation/reference.json`의 요청 15건(질문 27개)에서 입력 토큰 수는 15건 모두 참조와 같고, 최상위 답은 27개 중 25개가 같습니다. 질문마다 가장 큰 확률 차이의 평균은 0.0098(최대 0.0741)입니다. Linux x64에서 `test-pplx-decider`도 같은 25개, 평균 0.0099였습니다. 다른 두 답은 참조에서도 거의 동률인 질문입니다. 하나는 참조에서 0.467인 예/아니오가 0.505로 나온 것이고, 다른 하나는 위 두 단계가 0.497과 0.462인 점수 질문입니다. 모델 자체의 `validation-Q4-CPU.json`(llama.cpp)은 27개 중 26개, 가장 큰 차이 0.0595입니다. Windows에서 15건 전체는 138초, 약 80토큰은 3~4초, 약 270~340토큰은 11~27초가 걸립니다.
- **한국어:** 이 확인을 위해 만든 요청 9건(공개된 한국어 참조는 없음)입니다. 문의 분류·긴급도·불만도, 영어 질문을 쓴 구매 문의, 사실 판정 두 가지, 감성, 언어 식별, 파괴적인 작업의 검토, 존댓말 판정입니다. 9건 모두 예상한 답을 냈고, 대부분 확률이 0.9를 넘습니다. 정도를 묻는 질문은 문장의 뉘앙스대로 이웃한 단계에 나뉩니다. 한국어 프롬프트는 비슷한 영어 프롬프트보다 토큰이 조금 많습니다(293~335 대 273~288).
- **x86:** Q4_K_M을 불러오지 못합니다. 런타임이 가중치를 3.8 GB 버퍼 하나로 할당하는데, 32비트 프로세스의 주소 공간(`/LARGEADDRESSAWARE`로 4 GB)에 들어가지 않습니다. 서버는 `PPLX Decider: weight load failed`를 알리고 종료합니다.
- **arm64:** 실행해 보지 않았습니다.

## 업데이트 방법

1. `commit.txt`를 새 커밋(태그 객체가 아닌 커밋 자체)으로, `version.txt`를 `<그 커밋의 VERSION>.<커밋 앞 일곱 글자>.1`로 바꿉니다. 커밋에 `VERSION` 파일이 없으면 `gh api repos/CrispStrobe/CrispEmbed/compare/<태그>...<커밋>`이 `behind_by` 0을 돌려주는 가장 큰 릴리스 태그에서 `v`를 뺀 것을 씁니다.
2. ggml 서브모듈 URL이 바뀌었으면 확인하고 스크립트의 `GgmlRepositoryUrl`을 바꿉니다.
3. 새 커밋의 소스 압축 파일을 만들어([소스 압축 파일](#소스-압축-파일) 참고) 올리고 `source-archive.txt`를 바꿉니다.
4. 각 패치가 적용되는지 확인합니다(`git -c core.autocrlf=false apply --check`).
5. 로컬에서 x64, arm64, x86으로, `-Source archive`로도 빌드하고, 빌드된 파일이 `.artifact-configuration.xml`에 나열된 파일과 같은지, `crispembed-server`가 설치되는 모델로 `/health`에 답하는지 확인합니다.
6. 세 빌드를 게시하고(`native\publish-prebuilt.ps1`, [CI](#ciappveyor) 참고) 새 `prebuilt\<arch>.sha256` 파일과 함께 커밋합니다. 바뀐 파일 때문에 CI 캐시가 무효화되어 CI가 새 빌드를 받습니다.
