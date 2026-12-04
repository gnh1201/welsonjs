# Tests for the transpiler service and the app.js runner (#586)

These tests check `WelsonJS.TranspilerService` (`native/WelsonJS.Augmented/WelsonJS.ManagedObject/TranspilerService.cs`) and the transpile code in `app.js`, with a real pas2js, without a Windows machine.

| File | What it is |
|---|---|
| `run-tests.sh` | Builds and runs both parts below. |
| `TranspilerServiceTests.cs` | Mono tests. They drive the service against a real pas2js: `transpilers.ini` parsing, the SHA-256 pin, `Prepare` / `CollectExec` / `Dispose`, the held copy of the source, output confinement, `Module` shaping, the debug callback, the stream handling. |
| `app-transpile-harness.js` | Node.js. Runs the real `require()` and `setupManagedDebug()` of `app.js` with a mocked service and a mocked `WScript.Shell` `Exec`. |
| `DialogStub.cs` | Replaces `Dialog.cs`, which needs WinForms. |

## Prerequisites

* Linux (the tests use POSIX paths and symbolic links).
* `mono-mcs` and `mono-runtime` (Debian/Ubuntu: `sudo apt-get install mono-mcs mono-runtime`).
* Node.js.
* A pas2js made by `native/pas2js/build-pas2js.sh` (by default `native/out/pas2js/<platform>`), or any folder with `bin/pas2js` and `bin/pas2js.cfg` next to its `rtl` and `packages` folders.

## Run

```bash
native/pas2js/build-pas2js.sh          # once, if there is no pas2js yet
native/pas2js/tests/run-tests.sh [--pas2js-dir <dir>] [--work-dir <dir>]
```

The work folder (by default `native/out/pas2js/tests`) is deleted and made again on every run; the script refuses to delete a folder that it did not make. It exits with 0 when every check passed. The Mono part prints `<n> passed, <m> failed` and the name of each failed check; the Node.js part prints one line per check.

The Mono tests copy pas2js to the work folder, compute its SHA-256 and write a `transpilers.ini` with that pin, so they do not need any fixed hash. They run with `XDG_CONFIG_HOME` pointing into the work folder, so the real user configuration is never read.

## Not covered

* **Windows.** The Mono tests stand in for `WScript.Shell` `Exec` with plain objects, and the Node.js harness mocks the service. Nothing here runs the built-in JScript engine, the real COM registration, a real `WshScriptExec`, or the reparse point and file handle checks that depend on NTFS. In particular the stream-read caveat in `ManagedObject/README.md` (the WSH `TextStream` is apartment-bound, so a read marshalled back to the host thread may still block it) cannot be tested here.
* **Wine end-to-end.** A Wine run of the service and `app.js` under `wine cscript` was done by hand during development, but it needs a Wine prefix with a manual COM registration and a shim for `WshScriptExec`; it is not portable enough to commit, so it is out of scope for this folder.
* **The pas2js build and the samples:** `native/pas2js/run-poc.sh` covers those (compile the samples, run them on Node.js, check for ES3).
