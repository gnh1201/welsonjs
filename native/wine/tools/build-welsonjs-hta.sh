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