# shellcheck shell=bash
# The functions use variables set by setup.sh.
# shellcheck disable=SC2154
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
#
# Install the patched d2d1.dll as the prefix's d2d1_wine.dll. If that build
# cannot run, warn prominently and keep the d2d1_wine.dll that
# tools/build_hta_shims.py copied from the Wine in use.
# Sourced by setup.sh.

d2d1_fallback_reason=""

print_d2d1_fallback_warning() {
    [ $# -gt 0 ] || set -- ""
    [ -n "$d2d1_fallback_reason" ] || return 0
    local color="" reset="" line="=============================================================================="
    local text fix
    if [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-}" != "dumb" ]; then
        color=$'\e[1;91m'
        reset=$'\e[0m'
    fi
    case "$d2d1_fallback_reason" in
        "missing required tool(s):"*)
            fix="Install the missing tool(s) (git, tar, findutils, mingw-w64, or the Wine development tools for widl and winegcc), then re-run native/wine/setup.sh." ;;
        "fetching Wine "*)
            fix="Check the network connection, then re-run native/wine/setup.sh." ;;
        *)
            fix="Fix the error shown above, then re-run native/wine/setup.sh." ;;
    esac

    local -a lines=()
    if [ "$1" = "summary" ]; then
        lines+=("  REMINDER FROM EARLIER IN SETUP:")
    fi
    if [ "${build_wine:-0}" = 1 ]; then
        lines+=("  WARNING: rebuilding d2d1.dll failed.")
        lines+=("  This prefix keeps the d2d1.dll from the Wine built by --build-wine.")
    else
        lines+=("  WARNING: the d2d1 performance patch was NOT applied!")
        lines+=("  The Wine HTA UI will be slow: expect seconds of lag on mouse move and click.")
        lines+=("  Setup continues with Wine's stock (unpatched) d2d1.")
    fi
    lines+=("  Reason: $d2d1_fallback_reason")
    lines+=("  How to fix: $fix")
    printf '\n%s%s%s\n' "$color" "$line" "$reset"
    for text in "${lines[@]}"; do
        printf '%s%s%s\n' "$color" "$text" "$reset"
    done
    printf '%s%s%s\n\n' "$color" "$line" "$reset"
}

install_patched_d2d1() {
    local d2d1_patched="$work_dir/d2d1-welsonjs.dll"
    local d2d1_status="$work_dir/d2d1-build-failure.txt"
    local d2d1_rc=0
    local d2d1_source_args=()
    if [ -d "$work_dir/wine-src/.git" ]; then
        d2d1_source_args=(--source-dir "$work_dir/wine-src")
    fi
    rm -f "$d2d1_status" "$d2d1_patched" || true
    d2d1_fallback_reason=""
    log "building patched d2d1.dll from Wine $pinned_tag with native/wine/patches"

    # Keep errexit active inside the build script.
    set +e
    "$script_dir/lib/build-d2d1.sh" --work-dir "$work_dir" --wine-dll-dir "$wine_dll_dir" \
        --output "$d2d1_patched" --jobs "$jobs" --status-file "$d2d1_status" "${d2d1_source_args[@]}"
    d2d1_rc=$?
    set -e

    if [ "$d2d1_rc" -ne 0 ]; then
        if [ -s "$d2d1_status" ]; then
            IFS= read -r d2d1_fallback_reason < "$d2d1_status" || true
        fi
        [ -n "$d2d1_fallback_reason" ] || d2d1_fallback_reason="lib/build-d2d1.sh failed (exit $d2d1_rc)"
    elif [ ! -s "$d2d1_patched" ]; then
        d2d1_fallback_reason="lib/build-d2d1.sh did not produce $d2d1_patched"
    # Copy beside the target and rename, so a failed copy keeps the working DLL.
    elif ! { cp -f "$d2d1_patched" "$sys32/d2d1_wine.dll.new" \
            && mv -f "$sys32/d2d1_wine.dll.new" "$sys32/d2d1_wine.dll"; }; then
        d2d1_fallback_reason="copying the patched d2d1.dll to $sys32/d2d1_wine.dll failed"
        rm -f "$sys32/d2d1_wine.dll.new" || true
    else
        log "installed patched d2d1.dll as $sys32/d2d1_wine.dll"
    fi
    rm -f "$d2d1_status" || true
    print_d2d1_fallback_warning
}
