# Linux에서 Wine과 Windows Server LTSC 2025로 WelsonJS 실행

[English](README.md)

이 폴더는 WelsonJS의 Windows Script Host 런타임을 Linux에서 실행한다. Windows용 WelsonJS를 대체하지 않는다. 64비트 Wine 프리픽스를 만들고, Microsoft의 `mcr.microsoft.com/windows/server:ltsc2025` 컨테이너에서 가져온 네이티브 구성 요소로 그 프리픽스를 채운 뒤, 명령 하나로 `app.js`를 시작한다.

```bash
welsonjs-wine app.js helloworld
welsonjs-wine app.js helloworld.coffee
welsonjs-wine app.js helloworld.ts
```

Windows 바이너리는 `setup.sh`를 실행하는 컴퓨터에서 추출한다. 이 저장소에는 넣지 않는다.

[#652](https://github.com/gnh1201/welsonjs/issues/652), [#654](https://github.com/gnh1201/welsonjs/issues/654).

## 확인된 결과

호스트는 Linux x86_64, `wine-12.0-rc3`(WineHQ `wine-devel` `12.0~rc3~trixie-1`, 커밋 `c8cb72863a2413b76c292ed9f2bd79cfcd1ecb32`), 64비트 `WINEPREFIX`다. 이미지는 `mcr.microsoft.com/windows/server:ltsc2025`, OS 빌드 `10.0.26100.34034`다. WelsonJS 소스는 바꾸지 않았다.

> **참고:** `wine-12.0-rc3`은 정식 안정 릴리스가 아닌 **릴리스 후보(Release Candidate)** 버전이다. 또한 Wine 11부터는 별도의 `wine64` 로더가 제거되고 단일 `wine` 바이너리를 사용한다.

수정하지 않은 `app.js`가 두 엔진에서 종료 코드 0으로 끝났다.

| 진입점 | `jscript.dll` (`classic`, 10.8) | `jscript9Legacy.dll` (`jscript9`, 11.0) |
| --- | --- | --- |
| `app.js helloworld` | 통과 | 통과 |
| `app.js helloworld.coffee` | 통과 | 통과 |
| `app.js helloworld.ts` | 통과 | 통과 |

같은 프리픽스에서 다음도 확인했다.

- `WScript.Echo`, `StdIn` / `StdOut` / `StdErr`, `WshShell.Exec`의 표준 출력과 `ExitCode`, `FileSystemObject`, `Dictionary`, `ADODB.Stream`(UTF-8, 그리고 네이티브 `mlang.dll`이 있을 때의 `euc-kr` / `ks_c_5601-1987`).
- `MSXML2.ServerXMLHTTP`, `WinHttp.WinHttpRequest`.
- .NET Framework 4.8(`SHA256Managed`, `UTF8Encoding`)과 Windows PowerShell 5.1(`1+1`이 `2`).
- `WelsonJS.ManagedObject.CreateHtmlDocument`(`IPersistStreamInit`): DOM, `parentWindow.JSON`, `eval`, 인라인 스크립트. `WelsonJS.Dialog`는 `Confirm result: true`.
- 한글 UI와 문자열. `WelsonJS.Dialog`와 GDI `TextOut`이 맑은 고딕과 굴림으로 한글을 그린다. `CreateHtmlDocument`는 두 엔진에서 한국어 `title`, `innerText`, `JSON`을 왕복한다. `LANG=ko_KR.UTF-8`이면 `cscript` 표준 출력이 한글을 CP949 바이트로 유지하고, `//U`는 UTF-16LE로 유지한다.

`cscript.exe`는 JScript 런타임 오류 뒤에도 종료 코드 0을 돌려줄 수 있다. 종료 코드만 보지 말고 출력을 확인한다.

## 파일

| 파일 | 내용 |
| --- | --- |
| `commit.txt` | 패치 기준 Wine 커밋. 40자리 SHA. |
| `version.txt` | 고정된 Wine 릴리스 `12.0-rc3` (릴리스 후보). |
| `source-pins.txt` | 저장소, 태그, 커밋, 버전. `setup.sh --build-wine`은 `git rev-parse HEAD`가 이 커밋과 같은지 확인한다. |
| `image.txt` | 컨테이너 이미지, 플랫폼, 검증에 쓴 OS 빌드. |
| `patches/0001-ntdll-ltsc2025-exports.patch` | Wine 소스 수정. `commit.txt` 위에 적용한다. |
| `patches/0002-d2d1-coincident-bezier-performance.patch` | 겹쳐 있는 베지어 곡선에서 Wine `d2d1`의 경로 도형 계산이 폭발적으로 늘어나는 문제를 막는다. 이 문제로 HTA GUI가 마우스를 움직일 때 몇 초씩 멈췄다. |
| `tools/patch_ntdll.py` | 미리 빌드된 Wine 12.0-rc3 `ntdll.dll`(LTSC 2025 익스포트 8개) 및 `rpcrt4.dll`(`RpcBindingCreateW`) 사본에 리프 스텁을 기록한다. |
| `tools/embed_mui.py` | `en-US/mshtml.dll.mui`의 `.rsrc`를 `mshtml.dll`에 넣는다. |
| `tools/redir_imports.py` | `urlmon.dll`의 API 세트 임포트 두 개를 `shell32.dll`로 돌린다. |
| `tools/extract_image.py` | 표준 입력의 컨테이너 tar에서 `image/files.txt`에 있는 경로만 쓴다. |
| `tools/reg_utf16.py` | `.reg`를 `wine regedit`용 UTF-16 LE로 바꾼다. |
| `reg/` | Lockdown zones, 영역 기능 플래그, JScript 엔진 선택, .NET 4.8, PowerShell, 한글 글꼴. |
| `setup.sh` | 이미지를 받고 프리픽스를 만든 뒤 COM을 등록한다. |
| `bin/welsonjs-wine` | 실행기. |
| `lib/` | 공통 셸, `ntdll` 바인드 마운트, Wine 소스 빌드, `d2d1.dll`만 빌드하는 스크립트. |
| `tests/run-tests.sh` | `py_compile`, PE 단위 테스트, `bash -n`, shellcheck, 그리고 `WINE_SRC`가 있으면 `git apply --check`. |

## 각 조각이 필요한 이유

Wine에 들어 있는 `jscript.dll`, `scrrun.dll`, `wshom.ocx`, `msado15.dll`은 WelsonJS가 쓰는 여러 호출을 `E_NOTIMPL`로 둔다. `WScript.StdIn` / `StdOut` / `StdErr`, `WshExec.ExitCode`, `pipestream`의 읽기·쓰기, `ADODB.Stream`의 불러오기·저장이다. 같은 OS 빌드의 Server Core와 전체 Server 이미지에 네이티브 바이너리가 있다. 전체 Server 이미지에는 Trident(`mshtml.dll` 11.0.26100.34029)와 글꼴도 있다. 앞선 WSH 시험에 쓴 Server Core 파일은 `windows/server:ltsc2025`에 같은 내용으로 들어 있으므로 스크립트는 그 이미지 하나만 받는다.

### `ntdll` 익스포트 ([#654](https://github.com/gnh1201/welsonjs/issues/654))

Wine 12.0-rc3의 PE `ntdll.dll`은 네이티브 LTSC 2025 스택이 임포트하는 함수 8개(`RtlGetSuiteMask`, `NtQuerySecurityAttributesToken`, `RtlQueryPackageClaims`, `RtlQueryFeatureConfiguration`, `RtlRegisterFeatureConfigurationChangeNotification`, `RtlIsMultiSessionSku`, `NtQueryWnfStateData`, `NtUpdateWnfStateData`)를 내보내지 않는다. 로더는 처음 없는 함수에서 중단한다.

| 익스포트 | 임포트하는 쪽 | 반환 |
| --- | --- | --- |
| `RtlGetSuiteMask` | `iertutil.dll`, `urlmon.dll` | `0x110` (`VER_SUITE_SINGLEUSERTS \| VER_SUITE_TERMINAL`). |
| `NtQuerySecurityAttributesToken` | `srpapi.dll` (`SrpGetEnterpriseIds`) | `STATUS_NOT_IMPLEMENTED` (`0xC0000002`). |
| `RtlQueryPackageClaims` | `htmlfile` 문서 안에서 스크립트가 돌 때 `jscript9.dll` | `STATUS_NOT_FOUND` (`0xC0000225`). 패키지 앱이 아닌 토큰에 대해 Wine의 `RtlQueryPackageIdentity`가 이미 돌려주는 값과 같다. |

`WINEDLLOVERRIDES`와 프리픽스 안의 사본은 `ntdll`에 적용되지 않는다. Wine은 그 DLL을 자신의 `x86_64-windows` 디렉터리에서 매핑한다. 익스포트를 넣는 방법은 두 가지다.

1. **소스 빌드** (`setup.sh --build-wine`). 고정된 커밋을 받아 `patches/0001-ntdll-ltsc2025-exports.patch`를 적용하고 `native/out/wine/wine-install`에 설치한다. 시스템 Wine은 바꾸지 않는다.
2. **미리 빌드된 Wine 12.0-rc3** (기본, 예: `/opt/wine-devel/bin/wine`의 WineHQ `wine-devel`). `tools/patch_ntdll.py`가 x86_64 리프 스텁(`mov eax, imm32; ret`)을 `ntdll.dll`과 `rpcrt4.dll`(`wineboot.exe`가 네이티브 `wininet.dll`을 로드할 때 필요한 `RpcBindingCreateW`) 개인 사본에 쓴다. `lib/with-ntdll.sh`가 사용자·마운트 네임스페이스(`unshare -Urm`) 안에서 그 사본을 시스템 파일 위에 바인드 마운트한다. 시스템 파일은 수정하지 않는다. 네트워크 네임스페이스는 격리하지 않아서 HTTP 모듈이 호스트 네트워크를 쓴다.

미리 빌드된 도우미는 Wine 12.0-rc3 DLL 배치(`.text`/`.edata` 빈 공간과 정확한 함수 프롤로그; 바이트 패턴 패처는 불일치 시 즉시 실패)에 맞춰 확인했다. 다른 Wine 빌드에서 실패하면 고정된 `12.0-rc3` 패키지를 설치하거나 `--build-wine`을 쓴다.

### `LdrLoadAlternateResourceModule`과 `mshtml.dll.mui`

이 이미지의 `mshtml.dll`은 언어 중립 바이너리다. `CMediaElement`가 읽는 `RT_STRING`(`LoadStringW` id `0x340`, `0x30b`, `0x30c`, `0x301`, `0x302`, `0x371`)은 `en-US\mshtml.dll.mui`에 있다. Wine 12.0-rc3도 `dlls/ntdll/ntdll.spec`에서 `LdrLoadAlternateResourceModule`을 `@ stub`으로 둔다. 현재 Wine `master`에도 그 스텁이 남아 있다. 그래서 `LoadStringW`가 0을 반환하고, `createElement("video")`와 `createElement("audio")`가 `0x8000ffff`로 실패하며, `app.js`가 한 스크립트로 이어 붙인 core-js, html5shiv, modernizr, CoffeeScript 또는 TypeScript 컴파일러가 컴파일러 전에 멈춘다.

스텁이 실패 상태만 반환하게 바꾸는 소스 수정은 문자열을 불러오지 않는다. 실제 MUI 로더는 언어 디렉터리를 찾고, 폴백 목록을 따르고, `LdrUnloadAlternateResourceModule`과 짝을 맞춰야 한다. 검증은 그 경로로 하지 않았고, 세 개의 리프 익스포트보다 범위가 크다.

검증된 수정은 `tools/embed_mui.py`다. MUI의 `.rsrc` 섹션을 `mshtml.dll` 끝에 붙이고 리소스 데이터 디렉터리를 그곳으로 돌린다. 그러면 `LoadStringW`가 DLL 안에서 문자열을 찾는다. `setup.sh`는 항상 이 단계를 수행한다. Wine 패치는 `LdrLoadAlternateResourceModule`을 바꾸지 않는다.

### `urlmon.dll` API 세트

네이티브 `mshtml.dll`은 네이티브 `urlmon.dll`이 필요하다. Wine의 내장 `urlmon.dll`에는 서수 520이 없다. 그 `urlmon.dll`은 다음을 임포트한다.

- `api-ms-win-shell-namespace-l1-1-0.dll` (`SHParseDisplayName`)
- `api-ms-win-core-commandlinetoargv-l1-1-0.dll` (`CommandLineToArgvW`)

Wine 12.0-rc3에도 이 포워더가 없다. 두 함수는 Wine의 `shell32.dll`이 내보낸다. `tools/redir_imports.py`가 임포트 이름 두 개를 제자리에서 고친다. 새 이름은 원래 이름보다 길면 안 된다.

### 첫 `htmlfile` 호출과 `0x8000ffff`

`htmlfile`(`{25336920-03F9-11CF-8FD0-00AA00686F13}`)의 첫 `CoCreateInstance`에서 네이티브 `mshtml.dll`은 `HKLM\Software\Microsoft\Windows\CurrentVersion\Internet Settings\Lockdown_Zones`를 연다. 기본 Wine 프리픽스에는 이 키가 없다. DLL은 이어서 `FEATURE_IGNORE_ZONES_INITIALIZATION_FAILURE_KB945701`을 보고, 그 값이 없으면 `0x8000ffff`를 반환한다. 같은 프로세스의 두 번째 호출은 성공할 수 있다. 실패한 첫 시도가 프로세스를 이미 초기화된 것으로 표시하기 때문이다. `app.js`는 다시 시도하지 않으므로 `helloworld.coffee`와 `helloworld.ts`가 첫 호출에서 실패했다.

`reg/lockdown_zones.reg`는 LTSC 2025 `SOFTWARE` 하이브에서 내보낸 영역 `0`부터 `4`다. 그 내보내기의 영역 `4`는 `Icon`에서 끝나고 `LowIcon`과 `PMDisplayName`은 없다. `setup.sh`가 이를 가져온다. `cscript.exe`와 `wscript.exe`에 대해 `FEATURE_IGNORE_ZONES_INITIALIZATION_FAILURE_KB945701`도 설정한다(`reg/feature_zones.reg`). 둘 중 하나면 충분하고, 둘 다 적용한다.

### `d2d1` 경로 도형 성능

네이티브 `mshtml.dll`은 CSS `border-radius` 테두리를 Direct2D 경로 도형으로 그린다. 그중 일부(예: 위쪽 모서리만 둥글고 위쪽 테두리가 없는 패널 헤더)에는 서로 정확히 겹쳐 있는 2차 베지어 곡선이 들어 있다. Wine 12.0-rc3의 `d2d_geometry_intersect_bezier_bezier()`는 이렇게 겹친 곡선 쌍을 잘게 나눈 끝 구간마다 교차점을 기록해서, 곡선 두 개를 천 개 안팎으로 쪼갠다. 이어서 `d2d_geometry_resolve_beziers()`가 겹친 제어 삼각형을 계속 분할한다. `ID2D1GeometrySink::Close` 한 번이 0.5~1.8초까지 걸리고, 호버나 다시 그리기가 일어날 때마다 반복되므로 마우스 이동과 그다음 키 입력이 몇 초씩 멈춘다.

`patches/0002-d2d1-coincident-bezier-performance.patch`는 교차점 탐색에서 겹친 베지어 쌍을 건너뛰고, 겹침 검사에서 겹친 제어 삼각형과 경계 상자가 떨어진 쌍을 제외하고, 서브픽셀 크기의 얇은 조각은 더 나누지 않으며, 반대 방향으로 겹친 쌍이 만드는 폭 0짜리 조각을 그리지 않는다. 적용하면 WelsonJS HTA 페이지에서 1 ms를 넘는 `Close` 호출이 없고, 렌더링 결과는 픽셀 단위로 같다.

`setup.sh --build-wine`은 `patches/`의 모든 파일을 적용한다. 기본 경로는 미리 빌드된 WineHQ 패키지를 쓰고, `tools/build_hta_shims.py`가 그 패키지의 `d2d1.dll`을 프리픽스에 `d2d1_wine.dll`로 복사한다(`d2d1.dll` 프록시가 이 파일을 불러온다). 복사한 뒤 `setup.sh`는 `lib/build-d2d1.sh`를 실행한다. 이 스크립트는 고정된 소스에 `patches/`를 적용해 `d2d1.dll`만 빌드하고 `d2d1_wine.dll`로 설치한다. 여기에는 `git`, `x86_64-w64-mingw32-gcc`, Wine의 `widl`과 `winegcc`가 필요하다. 작업 디렉터리에 고정된 소스가 없으면 `wine-12.0-rc3` 태그를 받는다.

이 추가 빌드에 필요한 도구는 필수가 아니다. `lib/build-d2d1.sh`는 소스를 받거나 빌드하기 전에 모든 도구를 확인한다. 도구가 없거나, Wine 소스를 받지 못하거나(예: 오프라인), 빌드에 실패하면 `setup.sh`는 d2d1 성능 패치가 적용되지 않아 UI가 느리다는 눈에 띄는 경고를 출력한다. 경고에는 없는 도구나 실패한 단계가 나오며, 설치 마지막에 같은 경고를 한 번 더 출력한다. 그 뒤 `setup.sh`는 사용 중인 Wine에서 복사한 d2d1.dll(기본 경로에서는 WineHQ의 원본 d2d1.dll)로 계속 진행한다. 없는 도구를 설치하거나 경고에 나온 오류를 해결한 뒤 `setup.sh`를 다시 실행하면 패치된 d2d1.dll이 설치된다. `x86_64-w64-mingw32-gcc`가 없으면 HTA 심(`tools/build_hta_shims.py`)도 건너뛰므로 `d2d1.dll` 프록시와 `d2d1_wine.dll`이 없고, HTA 뷰어는 Wine 내장 d2d1.dll을 쓴다. HTA GUI를 쓰려면 이 도구를 설치한다.

### 엔진 선택

`HKLM\Software\Policies\Microsoft\Internet Explorer\Main\JScriptReplacement`:

- `0`은 클래식 `jscript.dll`(10.8). 기본값이다.
- `1`은 `jscript9Legacy.dll`(11.0). Windows Server 2025의 기본값이다.

`welsonjs-wine --engine classic|jscript9`는 `cscript`를 시작하기 전에 이 값을 쓴다.

### 그 밖의 네이티브 구성 요소

| 구성 요소 | 이유 |
| --- | --- |
| `mlang.dll`과 `en-US\mlang.dll.mui` | ADO가 `euc-kr` / `ks_c_5601-1987`을 받는다. 없으면 `SHELL.exec`와 여러 모듈이 빈 문자열을 반환한다. |
| `Program Files\Common Files\System\ADO`의 `msado15.dll`, `msdart.dll` | 네이티브 ADO가 이 대소문자의 디렉터리를 찾는다. DLL 오버라이드가 찾도록 `system32`에도 복사한다. |
| `reg.exe` | Wine의 `reg.exe`는 `lib/registry.js`가 만드는 명령줄 일부를 거절한다. |
| .NET Framework 4.8(`Framework64\v4.0.30319`, `assembly\GAC_64`, `assembly\GAC_MSIL`), `mscoree.dll`, CLR CRT DLL, `OnlyUseLatestCLR=1` | `SHA256Managed`, `UTF8Encoding`, `WelsonJS.ManagedObject`. `cscript`는 GAC에서 `System`과 `System.Windows.Forms`를 불러온다. v2.0과 v3.5 어셈블리는 CLR 4로 올라간다. |
| `WindowsPowerShell\v1.0`과 PowerShell 엔진 키 | `lib/powershell`. |
| `wininet.dll` | Wine 12.0-rc3 내장 `wininet.dll`에 `UrlCacheRetrieveEntryFile`이 없다. |
| `srpapi.dll`, `msIso.dll`, `wkscli.dll` | 네이티브 MSHTML 스택이 임포트한다. |
| `regsvr32`로 등록한 `jscript9.dll` | `CreateHtmlDocument` 안의 스크립트. |
| 한글·UI 글꼴, `FontLink\SystemLink`, `FontSubstitutes` | 대화 상자와 GDI의 한글. `batang.ttc`, 궁서, `ngulim.ttf`는 이 이미지에 없다. 대체 이름은 있는 글꼴을 가리킨다. |
| 추가 시스템 글꼴(`reg/system_fonts.reg`) | `marlett.ttf`는 user32와 comctl32에서 스크롤바 화살표와 콤보 상자(`<select>`) 화살표를 그린다. 없으면 그 화살표가 빈 상자로 나온다. 설치는 `symbol.ttf`, `wingding.ttf`, `webdings.ttf`, Times New Roman과 Arial·Courier New·Consolas의 굵게/기울임 글꼴, `seguisym.ttf`, `seguihis.ttf`, `segmdl2.ttf`, `segoeicons.ttf`, `msgothic.ttc`, `simsun.ttc`, Verdana, Georgia, Trebuchet MS, Comic Sans MS, Impact도 복사한다. mshtml과 페이지 CSS가 요청할 수 있는 글꼴이다. `image/files.txt`에 `optional`로 적혀 있어, 이 글꼴들이 추가되기 전에 만든 추출본도 `--skip-extract`로 설치할 수 있고 설치 스크립트가 경고한다. 일반 재실행은 추출한 뒤 `image/files.txt`가 바뀌었으면 이미지를 다시 추출한다. 글꼴은 설치할 때 사용자의 이미지에서 복사하며 저장소에 커밋하지 않는다. |

`dispex.dll`은 복사하고 오버라이드한다. `setup.sh`는 이 DLL에 `regsvr32`를 실행하지 않는다. `wineboot -i`가 프록시/스텁 CLSID를 이미 등록하고, 네이티브 `DllRegisterServer`는 Wine에서 페이지 폴트를 낸다. 설치는 `HKCU\Software\Wine\WineDbg\ShowCrashDialog`를 0으로 두고 `winedbg.exe=d`를 더해, 충돌이 나도 헤드리스 실행이 디버거 창에서 멈추지 않게 한다. `msxml6.dll`은 Wine에 둔다.

네이티브 `cscript.exe`에는 윈도 스테이션이 필요하다. 없으면 `Initialization of the Windows Script Host failed. (Invalid window handle.)`로 끝난다. 실행기는 `DISPLAY`가 없거나 `--headless`일 때 `xvfb-run -a`를 쓴다. 시작하기 전에 선택한 프리픽스의 `wineserver -k`를 실행하므로, 그 프리픽스를 쓰던 Wine 프로세스는 모두 멈춘다.

## 설치

기본 경로에 필요한 것: Wine 12.0-rc3(`wine`), `python3`, `tar`, `sha256sum`, `readlink`, `timeout`(coreutils, `--timeout 0`이면 필요 없음), `xvfb`, `unshare`(util-linux). `crane`이나 대체 Roslyn 컴파일러를 받아야 하면 `curl`이 필요하다. `unzip`은 그 대체 컴파일러에만 필요하다. `xdotool`이 있으면 실행기가 `helloworld`의 `Confirmation` 대화 상자에서 Alt+Y를 보낸다. 리다이렉트된 콘솔의 한글에는 `ko_KR.UTF-8`이 필요하다.

이미지 내보내기에는 `crane`을 쓴다. `PATH`에 없으면 `setup.sh`가 crane v0.22.1을 작업 디렉터리에 받고 SHA-256을 확인한다.

```bash
native/wine/setup.sh --install-launcher
```

이 명령은 다음을 한다.

1. `mcr.microsoft.com/windows/server:ltsc2025`(`windows/amd64`)를 임시 tar로 내보낸 뒤 `image/files.txt`에 있는 파일만 남긴다. 하드링크(중첩 포함)는 일반 파일로 쓰고, 아카이브의 파일 이름 대소문자를 유지한다. 이미지 이름이 같으면 레지스트리의 태그가 새 이미지로 바뀌어도 다시 실행할 때 이 추출본을 재사용한다. 다시 추출하려면 `native/out/wine/image`를 지운다.
2. `$XDG_DATA_HOME/welsonjs/wine-prefix`(또는 `~/.local/share/welsonjs/wine-prefix`)에 64비트 프리픽스를 만든다. 프리픽스는 저장소 밖에 둔다. `setup.sh`는 git 트리 안의 프리픽스를 거절한다. 네이티브 DLL을 복사하기 전에 `WINEDLLOVERRIDES=mscoree,mshtml=`로 `wineboot -i`를 실행한다. 그래야 Wine이 `Internet Settings\Zones`와 `ZoneMap`을 쓰고 Mono/Gecko 설치 창을 열지 않는다.
3. DLL을 복사하고, MSHTML 리소스를 넣고, `urlmon.dll` 임포트를 돌리고, 미리 빌드된 Wine이면 `ntdll.dll`을 패치한다.
4. 레지스트리 파일을 가져오고, COM 서버를 등록하고, `mscorlib.dll`을 등록해 `System.Security.Cryptography.SHA256Managed`와 `System.Text.UTF8Encoding`이 만들어지게 한다. `WelsonJS.ManagedObject.dll`은 Roslyn으로 빌드한다(`/langversion:7.3`. 이미지의 `csc.exe`는 C# 5까지만 받는다). `RegAsm.exe /codebase`로 등록한다. 등록은 `WINEDLLOVERRIDES=mscoree=n;urlmon,wininet=b`로 실행한다. 네이티브 `urlmon`과 `wininet`은 Wine이 구현하지 않은 API 세트를 임포트하기 때문이다. `--managed-object-dll`은 이미 빌드한 DLL을 등록한다.
5. 한 줄짜리 `cscript` 연기 테스트를 실행한다.
6. `--install-launcher`이면 `~/.local/bin/welsonjs-wine` 링크를 만든다.

자주 쓰는 옵션:

```bash
native/wine/setup.sh --help
native/wine/setup.sh --prefix "$HOME/welsonjs-wine" --engine classic
native/wine/setup.sh --wine-bin /opt/wine-devel/bin/wine
native/wine/setup.sh --build-wine --jobs "$(nproc)"
native/wine/setup.sh --skip-extract          # native/out/wine/image 재사용
native/wine/setup.sh --managed-object-dll /path/to/WelsonJS.ManagedObject.dll
native/wine/setup.sh --force                 # 이 스크립트가 만든 프리픽스 삭제
```

`--build-wine`에는 Git, C 툴체인, `flex`, `bison`, 그리고 Wine `configure`가 요구하는 라이브러리가 필요하다. `--enable-win64`를 넘기므로 결과는 64비트 Wine이다. 작업 파일은 `native/out/wine/`에 둔다(git이 무시한다).

이미지는 압축만 해도 수 GB다. 추출은 프레임워크 트리, .NET GAC, PowerShell, 목록의 DLL과 글꼴만 남기고 컨테이너 전체를 풀지 않는다. 임시 tar는 추출 뒤 지우며, 압축을 푼 이미지 크기만큼의 빈 공간이 필요하다. 이미 풀어 둔 추출본은 같은 이미지와 플랫폼에서 나왔고 `GAC_64`와 `GAC_MSIL`이 있을 때만 다시 쓴다.

Roslyn은 `dotnet`과 `Roslyn/bincore/csc.dll`이 있으면 .NET SDK에서 가져온다. 없으면 `setup.sh`가 `Microsoft.Net.Compilers` 4.2.0을 받아 그 `csc.exe`를 Wine에서 실행한다. `csc.exe`와 `csc.exe.config`는 스테이징 디렉터리에 복사하고, 나머지 Roslyn 파일과 프레임워크 DLL은 심볼릭 링크로 둔다. 같은 이름의 Roslyn DLL은 프레임워크나 GAC 복사본보다 앞에 둔다.

`app/assets/js`는 git에 없다. `app.js`가 core-js와 컴파일러를 불러오기 전에 `restoreAppAssets.ps1`로 복원한다. 그 디렉터리에 core-js 파일이 없으면 실행기가 경고한다.

## 실행기

```bash
welsonjs-wine --engine classic app.js helloworld
welsonjs-wine --engine jscript9 app.js helloworld.coffee
welsonjs-wine --engine jscript9 app.js helloworld.ts
welsonjs-wine --locale ko_KR.UTF-8 app.js helloworld
welsonjs-wine --prefix "$HOME/welsonjs-wine" --headless --timeout 180 app.js helloworld
```

체크아웃에서 링크 없이:

```bash
native/wine/bin/welsonjs-wine app.js helloworld
```

작업 디렉터리는 저장소 루트가 되므로 `app.js`와 `lib/`가 해석된다. 옵션:

| 옵션 | 의미 |
| --- | --- |
| `--engine classic\|jscript9` | `JScriptReplacement` 0 또는 1. 기본값은 `setup.sh`가 기록한 값. |
| `--prefix PATH` | `WINEPREFIX`. 기본값을 바꾸는 다른 방법은 `WELSONJS_WINEPREFIX`. |
| `--headless` | 항상 `xvfb-run -a`. `DISPLAY`가 없을 때도 자동이다. |
| `--display` | 현재 `DISPLAY`를 쓰고 Xvfb를 시작하지 않는다. |
| `--locale NAME` | `LANG`과 `LC_ALL`. 생략하면 `ko_KR.UTF-8` 로캘이 있을 때 그것을 쓴다. |
| `--timeout SECONDS` | 이 초가 지나면 `cscript`를 멈춘다. 기본 180. `0`은 기다린다. 0이 아닌 제한 시간에는 coreutils의 `timeout` 명령이 필요하다. |
| `--no-auto-dialog` | 제목이 `Confirmation`인 창에 Alt+Y를 보내지 않는다. |
| `--debug` | `WINEDEBUG=-all`을 강제하지 않는다. |

`helloworld.js`는 `WelsonJS.Dialog.Confirm`을 호출한다. Xvfb에서는 클릭할 수 없으므로, `xdotool`이 있으면 실행기가 그 창에 Alt+Y를 보낸다. 이는 `--headless`를 쓰거나 `DISPLAY`가 없을 때 사용하는 전용 Xvfb 디스플레이에서만 하므로, 데스크톱에서 다른 프로그램의 `Confirmation` 창을 승인하지 않는다. 데스크톱에서는 직접 Yes를 누른다. `--no-auto-dialog`는 대화 상자를 그대로 둔다.

## 검사

```bash
native/wine/tests/run-tests.sh
WINE_SRC=/path/to/wine-12.0-rc3 native/wine/tests/run-tests.sh
```

단위 테스트는 작은 PE 파일을 만든다. Windows를 받거나 Wine을 실행하지 않는다. `WINE_SRC`는 `commit.txt`의 커밋이 있는 git 체크아웃이어야 한다. 스크립트는 그 커밋을 아카이브한 뒤 패치에 `git apply --check`를 실행한다.

## HTA GUI 뷰어 (`mshta.exe` 및 `welsonjs-hta`)

`setup.sh`는 원본 Windows Server LTSC 2025의 `mshta.exe`와 `msls31.dll`을 네이티브 `mshtml.dll`과 함께 추출하고, `reg/mshtml_gpu.reg`(`FEATURE_GPU_RENDERING=1`)와 `reg/hta_zones.reg`(HTA 뷰어용 Zone 0 스크립트/ActiveX 정책 및 `FEATURE_LOCALMACHINE_LOCKDOWN=0`)를 등록하며, Wine의 `ntdll.dll`(미리 빌드된 Wine에서만. `--build-wine`은 소스를 패치한다), `kernelbase.dll`, `kernel32.dll`, `d3d11.dll`의 개인 복사본을 패치해 바인드 마운트한다. `x86_64-w64-mingw32-gcc`가 설치되어 있으면 작은 네이티브 심 3개(`ext-ms-win-shell32-shellfolders-l1-1-0.dll`, 모든 ordinal을 보존하면서 `PathFileExistsAndAttributesW`를 추가한 `shlwapi.dll` 프록시, 그리고 IE9 둥근 패널/입력란/버튼 테두리를 정상 렌더링하기 위해 `ID2D1Geometry::CombineWithGeometry`를 구현한 `d2d1.dll` 프록시)도 자동으로 빌드한다.

`bootstrap.js`는 `bin\x86\welsonjs-hta.exe`, `bin\x64\welsonjs-hta.exe`, `bin\x64\welsonjs-hta-mshtml.exe` 순서로 확인한 뒤 없으면 `mshta.exe`로 넘어가며, `app.hta`의 절대 경로를 전달한다. `welsonjs-wine`은 저장소의 상위 디렉터리를 Wine 드라이브 `W:`로 연결해 저장소가 `W:\<저장소 이름>`이 되며, 저장소가 `Z:` 아래의 별도 Linux 마운트 지점에 있더라도 네이티브 `urlmon.dll`이 `file:///W:/<저장소 이름>/app.hta`를 Zone 0(내 컴퓨터)으로 인식하도록 한다.

Linux에서 `native/yaww` 서브모듈을 직접 수정하지 않고 MinGW-w64로 64비트 `welsonjs-hta` MSHTML 뷰어를 크로스 컴파일하려면 다음 스크립트를 실행한다.

```bash
native/wine/tools/build-welsonjs-hta.sh
```

이 스크립트는 `native/welsonjs-hta`와 `native/yaww`를 작업 디렉터리로 스테이징하고, 고정 커밋의 ReactOS ATL 헤더를 받아 MinGW/Wine 호환성 패치 3곳(`yaww/cmake/ChakraCore.cmake`의 MinGW 허용, `yaww/webview_chakra.hpp`의 GCC 생성자 분리, `yaww/webview.hpp`의 `READYSTATE_UNINITIALIZED` 및 Wine ATL `IAxWinHostWindow` 미구현 처리)을 적용한 뒤 `bin/x64/`에 `welsonjs-hta.exe`, `welsonjs-hta-mshtml.exe`, `ChakraCore.dll`, `webview.js`를 설치한다.

참고: `native/yaww`는 git 서브모듈이므로, 스테이징 패치 없이 빌드하려면 위 3곳의 변경을 업스트림 `yaww` 저장소에 반영하는 것이 좋다.

## 알려진 제한

- 64비트만 지원한다. 프리픽스는 `WINEARCH=win64`이고 `--build-wine`은 `--enable-win64`를 넘긴다.
- `wine-12.0-rc3`은 릴리스 후보(RC) 버전이다. 미리 빌드된 DLL 패치는 Wine 12.0-rc3의 PE 배치와 함수 프롤로그에 맞으며 불일치 시 즉시 실패한다. 다른 빌드는 고정된 `12.0-rc3` 패키지를 설치하거나 `--build-wine`을 쓴다.
- 두 경로 모두 사용자 네임스페이스(`unshare -Urm`)가 필요하다. 미리 빌드된 Wine 경로는 패치한 `ntdll.dll`을 바인드 마운트하고, 두 경로 모두 패치한 `wbemprox.dll`을 바인드 마운트한다. `--build-wine`은 `ntdll.dll` 마운트만 건너뛴다. 일부 Ubuntu는 `kernel.apparmor_restrict_unprivileged_userns=0`이 필요하다.
- `dispex.dll`은 `regsvr32`로 등록하지 않는다. DLL은 복사하고 오버라이드한다.
- 헤드리스 `powershell.exe`는 콘솔 호스트가 글꼴을 요청하면(`UpdateLocaleSpecificFont`) 빈 출력을 낼 수 있다. `lib/powershell`은 `cmd /c` 리다이렉션으로 확인했다.
- `ADODB.Stream`은 `utf-8`, `euc-kr`, `ks_c_5601-1987`, `iso-2022-kr`을 받는다. `cp949`와 `x-windows-949`라는 이름은 받지 않는다.
- `LANG=C.UTF-8`이면 리다이렉트된 `cscript` 표준 출력이 한글을 `?`로 바꾼다.
- 프리픽스의 `ACP`와 `HKCU\Control Panel\International`은 `en-US`로 두어 기본 ANSI 코드 페이지를 바꾸지 않는다.
- Wine Gecko는 설치하지 않는다. HTML은 네이티브 `mshtml.dll`을 탄다.
- `cscript` 종료 코드 0이 런타임 오류가 없었다는 뜻은 아니다.

## 기준 커밋을 바꿀 때

1. `commit.txt`, `source-pins.txt`, `version.txt`를 함께 바꾼다. 커밋은 주석이 붙은 `wine-12.0-rc3` 태그가 가리키는 커밋이다(`refs/tags/wine-12.0-rc3^{}`의 `git ls-remote`). 태그 오브젝트가 아니다.
2. `ntdll.spec`, `version.c`, `rtl.c`의 문맥이 움직였으면 `patches/0001-ntdll-ltsc2025-exports.patch`를, `dlls/d2d1/geometry.c`가 움직였으면 `patches/0002-d2d1-coincident-bezier-performance.patch`를 고치고 `WINE_SRC=... native/wine/tests/run-tests.sh`로 확인한다.
3. 미리 빌드된 도우미가 여전히 필요하면 Wine `ntdll.dll`의 `.text`와 `.edata`에 여유가 있는지 확인한다. 스텁 즉시값은 `tools/patch_ntdll.py`의 `DEFAULT_EXPORTS`에 있고 패치의 C 함수와 같아야 한다. 또한 Wine 12.0-rc3 전용 우회 패치(`tools/patch_kernelbase.py`의 `VirtualProtect` `PAGE_WRITECOPY` 정규화, `rpcrt4.dll` `RpcBindingCreateW`, `tools/d2d1_proxy.c`의 `CombineWithGeometry` — `AddArc`와 `ID2D1GeometryGroup` 채우기 모드는 Wine 12.0-rc3에서 네이티브 구현됨)도 함께 확인한다.
4. `image.txt`를 실제로 실행한 이미지로 맞추고, `Lockdown_Zones`를 다시 내보내면 `reg/lockdown_zones.reg`도 맞춘다.

## 라이선스

WelsonJS는 GPL-3.0-or-later다. 패치에 추가한 Wine 함수는 업스트림에 제안할 수 있도록 Wine의 LGPL-2.1-or-later를 따른다.

Windows 바이너리, 글꼴, .NET Framework는 Microsoft 컨테이너 이미지에서 온다. `setup.sh`를 실행하면 사용자가 내려받는다. 이 저장소는 그것들을 재배포하지 않는다. 그 파일에는 사용자의 컴퓨터에서 Microsoft의 Windows 및 컨테이너 이미지 라이선스가 적용된다.
