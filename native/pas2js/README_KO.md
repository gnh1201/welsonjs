# WelsonJS용 pas2js

[English](README.md)

이 폴더는 [#586](https://github.com/gnh1201/welsonjs/issues/586)의 Pascal → JavaScript 작업 중 첫 단계인 **옵션 B**("빌드 시점에 쓰는 외부 도구로서의 pas2js")와, 이슈가 요구한 PoC(개념 검증)의 측정 결과를 담고 있습니다. Free Pascal 프로젝트의 Object Pascal → JavaScript 트랜스파일러 [pas2js](https://wiki.freepascal.org/pas2js)(3.3.1)를 고정된 upstream 커밋의 소스에서 빌드하고, Windows에서는 `pas2js.exe`에 WelsonJS 버전 정보와 아이콘을 넣습니다. `app.js`는 `transpilers.ini`에 등록하면 그 결과를 사용합니다. 그러면 `cscript app.js helloworld.pas`는 이 pas2js로 파일을 컴파일해 다른 변환 언어처럼 실행합니다([`.pas` 파일 실행](#appjs로-pas-파일-실행)). #586의 옵션 A·B·C·F 중 무엇을 택할지는 고객의 답에 달려 있어 아직 정해지지 않았습니다. pas2js는 함께 들어 있지 않고, 컴파일러를 프로세스 안에서 호스팅하지도 않습니다(옵션 A).

이것은 [#416](https://github.com/gnh1201/welsonjs/issues/416)(WelsonJS를 호스팅하는 Pascal 애플리케이션)과 다릅니다. 여기서는 Pascal 소스를 JavaScript로 번역합니다.

## 파일

| 파일 | 용도 |
| --- | --- |
| `source-pins.txt` | upstream 소스: pas2js 저장소와 커밋(RTL과 패키지), FPC 소스 저장소와 커밋(컴파일러: `utils/pas2js`, `packages/pastojs`, `fcl-passrc`, `fcl-js`, `fcl-json`과 `rtl.js`), 그리고 그 소스가 선언하는 버전. |
| `build-pas2js.ps1` | Windows: 고정된 소스를 가져와 WelsonJS 리소스가 들어간 `pas2js.exe`를 `native\out\pas2js\x86_64-win64`(또는 `i386-win32`)에 빌드하고, 스모크 테스트로 `samples\poc.pas`를 컴파일한 뒤 `transpilers.ini`에 넣을 SHA-256을 출력합니다. 설치된 Free Pascal을 찾으며 설치하지는 않습니다. |
| `build-pas2js.sh` | Linux(`x86_64-linux`, `aarch64-linux`)용 동일 스크립트이며, FPC 크로스 컴파일러가 있으면 `pas2js.exe`도 크로스 빌드합니다(`--target x86_64-win64` 또는 `i386-win32`). `native/out/`에 빌드하고 Free Pascal은 설치하지 않습니다. `fpc` 3.2.2 이상이 `PATH`에 있거나 `--fpc`로 지정되어 있어야 합니다([Free Pascal 설치](#free-pascal-설치)). |
| `resources/welsonjs-pas2js.rc.in` | Windows 리소스: `VERSIONINFO`(설명 "WelsonJS Pascal-to-JavaScript transpiler (pas2js)", 제품 이름, 버전, 고정 커밋, Free Pascal 팀의 저작권과 라이선스)와 `WelsonJS.Launcher`의 아이콘(`native/WelsonJS.Augmented/WelsonJS.Launcher/favicon.ico`). 스크립트가 `@...@` 값을 `source-pins.txt`에서 채웁니다. |
| `resources/welsonjsres.pas` | `{$R welsonjs-pas2js.res}`만 있는 유닛. fpc가 수정하지 않은 `pas2js.pp`의 uses 절보다 먼저 불러와(`-FaWelsonJSRes`) 리소스를 `pas2js.exe`에 링크합니다. |
| `run-poc.sh` | `samples/*.pas`를 모두 컴파일(`-Pecmascript5 -Tnodejs`, `rtl.js`를 포함한 `.js` 한 파일)하고 Node.js로 실행해 `samples/<name>.expected.txt`와 출력을 비교한 뒤 `check-es3.js`를 실행합니다. |
| `check-es3.js` | 생성된 `.js`가 ES3 이상으로 필요로 하는 것을 나열합니다([출력이 ES3 이상으로 필요로 하는 것](#출력이-es3-이상으로-필요로-하는-것)). |
| `../../helloworld.pas` | 저장소 루트의 `helloworld.ts`, `helloworld.ls` 등 다른 언어 예제에 대응하는 Pascal 예제. |
| `samples/poc.pas`, `samples/poc.expected.txt` | ObjFPC 프로그램(레코드, 프로퍼티가 있는 클래스, 반복문, `TStringList`, 문자열 함수, 예외)과 기대 출력. |

소스와 빌드 결과는 `native/out/`(git 무시 대상)에 두며 커밋하지 않습니다. 컴파일러의 배포 여부와 라이선스 고지는 옵션 A에서 결정할 일입니다.

## 빌드

필요한 것: git 2.25 이상과 이미 설치된 [Free Pascal](https://www.freepascal.org/download.html) 3.2.2 이상([아래](#free-pascal-설치) 참고. Windows에서는 설치 프로그램의 `pascal` 구성요소로 설치할 수 있습니다). Windows에서는 빌드가 FPC 설치 프로그램이 `fpc.exe` 옆에 두는 `windres.exe`와 `fpcres.exe`도 사용합니다. upstream의 `make all`(fpmake)은 쓰지 않으므로 FPC의 `make.exe`는 필요 없습니다. fpmake는 다른 도구까지 빌드하고 리소스를 넣을 수 없어서, 스크립트가 upstream `fpmake.pp`와 같은 유닛 폴더로 `pas2js.pp`에 대해 `fpc`를 직접 호출합니다.

```powershell
powershell -ExecutionPolicy Bypass -NoProfile -File native\pas2js\build-pas2js.ps1 [-OutDir <dir>] [-Target auto|x86_64-win64|i386-win32] [-Fpc <fpc.exe>] [-FpcOption <option>,...] [-Windres <windres.exe>] [-FpcDir <dir>] [-Force] [-NoSmokeTest]
```

```bash
native/pas2js/build-pas2js.sh [--out-dir <dir>] [--target <cpu-os>] [--fpc <path>] [--fpc-option <option>]... [--windres <path>] [--force] [--no-smoke-test]
native/pas2js/run-poc.sh [--pas2js-dir <dir>] [--out-dir <dir>]
```

스크립트가 하는 일:

1. **소스.** `native/out/pas2js/src/pas2js`(sparse: `packages/`)와 `native/out/pas2js/src/fpc`(sparse: 위의 다섯 폴더)는 고정된 커밋으로 가져온 blob 없는 git 체크아웃입니다(`git fetch --depth 1 origin <commit>`). `git rev-parse HEAD`가 고정값과 같고 체크아웃에 변경이나 추적되지 않는 파일이 없으며, `pas2jscompiler.pp`의 `VersionMajor.VersionMinor.VersionRelease`가 `source-pins.txt`의 `version`과 같아야 빌드합니다. 다음 실행은 체크아웃을 재사용합니다.
2. **컴파일러.** fpc는 3.2.2 이상이어야 하고(Windows에서는 `windres.exe`와 `fpcres.exe`도 있어야 하고) 대상용으로 컴파일할 수 있어야 합니다(작은 시험 프로그램으로 확인). PowerShell 스크립트의 `-Target auto`는 FPC가 가능하면(64비트 FPC, 또는 x86_64 크로스 애드온이 있는 32비트 FPC) `x86_64-win64`를, 아니면 `i386-win32`를 빌드하고 그렇다고 알립니다. 32비트 `pas2js.exe`도 64비트 Windows에서 실행됩니다. 고정된 소스 폴더가 맨 앞의 `-Fu` 폴더이고, 컴파일러 유닛(`pas2jscompiler`, `fppas2js`, `pasresolver`, `pparser`, `jswriter`, `fpjson` 등)이 그 소스에서 컴파일되지 않았으면 빌드가 멈추므로, FPC 설치본에 들어 있는 오래된 pastojs가 대신 쓰이지 않습니다.
3. **리소스(Windows 대상).** 템플릿으로 빌드 폴더에 `welsonjs-pas2js.rc`를 쓰고 아이콘 사본을 옆에 둔 뒤, windres로 `welsonjs-pas2js.res`를 만들어 `welsonjsres.pas`를 통해 링크합니다. upstream 파일은 고치거나 복사하지 않습니다.
4. **출력.** `native/out/pas2js/<target>/`에는 `bin/pas2js[.exe]`, `bin/pas2js.cfg`(upstream fpmake 설정 파일과 같은 설정, 이 폴더 구조용), `packages/`(RTL과 패키지 소스. pas2js에는 미리 컴파일된 유닛이 없습니다), `rtl/rtl.js`, `LICENSE`, `COPYING.txt`, `BUILDINFO.txt`(고정값, 대상, FPC 버전, SHA-256)가 있습니다. 스테이징 폴더에서 만든 뒤 완성되었을 때만 이전 폴더를 바꿉니다. `BUILDINFO.txt`에 같은 고정값, 대상, FPC 버전, 리소스 파일이 기록되어 있으면 건너뜁니다(`-Force` / `--force`는 다시 빌드).
5. **해시.** 스크립트는 컴파일러의 SHA-256과 `transpilers.ini`용 `Executable=`, `Sha256=` 줄을 출력합니다. 해시는 그 빌드의 것입니다. 같은 FPC 설치본이면 빌드가 반복 가능하지만(두 번 빌드해 같은 바이트), FPC 버전이나 FPC 빌드가 다르면 다른 파일이 나옵니다. 그러므로 직접 빌드한 해시를 등록하세요. `transpilers.example.ini`의 해시는 [Free Pascal 설치](#free-pascal-설치)에 적은 참조 빌드의 것입니다.

Linux에서 `pas2js.exe`를 크로스 컴파일하려면 FPC 크로스 컴파일러를 빌드하고(예: FPC 3.2.2 소스에서 `make crossall crossinstall OS_TARGET=win64 CPU_TARGET=x86_64 INSTALL_PREFIX=<dir>`), windres(`binutils-mingw-w64-x86-64` 또는 `binutils-mingw-w64-i686`)를 설치한 뒤 Windows 유닛을 넘깁니다.

```bash
PATH=<dir>/lib/fpc/3.2.2:$PATH native/pas2js/build-pas2js.sh --target x86_64-win64 --fpc-option "-Fu<dir>/lib/fpc/3.2.2/units/x86_64-win64/*"
```

직접 컴파일하려면:

```
mkdir -p native/out/pas2js/poc   # pas2js는 출력 폴더를 만들지 않습니다
pas2js -Tnodejs -Pecmascript5 -Jc -Jirtl.js -FUout/pas2js/poc -FEout/pas2js/poc native/pas2js/samples/poc.pas
```

`-Tnodejs` 또는 `-Tbrowser`(기본값)는 RTL이 가정하는 호스트, `-Pecmascript5`(기본값) 또는 `-Pecmascript6`은 언어 수준, `-Jc`는 출력 파일 하나, `-Jirtl.js`는 RTL 포함을 뜻합니다.

### Free Pascal 설치

빌드 스크립트는 Free Pascal을 설치하지 않습니다. 이미 설치된 컴파일러를 쓰고, 적합한 것이 없으면 멈춥니다. `-Fpc` / `--fpc`로 컴파일러를 지정하면 그 컴파일러를 그대로 쓰거나, 없거나 3.2.2보다 오래되었으면 스크립트가 멈춥니다.

**Windows(`build-pas2js.ps1`).** 다음 순서로 찾습니다. `-Fpc`, `PATH`의 `fpc.exe`, `-FpcDir`, 설치 프로그램의 `pascal` 구성요소가 쓰는 폴더(`%ProgramFiles%\WelsonJS\fpc\3.2.2`와 Program Files (x86)의 같은 폴더), 그다음 `C:\FPC`, `C:\lazarus\fpc`, `%ProgramFiles%\FPC`(높은 버전 먼저). 3.2.2 이상이고 `windres.exe`와 `fpcres.exe`가 있으며 대상용으로 컴파일할 수 있는 첫 번째를 씁니다.

설치 프로그램의 체크 항목 `pascal`(`setup.iss`, `postInstall.ps1`이 실행. 설치 용량이 약 720 MB라 전체 설치에는 포함되지 않습니다)은 `data/DownloadUrls.psd1`에 적힌 공식 설치 프로그램을 `downloads.freepascal.org`, 그다음 SourceForge 미러에서 내려받아 실행하고, SHA-256은 `data/DownloadHashes.txt`와 대조합니다. x64 Windows에서는 `pascal_x64`, 즉 32비트 컴파일러와 `x86_64-win64` 크로스 컴파일러를 하나로 묶은 `fpc-3.2.2.win32.and.win64.exe`(90 MB)를 실행합니다(관리자 확인 1번). Free Pascal은 64비트 Windows용 네이티브 설치 프로그램을 내지 않으며, 이 설치 프로그램은 아래 두 개와 같은 파일을 같은 `bin\i386-win32` 폴더에 설치합니다. ARM64에서는 `pascal`(`fpc-3.2.2.i386-win32.exe`, 51 MB), 그다음 `pascal_cross`(`x86_64-win64` 크로스 애드온 `fpc-3.2.2.i386-win32.cross.x86_64-win64.exe`, 39 MB)를 실행합니다. Free Pascal 프로젝트는 체크섬을 게시하지 않으므로 SHA-256은 내려받은 파일에서 계산한 값이며, 따로 받는 두 설치 프로그램은 SourceForge가 표시하는 MD5와 일치하고 SourceForge와 freepascal.org의 파일은 바이트 단위로 같습니다. SHA-256이 일치하는 파일만 실행합니다. 실행 직전에, 설치 프로그램이 끝날 때까지 열려 있는 핸들로 한 번 더 확인합니다. 일치하지 않는 내려받은 파일은 지우고 다음 미러를 시도합니다. 실패하면 `pascal` 구성요소만 건너뛰고 나머지 설치는 계속됩니다. 각 설치 프로그램은 조용히 실행됩니다(`/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP- /DIR=<폴더>`). 기본 설치 프로그램의 구성 요소는 `base`, `binutils`, `units`, `utils`(컴파일러, `windres.exe`, 유닛, 버전 리소스를 링크하는 `fpcres.exe`)이고, x64 설치 프로그램은 같은 것을 아키텍처별 이름(`base`, `x86\base`, `x86\binutils`, `x86\units`, `x64\base`, `x64\binutils`, `x64\units`, `utils`)으로 고릅니다. 작업은 둘 다 `createcfg`(`fpc.cfg`)뿐이며, IDE, 문서, 데모, 파일 연결, 바탕 화면 아이콘은 설치하지 않습니다. 이미 있는 부분(`fpc.exe`, `windres.exe`, `fpcres.exe`, 크로스 컴파일러이면 `ppcrossx64.exe`)은 다시 실행하지 않으며, 크로스 컴파일러만 없으면 크로스 애드온으로 추가합니다. 32비트 Windows에는 기본 설치 프로그램만 설치합니다.

*위치.* `%ProgramFiles%\WelsonJS\fpc\3.2.2`(64비트 Windows에서는 32비트 설치 프로그램이 실행되어도 64비트 Program Files)이며 저장소의 `native/out/`이 아닙니다. 설치 프로그램은 관리자 권한으로 실행되어 `<폴더>\bin\i386-Win32`를 컴퓨터 전체 `PATH`에 넣으므로, 관리자만 바꿀 수 있는 폴더여야 합니다. 사용자 프로필 안의 폴더가 컴퓨터 `PATH`에 있으면 그 사용자의 프로그램이 다른 계정에서 실행될 수 있으며, 폴더가 프로필 안이면 `postInstall.ps1`이 경고합니다. `<폴더>\unins000.exe`가 설치를 제거합니다. 설치 프로그램은 제거 항목 하나(`FreePascal_is1`)를 공유하므로 다른 FPC 설치의 항목이 바뀌며, 스크립트가 이를 경고합니다. 다른 설치의 폴더는 그대로 둡니다. 공식 설치 프로그램은 관리자 권한을 요구하는 Inno Setup 5.6 패키지이고, 명령줄에는 이를 피하는 스위치가 없습니다(사용자 단위 모드는 Inno Setup 6부터). 그래서 설치 프로그램이 이미 관리자 권한으로 실행 중이 아니면 Windows가 UAC 창을 띄웁니다. 이 구성요소 없이 빌드하려면 FPC를 직접 설치(예: 휴대용 폴더)하고 `-Fpc` 또는 `-FpcDir`를 쓰세요.

*참조 빌드.* `transpilers.example.ini`의 해시(`7a2d86da9e6f9b01c36e32d631057038ee5107f699918d23caed5a6ef1b9e699`, x86_64-win64)는 이 설치 프로그램들이 `source-pins.txt`의 고정값으로 만드는 `pas2js.exe`의 것입니다(`fpc.exe`를 Wine에서 실행해 빌드. 빌드는 만드는 폴더에 따라 달라지지 않습니다). Linux에서 크로스 컴파일했거나 다른 FPC로 빌드한 `pas2js.exe`는 해시가 다릅니다.

**Linux(`build-pas2js.sh`).** 스크립트는 패키지를 설치하지 않습니다. `fpc` 3.2.2 이상이 `PATH`에 있거나 `--fpc`로 지정되어 있어야 합니다. Windows 대상은 직접 준비한 FPC 크로스 컴파일러와 windres가 필요합니다(위 참고).

### 고정값 갱신

pas2js는 3.2.0(2025년 7월) 이후 릴리스가 없고, 3.3.1은 개발 브랜치(두 저장소의 `main`) 버전입니다. 새 소스로 옮기려면 `source-pins.txt`의 두 커밋을 같은 시기의 두 `main` 브랜치 커밋으로 바꾸고(컴파일러와 RTL은 함께 바뀝니다), `version`을 `pas2jscompiler.pp`의 값으로 맞춘 뒤 `-Force`로 빌드하고 `run-poc.sh`를 실행하고, `transpilers.example.ini`와 각자의 `transpilers.ini`의 해시를 갱신합니다.

## app.js로 `.pas` 파일 실행

먼저 빌드를 등록합니다. `transpilers.example.ini`를 `app.js` 옆의 `transpilers.ini`로 복사하고 `Executable`(`native\out\pas2js\<target>\bin\pas2js.exe`, ini 파일 기준 상대 경로)과 `Sha256`(빌드 스크립트가 출력한 해시, 해시만 있거나 sha256sum 줄)을 설정합니다. 서비스는 경로에 재분석 지점(reparse point)이 있는 실행 파일을 거부하는데, OneDrive 폴더가 이에 해당합니다. 저장소가 OneDrive 아래에 있으면 `native\out\pas2js\<target>`을 로컬 폴더(예: `%LOCALAPPDATA%\WelsonJS\pas2js\<target>`)로 복사하고 `Executable`을 그 `bin\pas2js.exe`로 설정합니다. `TranspilerService`가 들어 있는 `WelsonJS.ManagedObject`(이 버전의 빌드, `regasm /codebase`)가 등록되어 있어야 하고, x86 빌드라면 `app.js`를 32비트 `cscript`(`C:\Windows\SysWOW64\cscript.exe`)로 실행합니다. 그런 다음:

```
cscript app.js helloworld.pas
```

`app.js`의 `require()`는 `transpilers.ini`에 `[pas2js]` 항목이 있을 때 `.pas`를 `.ts`나 `.coffee`처럼 다룹니다. 명시적인 `.pas` 경로에 `.js`가 붙지 않도록 확장자를 그대로 받아들이고, 평가하기 전에 파일을 변환하며, 결과는 모듈이 됩니다. `WelsonJS.TranspilerService`가 SHA-256으로 `pas2js.exe`를 검증하고, `app.js`가 `WScript.Shell` `Exec`로(`cmd.exe` 없이) 계획을 시작한 뒤 제한 시간이 지나면 멈추며, 서비스가 출력을 수집해 `Module=pas2js`에 따라 모듈 형태로 만듭니다([`WelsonJS.ManagedObject`](../WelsonJS.Augmented/WelsonJS.ManagedObject/README.md#welsonjstranspilerservice)).

- 프로그램은 모듈이 로드될 때가 아니라, 다른 언어의 `exports.main`처럼 모듈의 `main(args)`가 호출될 때 실행됩니다. (pas2js의 출력은 `rtl.run();`으로 끝나며, 서비스가 이를 `exports.main`으로 바꿉니다.) `unit`에는 실행할 프로그램이 없으므로 `main`이 없습니다.
- `exports.pas`는 pas2js의 유닛 테이블이므로 JavaScript에서 파일이 정의한 유닛에 접근할 수 있습니다(`require("x.pas").pas.MyUnit`).
- 생성된 코드는 `console.log`(`WriteLn`용)와 [아래](#출력이-es3-이상으로-필요로-하는-것)에 나열한 ES5 함수가 필요합니다. 내장 JScript 엔진에서 `helloworld.pas`에 필요한 것은 WelsonJS의 `console`과 `app.js`가 불러오는 `core-js` 폴리필이 제공합니다. SysUtils 초기화는 `Intl.DateTimeFormat().resolvedOptions().locale`도 읽는데 JScript에는 `Intl`이 없습니다. 그래서 서비스가 모듈 앞에 한 줄을 넣어 지역 `Intl`을 줍니다. 엔진에 `Intl`이 있으면 그것을, 없으면 그 로캘만 답하는 대용 객체(프로세스의 문화권, 없으면 `en-US`)를 씁니다.
- `app.js`는 서비스에 읽은 텍스트를 넘기고 pas2js는 자기 폴더의 복사본을 컴파일하므로 원래 파일 옆의 유닛을 스스로는 찾지 못합니다. 예제 항목의 `"-Fu{sourcedir}"`가 프로그램의 다른 유닛을 `.pas` 파일 옆에서 찾게 합니다(디스크에서 읽으며 `STRICT_INTEGRITY`의 대상이 아닙니다). 원래 소스 옆의 `{$I}` 인클루드 파일도 `Arguments`에 `-Fi{sourcedir}`가 있어야 찾습니다. 파일은 로컬이어야 하며, `http:`나 `ai:`의 `.pas`는 거부됩니다.
- 컴파일러는 `[pas2js]` 항목의 `Executable`입니다(저장소 루트의 `transpilers.example.ini` 참고). SHA-256이 일치해야 하며, 서비스는 실행 결과를 수집할 때까지 그 파일(과 경로의 폴더)이 바뀌지 않게 막습니다. 컴파일 오류는 컴파일러의 메시지를 출력합니다. 등록된 항목이 없거나 `WelsonJS.ManagedObject`가 등록되지 않았으면 `require()`는 `.pas` 파일을 컴파일하지 않습니다.
- 아직 지원하지 않는 것: 명령줄 인수(`ParamStr`), 프로그램의 종료 상태(`Halt`), pas2js가 다루지 않는 Windows API, 폼, 파일.

## 확인한 것

Linux x86_64, FPC 3.2.2(Debian 패키지), Node.js 24에서 `source-pins.txt`의 고정값으로:

- 이 스크립트가 아직 Free Pascal을 설치하던 때의 기록입니다. `build-pas2js.sh`가 `fpc`를 제거(`apt-get remove`)한 상태에서 `sudo apt-get install -y fpc`를 실행해 3.2.2를 찾고 빌드했습니다. `--no-install-fpc`, 더 오래된 fpc가 있는 저장소(대역 `apt-cache`가 3.0.4라고 답함: 설치 전에 멈춤), 없는 `--fpc` 경로, 패키지 관리자 없음은 각각 메시지와 함께 멈췄습니다. 스크립트는 이제 패키지를 설치하지 않습니다.
- `build-pas2js.sh`가 두 저장소를 고정 커밋으로 가져와 검증하고 몇 초 만에 `x86_64-linux/bin/pas2js`(버전 3.3.1)를 빌드합니다. 체크아웃의 파일을 바꾸거나 `version`이 소스와 다르면 빌드가 멈추고, 두 번째 실행은 건너뜁니다.
- 공식 FPC 3.2.2 소스로 만든 FPC 3.2.2 크로스 컴파일러로 `--target x86_64-win64`와 `--target i386-win32`가 PE32+와 PE32 `pas2js.exe`를 빌드합니다. `build-pas2js.ps1`(Linux의 PowerShell 7, 같은 크로스 컴파일러로 `-Target x86_64-win64`)은 `build-pas2js.sh`와 같은 바이트를 만듭니다. 두 번 빌드해도 SHA-256이 같았습니다.
- `wrestool`과 Python `pefile`로 읽은 `pas2js.exe`의 리소스: WelsonJS 아이콘의 이미지 13개(`favicon.ico`와 바이트 단위로 동일)를 가진 아이콘 그룹 `MAINICON`, 그리고 버전 리소스(`FileDescription` "WelsonJS Pascal-to-JavaScript transpiler (pas2js)", `FileVersion` 3.3.1 / 3.3.1.0, `ProductVersion` "3.3.1 (pas2js 729049300a, FPC source c334a68d71)", `OriginalFilename` `pas2js.exe`, 저작권과 라이선스, `Comments`의 전체 커밋).
- Wine 10에서 두 `pas2js.exe` 빌드 모두 3.3.1을 보고하고 `helloworld.pas`와 `samples/poc.pas`를 컴파일하며, 출력은 Node.js에서 기대한 텍스트를 냅니다. Wine과 wine-mono에서 `cscript`가 `app.js` 함수와 COM 등록된 `WelsonJS.TranspilerService`로 공식 설치 프로그램 x86_64 빌드를 써서 `helloworld.pas`를 트랜스파일하고(Prepare, 실행, Collect), 틀린 해시로는 거부합니다. Wine의 `WshScriptExec`는 자체 파이프로 pas2js를 실행하지 못하므로 이 시험에서는 명령줄을 `cmd /c`로 실행하고 `Exec` 객체는 관리 코드 대역으로 대신했습니다.
- `samples/poc.pas`는 컴파일되어(11개 파일 약 35,000줄, 1초 미만) 98 KB의 `poc.js`가 되고, Node.js에서 기대한 출력을 냅니다(`run-poc.sh` 통과). pas2js 3.2.0과 비교하면 출력은 버전 번호와 `rtl.js`의 두 줄(콜백 캐시)만 다릅니다.
- 생성된 파일은 ES3과 ES5로 모두 파싱됩니다(acorn, `ecmaVersion` 3과 5). 문법은 ES3과 호환됩니다. 이 검사는 `acorn` 패키지를 불러올 수 있을 때 `check-es3.js`가 수행하며(임시 폴더에서 `npm install acorn` 후 `NODE_PATH` 지정), WelsonJS의 의존성은 아닙니다.
- Windows 11(x64)에서 `build-pas2js.ps1`의 x86_64-win64 빌드와 .NET 2.0으로 빌드한 `WelsonJS.ManagedObject`(x86)로 `C:\Windows\SysWOW64\cscript.exe app.js helloworld.pas`를 실행하면 내장 JScript 엔진에서 `Hello world, Pascal`, `6`, `item 1,item 2,item 3`을 출력합니다. 이 실행에는 다음 수정이 필요했습니다. `app.js`: `CreateObject.make`가 `WScript.CreateObject`에 `null`을 넘겨 거부되므로 `CreateObject.managed`가 늘 null이었고, `CreateObject`가 `core-js`를 불러오기 전에 `Array.prototype.indexOf`를 썼고, 후보 경로 목록 끝의 쉼표 때문에 없는 파일에 `undefined`가 나왔습니다. 그리고 `ManagedObject.CreateObject`의 `htmlfile` CLSID와 위의 `Intl` 한 줄입니다.
- `helloworld.pas`는 `app.js`가 쓰는 것과 같은 옵션으로 컴파일되어 Node.js에서 `Hello world, Pascal`, `6`, `item 1,item 2,item 3`을 출력합니다. 서비스가 적용하는 모듈 형태를 Node.js에서 그 출력에 돌려 보았습니다. 모듈에 `main`과 `pas`가 있고, 로드할 때는 아무것도 출력되지 않으며, `main()`이 세 줄을 출력하고, unit에는 `main`이 없고, 컴파일 실패(빈 텍스트)는 빈 채로 남습니다. `app.js`는 여전히 ES3과 ES5로 파싱됩니다(acorn).

## 출력이 ES3 이상으로 필요로 하는 것

ES5 대상으로 만든 `poc.js`에 `check-es3.js`를 돌리면 다음 런타임 호출이 나옵니다. WelsonJS의 내장 JScript 엔진에는 없을 수 있습니다(`testloader.js`의 `es5_polyfills` 보고서와, `_modernie` 호스트가 더하는 `core-js` 심 참고).

- `Object.create`(18회, 클래스 구조), `Object.getPrototypeOf`(7), `Object.defineProperty`(1), `Object.keys`(1), `Array.isArray`(3);
- `WriteLn`과 RTL의 디버그 출력이 부르는 `console.log`. `app.js`가 파일을 실행할 때는 WelsonJS의 `console`이 제공합니다(이 샘플은 `process`나 `require`를 호출하지 않습니다. 파일이나 시스템 유닛을 쓰는 프로그램은 `lib/file`, `lib/shell` 같은 호스트 매핑이 필요합니다).

문법은 변환이 필요 없으므로, 남은 문제는 WelsonJS가 실행되는 각 환경에서 이 API가 런타임에 있는지뿐입니다. 이 목록은 텍스트 검색이지 증명이 아닙니다. 프로그램이 부르지 않는 것이 나올 수도 있고, 변수를 통한 호출은 볼 수 없습니다. 더 큰 프로그램은 이 샘플보다 RTL을 더 많이 씁니다.

## 확인하지 못한 것

아래는 Windows 환경이 필요하며 #586의 남은 PoC 단계입니다.

- 생성된 JavaScript를 런처의 ChakraCore에서 실행하는 것, 그리고 `helloworld.pas` 밖의 프로그램을 내장 JScript 엔진에서 실행하는 것. 샘플 밖에서 RTL이 부르는 모든 것을 엔진과 `core-js`가 다루는지는 열려 있습니다.
- 컴파일러 자체를 `htmlfile` 호스트에 올리는 것(옵션 A). 이 폴더는 네이티브 `pas2js` 실행 파일만 사용합니다.
- 실제 Windows에서의 `build-pas2js.ps1`: `fpc.exe`, `windres.exe`, `fpcres.exe` 찾기, `-Target auto`, 스모크 테스트. 스크립트는 Free Pascal을 설치하지 않습니다. 설치 프로그램의 `pascal` 구성요소(`postInstall.ps1`)가 설치하며, 그 경로(내려받기, 해시, UAC, 컴퓨터 `PATH`, `unins000.exe`)는 설치 프로그램에서 실제 Windows로 실행하지 않았습니다. Wine에서는 공식 설치 프로그램 둘이 이 인수로 조용히 실행되었고 그 FPC가 `pas2js.exe`를 빌드했습니다. 내려받기와 해시 확인은 빌드 스크립트가 아직 설치 프로그램을 내려받던 때 Linux의 PowerShell 7에서 설치 프로그램 호출만 `wine`으로 바꿔 확인했습니다. `postInstall.ps1`은 그 확인(해시, 그다음 설치 프로그램이 끝날 때까지 잡아 두는 핸들로 한 번 더 해시)을 유지하지만 이번에는 다시 실행하지 않았습니다. 그 밖에 빌드 스크립트는 Linux의 PowerShell 7과 크로스 컴파일러로만, `pas2js.exe`는 Wine에서만 실행했습니다. 탐색기에서 아이콘과 자세히 탭이 어떻게 보이는지는 확인하지 않았습니다.
- 실제 고객 코드: 방언, 유닛, 필요한 라이브러리는 아직 모릅니다(#586의 질문 목록).

## 라이선스

pas2js, 그 RTL, 그리고 빌드에 쓰는 FPC 패키지는 Free Pascal 프로젝트가 정적 링크 예외가 있는 GNU Library General Public License로 배포합니다(pas2js 저장소의 `LICENSE`(파일 `COPYING.FPC`)와 `COPYING.txt`. 빌드가 둘 다 `native/out/pas2js/<target>/`에 복사합니다). 빌드는 버전 리소스와 아이콘만 더하며 upstream 소스는 고치지 않습니다. 소스와 빌드 결과는 `native/out/`에만 있고 이 저장소에 저장하지 않습니다. 컴파일러나 RTL이 포함된 생성 코드를 배포하려면 `docs/third-party-dependencies.md`가 다른 벤더에 대해 기록한 라이선스 검토가 필요합니다.
