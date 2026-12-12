# Runtime diagnostics (doctor)

`examples/doctor.js` checks the Windows environment WelsonJS runs in and prints a report you can paste into a bug report. The checks are implemented in `lib/doctor.js`.

```text
cscript app.js examples/doctor                  readable summary
cscript app.js examples/doctor --json           JSON output
cscript app.js examples/doctor --skip-launcher  do not probe WelsonJS.Launcher
```

Run it from the WelsonJS folder. `app.js` prints its banner and loads the script before the checks start, so `--json` writes the JSON document after that banner: take the output from the first line that is `{`. Loading the script needs `ADODB.Stream`; if it cannot be created, `app.js` stops before the doctor runs, and that failure is the finding to report.

## What it checks

| Group | Checks |
| --- | --- |
| Runtime | WelsonJS version (`package.json` in the working directory, or next to `app.js`), script host (`cscript.exe`/`wscript.exe`), JScript engine version, process architecture and WOW64, administrator privileges (`warn` when it cannot be determined). |
| Windows | OS name, version and build (WMI, with a registry fallback), ANSI/OEM code page and locale. |
| Core COM | `WScript.Shell`, `Scripting.FileSystemObject`, `ADODB.Stream`, `htmlfile`, `MSXML2.XMLHTTP` and `WinHttp.WinHttpRequest.5.1`, WMI (`winmgmts:`). |
| Optional | `WelsonJS.ManagedObject` (warns if only the deprecated `WelsonJS.Toolkit` is registered), an HTTP service at the launcher's `http://localhost:3000/` (1 second timeout per step; `ok` for a 2xx answer, `warn` for another status; it shows that something answers there, not that it is the launcher), `curl`, `python` and `adb` in `PATH` (directories on a network share or a mapped network drive are skipped). |

Each check reports one of these statuses:

- `ok`: available and working.
- `warn`: works, but worth attention (for example only one HTTP component, or a skipped check).
- `missing`: not installed, not registered or not found.
- `error`: the check itself failed unexpectedly; the detail shows the error.

Optional components being `missing` is normal when you do not use them.

## Safety

- Read-only: the checks only create COM objects, run WMI queries, read registry values and test whether files exist. Nothing is written to the registry, the file system or the system configuration, and there is no option that changes anything.
- The only network access is the WelsonJS.Launcher probe, a single `GET` to the local launcher URL. It follows no redirect and never sends Windows credentials, and the report names only `http://host:port`, not the path or query. Use `--skip-launcher` to turn it off.
- Directories in `PATH` given as a network path (`\\server\share`) or on a mapped network drive are not checked. A local folder that is a junction or symbolic link to a network share is checked, and Windows then connects to that share.
- A WMI query has no timeout: if the WMI service hangs, the run waits for it.
- The report never includes API keys, tokens, credentials, environment variable dumps, user names or user paths. For programs found in `PATH` only the file name is shown, not the directory.
- Every check runs in its own `try`/`catch`, so a missing component, a broken COM registration, low privileges or a machine without network access is reported as a status instead of stopping the run.
- `lib/doctor.js` is written for legacy JScript (ES3) and does not depend on a JSON polyfill.

## Using it from code

```js
var DOCTOR = require("lib/doctor");
var result = DOCTOR.diagnose({ skipLauncher: true });
console.log(DOCTOR.formatText(result));
```

`diagnose(options)` returns a plain object: `tool`, `version`, `createdAt`, `summary` (counts per status) and `checks`, a list of `{ id, category, name, status, detail }`. `formatText(result)` and `formatJSON(result)` turn it into text or JSON. Options: `skipLauncher` (boolean), `launcherUrl` (a `http://localhost` or `http://127.0.0.1` URL, with or without a path; default `http://localhost:3000/`) and `launcherTimeout` (milliseconds for each step of the probe: resolve, connect, send and receive; default 1000).
