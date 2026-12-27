# 변경 내역

[English version](CHANGELOG.md)

이 파일은 WelsonJS의 주요 변경 사항을 기록합니다. 형식은 [Keep a Changelog](https://keepachangelog.com/ko/1.1.0/)를 따릅니다.

- 각 버전은 이 저장소의 Git 태그이며, 날짜는 태그 날짜입니다.
- 내용은 GitHub 릴리스 노트, 병합된 풀 리퀘스트, 태그 사이의 커밋 이력에서 가져왔습니다. 릴리스 노트가 없는 릴리스는 커밋을 바탕으로 정리했습니다.
- 변경이 이슈와 연결되는 경우 이슈 번호를 링크했습니다. 릴리스 노트가 이슈를 명시했거나, 커밋이나 풀 리퀘스트가 이슈를 참조했거나, ("관련"으로 표시) 변경이 이슈에 적힌 내용을 구현하는 경우입니다.

태그에 관한 참고 사항:

- `0.7.34`는 0.2.7.34 버전의 태그입니다(이름이 잘못 붙음). 이 무렵 버전이 `0.2.7.x`가 아니라 `2.7.x`로 표시되는 문제도 있었으며, 0.2.7.36에서 고쳤습니다.
- 0.2.7.35, 0.2.7.58, 0.2.7.59에는 태그가 없습니다.
- `0.2.5`, `0.2.5.2`, `0.2.7.5-PRE`, `0.2.7.33`, `0.7.34`에는 GitHub 릴리스 노트가 없습니다.

## [Unreleased]

### 추가

- WelsonJS Launcher는 설치된 `llama-server.exe`가 NPU를 표시하면 llama.cpp 모델을 NPU에서 실행합니다(Hexagon NPU, `ggml-hexagon` 백엔드가 있는 llama.cpp 빌드가 필요하며 게시된 빌드에는 없음). 새 설정 `LlamaCppNpuModels`(기본값 `frognano_4b_2609`)의 모델은 NPU에서 시작하고, 다른 모델은 모두 CPU에 남으며, NPU에서 불러오지 못한 모델은 CPU에서 불러옵니다. `lib/language-inference-engine.js`는 llama.cpp 모델을 먼저 launcher를 통해 불러오므로 스크립트에도 적용됩니다. llama.cpp 폴더 경로가 ASCII가 아니면(예: 한글 사용자 이름 아래) NPU에 필요하므로 NPU 라이브러리를 `%ProgramData%\WelsonJS-llamacpp-htp-<사용자 SID>`에 복사합니다. `LlamaCppNpu`(`auto` 또는 `off`)로 끌 수 있고, `/llamacpp/status`는 이 상태를 `server.npu`로 알려줍니다. `docs/llamacpp-launcher-api.md`를 보세요.

### 변경

- WelsonJS의 llama.cpp 빌드가 bitnet.cpp의 llama.cpp 포크(`390c307`, upstream보다 커밋 3857개 뒤처짐) 대신 upstream llama.cpp(`ggml-org/llama.cpp` `a730967`, 버전 이름표 `v1.2.0.a730967.3`)를 기반으로 합니다. BitNet의 I2_S 타입과 커널, `bitnet-b1.58` 아키텍처는 이전 수정과 함께 포크에서 `native/llamacpp/patches/0003-bitnet-i2s.patch`로 옮겼고, TL1/TL2 룩업 테이블 커널은 옮기지 않았습니다. STQ1_0은 `0002-stq1_0.patch`, Windows 빌드 변경은 `0001-windows-build.patch`입니다. upstream에 이미 있는 EmbeddingGemma 2와 Spark-X2.5 백포트는 없어졌습니다. arm64 빌드에는 더 이상 `host-cxx.cmd` 래퍼가 필요하지 않습니다.
- 타입 번호: STQ1_0은 ggml 타입 44, 파일 타입 43(AngelSlim의 현재 번호), I2_S는 ggml 타입 36, 파일 타입 44입니다. upstream의 번호는 모두 upstream의 뜻 그대로입니다. 예전 STQ1_0 파일(타입 42나 43)은 텐서 크기가 맞으면 STQ1_0으로 읽고, 파일 타입은 텐서 타입으로 표시합니다. `llama-quantize`에서는 타입을 이름으로 고르세요. 번호가 바뀌었습니다(STQ1_0은 44, I2_S는 41이었음).

### 수정

- `AngelSlim/Hy-MT3-1.8B-1.25bit-GGUF`를 불러오지 못했습니다("failed to load model"). 이 파일은 STQ1_0을 타입 44, 파일 타입 43으로 저장하는데, 이전 빌드는 이 번호를 몰랐습니다([#641](https://github.com/gnh1201/welsonjs/issues/641)).
- I2_S 이식과 BitNet 모델 코드를 고쳤습니다(`0003-bitnet-i2s.patch`, 빌드 `v1.2.0.a730967.2`와 `.3`, [#649](https://github.com/gnh1201/welsonjs/pull/649) 리뷰에서 발견). QKV 가중치가 합쳐졌거나 Q/K/V 바이어스가 있는 Qwen3 GGUF 파일이 다시 로드됩니다(BitNet 정규화가 없어도 BitNet 경로가 upstream의 `build_qkv`를 대신했음). `llama-quantize`가 작은 `--max-buffer-size`에서 I2_S로 양자화하다 멈추지 않습니다. AVX2 I2_S 내적은 넘칠 수 있던 16비트 레인 누적을 32번이 아니라 16번씩 합니다. CPU I2_S 행렬 곱은 행 범위를 제한하고 고정된 16 KiB 스택 버퍼를 씁니다. 값이 모두 0인 활성 행은 NaN이 아니라 0이 됩니다(스케일이 0이었고 행렬 곱이 그 값으로 나눔). I2_S 경로는 자신이 읽는 F32 활성값만 받습니다. BitNet b1.58 2B-4T의 탐욕 디코딩 출력은 그대로입니다.

## [0.2.7.63p1] - 2026-12-18

0.2.7.63의 패치 릴리즈입니다. 바이너리와 `artifacts.zip`은 0.2.7.63과 같고, 설치 프로그램과 그 스크립트만 바뀌었습니다.

### 수정

- 0.2.7.62에서 0.2.7.63으로 업그레이드하면 0.2.7.63에서 이름이 바뀌거나 교체된 외부 스크립트(`core-js-3.49.0.wsh.js`, `is-0.9.0.js` 외 8개)가 `.integrity` 파일과 함께 `app\assets\js`에 남았고, 그 해시가 `app\assets\integrity.json`에 없어 `restoreAppAssets.ps1`이 파일마다 실패했습니다. 이제 `restoreAppAssets.ps1`은 해시가 새 `app\assets\retired-assets.txt`에 있고 `integrity.json`에 없는 사이드카를 건너뛰며, 아무것도 지우거나 내려받지 않습니다. 이 목록에는 그 10개와, 스크립트가 파일만 지우고 사이드카는 남겨 두던 `jquery-1.11.3.min.js`의 해시가 있습니다. 스크립트는 이제 파일을 지우지 않습니다.

## [0.2.7.63] - 2026-12-18

업그레이드하기 전에:

- 설치 프로그램이 런처의 설정 파일(`bin\x86\WelsonJS.Launcher.exe.config`)을 바꿉니다. 직접 바꾼 값은 적어 두었다가 업그레이드한 뒤 다시 설정하세요.
- JDK 구성 요소의 이름이 `microsoft_jdk`에서 `jdk`로 바뀌었습니다. 현재 사용자용으로 OpenJDK의 압축을 풀고 `JAVA_HOME`과 사용자 `PATH`를 설정하며, 이전 구성 요소가 `%APPDATA%\welsonjs\microsoft_jdk\`에 남긴 것을 지웁니다.
- `WelsonJS.Cryptography`의 이전 `HightAlgorithm`이나 `HightEcbTransform`으로 암호화한 데이터는 이 버전으로 복호화되지 않습니다. 업그레이드하기 전에 복호화해 두세요.
- `lib/http.js`에서 `stateful` 프록시를 쓰는 요청은 항상 cURL을 씁니다. 다른 엔진은 프록시를 무시하고 직접 연결했습니다. 모르는 프록시 이름은 예외를 던집니다.

### 추가

- 런타임 진단 `doctor`([#596](https://github.com/gnh1201/welsonjs/pull/596)): `cscript app.js examples/doctor`가 버그 보고에 붙여 넣을 보고서를 출력합니다(`--json`은 JSON 출력, `--skip-launcher`는 런처 확인 생략). `lib/doctor.js`에는 `diagnose()`, `formatText()`, `formatJSON()`이 있습니다. WelsonJS 버전, 스크립트 호스트와 JScript 버전, 프로세스 아키텍처, 관리자 권한, Windows 버전, 코드 페이지와 로캘, 핵심 COM 구성 요소(`WScript.Shell`, `Scripting.FileSystemObject`, `ADODB.Stream`, `htmlfile`, `MSXML2.XMLHTTP` / `WinHttp.WinHttpRequest.5.1`, WMI), 선택 구성 요소(`WelsonJS.ManagedObject`, `http://localhost:3000/`의 런처 주소에 응답하는 HTTP 서비스(리디렉션을 따르지 않고 Windows 자격 증명을 보내지 않음), `PATH`의 `curl`, `python`, `adb`(네트워크 공유는 건너뜀))를 확인합니다. 읽기만 하며 아무것도 쓰지 않고, 보고서에는 키, 환경 변수 목록, 사용자 이름, 사용자 경로가 들어가지 않습니다. `docs/doctor.md`를 참고하세요.
- 런처: NetAPI(`netapi`, `data/blob.config.xml`과 `.json`의 `https://netapi.com/api-json/`)가 `/ip-query/`의 세 번째 제공자가 되었습니다([#598](https://github.com/gnh1201/welsonjs/pull/598)). API 키가 필요 없고, 그 주소가 최근 48시간 안에 NetAPI의 허니팟 센서를 공격했는지 알려 주므로 새로 설치해도 에디터의 IP 도구가 결과를 보여 줍니다. Criminal IP와 AbuseIPDB는 여전히 키가 필요합니다. 제공자마다 15초 안에 응답해야 하며(그 뒤에는 상태 504), 느린 제공자 하나가 조회 전체를 붙잡지 않습니다.
- 언어 추론 엔진: Nodecode 제공자 `nodecode`(`https://api.nodecode.ai/v1/chat/completions`, 모델 `nodecode-cyber-v1`, OpenAI 호환)를 추가했습니다. 키는 `data/apikey.json`의 `nodecode`입니다([#599](https://github.com/gnh1201/welsonjs/pull/599)). 버전 0.1.18.
- 언어 추론 엔진: Atlas Cloud 제공자 `atlascloud`(`https://api.atlascloud.ai/v1/chat/completions`, OpenAI 호환, 기본 모델 `deepseek-ai/deepseek-v4-flash`, 그 밖에 DeepSeek V4 Pro, Kimi K3, GLM-5.3, Qwen3.7 Plus)를 추가했습니다. 키는 `data/apikey.json`의 `atlascloud`이며, `{"code", "msg"}` 형식의 오류 응답은 오류로 보고합니다([#603](https://github.com/gnh1201/welsonjs/pull/603)). 버전 0.1.19.
- `lib/uri.js`에 `parse()`(스킴, 사용자 정보, 호스트, 포트, 경로, 쿼리, 프래그먼트, RFC 3986), `format()`, `resolve()`(상대 참조, RFC 3986 5.2절), `removeDotSegments()`, `buildQueryString()`이 추가되었습니다. 이전에는 `parseQueryString()`만 있었습니다. `parseQueryString()`은 `uriloader.js`가 쓰는 결과를 그대로 유지하면서(같은 이름이 반복되면 배열, `b[c]`는 `b/c`) 이제 `+`를 공백으로 읽고, 빈 쌍과 `#프래그먼트`를 건너뛰며, 잘못된 퍼센트 인코딩은 `URIError`를 던지지 않고 그대로 두고, `null`도 받으며, `Array.prototype.map`이나 `Array.isArray`가 필요 없습니다. 시험은 `tests/modules/uri-tests.js`에 있습니다(RFC 3986 5.4절의 모든 예제 포함).
- 설치 프로그램: 선택 구성 요소 `tor_expert_bundle`이 Tor Browser 16.0.4의 Tor Expert Bundle(브라우저를 제외한 tor, pluggable transport, GeoIP 파일)을 x64와 x86용으로 `%APPDATA%\welsonjs\tor_expert_bundle`에 내려받습니다. SHA-256 값은 `data/DownloadHashes.txt`에 있습니다. tor를 실행하거나 서비스로 등록하거나 PATH를 바꾸지 않습니다. 공식 Windows ARM64 빌드가 없어 ARM64에서는 건너뜁니다.
- MCP 서버: `http_request` 도구가 `lib/http.js`로 HTTP 또는 HTTPS 요청을 보내고 상태 코드, 헤더, 본문을 돌려줍니다. `proxy`에는 `data/available_proxies.json`의 프록시 이름이나 프록시 URL을 넣으며, 프록시 유형에 따라 통신 방법이 정해집니다(Tor 같은 stateful 프록시는 cURL). 프록시가 실패해도 직접 연결로 넘어가지 않습니다. `url`이 `.onion` 주소이면 항상 `tor`를 거치며(리디렉션 대상은 검사하지 않음), `socks5h://`나 `socks4a://` URL이 아닌 다른 프록시는 거부합니다. cURL이 필요하고 안전하지 않은 eval은 필요 없으며, 결과는 LLM Guard를 거칩니다. `data/available_proxies.json`의 모든 프록시에 `protocol`이 생겼고 `tor` 항목(`socks5h://127.0.0.1:9050`, 이름 해석도 Tor가 처리하며 tor를 실행하지는 않음)이 추가되었습니다. 서버 버전 1.2.0.
- `lib/httpserver.js`가 동작하는 HTTP/1.1 서버가 되었습니다([#429](https://github.com/gnh1201/welsonjs/issues/429) 관련). 이전에는 MSWinsock 컨트롤로 연결은 받았지만 응답하지 못했습니다. JScript는 `Winsock.GetData`의 `ByRef` 출력을 읽을 수 없기 때문입니다. 이제 `lib/managedobject.js`(`ManagedObject.Wrap`과 `ByRef`, `VT_BYREF` 인수로 `GetData`를 호출)를 통해 요청 바이트를 바이트 배열로 읽으므로 바이너리 본문도 그대로 받습니다. `createServer()`와 `get`/`post`/`put`/`patch`/`remove`/`all` 라우트(`:param`, `*`), `serveStatic()`, `listen(port, host)`, `run()`, `close()`; `req.body`(바이트), `req.text()`, `req.json()`, `req.form()`, `req.query`; `res.setHeader`, `write`, `end`, `json`, `send`, `redirect`, `sendFile`, 바이너리용 `HTTPServer.Bytes`를 제공합니다. 요청 줄과 헤더를 제한(431)과 함께 해석하고, `Content-Length`와 chunked 본문을 읽으며(`maxBodyBytes` 초과는 413, `Content-Length`와 `Transfer-Encoding`이 함께 오면 거부), `Expect: 100-continue`에 응답하고, 연결을 유지하며 파이프라인 요청에 순서대로 응답하고, `Date`, `Content-Length`, `Connection`을 보냅니다. 정적 파일은 MIME 유형, 인덱스 파일, `Last-Modified`/`ETag`/304, 단일 바이트 범위를 지원하며, 루트 아래의 `..`, 인코딩된 구분자, 장치 이름, 끝의 점, 링크(리파스 포인트)는 거부합니다. 연결 수 제한(503), 헤더·본문·keep-alive·전송 시간 제한(408)이 있고, 핸들러 오류는 500이 됩니다. 이전의 `CreateServer`/`Bind` 호출도 그대로 동작합니다. 서버, 각 연결, MSWinsock 전송 계층, 각 소켓은 `STD.EventTarget` 객체입니다(`lib/std.js`). 서버 이벤트는 `listening`, `connection`, `request`, `continue`, `error`, `close`이고, 연결 이벤트는 `data`, `drain`, `error`, `close`입니다. 컨트롤 이벤트는 WSH가 필요로 하는 `WScript.CreateObject` 접두사를 통해 도착한 뒤 `STD.Event`로 전달됩니다(`connectionrequest`, `dataarrival`, `sendcomplete`, `close`, `error`). `request`에서 `preventDefault()`를 호출하면 라우팅을 건너뛰고, `continue`에서는 자동 100 응답을 건너뛰며, `connection`에서는 새 연결을 닫습니다. `examples/httpserver.js`는 실행할 수 있는 예제입니다. `tests/httpserver/run-tests.sh`가 핵심 시험을 Node.js와 Wine의 JScript에서, Winsock 전송 계층을 실제 TCP와 curl로(MSWinsock, `WelsonJS.ManagedObject`, `ADODB.Stream`은 대역으로) 돌리며, 핵심 시험은 Windows 11의 `cscript`에서도 통과합니다. 실제 Windows에서 확인하지 못한 것은 MSWinsock 컨트롤과 `WelsonJS.ManagedObject`의 `ByRef` 읽기, `ADODB.Stream`입니다. 정적 파일은 보내는 동안 파일 전체가 메모리에 올라갑니다.
- `native/TinyCopilotPlus`([#570](https://github.com/gnh1201/welsonjs/issues/570) 관련): Windows App SDK 2.7.0 기반 자체 포함 C++/WinRT helper를 x64와 ARM64용으로 빌드하고 SignPath로 서명합니다. UTF-8 JSON-RPC 2.0을 stdin/stdout으로 주고받으며 네트워크 리스너를 열지 않습니다. LAF 토큰을 요청하거나 모델 준비를 자동으로 시작하지 않고 프롬프트와 응답을 로그에 남기지 않습니다. 현재 initialize, models.list, 비스트리밍 chat.generate, shutdown을 제공합니다. 같은 생성 코드를 쓰는 단독 명령줄 모드(`--list-models`, `--prompt`, `--stdin`, `--system`, `--stream`, 샘플링 옵션)도 있습니다. 응답을 `chat.delta` 알림으로 스트리밍하고, 실행 중이거나 대기 중인 요청을 `cancel`로 취소합니다(프로토콜 서버 버전 0.2.0). 프로토콜은 `docs/tinycopilotplus-protocol.md`에 설명했습니다. 런처는 이 helper를 OpenAI 호환 API의 모델 `tinycopilotplus`로 제공합니다(`GET /v1/models`, `POST /v1/chat/completions`. `"stream": true`는 생성되는 조각마다 청크를 보내는 실제 SSE). 처음 사용할 때 실행 별칭으로 helper를 시작해 작업 개체에 넣고, 종료되면 다시 시작하며(10분에 최대 3번), 런처가 끝날 때 `shutdown`을 보냅니다. 시간 초과나 스트리밍 클라이언트의 연결 종료는 helper의 생성을 취소합니다. 지원하지 않는 OpenAI 매개변수는 거부하고 helper의 오류는 HTTP 상태로 바꿉니다(`docs/openai-compatible-api.md` 참고). `register-loose.ps1`는 빌드 폴더를 그 자리에서 등록합니다(저장소 없이 서명본을 등록하는 방법을 포함해 README에 설명). 아키텍처는 `TinyCopilotPlus.exe`에서 읽고 맞지 않는 `-Arch`는 거부합니다. 등록 전에 기존 등록을 해제하고(전에는 다른 폴더로 등록하면 성공으로 출력하면서 패키지는 이전 폴더에 남았음) 등록된 위치를 확인합니다. 패키지를 해제하면 그 helper가 종료되므로, helper가 실행 중이면 `-Force` 없이는 해제를 거부합니다. `-Unregister`는 등록할 때 폴더에 만든 매니페스트와 로고도 지웁니다. 개발자 모드 없이 설치하기 위해(M4, 진행 중) identity package(외부 위치 패키지, `package/identity/AppxManifest.xml`, neutral 아키텍처)를 추가했습니다. 실행 파일 매니페스트의 `msix` 요소가 `TinyCopilotPlus.exe`를 이 패키지에 연결합니다. `pack-identity.ps1`(MakeAppx)로 CI가 SignPath 서명용 `artifacts/TinyCopilotPlus/TinyCopilotPlus-identity.msix`(`<msix-file>`)를 만들고, `register-identity.ps1`로 등록합니다(현재 사용자, `-AllUsers`, `-Development`, `-Unregister`). `tests/smoke.ps1 -ExePath`는 실행 파일을 직접 실행합니다. structured output(프로토콜 서버 버전 0.3.0, `structuredOutput: true`)을 추가했습니다. `chat.generate`가 OpenAI의 `response_format`(`text`, `json_object`, `json_schema`)을 받아 `GenerateStructuredJsonResponseAsync`를 호출하며, 스트리밍과 취소도 됩니다. 스키마와 맞지 않는 응답은 오류 `-32041`입니다. 런처는 `tinycopilotplus`의 `response_format`을 거부하지 않고 helper에 전달합니다. 설치 구성 요소 `tinycopilotplus`는 helper를 `<app>\tinycopilotplus`에 설치하고 identity package를 모든 사용자에게 등록하며, 제거할 때 해제합니다. 런처는 loose 패키지 별칭이 없으면 설치된 helper를 실행합니다.
- 런처: 트레이 메뉴와 Settings 메뉴에 **Developer Mode** 항목을 추가했습니다. Windows 개발자 모드가 켜져 있으면 체크 표시되고, 확인을 거쳐 켜거나 끕니다(Windows가 관리자 동의를 요청함). 설정 앱의 스위치처럼 `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock`의 `AllowDevelopmentWithoutDevLicense`를 64비트 레지스트리 뷰에 관리자 권한 `reg.exe`로 씁니다. TinyCopilotPlus 같은 loose 테스트 패키지에 필요합니다. **Sign in to Azure...**(Key Vault)는 이제 Settings 메뉴뿐 아니라 트레이 메뉴에도 있습니다.
- `native/LafTest`([#570](https://github.com/gnh1201/welsonjs/issues/570) 관련): Phi Silica Language Model을 확인하는 C++/WinRT 프로그램입니다. 패키지 ID, `com.microsoft.windows.ai.languagemodel`의 Limited Access Feature 상태(`--token-env`, `--token` 또는 `--no-token`), 모델 준비 상태를 보여 주고, 모델이 준비된 경우에만 짧은 추론을 한 번 실행합니다(다운로드는 시작하지 않음). `register-loose.ps1`은 빌드를 LAF 요청의 ID(`Catswords.WelsonJS.LocalAI_wbnnev551gwxy`)로 loose 패키지 등록합니다(개발자 모드 필요). CI는 Visual Studio 2022 이미지(전에는 Visual Studio 2019)에서 x64와 ARM64로 빌드하고(Windows App SDK 1.8 self-contained), SignPath가 두 `LafTest.exe`에 서명합니다. `native/LafTest/sdk2`는 같은 프로그램을 Windows App SDK 2.7.0으로 빌드합니다(`artifacts/LafTest/sdk2/<arch>/`, 함께 서명). 2.6.4부터 Language Model API는 LAF 잠금 해제가 필요 없습니다. `register-loose.ps1 -Sdk2`로 등록합니다.
- 에디터: 리본의 **Language** 토글로 에디터 언어를 Auto와 WelsonJS의 스크립트 언어 사이에서 바꿉니다. 스크립트 언어는 JavaScript와 `app.js`가 트랜스파일하는 형식(TypeScript, CoffeeScript, LiveScript, ReScript, pas2js를 통한 Pascal)입니다. Auto는 글이 바뀌는 동안 맨 위의 파일 이름(`// hello.js`, `{ helloworld.pas`)이나 각 언어의 구문으로 언어를 감지하며, 다른 언어의 파일(HTML, Python, ABC 등)은 그대로 둡니다. 선택은 기억됩니다. LiveScript와 ReScript는 구문 강조를 새로 넣었습니다(나머지는 Monaco에 있습니다). 파일을 열면 확장자(`.js`, `.jse`, `.ts`, `.coffee`, `.ls`, `.res`, `.re`, `.pas`, `.pp`)를 따르고, Save File은 언어의 확장자를 제안하며 이제 입력한 이름으로 저장합니다. Run File과 새 터미널 인스턴스는 에디터 내용을 그 언어의 `bootstrap.<확장자>`로 쓰고(전에는 언어와 상관없이 `bootstrap.js`) `app.js bootstrap.<확장자>`로 실행하므로 `require()`가 트랜스파일합니다. 런처는 그 확장자만 받습니다. 인스턴스에는 `app/assets/ls`(LiveScript prelude)와 애플리케이션의 `transpilers.ini`(상대 경로 `Executable`은 절대 경로로 바꿈)도 배포되어 LiveScript와 Pascal도 실행됩니다.
- `WelsonJS.ManagedObject`에 `WelsonJS.TranspilerService` 추가([#586](https://github.com/gnh1201/welsonjs/issues/586) 관련): 다른 파일 형식의 트랜스파일러를 `transpilers.ini`(`%APPDATA%\WelsonJS` 또는 WelsonJS 폴더, `transpilers.example.ini`에 pas2js 예시가 있음)에 확장자, 실행 파일, 인수 템플릿, 출력 파일, 제한 시간, 선택 항목 `Module`(`pas2js`는 출력을 모듈로 만듦)과 필수인 실행 파일의 SHA-256으로 등록합니다. `app.js`의 `require()`는 등록된 확장자에 이 서비스를 쓰고 그 밖에는 기존 트랜스파일러를 그대로 씁니다. 트랜스파일에 실패하면 빈 모듈을 캐시하지 않고 예외를 던집니다. 실행 중 등록은 없습니다. 서비스는 `TranspilerService.cs`에 있습니다. 이 서비스와 `WelsonJS.ProfileString`은 ini를 `IniDocument`로 읽습니다(UTF-8, `;`와 `#` 주석, 섹션은 파일에 나온 순서). `ProfileString`은 같은 이름의 마지막 섹션을 읽고 쓰며 Windows 프로파일 API를 부르지 않습니다. 어셈블리의 다른 부분처럼 .NET Framework 2.0용으로 빌드됩니다.
  - **Prepare / 실행 / CollectExec:** 서비스는 프로세스를 시작하지 않습니다. `Prepare(path, text)`는 열린 채 유지되는 핸들로 실행 파일을 검증하고(경로에 재분석 지점 없음, `CollectExec`나 `Dispose`까지 실행 파일과 그 폴더는 바꾸거나 이름을 바꾸거나 지울 수 없고 파일은 쓸 수 없음), 빈 출력 폴더를 만들어 계획(명령줄, 작업 폴더, 제한 시간, 일회용 토큰)을 돌려줍니다. `text`(`require()`가 읽고 검사한 내용)를 주면 트랜스파일러는 파일을 다시 읽는 대신 바로 그 텍스트의 보관된 복사본을 컴파일하므로, 실행 중 파일을 바꿔치기(다시 되돌려 놓아도)해도 `STRICT_INTEGRITY`를 통과해 다른 코드가 들어갈 수 없습니다. `app.js`는 계획을 `WScript.Shell` `Exec`로(`cmd.exe` 없이) 실행하고 제한 시간에 `Exec.Terminate`로 멈추기만 합니다. `Terminate` 뒤 최대 1초를 기다려도 프로세스가 아직 실행 중이면 (`Terminate`가 예외를 던져도) `CollectExec`를 호출하지 않고 계획을 유지한 채 오류를 던지며, 그 사이에 프로세스가 끝나면 `CollectExec`를 호출하고, `CollectExec`에 이르기 전의 예기치 않은 오류는 `Dispose`로 계획을 내놓습니다. `CollectExec(token, exec, timedOut, startError)`는 아직 실행 중인 프로세스를 거절하고 계획을 유지합니다. 그 밖에는 Status와 ExitCode를 읽고(스트림은 실패한 뒤에만, 각 64 Ki 글자. 서비스 잠금 밖의 작업자 스레드에서 표준 오류를 먼저, 그다음 표준 출력을 읽고, 둘은 최대 5초를 함께 쓰므로 막힌 표준 출력이 컴파일러 메시지를 읽기 전에 그 시간을 다 쓰지 못합니다. 읽기 스레드를 시작하지 못하면 진단에 적고 계획은 그대로 해제합니다. 성공하면 읽지 않음. Windows에서 `WScript.Shell`의 텍스트 스트림은 아파트 스레드에 묶여 있어, 호스트 스레드로 되돌려 보내진 `Read`가 여전히 호스트를 막을 수 있으며 실제 Windows에서는 확인하지 못했습니다), 계획의 폴더에서만 출력을 읽어 `Module`에 따라 모듈로 만든 뒤 정리합니다. 열린 계획은 최대 8개입니다. 남는 위험(작업 객체 없음, 트랜스파일러가 직접 불러오는 파일, 드라이브 문자 재지정, 소스 옆에서 트랜스파일러가 직접 읽는 파일, 자식이 파이프를 쥔 채 실패한 실행)은 `WelsonJS.ManagedObject` README에 있습니다.
  - **디버그 이벤트:** 이 서비스의 이벤트(`config loaded`, `plan created`, `hash mismatch`, `collect` 등)는 `WelsonJS.ManagedObject`의 전역 디버그 콜백으로 소스 `transpiler`로 전달됩니다.
  - **설정 오류는 차단:** 잘못된 항목(다른 항목을 덮어쓰는 항목 포함)의 확장자는 다른 방법으로 넘어가지 않고 거부되며, 알 수 없는 `Module`, `Output`·`WorkingDirectory`·`Arguments`의 알 수 없는 자리표시자, 확장자 하나의 오타(나머지는 계속 점유)도 설정 오류입니다. 같은 이름의 유효한 항목이 잘못된 항목을 대체하면서 잘못된 항목이 점유하던 확장자를 점유하지 않으면, `ConfigErrors`가 빠진 확장자를 알려 줍니다(그 확장자는 더 이상 등록되지 않을 뿐입니다). `Sha256`은 해시만 있거나 sha256sum 줄(`<해시>  <이름>`)을 받습니다. `STRICT_INTEGRITY`일 때 `require()`는 검증한 소스를 `Prepare`에 넘기고, 그 텍스트의 보관된 복사본이 컴파일되므로 원본 파일이 나중에 바뀌어도 그 내용이 컴파일되지 않습니다. `IsRunning`은 `Status`를 읽지 못하면 (제한 시간까지) 계속 기다립니다.
  - **시험:** `native/pas2js/tests/run-tests.sh`(README 참고)가 실제 pas2js로 서비스의 Mono 시험과 `app.js` 실행기의 Node.js 시험을 돌립니다. Mono에서 서비스(net20 컴파일, 실제 pas2js), Node.js에서 호스트 객체를 대역으로 둔 `app.js`, Wine 10과 wine-mono에서 `cscript`가 실제 `app.js` 함수로 COM 등록된 서비스와 `pas2js.exe`를 실행했습니다(`Exec`는 대역이고 wine-mono는 스크립트 객체를 읽지 못하므로 JScript 디버그 콜백과 `Exec` 속성 읽기는 거기서 확인하지 못했습니다). 실제 Windows에서는 확인하지 못했습니다.
- `WelsonJS.ManagedObject` 전역 디버그 콜백([#586](https://github.com/gnh1201/welsonjs/issues/586) 관련): `CreateObject.managed.SetDebugCallback(fn, level)`이 어셈블리 전체(개체별이 아닌 프로세스 전역)에 스크립트 함수 하나를 등록하며, `fn(source, level, message, data)`를 받습니다. `level`은 `debug`, `info`, `warn`, `error`이고 인자 `level`은 전달할 최저 수준입니다. 이벤트는 `CreateObject` / `Wrap` 실패, `ManagedObjectWrapper` 멤버 실패, `ProcessControl`, `Dialog`, `MsCompress`, `ProfileStringFile`, `NamedSharedMemory`, `RcwCollector`, `TranspilerService`에서 발생합니다. 콜백은 등록한 스레드에서만(다른 스레드의 이벤트는 버리고 `DroppedDebugEvents`에 셉니다), 중첩 없이 호출되고, 던진 예외는 `LastDebugError`에 남으며, 결과를 바꾸지 않습니다. `app.js`는 `MANAGED_DEBUG`가 `true`(또는 수준 문자열)이거나 `/managed-debug` 옵션 또는 `WELSONJS_MANAGED_DEBUG=1`일 때 시작 시 한 번 등록하고 이벤트를 출력합니다(`FormatDebugEvent`, 예: `[transpiler:warn] hash mismatch: ...`). 아직 릴리스되지 않은 서비스의 트랜스파일러 전용 `SetDebugCallback` / `TRANSPILER_DEBUG` / `/transpiler-debug`를 대체합니다.
- `app.js`의 Pascal(`.pas`) 지원과 `native/pas2js/`([#586](https://github.com/gnh1201/welsonjs/issues/586) 관련, 이슈의 옵션 B). `cscript app.js helloworld.pas`는 Free Pascal 프로젝트의 Object Pascal → JavaScript 트랜스파일러 pas2js로 파일을 ES5로 컴파일해 다른 변환 언어처럼 실행합니다. `require()`는 명시적인 `.pas` 경로에 `.js`가 붙지 않도록 `.pas` 확장자를 받아들이고, 등록된 `WelsonJS.TranspilerService` 항목이 파일을 컴파일하며, 프로그램은 모듈의 `main(args)`가 호출될 때 실행됩니다(`unit`에는 `main`이 없고, `exports.pas`는 유닛 테이블입니다). 새 예제는 `helloworld.pas`입니다.
  - **컴파일러:** pas2js는 함께 들어 있지 않습니다. `native/pas2js/build-pas2js.ps1`(Windows)과 `build-pas2js.sh`(Linux, `pas2js.exe` 크로스 빌드 포함)가 pas2js 3.3.1을 소스에서 빌드합니다. pas2js와 FPC 소스 저장소를 `source-pins.txt`의 커밋으로 가져와(`git rev-parse HEAD` 일치, 로컬 변경 없음, 소스의 버전 일치) FPC 3.2.2 이상으로 `native/out/pas2js/<target>/`(`x86_64-win64`, FPC가 64비트 프로그램을 만들 수 없으면 `i386-win32`)에 컴파일합니다. Windows의 `pas2js.exe`에는 버전 리소스(\"WelsonJS Pascal-to-JavaScript transpiler (pas2js)\", 버전 3.3.1, 고정 커밋, Free Pascal 팀의 저작권과 링크 예외가 있는 LGPL)와 WelsonJS 아이콘이 들어가며, upstream 파일을 고치지 않고 `resources/welsonjsres.pas`로 링크합니다. 스크립트는 `transpilers.ini`에 넣을 SHA-256을 출력하며, 해시는 빌드마다 다릅니다. 빌드 스크립트는 이미 설치된 Free Pascal만 찾고 설치하지 않습니다. Windows에서는 `-Fpc`, `PATH`, `-FpcDir`, 설치 프로그램의 `pascal` 구성요소가 쓰는 폴더(`%ProgramFiles%\WelsonJS\fpc\3.2.2`와 Program Files (x86)), 그다음 `C:\FPC`, `C:\lazarus\fpc`, `%ProgramFiles%\FPC`(높은 버전 먼저)를 찾습니다. 설치 프로그램의 체크 항목 `pascal`(`setup.iss`, `postInstall.ps1`이 설치, 전체 설치에는 포함되지 않음)은 `data/DownloadUrls.psd1`과 `data/DownloadHashes.txt`에 적힌 공식 FPC 3.2.2 설치 프로그램(x64 Windows이면 32비트 컴파일러와 `x86_64-win64` 크로스 컴파일러를 하나로 묶은 `fpc-3.2.2.win32.and.win64.exe`, ARM64이면 `i386-win32` 다음 `x86_64-win64` 크로스 애드온, 32비트 Windows이면 `i386-win32`만)을 freepascal.org 또는 SourceForge에서 내려받아 해시가 일치할 때만 실행하고 `%ProgramFiles%\WelsonJS\fpc\3.2.2`에 조용히 설치합니다(설치 프로그램이 관리자 권한을 요구하고 폴더를 컴퓨터 `PATH`에 추가하며, `unins000.exe`가 제거합니다. 실패하면 그 구성요소만 건너뜁니다). Linux 빌드는 패키지를 설치하지 않으며, `fpc` 3.2.2 이상이 `PATH`에 있거나 `--fpc`로 지정되어 있어야 합니다.
  - **서비스:** `transpilers.ini`에 `[pas2js]` 항목이 있으면(`transpilers.example.ini`에 직접 빌드한 해시로 바꿀 참조 빌드의 SHA-256과 함께 하나가 있음) `.pas`와 `.pp`는 `WelsonJS.TranspilerService`를 거치며(해시 검사, `cmd.exe` 없음, 제한 시간) 그 항목의 `Module=pas2js`에 따라 서비스가 생성된 JavaScript를 `main()`이 프로그램을 실행하는 모듈로 만듭니다(`exports.pas`는 유닛 테이블, `unit`에는 `main`이 없음). `app.js`는 돌려받은 텍스트만 평가하며, `Module` 없이 `.pas`에 등록된 다른 트랜스파일러의 출력은 그대로 둡니다. 등록된 항목이 없으면 `require()`는 `.pas` 파일을 컴파일하지 않습니다.
  - **PoC 도구:** `run-poc.sh`는 `samples/poc.pas`(ObjFPC: 레코드, 클래스, `TStringList`, 예외)를 ES5로 컴파일해 Node.js에서 실행하고 출력을 비교하며, `check-es3.js`는 생성된 파일이 ES3 이상으로 필요로 하는 것을 나열합니다.
  - **측정 결과:** 샘플은 98 KB의 `.js` 파일 하나로 컴파일되어 기대한 출력을 냅니다. 문법은 ES3으로 파싱되며, 런타임에는 `Object.create`, `Object.getPrototypeOf`, `Object.defineProperty`, `Object.keys`, `Array.isArray`, `console.log`가 필요합니다(`app.js`의 `core-js` 폴리필과 WelsonJS `console`이 원칙적으로 이를 제공합니다).
  - **확인하지 못한 것:** `app.js`의 `.pas` 코드 경로와 내장 JScript 엔진에서의 생성 JavaScript 실행은 Windows 실행이 필요합니다(`native/pas2js/README.md`). `ParamStr`, `Halt` 상태, 원격 `.pas` 파일은 지원하지 않습니다.
- 편집기: abcjs 6.4.4로 ABC 악보 표기 지원(다른 편집기 라이브러리처럼 런처를 거쳐 SHA-384 무결성 해시와 함께 불러옴). 선택 영역이나 `.abc` 파일 전체가 곡이면(`K:` 줄과 음표, `parseOnly`로 확인) 컨텍스트 메뉴에 **Show Score**, **Download MIDI**(`X:` 곡마다 `T:` 제목을 이름으로 한 파일), **Download WAV**, **Transpose Up/Down a Semitone**(`strTranspose`, 조표와 코드 기호 포함)이 나타납니다. Show Score는 편집기 옆에 패널을 엽니다.
  - 원문을 고치면 악보를 다시 그리고(실시간 미리보기), 음표를 누르면 원문에서 그 음표를 선택합니다.
  - **Play**로 연주하며 연주 중인 음표를 강조합니다. 화면의 조를 옮길 수 있고, **Apply to source**는 원문을 그 조로 바꿉니다.
  - 바이올린, 기타, 5현 밴조 타브와 **Save SVG**, **MIDI**, **WAV**(보이는 조 그대로) 저장.
  - `.abc` 파일은 ABC 문법 강조(Monaco 언어 `abc`)로 열고, abcjs 경고를 해당 줄과 열에 마커로 표시합니다(그 언어의 파일에서만, 선택 영역에는 표시하지 않음). 재생과 WAV 저장은 abcjs 기본 악기 음원을 paulrosen.github.io에서 받습니다(`editor.html`의 `ABC_SOUNDFONT_URL`).
- 런처가 서명된 ChakraCore 1.13.0.97e68c9.1을 불러옵니다(`ChakraCoreVersion`). SignPath로 서명한 릴리스(release-signing, AppVeyor 빌드 0.2.7.build2568)를 x64, x86, arm64를 함께 다루는 `SHA256SUMS.txt` 하나와 함께 `packages/native/ChakraCore/1.13.0.97e68c9.1/<arch>/ChakraCore.dll`(런처가 Phantomizer에 요청하는 릴리스 이름)로 처음 게시했습니다(지금은 `1.13.0.97e68c9.1-<arch>/`로도 있습니다. 아래 변경의 Phantomizer 항목 참고). 서명 전 빌드는 `1.13.0.97e68c9.1-<arch>-nosigned/`로 옮겼습니다(`native/chakracore/prebuilt/signed.sha256`에 기록). Catswords.Phantomizer가 런처 프로세스의 아키텍처에 맞는 빌드를 골라 해시와 Authenticode 서명을 확인합니다. welsonjs-hta는 예전 압축 파일을 그대로 씁니다.
  - `ChakraCoreVersion`은 필수입니다. 릴리스가 서명되기 전에 쓰던 예전 단일 아키텍처 빌드(`ChakraCore/1.13.0.0`)로 대체하지 않습니다.
  - Catswords.Phantomizer와 런처 안의 `AssemblyLoader.cs` 사본을 다시 같은 파일로 맞췄습니다. 무결성 목록을 내려받지 못하면 실행 폴더의 `integrity.config.xml`을 쓰는 런처 쪽 기능을 Phantomizer에도 넣었습니다.
  - Phantomizer는 `.dll`의 `.gz`가 없거나, 받지 못하거나, 압축이 풀리지 않으면 `.dll` 자체를 받습니다. 전에는 그 오류를 그대로 던져 원본 파일을 시도하지 않았습니다. 받은 파일은 여전히 해시 목록이나 무결성 목록, 그리고 서명으로 확인합니다.
- 편집기: 선택 영역의 컨텍스트 메뉴에 **Analyze Tactics (MITRE ATT&CK)** 추가([#574](https://github.com/gnh1201/welsonjs/issues/574)). 로컬 모델 FrogNano(`frognano_4b_2609`, `POST /llamacpp/chat`)에 코드가 MITRE ATT&CK Enterprise 20.1의 어떤 전술(Stealth TA0005, Defense Impairment TA0112 포함)을 하는지 묻고, 전술 한두 개를 링크와 한 문장 근거와 함께, 또는 "No clear MITRE ATT&CK tactic"을 주석으로 넣습니다.
  - **방식:** 프롬프트에 전술을 공식 요약("The adversary is trying to ...")과 함께 나열하고 JSON으로 답하게 합니다. 코드가 번역되지 않도록 런처의 프롬프트 번역은 끕니다(`"translate": false`). 선택 영역은 6,000자까지만 씁니다. CPU에서 답 하나에 5~10초, 모델을 불러오는 동안은 더 걸립니다.
  - **정확도:** 공격 코드 조각 32개(그중 8개는 Gootloader 2019 샘플 [gootloader-payload-2019](https://github.com/gnh1201/gootloader-payload-2019)에서 잘라 냄)에서 정답 전술을 첫 번째로 답한 것이 20개, 답 안에 넣은 것이 28개이고, "none"으로 답한 적은 없습니다. 평범한 코드 14개는 모두 "none"으로 답했습니다. 무언가를 내려받거나 실행하는 코드에 Initial Access를 덧붙이는 경향이 있고, 그러지 말라고 하면 더 잦아졌습니다. 결과는 후보로 표시합니다.
  - **지역:** 전술을 찾으면 두 번째 요청으로 코드 안의 증거에서 위협 행위자의 지역을 추정하거나 "unknown"으로 답하게 하고, 귀속 판단이 아닌 추정으로 표시합니다. 프롬프트에는 설명에 귀속이 명시된 ATT&CK 그룹(178개 중 99개, 13개 국가·지역)을 국가별로 요약해 넣었습니다(이름과 별칭, 그 나라 그룹만 쓰는 소프트웨어, 주요 표적). 증거가 있는 조각 10개 중 9개의 지역을 맞혔고(Kimsuky 방식의 한국어 HWP 미끼는 South Korea로 답함), BPFDoor, Mirai, Stuxnet을 포함해 증거가 없는 공격 코드 조각 44개는 모두 "unknown"으로 답했습니다. 한국을 언급하는 주석을 증거로 삼은 일이 있어, 평범한 코드에는 묻지 않습니다.
  - **C 코드:** BPFDoor, Mirai, Stuxnet의 조각 12개에서는 전술이 첫 번째로 맞은 것이 6개, 답 안에 든 것이 8개였습니다. 프롬프트는 WSH 스크립트를 전제로 합니다.
  - **ICS 전술:** ATT&CK for ICS 20.1에만 있는 세 전술 Inhibit Response Function(TA0107), Impair Process Control(TA0106), Impact (ICS)(TA0105)도 프롬프트에 넣었습니다. FrostyGoop의 Modbus 쓰기에는 Impact (ICS)가 붙지만, TRITON에는 여전히 ICS 전술이 나오지 않습니다.
  - **검증 세트:** `docs/analyze-tactics-validation.md`에 기준 사례를 정리했습니다(텍스트로만 읽고 실행하지 않음). 산업자동화 공격의 대표 사례(Stuxnet, Flame, Duqu, Mirai, Gootloader, BPFDoor)와 TRITON, Industroyer2, EKANS, FrostyGoop, Houdini, Dorkbot, Atomic Red Team, LOLBAS, 오탐 시험용 WelsonJS `lib/` 모듈입니다. 결과도 기록했습니다. 공격 코드 101개 중 51개가 첫 번째로, 71개가 답 안에서 맞았고, WelsonJS 모듈 6개는 모두 공격으로 판단됐습니다. `AGENTS.md`와 `editor.html`에 프롬프트나 모델을 바꾸면 다시 검증하라고 적었습니다.
  - **기반 모델:** FrogNano의 기반 모델인 Qwen3.5-4B는 같은 조각에서 44 / 65였습니다. 주로 산업제어와 디컴파일 사례에서 낮았고, Initial Access와 ICS 전술을 더 느슨하게 붙였습니다.
  - **먼저 시도한 것:** EmbeddingGemma 2(`embeddinggemma_2`)로 전술 설명이나 공식 기법 설명과의 임베딩 유사도를 재는 방식은 동작이 아니라 단어를 맞춰서, 이름이 무의미한 해독된 Gootloader 단계를 "두드러지는 전술 없음"으로 판단했습니다. typed-decision 모델 `embeddinggemma_2_typed_decision`은 전술을 구분하지 못했습니다.
- Azure Key Vault에서 API 키 받기(관련 [#571](https://github.com/gnh1201/welsonjs/issues/571)). 두 부분으로 나뉩니다.
  - **스크립트 쪽:** `data/apikey.json`에 `file:`과 직접 적은 값 외에 `keyvault:<볼트>/<비밀>`을 쓸 수 있습니다. `lib/credentials.js`는 `CRED.get()`이 처음 요청할 때 런처를 통해 값을 읽어 메모리에 두며, 실패하면 이유(런처가 실행 중이 아님, 로그인 필요, 권한 없음, 비밀 없음 등)를 남기고 `null`을 돌려줍니다.
  - **여러 소스:** provider 값을 이 형식들의 배열로 적으면 순서대로 시도합니다. 예: `["keyvault:my-vault/openai-api-key", "file:data/openai_apikey.txt"]`. 없거나 빈 파일, 빈 값, 읽을 수 없는 Key Vault 비밀은 건너뜁니다. 첫 번째 소스에서 얻은 값은 메모리에 두고, 다음 소스로 대체했을 때는 다음 `CRED.get()`에서 앞의 소스를 다시 시도합니다. 값 하나만 적는 기존 형식도 그대로 쓸 수 있습니다.
  - **런처:** **Settings > Sign in to Azure...**로 사용자 자신의 회사·학교 계정에 기본 브라우저로 로그인합니다(PKCE 인증 코드, 루프백 리디렉션). 로그인에는 여러 조직용 Entra ID 앱 **WelsonJS Launcher**(`AzureClientId`, `5bd2e397-314a-4fc9-88db-4e2b2452fb50`)를 씁니다. refresh token은 DPAPI로 `%APPDATA%\WelsonJS\azure-signin.dat`에 두고, 볼트의 테넌트는 볼트의 401 응답에서 찾으며, 비밀 값은 메모리에 15분 동안 둡니다.
  - **로컬 엔드포인트:** 런처가 `GET /credentials/keyvault/<볼트>/<비밀>`을 제공합니다. 브라우저 요청과, 현재 사용자만 읽을 수 있는 `%APPDATA%\WelsonJS\credentials.token`의 시작할 때마다 바뀌는 토큰이 없는 요청은 거부합니다.
  - NuGet 패키지는 추가하지 않았습니다. 설정과 보안 방식은 `docs/azure-key-vault.md`에 있습니다.
- `native/chakracore`: llama.cpp, CrispEmbed처럼 WelsonJS용으로 빌드하는 ChakraCore. `chakra-core/ChakraCore`의 최신 커밋(`97e68c9`, `ChakraCoreVersion.h`에 따른 버전 `1.13.0.97e68c9.1`)을 MSBuild로 x64, x86, arm64용으로 빌드합니다. `patches/0001-windows-resources.patch`는 `ChakraCore.dll`에 WelsonJS 버전, `built for WelsonJS`라는 설명, Microsoft와 Catswords OSS의 저작권을 넣습니다. 빌드는 `packages/native/ChakraCore/<version>-<arch>/`에 게시하고, CI가 `artifacts\chakracore\<arch>`에 복원해 서명합니다. 런처와 welsonjs-hta는 아직 예전 미리 빌드한 `ChakraCore.dll`을 씁니다.
- llama.cpp도 x86으로 빌드합니다(`build-llamacpp.ps1 -Arch x86`). MSVC Win32이고, ggml의 BMI2 코드가 64비트 전용 명령을 쓰며 x64 CPU 변형 여러 개가 BMI2를 켜므로 BMI2를 뺀 AVX2 기준의 CPU 백엔드 하나(`ggml-cpu.dll`)로 빌드합니다. 실행 파일은 `/LARGEADDRESSAWARE`로 링크해 64비트 Windows에서 32비트 프로세스가 4GB 주소 공간을 쓰며, 이것이 없으면 모델과 런처의 8192 토큰 문맥 KV 캐시가 들어가지 않았습니다. 다른 미리 빌드한 파일과 함께 게시되어 CI가 `artifacts\llamacpp\x86`에 복원하고(아래 미리 빌드한 파일 항목 참고), 바이너리를 서명 목록에 넣었으며, `postInstall.ps1`은 원래대로 32비트 Windows에서 `llamacpp\x86`을 설치합니다. 8192 토큰 문맥에서 x64 빌드와 같은 그리디 답을 냅니다(Qwen3Guard 0.6B, Hy-MT2 1.8B, BitNet b1.58 2B I2_S).
- CrispEmbed를 x64 외에 ARM64와 x86으로도 빌드합니다(`build-crispembed.ps1 -Arch x64|x86|arm64`). arm64는 clang으로 교차 컴파일하며(ggml이 ARM용 MSVC를 지원하지 않음), `native/crispembed/cmake/arm64-windows-llvm.cmake`(WelsonJS llama.cpp ARM64 빌드와 같은 `-march=armv8.7-a`; CrispEmbed가 MSVC에서만 정의하는 Windows 매크로도 정의)를 쓰고 OpenMP를 끕니다. x86은 MSVC Win32이며, ggml의 BMI2 코드가 64비트 전용 명령을 쓰므로 BMI2를 끄고, 실행 파일을 `/LARGEADDRESSAWARE`로 링크합니다. 세 아키텍처 모두 미리 빌드한 파일로 게시되어 CI가 `artifacts\crispembed\<아키텍처>`에 복원하며, 모든 바이너리를 서명 목록에 넣었고, `postInstall.ps1`은 컴퓨터에 맞는 빌드를 설치합니다. ARM64 Windows는 arm64 빌드가 없을 때만 에뮬레이션으로 x64 빌드를 씁니다. x86 빌드는 x64와 같은 판단을 내며(라벨 8개 모두 같고 확률 차이 1e-6 이내), arm64 빌드는 형식과 가져오는 DLL만 확인했고 실행해 보지는 않았습니다.
- `WelsonJS.Cryptography`에 ECB 외의 운용 모드를 추가했습니다(ARIA, SEED, HIGHT). `Mode`로 CBC, CFB(`FeedbackSize` 8비트부터 블록 크기까지), OFB, CTS(암호문 훔치기를 쓰는 CBC, CS3)를 고를 수 있습니다. .NET Core와 .NET 5 이상의 `SymmetricAlgorithm`은 OFB와 CTS를 거부하므로 이 클래스들이 `Mode`를 재정의합니다. 별도 메서드로는 `CreateCtrTransform()`(CTR), `CreateGcm()`·`CreateCcm()`(연관 데이터 인증 암호화, 128비트 블록인 ARIA·SEED 전용), `CreateCmac()`(`HashAlgorithm`)이 있습니다. 모드는 새 `IBlockCipher` 인터페이스 위의 구현 하나(`BlockCipherTransform`, `BlockCipherGcm`, `BlockCipherCcm`, `BlockCipherCmac`)로, 세 알고리즘이 `BlockCipherAlgorithm`을 통해 함께 쓰며 `CryptoStream`에서도 동작합니다. `WelsonJS.Cryptography.Test`는 이제 스스로 검증하고 실패하면 1로 끝납니다. 알고리즘의 공식 벡터(RFC 5794, RFC 4269, KISA HIGHT 참조 코드), 모드의 공식 벡터(RFC 4196의 SEED-CBC, RFC 8269의 ARIA-CTR·ARIA-GCM, KISA의 HIGHT-CBC·HIGHT-CTR), .NET AES로 돌린 공통 모드 구현(NIST SP 800-38A, RFC 3962, GCM 명세, RFC 4493), 무작위 메시지에 대한 .NET `Aes`·`AesGcm`·`AesCcm`과의 비교, 모든 알고리즘·모드·패딩에서의 `CryptoStream`을 확인합니다(189개 검사). 클래스 설명은 `native/WelsonJS.Augmented/WelsonJS.Cryptography/README.md`에 있습니다.
- CrispEmbed(https://github.com/CrispStrobe/CrispEmbed, MIT)를 추가했습니다. GGUF 인코더 모델을 CPU에서 돌리는 ggml 엔진으로, 텍스트 임베딩과 타입 지정 판단(typed decision)을 제공합니다. CrispEmbed는 llama.cpp처럼 빌드합니다. `native/crispembed/build-crispembed.ps1`이 고정한 커밋(`5213ac1`, 그 커밋이 기록한 ggml 커밋 포함, git이 실패하면 WelsonJS blob 스토리지의 소스 압축 파일)의 0.17.21.5213ac1.1(고정 커밋의 `VERSION` 0.17.21)을 Windows x86_64용으로 MSVC와 고정한 AVX2 기준으로 빌드하며, 모든 실행 파일과 DLL에 WelsonJS 아이콘과 파일 정보를 넣고(`native/crispembed/patches/0001-windows-resources.patch`), CI가 게시된 빌드를 `artifacts\crispembed\<아키텍처>`에 복원하며, 다른 바이너리와 함께 패키징하고 서명합니다. 설치 구성 요소 `crispembed`는 이를 artifacts 패키지에서 `%APPDATA%\welsonjs\crispembed\`로 설치합니다. `crispembed\embeddinggemma_2_typed_decision`은 타입 지정 판단용으로 미세 조정한 EmbeddingGemma 2(Q8_0, 308 MB, Apache-2.0)를 llama.cpp 라우터가 모델을 읽는 폴더 밖인 `crispembed_models\`에 설치합니다. 다운로드는 버전을 고정했고 `data/DownloadHashes.txt`에 해시를 넣었습니다. 런처는 모델마다 `crispembed-server`를 필요할 때 하나씩 띄우고(기본 2개까지인 `CrispEmbedModelsMax`를 넘으면 가장 오래 쓰지 않은 유휴 서버를 멈춤), `crispembed/status`, `models`, `start`, `stop`, `embed`, `decide`와 OpenAI 호환 API의 `POST /v1/decisions`, `POST /v1/embeddings`를 제공합니다. 전달하는 경로는 임베딩과 판단뿐입니다. 모델은 판단 모델(`CrispEmbedDecisionModels`, 판단만 응답)과 임베딩 모델(임베딩만 응답)로 나뉩니다. 판단 모델의 인코더는 판단 헤드에 맞춰 미세 조정되었으므로, EmbeddingGemma 2 임베딩은 원본 `google/embeddinggemma-2`로 만듭니다. 이 모델은 CrispEmbed 0.17.21.5213ac1.1에서 불러올 수 없어 WelsonJS llama.cpp 빌드로 실행합니다. JavaScript 클라이언트는 `lib/crispembed.js`, API 설명은 `docs/crispembed-launcher-api.md`입니다.
- CrispEmbed가 Perplexity PPLX Decider GGUF(프로토콜 v4, separate 모드. `fxoz/pplx-decider-flash-v1.3-GGUF`의 Q4_K_M 같은 llama.cpp 형식 `qwen35` GGUF)를 System One(`--systemone-model`, `POST /systemone`)으로 실행합니다. WelsonJS에서 만들어 원본 저장소에 병합된(CrispStrobe/CrispEmbed#293) CPU ggml 런타임이 공식 프롬프트를 만들고(사용자 글 속 제어 토큰은 공식 패키지의 11개뿐 아니라 GGUF의 제어 토큰 모두를 바꿔 씀), Gated DeltaNet 층과 전체 어텐션 층을 실행하고, LM 헤드에서 답 코드를 읽습니다. `CRISPEMBED_PPLX_DECIDER`를 설정해야 켜지며, `CRISPEMBED_PPLX_DECIDER_MAX_TOKENS`로 프롬프트 길이(기본 8192), `CRISPEMBED_PPLX_DECIDER_MAX_QUESTIONS`로 한 요청의 질문 수(기본 64)를 제한합니다. x64 CPU에서 Q4_K_M은 공개된 참조의 27개 시퀀스를 참조와 똑같이 토큰화하고, 27개 중 25개 문항에서 1순위 답이 같습니다(WelsonJS Windows 빌드에서 문항별 최대 |dp|의 평균 0.0098). WelsonJS는 이 모델을 설치하지 않으며, 런처는 이 변수를 설정하지 않습니다.
- 원본 EmbeddingGemma 2(google/embeddinggemma-2, Apache-2.0)로 텍스트 임베딩을 만듭니다. WelsonJS llama.cpp 빌드를 씁니다. 포크가 이 모델보다 오래되어 `native/llamacpp/patches/0004-embeddinggemma2.patch`가 업스트림 llama.cpp의 `gemma-embedding2` 아키텍처(#30054)를 백포트하고, 설치 구성 요소 `llamacpp\embeddinggemma_2`가 ggml-org의 Q8_0 GGUF(310 MB, 버전 고정, `data/DownloadHashes.txt`에 해시 등록)를 `llamacpp_embedding_models\`에 설치합니다. 런처는 llama.cpp 임베딩 모델마다 별도의 `llama-server --embedding`을 띄우고(모델 인스턴스가 라우터의 옵션을 공유하므로 라우터에서는 돌리지 않음), `LlamaCppEmbeddingModelsMax`개까지 `LlamaCppEmbeddingContextSize` 컨텍스트로 실행하며, `POST /llamacpp/embed`와 `POST /v1/embeddings`로 제공합니다. `dimensions`(Matryoshka 차원 축소)는 런처가 직접 적용합니다. `lib/llamacpp.js`에 `embed()`를 추가했습니다.
- WelsonJS llama.cpp 빌드에서 Spark-X2.5 GGUF 모델(아키텍처 `spark2_5`, 예: XHToken/Spark-X2.5-4B-GGUF, Apache-2.0)을 실행할 수 있습니다. 포크가 이 모델보다 오래되어 `native/llamacpp/patches/0005-spark2_5.patch`가 업스트림 llama.cpp 지원(#27868)의 C++ 부분을 백포트합니다. 빌드 버전은 `b9871.390c307.2`입니다. WelsonJS가 이 모델을 설치하지는 않습니다. Analyze Tactics에서 FrogNano와 비교했고, 그곳에는 쓰지 않습니다(`docs/analyze-tactics-validation.md`).
- `GET /localservers/status`가 런처가 실행하는 모든 로컬 서버의 프로세스 상태, 포트, 마지막 사용 시각, 처리 중인 요청 수, 마지막 종료 코드, 최근 출력을 보고합니다.
- `data/test-misc.json`과 `testloader.js`에 `is_test`를 추가했습니다. 전역 `is`(is.js 0.9.0.2)와, 악의적인 입력에 대한 `is.url()`·`is.email()` 응답 시간을 확인합니다: `cscript app.js testloader is_test data\test-misc.json`.

### 변경

- `WelsonJS.ManagedObject`의 버전이 0.2.7.63입니다(어셈블리와 NuGet 패키지). 패키지에는 0.2.7.62 이후의 `ManagedObject` 변경 사항(`TranspilerService`, 디버그 콜백, ini 파서 `IniDocument`, `htmlfile` 로더 `HtmlDocumentLoader` 등)이 들어 있으며, 이전과 같이 SignPath로 서명한 DLL을 담아 nuget.org에 게시합니다.
- `lib/cookie.js`를 쓸 수 있습니다. 이전에는 아무것도 내보내지 않아 `require("lib/cookie")`가 빈 객체였습니다. `create(doc)`는 쿠키 객체(기본은 페이지의 `document`)를 돌려주며, `set()`(이전 이름 `add()`), `get()`, `has()`, `keys()`, `getAll()`, `remove()`, `clear()`와 만료 일수(기본 90일, 0이면 세션 쿠키), 경로, 도메인, `secure`, SameSite 설정 함수가 있고, 호출마다 주는 옵션에는 `expires`와 `maxAge`도 쓸 수 있습니다. 이름과 값은 `encodeURIComponent`로 퍼센트 인코딩하며(0.1은 값만 `escape()`로 인코딩했고, 그 값도 계속 읽습니다), `get()`은 값을 디코딩해 돌려주고(이전에는 인코딩된 채로 돌려줌) `Array.prototype.some`에 의존하지 않습니다. 만료 날짜는 어느 엔진에서나 HTTP 날짜 형식으로 쓰고, 경로나 도메인의 `;`나 제어 문자는 `TypeError`를 던집니다. `parse()`와 `serialize()`도 내보냅니다. 문서가 없으면(cscript) 경고를 남기고 `false`, `null`, 빈 결과를 돌려줍니다. 시험은 `tests/modules/cookie-tests.js`에 있습니다.
- `lib/task.js`: `then()`은 체인이 아직 실행될 수 있을 때(작업이 대기나 실행 중이고 취소된 작업이 없을 때)만 그 뒤에 붙고, 아니면 새 체인을 시작합니다. 체인을 실행하던 작업이 오류를 던져도 그동안 붙인 작업은 실행됩니다. 이미 대기 중인 작업을 `put()`하면 두 번 들어가지 않고, 두 시각 중 이른 쪽에 한 번 실행됩니다.
- `lib/task.js`: 타이머가 동작합니다. `setTimeout(f, delay)`는 지연 시간을 작업 인수로 넘겨 기다리지 않았고, 인수를 더 주면 `setTimeout`/`setInterval`이 예외를 던졌습니다(`arguments.slice`). 이제 지연 시간만큼 기다리고, 나머지 인수를 `f`에 넘기며, 새로 추가된 `clearTimeout()`/`clearInterval()`에 쓸 id를 돌려줍니다. 큐 없이 `TASK.run()`을 호출하면 남은 타이머가 없을 때까지 실행합니다. 큐는 먼저 시간이 된 작업부터(같으면 넣은 순서로) 실행하고, 작업 함수의 `this`는 작업 자신이며, 큐 없이 `TASK.stop()`을 호출하면 실행 중인 큐를 멈춥니다(파일 맨 위 예제처럼). `queue.run(true)`는 큐가 비면 돌아오고, 작업을 취소할 수 있으며(`task.cancel()`), `size()`, `isEmpty()`, `timeToNext()`가 추가되었습니다. 쉬는 동안에는 다음 작업 시각까지(한 번에 최대 50 ms) 잠들고, 작업마다 찍던 디버그 출력은 없앴습니다. `createTask()`와 `putTask()`는 잘못된 형식의 인수에 로그를 남기고 `undefined`를 돌려주는 대신 `TypeError`를 던집니다. 시험은 `tests/modules/task-tests.js`에 있습니다.
- `lib/punycode.js`가 호스트 이름을 직접 변환합니다(Punycode, RFC 3492, ES3). 이전의 `encode()`와 `decode()`는 이름을 원격 JSON-RPC 중계 서버로 보냈고, 서버는 이를 이스케이프 없이 PHP 식(`Punycode::encodeHostname('...')`) 안에서 실행했으며 비공개 서버가 필요했습니다. `encode()`(`toASCII()`)와 `decode()`(`toUnicode()`)는 호스트 이름이나 전자 메일 주소의 도메인을 레이블별로 변환하고, ASCII 문자를 소문자로 바꾸며, U+3002, U+FF0E, U+FF61 점도 구분자로 받습니다. `encodeLabel()`/`decodeLabel()`은 순수 Punycode이고, 잘못된 입력은 `PunycodeError`를 던집니다. 유니코드 정규화(NFC)나 UTS #46 매핑은 하지 않습니다. 시험은 `tests/modules/punycode-tests.js`에 있습니다(RFC 3492 예제, Node.js와 JScript 엔진).
- `lib/std.js`의 `STD.EventTarget.removeEventListener()`가 목록에서 리스너를 지울 때 `delete` 대신 `splice`를 쓰므로, 나중에 `dispatchEvent()`가 목록을 돌다가 예외를 던지지 않습니다.
- Catswords.Phantomizer(와 런처에 있는 `AssemblyLoader.cs` 사본)가 서명된 네이티브 릴리스를 다른 네이티브 빌드와 같은 폴더 이름인 `packages/native/<이름>/<version>-<arch>/`에서, 아키텍처마다 있는 `SHA256SUMS.txt`로 확인해 불러옵니다. `native/publish-signed.ps1`도 이렇게 게시합니다. 서명된 ChakraCore 1.13.0.97e68c9.1은 `1.13.0.97e68c9.1-<arch>/`로 복사했고, 처음 구조(`1.13.0.97e68c9.1/<arch>/`, `SHA256SUMS.txt`는 `1.13.0.97e68c9.1/`에 하나)는 그 구조로 배포된 런처를 위해 남겨 둡니다.
- llama.cpp와 CrispEmbed를 더는 CI에서 빌드하지 않습니다. 둘을 x64, arm64, x86으로 빌드하면 AppVeyor 작업 제한 60분을 넘기고, 제한에 걸려 중단된 작업은 빌드 캐시를 저장하지 않아 Release 작업이 매번 실패했습니다. 이제 개발자 PC에서 빌드해 새 `native\publish-prebuilt.ps1`로 WelsonJS blob 스토리지의 `packages/native/<component>/<version>-<arch>/`(예: `llamacpp/b9871.390c307.1-x64/`)에 게시합니다. 이 스크립트는 빌드를 `SHA256SUMS.txt`와 `BUILDINFO.txt`로 확인하고, 각 파일을 그대로, 그리고 `<file>.gz`로 AzCopy를 써서 덮어쓰지 않고 올리며, 파일 목록과 해시를 `native\<component>\prebuilt\<arch>.sha256`에 기록합니다. Debug와 Release 작업은 새 `native\restore-prebuilt.ps1`로 빌드 6개를 복원하는데, `.gz` 파일(약 4분의 1 크기)을 받아 압축을 풀되 `.gz`를 받지 못하거나 쓸 수 없으면 원본 파일을 받고, 그 기록과 SHA-256이 맞는 파일만 쓰며, 예전처럼 패키징하고 서명합니다(Debug는 test-signing 정책, Release는 release-signing 정책). 각 작업은 `version.txt`와 기록된 파일 목록을 키로 복원한 폴더를 캐시하므로, 기록이 바뀔 때만 파일을 받습니다. 게시한 빌드는 Visual Studio 2026(MSVC 19.50, arm64는 clang 23)으로 만들었고, 스토리지에서 6개를 모두 복원하면 빌드와 같은 파일이 나옵니다.
- 런처가 로컬 서버를 하나의 구현(`LocalServerProcess`)으로 실행하며, llama.cpp 라우터와 CrispEmbed 서버가 함께 씁니다. 포트는 런처가 할당하고, 서버가 준비될 때까지 기다리며, 시작 중에 프로세스가 끝나면 새 포트로 한 번 다시 시작합니다(할당과 바인드 사이에 포트를 다른 프로그램이 가져갈 수 있음). 프로세스는 런처의 Job 개체에 들어가고, 표준 출력과 오류를 계속 읽어 출력이 많은 서버가 파이프가 차서 멈추지 않으며, 시작에 실패하면 "종료됨" 대신 종료 코드와 마지막 출력을 알려 줍니다. 풀에 있는 서버는 그 서버를 쓰는 요청이 없을 때만 자리를 비우려고 멈춥니다.
- 설치 프로그램의 JDK 구성 요소는 이제 `jdk`(이전 이름 `microsoft_jdk`)이고, JDK를 설치하는 대신 압축을 풀어 둡니다. `postInstall.ps1`이 배포사의 `.zip`을 내려받아 `%APPDATA%\welsonjs\jdk\` 아래에 zip 안의 최상위 폴더(`jdk-25.0.5.0.2+1` 또는 Zulu 패키지 이름)를 그대로 두고 풉니다. 이어서 현재 사용자용 `JAVA_HOME`을 그 폴더로 등록하고, 그 폴더의 `bin`을 사용자 `PATH`에 같은 항목이 두 번 들어가지 않도록 추가합니다. 프로그램 파일에는 아무것도 쓰지 않고 프로그램 및 기능 항목도 생기지 않으며, JDK는 스크립트가 내려받는 다른 구성 요소들과 같은 폴더에 있어 그 폴더를 지우면 함께 사라집니다. `%APPDATA%`는 사용자별 경로이므로 설치 관리자가 관리자 권한으로 돌아도 두 값은 사용자 범위에 씁니다. 압축은 먼저 임시 폴더에 풀고 `bin\java.exe`를 확인한 뒤에야 기존 JDK를 바꾸므로, 압축이 실패하면 이전 설치가 그대로 남습니다. 임시 폴더와 압축 파일은 뒤에 정리합니다. 이 구성 요소의 이전 버전이 `%APPDATA%\welsonjs\microsoft_jdk\`에 남긴 것(그 아래에 풀어 둔 JDK, 또는 설치 파일만 두던 시절의 파일)과 그 폴더를 가리키던 `PATH` 항목도 새 JDK를 등록한 뒤에 함께 지웁니다. 무인 설치 스위치·종료 코드·다시 시작 처리를 쓰던 `.exe`·`.msi` 분기는 없앴고, Microsoft 패키지가 만들던 `.jar` 연결도 함께 없어졌습니다. `setup.iss`의 구성 요소 설명도 하는 일을 그대로 적습니다.
- `data/DownloadUrls.psd1`: `jdk`의 세 아키텍처 주소가 모두 배포사 설치 파일이 아니라 `.zip` 패키지입니다. x64·ARM64는 JDK 25 LTS의 현재 Windows 패치인 Microsoft Build of OpenJDK 25.0.5.0.2이고, x86은 Windows i686용 Azul Zulu 17 LTS 17.0.21.1입니다. JDK 25에는 32비트 빌드가 없기 때문입니다(JEP 503으로 x86 포트 제거). Zulu 17.0.21.1은 2026년 11월 CPU에서 JDK 17 수정이 반영되는 패치 수준입니다. 주소가 비어 있던 `arm64`를 채우고, AArch64 설치 파일을 가리키던 `x86`을 바로잡았습니다. 이 파일은 주소만 담고, 이 구성 요소를 포함한 모든 해시는 `data/DownloadHashes.txt`에 있습니다.
- `data/DownloadUrls.psd1`: `curl`(x64·ARM64), `android_platform_tools`, `nuget` 주소를 항상 최신을 가리키는 링크 대신 버전이 박힌 파일로 바꿨습니다. `curl.se/windows/dl-8.23.0_9/curl-8.23.0_9-win64-mingw.zip`·`...-win64a-mingw.zip`은 curl 8.23.0(curl-for-win 빌드 8.23.0_9), `dl.google.com/android/repository/platform-tools_r37.0.1-win.zip`은 Android platform-tools r37.0.1(Google SDK 저장소의 안정 채널 릴리스이며, r37.0.3은 미리보기 채널에만 있습니다), `dist.nuget.org/win-x86-commandline/v8.0.0/nuget.exe`는 NuGet 8.0.0입니다. 네 주소 모두 2026-11-18에 `data/DownloadHashes.txt`를 만들 때 이전 링크가 내려주던 바이트와 같으므로 해시 목록은 55개 값을 그대로 유지하지만, 이제 해시는 배포사가 다음에 올릴 파일이 아니라 그대로 남는 파일을 가리킵니다. 아직 최신을 가리키는 주소는 5개입니다. Hugging Face `resolve/main` GGUF 모델 4개와 LDPlayer의 `LDPlayer9.exe?n=…`입니다.
- numbers.js는 이제 WelsonJS가 따로 만든 `app/assets/js/numbers-0.7.0.1.js`입니다. numbers.js 0.7.0에 WelsonJS 수정 사항을 넣은 것이며, 수정 사항은 파일 머리말에 적혀 있습니다. 기존 `matrix.determinant` 변경(numbers/numbers.js#161)에 더해, `basic.powerMod`는 2^53까지의 모듈러와 2^31 이상의 지수에서도 정확하고(`prime.millerRabin`도 함께 고쳐짐), `basic.modInverse`는 [0, m) 범위의 역원을 돌려주며, `calculus.adaptiveSimpson`은 한 단계만 계산하거나 끝없이 재귀하는 대신 중점에서 나누고 깊이 제한을 두고, `calculus.limit`은 점점 줄어드는 간격으로 점에 다가가며, `calculus.MonteCarlo`는 `random.sample`로 표본을 뽑아 모든 좌표를 넘기고, `generate.collatz`는 결과를 돌려주며, `matrix.transpose`는 1차원 배열을 열 벡터로 바꿉니다. `restoreAppAssets.ps1`은 이 파일을 다른 벤더 파일처럼 WelsonJS blob 스토리지의 `ajax/libs/numbers/0.7.0.1/numbers.js`에서 내려받고, `app.js`가 전역 `numbers`로 불러옵니다. `numbers-0.7.0.wsh.js`는 더 이상 쓰지 않습니다.
- WSH JScript용으로 고친 다른 벤더 스크립트도 같은 방식을 따릅니다. `core-js-3.49.0.1.js`, `js-yaml-4.1.0.1.js`, `linq-4.0.2.1.js`, `respond-1.4.2.1.js`, `selectivizr-1.0.2.1.js`, `squel-basic-5.13.0.1.js`가 같은 버전의 `.wsh.js` 파일을 대신합니다(`squel-basic-5.13.0.1.js`는 `squel-basic-5.13.0-afa1cb5.wsh.js`를 대신하며, 원본은 여전히 Squel.js 커밋 `afa1cb5`입니다). 코드는 그대로이고, 각 파일 맨 앞에 upstream 버전과 변경 사항을 적은 주석을 넣었으며, 저장소 스냅샷 대신 WelsonJS blob 스토리지의 `ajax/libs/<라이브러리>/<버전>.1/`에 둡니다. `docs/modified-vendor-scripts.md`에 일곱 파일 모두에 대해 원본 upstream 파일(해시 포함)과, 둘을 비교해 찾은 변경 사항을 모두 적었습니다.
- `app/assets/js/json2.js`는 2017-06-12판 대신 json2.js 2023-05-10판(WelsonJS blob 스토리지의 `ajax/libs/json2/20230510/`)입니다. 두 판은 머리말의 날짜만 다릅니다.
- 언어 모델에게 코드를 요청하는 프롬프트(`lib/language-inference-engine.js`의 시스템 메시지, 에디터의 Write Code, `mcploader.js`의 `evaluate_js` 설명, `SKILL.md`)가 전역 `numbers`로 쓸 수 있는 numbers.js 함수와 JavaScript 숫자의 정밀도 한계를 안내합니다.
- UberLLM의 이름이 MartLLM으로 바뀌었습니다. 언어 추론 엔진의 제공자는 `martllm`이고 `https://api.martllm.com/v1`을 호출하며, `data/apikey.json`의 키 이름은 `martllm`입니다. 기존 설정은 그대로 동작합니다. 제공자 이름 `uberllm`은 `martllm`을 선택하고, `martllm` 키가 없으면 `uberllm`으로 저장된 키를 씁니다. README는 새 사이트로 연결합니다.

### 수정

- `lib/http.js`의 프록시와 cURL:
  - **`stateful` 프록시가 조용히 무시되던 문제**: 기본값인 MSXML을 포함해 cURL이 아닌 엔진은 프록시 없이 직접 요청을 보냈습니다. 이제 이런 요청은 항상 cURL을 씁니다. `NO_PROXY` 환경 변수나 `.curlrc` 때문에 cURL이 프록시를 건너뛰는 일도 없습니다.
  - **이름으로 지정한 프록시의 주소가 무시되던 문제**: `setProxy({provider: "fiddler"})`와 `attachDebugger()`가 `127.0.0.1:80`을 썼습니다. 이제 주소와 인증 정보를 프록시의 URL에서 읽고, 모르는 이름이면 예외를 던지며, `setProxy()`에 이름이나 URL을 문자열로도 넣을 수 있습니다.
  - **설치 프로그램이 설치한 cURL을 찾지 못하던 문제**를 고쳤습니다(`%APPDATA%\welsonjs\curl\bin`, `curl\curl-<버전>\bin`). 없으면 마지막으로 Windows의 cURL을 씁니다.
  - **cURL 옵션을 명령줄 대신 설정 파일로 전달**하므로 URL과 본문의 `%NAME%`과 `&`가 그대로 전송되고, 인증 정보가 프로세스 목록과 로그에 남지 않습니다. `@`로 시작하는 본문은 파일로 읽지 않고 텍스트로 보냅니다.
  - cURL 응답에서도 `status`, `getResponseHeader()`, `getResponseHeaders()`를 쓸 수 있고, `lastError`가 실패 이유를 알려 줍니다. 문자셋을 감지하려고 요청을 두 번 보내지 않으며, `setUserAgent()`가 적용되고, Content-Type 매개변수의 대소문자가 유지됩니다. 새 엔진 `AUTO`는 cURL과 MSXML 중에서 고릅니다. 버전 0.7.51.
  - `setProxy()`는 유형이 바뀌면 이전 프록시의 설정을 남기지 않고, 새 설정이 거부되면 아무것도 바꾸지 않습니다. `open()` 뒤에 지정한 프록시는 MSXML에도 적용됩니다. `curl.exe`와 프록시 목록은 현재 폴더가 아니라 WelsonJS 폴더에서 찾습니다. 읽지 못한 응답은 빈 본문이 아니라 오류입니다. 반복된 응답 헤더는 대소문자와 관계없이 합치고, 여러 `Set-Cookie`는 줄바꿈으로 구분합니다.
- `postInstall.ps1`: 압축을 풀지 못한 구성 요소는 설치 전체를 끝내지 않고 로그에 오류를 남긴 뒤 건너뜁니다.
- MCP 서버: 응답의 비ASCII 문자가 깨지지 않고(콘솔 코드 페이지로 출력했음), 클라이언트가 다른 폴더에서 서버를 시작해도 `data/`를 찾습니다.
- `app.js`의 `require()`가 스크립트 제공자를 다시 차례대로 묻습니다(첫 번째에만 물어서, `http:` 스크립트 뒤에 불러온 `ai:` 스크립트가 http 제공자로 갔습니다). 기본 `http`, `ai` 제공자는 한 번만 추가되고 자기 스킴에만 응답합니다.
- `lib/wmi.js`: `setClass()`가 동작합니다(쿼리 객체에 없는 메서드를 호출했습니다).
- `lib/httpserver.js`: 파이프라인 요청 뒤의 불완전한 요청 헤더가 408로 시간 초과되고, 핸들러 오류 로그에 쿼리 문자열이 남지 않습니다. `lib/task.js`: 큐에 들어가기 전에 취소된 다음 작업은 취소된 채로 남습니다. `lib/browser.js`: jQuery 플러그인을 불러오지 못해도 애플리케이션이 시작됩니다.
- `WelsonJS.ProfileString`: 키를 지우면 그 키의 중복 줄도 모두 지우고, 파일을 읽거나 바꿀 때 경로별 이름 있는 뮤텍스를 잡아서 같은 파일을 쓰는 두 객체가(두 프로세스여도) 서로의 변경을 잃지 않습니다.
- TinyCopilotPlus: 생성이 실패하면 오류를 돌려주기 전에 스트림을 멈춥니다. `register-identity.ps1 -AllUsers`는 무엇이든 지우기 전에 실행 중인 helper가 있는지 확인합니다.
- `WelsonJS.Cryptography`의 HIGHT가 이제 진짜 HIGHT입니다. 키 스케줄이 화이트닝 키를 키의 8~15번째 바이트에서 가져오고 서브키에서 키의 두 절반을 바꿔 썼으며, F1 테이블 한 칸이 틀려(F1(0x4E)가 0x05가 아니라 0x5D) 공개된 어떤 벡터와도 결과가 맞지 않았습니다. 이제 KISA 참조 코드를 따르며 그 ECB·CBC·CTR 벡터 75개를 모두 통과합니다. 이전 `HightAlgorithm`이나 `HightEcbTransform`으로 암호화한 데이터는 이 버전으로 복호화되지 않습니다. 그 밖에 `WelsonJS.Cryptography`에서 고친 것: `GenerateKey()`와 `GenerateIV()`가 키와 IV의 복사본만 채워 아무것도 바꾸지 않았고, ARIA는 마지막 바이트가 올바른 패딩 길이가 아니면 거부하지 않고 패딩째 돌려줬으며, ECB 변환이 `TransformBlock`에서 모든 블록을 복호화해 버려서 `CryptoStream`이 남은 바이트 없이 부르는 `TransformFinalBlock`이 패딩을 지우는 대신 빈 버퍼 밖을 읽었습니다.
- 커스텀 설치에서 구성 요소를 하나도 고르지 않으면 모든 구성 요소를 설치하던 문제를 고쳤습니다. 이 선택에서 `WizardSelectedComponents`는 빈 문자열을 돌려주고, `postInstall.ps1`은 이를 "필터 없음"으로 읽어 전체 선택으로 처리했습니다. 이제 `setup.iss`가 `none`을 넘기고 스크립트는 빈 선택으로 읽습니다. `-Components` 없이 직접 실행하는 경우는 예전처럼 전체 구성 요소를 뜻합니다.
- 프로세서 조회가 실패할 때 `Get-NativeArchitecture`가 64비트 운영체제를 모두 x64로 답하던 대신 프로세스 환경에서 아키텍처를 읽습니다. ARM64 기기에서 x64용 빌드를 내려받지 않습니다.
- `curl` 구성 요소가 다시 압축을 풉니다. `postInstall.ps1`은 압축 파일을 `curl.zip`으로 저장했는데 압축 해제 단계는 주소에서 이름을 뽑아(`curl-latest.cgi`) 그 이름으로 파일을 찾다가 없다고 판단해 구성 요소를 건너뛰었습니다. 그래서 2026-10-05(`73d1de98`) 이후 이 구성 요소는 내려받고 해시를 확인한 뒤에도 설치되지 않았습니다. 이제 두 단계가 새 `Get-DownloadFileName` 하나로 주소에서 이름을 정하므로 저장한 이름 그대로 압축을 풀고, `curl`은 `%APPDATA%\welsonjs\curl\`에 `bin\curl.exe`와 함께 다시 설치됩니다(그 리팩터링 전과 같은 위치).
- 다운로드에 실패하거나 파일이 `data/DownloadHashes.txt`에 없는 구성 요소는 건너뛰고 나머지 구성 요소는 계속 설치합니다. 이전에는 이런 실패가 다운로드 단계 전체를 `exit 1`로 끝냈습니다. curl 다운로드는 5분 동안 데이터가 오지 않으면 중단합니다. 해시 목록은 함수 사이에서 배열로 풀리지 않고 대소문자를 구분하지 않는 집합 그대로 전달됩니다(해시가 하나뿐이면 검사가 부분 문자열 비교가 되던 문제).
- 이미 풀어 둔 OpenJDK 빌드를 다시 풀 때 기존 폴더를 먼저 지우지 않고 옆으로 이름을 바꿔 두었다가, 새 폴더를 옮기지 못하면 되돌립니다. `jdk\` 아래 다른 JDK의 `PATH` 항목은 지워 `java`와 `JAVA_HOME`이 같은 JDK를 가리키게 합니다.
- numbers.js: `basic.powerMod`가 모듈러 2^53까지 정확합니다(약 2^26.5 이상에서 정밀도를 잃었고, 지수가 2^31 이상이면 틀렸습니다). 이로써 `prime.millerRabin`도 바로잡혔습니다. `basic.modInverse`가 음수를 돌려주지 않고, `calculus.adaptiveSimpson`이 구간을 중점에서 나눕니다(심프슨 한 단계만 계산하거나 끝없이 재귀했습니다). `calculus.limit`은 f를 한 번 계산하는 대신 점에 다가가며, `calculus.MonteCarlo`는 없는 함수를 호출하지 않고, `generate.collatz`는 배열을 돌려주며, `matrix.transpose`는 1차원 배열을 받습니다.
- `Browser.start`는 `window.jQuery`가 생긴 뒤에 placeholder shim, jQuery UI, jsRender를 붙이고, 그 세 파일이 로드된 뒤에 콜백을 부릅니다. 이 세 파일은 jQuery와 같은 차례에 붙어 jQuery가 끝나기 전에 실행될 수 있었고, `app/index.js`는 jsRender보다 먼저 `$.templates`를 부를 수 있었습니다.

### 보안

- `lib/powershell.js`: `loadURI()`와 `loadUrl()`은 `https` URL의 스크립트만 실행합니다. 받은 스크립트를 그대로 실행하므로 평문 `http`는 네트워크의 누구나 코드를 실행하게 할 수 있습니다. 배열 명령에서 숫자처럼 시작하는 단어(`0x1F`, `1e3`, `2gb`)는 따옴표로 감싸서 PowerShell이 문자열로 둡니다.
- `lib/language-inference-engine.js`: `setEngineProfileURL()`이 URL을 그 엔진에만 둡니다. 모든 엔진이 공유하는 제공자 프로필을 바꿨기 때문에, 같은 제공자를 쓰는 다른 엔진의 프롬프트와 API 키도 그 URL로 갔습니다.
- `lib/powershell.js`: `loadURI()`의 URL과 `runAs()`의 명령을 PowerShell 리터럴로 쓰며, 굽은 작은따옴표 U+2018-U+201B도 `'`처럼 두 번 씁니다. PowerShell은 이 문자에서도 작은따옴표 문자열을 끝내므로, U+2019가 든 URL은 그 뒤를 PowerShell 코드로 실행했습니다(`tests/windows/com-probe.js`에서 확인). `loadCommand([...])`의 배열 명령은 큰따옴표를 중첩하지 않는 PowerShell 리터럴이 되고, `lib/shell.js`는 `&`나 `|`가 든 인자를 따옴표로 감싸며 큰따옴표와 함께 `&`, `|`, `<`, `>`, `^`, `(`, `)`가 든 인자는 거부합니다. 이전에는 `cmd.exe`가 이를 별도 명령으로 실행했습니다.
- `postInstall.ps1`이 내려받는 모든 파일을 `data/DownloadHashes.txt`와 대조합니다. 이 새 파일은 SHA-256 값만 한 줄에 하나씩 담습니다. `Download-File`이 `Get-FileHash`(없는 PowerShell에서는 .NET 클래스)로 파일을 해싱하고, 값이 목록에 없으면 파일을 즉시 지우고 실제 해시를 로그에 남긴 뒤 오류를 발생시키므로 해시 파일이 있는 동안에는 목록에 없는 파일이 실행되거나 압축이 풀리지 않습니다. 목록에는 `data/DownloadUrls.psd1`에 있는 55개 다운로드(모든 구성 요소·모든 아키텍처)의 해시가 들어 있고, 2026-11-18에 각 주소가 실제로 내려준 바이트에서 계산했습니다. 그래서 검사가 JDK 하나가 아니라 표 전체를 덮습니다. 목록은 실행할 때 한 번 읽어 대소문자를 구분하지 않는 집합으로 만들고, `data/DownloadUrls.psd1`에는 주소만 남습니다. JDK 압축 파일은 압축을 풀기 직전에 다시 확인합니다. 파일이 사용자 `%TEMP%`에 있는 동안 스크립트가 관리자 권한으로 도는 경우가 있기 때문입니다. 해시 파일이 없는 실행은 그 사실을 알리고 검증 없이 내려받습니다.
- `WelsonJS.Service/app.config`에서 Google.Protobuf와 gRPC 어셈블리 5개의 바인딩 리디렉션을 제거했습니다. 해당 패키지들은 0.2.7.62에서 하트비트 gRPC 클라이언트와 함께 빌드에서 빠졌으므로 리디렉션만 남아 있었습니다([#434] 관련).
- 패치 버전이 없는 is.js 0.9.0(CVE-2020-26302, `is.url()`의 ReDoS)을 is.js 0.9.0.2(`app/assets/js/is-0.9.0.2.js`, WelsonJS blob 스토리지의 `ajax/libs/is_js/0.9.0.2/`)로 바꿨습니다. 릴리스의 `is.js`에서 `is.url()`의 호스트 이름 패턴을 지수적 역추적이 일어나지 않게 다시 쓰고, 같은 결함이 있던 `is.email()`의 도메인 패턴도 같은 방식으로 다시 썼으며, JScript가 lookahead와 역참조를 다르게 처리해 `2001:db8::1` 같은 올바른 주소를 거부하던 `is.ipv6()` 패턴은 주소 형식을 나열한 패턴으로 바꿨습니다. 세 패턴 모두 이전과 정확히 같은 값을 받아들이고 거부하며(V8에서 약 1,700만 개 문자열로 비교), `app.js`는 is.js를 제거하기 전처럼 이 라이브러리를 전역 `is`로 제공합니다. 한동안 대신 쓰던 `lib/is.js`는 삭제했습니다. 패턴 설명은 `docs/third-party-dependencies.md`에 있습니다.
- 2026-08-05 오픈소스SW 검증에서 보고된 구성 요소 3개의 현황을 `docs/third-party-dependencies.md`에 정리했습니다. IE 6~8에 아직 jQuery 1.x 폴백(지금은 jQuery 1.12.4.1, 다음 항목 참고)이 필요한 이유도 함께 적었습니다([#434] 관련).
- IE 6–8용 jQuery 폴백을 jQuery 1.12.4.1로 바꿨습니다(`app/assets/js/jquery-1.12.4.1.js`, WelsonJS blob 스토리지의 `ajax/libs/jquery/1.12.4.1/`, [#434] 관련). jQuery 1.12.4에 네 가지 권고만 고친 빌드라 1.12가 필요하던 곳에서는 그대로 동작합니다. `jQuery.extend`는 `__proto__` 키를 건너뛰고(CVE-2019-11358), `jQuery.htmlPrefilter`는 HTML을 그대로 돌려주어 `<div/>` 같은 스스로 닫는 태그를 더 이상 풀어 쓰지 않으며(CVE-2020-11022, CVE-2020-11023), `<option>`과 `<optgroup>`은 브라우저가 select 밖의 option을 해석하지 못할 때만 `<select>`로 감싸고(CVE-2020-11023), 교차 출처 Ajax 응답은 `dataType`이 `"script"`일 때만 스크립트로 실행합니다(CVE-2015-9251). `lib/browser.js`는 `Browser.getIEVersion()`이 9 미만일 때 이 파일을 불러오고, 그 밖에는 jQuery 3.5.1을 불러옵니다. 수정되지 않은 `jquery-1.11.3.min.js` 폴백은 더 이상 복원하지 않습니다. 예전에 복원해 둔 그 파일이 남아 있으면 `restoreAppAssets.ps1`이 지우고, `setup.iss`는 그 파일을 넣지 않습니다. 빌드 설명은 `docs/third-party-dependencies.md`에 있습니다.

## [0.2.7.62] - 2026-11-16

설치 파일 없이 배포한 사전 릴리스 0.2.7.62-rc1 이후의 변경 사항입니다. 0.2.7.61에서 업그레이드한다면 [0.2.7.62-rc1](#0262-rc1---2026-11-01)도 함께 확인하세요.

업그레이드 전에 확인할 점:

- 설치 프로그램이 런처 설정 파일(`bin\x86\WelsonJS.Launcher.exe.config`)을 새 파일로 바꿉니다. IP 조회 API 키(`IpQueryApiKey`, `IpQueryApiKey2`)나 `ResourceServerApiKey`처럼 직접 바꾼 값은 미리 적어 두었다가 업그레이드 후 다시 설정하세요. 이번 릴리스에서 제거한 설정(아래 참고)은 더 이상 읽지 않습니다.
- 이전 런처가 띄운 브라우저 창(에디터와 웹 채팅 창)을 닫으세요. 새 런처는 자기 브라우저를 새로 띄웁니다.

### 추가

- WelsonJS Editor의 Local AI: WelsonJS용 llama.cpp 빌드(`native/llamacpp`). AppVeyor Release 작업에서 소스로부터 빌드해 캐시하고, 다른 산출물과 함께 서명하며, artifacts 패키지에서 `%APPDATA%\WelsonJS\llamacpp`로 설치합니다.
  - 소스는 Microsoft가 bitnet.cpp와 함께 배포하는 llama.cpp 포크이므로 BitNet b1.58(I2_S) 모델이 실행됩니다([#519] 관련).
  - 패치로 Tencent AngelSlim의 1.25비트 STQ1_0 타입을 추가해 `tencent/Hy-MT2-1.8B-1.25Bit-GGUF`가 실행됩니다. 타입 42 파일은 포크의 타입 번호를 바꾸지 않고 텐서 크기로 판별합니다.
  - x64(MSVC, 모든 CPU 변형)와 ARM64(clang 크로스 컴파일)용으로 빌드합니다([#40] 관련).
  - 모든 실행 파일과 DLL에 버전 정보가 들어갑니다. WelsonJS 버전(0.2.7.62), 바이너리 설명("... (llama.cpp built for WelsonJS)"), `CompanyName` Catswords Research, 그리고 ggml authors(llama.cpp), Microsoft(bitnet.cpp), Tencent(AngelSlim, STQ1_0), Catswords Research의 저작권입니다. 실행 파일에는 WelsonJS 아이콘도 들어갑니다.
  - 두 아키텍처의 모든 실행 파일과 DLL을 서명합니다. `.artifact-configuration.xml`에 하나씩 이름으로 적으며(와일드카드 없음), 바이너리에 버전 정보가 없거나 서명 목록에 없으면 빌드가 실패합니다.
  - `llama-quantize`로 I2_S 파일을 만들 수 있습니다. 포크의 양자화기는 커널이 읽지 않는 배치로 기록했고, 도구의 타입 목록에도 없었습니다. STQ1_0 양자화는 Sherry로 학습한 체크포인트용이라고 문서화했습니다.
  - README에 `llama-quantize`로 양자화하는 방법과 예시를 넣었습니다. 파일 타입 번호가 빌드마다 다르므로 타입은 이름(`I2_S`, `STQ1_0`)으로 지정합니다.
- 에디터의 AI 서비스 토글로 Local AI 모델(llama.cpp: 기본값인 Hy-MT2, FrogNano, BitNet, 런처 설정 `LlamaCppModels`)과 웹 채팅 서비스(Copilot, ChatGPT 등)를 전환합니다. 컨텍스트 메뉴에는 고른 서비스의 Send Selection, Explain Selection, Find Problems in Selection(문제점 찾기), 시스템 언어와 영어(en)로 번역하는 `Translate Selection into <언어> (<코드>)`, Write Code(JavaScript, WSH JScript 엔진용 ES3), Ask...가 표시되고, 프롬프트와 함께 시스템 언어를 보냅니다(코드가 아닌 부분에만 쓰도록 지시). 서비스를 바꾸면 프롬프트를 초기화합니다.
- OpenAI 호환 런처 API: llama.cpp 모델과 웹 채팅 서비스(Copilot, ChatGPT, Claude 등)에 쓰는 `POST /v1/chat/completions`와 `GET /v1/models`. 웹 채팅은 이제 런처가 브라우저를 직접 조작하며, 서비스 정의는 에디터에서 `webchat.js`로 옮겼고 에디터도 이 API를 씁니다. 응답은 스트리밍하지 않습니다(`"stream": true`이면 완성된 답을 청크 하나로 보냄). 다른 로컬 소프트웨어(예: 브라우저 엔진 기반 앱)는 런처 API 키(`ResourceServerApiKey`, `Authorization: Bearer`로 전송)로 쓸 수 있습니다. `docs/openai-compatible-api.md`를 참고하세요.
- 언어 추론 엔진에 UberLLM 제공자 추가([#543]).
- 프롬프트를 검사하는 런처 관리 LLM 가드(Qwen3Guard).
- 모든 릴리스 태그를 다루는 영어·한국어 변경 내역(`CHANGELOG.md`, `CHANGELOG_KO.md`).

### 변경

- 새 설치 구성 요소 `llamacpp\bitnet_b1_58_2b_4t`: WelsonJS llama.cpp 빌드가 실행하는 BitNet b1.58 2B-4T(Microsoft, 1.58비트 I2_S, `microsoft/bitnet-b1.58-2B-4T-gguf`, 약 1.2GB)([#519] 관련).
- Hy-MT2 기본 모델이 Q4_K_M(약 1.1GB) 대신 1.8B 1.25비트 GGUF(462MB)입니다. 구성 요소 이름은 `hy_mt2_1_8b_1_25bit`입니다([#542] 관련).
- 설치 프로그램은 더 이상 공식 llama.cpp 패키지를 받지 않고, artifacts 패키지의 WelsonJS 빌드를 씁니다. Qwen3Guard는 llama.cpp 구성 요소 아래로 묶었습니다.
- 런처 에디터의 AI 도구는 로컬 llama.cpp 서버를 씁니다. 런처의 Copilot 메뉴와 `CopilotUrl` 설정은 제거했습니다.
- llama.cpp는 `llama-server` 하나를 라우터 모드(모델 hot swap)로 실행하며, 에디터의 Local AI, LLM 가드, `lib/llamacpp.js`가 함께 씁니다. 모델은 `%APPDATA%\WelsonJS`에서 `.gguf` 파일이 있는 폴더이고 이름은 설치 구성 요소이며, 모든 요청은 모델을 명시합니다. `LlamaCppModelsMax`(기본값 3)를 넘으면 가장 오래 쓰지 않은 모델을 내립니다.
  - FrogNano와 BitNet은 영어에서 가장 잘 동작하므로, 이 모델들(`LlamaCppTranslatedModels`)에는 런처가 사용자 메시지를 Hy-MT2(`LlamaCppTranslationModel`)로 영어로 번역하고(코드 블록과 인라인 코드는 그대로), 사용자의 시스템 언어만 알려 줍니다(답변 언어에 관한 지시는 없음). 답변은 번역하지 않습니다. 에디터의 번역 항목은 Hy-MT2로 바로 보냅니다.
  - 런처 API: `/llamacpp/status`, `models`, `start`, `stop`, `load`, `unload`, `chat`(`model` 필수). 로컬 호출자만 쓸 수 있습니다. `docs/llamacpp-launcher-api.md`를 참고하세요.
  - 설정: `LlamaCppModelPath`와 `LlmGuardModelPath` 대신 `LlamaCppModels`(에디터 모델 목록, 쉼표로 구분)와 `LlmGuardModel`(모델 이름)을 씁니다. `LlamaCppModelsMax`와 `LlamaCppContextSize`를 추가했습니다.
  - `lib/llamacpp.js`는 모델을 이름으로 고릅니다(`setModel`, `loadModel`, `unloadModel`, `listModels`, `chat`). 모델 경로, 포트, `openBrowser` 옵션은 제거했습니다.
- 런처의 자식 프로세스(llama.cpp 라우터와 모델 인스턴스, 터미널 세션, JSRT 인스턴스)를 Windows Job Object에 넣어, 런처가 강제 종료되거나 디버거에서 중지되거나 비정상 종료돼도 함께 종료되게 했습니다.
- 런처가 브라우저를 시작할 때 고정된 9222 대신 비어 있는 원격 디버깅 포트를 고르고(`ChromiumDevToolsPrefix` 설정 제거), 브라우저는 127.0.0.1에서만 받게 했습니다. 포트는 브라우저가 응답하는 동안 런처 메모리에만 유지하며, 이전 런처 실행에서 남은 브라우저는 쓰지 않습니다(그 창들을 닫아야 함). llama.cpp 라우터와 브라우저의 포트는 하나의 공통 구현(`LocalPorts`)에서 다룹니다.
- 런처의 WHOIS와 IP 조회 엔드포인트가 호출하는 외부 서비스 주소를 로컬 설정 대신 blob 설정(`blob.config.xml`의 `services`)에서 가져옵니다(`WhoisServerUrl`, `WhoisReferrerUrl`, `WhoisClientAddress`, `IpQueryApiPrefix`, `IpQueryApiPrefix2` 제거). IP 조회 API 키는 로컬 설정에 남습니다. blob 설정을 받기 전에 온 요청은 로드를 기다리고, 로드에 실패하면 다음 요청 때 다시 받습니다. WHOIS 엔드포인트가 공유 HTTP 클라이언트에 Referrer를 설정하던 문제도 고쳤습니다.
- 런처의 DNS 조회 도구가 모든 레코드 타입을 동시에 조회하고(타입마다 최대 5초씩 차례로 기다리던 것을 비동기, 시도당 최대 3초로), 잘린 응답은 TCP로 다시 묻고, 응답이 요청과 맞는지 확인하며, 압축된 이름을 올바르게 읽습니다. IP 주소는 역방향(PTR)으로 조회하고, 국제화 도메인은 punycode로 바꾸며, TTL과 SOA·NAPTR·여러 문자열로 된 TXT의 모든 필드를 보여 주고, 레코드가 없는 타입은 한 줄로 모아 보여 줍니다. `DnsServerAddress`에 쉼표로 여러 서버를 적을 수 있으며(기본값 `1.1.1.1,8.8.8.8`), 한 서버가 응답하지 않거나 실패·거부하면 다음 서버에 묻고, 모든 서버에 한 번씩 물은 뒤에 다시 시도합니다. `?type=`으로 레코드 타입을 고를 수 있습니다.
- 벤더 JavaScript 파일을 필요할 때 복원합니다(`restoreAppAssets.ps1`).
- 부트스트랩에서 `app.hta`를 `welsonjs-hta.exe`로 엽니다. YAWW를 업데이트했습니다.

### 수정

- `WelsonJS.ManagedObject` COM 브리지 개선과 누수 수정([#429]), .NET Framework 2.0용 빌드 수정.
- x86 환경에서 `welsonjs-hta.exe`의 버그.
- `file:` URL에서 스크립트 디렉터리를 디코딩하는 문제.
- `resolvePictureSize`의 그림 크기 처리.
- llama.cpp: PR #22836처럼 파일 타입이 42인 STQ1_0 파일이 `TL1`로 표시되던 문제. 이제 STQ1_0으로 표시됩니다.
- `lib/aviation.js`가 괄호 누락으로 문법 오류가 나 `require("lib/aviation")`이 실패하던 문제. `limit`과 `offset`을 10진수로 파싱하고(JScript 엔진은 0으로 시작하는 문자열을 8진수로 읽음), `offset`을 `limit`이 아닌 `offset`에서 파싱합니다(radix 제보: [@avelankwon](https://github.com/avelankwon)).

### 보안

- 런처의 `ResourceServer`를 강화했습니다.

## [0.2.7.62-rc1] - 2026-11-01

사전 릴리스입니다. 설치 프로그램이 제공되지 않으므로 소스에서 빌드해야 합니다.

### 추가

- YAWW 기반 WebView 지원과 WebView2, EdgeHTML, MSHTML용 빌드 구성([#157], [#510] 관련).
- AppVeyor 빌드에서 Inno Setup으로 설치 프로그램 패키징([#486]).
- MCP(Model Context Protocol) 개선: 알림 전달, 세션 상태, 선택적 클라이언트 설정, Claude Code·Codex CLI·Copilot CLI로 검증([#474]).
- JSON-RPC 2.0 메서드 등록, 전달, 요청별 상태.
- Microsoft Office 도우미: PowerPoint 슬라이드와 내보내기, Word 문서 수명 주기, Office 도형.
- HWP 자동화 지원과 구성 요소.
- 언어 추론 엔진에 Cheaper Inference([#523])와 OrcaRouter 통합.
- 오브젝트 스토리지 엔드포인트 장애 조치, TLS 1.3 설치 옵션, Scrapingant 프록시, 다운로드 가능한 GGUF 모델 추가(예: SmolLM2 135M).
- MCP 사용을 위한 `SKILL.md`와 한국어 기여 안내서.

### 변경

- 관리 구성 요소를 `native/` 아래로 재구성하고, ManagedEsent와 서브모듈을 업데이트했습니다.
- `WelsonJS.Service`의 gRPC 외부 의존성을 줄였습니다([#477]).
- JavaScript eval 도구에 `allowUnsafeEval` 게이트를 추가하고, ES3 평가기의 eval을 제한했습니다.
- CodeQL 워크플로, 아키텍처·기여 안내서, README를 업데이트했습니다.

### 수정

- 핵심 모듈의 사소한 버그와 잠재적 보안 문제.

## [0.2.7.61] - 2026-08-24

### 추가

- MsCompress(MSCOMP/SZDD) 압축과 압축 해제.
- `WelsonJS.Toolkit`에 있던 API를 `WelsonJS.ManagedObject`에 추가.

### 보안

- 취약점 [GHSA-9jmm-5v6v-gpq2](https://github.com/gnh1201/welsonjs/security/advisories/GHSA-9jmm-5v6v-gpq2)(KVE-2026-2271)를 수정했습니다. 이전 버전 사용자는 업그레이드해야 합니다.

## [0.2.7.60] - 2026-08-17

### 추가

- `WelsonJS.Toolkit`의 후속인 `WelsonJS.ManagedObject`, NuGet에 게시([#440], [#427]).
  - `ByRef` 매개변수를 위한 COM 래퍼 지원([#429]).
  - `WelsonJS.ManagedObject`가 만든 객체 추적([#449]).
- `WelsonJS.Launcher`에 AppSignal 기반 오류 추적.
- 경량 SRI 지원([#420])과 SHA-512/SHA-384 해시 알고리즘([#424]), CAPICOM 대체.
- 네트워크로 DLL을 불러오는 동적 어셈블리 로더 `Catswords.Phantomizer`와 유연한 스킴([#368]).
- 원클릭 설치 스크립트([#404]).
- JavaScript만으로 구현한 Stdin 서버([#397]).
- MCP(Model Context Protocol) 지원([#233]).
- 런처 원격 측정, TLS 보안 프로토콜 확인, TLS 1.2 오프라인 검사 도구, Outlook(클래식) 통합.

### 변경

- 네이티브 솔루션 이름을 `WelsonJS.Toolkit`에서 `WelsonJS.Augmented`로 바꿨습니다.
- 로깅을 log4net으로 옮긴 뒤, 파일 기반 `TraceLogger`로 바꿨습니다.

### 수정

- 일부 인터넷 차단 환경에서 동적 어셈블리 로더 문제([#412]).
- `htmlfile` 모듈이 손상된 시스템에서의 충돌([#399]).
- Windows 8.1에서 심리스 런처와 설치 후 스크립트([#376], [#374]).
- KISA CRC 체크리스트에 따른 시큐어 코딩 수정([#411] 관련).

## [0.2.7.57] - 2025-12-01

### 추가

- 설치 후 스크립트에서 용도에 따른 선택적 바이너리 다운로드: Python, cURL, websocat, YARA, WAMR, tessdata, GTK3 런타임, Nmap, WinDivert, Android 플랫폼 도구 등([#259]).
- 설치 후 스크립트의 실험적 원격 측정(PostHog).

### 변경

- 설치 후 스크립트를 개선하고(PR [#353]), 바이너리를 분리해 패키지 크기를 줄였습니다([#259]).

## [0.2.7.56] - 2025-11-24

### 추가

- WelsonJS JCTG(JavaScript-Click-To-Go): 파일 연결로 파일 탐색기에서 `.js` 파일을 두 번 클릭해 실행합니다.
- `Enumerator` 객체용 `Array.from()`.
- 32자 키 TOTP, ChakraCore 기반 직렬화, 이미지 색상 선택 도구, Chromium 앱 모드, `ResourceServer`의 CORS 지원, 여러 IP 조회 제공자.

### 변경

- 설치 프로그램 크기를 58MB에서 8MB로 줄였습니다.
- `Enumerator.toArray`와 `getFilesFromFolder`(이제 `getFiles`)를 사용 중단으로 표시했습니다.

### 수정

- 보고된 여러 문제와 사소한 버그.

## [0.2.7.55] - 2025-08-18

### 추가

- `using` 키워드와 비슷한 `UseObject(progId, callback)`.
- ESENT(Windows 내장 데이터베이스) 지원과 런처의 ESENT 기반 메타데이터 저장소([#277]).
- `WelsonJS.Cryptography`: 공식 테스트 벡터를 통과한 SEED, ARIA, HIGHT([#201], [#293], [#295]).
- 런처의 DevTools 프로토콜용 WebSocket 지원.
- 에디터에 Azure AI(Azure AI Foundry), Criminal IP 등 LLM·API 통합 추가. WHOIS·DNS 결과를 LLM 서비스로 넘길 수 있습니다.
- 오프라인에서도 코드 에디터를 제공하는 캐시 블롭([#220]).
- Chromium 기반 브라우저 추가.

### 변경

- WelsonJS Editor가 React를 씁니다.
- 기본 SERP 제공자가 SerpApi입니다.

### 수정

- CDP 포트 바인딩과 브라우저 테스트 실패([#246], [#251]).
- 이전 `chrome.js`와 `std.js`의 호환성([#271]), `--user-data-dir` 플래그가 null이 되는 문제([#274]).
- `System.IO.Compression.ZipFile`과의 잠재적 라이선스 충돌([#254]).
- 서브모듈을 제거해 GitHub Desktop으로 복제가 느린 문제([#283]).

## [0.2.7.54] - 2025-03-23

### 추가

- Microsoft Monaco Editor 기반의 리치 코드 에디터 WelsonJS Editor([#137])와 설치된 소프트웨어 목록 기반 코드 자동 완성([#183]).
- 에디터의 생성형 AI 통합(ChatGPT, Gemini 등)과 코드 생성.
- 런처의 WHOIS·DNS 조회, TOTP 엔드포인트, 트레이 아이콘, 전역 설정 창.

### 변경

- 런처의 시작 시간과 설정을 개선했습니다.

## [0.2.7.53] - 2024-11-24

### 추가

- `lib/http`의 프록시 유형 `stateless-jsonrpc2`.

### 변경

- `lib/http`의 검색 엔진 감지를 업데이트했습니다.

## [0.2.7.52] - 2024-11-19

### 추가

- numbers.js를 이용한 수학 메서드.

## [0.2.7.51] - 2024-11-15

### 수정

- 로그 유형이 표시되지 않는 문제(0.2.7.50의 회귀).

## [0.2.7.50] - 2024-11-15

### 추가

- 고급 수학 연산을 위한 `numbers.js` 라이브러리.
- Groq LLM API 지원.

### 변경

- `console` 객체의 타입 처리를 개선했습니다.
- `assets/js`의 일부 JavaScript 라이브러리 파일 이름을 바꿨습니다.

## [0.2.7.49] - 2024-11-05

### 변경

- `EncryptStringHIGHT`/`DecryptStringHIGHT`를 `EncryptString`/`DecryptString`으로 바꿨습니다.
- `WelsonJS.Toolkit` NuGet 패키지를 업데이트했습니다.

## [0.2.7.48] - 2024-11-04

### 변경

- 화면 배율이 100%가 아니면 스크린 타임 기능이 경고합니다.

### 수정

- 화면 동작 중복 처리 방지.

## [0.2.7.47] - 2024-11-04

### 추가

- Anthropic(Claude) API 통합.

### 수정

- 설정과 로거 관련 버그.

## [0.2.7.46] - 2024-11-02

### 변경

- `WelsonJS.Service`가 `Microsoft.Extensions.Logging`으로 로그를 남깁니다([#154]).

## [0.2.7.45] - 2024-10-24

### 추가

- `WelsonJS.Toolkit`의 NuGet 프로필.

## [0.2.7.44] - 2024-10-21

### 추가

- `WelsonJS.Launcher`의 사용자 정의 변수 편집기(`.env` 파일 기반).
- 대화형 서비스의 `--env-file` 매개변수.

### 변경

- 문서를 catswords-oss.rdbl.io로 옮겼습니다.
- 스크린 타임 기능과 SERP를 개선했습니다.

## [0.2.7.43] - 2024-10-03

### 추가

- SERP 감지에 빠진 매개변수.

### 변경

- 새 WelsonJS 파비콘.

## [0.2.7.42] - 2024-09-27

### 수정

- 기본 엔진 모드(MSXML)에서 프록시 URL이 적용되지 않는 문제.

## [0.2.7.41] - 2024-09-27

### 추가

- SearchAPI.io SERP 지원.

### 변경

- `CharsetDetector`를 `DetectCharset`으로 바꿨습니다.

### 수정

- 프록시 없이 `.send()`가 동작하지 않는 문제([#145]).

## [0.2.7.40] - 2024-09-26

### 수정

- 탭 UI에서 탭이 끝없이 복제되는 문제.
- 셸 요청 뒤 캐시된 `stdout`과 `stderr`가 지워지지 않는 문제.

## [0.2.7.39] - 2024-09-26

### 추가

- 탭 기반 UI(Golden Layout).

### 수정

- `webloader.js`에서 `console.warn()`의 식별자.

## [0.2.7.38] - 2024-09-25

### 추가

- 프록시 API 서비스 통합([#143]).
- `lib/http`의 ARM 지원.

## [0.2.7.37] - 2024-09-25

### 추가

- 프록시 API 서비스 첫 부분([#143]).
- 파일 이벤트 모니터의 ClamAV 통합과 CRC32 기반 비트맵 비교.

### 수정

- `stdout`과 `stderr`를 읽기 전에 데이터가 없어지는 문제([#144]).

## [0.2.7.36] - 2024-09-09

### 수정

- gRPC 기반 하트비트 서비스(PR [#139]).
- 파일 이벤트 모니터(파일 생성, 네트워크 연결, 레지스트리 수정).
- 버전이 `0.2.7.x`가 아니라 `2.7.x`로 표시되는 문제.

## [0.7.34] - 2024-09-04

0.2.7.34 버전입니다.

### 추가

- 스크린 타임 기능의 OCR(tessdata)과 클립보드 샘플링 옵션, 하트비트 gRPC 정의.

### 수정

- `STAThreadAttribute` 문제.

## [0.2.7.33] - 2024-08-30

### 추가

- 파서 생성기(PEG.js)([#135]).

### 변경

- .NET으로 옮긴 gRPC 서비스를 리팩터링했습니다([#132]).

## [0.2.7.32] - 2024-08-27

### 수정

- gRPC 클라이언트가 HTTP/1.1을 씁니다.
- 초기 설정을 `settings.ini`에서 읽습니다.

## [0.2.7.31] - 2024-08-25

### 추가

- 독립 실행형 `WelsonJS.Launcher` 프로그램.
- YARA 파일 규칙 매처([#131]).

### 변경

- gRPC 서비스를 .NET으로 옮겼습니다([#132]).
- 빌드를 AppVeyor CI와 SignPath 코드 서명으로 옮기고, 저장소에 들어 있던 바이너리를 제거했습니다([#130]).

### 수정

- C# `string[]`를 내장 스크립트 엔진으로 변환하는 문제([#133]).
- JSON 데이터에서 문자열 포매터([#122]).
- 스크린 타임 기능.

## [0.2.7.30] - 2024-08-02

### 수정

- `WelsonJS.Service`의 스크린 타임 기능 성능. 사용자 대화형 모드에서만 쓸 수 있으며, `--disable-screen-time`으로 끕니다.

## [0.2.7.29] - 2024-07-31

### 수정

- `lib/shell`의 `.setPrefix()`([#126]).

## [0.2.7.28] - 2024-07-30

### 변경

- 에셋과 설치 프로그램을 업데이트했습니다.

## [0.2.7.27] - 2024-07-29

### 추가

- 화면 매칭 기능([#124] 관련).

## [0.2.7.26] - 2024-07-29

### 수정

- `WelsonJS.Service`의 작업 디렉터리.

## [0.2.7.25] - 2024-07-23

### 수정

- `WelsonJS.Service`의 버전 정보.

## [0.2.7.24] - 2024-07-23

### 변경

- `WelsonJS.Service`의 기본 스크립트가 `defaultService`입니다(이전: `helloworld`).

## [0.2.7.23] - 2024-07-23

### 변경

- `WelsonJS.Toolkit` 바이너리를 업데이트했습니다.

## [0.2.7.22] - 2024-07-23

### 수정

- `initializeWindow()`와 `exit()`로 원치 않게 닫히는 문제.

## [0.2.7.21] - 2024-07-23

### 변경

- `WelsonJS.Service` 바이너리를 업데이트했습니다([#101]).

## [0.2.7.20] - 2024-07-23

### 추가

- JavaScript로 Windows 서비스를 작성하는 `WelsonJS.Service`([#101]).

## [0.2.7.19] - 2024-07-22

### 수정

- 원격 스크립트 실행(추가 수정).

## [0.2.7.18] - 2024-07-22

### 수정

- 원격 스크립트 실행.

## [0.2.7.17] - 2024-07-21

### 추가

- `app.js`의 원격 스크립트 실행.
- `lib/http`의 `Certutil` HTTP 요청 방식.

### 수정

- `lib/shell`의 `setPrefix()`와 함께 쓸 때 `lib/http`의 문제.

## [0.2.7.16] - 2024-07-20

### 수정

- JSON 데이터에서 `this.evaluate()`(문자열 포매터)([#122]).

## [0.2.7.15] - 2024-07-13

### 변경

- 연락처 링크를 업데이트했습니다.

## [0.2.7.14] - 2024-07-10

### 수정

- `lib/wmi.js`의 오타와 업데이트용 설치 프로필.

## [0.2.7.13] - 2024-07-10

### 추가

- `lib/shell`의 `.setPrefix()`.
- `lib/http`의 BITS(bitsadmin) 지원([#119]).
- Caterpillar Proxy를 통한 Nmap 지원.

### 수정

- 잘못된 파일 경로.

## [0.2.7.13-rc1] - 2024-07-01

사전 릴리스입니다.

### 추가

- JSON-RPC 2.0 지원.
- Caterpillar Proxy를 통한 MySQL 쿼리.

### 변경

- `lib/xml`을 `lib/pipe-ipc`가 관리합니다.

## [0.2.7.12] - 2024-05-28

### 추가

- 네이티브 구성 요소의 `Bitmap` 인터페이스.

### 수정

- `lib/http`, `lib/file`, `lib/pipe-ipc`에 대한 2024-04-05 피드백([#109]).
- User-Agent 헤더가 바뀌지 않는 문제([#111]).
- `lib/http`에서 압축된 응답 읽기, `lib/adb.js`, `setup.iss`.

## [0.2.7.11] - 2024-03-20

### 수정

- Summernote 문제.

## [0.2.7.10] - 2024-03-20

### 추가

- `Browser.waitUntil()`.

## [0.2.7.9] - 2024-03-19

### 변경

- `encryptor.js`와 README를 업데이트했습니다.

## [0.2.7.8] - 2024-01-27

### 변경

- `bin/README.md`를 업데이트했습니다.

## [0.2.7.7] - 2024-01-27

### 추가

- 스크립트 파일의 HIGHT(ISO/IEC 18033-3) 암호화와 복호화([#104]).

### 수정

- 명령 프롬프트에서 이스케이프되지 않은 앰퍼샌드로 인한 cURL 오류([#103]).

## [0.2.7.6] - 2024-01-05

### 변경

- 공유 메모리 접근을 개선하고([#96]), `WelsonJS.Toolkit.dll` 새 버전을 넣었습니다.

## [0.2.7.5] - 2023-12-29

### 추가

- ES6 제너레이터 함수 트랜스파일([#75]).
- LZ77(MsCompress) 구현.
- 툴킷의 공유 메모리 접근([#96]).

## [0.2.7.5-PRE] - 2023-12-22

사전 릴리스입니다.

### 추가

- 툴킷의 공유 메모리 접근([#96]).
- LZ77(MsCompress) 구현.

### 변경

- `lib/msoffice`를 업데이트했습니다([#93]).

## [0.2.7.4] - 2023-11-28

### 변경

- `lib/msoffice`의 `excel.setValueByPosition(x, y, c)`가 `excel.getCellByPosition(x, y).setValue(c)`로 바뀌었습니다.

## [0.2.7.3] - 2023-11-27

### 추가

- `lib/msoffice`의 Microsoft Office(Excel) 통합([#93]).

## [0.2.7.2] - 2023-11-22

### 추가

- 웹 로더의 WYSIWYG HTML 편집기([#92]).
- GUI 라우터.

### 변경

- 테스트 파일을 `testloader.js`로 합쳤습니다.

## [0.2.7.1] - 2023-10-26

### 수정

- 깨진 GUI 예제([#86]).

## [0.2.7] - 2023-09-26

### 변경

- PIPE IPC로 다중 처리의 동시성을 개선하고([#84]), 셸 인터페이스가 이를 씁니다.

### 수정

- ScriptControl 모드에서 일부 환경 변수를 참조할 수 없는 문제([#79]).

## [0.2.6.1] - 2023-09-11

### 변경

- 라이선스를 GPLv2에서 GPLv3로 바꿨습니다.

### 수정

- 오타.

## [0.2.6] - 2023-09-07

### 추가

- gRPC 지원([#71]).
- CryptoJS 지원([#72]).
- ReasonML/ReScript 지원([#77]).

## [0.2.5.5] - 2023-08-02

### 추가

- ReasonML/ReScript 지원([#77]).
- CryptoJS 지원([#72]).

## [0.2.5.4] - 2023-02-01

### 수정

- `lib/std.js`에서 `StdEventableObject`/`STD.EventableObject`를 `StdEventTarget`/`STD.EventTarget`으로 바꿨습니다.

## [0.2.5.3] - 2022-12-22

### 추가

- TypeScript 지원([#66]).

## [0.2.5.2] - 2022-12-22

### 추가

- TypeScript 지원 첫 부분.

## [0.2.5.1] - 2022-11-29

### 추가

- CoffeeScript([#65])와 LiveScript 지원.
- PIPE 기반 IPC(`lib/pipe-ipc`).
- 추가 라이브러리 `lib/extramath`와 `lib/fakeworker`.
- `lib/security`의 `OpenThreatSettings()`(Windows 보안 센터 열기).
- `WelsonJS.Toolkit`의 가상 키 F1~F12.

### 변경

- 악용 및 보안 문제 신고 연락처를 업데이트했습니다.

## [0.2.5] - 2022-11-29

### 추가

- CoffeeScript 지원.

### 수정

- 창을 열 때의 충돌, `lib/std.js`의 `StdEventTarget`.

## [0.2.4p3] - 2022-08-29

### 수정

- `lib/chrome`과 `lib/http`에 `HTTP.create()`가 없는 문제([#58]).
- 콘솔 모드에서 `AsyncFunction`([#52]).

## [0.2.4p2] - 2022-05-31

### 추가

- `lib/http`의 웹 프록시 디버깅 도구 지원(`.attachDebugger()`): Fiddler, mitmproxy, Burp Suite, OWASP ZAP([#43], [#51]).
- Punycode(IDNA) 지원.

## [0.2.4] - 2022-05-04

### 추가

- mitmproxy 지원([#43])과 Fiddler로 트래픽 캡처([#51]).
- `AsyncFunction` 카운터([#50]).

### 수정

- "이 스크립트 실행을 중지하시겠습니까?" 메시지([#47]).

## [0.2.3] - 2022-04-20

### 추가

- `lib/http`의 HTTP/cURL 모드에 `.isFollowRedirect(boolean)`와 `.setSaveTo(string)`.
- `lib/wmi`의 `.fetchAll2()`([#30]).
- `lib/std`의 `AsyncFunction` 클래스.
- 파일 로깅을 위한 앱의 `_echoCallback(f)`([#33]).
- YAML 지원([#35]).

### 변경

- 라이선스를 MS-PL에서 MS-RL로 바꿨습니다.
- `lib/chrome`의 창 좌표 계산.

### 수정

- `lib/std`의 `sleep()`이 정확하지 않은 문제([#34]).
- `lib/shell`의 정규식.

## [0.2.2] - 2022-01-19

### 추가

- `lib/python3`의 임베디드 Python 통합([#29]).

## [0.2.1] - 2021-09-21

### 추가

- `bootstrap.bat`.
- `lib/toolkit`의 사용자 프롬프트(`alert`, `confirm`, `prompt`)([#21]).
- `lib/toolkit`의 C#/VB.NET 네이티브 구성 요소 지원([#18]).
- WebSocket 지원([#17]).
- core-js를 WSH로 이식([#16]).
- GTK Glade GUI XML 지원([#12]).
- `lib/system`의 Squel.js(WSH에서 WMI SQL)([#10]).

### 수정

- HTA가 연결되어 있지 않을 때의 실행([#15]).
- ES5-shim 4.5.15와 ES6-shim 0.35.x의 충돌([#14]).
- 콘솔 모드의 `JSON` 모듈([#8]).
- WSH에서 core-js의 `Object.create(null)` 충돌(상위 프로젝트 수정).

[Unreleased]: https://github.com/gnh1201/welsonjs/compare/0.2.7.63p1...HEAD
[0.2.7.63p1]: https://github.com/gnh1201/welsonjs/compare/0.2.7.63...0.2.7.63p1
[0.2.7.63]: https://github.com/gnh1201/welsonjs/compare/0.2.7.62...0.2.7.63
[0.2.7.62]: https://github.com/gnh1201/welsonjs/compare/0.2.7.62-rc1...0.2.7.62
[0.2.7.62-rc1]: https://github.com/gnh1201/welsonjs/compare/0.2.7.61...0.2.7.62-rc1
[0.2.7.61]: https://github.com/gnh1201/welsonjs/compare/0.2.7.60...0.2.7.61
[0.2.7.60]: https://github.com/gnh1201/welsonjs/compare/0.2.7.57...0.2.7.60
[0.2.7.57]: https://github.com/gnh1201/welsonjs/compare/0.2.7.56...0.2.7.57
[0.2.7.56]: https://github.com/gnh1201/welsonjs/compare/0.2.7.55...0.2.7.56
[0.2.7.55]: https://github.com/gnh1201/welsonjs/compare/0.2.7.54...0.2.7.55
[0.2.7.54]: https://github.com/gnh1201/welsonjs/compare/0.2.7.53...0.2.7.54
[0.2.7.53]: https://github.com/gnh1201/welsonjs/compare/0.2.7.52...0.2.7.53
[0.2.7.52]: https://github.com/gnh1201/welsonjs/compare/0.2.7.51...0.2.7.52
[0.2.7.51]: https://github.com/gnh1201/welsonjs/compare/0.2.7.50...0.2.7.51
[0.2.7.50]: https://github.com/gnh1201/welsonjs/compare/0.2.7.49...0.2.7.50
[0.2.7.49]: https://github.com/gnh1201/welsonjs/compare/0.2.7.48...0.2.7.49
[0.2.7.48]: https://github.com/gnh1201/welsonjs/compare/0.2.7.47...0.2.7.48
[0.2.7.47]: https://github.com/gnh1201/welsonjs/compare/0.2.7.46...0.2.7.47
[0.2.7.46]: https://github.com/gnh1201/welsonjs/compare/0.2.7.45...0.2.7.46
[0.2.7.45]: https://github.com/gnh1201/welsonjs/compare/0.2.7.44...0.2.7.45
[0.2.7.44]: https://github.com/gnh1201/welsonjs/compare/0.2.7.43...0.2.7.44
[0.2.7.43]: https://github.com/gnh1201/welsonjs/compare/0.2.7.42...0.2.7.43
[0.2.7.42]: https://github.com/gnh1201/welsonjs/compare/0.2.7.41...0.2.7.42
[0.2.7.41]: https://github.com/gnh1201/welsonjs/compare/0.2.7.40...0.2.7.41
[0.2.7.40]: https://github.com/gnh1201/welsonjs/compare/0.2.7.39...0.2.7.40
[0.2.7.39]: https://github.com/gnh1201/welsonjs/compare/0.2.7.38...0.2.7.39
[0.2.7.38]: https://github.com/gnh1201/welsonjs/compare/0.2.7.37...0.2.7.38
[0.2.7.37]: https://github.com/gnh1201/welsonjs/compare/0.2.7.36...0.2.7.37
[0.2.7.36]: https://github.com/gnh1201/welsonjs/compare/0.7.34...0.2.7.36
[0.7.34]: https://github.com/gnh1201/welsonjs/compare/0.2.7.33...0.7.34
[0.2.7.33]: https://github.com/gnh1201/welsonjs/compare/0.2.7.32...0.2.7.33
[0.2.7.32]: https://github.com/gnh1201/welsonjs/compare/0.2.7.31...0.2.7.32
[0.2.7.31]: https://github.com/gnh1201/welsonjs/compare/0.2.7.30...0.2.7.31
[0.2.7.30]: https://github.com/gnh1201/welsonjs/compare/0.2.7.29...0.2.7.30
[0.2.7.29]: https://github.com/gnh1201/welsonjs/compare/0.2.7.28...0.2.7.29
[0.2.7.28]: https://github.com/gnh1201/welsonjs/compare/0.2.7.27...0.2.7.28
[0.2.7.27]: https://github.com/gnh1201/welsonjs/compare/0.2.7.26...0.2.7.27
[0.2.7.26]: https://github.com/gnh1201/welsonjs/compare/0.2.7.25...0.2.7.26
[0.2.7.25]: https://github.com/gnh1201/welsonjs/compare/0.2.7.24...0.2.7.25
[0.2.7.24]: https://github.com/gnh1201/welsonjs/compare/0.2.7.23...0.2.7.24
[0.2.7.23]: https://github.com/gnh1201/welsonjs/compare/0.2.7.22...0.2.7.23
[0.2.7.22]: https://github.com/gnh1201/welsonjs/compare/0.2.7.21...0.2.7.22
[0.2.7.21]: https://github.com/gnh1201/welsonjs/compare/0.2.7.20...0.2.7.21
[0.2.7.20]: https://github.com/gnh1201/welsonjs/compare/0.2.7.19...0.2.7.20
[0.2.7.19]: https://github.com/gnh1201/welsonjs/compare/0.2.7.18...0.2.7.19
[0.2.7.18]: https://github.com/gnh1201/welsonjs/compare/0.2.7.17...0.2.7.18
[0.2.7.17]: https://github.com/gnh1201/welsonjs/compare/0.2.7.16...0.2.7.17
[0.2.7.16]: https://github.com/gnh1201/welsonjs/compare/0.2.7.15...0.2.7.16
[0.2.7.15]: https://github.com/gnh1201/welsonjs/compare/0.2.7.14...0.2.7.15
[0.2.7.14]: https://github.com/gnh1201/welsonjs/compare/0.2.7.13...0.2.7.14
[0.2.7.13]: https://github.com/gnh1201/welsonjs/compare/0.2.7.13-rc1...0.2.7.13
[0.2.7.13-rc1]: https://github.com/gnh1201/welsonjs/compare/0.2.7.12...0.2.7.13-rc1
[0.2.7.12]: https://github.com/gnh1201/welsonjs/compare/0.2.7.11...0.2.7.12
[0.2.7.11]: https://github.com/gnh1201/welsonjs/compare/0.2.7.10...0.2.7.11
[0.2.7.10]: https://github.com/gnh1201/welsonjs/compare/0.2.7.9...0.2.7.10
[0.2.7.9]: https://github.com/gnh1201/welsonjs/compare/0.2.7.8...0.2.7.9
[0.2.7.8]: https://github.com/gnh1201/welsonjs/compare/0.2.7.7...0.2.7.8
[0.2.7.7]: https://github.com/gnh1201/welsonjs/compare/0.2.7.6...0.2.7.7
[0.2.7.6]: https://github.com/gnh1201/welsonjs/compare/0.2.7.5...0.2.7.6
[0.2.7.5]: https://github.com/gnh1201/welsonjs/compare/0.2.7.5-PRE...0.2.7.5
[0.2.7.5-PRE]: https://github.com/gnh1201/welsonjs/compare/0.2.7.4...0.2.7.5-PRE
[0.2.7.4]: https://github.com/gnh1201/welsonjs/compare/0.2.7.3...0.2.7.4
[0.2.7.3]: https://github.com/gnh1201/welsonjs/compare/0.2.7.2...0.2.7.3
[0.2.7.2]: https://github.com/gnh1201/welsonjs/compare/0.2.7.1...0.2.7.2
[0.2.7.1]: https://github.com/gnh1201/welsonjs/compare/0.2.7...0.2.7.1
[0.2.7]: https://github.com/gnh1201/welsonjs/compare/0.2.6.1...0.2.7
[0.2.6.1]: https://github.com/gnh1201/welsonjs/compare/0.2.6...0.2.6.1
[0.2.6]: https://github.com/gnh1201/welsonjs/compare/0.2.5.5...0.2.6
[0.2.5.5]: https://github.com/gnh1201/welsonjs/compare/0.2.5.4...0.2.5.5
[0.2.5.4]: https://github.com/gnh1201/welsonjs/compare/0.2.5.3...0.2.5.4
[0.2.5.3]: https://github.com/gnh1201/welsonjs/compare/0.2.5.2...0.2.5.3
[0.2.5.2]: https://github.com/gnh1201/welsonjs/compare/0.2.5.1...0.2.5.2
[0.2.5.1]: https://github.com/gnh1201/welsonjs/compare/0.2.5...0.2.5.1
[0.2.5]: https://github.com/gnh1201/welsonjs/compare/0.2.4p3...0.2.5
[0.2.4p3]: https://github.com/gnh1201/welsonjs/compare/0.2.4p2...0.2.4p3
[0.2.4p2]: https://github.com/gnh1201/welsonjs/compare/0.2.4...0.2.4p2
[0.2.4]: https://github.com/gnh1201/welsonjs/compare/0.2.3...0.2.4
[0.2.3]: https://github.com/gnh1201/welsonjs/compare/0.2.2...0.2.3
[0.2.2]: https://github.com/gnh1201/welsonjs/compare/0.2.1...0.2.2
[0.2.1]: https://github.com/gnh1201/welsonjs/releases/tag/0.2.1

[#8]: https://github.com/gnh1201/welsonjs/issues/8
[#10]: https://github.com/gnh1201/welsonjs/issues/10
[#12]: https://github.com/gnh1201/welsonjs/issues/12
[#14]: https://github.com/gnh1201/welsonjs/issues/14
[#15]: https://github.com/gnh1201/welsonjs/issues/15
[#16]: https://github.com/gnh1201/welsonjs/issues/16
[#17]: https://github.com/gnh1201/welsonjs/issues/17
[#18]: https://github.com/gnh1201/welsonjs/issues/18
[#21]: https://github.com/gnh1201/welsonjs/issues/21
[#29]: https://github.com/gnh1201/welsonjs/issues/29
[#30]: https://github.com/gnh1201/welsonjs/issues/30
[#33]: https://github.com/gnh1201/welsonjs/issues/33
[#34]: https://github.com/gnh1201/welsonjs/issues/34
[#35]: https://github.com/gnh1201/welsonjs/issues/35
[#40]: https://github.com/gnh1201/welsonjs/issues/40
[#43]: https://github.com/gnh1201/welsonjs/issues/43
[#47]: https://github.com/gnh1201/welsonjs/issues/47
[#50]: https://github.com/gnh1201/welsonjs/issues/50
[#51]: https://github.com/gnh1201/welsonjs/issues/51
[#52]: https://github.com/gnh1201/welsonjs/issues/52
[#58]: https://github.com/gnh1201/welsonjs/issues/58
[#65]: https://github.com/gnh1201/welsonjs/issues/65
[#66]: https://github.com/gnh1201/welsonjs/issues/66
[#71]: https://github.com/gnh1201/welsonjs/issues/71
[#72]: https://github.com/gnh1201/welsonjs/issues/72
[#75]: https://github.com/gnh1201/welsonjs/issues/75
[#77]: https://github.com/gnh1201/welsonjs/issues/77
[#79]: https://github.com/gnh1201/welsonjs/issues/79
[#84]: https://github.com/gnh1201/welsonjs/issues/84
[#86]: https://github.com/gnh1201/welsonjs/issues/86
[#92]: https://github.com/gnh1201/welsonjs/issues/92
[#93]: https://github.com/gnh1201/welsonjs/issues/93
[#96]: https://github.com/gnh1201/welsonjs/issues/96
[#101]: https://github.com/gnh1201/welsonjs/issues/101
[#103]: https://github.com/gnh1201/welsonjs/issues/103
[#104]: https://github.com/gnh1201/welsonjs/issues/104
[#109]: https://github.com/gnh1201/welsonjs/issues/109
[#111]: https://github.com/gnh1201/welsonjs/issues/111
[#119]: https://github.com/gnh1201/welsonjs/issues/119
[#122]: https://github.com/gnh1201/welsonjs/issues/122
[#124]: https://github.com/gnh1201/welsonjs/issues/124
[#126]: https://github.com/gnh1201/welsonjs/issues/126
[#130]: https://github.com/gnh1201/welsonjs/issues/130
[#131]: https://github.com/gnh1201/welsonjs/issues/131
[#132]: https://github.com/gnh1201/welsonjs/issues/132
[#133]: https://github.com/gnh1201/welsonjs/issues/133
[#135]: https://github.com/gnh1201/welsonjs/issues/135
[#137]: https://github.com/gnh1201/welsonjs/issues/137
[#139]: https://github.com/gnh1201/welsonjs/pull/139
[#143]: https://github.com/gnh1201/welsonjs/issues/143
[#144]: https://github.com/gnh1201/welsonjs/issues/144
[#145]: https://github.com/gnh1201/welsonjs/issues/145
[#154]: https://github.com/gnh1201/welsonjs/issues/154
[#157]: https://github.com/gnh1201/welsonjs/issues/157
[#183]: https://github.com/gnh1201/welsonjs/issues/183
[#201]: https://github.com/gnh1201/welsonjs/issues/201
[#220]: https://github.com/gnh1201/welsonjs/issues/220
[#233]: https://github.com/gnh1201/welsonjs/issues/233
[#246]: https://github.com/gnh1201/welsonjs/issues/246
[#251]: https://github.com/gnh1201/welsonjs/issues/251
[#254]: https://github.com/gnh1201/welsonjs/issues/254
[#259]: https://github.com/gnh1201/welsonjs/issues/259
[#271]: https://github.com/gnh1201/welsonjs/issues/271
[#274]: https://github.com/gnh1201/welsonjs/issues/274
[#277]: https://github.com/gnh1201/welsonjs/issues/277
[#283]: https://github.com/gnh1201/welsonjs/issues/283
[#293]: https://github.com/gnh1201/welsonjs/issues/293
[#295]: https://github.com/gnh1201/welsonjs/issues/295
[#353]: https://github.com/gnh1201/welsonjs/pull/353
[#368]: https://github.com/gnh1201/welsonjs/issues/368
[#374]: https://github.com/gnh1201/welsonjs/issues/374
[#376]: https://github.com/gnh1201/welsonjs/issues/376
[#397]: https://github.com/gnh1201/welsonjs/issues/397
[#399]: https://github.com/gnh1201/welsonjs/issues/399
[#404]: https://github.com/gnh1201/welsonjs/issues/404
[#411]: https://github.com/gnh1201/welsonjs/issues/411
[#412]: https://github.com/gnh1201/welsonjs/issues/412
[#420]: https://github.com/gnh1201/welsonjs/issues/420
[#424]: https://github.com/gnh1201/welsonjs/issues/424
[#427]: https://github.com/gnh1201/welsonjs/issues/427
[#429]: https://github.com/gnh1201/welsonjs/issues/429
[#434]: https://github.com/gnh1201/welsonjs/issues/434
[#440]: https://github.com/gnh1201/welsonjs/issues/440
[#449]: https://github.com/gnh1201/welsonjs/issues/449
[#474]: https://github.com/gnh1201/welsonjs/issues/474
[#477]: https://github.com/gnh1201/welsonjs/issues/477
[#486]: https://github.com/gnh1201/welsonjs/issues/486
[#510]: https://github.com/gnh1201/welsonjs/issues/510
[#519]: https://github.com/gnh1201/welsonjs/issues/519
[#523]: https://github.com/gnh1201/welsonjs/issues/523
[#542]: https://github.com/gnh1201/welsonjs/issues/542
[#543]: https://github.com/gnh1201/welsonjs/issues/543
