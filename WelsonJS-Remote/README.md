# WelsonJS Remote

브라우저로 Windows PC를 원격 제어하는 도구입니다. 제어당하는 PC에는 **직접 만든 exe를 설치하지 않습니다.** Windows에 기본으로 들어 있는 구성요소(cscript, JScript, MSXML, PowerShell 5.1)만 사용합니다.

```
[호스트 PC: Windows]                [중계 서버: Node.js]            [뷰어: 브라우저]
host.wsf (JScript/ES3)  --HTTP-->   relay/server.js        <--HTTP--  viewer/index.html
  └─ agent.ps1 (PowerShell)          - 세션/키 인증                     - JPEG 롱폴링 수신
     - 화면 캡처 (JPEG)               - 최신 프레임 보관                  - 마우스/휠/키보드 전송
     - 마우스/키보드 입력 주입          - 입력 큐 중계
```

## 디렉터리 구조

```
welsonjs-remote/
├─ README.md
├─ relay/
│  ├─ package.json
│  └─ server.js        중계 서버 (Node.js 18+, npm 의존성 없음), 뷰어 정적 파일도 서빙
├─ viewer/
│  ├─ index.html
│  ├─ style.css
│  └─ viewer.js        브라우저 뷰어
└─ host/
   ├─ host.wsf         실행 진입점 (config.js + host.js 로드)
   ├─ config.js        호스트 설정 (ES3)
   ├─ host.js          메인 루프 (JScript / ES3)
   └─ agent.ps1        화면 캡처, 입력 주입 (PowerShell 5.1)
```

## 실행 방법

### 1. 중계 서버

```bash
cd relay
node server.js
# 포트 변경: PORT=9000 node server.js
# 새 세션 등록을 제한하려면: RC_REGISTER_TOKEN=임의의긴문자열 node server.js
```

### 2. 호스트 (제어당하는 Windows PC)

1. `host/config.js`를 수정합니다.
   - `serverUrl`: 중계 서버 주소
   - `sessionId`: 세션 ID
   - `sessionKey`: 8자 이상 ASCII, 기본값 그대로면 실행되지 않음
   - 서버에 `RC_REGISTER_TOKEN`을 설정했다면 `registerToken`도 같은 값으로 맞춥니다.
2. 실행합니다.
   ```
   cscript //nologo host\host.wsf
   ```
   `host.wsf`를 더블클릭하면 wscript로 실행되는데, 이때 자동으로 cscript로 다시 실행됩니다.
3. 종료는 콘솔 창에서 `Ctrl+C`를 누릅니다. stdin이 닫히면 agent.ps1도 함께 종료됩니다.

### 3. 뷰어

브라우저에서 `http://<중계서버>:8080/`에 접속한 뒤 세션 ID와 키를 입력합니다.

## 통신 프로토콜

| 방향 | 엔드포인트 | 내용 |
|---|---|---|
| 호스트 → 서버 | `POST /api/host/frame?sid=` | 본문: `FRAME sw sh iw ih <base64 JPEG>`. 응답: 대기 중인 입력 명령(줄 단위) |
| 호스트 → 서버 | `GET /api/host/poll?sid=` | 응답: 대기 중인 입력 명령(줄 단위) |
| 뷰어 → 서버 | `GET /api/viewer/frame?sid=&after=seq` | 새 프레임이면 `image/jpeg`, 없으면 최대 10초 대기 후 204 |
| 뷰어 → 서버 | `POST /api/viewer/input?sid=` | `{"events":[{t:"m"|"d"|"u"|"w"|"kd"|"ku", ...}]}` |
| 뷰어 → 서버 | `GET /api/viewer/status?sid=` | 호스트 온라인 여부, 해상도 |

- 인증은 모든 요청에 `X-RC-Key` 헤더로 합니다.
- 세션은 처음 접속한 호스트의 키로 고정됩니다.
- 같은 IP에서 인증이 10회 실패하면 10분 동안 차단됩니다.

호스트가 받는 입력 명령은 아래 형식만 허용합니다. 서버에서 한 번, host.js에서 정규식으로 한 번, 총 두 번 검증합니다.

```
M x y            마우스 이동 (x, y: 0~1 정규화 좌표)
D|U L|R|M x y    버튼 누름/뗌
W delta x y      휠 (120 = 한 칸, 양수 = 위)
KD|KU vk         가상키 누름/뗌 (1~254)
```

## 보안

- **HTTP는 평문입니다.** 세션 키와 화면이 그대로 노출되므로, 인터넷에 둘 때는 nginx나 Caddy 같은 리버스 프록시로 HTTPS를 적용하고 `serverUrl`을 `https://`로 설정하세요.
  - ServerXMLHTTP는 WinHTTP를 사용합니다. Windows 7/8.x는 TLS 1.2를 쓰려면 별도 설정이나 업데이트가 필요할 수 있습니다.
- 호스트는 콘솔 창에 실행 중임을 표시합니다. 원격 제어 도구이므로 반드시 PC 소유자가 동의한 상태에서만 사용하세요.

## 알려진 제약

**확인된 사실 (Windows / 브라우저 동작)**
- UIPI 때문에 관리자 권한으로 실행된 창에는 입력이 들어가지 않습니다. 필요하면 호스트를 관리자 권한 cscript로 실행하세요.
- UAC 확인 창, 잠금 화면, Ctrl+Alt+Del 같은 보안 데스크톱은 캡처도 입력도 할 수 없습니다. 이 경우 캡처 오류가 로그에 나오고, 해제되면 자동으로 다시 시작됩니다.
- `keybd_event`로는 Ctrl+Alt+Del(SAS)을 보낼 수 없습니다.
- Ctrl+W, Ctrl+T처럼 브라우저가 먼저 가로채는 단축키는 원격으로 전달되지 않습니다.
  - Chromium 계열에서 **전체화면** 버튼을 쓰면 Keyboard Lock API로 일부 키를 전달할 수 있습니다.
  - 툴바의 "키 조합 보내기"도 사용할 수 있습니다.
- `CopyFromScreen`은 마우스 커서를 포함하지 않으므로, 커서 위치에 기본 화살표를 그려 넣습니다. 실제 커서 모양(I빔 등)은 반영되지 않습니다.
- 회사 보안 정책이나 백신이 `powershell.exe -ExecutionPolicy Bypass` 실행을 막을 수 있습니다.

**추정 (실측 필요)**
- 프레임은 JPEG를 폴링으로 보내므로 초당 수 프레임, 입력 지연은 수십~수백 ms 수준으로 예상됩니다. 실제 값은 네트워크, 해상도, `maxWidth`, `jpegQuality`에 따라 달라집니다.

## 검증 범위

- 검증함 (Linux 환경)
  - `relay/server.js`, `viewer/viewer.js` 문법 검사
  - `host/*.js` ES3 파싱(acorn `ecmaVersion: 3`)
  - host 파일 ASCII 전용 여부
  - 시뮬레이션한 호스트로 중계 서버 전 기능 테스트: 인증, 프레임 전달, 롱폴링 즉시 응답과 10초 후 204, 입력 변환과 이동 병합, 경로 탐색 차단, 무차별 대입 차단
- 검증 안 됨: **실제 Windows에서 `host.wsf` + `agent.ps1` 실행, 브라우저 UI 조작.** 처음 실행할 때 로그를 확인하세요.
