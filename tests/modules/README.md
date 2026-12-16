# Tests for lib/ modules

Each `<name>-tests.js` tests `lib/<name>.js`. The tests are ES3 and use only stand-ins written in the test file, so they run on Node.js and on the WSH JScript engine (`cscript`), on Windows or under Wine.

| File | What it checks |
|---|---|
| `genisys-mcp-tests.js` | `lib/genisys-mcp.js`, the Android tools of `mcploader.js`: nothing is listed without `data/genisys.json` and a gateway, only the tools in `mcpTools` are listed and run, the Cloudflare Access service token's client id comes from `accessClientId` and its secret from the credential store, and the secret never appears in messages, each tool sends the right method and parameters (string queries, location, sensors, network, notifications, reading recent notifications, replying to and dismissing them, calendar, call log, files and downloads, alarms and timers, ringer and Do Not Disturb, toasts, speech, SMS, web addresses and fetch, clipboard, apps, contacts, volume, sending SMS, dial, torch and settings included), `android_send_sms` says it reaches people and may cost money, `android_reply_notification` says it reaches whoever sent the message, `android_dial` says it never places the call, failed jobs become error results with their reason, the device is chosen only when `deviceId` is left out and one is enrolled, the config file is read again on each call (a broken one is reported, never cached), the secret's line break is trimmed, calls are held to `callTimeoutMs`, and no tool enrolls or revokes. |
| `genisys-tests.js` | `lib/genisys.js` against a stand-in gateway with a fake clock: https-only addresses, job envelopes and `params._meta` (epoch-ms times, lifetime cap, correlation and idempotency keys), the method allowlist (location, sensors, network, notifications, reading recent notifications, replying with its `RATE_LIMITED`, dismissing, calendar, call log, files and downloads with their longer job lifetime, alarms, timers, foreground app, ringer and Do Not Disturb, system settings, toasts, speech, SMS, web addresses and fetch, clipboard, status, apps, vibration, screen, contacts, media and volume, sending SMS with its `RATE_LIMITED`, dial, torch and settings included, and `PERMISSION_DENIED` when the phone has not allowed them), polling with backoff, failed and refused jobs, `\u` escapes for non-ASCII text, timeouts (a deadline that starts before sending and caps every request) and the cancel that follows them, lost submit answers that carry the job's handle, malformed 2xx answers, job history (filters in the query string, checked before sending, one device's history), devices, cancel and revoke, the Cloudflare Access service token headers and Access's redirect or 403 when it refuses them, redirects and unreachable gateways, plain http only to loopback, and that the service token's secret stays out of the client objects and errors. Under `cscript` it needs `app/assets/js/json2.js`. |
| `punycode-tests.js` | `lib/punycode.js`: the sample strings of RFC 3492 section 7.1 in both directions, code points beyond the BMP, host names and e-mail addresses (`encode`/`decode`, the dots U+3002, U+FF0E and U+FF61), invalid input, and that loading the module needs no other module (no network). |
| `cookie-tests.js` | `lib/cookie.js`: `parse()` (quotes, empty values, values written with `escape()` by version 0.1) and `serialize()` (encoding, `expires` as an HTTP date, `max-age`, path, domain, SameSite, secure, refused `;` in attributes), and the cookie object on a page stand-in that applies each write like a browser: `set`/`add`, `get`, `has`, `keys`, `getAll`, `remove`, `clear`, the default options and what happens without a document. |
| `task-tests.js` | `lib/task.js`: task chains with delays, order by due time, `TASK.stop()` from a running task, results, fail tasks, cancelled tasks, `size`/`timeToNext`/`isEmpty`, and the timers (`setTimeout` with arguments, `setInterval`, `clearTimeout`/`clearInterval`, timers set from timers, `TASK.run()` until none is left), with a fake clock and once with the real clock. |
| `uri-tests.js` | `lib/uri.js`: `parseQueryString()` as `uriloader.js` uses it (arrays for repeated names, brackets as `/`, `+` as a space, empty pairs, fragments, malformed escapes), `buildQueryString()` and the round trip, `parse()`/`format()` (userinfo, IPv6 hosts, ports, empty authority as in `welsonjs:///`, absent and empty parts, relative references), and `resolve()` with every example of RFC 3986 section 5.4. |
| `welsonremote-tests.js` | `lib/welsonremote.js`: the requests sent to the WelsonRemote host's local control API through a stand-in for `lib/http` (MSXML engine, GET/POST only, bearer token, JSON bodies), the token file under `%LOCALAPPDATA%`, error answers as exceptions with `getLastError()`, and `waitForRequest()` polling and timeout. |

## Run

```bash
tests/modules/run-tests.sh                  # every module, Node.js
tests/modules/run-tests.sh --wine           # also the JScript engine of Wine
tests/modules/run-tests.sh --wine punycode  # one module
```

On Windows: `cscript //nologo tests\modules\punycode-tests.js`.

Wine's `cscript` does not print an uncaught error; the script then reports that no summary line came.

With the `acorn` package installed (for example through `NODE_PATH`), the script also checks that the module and its test parse as ES3.
