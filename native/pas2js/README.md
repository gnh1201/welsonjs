# pas2js for WelsonJS

[한국어 문서](README_KO.md)

This folder is the first step of the Pascal-to-JavaScript work in [#586](https://github.com/gnh1201/welsonjs/issues/586): **option B**, "pas2js as an external build-time tool", with the measurements of the PoC (proof of concept) the issue asks for. It fetches the official [pas2js](https://wiki.freepascal.org/pas2js) release (the Free Pascal project's Object Pascal to JavaScript transpiler, 3.2.0), checks it against a pinned hash, and compiles a sample program with it. `app.js` uses the result: `cscript app.js helloworld.pas` compiles the file with this pas2js and runs it like the other transpiled languages ([Running a `.pas` file](#running-a-pas-file-with-appjs)). The decision between options A, B, C and F in #586 is still open, because it depends on the customer's answers; pas2js is not bundled, and the compiler is not hosted in-process (option A).

This is not [#416](https://github.com/gnh1201/welsonjs/issues/416) (a Pascal application that hosts WelsonJS). Here the Pascal source is translated into JavaScript.

## Files

| File | Purpose |
| --- | --- |
| `version.txt` | The pas2js release that is used. |
| `release-archives.txt` | One line per platform: `<platform> <sha256> <url>`. The official download is used only if its SHA-256 matches. The URLs are the upstream "current" links, which do not carry a version, so a newer upstream release makes the hash stop matching and the script stops instead of using it. |
| `build-pas2js.ps1` | Windows: downloads, verifies and unpacks the release to `out\pas2js\win64-x86_64`, then compiles `samples\poc.pas` as a smoke test. |
| `build-pas2js.sh` | The same for Linux (x86_64 and aarch64), without a system-wide install. |
| `run-poc.sh` | Compiles every `samples/*.pas` (`-Pecmascript5 -Tnodejs`, one `.js` file with `rtl.js` inside), runs it on Node.js, compares the output with `samples/<name>.expected.txt`, and runs `check-es3.js`. |
| `check-es3.js` | Lists what a generated `.js` file needs beyond ES3 (see [What the output needs](#what-the-output-needs-beyond-es3)). |
| `../../helloworld.pas` | The Pascal counterpart of `helloworld.ts`, `helloworld.ls` and the other language examples in the repository root. |
| `samples/poc.pas`, `samples/poc.expected.txt` | An ObjFPC program (records, a class with a property, a loop, `TStringList`, string functions, an exception) and its expected output. |

The release is downloaded into `out/` (ignored by git) and is not committed: it is about 13 to 16 MB, and a decision on shipping it (and its license notice) belongs to option A.

## Set up and run

```powershell
powershell -ExecutionPolicy Bypass -NoProfile -File native\pas2js\build-pas2js.ps1 [-OutDir <dir>] [-Platform win64-x86_64|linux-x86_64|linux-aarch64] [-Force] [-NoSmokeTest]
```

```bash
native/pas2js/build-pas2js.sh [--out-dir <dir>] [--platform <name>] [--force] [--no-smoke-test]
native/pas2js/run-poc.sh [--pas2js-dir <dir>] [--out-dir <dir>]
```

The compiler is then at `out/pas2js/<platform>/bin/pas2js` (`pas2js.exe` on Windows). The release is used as it is, with its own `pas2js.cfg`; the RTL and package sources it needs are in its `packages/` folder, because pas2js has no precompiled units. To compile a file by hand:

```
pas2js -Tnodejs -Pecmascript5 -Jc -Jirtl.js -FUout\pas2js\poc -FEout\pas2js\poc native\pas2js\samples\poc.pas
```

`-Tnodejs` or `-Tbrowser` (the default) selects the host the RTL assumes, `-Pecmascript5` (the default) or `-Pecmascript6` the language level, `-Jc` one output file, and `-Jirtl.js` puts the RTL into it.

## Running a `.pas` file with app.js

```
cscript app.js helloworld.pas
```

`require()` in `app.js` treats `.pas` like `.ts` or `.coffee`: the suffix is accepted as it is, the file is converted before it is evaluated, and the result is a module. The conversion (`require._pas2js`) runs `pas2js.exe -Tnodejs -Pecmascript5 -Jc -Jirtl.js` on the file in a temporary folder (`%TEMP%\welsonjs-pas2js\...`, deleted afterwards), reads the generated JavaScript, and then:

- The program is run when `main(args)` of the module is called, like `exports.main` in the other languages, not when the module is loaded. (pas2js ends its output with `rtl.run();`, which `app.js` replaces with `exports.main`.) A `unit` has no program to run, so it has no `main`.
- `exports.pas` is the pas2js unit table, so JavaScript can reach the units the file defines (`require("x.pas").pas.MyUnit`).
- The generated code needs `console.log` (for `WriteLn`) and the ES5 functions listed [below](#what-the-output-needs-beyond-es3). The WelsonJS `console` and the `core-js` polyfills that `app.js` loads provide them, so no extra shim is used.
- Other units of the program are found next to the `.pas` file, as pas2js searches the source folder. The file must be local: a `.pas` file from `http:` or `ai:` is rejected.
- The compiler is `pas2js.exe` from the first of: the `WELSONJS_PAS2JS` environment variable (a full path), `out\pas2js\win64-x86_64\bin\` (where `build-pas2js.ps1` puts it), and `native\pas2js\out\pas2js\win64-x86_64\bin\`, all relative to the script directory. If none exists, the error says to run `native\pas2js\build-pas2js.ps1`. A compile error prints the compiler's messages.
- With a `[pas2js]` entry in `transpilers.ini` (see `transpilers.example.ini` in the repository root), `require()` compiles `.pas` (and `.pp`) through `WelsonJS.TranspilerService` instead: the same pas2js command, but `pas2js.exe` runs only if its SHA-256 matches the hash in the file (with the folders of its path pinned), it is started without `cmd.exe`, and it is killed after a timeout. The entry's `Module=pas2js` gives the output the module shape described above ([`WelsonJS.ManagedObject`](../WelsonJS.Augmented/WelsonJS.ManagedObject/README.md#welsonjstranspilerservice)). Without the entry, or when `WelsonJS.ManagedObject` is not registered, the search above is used, and that `pas2js.exe` is not hash-checked.
- Not supported yet: command-line arguments (`ParamStr`), the exit status of the program (`Halt`), and the Windows APIs, forms and files that pas2js does not cover.

## What was verified

On Linux x86_64 with pas2js 3.2.0 (Node.js 24):

- The release downloads, matches the pinned SHA-256 and unpacks; a changed hash stops the script before anything is unpacked.
- `samples/poc.pas` compiles (about 34,800 lines in 11 files, under a second) to a 98 KB `poc.js`, and the program prints the expected output on Node.js (`run-poc.sh` passes).
- The generated file parses as ES3 and as ES5 (acorn with `ecmaVersion` 3 and 5): the syntax is ES3-compatible. This check is part of `check-es3.js` when the `acorn` package can be resolved (`npm install acorn` in a scratch folder with `NODE_PATH` pointing to it); it is not a dependency of WelsonJS.
- `helloworld.pas` compiles with the same options as `app.js` uses and prints `Hello world, Pascal`, `6` and `item 1,item 2,item 3` on Node.js. The code that `app.js` runs for `.pas` was run against that output in Node.js with a stand-in for `require._pas2js`: the module has `main` and `pas`, nothing prints on load, `main()` prints the three lines, a unit gets no `main`, and a failed compile (empty text) stays empty. `app.js` still parses as ES3 and ES5 (acorn).
- `build-pas2js.ps1` was run with PowerShell 7 on Linux for `-Platform win64-x86_64`: download, hash check, unpacking and the skip on a second run work.

## What the output needs beyond ES3

`check-es3.js` on `poc.js` (ES5 target) finds these runtime calls, which the built-in JScript engine of WelsonJS may not provide (see the `es5_polyfills` report in `testloader.js`; the `core-js` shims are what the `_modernie` host adds):

- `Object.create` (18 uses, the class machinery), `Object.getPrototypeOf` (7), `Object.defineProperty` (1), `Object.keys` (1), `Array.isArray` (3);
- `console.log`, which `WriteLn` and the RTL's debug output call. The WelsonJS `console` provides it when `app.js` runs the file (this sample makes no `process` or `require` calls; a program that uses the file or system units would need host mapping, such as `lib/file` and `lib/shell`).

The syntax needs no transformation, so the open question is only whether those APIs exist at run time in each place WelsonJS runs. The list is a text search, not a proof: it can show more than the program calls, and cannot see calls through variables. A larger program will use more of the RTL than this sample.

## What is not verified

These need a Windows machine and are the remaining PoC steps of #586:

- `cscript app.js helloworld.pas` itself, and the generated JavaScript on the built-in JScript engine (with the `core-js` polyfills of `app.js`) and in the launcher's ChakraCore. `app.js` needs Windows Script Host, so the new code (`require._pas2js`: locating `pas2js.exe`, `WScript.Shell.Run`, the temporary folder, reading the output with `ADODB.Stream`) has been read and parsed, not run. Whether the engine and `core-js` cover everything the RTL calls beyond the sample is open too.
- Compiling the compiler into the `htmlfile` host (option A): this folder only uses the native `pas2js` executable.
- The Windows smoke test in `build-pas2js.ps1` (`pas2js.exe` compiling the sample) was not run; the download and unpacking were.
- Real customer code: the dialect, the units and the libraries it needs are still unknown (the questions in #586).

## License

pas2js and its RTL are distributed by the Free Pascal project under the GNU Library General Public License with the linking exception (see the pas2js project and its `COPYING.FPC`; the release archive itself carries no license file). The release is downloaded at build time and not stored in this repository. A decision to ship it, or code generated with its RTL, needs the license review that `docs/third-party-dependencies.md` records for other vendors.
