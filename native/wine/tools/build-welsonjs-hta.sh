#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
#
# Reproducibly cross-compile the 64-bit welsonjs-hta MSHTML viewer and a
# lightweight welsonjs-hta.exe launcher on Linux with MinGW-w64.
#
# The native/yaww git submodule is never modified in place; sources are staged
# into the work directory and the three minimal MinGW/Wine compatibility edits
# are applied there.
#
# Usage:
#   native/wine/tools/build-welsonjs-hta.sh [--work-dir DIR] [--out-dir DIR]
#       [--atl-dir DIR] [--jobs N]

set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source-path=SCRIPTDIR/..
# shellcheck source=../lib/common.sh
source "$script_dir/../lib/common.sh"

work_dir="$(default_work_dir)"
out_dir="$welsonjs_repo_root/bin/x64"
atl_dir=""
jobs="$(nproc 2>/dev/null || echo 4)"

# Pinned ReactOS commit for MIT/LGPL-compatible ATL headers (sdk/lib/atl).
REACTOS_COMMIT="9c5b0d1556b8af70d769b3b4991cbc358002f9aa"

while [ $# -gt 0 ]; do
    case "$1" in
        --work-dir) work_dir="$2"; shift 2 ;;
        --out-dir) out_dir="$2"; shift 2 ;;
        --atl-dir) atl_dir="$2"; shift 2 ;;
        --jobs) jobs="$2"; shift 2 ;;
        -h|--help)
            sed -n '/^# Usage:/,/^$/p' "$0" | sed 's/^# \{0,1\}//'
            exit 0
            ;;
        *) die "unknown option: $1" ;;
    esac
done

need_cmd cmake
need_cmd x86_64-w64-mingw32-g++
need_cmd x86_64-w64-mingw32-windres
need_cmd python3

# CMake and the compiler run in other directories, so resolve relative paths.
work_dir="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$work_dir")"
out_dir="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$out_dir")"
if [ -n "$atl_dir" ]; then
    atl_dir="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$atl_dir")"
fi

hta_src="$welsonjs_repo_root/native/welsonjs-hta"
yaww_src="$welsonjs_repo_root/native/yaww"
[ -f "$hta_src/welsonjs_hta.cpp" ] || die "native/welsonjs-hta not found"
[ -f "$yaww_src/webview.hpp" ] || die "native/yaww submodule is not initialized (run: git submodule update --init native/yaww)"

mkdir -p "$work_dir" "$out_dir"
stage_root="$work_dir/welsonjs-hta-stage"
build_dir="$work_dir/welsonjs-hta-build"

if [ -z "$atl_dir" ]; then
    atl_dir="$work_dir/reactos-atl"
    if [ ! -f "$atl_dir/atlbase.h" ]; then
        need_cmd curl
        need_cmd tar
        log "fetching ReactOS ATL headers ($REACTOS_COMMIT)"
        tmp_atl="$work_dir/reactos-atl.tmp"
        rm -rf "$tmp_atl"
        mkdir -p "$tmp_atl"
        curl -fsSL "https://codeload.github.com/reactos/reactos/tar.gz/$REACTOS_COMMIT" \
            | tar -xz --strip-components=4 -C "$tmp_atl" "reactos-$REACTOS_COMMIT/sdk/lib/atl"
        rm -rf "$atl_dir"
        mv "$tmp_atl" "$atl_dir"
    fi
fi

# Generate minimal atlhost.h for MinGW + Wine atl.dll if absent
if [ ! -f "$atl_dir/atlhost.h" ]; then
    cat > "$atl_dir/atlhost.h" <<'EOF'
