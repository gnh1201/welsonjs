# WelsonJS.ManagedObject

Managed Windows COM modules for the [WelsonJS](https://github.com/gnh1201/welsonjs) scripting environment.

**License:** GPL-3.0-only
**Author:** Catswords Research

## Overview

**WelsonJS.ManagedObject** provides managed COM modules for the WelsonJS scripting environment.

The package extends WelsonJS with Windows-specific capabilities such as:

* COM object activation
* Windows dialogs
* Inter-process communication (IPC)
* Mouse and keyboard input simulation
* Window handle manipulation
* Bitmap and image information extraction
* Microsoft Compress (MSCOMP/SZDD) compression and decompression
* Transpilers for other languages, registered per file format with a pinned SHA-256

The managed object functionality is automatically initialized by the WelsonJS `app.js` runtime and is available globally. Users do not need to explicitly create a `WelsonJS.ManagedObject` instance.

## Included Modules

### `WelsonJS.Dialog`

Provides Windows dialog functionality for WelsonJS applications.

Supported operations include:

* `Alert`
* `Confirm`
* `FileDialog`

Example:

```javascript
UseObject("WelsonJS.Dialog", function(dialog) {
    dialog.Alert("boom");
});
```

### `WelsonJS.NamedSharedMemory`

Provides inter-process communication using Windows named shared memory.

Example:

```javascript
var NSM = require("lib/namedsharedmemory");
var mem = new NSM.NamedSharedMemory("MySharedMemory");

if (!mem.writeText("Hello")) {
    console.error(mem.getLastError());
}
console.log(mem.readText());
mem.close();
```

This module can be used when multiple processes need to exchange data through a shared memory region.

* The region is 1024 bytes. Text is stored as UTF-8 with a NUL terminator, so up to 1023 bytes of text fit; longer text is rejected (`false`) instead of being truncated.
* ASCII text is byte-compatible with earlier versions. Data that is not valid UTF-8 is decoded with the system ANSI code page, for compatibility with older writers.
* Methods return `false` (or `""` for reads) on failure; `LastError` describes the cause.
* A mapping stays open in the process until `CloseSharedMemory` is called; the OS frees it after every process has closed it.
* Reads and writes are not synchronized between processes.
* Names prefixed with `Global\` require `SeCreateGlobalPrivilege` (typically administrator or service accounts).

### `WelsonJS.ProcessControl`

Provides Windows process and input-control functionality, including:

* Virtualized mouse input
* Virtualized keyboard input
* Window handle manipulation

Example:

```javascript
UseObject("WelsonJS.ProcessControl", function(processControl) {
    // Control Windows input and windows here.
});
```

### `WelsonJS.BitmapControl`

Provides bitmap and image information utilities.

Supported functionality includes:

* Image size information
* Pixel information extraction
* Bitmap-related utilities

Example:

```javascript
UseObject("WelsonJS.BitmapControl", function(bitmapControl) {
    // Inspect bitmap and image information here.
});
```

### `WelsonJS.MsCompress`

Provides Microsoft Compress (MSCOMP/SZDD) compression and decompression functionality for WelsonJS applications.

This module can be used to work with legacy Microsoft compressed files and SZDD-compressed data.

Example:

```javascript
UseObject("WelsonJS.MsCompress", function(msCompress) {
    // Compress or decompress data here.
});
```

### `WelsonJS.TranspilerService`

Runs the transpilers registered in `transpilers.ini` (one per file format) for `require()` in `app.js`. The service starts no process: it verifies the executable and prepares a plan, `app.js` runs the plan with `WScript.Shell` `Exec`, and the service collects the result. The service, `TranspilePlan` and `TranspileResult` are in `TranspilerService.cs`. The ini text is read by `IniDocument`, which `WelsonJS.ProfileString` (`ProfileStringFile`) also uses: UTF-8, `;` and `#` comments, and every section in file order. A `ProfileString` read or write uses the last section of that name and does not call the Windows profile API.

The configuration is read from `%APPDATA%\WelsonJS\transpilers.ini`, then from `transpilers.ini` in the folder passed to `Initialize` (the folder of `app.js`); a section with the same name in the second replaces the first. There is no run-time registration. `transpilers.example.ini` in the repository root documents the keys and has a pas2js entry (built by [`native/pas2js`](../../pas2js/README.md)); replace its hash with the SHA-256 of your build. `Sha256` accepts a bare hash or a sha256sum line (`<hash>  <name>`).

```ini
[pas2js]
Extensions=.pas,.pp
Executable=native\out\pas2js\x86_64-win64\bin\pas2js.exe
Sha256=7a2d86da9e6f9b01c36e32d631057038ee5107f699918d23caed5a6ef1b9e699  pas2js.exe
Arguments=-Tnodejs -Pecmascript5 -Jc -Jirtl.js "-Fu{sourcedir}" "-FU{outdir}" "-FE{outdir}" "{source}"
Output={outdir}\{name}.js
Timeout=60
Module=pas2js
```

* `Extensions` (one part each, letters, digits and `_`, not `.js`), `Executable` (a local `.exe`, relative to the ini), `Sha256` and `Arguments` are required. `Output` (inside `{outdir}`), `WorkingDirectory` (`{sourcedir}`) and `Timeout` (1 to 600 s, default 60) are optional.
* `app.js` does not read the output of the transpiler while it runs (a failure's output is read afterwards), so a run that writes more than the pipe holds (about 4 KB) waits until its `Timeout`. Keep the messages short, for example with the verbosity options of the transpiler.
* Placeholders: `{source}`, `{sourcedir}`, `{name}`, `{outdir}` (a new empty temporary folder per run), `{output}`, `{exedir}`. An unknown one fails the `Prepare` of that entry.
* `Module` (optional): `pas2js` makes the service return a module whose `main()` runs the program (the last `rtl.run();` becomes `exports.main`; `exports.pas` is the unit table; one line before the module gives it a local `Intl`, the engine's own or a stand-in that only answers `DateTimeFormat().resolvedOptions().locale`, which the pas2js SysUtils reads and the built-in JScript engine lacks). Without it the output is returned as it is. Another value is a configuration error.
* An invalid section is not used, but it keeps its extensions (and those of the section of the same name it replaces), so its files are refused instead of falling back to something unverified. `ConfigErrors` lists the reasons. When a valid section replaces an invalid one of the same name and does not claim an extension that the invalid one did, `ConfigErrors` names the dropped extensions; they are no longer registered.

The steps:

1. **`Prepare(sourcePath, sourceText)`** finds the entry for the extension (a relative path is resolved against the application directory; URLs, `ai:` and UNC paths are refused). It opens every folder of the executable's path and the executable without following reparse points (a link or junction is refused), hashes the executable through that handle and compares it with `Sha256`, and keeps the handles open without delete sharing (the file also without write sharing) until `CollectExec` or `Dispose`, so the verified file cannot be replaced meanwhile. It creates the empty output folder, held open the same way. With `sourceText` (what `app.js` read and checked, `STRICT_INTEGRITY` included) it writes that text as UTF-8 into the folder, holds the copy open without write or delete sharing, compares it with the text, and makes `{source}` the copy, so the transpiler compiles exactly the verified text and not the file read again (`{sourcedir}` is still the folder of the original file, for `-Fu{sourcedir}`); `null` compiles the file in place. It returns a `TranspilePlan`: `Success`, `ErrorMessage`, `Token` (32 random hex digits, accepted once), `CommandLine` (the executable path Windows reports for the handle, quoted; a `%` is refused because `Exec` expands it), `WorkingDirectory`, `TimeoutMilliseconds`, `PollMilliseconds`, `IsTimedOut(elapsed)` and `IsRunning(exec)`. On any failure nothing is left open.
2. **`app.js`** runs `Exec(plan.CommandLine)` in `plan.WorkingDirectory`, closes standard input, and polls `plan.IsRunning(exec)` every `plan.PollMilliseconds`. When `plan.IsTimedOut(elapsed)` is true it calls `Exec.Terminate` and waits up to one second for the process to exit. If the process is still running after that wait, including when `Terminate` throws, it does not call `CollectExec`, leaves the plan held, and throws. If the process exits during the wait, `CollectExec` still runs. An unexpected error before `CollectExec` calls `Dispose(plan.Token)`.
3. **`CollectExec(token, exec, timedOut, startError)`** refuses a process whose `Status` is still 0 and leaves the plan held (so the pinned executable and output folder are not released while it can still write). Otherwise it reads `Status` and `ExitCode` of `exec`, and, only when the run failed (including a timeout once the process has stopped), `StdOut` and `StdErr` (each capped at 64 Ki characters, read after the process ended, outside the service lock, on a worker thread; standard error is read first, then standard output, and the two share one wait of at most 5 s; see the caveat below) for the failure text, reads the output only from the plan's folder (a regular file whose resolved path is inside it, at most 64 MB), applies `Module`, releases the executable and deletes the folder. The result has `Success`, `JavaScript` (the module text, ready for `require()`), `ErrorMessage` and `Diagnostics` (the streams, after a failure only).

`Dispose(token)` gives a plan up (false for an unknown token). At most 8 plans can be open (`OpenPlans`). `Prepare` and `CollectExec` do not throw. `Initialize` and `CollectExec` arguments are always passed in full (wine-mono does not fill in omitted ones).

**Debug events.** The service emits `config loaded`, `config error`, `plan created`, `hash mismatch`, `prepare failed`, `collect`, `cleanup` and `unknown plan token` with source `transpiler` through the [global debug callback](#debug-events). `plan created` names the transpiler and its executable, never the arguments, which may carry secrets.

Not covered:

* Only the executable is verified, not files it loads (`pas2js.cfg`, `rtl.js`, DLLs): keep its folder writable by administrators only.
* Script code in the host can start anything (it has `WScript.Shell`); the plan protects against a replaced executable, not against the script. A process of the same user can redefine a drive letter or edit `%APPDATA%\WelsonJS\transpilers.ini`.
* The transpiler compiles the verified copy of the source, not the file; other files it reads itself (units next to the source, `-Fu` folders, includes) are not verified. No job object: processes the transpiler starts survive the timeout. A transpiler that fills the pipe (a few KB) before it ends waits until the timeout, so keep its messages short (`-v0`). After a failure the streams are read outside the service lock, on a worker thread, so other threads are not blocked on `_lock` while a child still holds the pipe. Standard error is read before standard output, and the two share one wait of at most 5 s, so a blocked standard output cannot use up that wait before the compiler's messages are read. A success never reads them. If a reader cannot be started, the diagnostics say so and the plan is still released. A read that does not return is not cancelled. At most 16 such reads are left running, and a later failure reports that the stream was not read instead of starting another. **Caveat:** on Windows the `WScript.Shell` `Exec` text streams are apartment-bound, so a `Read` that is marshalled back to the host's thread may still block the host, and the 5 s wait then does not help. This is not verified on real Windows (the Mono tests use free-threaded stand-ins and wine-mono cannot read script objects). If the process cannot be confirmed stopped after `Terminate`, `app.js` leaves the plan held (the executable stays pinned until the host exits or the plan is disposed once the process has ended). `Exec` opens a console window under `wscript.exe`. In an HTA without `WScript` the polling is a busy loop.
* A plan that is never collected or disposed holds the executable until the host exits.

```javascript
var service = CreateObject.managed.CreateObject("WelsonJS.TranspilerService", null);   // pass every argument: some COM hosts do not fill in optional ones
service.Initialize("C:\\WelsonJS");
var plan = service.Prepare("C:\\WelsonJS\\hello.pas", null);   // or the text you have read and verified
if (plan.Success) {
    var exec = CreateObject("WScript.Shell").Exec(plan.CommandLine);   // as app.js does, in plan.WorkingDirectory
    exec.StdIn.Close();
    var started = new Date().getTime(), timedOut = false;
    while (plan.IsRunning(exec)) {
        if (plan.IsTimedOut(new Date().getTime() - started)) {
            try { exec.Terminate(); } catch (e) {}
            var stopWait = new Date().getTime();
            while (plan.IsRunning(exec) && (new Date().getTime() - stopWait) < 1000) WScript.Sleep(plan.PollMilliseconds);
            if (plan.IsRunning(exec)) { /* leave the plan held; do not CollectExec */ break; }
            timedOut = true; break;
        }
        WScript.Sleep(plan.PollMilliseconds);
    }
    if (plan.IsRunning(exec)) {
        // Terminate did not stop it: leave the plan held (do not CollectExec or Dispose).
        console.log("still running; plan not collected");
    } else {
        var result = service.CollectExec(plan.Token, exec, timedOut, "");
        console.log(result.Success ? result.JavaScript : result.ErrorMessage + "\n" + result.Diagnostics);
    }
}
```

In `require()` a failed transpile throws (`TRANSPILE ERROR!`) instead of caching an empty module. A registered extension is refused for a remote (`http:`, `https:`, `ai:`) source and for a source that was not loaded or failed `STRICT_INTEGRITY`.

## Usage

`WelsonJS.ManagedObject` is automatically initialized by the WelsonJS `app.js` runtime.

Therefore, applications **do not need to create or load `WelsonJS.ManagedObject` directly**.

Instead, use the global `UseObject` and `CreateObject` functions provided by WelsonJS.

### UseObject

Use `UseObject` to load a WelsonJS module and receive the module instance through a callback.

```javascript
UseObject("WelsonJS.Dialog", function(dialog) {
    dialog.Alert("Hello, WelsonJS!");
});
```

The callback receives the requested module as its argument.

### CreateObject

Use `CreateObject` to create a supported Windows COM object from its ProgID.

```javascript
var object = CreateObject("Some.Component");
```

For example:

```javascript
var object = CreateObject("Some.Component");

if (object) {
    // Use the COM object here.
}
```

`CreateObject` supports ProgID-based COM activation and ByRef argument handling through the managed COM implementation.

### HTML documents (`CreateHtmlDocument`)

On current Windows 11 builds (seen on 26H2, MSHTML 11.00.26100.9818), a new `htmlfile` created by a script host stays `uninitialized`, and `document.write` / `document.open` fail with `0x80040100` ("This command is not supported"), with or without `ManagedObject` and in every document mode. `CreateHtmlDocument(html[, timeoutMilliseconds])` returns an `htmlfile` that has loaded `html` through `IPersistStreamInit` (`InitNew`, then `Load` from a UTF-8 stream), pumping messages on the calling STA thread until `readyState` is `complete` (default 60 s, at most 600 s). The page's scripts run, and `<meta http-equiv="X-UA-Compatible" content="IE=edge">` gives document mode 11 (ES5, `JSON`); no `FEATURE_BROWSER_EMULATION` setting is needed. Add further scripts with a `<script>` element (`text` or `src`): document mode 11 has no `execScript`.

```javascript
var doc = CreateObject.managed.CreateHtmlDocument('<!DOCTYPE html><html><head><meta http-equiv="X-UA-Compatible" content="IE=edge"></head><body></body></html>');
var script = doc.createElement("script");
script.text = "var answer = [20, 1].map(function(x) { return x * 2; }).join('+');";
doc.getElementsByTagName("head")[0].appendChild(script);
console.log(doc.parentWindow.answer);   // 40+2
```

`app.js` (`require._useHtmlDocument`, used by `require._msie9` and `require._modernie` for CoffeeScript, LiveScript, TypeScript and ReScript) uses it when `ManagedObject` is registered and writes the page into a plain `htmlfile` otherwise.

### ByRef arguments (`Wrap` / `ByRef`)

JScript cannot pass arguments by reference. To call a COM method with `ByRef`/`out` parameters (for example `MSWinsock.Winsock` `GetData`, or WMI `StdRegProv` `GetStringValue`), use `lib/managedobject.js`:

```javascript
var ManagedObject = require("lib/managedobject");

// The first ByRef parameter is returned (a ref is inserted if none is passed)
var socket = ManagedObject.create("MSWinsock.Winsock.1");
var data = socket.callByRef("GetData");

// Explicit refs, for any COM object however it was obtained
var reg = ManagedObject.wrap(GetObject("winmgmts:root\\default:StdRegProv"));
var value = ManagedObject.ref();
var rc = reg.invoke("GetStringValue", 0x80000002, "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion", "ProductName", value);
console.log(value.Value);
```

The same is available directly on the managed object:

```javascript
var managed = CreateObject.managed;
var target = managed.Wrap(someComObject);
var output = managed.ByRef();        // or managed.ByRef(initialValue)

target.Call("MethodWithOutParam", "input", output);
console.log(output.Value);           // value written by the callee
```

* `Wrap(obj)` accepts any COM object, however it was obtained: `WScript.CreateObject` (ADO, Scripting, WScript), `GetObject`, or the return value of another call (WMI services, Office collections, Shell folders). Managed (.NET) objects are accepted only if the same `ManagedObject` instance created them.
* `Wrap` adds no tracking reference of its own; see [Releasing COM objects](#releasing-com-objects) for when wrapped COM objects are released. `wrapper.Target` returns the original object.
* There is no limit on the number of arguments: `lib/managedobject.js` passes them as one array through `CallWithArray`.
* `Call(name, args...)`, `CallWithArray(name, array)`, `Get(name)`, and `Set(name, value)` call members through late binding. ByRef values are copied back for both COM and managed targets.
* Failures are reported as COM errors whose message names the ProgID or member; the original HRESULT is preserved.

### Releasing COM objects

COM objects that pass through `WelsonJS.ManagedObject` (created by `CreateObject`, returned by `Call`/`Get`, or passed as arguments) are held by .NET runtime callable wrappers until the .NET garbage collector runs. Because a script host allocates little managed memory, the collector could otherwise stay idle while released COM objects keep their memory and handles.

* A collection runs automatically after every `CollectThreshold` COM objects (default `100`, process-wide; `0` disables it).
* Call `Collect()` (or `require("lib/managedobject").collect()`) after releasing large COM objects, such as after `Excel.Application.Quit()`, to release them immediately.

```javascript
excel.Quit();
excel = null;
CreateObject.managed.Collect();
```

### Debug events

One process-wide debug channel covers every component of this assembly. `ManagedObject.SetDebugCallback(fn, level)` registers a script function (`null` or no argument removes it); `level` is the lowest level delivered (`debug`, the default, `info`, `warn`, `error`). The callback gets `fn(source, level, message, data)`:

| Source | Events |
| --- | --- |
| `managedobject` | `CreateObject` and `CreateHtmlDocument loaded` (debug), `CreateObject failed` / without a ProgID and `CreateHtmlDocument failed` (error), `Wrap` refusing a managed object (warn) |
| `wrapper` | `Call` / `Get` / `Set` failures of a wrapped object (error) |
| `process` | `ProcessControl` `Open` / `Close` failures (warn), no window found (debug) |
| `dialog` | `Dialog` failures, rethrown unchanged (error) |
| `compress` | `MsCompress` `CompressFile` / `DecompressFile` failures (warn) |
| `profile` | `ProfileStringFile` read / write refused and the first `ini` parse error of the file (warn), a file written as UTF-16 because a value is outside its ANSI code page (info) |
| `sharedmemory` | `NamedSharedMemory` failures, also in `LastError` (warn) |
| `rcw` | a COM object collection ran (debug) |
| `transpiler` | the events of `TranspilerService` |

The callback is called synchronously and only on the thread that registered it, never nested. Events from other threads are dropped and counted in `DroppedDebugEvents`; what the callback throws is caught and kept in `LastDebugError`. Emitting never changes a result or an exception. `FormatDebugEvent(source, level, message, data)` returns `[source:level] message: data`, `EmitDebug(source, level, message, data)` emits an event from a script, and `DebugRequested` is true when `WELSONJS_MANAGED_DEBUG` is `1` or `true`. The state is shared by all `ManagedObject` instances, so register once at startup; `app.js` does this in `setupManagedDebug()` when `MANAGED_DEBUG` is `true` (or a level), with `/managed-debug`, or with `WELSONJS_MANAGED_DEBUG=1`:

```javascript
CreateObject.managed.SetDebugCallback(function(source, level, message, data) {
    console.log(CreateObject.managed.FormatDebugEvent(source, level, message, data));
}, "warn");
```

### Choosing Between `UseObject` and `CreateObject`

Use `UseObject` when loading one of the WelsonJS modules provided by this package:

```javascript
UseObject("WelsonJS.Dialog", function(dialog) {
    dialog.Alert("Hello!");
});
```

Use `CreateObject` when creating a COM object by its ProgID:

```javascript
var object = CreateObject("Some.Component");
```

The managed COM bridge is already available globally through the WelsonJS runtime, so there is no need to instantiate `WelsonJS.ManagedObject` explicitly.

## Scope

WelsonJS.ManagedObject provides managed implementations for Windows COM modules used by WelsonJS.

The following modules are included:

| Module                       | Description                         |
| ---------------------------- | ----------------------------------- |
| `WelsonJS.Dialog`            | Windows dialog operations           |
| `WelsonJS.NamedSharedMemory` | Named shared memory IPC             |
| `WelsonJS.ProcessControl`    | Mouse, keyboard, and window control |
| `WelsonJS.BitmapControl`     | Bitmap and image information        |
| `WelsonJS.MsCompress`         | Microsoft Compress / SZDD support   |

WSH-provided `Scripting.*`, `ADODB.*`, and `WScript.*` objects are **not included** in `WelsonJS.ManagedObject` and remain outside the scope of this package.

### Migration from `WelsonJS.Toolkit`

Users of **WelsonJS.Toolkit**, including users of WelsonJS **0.2.7.57 and earlier**, should migrate to **WelsonJS.ManagedObject**.

`WelsonJS.Toolkit` has been superseded by `WelsonJS.ManagedObject`.

The functionality previously provided by `WelsonJS.Toolkit` has been migrated to managed COM modules included in this package. New applications should use `WelsonJS.ManagedObject` instead of `WelsonJS.Toolkit`.

If migration is difficult due to compatibility requirements, you can use the `WelsonJS.Legacy.Cipher` and `WelsonJS.Legacy.Toolkit` ProgIDs, which provide compatibility with the existing APIs.

### Migration summary

| Legacy                           | Replacement                  |
| -------------------------------- | ---------------------------- |
| `WelsonJS.Toolkit`               | `WelsonJS.ManagedObject`     |
| Native/legacy COM modules        | Managed COM modules          |
| Legacy Toolkit-based integration | `UseObject` / `CreateObject` |

The migration is intended to provide a cleaner managed implementation while maintaining compatibility with the Windows COM-based architecture used by WelsonJS.

## Requirements

* Windows
* WelsonJS
* Windows COM / ActiveX support

Because these modules interact with Windows-specific COM and system APIs, they are intended for Windows environments.

## Compatibility

WelsonJS.ManagedObject is designed specifically for the **WelsonJS scripting environment** and its Windows ECMAScript/WSH-based execution model.

Applications migrating from `WelsonJS.Toolkit` should verify their existing module usage and COM registration after migration.

## Developer

**Namhyeon Go**
Open-source Software Maintainer
**Catswords Research**

Contact: [gnh1201@catswords.re.kr](mailto:gnh1201@catswords.re.kr)

**#OPENTOWORK**

## Project

* GitHub: https://github.com/gnh1201/welsonjs
* Package: `WelsonJS.ManagedObject`

## License

WelsonJS.ManagedObject is distributed under the **GNU General Public License v3.0 only (GPL-3.0-only)**.

See the [`LICENSE`](LICENSE) file for the complete license text.
