# WelsonJS HTA

`welsonjs-hta` is a standalone YAWW launcher for local `.hta`, `.htm`, and
`.html` documents. `.hta` files always use MSHTML. For `.htm` and `.html`, the
launcher selects WebView2 when its runtime is available, then EdgeHTML when its
Windows API is available, and otherwise falls back to MSHTML. Run it without
arguments to open a file picker, or pass a document path directly.

Each viewer runs the host-side ChakraCore controller from the adjacent
`webview.js`. Pass `--chakra-console`, `--no-chakra`, or
`--chakra-script <path>` to configure it. ChakraCore is separate from the
document's page JavaScript engine.

For MSHTML, `.hta` input is copied to a temporary `.html` file beside the
source so URLMON renders it as page content. This does not reproduce the
standalone `mshta.exe` host or its HTA privilege and ActiveX behavior.
`bootstrap.js` opens the WelsonJS `app.hta` with `bin\x86\welsonjs-hta.exe`.

The build uses YAWW from the `native/yaww` submodule and builds a dispatcher
plus separate WebView2, EdgeHTML, and MSHTML viewers. ChakraCore's
architecture-matched prebuilt archive is used by default and its SHA-256 is
verified during configuration. WebView2 requires the WebView2 Runtime;
EdgeHTML depends on the Windows WebViewControl API. The MSHTML backend requires
the Visual Studio C++ ATL component (`Microsoft.VisualStudio.Component.VC.ATL`,
which installs `atlbase.h` under `VC\Tools\MSVC\<version>\atlmfc\include`).

With more than one Visual Studio installed, the `Visual Studio 18 2026` generator
may pick an instance without ATL (for example Build Tools), and the MSHTML viewer
then fails with `C1083: 'atlbase.h': No such file or directory`. List the
instances that have it and pass one on the first configure (an existing build
folder keeps its instance):

```powershell
& "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -all -products * -requires Microsoft.VisualStudio.Component.VC.ATL -property installationPath
cmake -S native/welsonjs-hta -B native/out/build/welsonjs-hta -A x64 -DCMAKE_GENERATOR_INSTANCE="C:/Program Files/Microsoft Visual Studio/18/Community"
```

```powershell
cmake -S native/welsonjs-hta -B native/out/build/welsonjs-hta -A x64
cmake --build native/out/build/welsonjs-hta --config Release --target welsonjs-hta
```

The launcher and engine-specific viewers are written to
`native/out/build/welsonjs-hta/bin/Release/`, alongside `webview.js` and the required
runtime DLLs. Use `-A Win32` and `native/out/build/welsonjs-hta-x86` for the x86
build that `bootstrap.js` runs.

Opening `native/welsonjs-hta` as a folder in Visual Studio 2026 uses
`CMakePresets.json`: the configure presets `x64` and `x86` (generator
`Visual Studio 18 2026`) build into the same two folders, and the build presets
`x64-debug`, `x64-release`, `x86-debug` and `x86-release` pick the configuration.
From a command line, `cmake --preset x64` needs a CMake that knows Visual Studio
2026, such as the one Visual Studio installs.

`-DWEBVIEW_CHAKRACORE_PREBUILT_DIR=<folder>` links the viewers against the
`ChakraCore.lib` and `ChakraCore.dll` in that folder instead of the prebuilt
archive, and copies that `ChakraCore.dll` next to them. CI passes the
`native/chakracore` build of the same architecture
(`artifacts\chakracore\x86` and `x64`, restored by `native\restore-prebuilt.ps1`),
builds x86 and x64 (arm64 is not supported by YAWW's ChakraCore setup), and
packages them into `artifacts\welsonjs-hta\x86` and `x64`.

YAWW is licensed under GPL-3.0. See `native/yaww/LICENSE` for its terms.
