# Runtime diagnostics (doctor)

`examples/doctor.js` checks the Windows environment WelsonJS runs in and prints a report you can paste into a bug report. The checks are implemented in `lib/doctor.js`.

```text
cscript app.js examples/doctor                  readable summary
cscript app.js examples/doctor --json           JSON output
cscript app.js examples/doctor --skip-launcher  do not probe WelsonJS.Launcher
```

## What it checks

| Group | Checks |
| --- | --- |
| Runtime | WelsonJS version (`package.json`), script host (`cscript.exe`/`wscript.exe`), JScript engine version, process architecture and WOW64, administrator privileges. |
| Windows | OS name, version and build (WMI, with a registry fallback), ANSI/OEM code page and locale. |
| Core COM | `WScript.Shell`, `Scripting.FileSystemObject`, `ADODB.Stream`, `htmlfile`, `MSXML2.XMLHTTP` and `WinHttp.WinHttpRequest.5.1`, WMI (`winmgmts:`). |
| Optional | `WelsonJS.ManagedObject` (warns if only the deprecated `WelsonJS.Toolkit` is registered), WelsonJS.Launcher at `http://localhost:3000/` (1 second timeout), `curl`, `python` and `adb` in `PATH`. |

Each check reports one of these statuses:

- `ok`: available and working.
- `warn`: works, but worth attention (for example only one HTTP component, or a skipped check).
- `missing`: not installed, not registered or not found.
- `error`: the check itself failed unexpectedly; the detail shows the error.

Optional components being `missing` is normal when you do not use them.

## Safety

- Read-only: the checks only create COM objects, run WMI queries, read registry values and test whether files exist. Nothing is written to the registry, the file system or the system configuration, and there is no option that changes anything.
- The only network access is the WelsonJS.Launcher probe, a single `GET` to the local launcher URL. Use `--skip-launcher` to turn it off.
- The report never includes API keys, tokens, credentials, environment variable dumps, user names or user paths. For programs found in `PATH` only the file name is shown, not the directory.
- Every check runs in its own `try`/`catch`, so a missing component, a broken COM registration, low privileges or a machine without network access is reported as a status instead of stopping the run.
- `lib/doctor.js` is written for legacy JScript (ES3) and does not depend on a JSON polyfill.

## Using it from code

```js
var DOCTOR = require("lib/doctor");
var result = DOCTOR.diagnose({ skipLauncher: true });
console.log(DOCTOR.formatText(result));
```

`diagnose(options)` returns a plain object: `tool`, `version`, `createdAt`, `summary` (counts per status) and `checks`, a list of `{ id, category, name, status, detail }`. `formatText(result)` and `formatJSON(result)` turn it into text or JSON. Options: `skipLauncher` (boolean), `launcherUrl` (a `http://localhost` or `http://127.0.0.1` URL, default `http://localhost:3000/`) and `launcherTimeout` (milliseconds, default 1000).
