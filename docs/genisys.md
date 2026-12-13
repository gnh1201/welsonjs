# WelsonJS Genisys client (`lib/genisys.js`)

[WelsonJS Genisys](https://github.com/gnh1201/welsonjs-genisys) is the Android
side of #97: an app with an `AccessibilityService` and a ChakraCore runtime
that reads and operates other apps through the Android accessibility API
only. There is no screenshot, OCR or coordinate fallback; a screen that
exposes no accessibility information is reported as unsupported.

`lib/genisys.js` lets WelsonJS scripts send it jobs. WelsonJS never talks to
the phone directly:

```
WelsonJS (lib/genisys.js) ──https, admin token──▶ Genisys gateway (Cloudflare Worker)
                                                      │  Cloudflare Queue, one inbox per device
                                                      ▼
                         phone ◀──https, device token── leases jobs, posts results
```

* The gateway holds the Cloudflare credentials. The phone holds only its own
  device token, which can be revoked at any time.
* There is no MCP server, shell, code download or reflection on the phone.
  The phone runs only the twelve methods below, each checked against a schema.
* Jobs are JSON-RPC 2.0 with metadata in `params._meta` (protocol
  `welsonjs-genisys/1`). The full protocol is in the Genisys repository:
  `docs/protocol.md` and `docs/gateway.md`.

## Setting up

1. Deploy the gateway from the Genisys repository (`gateway/`, see its
   `docs/gateway.md`) and set its admin token, 32 characters or more.
2. Install the app on the phone, open it, read the disclosure and turn on the
   accessibility service yourself in the Android settings.
3. In WelsonJS, create an enrollment code and type it into the app with the
   gateway's https address:

```js
var Genisys = require("lib/genisys");
var gw = Genisys.connect("https://genisys.example.com", ADMIN_TOKEN);
var enrollment = gw.createEnrollment({ label: "test phone", ttlSeconds: 600 });
console.log(enrollment.code);        // for example 7KQ2-M9XD-4HTB, works once
```

Keep the admin token out of scripts and logs, for example in the credentials
store (`lib/credentials.js`). The module never writes it anywhere, holds it
only in a closure and sends it only over https with redirects off.

## Using a phone

```js
var phone = gw.device(gw.listDevices()[0].deviceId);

phone.ping();                                  // { agentVersion, protocol, serviceEnabled }
phone.getCurrentWindow();                      // { packageName, className, title, windowId }
phone.getUiTree({ maxDepth: 10 });             // { root, nodeCount, truncated, accessible, window }
phone.findNodes({ className: "Button" });      // [ node, ... ]
phone.findNode({ id: "com.example.app:id/login" });   // the first node, or null
phone.click({ text: "Sign in" });
phone.setText({ id: "username" }, "alice");
phone.scroll({ scrollable: true }, "down");
phone.waitFor({ textContains: "welcome" }, 10000);    // on the phone, up to 30 s
phone.waitFor({ text: "Loading" }, 10000, { gone: true });
phone.back();                                  // also home(), globalAction("recents")
phone.getEvents(0, 50);                        // accessibility events, never their text
```

Each call sends one job and blocks until the phone answers, polling the
gateway (from 250 ms up to every 2 s). A job lives 60 seconds by default
(`waitFor` gets at least its wait plus 30 seconds); pass `{ ttlMs: ... }` as
the last argument for another lifetime, at most one hour. A phone that is
offline keeps its jobs waiting at the gateway until they expire.

A query is an object whose fields must all match, or a string meaning
`{ text: "..." }`: `id`, `text`, `textContains`, `desc`, `descContains`,
`hint`, `className`, `packageName`, the booleans `clickable`, `enabled`,
`checked`, `focused`, `scrollable`, `editable`, `selected`, a tree `path`
such as `"0.2.1"`, and `index` to pick among several matches.

| Function | Device method |
| --- | --- |
| `ping()` | `device.ping` |
| `getCurrentWindow()` | `ui.getCurrentWindow` |
| `getUiTree(options)` | `ui.getTree` (`maxDepth`, `maxNodes`, `includeText`, `visibleOnly`) |
| `findNodes(query, options)`, `findNode(query)` | `ui.findNodes` (`limit`, `includeText`) |
| `click`, `longClick`, `focus` (`query`) | `ui.click`, `ui.longClick`, `ui.focus` |
| `setText(query, text)` | `ui.setText` (up to 4096 characters) |
| `scroll(query, direction)` | `ui.scroll` (`forward`, `backward`, `up`, `down`, `left`, `right`) |
| `waitFor(query, timeoutMs, { gone })` | `ui.waitFor` |
| `globalAction(action)`, `back()`, `home()` | `ui.globalAction` (`back`, `home`, `recents`, `notifications`, `quickSettings`) |
| `getEvents(sinceSeq, limit)` | `ui.getEvents` |
| `call(method, params, opts)` | any of the above by name |

## Errors

A job that fails throws a `GenisysError` (`e.name === "GenisysError"`):

| Field | |
| --- | --- |
| `reason` | The stable name, for example `NODE_NOT_FOUND`, `INACCESSIBLE_SCREEN`, `SERVICE_DISABLED`, `EXPIRED`, `CANCELLED`, `UNAUTHORIZED`. |
| `code` | The JSON-RPC code (`Genisys.Reason`), or `null`. |
| `status` | The HTTP status when the gateway refused the call. |
| `data`, `response`, `jobId` | `error.data` (with `_meta`), the whole response, and the job ID. |

The client adds a few reasons of its own: `TIMEOUT` (no answer by the job's
expiry plus 10 seconds, or by `opts.timeoutMs`), `UNREACHABLE`, `REDIRECTED`
and `HTTP_<status>`. `METHOD_NOT_FOUND` is also thrown before sending when a
method is not one of the twelve.

```js
try {
    phone.click({ text: "Pay" });
} catch (e) {
    if (e.reason === "INACCESSIBLE_SCREEN") console.log("this app does not expose its screen");
    else throw e;
}
```

## Jobs without waiting

```js
var job = phone.submit("ui.click", { query: { text: "OK" } }, { idempotencyKey: "ok-1" });
phone.status(job.id);          // { status: "queued" | "running" | "done" | "unknown", ... }
phone.cancel(job.id);          // "done" (cancelled), "running" (too late) or "cancelling"
var response = gw.wait(job);   // the JSON-RPC response; does not throw on a failed job
```

`unknown` right after `submit` means that the queue has not delivered the job
to the phone's inbox yet. A job with an `idempotencyKey` that the phone has
already run returns the first result instead of running again.

## Revoking a phone

```js
gw.revokeDevice(deviceId);     // or phone.revoke()
```

The token stops working at once and the phone's waiting jobs are answered
with `UNAUTHORIZED`. The phone stops, forgets its token and shows that it was
revoked. The user can also press **Disconnect** in the app.

## Tests

`tests/modules/genisys-tests.js` runs the module against a stand-in gateway:
job envelopes and `_meta`, the method allowlist, polling, failures, refused
jobs, timeouts, enrollment and revocation, and that the token stays out of
objects and errors.

```bash
tests/modules/run-tests.sh genisys
```
