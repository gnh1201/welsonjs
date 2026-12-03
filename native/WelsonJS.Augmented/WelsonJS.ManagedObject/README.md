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

Prepares and checks the transpilers registered in `transpilers.ini`, one per file format, and reads back the JavaScript they generate. The service does not start any process itself: `app.js` runs the verified plan with `WScript.Shell` `Exec` and hands the result back. `require()` in `app.js` uses it for a local file whose extension is registered; for other files, or when the assembly is not registered, `require()` keeps its built-in transpilers.

The configuration is read only from `%APPDATA%\WelsonJS\transpilers.ini` and `transpilers.ini` in the WelsonJS folder (the directory passed to `Initialize`). A section in the WelsonJS folder replaces the section with the same name in `%APPDATA%`. There is no method to register a transpiler at run time: every executable comes from these files with its hash. `transpilers.example.ini` in the repository root documents the keys and has a pas2js 3.3.1 entry (Object Pascal to ES5, built from source by [`native/pas2js`](../../pas2js/README.md)); its hash is that of a reference build, so replace it with the SHA-256 that `build-pas2js.ps1` prints for your build (the script installs Free Pascal itself when it is missing):

```ini
[pas2js]
Extensions=.pas,.pp
Executable=out\pas2js\x86_64-win64\bin\pas2js.exe
Sha256=7a2d86da9e6f9b01c36e32d631057038ee5107f699918d23caed5a6ef1b9e699
Arguments=-Tnodejs -Pecmascript5 -Jc -Jirtl.js "-FU{outdir}" "-FE{outdir}" "{source}"
Output={outdir}\{name}.js
Timeout=60
Module=pas2js
```

* `Extensions`: one part each (`.pas`, not `.tar.gz`), ASCII letters, digits and `_`; `.js` cannot be registered.
* Placeholders: `{source}`, `{sourcedir}`, `{name}` (file name without the extension), `{outdir}` (a new, empty temporary folder for the run), `{output}` and `{exedir}`. An unknown placeholder is a configuration error.
* `Output` must be inside `{outdir}`: `{outdir}\...` or a path relative to `{outdir}` (without `..`). So a file left by an earlier or a concurrent run is never read.
* `Module` (optional) names how the service turns the output into a module before it is returned; without it the output is the module text as it is. The supported value is `pas2js` (the last `rtl.run();` becomes `exports.main`, and `exports.pas` is the unit table). An unknown `Module` is refused when the configuration is loaded.

Configuration errors never make a format fall back to something else:

