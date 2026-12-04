# pas2js for WelsonJS

[한국어 문서](README_KO.md)

This folder is the first step of the Pascal-to-JavaScript work in [#586](https://github.com/gnh1201/welsonjs/issues/586): **option B**, "pas2js as an external build-time tool", with the measurements of the PoC (proof of concept) the issue asks for. It builds [pas2js](https://wiki.freepascal.org/pas2js) (the Free Pascal project's Object Pascal to JavaScript transpiler, 3.3.1) from source, at pinned upstream commits, and on Windows puts the WelsonJS version information and icon into `pas2js.exe`. `app.js` uses the result once it is registered in `transpilers.ini`: `cscript app.js helloworld.pas` then compiles the file with this pas2js and runs it like the other transpiled languages ([Running a `.pas` file](#running-a-pas-file-with-appjs)). The decision between options A, B, C and F in #586 is still open, because it depends on the customer's answers; pas2js is not bundled, and the compiler is not hosted in-process (option A).

This is not [#416](https://github.com/gnh1201/welsonjs/issues/416) (a Pascal application that hosts WelsonJS). Here the Pascal source is translated into JavaScript.

## Files

| File | Purpose |
| --- | --- |
| `fpc-installers.sha256` | The official Free Pascal 3.2.2 Windows installers that `build-pas2js.ps1` downloads when there is no suitable FPC: sha256sum lines (`<hash>  <filename>`) plus `# url` and `# version` comments (freepascal.org, then SourceForge). `sha256sum -c fpc-installers.sha256` checks a download. |
| `source-pins.txt` | The upstream sources: the pas2js repository and commit (RTL and packages), the FPC source repository and commit (the compiler: `utils/pas2js`, `packages/pastojs`, `fcl-passrc`, `fcl-js`, `fcl-json`, and `rtl.js`), and the version those sources declare. |
| `build-pas2js.ps1` | Windows: fetches the pinned sources, builds `pas2js.exe` with the WelsonJS resource into `out\pas2js\x86_64-win64` (or `i386-win32`), compiles `samples\poc.pas` as a smoke test, and prints the SHA-256 for `transpilers.ini`. |
| `build-pas2js.sh` | The same for Linux (`x86_64-linux`, `aarch64-linux`), and a cross build of `pas2js.exe` (`--target x86_64-win64` or `i386-win32`) when an FPC cross compiler is installed. It builds into `out/`, but when FPC is missing or too old it installs the distribution's `fpc` package with the package manager, as root or through `sudo` ([Installing Free Pascal](#installing-free-pascal)). |
| `resources/welsonjs-pas2js.rc.in` | The Windows resource: `VERSIONINFO` (description "WelsonJS Pascal-to-JavaScript transpiler (pas2js)", product name, version, pinned commits, copyright and license of the Free Pascal team) and the icon of `WelsonJS.Launcher` (`native/WelsonJS.Augmented/WelsonJS.Launcher/favicon.ico`). The scripts fill in the `@...@` values from `source-pins.txt`. |
| `resources/welsonjsres.pas` | A unit with only `{$R welsonjs-pas2js.res}`. fpc loads it before the uses clause of the unmodified `pas2js.pp` (`-FaWelsonJSRes`), which links the resource into `pas2js.exe`. |
| `run-poc.sh` | Compiles every `samples/*.pas` (`-Pecmascript5 -Tnodejs`, one `.js` file with `rtl.js` inside), runs it on Node.js, compares the output with `samples/<name>.expected.txt`, and runs `check-es3.js`. |
| `check-es3.js` | Lists what a generated `.js` file needs beyond ES3 (see [What the output needs](#what-the-output-needs-beyond-es3)). |
| `../../helloworld.pas` | The Pascal counterpart of `helloworld.ts`, `helloworld.ls` and the other language examples in the repository root. |
| `samples/poc.pas`, `samples/poc.expected.txt` | An ObjFPC program (records, a class with a property, a loop, `TStringList`, string functions, an exception) and its expected output. |

The sources and the build go to `out/` (ignored by git) and are not committed. A decision on shipping the compiler (and its license notice) belongs to option A.

## Build

Requirements: git 2.25 or later and [Free Pascal](https://www.freepascal.org/download.html) 3.2.2 or later, which the scripts install when it is missing ([below](#installing-free-pascal)). On Windows the build also uses the `windres.exe` and `fpcres.exe` that the FPC installer puts next to `fpc.exe`. Upstream's `make all` (fpmake) is not used, so FPC's `make.exe` is not needed: the scripts call `fpc` for `pas2js.pp` with the same unit folders as upstream's `fpmake.pp`, because fpmake also builds other tools and cannot add the resource.

```powershell
powershell -ExecutionPolicy Bypass -NoProfile -File native\pas2js\build-pas2js.ps1 [-OutDir <dir>] [-Target auto|x86_64-win64|i386-win32] [-Fpc <fpc.exe>] [-FpcOption <option>,...] [-Windres <windres.exe>] [-Force] [-NoSmokeTest]
```

```bash
native/pas2js/build-pas2js.sh [--out-dir <dir>] [--target <cpu-os>] [--fpc <path>] [--fpc-option <option>]... [--windres <path>] [--force] [--no-smoke-test]
native/pas2js/run-poc.sh [--pas2js-dir <dir>] [--out-dir <dir>]
```

What the scripts do:

1. **Sources.** `out/pas2js/src/pas2js` (sparse: `packages/`) and `out/pas2js/src/fpc` (sparse: the five folders above) are blob-less git checkouts fetched at the pinned commits (`git fetch --depth 1 origin <commit>`). The build stops unless `git rev-parse HEAD` equals the pin and the checkout has no changes or untracked files, and unless `VersionMajor.VersionMinor.VersionRelease` in `pas2jscompiler.pp` equals `version` in `source-pins.txt`. A later run reuses the checkouts.
2. **Compiler.** fpc must be 3.2.2 or later (and on Windows have `windres.exe` and `fpcres.exe`) and must be able to compile for the target (checked with a small probe program). `-Target auto` in the PowerShell script builds `x86_64-win64` when FPC can (the 64-bit FPC, or the 32-bit FPC with its x86_64 cross add-on) and otherwise `i386-win32`, and says so; a 32-bit `pas2js.exe` runs on 64-bit Windows too. The pinned source folders are the first `-Fu` folders, and the build stops if a compiler unit (`pas2jscompiler`, `fppas2js`, `pasresolver`, `pparser`, `jswriter`, `fpjson`, ...) was not compiled from them, so an older precompiled pastojs of the FPC installation cannot slip in.
3. **Resource (Windows targets).** `welsonjs-pas2js.rc` is written into the build folder from the template, next to a copy of the icon, compiled with windres to `welsonjs-pas2js.res`, and linked through `welsonjsres.pas`. No upstream file is changed or copied.
4. **Output.** `out/pas2js/<target>/` holds `bin/pas2js[.exe]`, `bin/pas2js.cfg` (the settings of upstream's fpmake config for this layout), `packages/` (the RTL and package sources; pas2js has no precompiled units), `rtl/rtl.js`, `LICENSE`, `COPYING.txt` and `BUILDINFO.txt` (pins, target, FPC version, SHA-256). It is assembled in a staging folder and replaces the previous one only when complete. A run is skipped when `BUILDINFO.txt` records the same pins, target, FPC version and resource files (`-Force` / `--force` rebuilds).
5. **Hash.** The script prints the SHA-256 of the compiler and the `Executable=` and `Sha256=` lines for `transpilers.ini`. The hash belongs to this build: with the same FPC installation the build is repeatable (two builds gave the same bytes), but another FPC version or build of FPC gives another file. So register the hash of your own build; the one in `transpilers.example.ini` is the reference build described under [Installing Free Pascal](#installing-free-pascal).

To cross-compile `pas2js.exe` on Linux, build an FPC cross compiler (for example `make crossall crossinstall OS_TARGET=win64 CPU_TARGET=x86_64 INSTALL_PREFIX=<dir>` in the FPC 3.2.2 source), install a windres (`binutils-mingw-w64-x86-64` or `binutils-mingw-w64-i686`), and pass the Windows units:

```bash
PATH=<dir>/lib/fpc/3.2.2:$PATH native/pas2js/build-pas2js.sh --target x86_64-win64 --fpc-option "-Fu<dir>/lib/fpc/3.2.2/units/x86_64-win64/*"
```

To compile a file by hand:

```
mkdir -p out/pas2js/poc   # pas2js does not create the output folder
pas2js -Tnodejs -Pecmascript5 -Jc -Jirtl.js -FUout/pas2js/poc -FEout/pas2js/poc native/pas2js/samples/poc.pas
```

`-Tnodejs` or `-Tbrowser` (the default) selects the host the RTL assumes, `-Pecmascript5` (the default) or `-Pecmascript6` the language level, `-Jc` one output file, and `-Jirtl.js` puts the RTL into it.

### Installing Free Pascal

If no suitable FPC is found, the scripts install one (a flag turns that off: `-NoInstallFpc` / `--no-install-fpc`). Nothing is installed when `-Fpc` / `--fpc` names a compiler: it is used as it is, or the script stops.

**Windows (`build-pas2js.ps1`).** It looks, in this order, at `-Fpc`; `fpc.exe` on `PATH`; `-FpcDir`; `C:\FPC`, `C:\lazarus\fpc` and `%ProgramFiles%\FPC` (the highest version first), and takes the first that is 3.2.2 or later, has `windres.exe` and `fpcres.exe`, and can compile for the target. If there is none, it prints what it is going to do and then:

1. downloads the official installers pinned in `fpc-installers.sha256`: `fpc-3.2.2.i386-win32.exe` (51 MB) and, unless `-Target i386-win32` was asked for, the `x86_64-win64` cross add-on `fpc-3.2.2.i386-win32.cross.x86_64-win64.exe` (39 MB), from `downloads.freepascal.org`, then the SourceForge mirror. The file is standard sha256sum format (`sha256sum -c` checks a download); the URLs are `# url` comments. The Free Pascal project publishes no checksums for them, so the SHA-256 values in the file were computed from the downloads; both match the MD5 that SourceForge lists, and the SourceForge and freepascal.org copies are byte-identical. A file is run only if its SHA-256 matches (it is checked again right before the run); a download that does not match is deleted and the next mirror is tried (the script stops when no mirror gives a verified file); the file is hashed once more through a handle that stays open until the installer ends, and a mismatch then deletes it and stops the script.
2. runs each installer silently (`/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP- /DIR=<FpcDir>`), with the components `base`, `binutils`, `units` and `utils` (the compiler, `windres.exe`, the units, and `fpcres.exe`, which links the version resource) and the `createcfg` task (`fpc.cfg`), without the IDE, documentation, demos, file associations and desktop icon. About 720 MB are installed.
3. uses that `fpc.exe` and its `windres.exe`.

*Location.* The default is `%ProgramFiles%\WelsonJS\fpc\3.2.2` (`-FpcDir` changes it), not the repository's `out/`: the installer runs elevated and puts its `bin` folder on the `PATH` of the machine, so the folder must be one that only an administrator can change (a folder in the user's profile on the machine `PATH` would let that user's programs run in other accounts; the script warns when `-FpcDir` is inside the profile). Every checkout shares one install, and cleaning `out/` does not delete a 720 MB toolchain. A path with a space was tested under Wine (a profile name such as `John Smith`); `C:\FPC\3.2.2`, the installer's own default, avoids such questions.

*Administrator rights.* The official installers are Inno Setup 5.6 packages that ask for administrator rights, and the command line has no switch to avoid that (a per-user mode exists only in Inno Setup 6). Windows therefore shows a UAC prompt, and declining it stops the script with a message. The installers also add `<FpcDir>\bin\i386-Win32` to the `PATH` of the machine and register one uninstall entry (shared by all Free Pascal installers, so another FPC installation's entry is replaced; the script warns about this). `<FpcDir>\unins000.exe` removes the installation. This is why a user who prefers not to install anything this way should install FPC themselves (for example into a portable folder) and pass `-Fpc`, or use `-NoInstallFpc`.

*Reference build.* The hash in `transpilers.example.ini` (`7a2d86da9e6f9b01c36e32d631057038ee5107f699918d23caed5a6ef1b9e699`, x86_64-win64) is the `pas2js.exe` that these installers produce for the pins in `source-pins.txt` (built with `fpc.exe` run under Wine; the build does not depend on the folder it is made in). A `pas2js.exe` cross-compiled on Linux, or built with another FPC, has another hash.

**Linux (`build-pas2js.sh`).** If `fpc` is missing or older than 3.2.2, the script finds `apt-get`, `dnf`, `yum`, `pacman` or `zypper`, asks the repository for the version of its available `fpc` package where the manager can tell (`apt-cache policy`, `dnf repoquery`, `yum list available` — not an already-installed package, `pacman -Si`, `zypper info`), and stops *before* installing anything if that version is older than 3.2.2 (Ubuntu 20.04 has 3.0.4), with the link to the official download. If `apt-get update` was needed because the candidate was missing, the candidate is checked again after the update, before installing. Otherwise it prints and runs the install command (`apt-get install -y fpc`, `dnf install -y fpc`, `yum install -y fpc`, `pacman -S --needed --noconfirm fpc`, `zypper --non-interactive install fpc`), as root or through `sudo`, and checks the version again. It installs only the native compiler. A Windows target needs an FPC cross compiler that you build or install yourself (see above); the official Linux tarball is not used.

### Updating the pins

pas2js has had no release since 3.2.0 (July 2025); 3.3.1 is the version of the development branch (`main` of both repositories). To move to newer sources, set both commits in `source-pins.txt` to commits of the two `main` branches from the same time (the compiler and the RTL change together), set `version` to what `pas2jscompiler.pp` says, build with `-Force`, run `run-poc.sh`, and update the hash in `transpilers.example.ini` and in your `transpilers.ini`.

## Running a `.pas` file with app.js

Register the build first: copy `transpilers.example.ini` to `transpilers.ini` (next to `app.js`), and set `Executable` (`out\pas2js\<target>\bin\pas2js.exe`, relative to the ini file) and `Sha256` (the hash the build script printed, a bare hash or a sha256sum line). Then:

```
cscript app.js helloworld.pas
```

`require()` in `app.js` treats `.pas` like `.ts` or `.coffee` when a `[pas2js]` entry is in `transpilers.ini`: the suffix is accepted as it is (so an explicit `.pas` path is not given a `.js` suffix), the file is converted before it is evaluated, and the result is a module. `WelsonJS.TranspilerService` verifies `pas2js.exe` by SHA-256, `app.js` starts the plan with `WScript.Shell` `Exec` (without `cmd.exe`) and stops it after a timeout, and the service collects the output and shapes it according to `Module=pas2js` ([`WelsonJS.ManagedObject`](../WelsonJS.Augmented/WelsonJS.ManagedObject/README.md#welsonjstranspilerservice)):

- The program is run when `main(args)` of the module is called, like `exports.main` in the other languages, not when the module is loaded. (pas2js ends its output with `rtl.run();`, which the service replaces with `exports.main`.) A `unit` has no program to run, so it has no `main`.
- `exports.pas` is the pas2js unit table, so JavaScript can reach the units the file defines (`require("x.pas").pas.MyUnit`).
- The generated code needs `console.log` (for `WriteLn`) and the ES5 functions listed [below](#what-the-output-needs-beyond-es3). The WelsonJS `console` and the `core-js` polyfills that `app.js` loads are expected to provide them, so no extra shim is used; this is not yet verified on Windows (see [What is not verified](#what-is-not-verified)).
- `app.js` gives the service the text it read, and pas2js compiles a copy of that text in its own folder, so it would not find units next to the original file by itself: the example entry has `"-Fu{sourcedir}"`, which makes other units of the program found next to the `.pas` file (they are read from disk and are not covered by `STRICT_INTEGRITY`). `{$I}` include files next to the original source need `-Fi{sourcedir}` in `Arguments` as well. The file must be local: a `.pas` file from `http:` or `ai:` is rejected.
- The compiler is the `Executable` of the `[pas2js]` entry (see `transpilers.example.ini` in the repository root). The SHA-256 must match; the service keeps the executable (and the folders of its path) from being replaced until the run is collected. A compile error prints the compiler's messages. Without a registered entry, or when `WelsonJS.ManagedObject` is not registered, `require()` does not compile `.pas` files.
- Not supported yet: command-line arguments (`ParamStr`), the exit status of the program (`Halt`), and the Windows APIs, forms and files that pas2js does not cover.

## What was verified

On Linux x86_64 with FPC 3.2.2 (Debian package) and Node.js 24, for the pins in `source-pins.txt`:

- `build-pas2js.sh` installs Free Pascal itself: with `fpc` removed (`apt-get remove`), it ran `sudo apt-get install -y fpc`, found 3.2.2 and built. `--no-install-fpc`, a repository with an older fpc (a stand-in `apt-cache` said 3.0.4: it stopped before installing), a missing `--fpc` path and a missing package manager each stop with a message.
- `build-pas2js.sh` fetches both repositories at the pins, verifies them and builds `x86_64-linux/bin/pas2js` (version 3.3.1) in a few seconds. A changed file in a checkout, or a `version` that differs from the source, stops the build; a second run is skipped.
- With FPC 3.2.2 cross compilers built from the official FPC 3.2.2 source, `--target x86_64-win64` and `--target i386-win32` build a PE32+ and a PE32 `pas2js.exe`. `build-pas2js.ps1` (PowerShell 7 on Linux, `-Target x86_64-win64` with the same cross compiler) builds the same bytes as `build-pas2js.sh`. Two builds gave the same SHA-256.
- The resources of `pas2js.exe`, read with `wrestool` and Python `pefile`: the icon group `MAINICON` with the 13 images of the WelsonJS icon (byte-identical to `favicon.ico`), and the version resource (`FileDescription` "WelsonJS Pascal-to-JavaScript transpiler (pas2js)", `FileVersion` 3.3.1 / 3.3.1.0, `ProductVersion` "3.3.1 (pas2js 729049300a, FPC source c334a68d71)", `OriginalFilename` `pas2js.exe`, the copyright and license, and the full commits in `Comments`).
- Under Wine 10, both `pas2js.exe` builds report 3.3.1 and compile `helloworld.pas` and `samples/poc.pas`; the output prints the expected text on Node.js. Under Wine and wine-mono, `cscript` with the `app.js` functions and the COM-registered `WelsonJS.TranspilerService` transpiles `helloworld.pas` with the official-installer x86_64 build (Prepare, run, Collect) and refuses it with a wrong hash; Wine's `WshScriptExec` cannot run pas2js with its own pipes, so that test ran the command line through `cmd /c` behind a managed stand-in for the `Exec` object.
- `samples/poc.pas` compiles (about 35,000 lines in 11 files, under a second) to a 98 KB `poc.js`, and the program prints the expected output on Node.js (`run-poc.sh` passes). Compared with pas2js 3.2.0, the output differs only in the version number and two lines of `rtl.js` (a cached callback).
- The generated file parses as ES3 and as ES5 (acorn with `ecmaVersion` 3 and 5): the syntax is ES3-compatible. This check is part of `check-es3.js` when the `acorn` package can be resolved (`npm install acorn` in a scratch folder with `NODE_PATH` pointing to it); it is not a dependency of WelsonJS.
- `helloworld.pas` compiles with the same options as `app.js` uses and prints `Hello world, Pascal`, `6` and `item 1,item 2,item 3` on Node.js. The module shape the service applies was run against that output in Node.js: the module has `main` and `pas`, nothing prints on load, `main()` prints the three lines, a unit gets no `main`, and a failed compile (empty text) stays empty. `app.js` still parses as ES3 and ES5 (acorn).

## What the output needs beyond ES3

`check-es3.js` on `poc.js` (ES5 target) finds these runtime calls, which the built-in JScript engine of WelsonJS may not provide (see the `es5_polyfills` report in `testloader.js`; the `core-js` shims are what the `_modernie` host adds):

- `Object.create` (18 uses, the class machinery), `Object.getPrototypeOf` (7), `Object.defineProperty` (1), `Object.keys` (1), `Array.isArray` (3);
- `console.log`, which `WriteLn` and the RTL's debug output call. The WelsonJS `console` provides it when `app.js` runs the file (this sample makes no `process` or `require` calls; a program that uses the file or system units would need host mapping, such as `lib/file` and `lib/shell`).

The syntax needs no transformation, so the open question is only whether those APIs exist at run time in each place WelsonJS runs. The list is a text search, not a proof: it can show more than the program calls, and cannot see calls through variables. A larger program will use more of the RTL than this sample.

## What is not verified

These need a Windows machine and are the remaining PoC steps of #586:

- `cscript app.js helloworld.pas` itself, and the generated JavaScript on the built-in JScript engine (with the `core-js` polyfills of `app.js`) and in the launcher's ChakraCore. `app.js` needs Windows Script Host, so a full `cscript app.js helloworld.pas` run on real Windows (not only the Wine COM test above) has not been done. Whether the engine and `core-js` cover everything the RTL calls beyond the sample is open too.
- Compiling the compiler into the `htmlfile` host (option A): this folder only uses the native `pas2js` executable.
- `build-pas2js.ps1` on real Windows: finding `fpc.exe`, `windres.exe` and `fpcres.exe`, `-Target auto`, the smoke test, and the FPC installation itself (the UAC prompt, the machine-wide `PATH` change, the uninstaller). Under Wine the two official installers ran silently with the same arguments the script uses, and their FPC built `pas2js.exe`; the script's own download and hash code ran under PowerShell 7 on Linux, with only the installer call replaced by `wine`. The script was otherwise run only with PowerShell 7 on Linux and a cross compiler, and the `pas2js.exe` files only under Wine. How Explorer shows the icon and the details tab was not looked at.
- Real customer code: the dialect, the units and the libraries it needs are still unknown (the questions in #586).

## License

pas2js, its RTL and the FPC packages it is built from are distributed by the Free Pascal project under the GNU Library General Public License with the static linking exception (`LICENSE`, which is the file `COPYING.FPC`, and `COPYING.txt` of the pas2js repository; the build copies both into `out/pas2js/<target>/`). The build adds only the version resource and the icon; no upstream source is changed. The sources and the build stay in `out/` and are not stored in this repository. A decision to ship the compiler, or code generated with its RTL, needs the license review that `docs/third-party-dependencies.md` records for other vendors.
