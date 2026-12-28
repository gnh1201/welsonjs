#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
#
# Syntax and unit checks for native/wine. Does not pull the Windows image.
#
# Usage:
#   native/wine/tests/run-tests.sh
#
# When WINE_SRC points at a Wine checkout that contains the commit pinned
# in commit.txt, the script also checks that the ntdll patch applies.

set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
wine_root="$(cd "$script_dir/.." && pwd)"

python3 -m py_compile \
    "$wine_root"/tools/*.py \
    "$wine_root"/tests/test_pe_tools.py
python3 "$wine_root/tests/test_pe_tools.py"

bash -n "$wine_root/setup.sh"
# RegAsm has to load mscorlib from the C:\ framework path. A Z:\ path of the
# same file fails with RA0000.
# shellcheck disable=SC2016
if grep -n 'to_win "$mscorlib"' "$wine_root/setup.sh" >/dev/null; then
    echo "[ERROR] setup.sh still registers mscorlib through a Z: path" >&2
    exit 1
fi
# shellcheck disable=SC2016
grep -F 'to_c_win "$mscorlib"' "$wine_root/setup.sh" >/dev/null \
    || { echo "[ERROR] setup.sh does not register mscorlib from its C: path" >&2; exit 1; }
grep -F 'C:\welsonjs\WelsonJS.ManagedObject.dll' "$wine_root/setup.sh" >/dev/null \
    || { echo "[ERROR] setup.sh does not register ManagedObject from C:\\welsonjs" >&2; exit 1; }
# Roslyn csc.exe cannot load System.dll from this prefix unless DEVPATH and
# the developer-installation config are both set.
grep -F "DEVPATH='C:\\windows\\Microsoft.NET\\Framework64\\v4.0.30319'" "$wine_root/setup.sh" >/dev/null \
    || { echo "[ERROR] setup.sh does not pass DEVPATH to Roslyn csc.exe" >&2; exit 1; }
grep -F 'enable_csc_devpath.py' "$wine_root/setup.sh" >/dev/null \
    || { echo "[ERROR] setup.sh does not enable DEVPATH in csc.exe.config" >&2; exit 1; }
bash -n "$wine_root/bin/welsonjs-wine"
bash -n "$wine_root/lib/common.sh"
bash -n "$wine_root/lib/with-ntdll.sh"
bash -n "$wine_root/lib/build-wine.sh"
bash -n "$wine_root/lib/wine-run.sh"
bash -n "$wine_root/tests/run-tests.sh"

# xvfb-run is /bin/sh and cannot call a bash function. Headless runs must
# invoke lib/wine-run.sh, which is an executable.
headless_dir="$(mktemp -d)"
trap 'rm -rf "$headless_dir"' EXIT
cat > "$headless_dir/xvfb-run" <<'EOF'
#!/bin/sh
if [ "$1" = "-a" ]; then
    shift
fi
exec "$@"
EOF
chmod +x "$headless_dir/xvfb-run"
# shellcheck source-path=SCRIPTDIR/..
# shellcheck source=lib/common.sh
# The regression calls the same helpers setup.sh uses.
(
    # shellcheck disable=SC1091
    source "$wine_root/lib/common.sh"
    export PATH="$headless_dir:$PATH"
    export DISPLAY=""
    export WELSONJS_HEADLESS=1
    export WELSONJS_NTDLL_MODE=builtin
    out="$(run_display "$wine_root/lib/wine-run.sh" echo headless-ok)"
    [ "$out" = "headless-ok" ] || {
        echo "[ERROR] headless run_display failed: $out" >&2
        exit 1
    }
)
rm -rf "$headless_dir"
trap - EXIT
echo "[*] headless run_display invokes wine-run.sh"

if command -v shellcheck >/dev/null 2>&1; then
    shellcheck -x "$wine_root/setup.sh" \
        "$wine_root/bin/welsonjs-wine" \
        "$wine_root/lib/common.sh" \
        "$wine_root/lib/with-ntdll.sh" \
        "$wine_root/lib/wine-run.sh" \
        "$wine_root/lib/build-wine.sh" \
        "$wine_root/tests/run-tests.sh"
else
    echo "[WARN] shellcheck is not installed; skipped" >&2
fi

if [ -n "${WINE_SRC:-}" ]; then
    commit="$(tr -d '[:space:]' < "$wine_root/commit.txt")"
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    git -C "$WINE_SRC" archive "$commit" \
        dlls/ntdll/ntdll.spec dlls/ntdll/rtl.c dlls/ntdll/version.c \
        | tar -C "$tmp" -xf -
    (
        cd "$tmp"
        git apply --check "$wine_root/patches/0001-ntdll-ltsc2025-exports.patch"
    )
    rm -rf "$tmp"
    trap - EXIT
    echo "[*] patch applies to Wine $commit"
fi

echo "[*] native/wine checks passed"
