#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
#
# Build only Wine's d2d1.dll from the pinned Wine commit with
# native/wine/patches applied. The default setup path uses the prebuilt
# WineHQ package, whose d2d1.dll does not contain the source patches, and
# build_hta_shims.py copies that d2d1.dll into the prefix as d2d1_wine.dll.
# This script produces the patched copy without building all of Wine.
#
# Usage:
#   build-d2d1.sh --work-dir DIR --wine-dll-dir DIR --output FILE
#                 [--source-dir DIR] [--widl PATH] [--winegcc PATH] [--jobs N]
#                 [--status-file FILE]
#
# --wine-dll-dir is the x86_64-windows directory of the Wine that will run
# the prefix. Its import libraries are used for linking.
# --source-dir is an optional Wine git checkout that contains the pinned
# commit. It is only read (git archive). Without it the pinned tag is
# fetched into DIR/d2d1-wine-src.
# --status-file receives a one-line description of the failure when the
# build does not succeed. setup.sh uses it for its fallback warning.

set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source-path=SCRIPTDIR
# shellcheck source=common.sh
source "$script_dir/common.sh"

status_file=""
failure_step="checking the d2d1 build arguments"
failure_detail=""

die() {
    failure_detail="$*"
    printf '[ERROR] %s\n' "$*" >&2
    exit 1
}

record_failure() {
    local rc=$?
    if [ "$rc" -ne 0 ] && [ -n "$status_file" ]; then
        if [ -n "$failure_detail" ]; then
            printf '%s\n' "$failure_detail" > "$status_file" || true
        else
            printf '%s failed (exit %s)\n' "$failure_step" "$rc" > "$status_file" || true
        fi
    fi
}
trap record_failure EXIT

work_dir=""
wine_dll_dir=""
output=""
source_dir=""
widl=""
winegcc=""
jobs="$(nproc 2>/dev/null || echo 4)"

while [ $# -gt 0 ]; do
    case "$1" in
        --work-dir) work_dir="$2"; shift 2 ;;
        --wine-dll-dir) wine_dll_dir="$2"; shift 2 ;;
        --output) output="$2"; shift 2 ;;
        --source-dir) source_dir="$2"; shift 2 ;;
        --widl) widl="$2"; shift 2 ;;
        --winegcc) winegcc="$2"; shift 2 ;;
        --jobs) jobs="$2"; shift 2 ;;
        --status-file) status_file="$2"; shift 2 ;;
        -h|--help) sed -n '/^# Usage:/,/^#$/p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) die "unknown option: $1" ;;
    esac
done

