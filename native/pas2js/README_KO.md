# WelsonJS용 pas2js

[English](README.md)

이 폴더는 [#586](https://github.com/gnh1201/welsonjs/issues/586)의 Pascal → JavaScript 작업 중 첫 단계인 **옵션 B**("빌드 시점에 쓰는 외부 도구로서의 pas2js")와, 이슈가 요구한 PoC(개념 검증)의 측정 결과를 담고 있습니다. Free Pascal 프로젝트의 Object Pascal → JavaScript 트랜스파일러 [pas2js](https://wiki.freepascal.org/pas2js) 공식 릴리스(3.2.0)를 내려받아 고정된 해시와 대조하고, 샘플 프로그램을 컴파일합니다. `app.js`, `require()`, 런처는 바꾸지 않습니다. WelsonJS에는 아직 `.pas` 지원이 없으며, #586의 옵션 A·B·C·F 중 무엇을 택할지는 고객의 답에 달려 있어 아직 정해지지 않았습니다.

이것은 [#416](https://github.com/gnh1201/welsonjs/issues/416)(WelsonJS를 호스팅하는 Pascal 애플리케이션)과 다릅니다. 여기서는 Pascal 소스를 JavaScript로 번역합니다.

## 파일

| 파일 | 용도 |
| --- | --- |
| `version.txt` | 사용하는 pas2js 릴리스. |
| `release-archives.txt` | 플랫폼별 한 줄: `<platform> <sha256> <url>`. 공식 다운로드는 SHA-256이 일치할 때만 사용합니다. URL은 버전이 없는 upstream의 "current" 링크이므로, upstream에 새 릴리스가 나오면 해시가 맞지 않게 되어 스크립트가 사용하지 않고 멈춥니다. |
| `build-pas2js.ps1` | Windows: 릴리스를 내려받아 검증하고 `out\pas2js\win64-x86_64`에 풀어 둔 뒤, 스모크 테스트로 `samples\poc.pas`를 컴파일합니다. |
| `build-pas2js.sh` | Linux(x86_64, aarch64)용 동일 스크립트. 시스템 전체 설치는 하지 않습니다. |
| `run-poc.sh` | `samples/*.pas`를 모두 컴파일(`-Pecmascript5 -Tnodejs`, `rtl.js`를 포함한 `.js` 한 파일)하고 Node.js로 실행해 `samples/<name>.expected.txt`와 출력을 비교한 뒤 `check-es3.js`를 실행합니다. |
| `check-es3.js` | 생성된 `.js`가 ES3 이상으로 필요로 하는 것을 나열합니다([출력이 ES3 이상으로 필요로 하는 것](#출력이-es3-이상으로-필요로-하는-것)). |
| `samples/poc.pas`, `samples/poc.expected.txt` | ObjFPC 프로그램(레코드, 프로퍼티가 있는 클래스, 반복문, `TStringList`, 문자열 함수, 예외)과 기대 출력. |

릴리스는 `out/`(git 무시 대상)에 내려받으며 커밋하지 않습니다. 크기가 약 13~16 MB이고, 배포 여부와 라이선스 고지는 옵션 A에서 결정할 일이기 때문입니다.

## 설치와 실행

```powershell
powershell -ExecutionPolicy Bypass -NoProfile -File native\pas2js\build-pas2js.ps1 [-OutDir <dir>] [-Platform win64-x86_64|linux-x86_64|linux-aarch64] [-Force] [-NoSmokeTest]
```

```bash
native/pas2js/build-pas2js.sh [--out-dir <dir>] [--platform <name>] [--force] [--no-smoke-test]
native/pas2js/run-poc.sh [--pas2js-dir <dir>] [--out-dir <dir>]
```

컴파일러는 `out/pas2js/<platform>/bin/pas2js`(Windows는 `pas2js.exe`)에 있습니다. 릴리스는 자체 `pas2js.cfg`와 함께 그대로 사용하며, pas2js에는 미리 컴파일된 유닛이 없으므로 필요한 RTL과 패키지 소스는 릴리스의 `packages/` 폴더에 있습니다. 직접 컴파일하려면:

```
pas2js -Tnodejs -Pecmascript5 -Jc -Jirtl.js -FUout\pas2js\poc -FEout\pas2js\poc native\pas2js\samples\poc.pas
```

`-Tnodejs` 또는 `-Tbrowser`(기본값)는 RTL이 가정하는 호스트, `-Pecmascript5`(기본값) 또는 `-Pecmascript6`은 언어 수준, `-Jc`는 출력 파일 하나, `-Jirtl.js`는 RTL 포함을 뜻합니다.

## 확인한 것

Linux x86_64, pas2js 3.2.0, Node.js 24에서:

- 릴리스를 내려받아 고정된 SHA-256과 일치하는지 확인하고 풉니다. 해시가 바뀌면 아무것도 풀기 전에 스크립트가 멈춥니다.
- `samples/poc.pas`는 컴파일되어(11개 파일 약 34,800줄, 1초 미만) 98 KB의 `poc.js`가 되고, Node.js에서 기대한 출력을 냅니다(`run-poc.sh` 통과).
- 생성된 파일은 ES3과 ES5로 모두 파싱됩니다(acorn, `ecmaVersion` 3과 5). 문법은 ES3과 호환됩니다. 이 검사는 `acorn` 패키지를 불러올 수 있을 때 `check-es3.js`가 수행하며(임시 폴더에서 `npm install acorn` 후 `NODE_PATH` 지정), WelsonJS의 의존성은 아닙니다.
- `build-pas2js.ps1`을 Linux의 PowerShell 7에서 `-Platform win64-x86_64`로 실행했습니다. 내려받기, 해시 확인, 압축 해제, 두 번째 실행에서의 건너뛰기가 동작합니다.

## 출력이 ES3 이상으로 필요로 하는 것

ES5 대상으로 만든 `poc.js`에 `check-es3.js`를 돌리면 다음 런타임 호출이 나옵니다. WelsonJS의 내장 JScript 엔진에는 없을 수 있습니다(`testloader.js`의 `es5_polyfills` 보고서와, `_modernie` 호스트가 더하는 `core-js` 심 참고).

- `Object.create`(18회, 클래스 구조), `Object.getPrototypeOf`(7), `Object.defineProperty`(1), `Object.keys`(1), `Array.isArray`(3);
- `WriteLn`과 RTL의 디버그 출력이 부르는 `console.log`. 내장 엔진에는 없으므로 WelsonJS에는 작은 `console` 심이 필요합니다(이 샘플은 `process`나 `require`를 호출하지 않습니다. 파일이나 시스템 유닛을 쓰는 프로그램은 `lib/file`, `lib/shell` 같은 호스트 매핑이 더 필요합니다).

문법은 변환이 필요 없으므로, 남은 문제는 WelsonJS가 실행되는 각 환경에서 이 API가 런타임에 있는지뿐입니다. 이 목록은 텍스트 검색이지 증명이 아닙니다. 프로그램이 부르지 않는 것이 나올 수도 있고, 변수를 통한 호출은 볼 수 없습니다. 더 큰 프로그램은 이 샘플보다 RTL을 더 많이 씁니다.

## 확인하지 못한 것

아래는 Windows 환경이 필요하며 #586의 남은 PoC 단계입니다.

- 생성된 JavaScript를 내장 엔진의 `cscript app.js`에서(`core-js` 심이 있을 때와 없을 때), 그리고 런처의 ChakraCore에서 실행하는 것. 출력이 `console.log`로 찍히므로 먼저 작은 WelsonJS 호스트 심(최소한 `console` 객체)이 필요하며, 아직 작성하지 않았습니다.
- 컴파일러 자체를 `htmlfile` 호스트에 올리는 것(옵션 A). 이 폴더는 네이티브 `pas2js` 실행 파일만 사용합니다.
- `build-pas2js.ps1`의 Windows 스모크 테스트(`pas2js.exe`로 샘플 컴파일)는 실행하지 못했습니다. 내려받기와 압축 해제는 확인했습니다.
- 실제 고객 코드: 방언, 유닛, 필요한 라이브러리는 아직 모릅니다(#586의 질문 목록).

## 라이선스

pas2js와 RTL은 Free Pascal 프로젝트가 링크 예외가 있는 GNU Library General Public License로 배포합니다(pas2js 프로젝트와 `COPYING.FPC` 참고. 릴리스 압축 파일 자체에는 라이선스 파일이 없습니다). 릴리스는 빌드 시점에 내려받으며 이 저장소에 저장하지 않습니다. 이를 배포하거나 RTL이 포함된 생성 코드를 배포하려면 `docs/third-party-dependencies.md`가 다른 벤더에 대해 기록한 라이선스 검토가 필요합니다.