#pragma once
#include <atlbase.h>
#include <atlcom.h>
#include <exdisp.h>
#include <objsafe.h>
#ifdef __CRT_UUID_DECL
__CRT_UUID_DECL(IObjectSafety, 0xcb5bdc81,0x93c1,0x11cf,0x8f,0x20,0x0,0x80,0x5f,0x2c,0xd0,0x64)
#endif
#ifndef ATLAXWIN_CLASS
#define ATLAXWIN_CLASS "AtlAxWin"
#endif
extern "C" {
BOOL WINAPI AtlAxWinInit(void);
HRESULT WINAPI AtlAxGetControl(HWND h, IUnknown **pp);
HRESULT WINAPI AtlAxGetHost(HWND h, IUnknown **pp);
}
#ifndef __IAxWinHostWindow_INTERFACE_DEFINED__
#define __IAxWinHostWindow_INTERFACE_DEFINED__
struct IAxWinHostWindow : public IUnknown {
    virtual HRESULT STDMETHODCALLTYPE CreateControl(LPCOLESTR, HWND, IStream*) = 0;
    virtual HRESULT STDMETHODCALLTYPE CreateControlEx(LPCOLESTR, HWND, IStream*, IUnknown**, REFIID, IUnknown*) = 0;
    virtual HRESULT STDMETHODCALLTYPE AttachControl(IUnknown*, HWND) = 0;
    virtual HRESULT STDMETHODCALLTYPE QueryControl(REFIID, void**) = 0;
    virtual HRESULT STDMETHODCALLTYPE SetExternalDispatch(IDispatch*) = 0;
    virtual HRESULT STDMETHODCALLTYPE SetExternalUIHandler(void*) = 0;
};
#endif
#ifdef __CRT_UUID_DECL
__CRT_UUID_DECL(IAxWinHostWindow, 0xb6ea2050,0x048a,0x11d1,0x82,0xb9,0x00,0xc0,0x4f,0xb9,0x94,0x2e)
#endif
namespace ATL {
inline HRESULT AtlAxGetHost(HWND h, IUnknown **pp) {
    return ::AtlAxGetHost(h, pp);
}
}
EOF
fi

log "staging welsonjs-hta and yaww sources in $stage_root"
rm -rf "$stage_root" "$build_dir"
mkdir -p "$stage_root/native/welsonjs-hta" "$stage_root/native/yaww" "$stage_root/app"
cp -a "$hta_src"/. "$stage_root/native/welsonjs-hta/"
cp -a "$yaww_src"/. "$stage_root/native/yaww/"
cp -f "$welsonjs_repo_root/app/favicon.ico" "$stage_root/app/favicon.ico"

# Apply the three minimal MinGW/Wine compatibility adjustments to the staged yaww copy
python3 - "$stage_root/native/yaww" <<'PY'
import os, sys

yaww = sys.argv[1]

def replace_once(rel, old, new):
    path = os.path.join(yaww, rel)
    text = open(path, encoding="utf-8").read()
    if old not in text:
        raise SystemExit(f"expected snippet not found in {rel}")
    open(path, "w", encoding="utf-8").write(text.replace(old, new, 1))

# 0. Drop -Werror in staged yaww/CMakeLists.txt for GCC 14 + MinGW headers
cm_path = os.path.join(yaww, "CMakeLists.txt")
cm_txt = open(cm_path, encoding="utf-8").read().replace("-Werror", "")
open(cm_path, "w", encoding="utf-8").write(cm_txt)

# 1. Allow MinGW (WIN32) in ChakraCore.cmake
replace_once(
    "cmake/ChakraCore.cmake",
    "if(NOT WIN32 OR NOT MSVC)",
    "if(NOT WIN32)",
)

# 2. Avoid GCC default-member-initializer bug for nested struct default arg
replace_once(
    "webview_chakra.hpp",
    "    explicit ChakraCore(WebView& view, Options options = {})\n        : view_(view), options_(std::move(options)) {}",
    "    explicit ChakraCore(WebView& view, Options options);\n    explicit ChakraCore(WebView& view);",
)
chakra_path = os.path.join(yaww, "webview_chakra.hpp")
with open(chakra_path, "a", encoding="utf-8") as handle:
    handle.write(
        "\ninline wv::ChakraCore::ChakraCore(WebView& view, Options options)\n"
        "    : view_(view), options_(std::move(options)) {}\n"
        "inline wv::ChakraCore::ChakraCore(WebView& view)\n"
        "    : ChakraCore(view, Options()) {}\n"
    )

# 3. Wine compatibility in webview.hpp:
#    - Wine builtin ieframe returns READYSTATE_UNINITIALIZED before first Navigate()
#    - Wine atl.dll does not implement IAxWinHostWindow
replace_once(
    "webview.hpp",
    "state == READYSTATE_COMPLETE) {",
    "(state == READYSTATE_COMPLETE || state == READYSTATE_UNINITIALIZED)) {",
)
replace_once(
    "webview.hpp",
    '        reportInitFailure(L"Configure MSHTML host security", externalHr);\n        return -1;',
    "        externalHr = S_OK;",
)
PY

toolchain="$stage_root/mingw64.cmake"
cat > "$toolchain" <<EOF
set(CMAKE_SYSTEM_NAME Windows)
set(CMAKE_SYSTEM_PROCESSOR x86_64)
set(CMAKE_C_COMPILER x86_64-w64-mingw32-gcc)
set(CMAKE_CXX_COMPILER x86_64-w64-mingw32-g++)
set(CMAKE_RC_COMPILER x86_64-w64-mingw32-windres)
set(CMAKE_FIND_ROOT_PATH /usr/x86_64-w64-mingw32)
set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
EOF

