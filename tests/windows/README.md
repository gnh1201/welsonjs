# Windows COM probe

`com-probe.js` checks `lib/` modules against the real COM objects and programs of Windows, which the Node.js tests in `tests/modules` and `tests/httpserver` replace with stand-ins:

| Area | Checked |
| --- | --- |
| `lib/fsm`, `lib/system`, `lib/wmi` | `require("lib/fsm")`, `getPIDList()` through WMI, `WMI.execQuery()`, `WMI.setClass()` with a method call (`StdRegProv.GetStringValue`, read-only) |
| `lib/task-scheduler` | `connect()` and the root folder (no task is created) |
| `lib/file`, `lib/db` | `writeBinaryFile()`, `blob2Text()` and `saveBlob()` on a fabricated ADODB recordset, and `open()` with a bad connection string (it throws) |
| `lib/shell`, `lib/powershell` | `&` and `|` in a `cmd.exe` argument, `|` in a PowerShell array command, a URL whose U+2019 would end the `-Uri` literal (an injection attempt that must not run), and a malformed `data:` URI |

Run it from the WelsonJS folder on Windows, with `app/assets/js` restored (`restoreAppAssets.ps1`):

```text
cscript app.js tests/windows/com-probe
```

It prints one line per check and `N passed, M failed`, and exits with 1 if a check failed. It changes nothing: it reads, runs echo-like commands, and writes two files in `%TEMP%` that it deletes again. No window is opened and nothing is elevated. The PowerShell checks start `powershell.exe`, and one of them sends a request to `https://127.0.0.1:9/`, where nothing listens.

Not covered: the MSWinsock transport of `lib/httpserver.js` (it needs `MSWINSCK.OCX` and `WelsonJS.ManagedObject`; `tests/httpserver/winsock-e2e.js` runs it against a stand-in), `PowerShell runAs` (it asks for elevation) and `lib/ip-reputation.js` (it needs an AbuseIPDB key).
