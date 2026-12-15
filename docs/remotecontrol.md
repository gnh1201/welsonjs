# Remote control (lib/remotecontrol.js)

A remote desktop host in the manner of TeamViewer, built from WelsonJS parts: this computer shares its screen and takes mouse and keyboard input from a viewer that runs in any modern browser.

```text
 Host computer (cscript)                                   Viewer (any browser)
 ┌──────────────────────────────────────────┐   HTTP      ┌─────────────────────────────┐
 │ examples/remotecontrol.js                │◄───────────►│ app/remotecontrol/index.html│
 │  lib/remotecontrol.js  (auth, session)   │ GET  frame  │  canvas, keyboard, mouse,   │
 │  lib/httpserver.js     (MSWinsock)       │ POST input  │  clipboard, key combos      │
 │        │ stdin/stdout, one line each     │             └─────────────────────────────┘
 │  app/assets/ps1/remotecontrol-agent.ps1  │
 │   GDI+ capture → JPEG, SendInput,        │
 │   clipboard, crypto random               │
 └──────────────────────────────────────────┘
```

## Running it

```text
cscript app.js examples/remotecontrol                    REM this machine only, port 8765
cscript app.js examples/remotecontrol 8765 0.0.0.0       REM all interfaces (LAN)
cscript app.js examples/remotecontrol 8765 0.0.0.0 --view-only
```

The console prints the URL(s) and a random password. Open the URL in a browser, enter the password, and accept the Yes/No dialog that appears on the host. Options: `--view-only`, `--no-confirm` (unattended access, no dialog), `--no-clipboard`, `--password=...` (at least 8 characters), `--verbose`. Stop it with Ctrl+C.

From a script:

```js
var RC = require("lib/remotecontrol");
RC.create({ port: 8765, host: "0.0.0.0", viewOnly: false }).start();   // blocks
```

Options and defaults are in `RC.DEFAULTS` (port, host, password, confirm, confirmTimeout, viewOnly, allowClipboard, sessionTimeout, quality, scale, maxLoginFailures, lockoutTime, agentPath, wwwRoot, verbose).

## Requirements

- Everything `lib/httpserver.js` needs: the MSWinsock control (MSWINSCK.OCX) and WelsonJS.ManagedObject, registered.
- Windows PowerShell 5.1 (`powershell.exe`). The agent is started with `-ExecutionPolicy Bypass` for its own process only.
- A signed-in desktop session. The host shares the whole virtual screen (all monitors).

## Viewer

- Frames are pulled one at a time; an unchanged screen answers `204` and costs nothing. Quality (10–95) and scale (25–100 %) are set in the toolbar.
- Keys are sent as Windows virtual-key codes from the physical key (`KeyboardEvent.code`), so the host's own keyboard layout and IME apply; Hangul and Hanja keys are in **Send keys...**. **Type text** types any Unicode text directly.
- **Full screen** in a Chromium browser also captures the Win key and Alt+Tab (Keyboard Lock API).
- **Get / Send clipboard** move text between the clipboards (the browser's clipboard API needs HTTPS or localhost; elsewhere a prompt box is used).
- Held keys and buttons are released on the host when the viewer window loses focus.

## HTTP API

All `/api` calls except `hello` and `login` need the header `X-RC-Token` from the login answer, from the same IP address.

| Call | Body / query | Answer |
| --- | --- | --- |
| `GET /api/hello` | | `{name, version, loggedIn}` |
| `POST /api/login` | `{"password": "..."}` | `{token, screen:{left,top,width,height}, viewOnly, clipboard, quality, scale}`; 403 wrong or denied, 429 locked out |
| `POST /api/logout` | | 204 |
| `GET /api/frame` | `q` quality, `s` scale, `f=1` send even if unchanged | `text/plain` `"<w> <h> <base64 JPEG>"`, or 204 unchanged |
| `POST /api/input` | JSON array (at most 500): `{t:"m",x,y}` (0–65535 across the screen), `{t:"b",b:"l"\|"r"\|"m",d:1\|0}`, `{t:"w",d}` / `{t:"h",d}` wheel, `{t:"k",vk,d:1\|0,e:1\|0}`, `{t:"x",s:"<base64 UTF-8>"}` | 204 |
| `GET /api/clipboard` | | Base64 UTF-8 text |
| `POST /api/clipboard` | Base64 UTF-8 text | 204 |

## Security

Read this before binding to anything but 127.0.0.1.

- Whoever logs in has full control of the signed-in user's desktop.
- **The transport is plain HTTP**: password, screen and keystrokes are not encrypted. Use it on a trusted network, or keep the default `127.0.0.1` and reach it through an encrypted tunnel (SSH port forwarding `ssh -L 8765:127.0.0.1:8765 host`, Cloudflare Tunnel, a VPN).
- The password is random (RNGCryptoServiceProvider, 9 characters) unless given, and shown only on the host console. Five wrong passwords from one address lock it out for five minutes.
- By default the host user must accept every login (`confirm: true`); no answer in 30 s denies it. `--no-confirm` turns that off for unattended machines: use it only with a strong password and an encrypted tunnel.
- One session at a time; the token is bound to the viewer's IP address and expires after 10 minutes without requests. A new accepted login ends the previous session.
- The agent runs as the signed-in user: it cannot see or control the secure desktop (UAC prompts, Ctrl+Alt+Del) or the lock screen, nor elevated windows unless the host runs elevated.
- Allow the port in Windows Firewall only if other machines need it.

## Limits and next steps

- Speed: whole-screen JPEG frames over HTTP polling, typically a few frames per second on a LAN. Dirty-rectangle tiles, a WebSocket channel (WelsonJS.Launcher) or a managed capture helper would raise it.
- No NAT traversal: TeamViewer-style IDs need a relay server both sides connect out to. A tunnel is the current answer.
- No file transfer, audio or multi-monitor selection yet.
- Not verified on real Windows yet (written against `lib/httpserver.js`, which is itself marked as needing a first run on real Winsock).