[ -n "$work_dir" ] || die "--work-dir is required"
[ -n "$wine_dll_dir" ] || die "--wine-dll-dir is required"
[ -n "$output" ] || die "--output is required"
# The build changes directories, so resolve relative paths first.
absolute_path() {
    case "$1" in
        ''|/*) printf '%s\n' "$1" ;;
        *) printf '%s\n' "$PWD/$1" ;;
    esac
}
work_dir="$(absolute_path "$work_dir")"
wine_dll_dir="$(absolute_path "$wine_dll_dir")"
output="$(absolute_path "$output")"
source_dir="$(absolute_path "$source_dir")"
widl="$(absolute_path "$widl")"
winegcc="$(absolute_path "$winegcc")"

failure_step="checking the tools needed to build d2d1.dll"
missing_tools=()
for tool in git tar xargs x86_64-w64-mingw32-gcc; do
    command -v "$tool" >/dev/null 2>&1 || missing_tools+=("$tool")
done

commit="$(read_pin wine-commit "$welsonjs_wine_dir/source-pins.txt")"
repository="$(read_pin wine-repository "$welsonjs_wine_dir/source-pins.txt")"
tag="$(read_pin wine-tag "$welsonjs_wine_dir/source-pins.txt")"

# widl and winegcc ship with Wine. Prefer the tools next to the Wine that
# owns --wine-dll-dir, then PATH, then the WineHQ wine-devel location.
wine_root_guess="$(dirname "$(dirname "$wine_dll_dir")")"
# <root>/lib/wine/x86_64-windows -> <root>/lib -> <root>
wine_root_prefix="$(dirname "$wine_root_guess")"
find_tool() {
    local name="$1" given="$2" candidate
    if [ -n "$given" ]; then
        [ -x "$given" ] || return 1
        printf '%s\n' "$given"
        return 0
    fi
    for candidate in "$wine_root_prefix/bin/$name" "$wine_root_guess/bin/$name" "$(command -v "$name" || true)" "/opt/wine-devel/bin/$name"; do
        if [ -n "$candidate" ] && [ -x "$candidate" ]; then
            printf '%s\n' "$candidate"
            return 0
        fi
    done
    return 1
}
widl="$(find_tool widl "$widl")" || missing_tools+=("widl")
winegcc="$(find_tool winegcc "$winegcc")" || missing_tools+=("winegcc")
if [ ${#missing_tools[@]} -gt 0 ]; then
    missing_list="${missing_tools[0]}"
    for tool in "${missing_tools[@]:1}"; do
        missing_list="$missing_list, $tool"
    done
    die "missing required tool(s): $missing_list"
fi

# Public headers that dlls/d2d1 includes, directly or through another header.
header_idls=(
    d2d1 d2d1_1 d2d1_2 d2d1_3 d2d1effectauthor d2d1effects d2d1effects_1 d2d1effects_2 d2d1svg
    d3d10 d3d10_1 d3d10_1shader d3d10effect d3d10sdklayers d3d10shader
    d3d11 d3d11_1 d3d11_2 d3d11_3 d3d11_4 d3d11sdklayers
    d3d12 d3d12sdklayers d3d12shader d3dcommon dcommon
    dispex docobj dwrite dwrite_1 dwrite_2 dwrite_3
    dxgi dxgi1_2 dxgi1_3 dxgi1_4 dxgi1_5 dxgi1_6 dxgicommon dxgiformat dxgitype
    exdisp msxml msxml2 msxml6 oaidl objidl objidlbase ocidl oleacc oleidl
    propidl propsys servprov shobjidl_core shtypes structuredquerycondition
    unknwn urlmon wincodec wincodecsdk wtypes wtypesbase xmllite
)

failure_step="extracting the pinned Wine $tag source"
mkdir -p "$work_dir"
build="$work_dir/d2d1-build"
rm -rf "$build"
mkdir -p "$build/src" "$build/gen" "$build/obj"

if [ -n "$source_dir" ]; then
    git -C "$source_dir" cat-file -e "$commit^{commit}" \
        || die "--source-dir does not contain the pinned Wine commit $commit"
    git -C "$source_dir" archive "$commit" | tar -C "$build/src" -xf -
else
    src="$work_dir/d2d1-wine-src"
    if [ ! -d "$src/.git" ] || ! git -C "$src" cat-file -e "$commit^{commit}" 2>/dev/null; then
        log "fetching Wine $tag ($commit) for the d2d1 build"
        rm -rf "$src"
        if ! GIT_TERMINAL_PROMPT=0 git clone --quiet --depth 1 --branch "$tag" "$repository" "$src"; then
            rm -rf "$src"
            die "fetching Wine $tag source from $repository failed (offline or network error?)"
        fi
    fi
    git -C "$src" archive "$commit" | tar -C "$build/src" -xf -
fi

failure_step="applying native/wine/patches to the Wine source"
log "applying Wine patches to the d2d1 build tree"
for patch in "$welsonjs_wine_dir"/patches/*.patch; do
    [ -f "$patch" ] || continue
    git -C "$build/src" apply --check "$patch"
    git -C "$build/src" apply "$patch"
done

# Wine generates these public headers from the .idl files. widl finds the
# imported .idl files next to the including file, so run it in include/.
failure_step="generating Wine headers with widl"
log "generating Wine headers with $widl"
printf '#define PACKAGE_VERSION "%s"\n' "$(read_pin version "$welsonjs_wine_dir/source-pins.txt")" > "$build/gen/config.h"
(
    cd "$build/src/include"
    for name in "${header_idls[@]}"; do
        [ -f "$name.idl" ] || die "Wine source has no include/$name.idl"
        printf '%s\n' "$name.idl"
    done | xargs -P "$jobs" -I{} "$widl" -I . -h -o "$build/gen/{}.h" {}
    for h in "$build/gen"/*.idl.h; do
        mv -f "$h" "${h%.idl.h}.h"
    done
)

srcdir="$build/src/dlls/d2d1"
gcc_inc="$(x86_64-w64-mingw32-gcc -print-file-name=include)"
cflags=(
    -O2 -nostdinc -D__WINESRC__ -D_UCRT -DWINE_NO_LONG_TYPES
    -I "$build/gen"
    -I "$build/src/include"
    -I "$build/src/include/msvcrt"
    -I "$gcc_inc"
    -I "$srcdir"
)

mapfile -t sources < <(sed -n 's/^\t\([a-z0-9_]*\.c\)[[:space:]]*\\*[[:space:]]*$/\1/p' "$srcdir/Makefile.in")
[ "${#sources[@]}" -gt 0 ] || die "no d2d1 sources found in Makefile.in"

failure_step="compiling d2d1.dll with x86_64-w64-mingw32-gcc"
log "compiling d2d1.dll (${#sources[@]} sources)"
printf '%s\n' "${sources[@]}" | xargs -P "$jobs" -I{} \
    x86_64-w64-mingw32-gcc -c "${cflags[@]}" "$srcdir/{}" -o "$build/obj/{}.o"

failure_step="linking d2d1.dll with winegcc"
mkdir -p "$(dirname "$output")"
"$winegcc" -b x86_64-w64-mingw32 -shared "$srcdir/d2d1.spec" "$build/obj"/*.o \
    -L"$wine_dll_dir" \
    -ld3d10_1 -ldxguid -luuid -lgdi32 -luser32 -ladvapi32 -ld3dcompiler -lucrtbase -lkernel32 -lntdll \
    -ldwrite -lxmllite -lole32 \
    -o "$output"

[ -f "$output" ] || die "d2d1 build did not produce $output"
log "patched d2d1.dll written to $output"
