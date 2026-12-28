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
# When WINE_SRC points at a Wine checkout that contains commit.txt, the
# script also checks that the ntdll patch applies to that commit.

set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
wine_root="$(cd "$script_dir/.." && pwd)"

python3 -m py_compile \
    "$wine_root"/tools/*.py \
    "$wine_root"/tests/test_pe_tools.py
python3 "$wine_root/tests/test_pe_tools.py"

bash -n "$wine_root/setup.sh"
bash -n "$wine_root/bin/welsonjs-wine"
bash -n "$wine_root/lib/common.sh"
bash -n "$wine_root/lib/with-ntdll.sh"
bash -n "$wine_root/lib/build-wine.sh"
bash -n "$wine_root/tests/run-tests.sh"

if command -v shellcheck >/dev/null 2>&1; then
    shellcheck -x "$wine_root/setup.sh" \
        "$wine_root/bin/welsonjs-wine" \
        "$wine_root/lib/common.sh" \
        "$wine_root/lib/with-ntdll.sh" \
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
