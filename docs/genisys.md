# WelsonJS Genisys client (`lib/genisys.js`)

[WelsonJS Genisys](https://github.com/gnh1201/welsonjs-genisys) is the Android
side of #97: an app with an `AccessibilityService` and a ChakraCore runtime
that reads and operates other apps through the Android accessibility API
only. There is no OCR or image matching; a screen that
exposes no accessibility information is reported as unsupported. Taps and
swipes (`tap`, `swipe`) are accessibility gestures at a node or at screen
coordinates, for screens whose controls do not click or scroll; the owner of
the project asked for them on top of the original accessibility-only design. A picture
or a short recording of the screen, `takeScreenshot` and `recordScreen`, is
for a person to look at, and works only while the phone's owner has turned on
screen capture.

`lib/genisys.js` lets WelsonJS scripts send it jobs. WelsonJS never talks to
the phone directly:

```
WelsonJS (lib/genisys.js) ──https, Cloudflare Access service token──▶ Genisys gateway (Cloudflare Worker)
                                                      │  Cloudflare Queue, one inbox per device
                                                      ▼
                         phone ◀──https, device token── leases jobs, posts results
```

* Who may use the gateway is decided by Cloudflare Access. WelsonJS calls the
  admin routes with an Access service token. A phone enrolls by signing in
  with Cloudflare Access in the browser and then gets its own device token,
  which can be revoked at any time.
* The gateway holds the Cloudflare credentials. The phone never does.
* There is no MCP server, shell or reflection on the phone. It runs only the
  methods on the allowlist below, each job checked against a schema. The one
  way code reaches the phone is a remote script (`runtime.evaluateJs`), which
  is off until the person turns on "Allow remote scripts"; a script calls the
  same `android.*` methods, and each call is checked like a job as it is
  made.
* Jobs are JSON-RPC 2.0 with metadata in `params._meta` (protocol
  `welsonjs-genisys/1`). The full protocol is in the Genisys repository:
  `docs/protocol.md` and `docs/gateway.md`.

## Setting up

The full guide, with Android 13's restricted settings, what can and cannot be
automated and troubleshooting by error reason, is `docs/setup.md` in the
Genisys repository. In short:

1. Deploy the gateway from the Genisys repository (`gateway/`, see its
   `docs/gateway.md`) and put Cloudflare Access in front of it: an Access for
   SaaS (OIDC) app that phones sign in with, and a self-hosted app with a
   Service Auth policy on the admin routes. The project's gateway is
   `https://genisys.catswords.net`.
2. Create an Access service token for WelsonJS and allow it in that policy.
3. Install the app on the phone, open it, read the disclosure and turn on the
   accessibility service yourself in the Android settings.
4. In the app, press **Sign in and connect** and sign in with Cloudflare
   Access in the browser. The phone enrolls itself; WelsonJS issues no codes.

```js
var Genisys = require("lib/genisys");
var gw = Genisys.connect("https://genisys.catswords.net",
    { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });   // the Access service token
gw.listDevices();      // [{ deviceId, deviceName, owner, createdAt, lastSeenAt, revokedAt }]
```

Keep the service token's client secret out of scripts and logs, for example
in the credentials store (`lib/credentials.js`). The module never writes it
anywhere, holds it only in a closure and sends it only over https with
redirects off, in the `CF-Access-Client-Id` and `CF-Access-Client-Secret`
headers. When Cloudflare Access does not accept the token it answers with a
redirect to its sign-in page (`REDIRECTED`) or a 403 page (`UNAUTHORIZED`).
The one exception to https is a test gateway on this computer
(`wrangler dev`): with `{ allowHttp: true }`, plain http is accepted for
`localhost`, `127.x.x.x` and `[::1]` only, never for another host.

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
phone.getLocation({ accuracy: "approximate" }); // { latitude, longitude, accuracyMeters, ... }
phone.listSensors();                           // [ { type, name, vendor }, ... ]
phone.readSensor("light");                     // { type, name, values, accuracy, time }
phone.getRecentSms({ limit: 3 });              // [ { id, address, date, box, read, body }, ... ]
phone.getRecentNotifications({ limit: 10 });   // [ { packageName, appLabel, postedAt, title, text, ... }, ... ]
phone.replyNotification(key, "On my way");     // answers that notification: reaches the sender
phone.getCalendarEvents(from, to);             // [ { title, start, end, allDay, location, ... }, ... ]
phone.getCallLog({ type: "missed" });          // [ { number, name, type, date, durationSec }, ... ]
phone.readFile("notes.txt", { encoding: "utf8" }).data;   // the app's own folder only
phone.downloadFile("https://example.com/a.pdf", "a.pdf", { root: "downloads" });   // saved on the phone
phone.downloadFile("https://example.com/big.iso", null);   // to the gateway's R2: { fileId, size, downloadUrl, ... }
phone.setTimer(300, { label: "Tea" });         // in the phone's clock app
phone.setDoNotDisturb("priority");             // { mode, previous }
phone.openUrl("https://example.com/");         // opens it in the phone's browser
phone.fetch("https://example.com/api");        // { status, headers, body, bodyEncoding, truncated, ... }
```

Each call sends one job and blocks until the phone answers, polling the
gateway (from 250 ms up to every 2 s). A job lives 60 seconds by default
(`waitFor`, `getLocation` and `readSensor` get at least their wait plus 30 seconds); pass `{ ttlMs: ... }` as
the last argument for another lifetime, at most one hour. A phone that is
offline keeps its jobs waiting at the gateway until they expire.

Pass `{ timeoutMs: ... }` to bound the whole call, sending included; every
request to the gateway is then held to the time left, and the job expires
with the call. When the time runs out, the call cancels the job so that it
does not run later, and throws `TIMEOUT` with `cancelStatus`: `"cancelled"`
when the job was stopped before the phone ran it, `"running"` when the phone
had already started it (it may still finish), or `"failed"` when the cancel
did not get through. A job that finished just as the time ran out returns its
result. Pass `{ cancelOnTimeout: false }` to leave the job alone.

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
| `readScreen(options)` | `ui.readScreen`: the text that the screen shows, top to bottom, one line per node (`maxLines` 1..2000, default 300; `includeDesc`, default true, adds content descriptions where a node has no text). Returns `{ window, count, lines, text, passwordFields, truncated }`; password fields are counted, never read. |
| `tap(x, y, options)`, `tap(query, options)` | `ui.tap`: a tap gesture at a point in screen pixels, or in the middle of a node's visible bounds. `holdMs` 1..5000 (default 50; 500 or more is a long press). Returns `{ performed, x, y, holdMs, path }`. |
| `swipe(direction, options)`, `swipe({ x1, y1, x2, y2 }, options)` | `ui.swipe`: `up`, `down`, `left` or `right` across the screen or `options.query`'s node, or between two points. `durationMs` 50..5000 (default 300). Returns `{ performed, from, to, durationMs, direction }`. Gestures throw `NOT_AVAILABLE` until the accessibility service may perform them: after updating the app, turn the service off and on again on the phone. |
| `getLocation(options)` | `device.getLocation` (`accuracy` `precise` or `approximate`, `maxAgeMs` up to 3600000, `timeoutMs` 1000 to 30000) |
| `listSensors()` | `device.listSensors` |
| `readSensor(type, timeoutMs)` | `device.readSensor` (a type from `Genisys.SENSOR_TYPES`, `timeoutMs` 100 to 10000) |
| `getNetworkInfo(options)` | `device.getNetworkInfo`: the phone's connection. `local` is what Android reports (`connected`, `transports` such as `wifi` or `cellular`, `metered`, `validated`, `vpn`, `roaming`, `interfaceName`, `localAddresses`, `dnsServers`, `downstreamKbps`, `upstreamKbps`, `operatorName`; no Wi-Fi name). `public` is how the gateway sees the phone's own connection: `ip`, `ipVersion`, `country`, `isEUCountry`, `continent`, `region`, `regionCode`, `city`, `postalCode`, `latitude`, `longitude`, `timezone`, `asn`, `asOrganization`, `colo`, `httpProtocol`, `tlsVersion`, `tlsCipher`, `clientTcpRtt`, `checkedAt`. The place is Cloudflare's estimate from the IP address. `public` is `null`, with `publicError`, when the phone could not ask the gateway; `{ includePublic: false }` skips it. |
| `notify(title, text, options)` | `device.notify`: a notification on the phone (`title` 1 to 100 characters, `text` up to 1000; options `id` 1 to 100, default 1, the same id replaces it, and `importance` `low`, `default` or `high`). Tapping it opens WelsonJS Genisys. Returns `{ shown, id }`. |
| `cancelNotification(id)` | `device.cancelNotification`: takes the notification away. Returns `{ cancelled, id }`; `cancelled` is `false` when it was no longer showing. |
| `toast(text, duration)` | `device.toast`: a short on-screen message (`text` 1 to 500 characters, `duration` `short` or `long`). Needs no permission. Returns `{ shown, duration }`. |
| `speak(text, options)` | `device.speak`: reads `text` (1 to 4000 characters) aloud with the phone's text-to-speech engine. Options: `language` (a tag such as `"ko-KR"`; default is the engine's own voice), `rate` and `pitch` 25 to 400 in percent of normal (100), `queue` `"flush"` (default, stops what is being spoken) or `"add"`, `waitMs` 0 to 60000 to wait until it has been spoken. Needs no permission. Returns `{ queued, utteranceId, language, done }`; `done` is true only when a wait saw the speech end. `NOT_AVAILABLE` when the phone has no voice for the language or no engine. |
| `stopSpeaking()` | `device.stopSpeaking`: stops speech and drops the queue. Returns `{ stopped }`. |
| `getClipboard(options)` | `device.getClipboard`: returns the clipboard text (`""` when empty, cut at 10000 characters). On Android 10 and later only the app on screen may read the clipboard, so the phone opens an invisible screen for a moment; `{ foreground: false }` skips that and throws `NOT_AVAILABLE` when WelsonJS Genisys is not on screen. |
| `setClipboard(text, options)` | `device.setClipboard`: puts `text` (0 to 10000 characters) on the clipboard; `sensitive: true` hides it from the clipboard preview (Android 13 and later). Returns `{ set, length }`. |
| `getStatus()` | `device.getStatus`: `battery` (`level`, `charging`, `plugged`, `temperatureC`), `storage` (`freeBytes`, `totalBytes`), `screenOn`, `locked`, `ringerMode`, `powerSave`, `uptimeMs`, `volumes`. |
| `getInfo()` | `device.getInfo`: `manufacturer`, `brand`, `model`, `device`, `sdkInt`, `release`, `securityPatch`, `appVersion`, `appVersionCode`, `locale`, `timeZone`, `screen` (`widthPx`, `heightPx`, `density`). |
| `listApps(query, limit)` | `device.listApps`: returns the apps that have a launcher icon, `[{ packageName, label, versionName }]` sorted by label; `query` 1 to 100 characters matches the label or package name, `limit` 1 to 300 (200). The phone sees only launcher apps, not every package. |
| `launchApp(packageName, uri)` | `device.launchApp`: opens the app as its launcher icon would, or at one of its screens with `uri`, a deep link such as `https://...` or the app's own scheme (`file`, `content`, `intent`, `javascript` and `data` links are refused). Returns `{ launched, package, uri }`; `NOT_AVAILABLE` when it is not installed or cannot open the link. |
| `vibrate(options)` | `device.vibrate`: `durationMs` 1 to 5000 (500), `repeat` 1 to 5 (1), `pauseMs` 0 to 5000 (300); or `pattern`, on and off times in ms (`"200,100,200"` or an array), starting with on, at most 20 times and 30 s in all. Returns `{ vibrated, totalMs, pulses }`. |
| `wakeScreen(durationMs)` | `device.wakeScreen`: turns the screen on for 1000 to 60000 ms (10000). It never unlocks the phone. Returns `{ woken, wasOn, locked }`. |
| `findContacts(query, options)` | `device.findContacts`: returns `[{ id, name, starred, phones [{ type, number }], emails [{ type, address }] }]` whose name, number or email matches; `limit` 1 to 50 (10), `includeEmails` (false). Needs "Allow contacts" on the phone. |
| `mediaControl(action)` | `device.mediaControl`: a media key (`Genisys.MEDIA_ACTIONS`: `play`, `pause`, `playPause`, `next`, `previous`, `stop`) for whatever is playing. Returns `{ sent, action }`. |
| `getVolume(stream)`, `setVolume(stream, level, options)` | `device.getVolume`, `device.setVolume`: a stream from `Genisys.AUDIO_STREAMS` (`music` by default, `ring`, `notification`, `alarm`, `call`, `system`). `level` runs from 0 to the `max` that `getVolume` gives; `showUi` shows the slider; with `level` null, `options.percent` (0 to 100 of `max`) sets it instead. Return `{ stream, level, max, percent }`; `ACTION_FAILED` when Do Not Disturb blocks the change. |
| `getSoundStatus()` | `device.getSoundStatus`: `{ ringerMode, doNotDisturb, dndAccess, silent, volumes, vibrateWhenRinging, hapticFeedback, hasVibrator, musicActive, audioMode, outputs }`; `volumes` has each stream's `level`, `max`, `percent` and `muted`, `outputs` the outputs connected (`speaker`, `wiredHeadset`, `bluetooth`, ...). Needs no permission. |
| `sendSms(to, text)` | `device.sendSms`: sends a text message from the phone. **It reaches another person and may cost money.** `to` is a phone number of 7 to 20 digits with an optional `+` (spaces, dashes, dots and brackets are ignored; short codes are refused), `text` 1 to 1000 characters in at most 10 parts. The phone sends at most 5 in 10 minutes and then throws `RATE_LIMITED`. Returns `{ to, parts, sentParts, status }` (`sent`, or `pending` when the network has not confirmed every part within 20 s). Needs "Allow sending SMS" on the phone. The text is never logged. |
| `dial(number)` | `device.dial`: opens the dialer with the number filled in. It never places the call; the person presses Call. Returns `{ opened, number, called: false }`. |
| `setTorch(on, options)` | `device.setTorch`: the torch on (default) or off. With it on, `options.level` (1..100) sets the brightness where the phone allows it (Android 13 and later), `durationMs` (1000..3600000) turns it off again, and `blinkMs` (250..5000, at most half of `durationMs`) blinks it until then; blinking with no `durationMs` stops after a minute. Turning it off or on again, here or from the quick-settings tile, ends a timer or blinking. Returns `{ on, available, blinking, levelSupported, level, maxLevel, offAt }`; `NOT_AVAILABLE` without a flash. |
| `getTorch()` | `device.getTorch`: the same fields, as the torch is now. |
| `ggwaveSend(text, options)` | `signal.ggwaveSend`: plays `text` (at most 140 bytes of UTF-8) through the speaker as a [ggwave](https://github.com/ggerganov/ggwave) message and returns once it has played. `options.protocol` is one of `Genisys.GGWAVE_PROTOCOLS` (`audible_fast` by default; `audible_normal`, `audible_fastest`, the `ultrasound_*` ones, mostly not heard by people, or the `dt_*` and `mt_*` ones for microcontrollers, which the phone does not listen for), `options.volume` 1..100 (25; the phone's media volume applies on top), `options.payloadLength` 0 for a variable length (the default) or 1..64 for a fixed one (needed by `mt_*`), `options.dss` (false) for ggwave's direct sequence spread. A phone listening with the app hears only a variable length without DSS. Returns `{ sent, protocol, bytes, durationMs, volume, payloadLength, dss, mediaVolume }`. |
| `ggwaveListen(enabled)` | `signal.ggwaveListen`: listening for ggwave messages on (default) or off. While on, the phone keeps the microphone open, with a notification and a Stop button, and sends each message heard as a `ggwave` event; no sound is kept. Needs the microphone allowed on the phone. Returns `{ listening, since, received, lastReceivedAt }`. |
| `getGgwave()` | `signal.getGgwave`: the same fields, as now. |
| `openSettings(screen)` | `device.openSettings`: opens a settings screen (`Genisys.SETTINGS_SCREENS`, default `settings`). It changes no setting. Returns `{ opened, screen }`. |
| `ring(seconds)`, `stopRing()` | `device.ring`, `device.stopRing`: plays the alarm sound at full alarm volume for 5 to 300 seconds (30), through silent and vibrate mode (and through total silence when the app has Do Not Disturb access), with a notification that stops it. Return `{ ringing, until }` and `{ stopped }`. |
| `setLostMode(enabled, message, contact)` | `device.setLostMode`: shows `message` (1 to 200 characters) and `contact` (up to 60) over the lock screen until `setLostMode(false)`. It never unlocks the phone. |
| `lockNow()` | `device.lockNow`: locks the screen through device admin, or the accessibility service on Android 9 and later. Returns `{ locked, method }`; `NOT_AVAILABLE` when neither is on. |
| `setLocationReport(options)` | `device.setLocationReport`: the phone sends its location to the gateway every `intervalMinutes` (15 to 1440, 60), and once more at `lowBatteryPercent` (0 to 50, 15); `accuracy` `precise` or `approximate`; `enabled: false` stops it. While it or lost mode is on the phone also sends SIM changes, failed unlocks, restarts and the charger plugged in or out. Read them with `listEvents`. |
| `getSecurityStatus()` | `device.getSecurityStatus`: device admin, lock, lost mode, front and rear camera, reports and the latest SIM change and failed unlock. |
| `takePhoto(options)` | `device.takePhoto`: one photo, or a burst, from the front or rear camera, for an emergency, stored at the gateway (R2) like a downloaded file. Options `camera` (`"front"`, the default, or `"back"`), `maxSide` (1280), `quality` (85), `timeoutMs` (15000, each photo), `count` (1 to 10, 1), `intervalMs` (0 to 30000, 1000). Answers the first photo's `camera`, `fileId`, `name`, `downloadUrl`, `width`, `height`, `rotation`, `takenAt`, and `photos` (every photo's), `taken`, `requestedCount`, `stoppedEarly`; the phone's notice names the camera and which photo of how many. |
| `recordAudio(options)` | `device.recordAudio`: one audio recording, `durationSec` 5 to 300 (90), stored at the gateway as `audio/mp4` (`.m4a`); `{ fileId, name, downloadUrl, durationMs, stoppedEarly, ... }`. Needs **Allow microphone**. |
| `recordVideo(options)` | `device.recordVideo`: one video, `camera` `back` (default) or `front`, `durationSec` 5 to 300 (90), `maxSide` 320 to 1920 (1280), `audio` (true), stored at the gateway as `video/mp4`; `{ fileId, name, downloadUrl, camera, durationMs, stoppedEarly, width, height, audio, ... }`. Needs **Allow camera** (and **Allow microphone** with sound). |
| `takeScreenshot(options)` | `device.takeScreenshot`: one picture of the whole screen, `format` `jpeg` (default) or `png`, `maxSide` 320 to 4096 (1920), `quality` 50 to 95 (85), `timeoutMs` 3000 to 30000 (10000), stored at the gateway as `image/jpeg` or `image/png`; `{ fileId, name, downloadUrl, format, width, height, takenAt, ... }`. Needs screen capture on: **Allow screen capture** pressed on the phone and Android's prompt accepted; it lasts until turned off, Android stops it, or the phone restarts or the app updates. Android shows its screen-sharing indicator meanwhile, and each screenshot shows a notice. |
| `recordScreen(options)` | `device.recordScreen`: one recording of the whole screen, `durationSec` 5 to 300 (90), `maxSide` 320 to 1920 (1280), `audio` (true) for the sound the phone plays, never the microphone, stored at the gateway as `video/mp4` (at most 200 MiB); `{ fileId, name, downloadUrl, requestedSec, durationMs, stoppedEarly, width, height, audio, ... }`. Needs screen capture on, as `takeScreenshot` does, and **Allow microphone** for sound. The phone shows a notice with the time left and a Stop button while it records; Stop sends what was recorded (`stoppedEarly`). The job waits for the recording plus four minutes. |
| `listEvents(opts)`, `pollEvents(opts)`, `watchEvents(handler, opts)` | Read the events this phone sent on its own (see [Events the phone sends](#events-the-phone-sends)). |
| `listReports(opts)` | The `location`, `sim_changed` and `unlock_failed` events in the shape of earlier versions. |
| `getRecentNotifications(options)` | `device.getRecentNotifications`: returns the status-bar notifications, newest first: `[{ key, canReply, canOpen, actions, packageName, appLabel, postedAt, category, importance, ongoing, clearable, active, removedAt, title, text, bigText, subText, truncated }]`; `limit` 1 to 50 (20), `package`, `includeOngoing` (false), `includeRemoved` (false; those taken away since the app started, at most 50), `includeText` (true; `title` cut at 200, `text` at 500, `bigText` at 2000 characters). Needs notification access turned on for the app. |
| `replyNotification(key, text)` | `device.replyNotification`: answers a notification through its own reply button, as if typed into it. **It reaches whoever sent the message.** `key` from `getRecentNotifications` (one with `canReply`), `text` 1 to 1000 characters. At most 5 in 10 minutes, and the same text to the same notification within a minute is refused (`RATE_LIMITED`). Returns `{ replied, key }`; `NOT_AVAILABLE` when the notification is gone or has no text reply button. |
| `dismissNotification(key)` | `device.dismissNotification`: swipes a notification away. Returns `{ dismissed, key }`; `ACTION_FAILED` for an ongoing one. |
| `pressNotificationAction(key, action)` | `device.pressNotificationAction`: presses one of the notification's buttons (`actions`: `index`, `title`, `takesText`), by its title or, when `action` is a number, its index. **It does whatever that button does.** A button that takes typed text is refused (use `replyNotification`); at most 20 presses and opens in 10 minutes. Returns `{ pressed, key, index, action }`. |
| `openNotification(key)` | `device.openNotification`: does what tapping the notification does (`canOpen`), usually opening its app at that message. Returns `{ opened, key, packageName }`. |
| `listCalendars()` | `device.listCalendars`: `[{ id, name, accountName, accountType, primary, writable, visible }]`. Needs "Allow calendar". |
| `getCalendarEvents(from, to, options)` | `device.getCalendarEvents`: events that overlap `from`..`to` (epoch ms, at most 366 days apart), earliest first; `calendarId`, `limit` 1 to 100 (50), `includeDescription` (false; cut at 500 characters). Needs "Allow calendar". |
| `addCalendarEvent(event)` | `device.addCalendarEvent`: `title` 1 to 200, `start`, `end` (epoch ms, at most 31 days long), `allDay` (start and end at midnight UTC), `location`, `description`, `timeZone`, `calendarId` (the main writable calendar). Returns `{ added, eventId, calendarId, start, end, allDay, timeZone }`. It never changes or deletes an event. |
| `getCallLog(options)` | `device.getCallLog`: recent calls, newest first, `[{ number, name, type, date, durationSec }]`; `limit` 1 to 50 (10), `type` (`Genisys.CALL_TYPES`, `all`). Needs "Allow call log". |
| `listFiles(path, options)` | `device.listFiles`: files under `root` (`Genisys.FILE_ROOTS`: `app`, the app's own folder, default; `downloads`, only the files the app saved in Download, Android 10 and later). Nothing else on the phone is reached. `limit` 1 to 200 (100). |
| `readFile(path, options)` | `device.readFile`: up to 32768 bytes from `offset`; `encoding` `base64` (default) or `utf8`. Returns `{ root, path, size, offset, length, eof, encoding, data }`. |
| `writeFile(path, data, options)` | `device.writeFile`: at most 32 KiB a call; `encoding` `utf8` (default) or `base64`, `append`, `overwrite` (an existing file is kept otherwise). Returns `{ written, root, path, size }`. |
| `deleteFile(path, options)` | `device.deleteFile`: a file, or an empty folder in `app`; with `recursive`, a folder and everything in it (at most 10000 entries, 32 deep). Returns `{ deleted, root, path, files }`. |
| `moveFile(path, toPath, options)`, `copyFile(path, toPath, options)` | `device.moveFile`, `device.copyFile`: `root`, `toRoot` (the same root by default; between `app` and `downloads` only a file), `overwrite` (false). A copy takes one file of at most 4 GiB and shows its progress on the phone's terminal. Return `{ moved` or `copied, root, path, toRoot, toPath, directory, size }`. |
| `makeDirectory(path, options)` | `device.makeDirectory`: a folder, with any missing above it; `root`. Returns `{ created, root, path }` (`created` false when it was there). |
| `downloadFile(url, path, options)` | `device.downloadFile`: downloads an `https` address on a public network (the same checks as `fetch`). With `path` `null` the phone sends the file to the gateway, which keeps it in its private R2 bucket for 7 days (see [Files stored at the gateway](#files-stored-at-the-gateway)); with a `path` it saves it on the phone (`root`, `overwrite`). Options: `name` (gateway), `headers`, `maxBytes` (2 GB, at most 10 GB), `offset` and `length` (one part, like a `Range` header), `timeoutMs` 1000 to 21600000 (1800000). A file bigger than `maxBytes` is kept up to `maxBytes` with `truncated: true`; a cut or ranged result has `partial: true`, `offset` and, when known, `totalBytes`. Gateway results add `fileId`, `name`, `size`, `sha256`, `downloadUrl`, `expiresAt`; phone results add `saved`, `root`, `path`. |
| `setAlarm(hour, minute, options)`, `setTimer(seconds, options)` | `device.setAlarm`, `device.setTimer`: hand an alarm (`label`, `days` such as `"mon,wed,fri"`, `vibrate`, `skipUi`) or a timer (1 to 86400 s) to the phone's clock app. Return `{ requested, ... }`. |
| `getNextAlarm()` | `device.getNextAlarm`: `{ set, triggerAt, package }`. |
| `getForegroundApp()` | `device.getForegroundApp`: `{ package, label, className }`; `NOT_AVAILABLE` while the accessibility service is off. |
| `setRingerMode(mode)`, `setDoNotDisturb(mode)` | `device.setRingerMode` (`Genisys.RINGER_MODES`), `device.setDoNotDisturb` (`Genisys.DND_MODES`). Return `{ mode, previous }`. Do Not Disturb, and the ringer to or from silent, need "Allow Do Not Disturb access". |
| `getSystemSettings()` | `device.getSystemSettings`: brightness, screen timeout, rotation, airplane mode, location, 24-hour time, Bluetooth, Wi-Fi, ringer and Do Not Disturb, and `settingsAccess`. Only reads. |
| `evaluateJs(script, options)` | `runtime.evaluateJs`: runs JavaScript on the phone, in ChakraCore, with the same `android`, `console` and `require` as the app's script console, in a fresh runtime each time. `options`: `timeoutMs` (1000..120000, default 30000), `console` (default true). Returns `{ value, durationMs, console, consoleTruncated }`; `value` is the last expression, or what the script passed to `android.setResult(value)` (for async code). Every phone call the script makes is checked like a job, at most 2000 per run, and photos, recordings and screenshots cannot be taken from inside it. Throws `PERMISSION_DENIED` until "Allow remote scripts" is turned on in the app, and `SCRIPT_ERROR` (`e.data.details`: `code`, `stack`, `console`) when the script throws. |
| `scanBluetooth(options)` | `device.scanBluetooth`: nearby Bluetooth devices of every kind, from classic discovery and a Bluetooth LE scan at the same time. Options `durationMs` (2000..30000, default 10000), `classic`, `ble` (not both false), `maxDevices` (1..200), `includePaired`. Returns `{ durationMs, classic, ble, count, types, truncated, devices }`, strongest first; each device has `address`, `name`, `type` (`classic`, `le`, `dual` or `unknown`), `seenBy`, `rssi`, `paired`, `deviceClass`, `lastSeenAt` and `le` (`connectable`, `txPower`, `advertiseFlags`, `legacy`, `serviceUuids`, `manufacturerData`, `serviceData`). Needs `/allow bluetooth` and precise location on the phone; `NOT_AVAILABLE` while Bluetooth or location is off there. Never pairs or connects. |
| `scanWifi(options)` | `device.scanWifi`: nearby Wi-Fi access points on every band (2.4, 5, 6 and 60 GHz). The phone asks for a new scan and waits up to `timeoutMs` (2000..30000, default 10000); `maxNetworks` (1..200), `includeHidden`. Returns `{ wifiEnabled, scanAlwaysAvailable, fresh, throttled, durationMs, count, bands, truncated, networks }`, strongest first; each network has `ssid`, `hidden`, `bssid`, `rssi`, `frequencyMhz`, `band`, `channel`, `channelWidth`, `security` (the strongest of `securityModes`, such as `wpa3-personal`, `wpa2-personal`, `wpa2-enterprise`, `owe`, `wep` or `open`), `standard`, `passpoint`, `connected`, `lastSeenAt` and `capabilities`. Android allows about 4 scans every 2 minutes; past that `throttled` is true and the list is the last one it had. Needs precise location on the phone; `NOT_AVAILABLE` while location, or Wi-Fi and Wi-Fi scanning, are off there. Never joins a network. |
| `getCellInfo(options)` | `device.getCellInfo`: the carrier, the SIM's state, roaming, the data and voice network types with their `generation` (`2G` to `5G`), the signal, and the cells the radio sees (`type` `lte`, `nr`, `gsm`, `wcdma`, `tdscdma` or `cdma`, with `mcc`, `mnc`, `areaCode`, `cellId`, `physicalId`, `channel`, `bands`, `dbm`, `level`, and `rsrp`, `rsrq`, `sinr` for LTE and 5G), the registered one first. `includeNeighbors` (true), `maxCells` 1..64 (16), `timeoutMs` 0..10000 (3000; 0 answers what Android had). Cells need precise location and network types need phone state on the phone; `missing` names what is not allowed. |
| `scanCode(options)` | `device.scanCode`: opens the camera on the phone with a notice (tapping it stops) and reads one QR code or barcode, until one is read or `timeoutMs` (3000..120000, default 30000) runs out. `camera` `back` (default) or `front`, `formats` (`all`, or names with commas such as `qr,ean13,code128`), `torch`, `sendEvent` (true: it also arrives as a `code` event; pass false for a Wi-Fi password or an OTP key). Returns `{ found, format, kind, text, length, truncated, bytesBase64, errorCorrection, camera, durationMs, eventQueued }`; `kind` is `url`, `wifi`, `tel`, `sms`, `email`, `geo`, `contact`, `event`, `otp`, `uri` or `text`. Frames are never kept or sent. `TIMEOUT` when nothing was read, `CANCELLED` when the notice was tapped. |
| `readNfc(options)` | `device.readNfc`: shows a notice on the phone and waits up to `timeoutMs` (3000..60000, default 30000) for someone to hold an NFC card or tag to it. Returns `{ id, idBytes, techs, nfcA, ndef }`; `ndef` is `null` or `{ type, maxSize, writable, canMakeReadOnly, recordCount, truncated, records }`, with text, URI, smart poster, MIME and app records decoded and, with `includePayload` (default true), each payload as hex (at most 1024 bytes). Never writes to the tag. `NOT_AVAILABLE` when the phone has no NFC, NFC is off (`openSettings("nfc")`) or the screen is off or locked; `TIMEOUT` when nothing was held to it; `CANCELLED` when the notice was closed. |
| `setSystemSettings(settings)` | `device.setSystemSettings`: any of `brightness` (0..255), `autoBrightness`, `screenOffTimeoutMs` (15000..1800000), `autoRotate`, `use24Hour`. Returns `{ changed, previous, settings }`. Needs "Allow changing system settings". Airplane mode, location, Wi-Fi, Bluetooth and font size stay read-only. |
| `getRecentSms(options)` | `sms.getRecent` (`limit` 1 to 20, `box` `inbox`, `sent` or `all`, `includeBody`; bodies cut at 500 characters) |
| `openUrl(url)` | `web.openUrl` (an `http` or `https` address with a host and no user info, up to 2048 characters) |
| `fetch(url, options)` | `web.fetch`: one request made by the phone itself, with no browser. `https` addresses on public networks only. `method` `GET` (default), `HEAD`, `POST`, `PUT` or `DELETE`; `headers` (at most 20; `Host`, `Content-Length`, `Proxy-*`, `Sec-*` and a few others are refused); `body` for POST, PUT and DELETE, up to 32768 characters, with `bodyEncoding` `utf8` or `base64`; `timeoutMs` 1000 to 30000 (15000); `maxBytes` 0 to 32768 (16384); `followRedirects` (true, at most 5). Returns `status`, `url`, `redirects`, `headers`, `contentType`, `bodyEncoding`, `body` (text, or base64 for anything else), `bytes`, `truncated` and `elapsedMs`. An HTTP error status is a result, not an exception. With `compress` `auto` (default) the phone sends a body that shrinks deflated (a zlib stream, RFC 1950, in base64) and this client inflates it, so the result reads as it would have uncompressed, with `compression` `deflate` and `decompressed` true; otherwise `compression` is `none`. `compress` `none` asks for the body plain; `decompress` false returns it still deflated, with `inflatedEncoding` (`utf8` or `base64`) saying what the inflated bytes are. |
| `call(method, params, opts)` | any of the above by name |

A `path` is relative to `root`, with `/` between its parts. The five file methods above (`listFiles`, `readFile`, `writeFile`, `deleteFile`, `downloadFile`) refuse, before anything is sent, a path that starts with `/`, holds `\`, `:`, a control character or an empty, `.` or `..` part, or is longer than 1024 characters (`INVALID_PARAMS`). The phone checks it again against the real folder, so a link cannot lead out of `root` either. The Windows computer that runs the script never opens these paths.

## Errors

A job that fails throws a `GenisysError` (`e.name === "GenisysError"`):

| Field | |
| --- | --- |
| `reason` | The stable name, for example `NODE_NOT_FOUND`, `INACCESSIBLE_SCREEN`, `SERVICE_DISABLED`, `EXPIRED`, `CANCELLED`, `UNAUTHORIZED`. |
| `code` | The JSON-RPC code (`Genisys.Reason`), or `null`. |
| `status` | The HTTP status when the gateway refused the call. |
| `data`, `response`, `jobId` | `error.data` (with `_meta`), the whole response, and the job ID. |

The client adds a few reasons of its own: `TIMEOUT` (no answer by the job's
expiry plus 10 seconds, or by `opts.timeoutMs`), `UNREACHABLE`, `REDIRECTED`,
`MALFORMED_RESPONSE` (a 2xx answer that is not a JSON object) and
`HTTP_<status>`. `METHOD_NOT_FOUND` is also thrown before sending when a
method is not on the client's allowlist.

Location, text messages, contacts, sending text messages and notifications
need the person holding the phone to allow them in WelsonJS Genisys first
("Allow location", "Allow reading SMS", "Allow contacts", "Allow sending
SMS", "Allow notifications"). Until then `getLocation`, `getRecentSms`,
`findContacts`, `sendSms` and `notify` throw `PERMISSION_DENIED`.
`getRecentNotifications` needs notification access, which the person turns on
in Android's settings ("Allow notification access" in the app opens that
screen); until then it throws `PERMISSION_DENIED`, and `NOT_AVAILABLE` if
Android has not yet connected the app's notification reader. `sendSms`
throws `RATE_LIMITED` after 5 messages in 10 minutes, and so does
`replyNotification` after 5 replies in 10 minutes. The calendar and call log
need "Allow calendar" and "Allow call log", and `setDoNotDisturb` needs "Allow
Do Not Disturb access"; until then they throw `PERMISSION_DENIED`. `NOT_AVAILABLE`
means the phone cannot answer: location is off or no fix came, the phone has
no such sensor, no app opens the address, or `fetch` could not resolve the
host or finish TLS. `fetch` throws `INVALID_PARAMS` for an `http` address or
one that resolves to a loopback, private or link-local address.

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
var c = phone.cancel(job.id);  // the gateway's answer, an object:
                               //   { status: "done", response }  cancelled (response is the CANCELLED error),
                               //                                 or already finished (its own response)
                               //   { status: "running" }         too late: the phone took it and it finishes
                               //   { status: "cancelling" }      not delivered yet; it will not run
var response = gw.wait(job);   // the JSON-RPC response; does not throw on a failed job
```

`unknown` right after `submit` means that the queue has not delivered the job
to the phone's inbox yet. `gw.wait` alone never cancels: a `TIMEOUT` there
leaves the job as it is. A job with an `idempotencyKey` that the phone has
already run returns the first result instead of running again.

When the answer to `submit` is lost (`UNREACHABLE`, a timeout or a 5xx), the
gateway may still have queued the job. The error then carries the job's
handle in `e.handle` and `e.jobId`: look it up with `status`, or send it again
with `{ id: e.jobId }`. The gateway runs a job ID once, so a resend never runs
the action twice.

## Job history

The gateway keeps a record of every job in its D1 database for 90 days (its
`HISTORY_RETENTION_DAYS`), also after the phone's inbox has let go of the
result. `gw.history` lists it, newest first:

```js
var page = gw.history({ status: ["failed", "expired"], since: "2026-12-14", limit: 20 });
for (var i = 0; i < page.jobs.length; i++) {
    var j = page.jobs[i];   // { id, deviceId, method, status, error: { code, reason } | null,
                            //   attempts, submittedAt, startedAt, finishedAt, durationMs, ... }
}
if (page.nextCursor) page = gw.history({ status: ["failed", "expired"], cursor: page.nextCursor });
phone.history({ method: "ui.click" });   // one phone only
```

| Option | Meaning |
| --- | --- |
| `deviceId` | One phone (`phone.history` sets it). |
| `status` | `queued`, `running`, `succeeded`, `failed`, `expired`, `cancelled` or `rejected`, or an array of them. |
| `method` | One method from the allowlist, such as `ui.click`. |
| `correlationId` | One correlation ID. |
| `since`, `until` | Submitted at or after `since` and before `until`: epoch ms, a `Date` or an ISO 8601 string. |
| `limit` | 1 to 200 (50). |
| `cursor` | `nextCursor` of the page before; `null` on the last page. |

The history says what each job was and how it ended, not its parameters,
results or error messages, so it holds no screen text or typed values. For a
job's response, use `status` while the gateway still has it (24 hours). A
gateway without a history database answers `NOT_CONFIGURED`.

## Files stored at the gateway

`phone.downloadFile(url, null, options)` has the phone stream the file to the
gateway in 16 MiB parts, and the gateway keeps it in its R2 bucket. The
result's `downloadUrl` is an address on the gateway behind the same
Cloudflare Access application as the other admin calls: it opens with this
client's service token (or for an admin signed in to Access in a browser),
never publicly, and the bucket itself is not public. Files are deleted after
7 days.

```js
var f = phone.downloadFile("https://example.com/big.iso", null, { maxBytes: 4294967296 });
if (f.truncated) { /* the file was bigger than maxBytes; f.size bytes were kept */ }
phone.saveStoredFile(f.fileId, "C:\\temp\\big.iso");                     // the whole file
phone.saveStoredFile(f.fileId, "C:\\temp\\part1.bin", { offset: 0, length: 268435456 });   // one part
phone.listStoredFiles();         // { files: [{ fileId, name, size, expiresAt, downloadUrl, ... }], cursor }
phone.deleteStoredFile(f.fileId);
```

`saveStoredFile` uses WinHTTP, which holds the whole answer in memory before
it is written, so fetch a big file in parts with `offset` and `length`. It
answers `{ bytes, partial, offset, totalBytes, contentType }`, and throws
`NOT_FOUND` for a file that is gone, `RANGE_NOT_SATISFIABLE` for an offset
past the end, `UNREACHABLE` when the fetch failed and `WRITE_FAILED` when it
worked but the file could not be saved (a missing folder, a locked file or a
full disk). The same calls on the gateway client take the device ID first:
`gw.listStoredFiles(deviceId, opts)`, `gw.saveStoredFile(deviceId, fileId,
localPath, opts)`, `gw.deleteStoredFile(deviceId, fileId)`.

A download may take up to `timeoutMs` (6 hours at most). A job lives an hour
at most, but the phone keeps a running download's lease at the gateway, so
its answer is still taken later, and `downloadFile` waits that long.

## Events the phone sends

The phone sends some things without a job: the phone sends, the gateway
receives and keeps them as long as the job history, and WelsonJS reads them
there. The gateway does not push events; WelsonJS looks for new ones.

```js
phone.setLocationReport({ intervalMinutes: 30, accuracy: "precise" });
phone.setLostMode(true, "This phone is lost", "+82 10-0000-0000");
phone.ring(60);
var page = gw.listEvents(deviceId, { kind: ["location", "sim_changed"], limit: 20 });
// { events: [{ seq, id, deviceId, kind, at, receivedAt, data }], after, nextCursor }
var all = gw.listEvents(null);                      // every phone

var mark = gw.pollEvents().after;                   // from now on
// ... later
var news = gw.pollEvents({ after: mark });          // { events (oldest first), after }
mark = news.after;

gw.watchEvents(function(e) {                        // follow, looking every 5 seconds
    console.log(e.deviceId + " " + e.kind);
    if (e.kind === "unlock_failed") return false;   // false stops
}, { kind: ["unlock_failed", "sim_changed", "script"], timeoutMs: 3600000 });
```

`Genisys.EVENT_KINDS` lists the kinds:

| Kind | Sent when | `data` |
|---|---|---|
| `location` | every `intervalMinutes`, at low battery, in lost mode, or when asked | `reason` (`interval`, `battery_low`, `lost_mode`, `request`), `fix`, battery |
| `sim_changed` | a SIM card is added, removed or swapped | `previous`, `current`, `fix`, battery |
| `unlock_failed` | a wrong PIN, pattern or password | `failedAttempts`, `fix`, battery |
| `started` | the phone restarted, or the app was updated | `reason` (`boot`, `app_updated`), `fix`, battery |
| `power` | the charger was plugged in or out (at most once a minute) | `source` (`ac`, `usb`, `wireless`, `dock`, `none`), battery |
| `script` | a script on the phone called `android.sendEvent(name, value)` | `name`, `value` |
| `ggwave` | the phone heard a message over sound while `ggwaveListen` is on, or played one from its own terminal (`/ggwave send`) or a script run on it | `protocol`, `length`, `text` (UTF-8 text) or `dataBase64`, and `direction: "sent"` for a message played (a message heard has none); a `ggwaveSend` job is not recorded this way |
| `code` | `scanCode` read a QR code or barcode (unless `sendEvent` was false) | `format`, `kind`, `source` (`camera`), `length`, `text` (at most 1500 bytes), `truncated` |

`location`, `sim_changed`, `unlock_failed`, `started` and `power` are sent
only while location reports or lost mode are on; `script`
events whenever a script sends one (30 an hour at most), `ggwave` events
for each message heard or sent from the phone (60 an hour at most), and `code` events for each code
read (60 an hour at most). `fix` is `null` when
no location could be had. The phone keeps events while offline (50 at most,
for 7 days) and sends them in order.

`listEvents(deviceId, opts)` (`deviceId` `null` for every phone) answers
newest first by page; `opts`: `kind` (one or a list), `since`, `until`,
`limit` 1 to 200 (50), `cursor` (`nextCursor` of the page before). With
`after` (a `seq`) it answers only newer events, oldest first, with `more` when
another page waits. Every event has a `seq` that only grows. `pollEvents(opts)`
reads all pages since `after` (`deviceId`, `kind`, `after`, `maxEvents` 1000);
without `after` it answers no events and the newest `seq`. `watchEvents(handler,
opts)` calls `handler` for each new event and waits `intervalMs` (5000, at
least 1000) between looks, until `handler` returns `false`, `timeoutMs` or
`deadline` passes, or `maxEvents` were seen; it answers `{ after, count }`, to
go on later from `after`. A phone handle has the same three for itself.

`listReports` still answers the first three kinds in the shape of earlier
versions (`{ reports, nextCursor }`, `Genisys.REPORT_KINDS`). There is no wipe.

```js
var shot = phone.takePhoto({ maxSide: 1280 });   // or phone.takePhoto({ camera: "back" })
gw.saveStoredFile(phone.deviceId, shot.fileId, "C:\\temp\\" + shot.name);   // or open shot.downloadUrl as an admin

var burst = phone.takePhoto({ camera: "back", count: 5, intervalMs: 2000 });   // five photos, two seconds apart
for (var i = 0; i < burst.photos.length; i++) {
    gw.saveStoredFile(phone.deviceId, burst.photos[i].fileId, "C:\\temp\\" + burst.photos[i].name);
}
```

`takePhoto` takes one photo with the front camera (or the rear one, with `camera: "back"`) and stores it at the
gateway like a file from `downloadFile`: in the private R2 bucket, behind
Cloudflare Access, deleted after `FILE_RETENTION_DAYS` (7 by default). The
phone shows a notice and Android its camera indicator while it is taken, and
it needs **Allow camera** on the phone (and the accessibility service,
to work while the app is in the background). The rear-camera notice says it is
taking a rear-camera photo at the owner's request. With `count` (1 to 10) it
takes that many photos in a row, `intervalMs` apart (1000 by default), keeping
the camera open; the notice shows which photo of how many, each photo is stored
as its own file, and `photos` lists them all. If the burst stops early (the
notice was closed, or the camera or an upload failed), the photos already sent
come back with `stoppedEarly` true. A photo can show whoever holds
the phone or what is around it, so use it only for your own phone, in an emergency.

```js
var rec = phone.recordAudio({ durationSec: 120 });   // 90 seconds when left out, at most 300
gw.saveStoredFile(phone.deviceId, rec.fileId, "C:\\temp\\" + rec.name);
```

`recordAudio` records from the microphone and stores the `.m4a` file the same
way. For the whole recording the phone shows a notice that WelsonJS Genisys is
recording at its owner's request, with the seconds left and a **Stop
recording** button, and Android shows its microphone indicator. If the person
holding the phone stops it, or leaves that screen, what was recorded so far
is sent with `stoppedEarly: true`. It needs **Allow microphone** on the phone
(`PERMISSION_DENIED` until then) and, from the background, the accessibility
service. The job is kept alive for the recording plus a minute. Recording
conversations is restricted by law in many places: use it only for your own
phone, in an emergency.

```js
var vid = phone.recordVideo({ camera: "front", durationSec: 60 });   // rear camera, 90 seconds and sound when left out
gw.saveStoredFile(phone.deviceId, vid.fileId, "C:\\temp\\" + vid.name);
```

`recordVideo` records video from the rear (`camera: "back"`, the default) or
front camera and stores the `.mp4` file the same way. `durationSec` is 5 to
300 (90), `maxSide` 320 to 1920 (1280) and `audio` true (default) or false. A
video is at most 200 MiB. For the whole recording the phone shows a notice
that WelsonJS Genisys is recording video at its owner's request, with the
seconds left and a **Stop recording** button, and Android shows its camera
(and, with sound, microphone) indicator. Stopping it there, or leaving that
screen, sends what was recorded so far with `stoppedEarly: true`. It needs
**Allow camera**, and **Allow microphone** unless `audio` is false
(`PERMISSION_DENIED` until then), and from the background the accessibility
service. The job is kept alive for the recording plus four minutes for the
upload. Use it only for your own phone, in an emergency.

## Revoking a phone

```js
gw.revokeDevice(deviceId);     // or phone.revoke()
```

The device token stops working at once and the phone's waiting jobs are
answered with `UNAUTHORIZED`. The phone stops, forgets its token and shows
that it was revoked. The user can also press **Disconnect** in the app. To
enroll it again, the user signs in again in the app.

## MCP tools

`mcploader.js` offers Android tools through `lib/genisys-mcp.js`. MCP stays on
the WelsonJS side; the phone has no MCP server. The tools are listed only when
`data/genisys.json` names a gateway, and only the ones in its `mcpTools`:

```json
{
    "gateway": "https://genisys.example.com",
    "mcpTools": [
        "android_list_devices",
        "android_ping",
        "android_get_current_window",
        "android_get_ui_tree",
        "android_find_nodes",
        "android_wait_for"
    ],
    "callTimeoutMs": 20000
}
```

The file is read again on every `tools/list` and tool call, so a change needs
no restart. A file that cannot be read or parsed lists no Android tools; the
reason goes to stderr once and comes back from any `android_*` call
(`GenisysMcp.status()` also reports it).

`mcploader.js` answers one message at a time, so a tool call holds the server
until the phone answers. `callTimeoutMs` (default 20000, 1000 to 120000)
bounds that: when it runs out the job is cancelled so it does not run later,
and the error says whether it was stopped in time. `android_wait_for`, `android_get_location`, `android_read_sensor`, `android_fetch`, `android_scan_bluetooth`, `android_scan_wifi`, `android_read_nfc`, `android_get_cell_info`, `android_scan_code`, `android_copy_file` (600 s), `android_download_file` (its `timeoutMs`, 30 minutes by default), `android_evaluate_js`, `android_take_photo`, `android_take_screenshot` and the video, audio and screen recording tools, `android_speak` (when it waits), `android_send_sms` (20 s),
`android_ggwave_send` (30 s) and `android_ggwave_listen` (10 s) get their own wait plus 10 seconds when that is longer than `callTimeoutMs`, so they can hold the server longer.

The checked-in file has no gateway and enables only the tools that read. Add
the tools that act on the phone (`android_click`, `android_long_click`,
`android_focus`, `android_set_text`, `android_scroll`, `android_tap`, `android_swipe`,
`android_global_action`, `android_open_url`, `android_notify`,
`android_cancel_notification`, `android_toast`, `android_speak`, `android_stop_speaking`,
`android_set_clipboard`, `android_launch_app`, `android_vibrate`, `android_wake_screen`,
`android_media_control`, `android_set_volume`, `android_dial`, `android_set_torch`,
`android_ggwave_send`, `android_ggwave_listen`, `android_open_settings`) only if the
MCP client may operate the phone; `android_dismiss_notification` acts on it too.
`android_press_notification_action` presses buttons in other apps' notifications,
which can accept, decline, delete or pay, and `android_open_notification` opens
them: add them only if the MCP client may act for the owner in those apps.
`android_move_file`, `android_copy_file`, `android_make_directory` and
`android_delete_file` (with `recursive`) change the app's own files.
`android_scan_code` opens the camera to read a code someone holds to it, and
`android_get_cell_info` hands over the cells around the phone, which can place
it within a few hundred metres: add them only if that client may see them.
`android_get_sound_status` only reads.
`android_take_photo`, `android_record_audio`, `android_record_video`,
`android_take_screenshot` and `android_record_screen` capture the camera, the
microphone or the screen, and `android_ring`, `android_stop_ring`,
`android_lock_now`, `android_set_lost_mode` and `android_set_location_report`
are for a lost phone: add them only if the MCP client may see and hear through
the phone and act on it in an emergency.
`android_send_sms` sends text messages in the phone owner's name, which reach
other people and may cost money: add it only if the MCP client may do that.
`android_get_clipboard` and `android_find_contacts` hand the clipboard and
other people's contact details to the MCP client: add them only if that client
may see them. `android_get_status`, `android_get_info`, `android_list_apps`,
`android_get_torch` and `android_get_volume` only read. `android_fetch` makes requests from the phone's
network connection and can POST to a site: add it only if the MCP client may
do that. `android_get_events`, `android_list_sensors`,
`android_read_sensor` and `android_read_screen` (the screen's text) are also available.
`android_read_nfc` asks a person at the phone to hold an NFC card or tag to it;
add it only if the MCP client may read such cards. `android_get_location` and
`android_get_recent_sms` hand the phone's location and its text messages to
the MCP client: add them only if that client may see them.
`android_get_recent_notifications` hands over the notifications other apps
show, which hold other people's messages and can hold one-time codes: add it
only if that client may see them.
`android_reply_notification` answers other people's messages in the phone
owner's name through the notification's reply button: add it only if the MCP
client may speak for the owner. `android_get_calendar_events`,
`android_list_calendars` and `android_get_call_log` hand over private plans and
other people's numbers; `android_add_calendar_event` adds to a calendar that may
be shared. `android_read_file`, `android_write_file`, `android_delete_file` and
`android_download_file` reach only the app's own folder and its own files in
Download; without `path`, `android_download_file` stores the file in the
gateway's private R2 bucket instead, behind Cloudflare Access, for 7 days. `android_set_alarm`, `android_set_timer`, `android_set_ringer_mode`,
`android_set_do_not_disturb`, `android_set_system_settings` and `android_evaluate_js` act on the phone; `android_get_next_alarm`,
`android_get_foreground_app` and `android_get_system_settings` only read.
`android_get_network_info` hands over the phone's public IP address and
Cloudflare's estimate of where it is, which can be close to the phone's
location: treat it the same way. Set
`accessClientId` in `data/genisys.json` to the client id of the Access service
token. Its client secret comes from the credential store:
`data/genisys_apikey.txt`, or the Key Vault secret
`genisys-access-client-secret` (provider `genisys` in `data/apikey.json`).

| Tool | Does |
| --- | --- |
| `android_list_devices` | Enrolled devices: ID, name, the account that enrolled it, last seen, revoked. |
| `android_ping` | Agent version and whether the accessibility service is on. |
| `android_get_current_window` | The app in front. |
| `android_get_ui_tree` | The accessibility tree of the screen. |
| `android_find_nodes` | Nodes that match a query. |
| `android_wait_for` | Waits up to 30 s for a node to appear or go away. |
| `android_get_events` | Recent accessibility events, without their text. |
| `android_click`, `android_long_click` | Clicks the node that matches a query. |
| `android_focus` | Gives input focus to the node that matches a query. |
| `android_set_text` | Replaces the text of an editable node. |
| `android_scroll` | Scrolls a node. |
| `android_tap`, `android_swipe` | Taps or swipes with an accessibility gesture, at a node or at screen coordinates. |
| `android_read_screen` | The text that the screen shows, top to bottom; password fields are counted, never read. |
| `android_global_action` | Back, home, recent apps, notifications or quick settings. |
| `android_get_location` | The phone's location, once allowed on the phone. |
| `android_list_sensors`, `android_read_sensor` | The phone's sensors and one reading of a sensor. |
| `android_get_network_info` | Wi-Fi or mobile data, and the phone's public IP, country, city and network (ASN) as the gateway sees them. |
| `android_scan_bluetooth`, `android_scan_wifi` | Nearby Bluetooth devices, and nearby Wi-Fi networks on every band. |
| `android_read_nfc` | Reads an NFC card or tag that someone holds to the phone; never writes to it. |
| `android_scan_code` | Reads a QR code or barcode with the camera; never keeps a picture. |
| `android_get_cell_info` | The carrier, network type, signal and the cells around the phone. |
| `android_get_recent_sms` | Recent text messages, once allowed on the phone. |
| `android_get_recent_notifications` | Recent status-bar notifications (app, time, title, text), once notification access is on for the app. |
| `android_reply_notification` | Answers a notification through its reply button. Reaches whoever sent the message; at most 5 in 10 minutes. |
| `android_dismiss_notification` | Swipes a notification away. |
| `android_press_notification_action`, `android_open_notification` | Presses a notification's button, or opens it; at most 20 in 10 minutes. |
| `android_list_calendars`, `android_get_calendar_events`, `android_add_calendar_event` | Calendars, events in a time range, and a new event, once the calendar is allowed. |
| `android_get_call_log` | Recent calls, once the call log is allowed. |
| `android_list_files`, `android_read_file`, `android_write_file`, `android_delete_file` | Files in the app's own folder or its own files in Download. |
| `android_move_file`, `android_copy_file`, `android_make_directory` | Moves, copies and makes folders there. |
| `android_download_file` | Downloads an https address, with `android_fetch`'s address checks, to the gateway's R2 bucket (no `path`) or to such a file; `maxBytes` (2 GB), `offset` and `length`, and a `truncated`/`partial` mark when only part arrived. |
| `android_list_stored_files` | The files this phone stored at the gateway, with their `downloadUrl`. Reads the gateway only. |
| `android_set_alarm`, `android_set_timer`, `android_get_next_alarm` | Alarms and timers in the clock app, and the next alarm. |
| `android_get_foreground_app` | The app on screen. |
| `android_set_ringer_mode`, `android_set_do_not_disturb` | Ringer mode and Do Not Disturb (needs Do Not Disturb access). |
| `android_get_system_settings` | Brightness, timeout, rotation, airplane, location, Bluetooth, Wi-Fi and the like; only reads. |
| `android_set_system_settings` | Brightness, screen timeout, auto-rotate and the 24-hour clock (needs "Allow changing system settings"). |
| `android_evaluate_js` | Runs JavaScript on the phone with the `android` API, like `evaluate_js` does here (needs "Allow remote scripts"); a script error comes back with its code, stack and console. |
| `android_notify`, `android_cancel_notification` | Shows a notification on the phone, once allowed there, and takes it away by its id. |
| `android_toast` | Shows a short message on the phone's screen. |
| `android_speak` | Reads text aloud on the phone (language, rate, pitch, queue, optional wait). |
| `android_stop_speaking` | Stops speech on the phone. |
| `android_get_clipboard`, `android_set_clipboard` | Reads or replaces the phone's clipboard text. |
| `android_get_status`, `android_get_info` | Battery, storage, screen, ringer and volumes; maker, model, Android and app versions. |
| `android_list_apps`, `android_launch_app` | Apps with a launcher icon, and opens one by package name, or at a screen with a deep link. |
| `android_vibrate`, `android_wake_screen` | Vibrates; turns the screen on without unlocking. |
| `android_find_contacts` | Contacts that match a name, number or email, once allowed on the phone. |
| `android_media_control`, `android_get_volume`, `android_set_volume` | Media keys, and stream volumes (by level or percent). |
| `android_get_sound_status` | Ringer, Do Not Disturb, every stream's volume and mute, vibration and outputs. |
| `android_send_sms` | Sends a text message from the phone, once allowed there. Reaches another person and may cost money. |
| `android_dial` | Opens the dialer with a number; never places the call. |
| `android_set_torch`, `android_get_torch` | Turns the torch on or off, with brightness, a timer and blinking, and reads whether it is on. |
| `android_ggwave_send`, `android_ggwave_listen`, `android_get_ggwave` | Plays a text as a ggwave message over sound; turns listening for them on or off (each message heard becomes a `ggwave` event); reads whether it listens. |
| `android_open_settings` | Opens a settings screen. |
| `android_ring`, `android_stop_ring` | Rings the phone at full alarm volume through silent mode, to find it; stops it. |
| `android_set_lost_mode` | Shows a message and a contact over the lock screen, or takes them away. |
| `android_lock_now` | Locks the screen (device admin, or the accessibility service). |
| `android_set_location_report` | Turns the phone's own location reports on or off (interval, accuracy, low-battery report). |
| `android_get_security_status` | What is turned on for a lost phone. |
| `android_take_photo` | One emergency photo, or `count` (1 to 10) in a row `intervalMs` apart, from the front (default) or rear camera (`camera`), stored in R2; answers each photo's `downloadUrl` in `photos`. Acts on the phone. |
| `android_record_audio` | One audio recording (`durationSec` 5 to 300, 90 by default) stored at the gateway; the phone shows a notice with a Stop button. Acts on the phone. |
| `android_record_video` | One video from the rear (default) or front camera (`durationSec` 5 to 300, 90 by default; `maxSide`; `audio`) stored at the gateway as `.mp4`; the phone shows a notice with a Stop button. Acts on the phone. |
| `android_take_screenshot` | One picture of the whole screen (`format` `jpeg` or `png`, `maxSide`, `quality`, `timeoutMs`) stored at the gateway; needs screen capture turned on in the app. Acts on the phone. |
| `android_record_screen` | One recording of the whole screen (`durationSec` 5 to 300, 90 by default, `maxSide`, `audio` for the phone's own sound) stored at the gateway as an .mp4; needs screen capture turned on in the app (and the microphone allowed for sound). Acts on the phone. |
| `android_list_phone_events` | Events the phone sent on its own (locations, SIM changes, failed unlocks, restarts, the charger, script events), newest first or only those after a `seq`. Reads the gateway only. |
| `android_list_reports` | The phone's location, SIM-change and failed-unlock events in the shape of earlier versions. Reads the gateway only. |
| `android_open_url` | Opens an http or https address in the phone's browser. |
| `android_fetch` | Makes one HTTPS request from the phone, without a browser, and returns status, headers and body. |

A query is an object of the fields above or a string, which means
`{ "text": "..." }`. Every tool takes an optional `deviceId`; when the field is
left out, the only enrolled device is used, and an empty or non-string
`deviceId` is refused. No tool enrolls or revokes devices. A failed job comes back as an
error result such as `Error: NODE_NOT_FOUND: no node matches the query`. Like
every tool result, it passes the LLM guard first, and screen text read from
the phone goes to the MCP client's model.

## Tests

`tests/modules/genisys-tests.js` runs the module against a stand-in gateway:
job envelopes and `_meta`, the method allowlist, polling, failures, refused
jobs, timeouts and the cancel that follows them, lost submit answers,
malformed answers, job history filters, devices and revocation, the Cloudflare Access service
token headers and what Access answers when it refuses them, and that the secret stays out of
objects and errors and off plain http to other hosts. `tests/modules/genisys-mcp-tests.js` checks the MCP tools.

```bash
tests/modules/run-tests.sh genisys genisys-mcp
```