* `Sha256` is required. An entry without a valid hash, with an unknown placeholder, a bad `Output` or `Module`, or with an executable that is not a local `.exe` (UNC, `\\?\`, `http:` and the like are refused) is not usable, but it still claims its extensions, so the file is refused. `ConfigErrors` and `List()` show the reason.
* An invalid section that replaces a section of the same name keeps the extensions of the one it replaces (even when its own `Extensions` is missing), and an extension claimed by an invalid section is not handed to a later valid one.

A transpile has three steps:

1. **`Prepare(sourcePath, debugCallback)`** (service). It finds the entry for the extension and checks everything before anything runs:
   * Every folder of the executable's path and the executable itself are opened without following reparse points. A symbolic link, junction or other reparse point anywhere in the path (below the drive root) is refused.
   * The executable is hashed through its handle and compared with `Sha256` (case-insensitive, in constant time). On a mismatch nothing is prepared and nothing is left open.
   * The handles **stay open until `Collect` or `Dispose`**: the folders without delete sharing and the executable with read sharing only, so none of them can be renamed, moved, deleted or (the executable) written while the plan is open. Reading and running the file are still possible.
   * The path in the plan is the one Windows reports for the open handle (`GetFinalPathNameByHandle`, Windows Vista and later; the configured path before that).
   * The placeholders are expanded, the working directory must exist, and a new, empty output folder (`{outdir}`, under `%TEMP%\welsonjs-transpile`) is created and held open without delete sharing. A command line that contains `%` is refused, because `Exec` expands `%NAME%`.
   * A path that is not already a drive path is resolved against the application directory passed to `Initialize` (the folder of `app.js`), so `app.js` can pass the file name as `require()` received it.
   * It returns a `TranspilePlan`: `Success`, `ErrorMessage`, `Token` (32 random hexadecimal digits, accepted once), `Transpiler`, `Module`, `Executable`, `Sha256`, `ArgumentCount` / `GetArgument(i)` / `Arguments` (an array; in JScript `new VBArray(plan.Arguments).toArray()`), `CommandLine` (the quoted executable and arguments), `WorkingDirectory`, `OutputDirectory`, `OutputPath`, `TimeoutMilliseconds` (`Timeout` seconds, default 60, at most 600), `PollMilliseconds` (50), `IsTimedOut(elapsed)`, `IsRunning(exec)` and `MaxOutputChars` (65536).
2. **Run** (`app.js`). `WScript.Shell` `Exec(plan.CommandLine)` with `plan.WorkingDirectory` as the current directory (restored right after), no `cmd.exe`; standard input is closed; `plan.IsRunning(exec)` is polled every `plan.PollMilliseconds` and the process is stopped with `Exec.Terminate` when `plan.IsTimedOut(elapsed)` is true. `app.js` does not build failure text, read the streams or cap them.
3. **`CollectExec(planToken, exec, timedOut, startError)`** (service). The token must be one that `Prepare` returned and that was not used. `startError` is why `Exec` itself failed; `timedOut` is true when `app.js` stopped the process. The service reads `Status`, `ExitCode`, `StdOut` and `StdErr` from `exec` (after an optional `Refresh()` for a stand-in), builds the failure text (a start error, a timeout, a missing exit code, a bad `Status`, a non-zero exit, or a missing output file), and caps each stream at 64 Ki characters. The generated file is read only when the exit code is 0 and there is no failure, only from the plan's `OutputPath`, which must be a regular file inside the plan's folder (no reparse point in between, and on Windows the handle's final path must be inside the folder's final path), at most 64 MB. When the entry has a `Module`, that text is shaped (for `pas2js`, the Pascal module form) so `result.JavaScript` is ready for `require()` to evaluate. Then the executable is released and the folder deleted, and a `TranspileResult` is returned. `Collect(token, exitCode, stdout, stderr, failure)` remains for tests that already have those values.

`Dispose(planToken)` gives a plan up (releases the executable and deletes the folder) and returns `false` for an unknown token. At most 8 plans can be open at a time, and a plan that was neither collected nor disposed 60 seconds after its timeout is given up by the next `Prepare`. `OpenPlans` counts the open plans.

Pass every argument: some COM hosts (wine-mono) do not fill in an omitted optional argument, so `app.js` calls `Prepare(filename, null)` and always passes the four arguments of `CollectExec`.

**Debug callback.** A script function can receive debug events: pass it as the second argument of `Prepare` (it then also gets the events of that plan's `Collect` or `Dispose`), or set it for every call with `SetDebugCallback(fn)` (`null` removes it). It is called as `fn(level, message, data)` with `level` `debug`, `info`, `warn` or `error`, for events such as `config loaded`, `config error`, `format matched`, `output folder created`, `hash verified`, `hash mismatch`, `plan created`, `prepare failed`, `collect`, `output read`, `transpile failed`, `unknown plan token`, `stale plan given up`, `plan disposed` and `cleanup`. The rules:

* Events are collected while the service works and delivered at the end of the call, outside its lock, synchronously on the calling thread. A callback set with `SetDebugCallback` is called only on the thread that set it (the script's STA thread), never from another thread.
* A JScript function arrives as an `IDispatch` object and is called through its default member, `InvokeMember("[DISPID=0]", BindingFlags.InvokeMethod, ...)` on .NET 2.0 and later; a runtime without that (wine-mono) gets the same call through `IDispatch::Invoke`.
* A callback that calls the service again does not get the events of the inner call (no nested delivery).
* Whatever the callback throws is caught (a `TargetInvocationException` is unwrapped) and kept in `LastCallbackError` as `<type>: <message>`; it never changes a result.

In `app.js` a small callback prints `FormatDebugEvent(level, message, data)` (`[transpiler:<level>] <message>: <data>`) with `console.log`, or `console.warn` for `warn` and `error`. It is set when `TRANSPILER_DEBUG` at the top of `app.js` is `true`, when the script is started with `/transpiler-debug`, or when `DebugRequested` is true (`WELSONJS_TRANSPILER_DEBUG` is `1` or `true`).

What this does not cover (residual risks):

* Only the executable is verified. Files it loads or reads itself, such as DLLs next to it, its configuration or runtime files (`pas2js.cfg` and `rtl.js` in the example), are not; keep the whole folder where only administrators can write.
* The service verifies the file at the plan's path and keeps it from being replaced until `Collect`; it does not see what `app.js` starts. Script code in the same host can start anything anyway (it has `WScript.Shell`), so the plan protects against a replaced executable, not against the script itself.
* The checks bind the path to the file, not the drive letter to the volume: a process of the same user can redefine a drive letter (`subst`, `DefineDosDevice`) for its session. Such a process can also change `%APPDATA%\WelsonJS\transpilers.ini`, so the hash protects against a replaced executable, not against code that already runs as the user.
* The source file is read again by the transpiler after `app.js` has loaded (and, with `STRICT_INTEGRITY`, checked) it, so a source changed in between is transpiled as changed.
* No job object: `Exec.Terminate` stops the transpiler, not processes it started. A child that is still running after the timeout keeps running.
* `CollectExec` reads the pipes only after the process has ended (reading a pipe in JScript would block and defeat the timeout). `Exec` gives the process pipes with small buffers (a few KB): a transpiler that writes more than that while it runs waits for the pipe and is stopped at the timeout (reduce its messages, for example `-v0` for pas2js), and a process it left running that holds the pipes makes the read wait.
* `Exec` starts a console program in a new console window when the host is `wscript.exe` or `mshta.exe` (`cscript.exe` shares its console). The current directory of the host is changed for the moment of the `Exec` call. The process inherits the environment and the inheritable handles of the host.
* In a host without `WScript` (HTA), the polling waits with a short busy loop.
* A plan that is never collected or disposed keeps the executable and the output folder held until a later `Prepare` gives it up or the host exits.

```javascript
var service = CreateObject.managed.CreateObject("WelsonJS.TranspilerService");
service.Initialize("C:\\WelsonJS");
service.SetDebugCallback(function(level, message, data) { console.log(level, message, data); });
if (service.HasExtension(".pas")) {
    var plan = service.Prepare("C:\\WelsonJS\\hello.pas", null);
    if (plan.Success) {
        var shell = CreateObject("WScript.Shell");
        var previous = shell.CurrentDirectory;
        shell.CurrentDirectory = plan.WorkingDirectory;
        var exec = shell.Exec(plan.CommandLine);
        shell.CurrentDirectory = previous;
        exec.StdIn.Close();
        var started = new Date().getTime(), timedOut = false;
        while (plan.IsRunning(exec)) {
            if (plan.IsTimedOut(new Date().getTime() - started)) { exec.Terminate(); timedOut = true; break; }
            WScript.Sleep(plan.PollMilliseconds);
        }
        var result = service.CollectExec(plan.Token, exec, timedOut, "");
        console.log(result.Success ? result.JavaScript : result.ErrorMessage + "\n" + result.Diagnostics);
    } else {
        console.log(plan.ErrorMessage);
    }
}
```

`Prepare`, `CollectExec` and `Collect` do not throw. The result has `Success`, `JavaScript`, `ErrorMessage`, `Diagnostics` (notes and the transpiler's output), `ExitCode` (from the process, or -1 without a plan), `Transpiler` (the section name) and `Module`. `List()` returns one line per entry: name, extensions, executable and `ok` or the error, separated by tabs. `ConfigFiles` lists the files that were read.

In `require()`, a failed transpile throws (`TRANSPILE ERROR!`) instead of returning an empty module, so nothing is cached and a later `require()` tries again. A registered extension is refused for a remote (`http:`, `https:`, `ai:`) source and for a source that was not loaded or failed the integrity check (`STRICT_INTEGRITY`).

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
