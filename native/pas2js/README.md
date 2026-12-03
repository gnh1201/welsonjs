# pas2js for WelsonJS

[한국어 문서](README_KO.md)

This folder is the first step of the Pascal-to-JavaScript work in [#586](https://github.com/gnh1201/welsonjs/issues/586): **option B**, "pas2js as an external build-time tool", with the measurements of the PoC (proof of concept) the issue asks for. It fetches the official [pas2js](https://wiki.freepascal.org/pas2js) release (the Free Pascal project's Object Pascal to JavaScript transpiler, 3.2.0), checks it against a pinned hash, and compiles a sample program with it. Nothing here changes `app.js`, `require()` or the launcher: there is no `.pas` support in WelsonJS yet, and the decision between options A, B, C and F in #586 is still open, because it depends on the customer's answers.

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

## What was verified

On Linux x86_64 with pas2js 3.2.0 (Node.js 24):

- The release downloads, matches the pinned SHA-256 and unpacks; a changed hash stops the script before anything is unpacked.
- `samples/poc.pas` compiles (about 34,800 lines in 11 files, under a second) to a 98 KB `poc.js`, and the program prints the expected output on Node.js (`run-poc.sh` passes).
- The generated file parses as ES3 and as ES5 (acorn with `ecmaVersion` 3 and 5): the syntax is ES3-compatible. This check is part of `check-es3.js` when the `acorn` package can be resolved (`npm install acorn` in a scratch folder with `NODE_PATH` pointing to it); it is not a dependency of WelsonJS.
- `build-pas2js.ps1` was run with PowerShell 7 on Linux for `-Platform win64-x86_64`: download, hash check, unpacking and the skip on a second run work.

## What the output needs beyond ES3

`check-es3.js` on `poc.js` (ES5 target) finds these runtime calls, which the built-in JScript engine of WelsonJS may not provide (see the `es5_polyfills` report in `testloader.js`; the `core-js` shims are what the `_modernie` host adds):

- `Object.create` (18 uses, the class machinery), `Object.getPrototypeOf` (7), `Object.defineProperty` (1), `Object.keys` (1), `Array.isArray` (3);
- `console.log`, which `WriteLn` and the RTL's debug output call. It is not in the built-in engine, so WelsonJS needs a small `console` shim (this sample makes no `process` or `require` calls; a program that uses the file or system units would need more host mapping, such as `lib/file` and `lib/shell`).

The syntax needs no transformation, so the open question is only whether those APIs exist at run time in each place WelsonJS runs. The list is a text search, not a proof: it can show more than the program calls, and cannot see calls through variables. A larger program will use more of the RTL than this sample.

## What is not verified

These need a Windows machine and are the remaining PoC steps of #586:

- Running the generated JavaScript under `cscript app.js` on the built-in engine, with and without the `core-js` shims, and in the launcher's ChakraCore. The output prints through `console.log`, so a small WelsonJS host shim (at least a `console` object) is needed first; the shim is not written.
- Compiling the compiler into the `htmlfile` host (option A): this folder only uses the native `pas2js` executable.
- The Windows smoke test in `build-pas2js.ps1` (`pas2js.exe` compiling the sample) was not run; the download and unpacking were.
- Real customer code: the dialect, the units and the libraries it needs are still unknown (the questions in #586).

## License

pas2js and its RTL are distributed by the Free Pascal project under the GNU Library General Public License with the linking exception (see the pas2js project and its `COPYING.FPC`; the release archive itself carries no license file). The release is downloaded at build time and not stored in this repository. A decision to ship it, or code generated with its RTL, needs the license review that `docs/third-party-dependencies.md` records for other vendors.
