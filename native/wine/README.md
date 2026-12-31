# WelsonJS on Linux with Wine and Windows Server LTSC 2025

[한국어](README_KO.md)

This folder runs the WelsonJS Windows Script Host runtime on Linux. It does not replace WelsonJS on Windows. It builds a 64-bit Wine prefix, fills that prefix with native components taken from Microsoft's `mcr.microsoft.com/windows/server:ltsc2025` container, and starts `app.js` with one command:

```bash
welsonjs-wine app.js helloworld
welsonjs-wine app.js helloworld.coffee
welsonjs-wine app.js helloworld.ts
```

The Windows binaries are extracted on the machine that runs `setup.sh`. They are not stored in this repository.

Tracked in [#652](https://github.com/gnh1201/welsonjs/issues/652) and [#654](https://github.com/gnh1201/welsonjs/issues/654).

## What was verified

Host: Linux x86_64, `wine-12.0-rc3` (WineHQ `wine-devel` `12.0~rc3~trixie-1`, commit `c8cb72863a2413b76c292ed9f2bd79cfcd1ecb32`), a 64-bit `WINEPREFIX`. Image: `mcr.microsoft.com/windows/server:ltsc2025`, OS build `10.0.26100.34034`. WelsonJS itself was not modified.

> **Note:** `wine-12.0-rc3` is a **release candidate**, not a final stable Wine release. Wine 11+ removed the separate `wine64` loader in favor of a single `wine` binary.

Unmodified `app.js` finished with exit code 0 on both engines:

| Entry | `jscript.dll` (`classic`, 10.8) | `jscript9Legacy.dll` (`jscript9`, 11.0) |
| --- | --- | --- |
| `app.js helloworld` | Pass | Pass |
| `app.js helloworld.coffee` | Pass | Pass |
| `app.js helloworld.ts` | Pass | Pass |

Also verified on that prefix:

- `WScript.Echo`, `StdIn` / `StdOut` / `StdErr`, `WshShell.Exec` stdout and `ExitCode`, `FileSystemObject`, `Dictionary`, and `ADODB.Stream` (UTF-8 and `euc-kr` / `ks_c_5601-1987` once native `mlang.dll` is present).
- `MSXML2.ServerXMLHTTP` and `WinHttp.WinHttpRequest`.
- .NET Framework 4.8 (`SHA256Managed`, `UTF8Encoding`) and Windows PowerShell 5.1 (`1+1` returns `2`).
- `WelsonJS.ManagedObject.CreateHtmlDocument` (`IPersistStreamInit`): DOM, `parentWindow.JSON`, `eval`, and inline script. `WelsonJS.Dialog` returns `Confirm result: true`.
- Korean UI and text: `WelsonJS.Dialog` and GDI `TextOut` render Hangul with Malgun Gothic and Gulim; `CreateHtmlDocument` round-trips Korean `title`, `innerText`, and `JSON` on both engines. `cscript` stdout keeps Hangul when `LANG=ko_KR.UTF-8` (CP949 bytes) or when started with `//U` (UTF-16LE).

`cscript.exe` can still return exit code 0 after a JScript runtime error. Check the output, not only the exit code.

## Files

| File | Contents |
| --- | --- |
| `commit.txt` | The Wine commit that is patched, as a full 40-character SHA. |
| `version.txt` | `12.0-rc3`, the pinned Wine release (release candidate). |
| `source-pins.txt` | Repository, tag, commit, and version. `setup.sh --build-wine` checks `git rev-parse HEAD` against the commit. |
| `image.txt` | Container image, platform, and the OS build used in the verification. |
| `patches/0001-ntdll-ltsc2025-exports.patch` | The Wine source changes. Applied on top of `commit.txt`. |
| `patches/0002-d2d1-coincident-bezier-performance.patch` | Stops Wine's `d2d1` path geometry realization from exploding on coincident bezier segments, which stalled the HTA GUI for seconds on mouse movement. |
| `tools/patch_ntdll.py` | Adds missing exports into private copies of prebuilt Wine 12.0-rc3 `ntdll.dll` (8 LTSC 2025 exports) and `rpcrt4.dll` (`RpcBindingCreateW`). |
| `tools/embed_mui.py` | Copies `en-US/mshtml.dll.mui`'s `.rsrc` section into `mshtml.dll`. |
| `tools/redir_imports.py` | Points `urlmon.dll`'s two missing API-set imports at `shell32.dll`. |
| `tools/extract_image.py` | Reads a container tar from stdin and writes only the paths in `image/files.txt`. |
| `tools/reg_utf16.py` | Rewrites a `.reg` file as UTF-16 LE for `wine regedit`. |
| `reg/` | Lockdown zones, the zone feature flag, JScript engine selection, .NET 4.8, PowerShell, and Korean fonts. |
| `setup.sh` | Pulls the image, prepares the prefix, and registers COM. |
| `bin/welsonjs-wine` | The launcher. |
| `lib/` | Shared shell, the `ntdll` bind-mount, the Wine source build, and the `d2d1.dll`-only build. |
| `tests/run-tests.sh` | `py_compile`, the PE unit tests, `bash -n`, shellcheck, and `git apply --check` when `WINE_SRC` is set. |

## Why each piece is here

Wine's own `jscript.dll`, `scrrun.dll`, `wshom.ocx`, and `msado15.dll` leave several calls that WelsonJS uses as `E_NOTIMPL`: `WScript.StdIn` / `StdOut` / `StdErr`, `WshExec.ExitCode`, the `pipestream` read and write methods, and `ADODB.Stream` load and save. Server Core and the full Server image of the same OS build contain the native binaries. The full Server image also contains the Trident stack (`mshtml.dll` 11.0.26100.34029) and the fonts. Every Server Core file used for the earlier WSH tests is present in `windows/server:ltsc2025` with the same contents, so the script pulls that one image.

### `ntdll` exports ([#654](https://github.com/gnh1201/welsonjs/issues/654))

Wine 12.0-rc3's PE `ntdll.dll` does not export several functions the native LTSC 2025 stack imports (`RtlGetSuiteMask`, `NtQuerySecurityAttributesToken`, `RtlQueryPackageClaims`, `RtlQueryFeatureConfiguration`, `RtlRegisterFeatureConfigurationChangeNotification`, `RtlIsMultiSessionSku`, `NtQueryWnfStateData`, and `NtUpdateWnfStateData`). The loader aborts on the first missing one.

| Export | Who imports it | Result |
| --- | --- | --- |
| `RtlGetSuiteMask` | `iertutil.dll`, `urlmon.dll` | Returns `0x110` (`VER_SUITE_SINGLEUSERTS \| VER_SUITE_TERMINAL`). |
| `NtQuerySecurityAttributesToken` | `srpapi.dll` (`SrpGetEnterpriseIds`) | Returns `STATUS_NOT_IMPLEMENTED` (`0xC0000002`). |
| `RtlQueryPackageClaims` | `jscript9.dll`, while a script runs inside an `htmlfile` document | Returns `STATUS_NOT_FOUND` (`0xC0000225`), the same result Wine's `RtlQueryPackageIdentity` already returns for a token that is not a packaged app. |

`WINEDLLOVERRIDES` and a copy in the prefix do not affect `ntdll`. Wine maps that DLL from its own `x86_64-windows` directory. Two ways to supply the exports:

1. **Source build** (`setup.sh --build-wine`). Fetches the pinned commit, applies `patches/0001-ntdll-ltsc2025-exports.patch`, and installs Wine into `native/out/wine/wine-install`. The system Wine is not replaced.
2. **Prebuilt Wine 12.0-rc3** (the default, e.g. WineHQ `wine-devel` under `/opt/wine-devel/bin/wine`). `tools/patch_ntdll.py` writes the same leaf stubs (`mov eax, imm32; ret`) into private copies of `ntdll.dll` and `rpcrt4.dll` (`RpcBindingCreateW`, needed when `wineboot.exe` loads native `wininet.dll`). `lib/with-ntdll.sh` bind-mounts those copies over the system files inside a user and mount namespace (`unshare -Urm`). System files are not modified. The network namespace is not isolated, so HTTP modules can use the host network.

The prebuilt helpers were checked against Wine 12.0-rc3's DLL layouts (free space in `.text`/`.edata` and exact function prologues; byte-pattern patchers fail loudly on mismatch). A different Wine build can fail those checks; install the pinned `12.0-rc3` package or use `--build-wine`.

### `LdrLoadAlternateResourceModule` and `mshtml.dll.mui`

`mshtml.dll` from this image is a language-neutral binary. The `RT_STRING` resources that `CMediaElement` loads (`LoadStringW` ids `0x340`, `0x30b`, `0x30c`, `0x301`, `0x302`, `0x371`) live in `en-US\mshtml.dll.mui`. Wine 12.0-rc3 still exports `LdrLoadAlternateResourceModule` as `@ stub` in `dlls/ntdll/ntdll.spec`. Current Wine `master` still has that stub. `LoadStringW` therefore returns 0, `createElement("video")` and `createElement("audio")` fail with `0x8000ffff`, and the combined script in `app.js` (core-js, html5shiv, modernizr, and the CoffeeScript or TypeScript compiler) stops before the compiler runs.

A source change that only makes the stub return a failure status would not load the strings. A real MUI loader has to search language directories, honor the fallback list, and pair with `LdrUnloadAlternateResourceModule`. That was not what the verification ran, and it is larger than the three leaf exports.

The verified fix is `tools/embed_mui.py`. It appends the MUI `.rsrc` section to `mshtml.dll` and points the resource data directory at it. `LoadStringW` then finds the strings in the DLL itself. `setup.sh` always does this. The Wine patch does not change `LdrLoadAlternateResourceModule`.

### `urlmon.dll` API sets

Native `mshtml.dll` needs native `urlmon.dll` (Wine's builtin `urlmon.dll` is missing ordinal 520). That `urlmon.dll` imports:

- `api-ms-win-shell-namespace-l1-1-0.dll` (`SHParseDisplayName`)
- `api-ms-win-core-commandlinetoargv-l1-1-0.dll` (`CommandLineToArgvW`)

Wine 12.0-rc3 still has no such forwarders. Both functions are exported by Wine's `shell32.dll`. `tools/redir_imports.py` rewrites those two import names in place. The replacement has to be no longer than the original name.

### First `htmlfile` call and `0x8000ffff`

On the first `CoCreateInstance` of `htmlfile` (`{25336920-03F9-11CF-8FD0-00AA00686F13}`), native `mshtml.dll` opens `HKLM\Software\Microsoft\Windows\CurrentVersion\Internet Settings\Lockdown_Zones`. A default Wine prefix does not have that key. The DLL then checks `FEATURE_IGNORE_ZONES_INITIALIZATION_FAILURE_KB945701` and, when that is unset, returns `0x8000ffff`. A second call in the same process can succeed because the failed first attempt still marks the process as initialized. `app.js` does not retry, so `helloworld.coffee` and `helloworld.ts` failed on the first call.

`reg/lockdown_zones.reg` is the export of zones `0` through `4` from the LTSC 2025 `SOFTWARE` hive. Zone `4` in that export ends at `Icon` and does not include `LowIcon` or `PMDisplayName`. `setup.sh` imports it. It also sets `FEATURE_IGNORE_ZONES_INITIALIZATION_FAILURE_KB945701` for `cscript.exe` and `wscript.exe` (`reg/feature_zones.reg`). Either one is enough; both are applied.

### `d2d1` path geometry performance

Native `mshtml.dll` draws CSS `border-radius` borders as Direct2D path geometries. Some of them, for example a panel header with rounded top corners and no top border, contain quadratic bezier segments that lie exactly on top of each other. In Wine 12.0-rc3, `d2d_geometry_intersect_bezier_bezier()` records an intersection in every subdivision leaf of such a coincident pair, which splits two segments into about a thousand. `d2d_geometry_resolve_beziers()` then keeps splitting the overlapping control triangles. One `ID2D1GeometrySink::Close` call can take 0.5 to 1.8 seconds, and every hover or repaint repeats it, so mouse movement and the next keystrokes stall for seconds.

`patches/0002-d2d1-coincident-bezier-performance.patch` skips coincident bezier pairs in the intersection search, ignores coincident control triangles and disjoint bounding boxes in the overlap check, stops splitting sub-pixel slivers, and drops the zero-width slivers that reverse coincident pairs form. With it, no `Close` call on the WelsonJS HTA pages takes more than 1 ms, and the rendered pages are pixel-identical.

`setup.sh --build-wine` applies every file in `patches/`. The default path uses the prebuilt WineHQ package, and `tools/build_hta_shims.py` copies that package's `d2d1.dll` into the prefix as `d2d1_wine.dll`, which the `d2d1.dll` proxy loads. After that copy, `setup.sh` runs `lib/build-d2d1.sh`, which builds only `d2d1.dll` from the pinned source with `patches/` applied and installs it as `d2d1_wine.dll`. This needs `git`, `x86_64-w64-mingw32-gcc`, and Wine's `widl` and `winegcc`. If the pinned source is not already in the work directory, the script fetches the `wine-12.0-rc3` tag.

The tools for this extra build are optional. `lib/build-d2d1.sh` checks for all of them before fetching or building. If a tool is missing, the Wine source cannot be fetched (for example while offline), or the build fails, `setup.sh` prints a highlighted warning saying that the d2d1 performance patch was not applied and that the UI will be slow. It names the missing tool or failed step and repeats the warning at the end of setup. Setup then continues with the d2d1.dll copied from the Wine in use (the stock WineHQ d2d1.dll on the default path). Install the missing tool or fix the reported error and re-run `setup.sh` to install the patched d2d1.dll. Without `x86_64-w64-mingw32-gcc`, setup also skips the HTA shims (`tools/build_hta_shims.py`), so there is no `d2d1.dll` proxy or `d2d1_wine.dll` and the HTA viewers use Wine's builtin d2d1.dll; install it for the HTA GUI.

### Engine selection

`HKLM\Software\Policies\Microsoft\Internet Explorer\Main\JScriptReplacement`:

- `0` uses classic `jscript.dll` (10.8). This is the default.
- `1` uses `jscript9Legacy.dll` (11.0), which is the Windows Server 2025 default.

`welsonjs-wine --engine classic|jscript9` writes the value before it starts `cscript`.

### Other native pieces

| Piece | Why |
| --- | --- |
| `mlang.dll` and `en-US\mlang.dll.mui` | ADO accepts `euc-kr` / `ks_c_5601-1987`. Without it, `SHELL.exec` and several modules return empty. |
| `msado15.dll`, `msdart.dll` in `Program Files\Common Files\System\ADO` | Native ADO looks for that directory with that casing. Copies also go in `system32` so the DLL override can find them. |
| `reg.exe` | Wine's `reg.exe` rejects some of the command lines `lib/registry.js` builds. |
| .NET Framework 4.8 (`Framework64\v4.0.30319`, `assembly\GAC_64`, `assembly\GAC_MSIL`), `mscoree.dll`, CLR CRT DLLs, `OnlyUseLatestCLR=1` | `SHA256Managed`, `UTF8Encoding`, and `WelsonJS.ManagedObject`. `cscript` loads `System` and `System.Windows.Forms` from the GAC. v2.0 and v3.5 assemblies roll forward to CLR 4. |
| `WindowsPowerShell\v1.0` and the PowerShell engine keys | `lib/powershell`. |
| `wininet.dll` | `UrlCacheRetrieveEntryFile` is missing from Wine 12.0-rc3's builtin. |
| `srpapi.dll`, `msIso.dll`, `wkscli.dll` | Imported by the native MSHTML stack. |
| `jscript9.dll` registered with `regsvr32` | Script inside `CreateHtmlDocument`. |
| Korean and UI fonts, `FontLink\SystemLink`, `FontSubstitutes` | Hangul in dialogs and GDI. `batang.ttc`, Gungsuh, and `ngulim.ttf` are not in this image; the substitute names still point at the faces that are. |
| Additional system fonts (`reg/system_fonts.reg`) | `marlett.ttf` draws the scrollbar and combo-box (`<select>`) arrows in user32 and comctl32; without it those arrows are empty boxes. Setup also copies `symbol.ttf`, `wingding.ttf`, `webdings.ttf`, Times New Roman and the bold/italic faces of Arial, Courier New and Consolas, `seguisym.ttf`, `seguihis.ttf`, `segmdl2.ttf`, `segoeicons.ttf`, `msgothic.ttc`, `simsun.ttc`, and Verdana, Georgia, Trebuchet MS, Comic Sans MS and Impact, which mshtml and page CSS can ask for. They are listed as `optional` in `image/files.txt`, so an extract made before they were added still provisions with `--skip-extract` and setup warns; a normal rerun extracts the image again when `image/files.txt` changed after the extraction. The fonts are copied from the user's image at setup time and are not committed. |

`dispex.dll` is copied and overridden. `setup.sh` does not run `regsvr32` on it: `wineboot -i` already registers its proxy/stub CLSID, and native `DllRegisterServer` page-faults on Wine. Setup also sets `HKCU\Software\Wine\WineDbg\ShowCrashDialog` to 0 and adds `winedbg.exe=d`, so a crash cannot leave a headless run waiting on the debugger dialog. `msxml6.dll` is left to Wine.

Native `cscript.exe` needs a window station. Without one it exits with `Initialization of the Windows Script Host failed. (Invalid window handle.)`. The launcher uses `xvfb-run -a` when `DISPLAY` is unset or `--headless` is set. Before it starts, it runs `wineserver -k` for the selected prefix, so any Wine process already using that prefix is stopped.

## Setup

Requirements for the default path: Wine 12.0-rc3 (`wine`), `python3`, `tar`, `sha256sum`, `readlink`, `timeout` (coreutils; not needed with `--timeout 0`), `xvfb`, and `unshare` (util-linux). `curl` is needed when `crane` or the fallback Roslyn compiler must be downloaded. `unzip` is needed only for that fallback compiler. `xdotool` lets the launcher accept the `Confirmation` dialog in `helloworld` (Alt+Y). `ko_KR.UTF-8` is needed for Hangul on a redirected console.

`crane` is used to export the image. If it is not on `PATH`, `setup.sh` downloads crane v0.22.1 into the work directory and checks its SHA-256.

```bash
native/wine/setup.sh --install-launcher
```

That command:

1. Exports `mcr.microsoft.com/windows/server:ltsc2025` (`windows/amd64`) to a temporary tar, then keeps only `image/files.txt`. Hardlinks, including nested ones, are written as regular files, and the archive's filename casing is preserved. A rerun reuses this extract while the image name stays the same, even if the registry moved the tag to a newer image; delete `native/out/wine/image` to extract it again.
2. Creates a 64-bit prefix at `$XDG_DATA_HOME/welsonjs/wine-prefix` (or `~/.local/share/welsonjs/wine-prefix`). The prefix is outside the repository. `setup.sh` refuses a prefix inside the git tree. `wineboot -i` runs with `WINEDLLOVERRIDES=mscoree,mshtml=` before any native DLL is copied, so Wine writes `Internet Settings\Zones` and `ZoneMap` and does not open the Mono or Gecko installer.
3. Copies the DLLs, embeds the MSHTML resources, redirects the `urlmon.dll` imports, and patches `ntdll.dll` when using a prebuilt Wine.
4. Imports the registry files, registers the COM servers, registers `mscorlib.dll` so `System.Security.Cryptography.SHA256Managed` and `System.Text.UTF8Encoding` resolve, builds `WelsonJS.ManagedObject.dll` with Roslyn (`/langversion:7.3`; the image `csc.exe` only accepts C# 5), and registers it with `RegAsm.exe /codebase`. Registration runs with `WINEDLLOVERRIDES=mscoree=n;urlmon,wininet=b`, because native `urlmon` and `wininet` import API sets Wine does not implement. `--managed-object-dll` registers a DLL you already built.
5. Runs a one-line `cscript` smoke test.
6. Symlinks `~/.local/bin/welsonjs-wine` when `--install-launcher` is set.

Useful options:

```bash
native/wine/setup.sh --help
native/wine/setup.sh --prefix "$HOME/welsonjs-wine" --engine classic
native/wine/setup.sh --wine-bin /opt/wine-devel/bin/wine
native/wine/setup.sh --build-wine --jobs "$(nproc)"
native/wine/setup.sh --skip-extract          # reuse native/out/wine/image
native/wine/setup.sh --managed-object-dll /path/to/WelsonJS.ManagedObject.dll
native/wine/setup.sh --force                 # delete a prefix this script created
```

`--build-wine` needs Git, a C toolchain, `flex`, `bison`, and the libraries Wine's `configure` asks for. It builds a 64-bit Wine (`--enable-archs=x86_64` on Wine 11+, using the single `wine` binary). Work files go to `native/out/wine/` (gitignored).

The image is several gigabytes compressed. The extract keeps the framework tree, the .NET GAC, PowerShell, and the listed DLLs and fonts, not the whole container. The temporary tar is deleted after extraction and needs free space for the uncompressed image. An existing extract is reused only when it was produced from the same image and platform and already contains `GAC_64` and `GAC_MSIL`.

Roslyn comes from the .NET SDK when `dotnet` and `Roslyn/bincore/csc.dll` are installed. Otherwise `setup.sh` downloads `Microsoft.Net.Compilers` 4.2.0 and runs that `csc.exe` under Wine. Setup stages the compiler beside symlinks of the framework DLLs, and a Roslyn DLL keeps its name when the framework or the GAC has the same file.

`app/assets/js` is not in git. Restore it with `restoreAppAssets.ps1` before `app.js` can load core-js and the compilers. The launcher warns when that directory has no core-js file.

## Launcher

```bash
welsonjs-wine --engine classic app.js helloworld
welsonjs-wine --engine jscript9 app.js helloworld.coffee
welsonjs-wine --engine jscript9 app.js helloworld.ts
welsonjs-wine --locale ko_KR.UTF-8 app.js helloworld
welsonjs-wine --prefix "$HOME/welsonjs-wine" --headless --timeout 180 app.js helloworld
```

From a checkout, without installing the symlink:

```bash
native/wine/bin/welsonjs-wine app.js helloworld
```

The working directory becomes the repository root, so `app.js` and `lib/` resolve. Flags:

| Flag | Meaning |
| --- | --- |
| `--engine classic\|jscript9` | `JScriptReplacement` 0 or 1. Default is the value `setup.sh` recorded. |
| `--prefix PATH` | `WINEPREFIX`. `WELSONJS_WINEPREFIX` is the other way to set the default. |
| `--headless` | Always use `xvfb-run -a`. This is also automatic when `DISPLAY` is unset. |
| `--display` | Use the current `DISPLAY` and do not start Xvfb. |
| `--locale NAME` | `LANG` and `LC_ALL`. When omitted, `ko_KR.UTF-8` is used if that locale exists. |
| `--timeout SECONDS` | Stop `cscript` after this many seconds. Default 180. `0` waits. A nonzero timeout needs the `timeout` command from coreutils. |
| `--no-auto-dialog` | Do not send Alt+Y to a window titled `Confirmation`. |
| `--debug` | Do not force `WINEDEBUG=-all`. |

`helloworld.js` calls `WelsonJS.Dialog.Confirm`. Under Xvfb nobody can click Yes, so the launcher sends Alt+Y to that window when `xdotool` is installed. It does this only on the private Xvfb display, which is used with `--headless` or when `DISPLAY` is unset, so it cannot approve a `Confirmation` window of another application on your desktop. On the desktop, click Yes yourself. `--no-auto-dialog` leaves the dialog up.

## Checks

```bash
native/wine/tests/run-tests.sh
WINE_SRC=/path/to/wine-12.0-rc3 native/wine/tests/run-tests.sh
```

The unit tests build tiny PE files. They do not download Windows or run Wine. `WINE_SRC` must be a git checkout that contains the commit pinned in `commit.txt`; the script archives that commit and runs `git apply --check` on the patch.

## Known limitations

- 64-bit only. The prefix is `WINEARCH=win64`, and `--build-wine` passes `--enable-win64`.
- `wine-12.0-rc3` is a release candidate. The prebuilt DLL patches match Wine 12.0-rc3's PE layout and function prologues (and fail loudly on mismatch). Other builds should install the pinned `12.0-rc3` package or use `--build-wine`.
- Both paths need user namespaces (`unshare -Urm`). The prebuilt Wine path bind-mounts the patched `ntdll.dll`, and both paths bind-mount the patched `wbemprox.dll`. `--build-wine` skips only the `ntdll.dll` mount. Some Ubuntu builds need `kernel.apparmor_restrict_unprivileged_userns=0`.
- `dispex.dll` is not registered with `regsvr32`. The DLL is still copied and overridden.
- Headless `powershell.exe` can return empty when its console host asks for a font (`UpdateLocaleSpecificFont`). `lib/powershell` was verified through `cmd /c` redirection.
- `ADODB.Stream` accepts `utf-8`, `euc-kr`, `ks_c_5601-1987`, and `iso-2022-kr`. It does not accept the names `cp949` or `x-windows-949`.
- With `LANG=C.UTF-8`, redirected `cscript` stdout replaces Hangul with `?`.
- Prefix `ACP` and `HKCU\Control Panel\International` stay `en-US`, so the default ANSI code page of the prefix is unchanged.
- Wine Gecko is not installed. HTML goes through native `mshtml.dll`.
- `cscript` exit code 0 does not mean the script had no runtime error.

## HTA GUI viewers (`mshta.exe` and `welsonjs-hta`)

`setup.sh` extracts the original Windows Server LTSC 2025 `mshta.exe` and `msls31.dll` alongside native `mshtml.dll`, imports `reg/mshtml_gpu.reg` (`FEATURE_GPU_RENDERING=1`) and `reg/hta_zones.reg` (Zone 0 scripting/ActiveX policy and `FEATURE_LOCALMACHINE_LOCKDOWN=0` for the HTA viewers), patches private bind-mounted copies of Wine's `ntdll.dll` (prebuilt Wine only; `--build-wine` patches the source instead), `kernelbase.dll`, `kernel32.dll`, and `d3d11.dll`, and (when `x86_64-w64-mingw32-gcc` is installed) compiles three small native shims (`ext-ms-win-shell32-shellfolders-l1-1-0.dll`, an ordinal-preserving `shlwapi.dll` proxy exporting `PathFileExistsAndAttributesW`, and a `d2d1.dll` proxy implementing `ID2D1Geometry::CombineWithGeometry` so IE9 rounded panels, input borders, and buttons render cleanly).

`bootstrap.js` looks for `bin\x86\welsonjs-hta.exe`, then `bin\x64\welsonjs-hta.exe`, then `bin\x64\welsonjs-hta-mshtml.exe`, and falls back to `mshta.exe`, passing an absolute path to `app.hta`. `welsonjs-wine` also maps drive `W:` to the parent directory of the repository, so the checkout is `W:\<repo-name>` and native `urlmon.dll` classifies `file:///W:/<repo-name>/app.hta` as Zone 0 (My Computer) even when the checkout lives on a separate Linux mount point under `Z:`.

To cross-compile the 64-bit `welsonjs-hta` MSHTML viewer on Linux with MinGW-w64 (without modifying the `native/yaww` submodule in place):

```bash
native/wine/tools/build-welsonjs-hta.sh
```

The script stages `native/welsonjs-hta` and `native/yaww` into the work directory, fetches pinned ReactOS ATL headers, applies three minimal MinGW/Wine compatibility adjustments (`yaww/cmake/ChakraCore.cmake` allowing MinGW, `yaww/webview_chakra.hpp` out-of-line default constructor for GCC, and `yaww/webview.hpp` tolerating `READYSTATE_UNINITIALIZED` and Wine ATL's missing `IAxWinHostWindow`), and installs `welsonjs-hta.exe`, `welsonjs-hta-mshtml.exe`, `ChakraCore.dll`, and `webview.js` into `bin/x64/`.

Note: those three `native/yaww` adjustments should be upstreamed to the `yaww` repository if native MinGW/Wine builds are desired without staging.

## Updating the pins

1. Set `commit.txt`, `source-pins.txt`, and `version.txt` together. The commit is the peeled `wine-12.0-rc3` tag (`git ls-remote` of `refs/tags/wine-12.0-rc3^{}`), not the tag object.
2. Refresh `patches/0001-ntdll-ltsc2025-exports.patch` if the context in `ntdll.spec`, `version.c`, or `rtl.c` moved, and `patches/0002-d2d1-coincident-bezier-performance.patch` if `dlls/d2d1/geometry.c` moved. Check them with `WINE_SRC=... native/wine/tests/run-tests.sh`.
3. If the prebuilt helper is still required, confirm Wine's `ntdll.dll` still has room in `.text` and `.edata`. The stub immediates live in `tools/patch_ntdll.py` (`DEFAULT_EXPORTS`) and must match the C functions in the patch. Also verify the Wine 12.0-rc3 workarounds (`tools/patch_kernelbase.py` `VirtualProtect` `PAGE_WRITECOPY` normalization, `rpcrt4.dll` `RpcBindingCreateW`, and `tools/d2d1_proxy.c` `CombineWithGeometry` — Wine 12.0-rc3 already implements `AddArc` and `ID2D1GeometryGroup` fill modes natively).
4. Point `image.txt` at the image you actually ran, and keep `reg/lockdown_zones.reg` in step with that image's `Lockdown_Zones` key if you re-export it.

## License

WelsonJS is GPL-3.0-or-later. The added Wine functions in the patch follow Wine's LGPL-2.1-or-later so they can be offered upstream.

Windows binaries, fonts, and the .NET Framework come from Microsoft's container image. You download them by running `setup.sh`. This repository does not redistribute them. Microsoft's license for Windows and the container image applies to those files on your machine.
