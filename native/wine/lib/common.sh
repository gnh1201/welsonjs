# shellcheck shell=bash
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
#
# Shared helpers for native/wine/setup.sh and native/wine/bin/welsonjs-wine.
# The caller sets shell options. This file is sourced, not executed.

welsonjs_wine_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
welsonjs_repo_root="$(cd "$welsonjs_wine_dir/../.." && pwd)"

# Native overrides verified with the LTSC 2025 prefix. ntdll is not in this
# list: Wine 12.0-rc3 maps PE ntdll from the system Wine tree.
# shellcheck disable=SC2034
WELSONJS_DLL_OVERRIDES="cscript.exe=native;jscript=native;jscript9legacy=native;jscript9=native;scrrun=native;wshom=native;dispex=native;wshcon=native;wshext=native;msado15=native;msdart=native;mlang=native;reg.exe=native;mscoree=native;powershell.exe=native;mshta.exe=native,builtin;shlwapi=native,builtin;d2d1=native,builtin;msls31=native,builtin;mshtml=native;ieframe=builtin;shdocvw=builtin;urlmon=native;iertutil=native;wininet=native;srpapi=native;msiso=native;wkscli=native"

log() { printf '[*] %s\n' "$*"; }
warn() { printf '[WARN] %s\n' "$*" >&2; }
die() { printf '[ERROR] %s\n' "$*" >&2; exit 1; }

need_cmd() {
    command -v "$1" >/dev/null 2>&1 || die "required command not found: $1"
}

# Convert an absolute Unix path to a Wine Z: path.
to_win() {
    local path
    path="$(readlink -f "$1")"
    printf 'Z:%s' "${path//\//\\}"
}

default_prefix() {
    printf '%s' "${WELSONJS_WINEPREFIX:-${XDG_DATA_HOME:-$HOME/.local/share}/welsonjs/wine-prefix}"
}

default_work_dir() {
    printf '%s' "$welsonjs_repo_root/native/out/wine"
}

read_pin() {
    local key="$1" file="$2" line
    while IFS= read -r line || [ -n "$line" ]; do
        case "$line" in
            ''|\#*) continue ;;
        esac
        if [ "${line%% *}" = "$key" ] || [ "${line%%=*}" = "$key" ]; then
            if [ "${line#*=}" != "$line" ]; then
                printf '%s' "${line#*=}"
            else
                printf '%s' "${line#* }"
            fi
            return 0
        fi
    done < "$file"
    die "pin $key not found in $file"
}

# Load KEY=value lines written by setup.sh. Values are not evaluated.
load_prefix_env() {
    local file="$1" line key value
    [ -f "$file" ] || die "prefix is not provisioned: $file (run native/wine/setup.sh)"
    while IFS= read -r line || [ -n "$line" ]; do
        case "$line" in
            ''|\#*) continue ;;
        esac
        key="${line%%=*}"
        value="${line#*=}"
        case "$key" in
            WELSONJS_NTDLL_MODE|WELSONJS_NTDLL_PATCHED|WELSONJS_NTDLL_SYSTEM|WELSONJS_WBEMPROX_PATCHED|WELSONJS_WBEMPROX_SYSTEM|WELSONJS_KERNELBASE_PATCHED|WELSONJS_KERNELBASE_SYSTEM|WELSONJS_KERNEL32_PATCHED|WELSONJS_KERNEL32_SYSTEM|WELSONJS_D3D11_PATCHED|WELSONJS_D3D11_SYSTEM|WELSONJS_RPCRT4_PATCHED|WELSONJS_RPCRT4_SYSTEM|WELSONJS_WINE_BIN|WELSONJS_ENGINE|WELSONJS_IMAGE|WELSONJS_WINE_COMMIT)
                printf -v "$key" '%s' "$value"
                export "${key?}"
                ;;
        esac
    done < "$file"
}

find_system_ntdll() {
    local wine_bin dir cand found
    wine_bin="${1:-$(command -v wine || true)}"
    [ -n "$wine_bin" ] || return 1
    wine_bin="$(readlink -f "$wine_bin")"
    dir="$(dirname "$wine_bin")"
    for cand in \
        "$dir/../lib/wine/x86_64-windows/ntdll.dll" \
        "$dir/../lib64/wine/x86_64-windows/ntdll.dll" \
        /usr/lib/x86_64-linux-gnu/wine/x86_64-windows/ntdll.dll \
        /usr/lib/wine/x86_64-windows/ntdll.dll \
        /usr/lib64/wine/x86_64-windows/ntdll.dll \
        /usr/local/lib/wine/x86_64-windows/ntdll.dll \
        /usr/local/lib64/wine/x86_64-windows/ntdll.dll \
        /opt/wine-devel/lib/wine/x86_64-windows/ntdll.dll
    do
        if [ -f "$cand" ]; then
            readlink -f "$cand"
            return 0
        fi
    done
    found="$(find /usr/lib /usr/local/lib /usr/lib64 -path '*/x86_64-windows/ntdll.dll' -print -quit 2>/dev/null || true)"
    [ -n "$found" ] || return 1
    readlink -f "$found"
}

# Run a command, bind-mounting the patched ntdll when the prefix uses a
# prebuilt Wine. Callers that go through xvfb-run must invoke
# lib/wine-run.sh: xvfb-run is a /bin/sh script and cannot call this function.
wine_run() {
    "$welsonjs_wine_dir/lib/wine-run.sh" "$@"
}

# Run a command under xvfb when there is no display, or when headless was
# requested. Native cscript.exe fails OLE window initialization without one.
run_display() {
    if [ "${WELSONJS_HEADLESS:-}" = "1" ] || [ -z "${DISPLAY:-}" ]; then
        need_cmd xvfb-run
        xvfb-run -a "$@"
    else
        "$@"
    fi
}

stop_wineserver() {
    if [ -n "${WINEPREFIX:-}" ] && command -v wineserver >/dev/null 2>&1; then
        wineserver -k >/dev/null 2>&1 || true
    fi
}
