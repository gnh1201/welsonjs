# WelsonJS용 pas2js

[English](README.md)

이 폴더는 [#586](https://github.com/gnh1201/welsonjs/issues/586)의 Pascal → JavaScript 작업 중 첫 단계인 **옵션 B**("빌드 시점에 쓰는 외부 도구로서의 pas2js")와, 이슈가 요구한 PoC(개념 검증)의 측정 결과를 담고 있습니다. Free Pascal 프로젝트의 Object Pascal → JavaScript 트랜스파일러 [pas2js](https://wiki.freepascal.org/pas2js)(3.3.1)를 고정된 upstream 커밋의 소스에서 빌드하고, Windows에서는 `pas2js.exe`에 WelsonJS 버전 정보와 아이콘을 넣습니다. `app.js`가 그 결과를 사용합니다. `cscript app.js helloworld.pas`는 이 pas2js로 파일을 컴파일해 다른 변환 언어처럼 실행합니다([`.pas` 파일 실행](#appjs로-pas-파일-실행)). #586의 옵션 A·B·C·F 중 무엇을 택할지는 고객의 답에 달려 있어 아직 정해지지 않았습니다. pas2js는 함께 들어 있지 않고, 컴파일러를 프로세스 안에서 호스팅하지도 않습니다(옵션 A).

이것은 [#416](https://github.com/gnh1201/welsonjs/issues/416)(WelsonJS를 호스팅하는 Pascal 애플리케이션)과 다릅니다. 여기서는 Pascal 소스를 JavaScript로 번역합니다.

## 파일

| 파일 | 용도 |
| --- | --- |
| `source-pins.txt` | upstream 소스: pas2js 저장소와 커밋(RTL과 패키지), FPC 소스 저장소와 커밋(컴파일러: `utils/pas2js`, `packages/pastojs`, `fcl-passrc`, `fcl-js`, `fcl-json`과 `rtl.js`), 그리고 그 소스가 선언하는 버전. |
| `build-pas2js.ps1` | Windows: 고정된 소스를 가져와 WelsonJS 리소스가 들어간 `pas2js.exe`를 `out\pas2js\x86_64-win64`(또는 `i386-win32`)에 빌드하고, 스모크 테스트로 `samples\poc.pas`를 컴파일한 뒤 `transpilers.ini`에 넣을 SHA-256을 출력합니다. |
| `build-pas2js.sh` | Linux(`x86_64-linux`, `aarch64-linux`)용 동일 스크립트이며, FPC 크로스 컴파일러가 있으면 `pas2js.exe`도 크로스 빌드합니다(`--target x86_64-win64` 또는 `i386-win32`). 시스템 전체 설치는 하지 않습니다. |
| `resources/welsonjs-pas2js.rc.in` | Windows 리소스: `VERSIONINFO`(설명 "WelsonJS Pascal-to-JavaScript transpiler (pas2js)", 제품 이름, 버전, 고정 커밋, Free Pascal 팀의 저작권과 라이선스)와 `WelsonJS.Launcher`의 아이콘(`native/WelsonJS.Augmented/WelsonJS.Launcher/favicon.ico`). 스크립트가 `@...@` 값을 `source-pins.txt`에서 채웁니다. |
| `resources/welsonjsres.pas` | `{$R welsonjs-pas2js.res}`만 있는 유닛. fpc가 수정하지 않은 `pas2js.pp`의 uses 절보다 먼저 불러와(`-FaWelsonJSRes`) 리소스를 `pas2js.exe`에 링크합니다. |
| `run-poc.sh` | `samples/*.pas`를 모두 컴파일(`-Pecmascript5 -Tnodejs`, `rtl.js`를 포함한 `.js` 한 파일)하고 Node.js로 실행해 `samples/<name>.expected.txt`와 출력을 비교한 뒤 `check-es3.js`를 실행합니다. |
| `check-es3.js` | 생성된 `.js`가 ES3 이상으로 필요로 하는 것을 나열합니다([출력이 ES3 이상으로 필요로 하는 것](#출력이-es3-이상으로-필요로-하는-것)). |
| `../../helloworld.pas` | 저장소 루트의 `helloworld.ts`, `helloworld.ls` 등 다른 언어 예제에 대응하는 Pascal 예제. |
| `samples/poc.pas`, `samples/poc.expected.txt` | ObjFPC 프로그램(레코드, 프로퍼티가 있는 클래스, 반복문, `TStringList`, 문자열 함수, 예외)과 기대 출력. |

소스와 빌드 결과는 `out/`(git 무시 대상)에 두며 커밋하지 않습니다. 컴파일러의 배포 여부와 라이선스 고지는 옵션 A에서 결정할 일입니다.

## 빌드

필요한 것: git 2.25 이상, [Free Pascal](https://www.freepascal.org/download.html) 3.2.2 이상, Windows에서는 FPC 설치 프로그램이 `fpc.exe` 옆에 두는 `windres.exe`. upstream의 `make all`(fpmake)은 쓰지 않으므로 FPC의 `make.exe`는 필요 없습니다. fpmake는 다른 도구까지 빌드하고 리소스를 넣을 수 없어서, 스크립트가 upstream `fpmake.pp`와 같은 유닛 폴더로 `pas2js.pp`에 대해 `fpc`를 직접 호출합니다.

```powershell
powershell -ExecutionPolicy Bypass -NoProfile -File native\pas2js\build-pas2js.ps1 [-OutDir <dir>] [-Target auto|x86_64-win64|i386-win32] [-Fpc <fpc.exe>] [-FpcOption <option>,...] [-Windres <windres.exe>] [-Force] [-NoSmokeTest]
```

```bash
native/pas2js/build-pas2js.sh [--out-dir <dir>] [--target <cpu-os>] [--fpc <path>] [--fpc-option <option>]... [--windres <path>] [--force] [--no-smoke-test]
native/pas2js/run-poc.sh [--pas2js-dir <dir>] [--out-dir <dir>]
```

스크립트가 하는 일:

1. **소스.** `out/pas2js/src/pas2js`(sparse: `packages/`)와 `out/pas2js/src/fpc`(sparse: 위의 다섯 폴더)는 고정된 커밋으로 가져온 blob 없는 git 체크아웃입니다(`git fetch --depth 1 origin <commit>`). `git rev-parse HEAD`가 고정값과 같고 체크아웃에 변경이나 추적되지 않는 파일이 없으며, `pas2jscompiler.pp`의 `VersionMajor.VersionMinor.VersionRelease`가 `source-pins.txt`의 `version`과 같아야 빌드합니다. 다음 실행은 체크아웃을 재사용합니다.
2. **컴파일러.** fpc는 3.2.2 이상이어야 하고 대상용으로 컴파일할 수 있어야 합니다(작은 시험 프로그램으로 확인). PowerShell 스크립트의 `-Target auto`는 FPC가 가능하면(64비트 FPC, 또는 x86_64 크로스 애드온이 있는 32비트 FPC) `x86_64-win64`를, 아니면 `i386-win32`를 빌드하고 그렇다고 알립니다. 32비트 `pas2js.exe`도 64비트 Windows에서 실행됩니다. 고정된 소스 폴더가 맨 앞의 `-Fu` 폴더이고, 컴파일러 유닛(`pas2jscompiler`, `fppas2js`, `pasresolver`, `pparser`, `jswriter`, `fpjson` 등)이 그 소스에서 컴파일되지 않았으면 빌드가 멈추므로, FPC 설치본에 들어 있는 오래된 pastojs가 대신 쓰이지 않습니다.
3. **리소스(Windows 대상).** 템플릿으로 빌드 폴더에 `welsonjs-pas2js.rc`를 쓰고 아이콘 사본을 옆에 둔 뒤, windres로 `welsonjs-pas2js.res`를 만들어 `welsonjsres.pas`를 통해 링크합니다. upstream 파일은 고치거나 복사하지 않습니다.
4. **출력.** `out/pas2js/<target>/`에는 `bin/pas2js[.exe]`, `bin/pas2js.cfg`(upstream fpmake 설정 파일과 같은 설정, 이 폴더 구조용), `packages/`(RTL과 패키지 소스. pas2js에는 미리 컴파일된 유닛이 없습니다), `rtl/rtl.js`, `LICENSE`, `COPYING.txt`, `BUILDINFO.txt`(고정값, 대상, FPC 버전, SHA-256)가 있습니다. 스테이징 폴더에서 만든 뒤 완성되었을 때만 이전 폴더를 바꿉니다. `BUILDINFO.txt`에 같은 고정값, 대상, FPC 버전, 리소스 파일이 기록되어 있으면 건너뜁니다(`-Force` / `--force`는 다시 빌드).
5. **해시.** 스크립트는 컴파일러의 SHA-256과 `transpilers.ini`용 `Executable=`, `Sha256=` 줄을 출력합니다. 해시는 그 빌드의 것입니다. 같은 FPC 설치본이면 빌드가 반복 가능하지만(두 번 빌드해 같은 바이트), FPC 버전이나 FPC 빌드가 다르면 다른 파일이 나옵니다. 그러므로 직접 빌드한 해시를 등록하세요. `transpilers.example.ini`의 해시는 아래에 적은 참조 빌드의 것입니다.

Linux에서 `pas2js.exe`를 크로스 컴파일하려면 FPC 크로스 컴파일러를 빌드하고(예: FPC 3.2.2 소스에서 `make crossall crossinstall OS_TARGET=win64 CPU_TARGET=x86_64 INSTALL_PREFIX=<dir>`), windres(`binutils-mingw-w64-x86-64` 또는 `binutils-mingw-w64-i686`)를 설치한 뒤 Windows 유닛을 넘깁니다.

```bash
PATH=<dir>/lib/fpc/3.2.2:$PATH native/pas2js/build-pas2js.sh --target x86_64-win64 --fpc-option "-Fu<dir>/lib/fpc/3.2.2/units/x86_64-win64/*"
```

직접 컴파일하려면:

```
pas2js -Tnodejs -Pecmascript5 -Jc -Jirtl.js -FUout\pas2js\poc -FEout\pas2js\poc native\pas2js\samples\poc.pas
```

`-Tnodejs` 또는 `-Tbrowser`(기본값)는 RTL이 가정하는 호스트, `-Pecmascript5`(기본값) 또는 `-Pecmascript6`은 언어 수준, `-Jc`는 출력 파일 하나, `-Jirtl.js`는 RTL 포함을 뜻합니다.

### 고정값 갱신

pas2js는 3.2.0(2025년 7월) 이후 릴리스가 없고, 3.3.1은 개발 브랜치(두 저장소의 `main`) 버전입니다. 새 소스로 옮기려면 `source-pins.txt`의 두 커밋을 같은 시기의 두 `main` 브랜치 커밋으로 바꾸고(컴파일러와 RTL은 함께 바뀝니다), `version`을 `pas2jscompiler.pp`의 값으로 맞춘 뒤 `-Force`로 빌드하고 `run-poc.sh`를 실행하고, `transpilers.example.ini`와 각자의 `transpilers.ini`의 해시를 갱신합니다.

## app.js로 `.pas` 파일 실행

```
cscript app.js helloworld.pas
```

`app.js`의 `require()`는 `.pas`를 `.ts`나 `.coffee`처럼 다룹니다. 확장자를 그대로 받아들이고, 평가하기 전에 파일을 변환하며, 결과는 모듈이 됩니다. 변환(`require._pas2js`)은 임시 폴더(`%TEMP%\welsonjs-pas2js\...`, 끝나면 삭제)에서 파일에 `pas2js.exe -Tnodejs -Pecmascript5 -Jc -Jirtl.js`를 실행하고 생성된 JavaScript를 읽은 뒤 다음과 같이 처리합니다.

- 프로그램은 모듈이 로드될 때가 아니라, 다른 언어의 `exports.main`처럼 모듈의 `main(args)`가 호출될 때 실행됩니다. (pas2js의 출력은 `rtl.run();`으로 끝나며, `app.js`가 이를 `exports.main`으로 바꿉니다.) `unit`에는 실행할 프로그램이 없으므로 `main`이 없습니다.
- `exports.pas`는 pas2js의 유닛 테이블이므로 JavaScript에서 파일이 정의한 유닛에 접근할 수 있습니다(`require("x.pas").pas.MyUnit`).
- 생성된 코드는 `console.log`(`WriteLn`용)와 [아래](#출력이-es3-이상으로-필요로-하는-것)에 나열한 ES5 함수가 필요합니다. WelsonJS의 `console`과 `app.js`가 불러오는 `core-js` 폴리필이 이를 제공하므로 별도 심은 쓰지 않습니다.
- 프로그램의 다른 유닛은 pas2js가 소스 폴더를 검색하므로 `.pas` 파일 옆에서 찾습니다. 파일은 로컬이어야 하며, `http:`나 `ai:`의 `.pas`는 거부됩니다.
- 컴파일러 `pas2js.exe`는 다음 순서로 처음 존재하는 것을 씁니다. 환경 변수 `WELSONJS_PAS2JS`(전체 경로), `out\pas2js\x86_64-win64\bin\`과 `out\pas2js\i386-win32\bin\`(`build-pas2js.ps1`이 두는 곳), `native\pas2js\` 아래의 같은 두 폴더(모두 스크립트 폴더 기준). 없으면 `native\pas2js\build-pas2js.ps1`을 실행하라는 오류가 나옵니다. 컴파일 오류는 컴파일러의 메시지를 출력합니다.
- `transpilers.ini`에 `[pas2js]` 항목이 있으면(저장소 루트의 `transpilers.example.ini` 참고) `require()`는 `.pas`(와 `.pp`)를 `WelsonJS.TranspilerService`로 컴파일합니다. pas2js 명령은 같지만, `pas2js.exe`는 SHA-256이 파일의 해시와 일치할 때만 실행되고, `cmd.exe` 없이 시작되며, 제한 시간이 지나면 종료됩니다. 항목의 `Module=pas2js`가 출력을 위에서 설명한 모듈 형태로 만듭니다([`WelsonJS.ManagedObject`](../WelsonJS.Augmented/WelsonJS.ManagedObject/README.md#welsonjstranspilerservice)). 항목이 없거나 `WelsonJS.ManagedObject`가 등록되지 않았으면 위의 검색 순서를 쓰며, 그 `pas2js.exe`는 해시를 검사하지 않습니다.
- 아직 지원하지 않는 것: 명령줄 인수(`ParamStr`), 프로그램의 종료 상태(`Halt`), pas2js가 다루지 않는 Windows API, 폼, 파일.

## 확인한 것

Linux x86_64, FPC 3.2.2(Debian 패키지), Node.js 24에서 `source-pins.txt`의 고정값으로:

- `build-pas2js.sh`가 두 저장소를 고정 커밋으로 가져와 검증하고 몇 초 만에 `x86_64-linux/bin/pas2js`(버전 3.3.1)를 빌드합니다. 체크아웃의 파일을 바꾸거나 `version`이 소스와 다르면 빌드가 멈추고, 두 번째 실행은 건너뜁니다.
- 공식 FPC 3.2.2 소스로 만든 FPC 3.2.2 크로스 컴파일러로 `--target x86_64-win64`와 `--target i386-win32`가 PE32+와 PE32 `pas2js.exe`를 빌드합니다. `build-pas2js.ps1`(Linux의 PowerShell 7, 같은 크로스 컴파일러로 `-Target x86_64-win64`)은 `build-pas2js.sh`와 같은 바이트를 만듭니다. 두 번 빌드해도 SHA-256이 같았습니다.
- `wrestool`과 Python `pefile`로 읽은 `pas2js.exe`의 리소스: WelsonJS 아이콘의 이미지 13개(`favicon.ico`와 바이트 단위로 동일)를 가진 아이콘 그룹 `MAINICON`, 그리고 버전 리소스(`FileDescription` "WelsonJS Pascal-to-JavaScript transpiler (pas2js)", `FileVersion` 3.3.1 / 3.3.1.0, `ProductVersion` "3.3.1 (pas2js 729049300a, FPC source c334a68d71)", `OriginalFilename` `pas2js.exe`, 저작권과 라이선스, `Comments`의 전체 커밋).
- Wine 10에서 두 `pas2js.exe` 빌드 모두 3.3.1을 보고하고 `helloworld.pas`와 `samples/poc.pas`를 컴파일하며, 출력은 Node.js에서 기대한 텍스트를 냅니다. `WelsonJS.TranspilerService`(Wine과 wine-mono에서 Windows 코드 경로)는 x86_64 빌드를 해시와 함께 실행하고, 틀린 해시로는 거부합니다.
- `samples/poc.pas`는 컴파일되어(11개 파일 약 35,000줄, 1초 미만) 98 KB의 `poc.js`가 되고, Node.js에서 기대한 출력을 냅니다(`run-poc.sh` 통과). pas2js 3.2.0과 비교하면 출력은 버전 번호와 `rtl.js`의 두 줄(콜백 캐시)만 다릅니다.
- 생성된 파일은 ES3과 ES5로 모두 파싱됩니다(acorn, `ecmaVersion` 3과 5). 문법은 ES3과 호환됩니다. 이 검사는 `acorn` 패키지를 불러올 수 있을 때 `check-es3.js`가 수행하며(임시 폴더에서 `npm install acorn` 후 `NODE_PATH` 지정), WelsonJS의 의존성은 아닙니다.
- `helloworld.pas`는 `app.js`가 쓰는 것과 같은 옵션으로 컴파일되어 Node.js에서 `Hello world, Pascal`, `6`, `item 1,item 2,item 3`을 출력합니다. `app.js`가 `.pas`에 대해 실행하는 코드를 `require._pas2js`의 대역과 함께 Node.js에서 그 출력에 돌려 보았습니다. 모듈에 `main`과 `pas`가 있고, 로드할 때는 아무것도 출력되지 않으며, `main()`이 세 줄을 출력하고, unit에는 `main`이 없고, 컴파일 실패(빈 텍스트)는 빈 채로 남습니다. `app.js`는 여전히 ES3과 ES5로 파싱됩니다(acorn).

## 출력이 ES3 이상으로 필요로 하는 것

ES5 대상으로 만든 `poc.js`에 `check-es3.js`를 돌리면 다음 런타임 호출이 나옵니다. WelsonJS의 내장 JScript 엔진에는 없을 수 있습니다(`testloader.js`의 `es5_polyfills` 보고서와, `_modernie` 호스트가 더하는 `core-js` 심 참고).

- `Object.create`(18회, 클래스 구조), `Object.getPrototypeOf`(7), `Object.defineProperty`(1), `Object.keys`(1), `Array.isArray`(3);
- `WriteLn`과 RTL의 디버그 출력이 부르는 `console.log`. `app.js`가 파일을 실행할 때는 WelsonJS의 `console`이 제공합니다(이 샘플은 `process`나 `require`를 호출하지 않습니다. 파일이나 시스템 유닛을 쓰는 프로그램은 `lib/file`, `lib/shell` 같은 호스트 매핑이 필요합니다).

문법은 변환이 필요 없으므로, 남은 문제는 WelsonJS가 실행되는 각 환경에서 이 API가 런타임에 있는지뿐입니다. 이 목록은 텍스트 검색이지 증명이 아닙니다. 프로그램이 부르지 않는 것이 나올 수도 있고, 변수를 통한 호출은 볼 수 없습니다. 더 큰 프로그램은 이 샘플보다 RTL을 더 많이 씁니다.

## 확인하지 못한 것

아래는 Windows 환경이 필요하며 #586의 남은 PoC 단계입니다.

- `cscript app.js helloworld.pas` 자체, 그리고 생성된 JavaScript를 내장 JScript 엔진(`app.js`의 `core-js` 폴리필 포함)과 런처의 ChakraCore에서 실행하는 것. `app.js`는 Windows Script Host가 필요하므로 새 코드(`require._pas2js`: `pas2js.exe` 찾기, `WScript.Shell.Run`, 임시 폴더, `ADODB.Stream`으로 출력 읽기)는 읽고 파싱만 했고 실행하지는 못했습니다. 샘플 밖에서 RTL이 부르는 모든 것을 엔진과 `core-js`가 다루는지도 열려 있습니다.
- 컴파일러 자체를 `htmlfile` 호스트에 올리는 것(옵션 A). 이 폴더는 네이티브 `pas2js` 실행 파일만 사용합니다.
- FPC 설치 프로그램이 있는 Windows에서의 `build-pas2js.ps1`: `fpc.exe`와 `windres.exe` 찾기, `-Target auto`, FPC 자체 windres로의 빌드, 스모크 테스트. 스크립트는 Linux의 PowerShell 7과 크로스 컴파일러로만, `pas2js.exe`는 Wine에서만 실행했습니다. 탐색기에서 아이콘과 자세히 탭이 어떻게 보이는지는 확인하지 않았습니다.
- 실제 고객 코드: 방언, 유닛, 필요한 라이브러리는 아직 모릅니다(#586의 질문 목록).

## 라이선스

pas2js, 그 RTL, 그리고 빌드에 쓰는 FPC 패키지는 Free Pascal 프로젝트가 정적 링크 예외가 있는 GNU Library General Public License로 배포합니다(pas2js 저장소의 `LICENSE`(파일 `COPYING.FPC`)와 `COPYING.txt`. 빌드가 둘 다 `out/pas2js/<target>/`에 복사합니다). 빌드는 버전 리소스와 아이콘만 더하며 upstream 소스는 고치지 않습니다. 소스와 빌드 결과는 `out/`에만 있고 이 저장소에 저장하지 않습니다. 컴파일러나 RTL이 포함된 생성 코드를 배포하려면 `docs/third-party-dependencies.md`가 다른 벤더에 대해 기록한 라이선스 검토가 필요합니다.