log "configuring and building welsonjs-hta-mshtml.exe with MinGW-w64"
# The edits of flags.make and link.txt below need the Makefile generator.
cmake -G "Unix Makefiles" -S "$stage_root/native/welsonjs-hta/mshtml" -B "$build_dir" \
    -DCMAKE_TOOLCHAIN_FILE="$toolchain" \
    -DCMAKE_BUILD_TYPE=Release \
    -DWELSONJS_HTA_RUNTIME_OUTPUT_DIRECTORY="$build_dir/bin" \
    -DCMAKE_CXX_FLAGS="-isystem \"$atl_dir\" -fpermissive -Wno-error -D_ATL_NO_EXCEPTIONS -D_ATL_IIDOF=__uuidof -D_Pre_maybenull_= -D__MSTYPES_DEFINED" \
    -DCMAKE_EXE_LINKER_FLAGS="-static-libgcc -static-libstdc++"

# MinGW requires explicit COM/GDI+/ATL libraries after the object files.
python3 - "$build_dir/CMakeFiles/welsonjs-hta-mshtml.dir/flags.make" <<'PY'
import sys
p = sys.argv[1]
txt = open(p, encoding="utf-8").read().replace(" -Werror", "")
open(p, "w", encoding="utf-8").write(txt)
PY

python3 - "$build_dir/CMakeFiles/welsonjs-hta-mshtml.dir/link.txt" <<'PY'
import sys
p = sys.argv[1]
txt = open(p, encoding="utf-8").read().strip()
extra = " -lgdiplus -lshlwapi -lurlmon -lole32 -loleaut32 -luuid -latl -static-libgcc -static-libstdc++"
if "-latl" not in txt:
    open(p, "w", encoding="utf-8").write(txt + extra + "\n")
PY

cmake --build "$build_dir" -j "$jobs"

# Build a lightweight MinGW-compatible welsonjs-hta.exe dispatcher that
# launches the adjacent welsonjs-hta-mshtml.exe with the same arguments.
# (The full dispatcher.cpp uses C++/WinRT for EdgeHTML detection, which
# requires MSVC.)
launcher_cpp="$stage_root/mingw_dispatcher.cpp"
cat > "$launcher_cpp" <<'EOF'
#include <windows.h>
#include <shlwapi.h>
#include <string>

int WINAPI wWinMain(HINSTANCE, HINSTANCE, LPWSTR, int) {
    wchar_t selfPath[MAX_PATH] = {};
    if (!GetModuleFileNameW(nullptr, selfPath, MAX_PATH)) return 1;
    PathRemoveFileSpecW(selfPath);
    std::wstring viewer = std::wstring(selfPath) + L"\\welsonjs-hta-mshtml.exe";

    const wchar_t* fullCmd = GetCommandLineW();
    const wchar_t* args = PathGetArgsW(fullCmd);
    std::wstring cmdLine = L"\"" + viewer + L"\"";
    if (args && *args) {
        cmdLine += L" ";
        cmdLine += args;
    }

    STARTUPINFOW si{};
    si.cb = sizeof(si);
    PROCESS_INFORMATION pi{};
    if (!CreateProcessW(viewer.c_str(), &cmdLine[0], nullptr, nullptr, FALSE,
                        0, nullptr, nullptr, &si, &pi)) {
        return 1;
    }
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return 0;
}
EOF

x86_64-w64-mingw32-g++ -O2 -municode -mwindows -static-libgcc -static-libstdc++ \
    -o "$out_dir/welsonjs-hta.exe" "$launcher_cpp" -lshlwapi

cp -f "$build_dir/bin/welsonjs-hta-mshtml.exe" "$out_dir/welsonjs-hta-mshtml.exe"
if [ -f "$build_dir/bin/ChakraCore.dll" ]; then
    cp -f "$build_dir/bin/ChakraCore.dll" "$out_dir/ChakraCore.dll"
elif chakra="$(find "$build_dir" -name ChakraCore.dll -print -quit)"; then
    cp -f "$chakra" "$out_dir/ChakraCore.dll"
fi
if [ -f "$hta_src/webview.js" ]; then
    cp -f "$hta_src/webview.js" "$out_dir/webview.js"
fi

log "installed welsonjs-hta.exe and welsonjs-hta-mshtml.exe into $out_dir"
