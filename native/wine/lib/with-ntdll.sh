#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
#
# Run a command in a private user+mount namespace where the system Wine
# x86_64 ntdll.dll is bind-mounted from the patched copy. The system file
# is not modified. The network namespace is left alone so HTTP modules work.
#
# Requires: WELSONJS_NTDLL_PATCHED, WELSONJS_NTDLL_SYSTEM

set -euo pipefail

: "${WELSONJS_NTDLL_PATCHED:?WELSONJS_NTDLL_PATCHED is not set}"
: "${WELSONJS_NTDLL_SYSTEM:?WELSONJS_NTDLL_SYSTEM is not set}"

[ -f "$WELSONJS_NTDLL_PATCHED" ] || { echo "[ERROR] patched ntdll not found: $WELSONJS_NTDLL_PATCHED" >&2; exit 1; }
[ -f "$WELSONJS_NTDLL_SYSTEM" ] || { echo "[ERROR] system ntdll not found: $WELSONJS_NTDLL_SYSTEM" >&2; exit 1; }

if ! command -v unshare >/dev/null 2>&1; then
    echo "[ERROR] unshare is required (util-linux)" >&2
    exit 1
fi

# -U user namespace, -r map root, -m mount namespace.
# -n is intentionally omitted: the verification scripts used it for isolation,
# but the launcher needs the host network.
# shellcheck disable=SC2016
exec unshare -Urm bash -c '
  set -euo pipefail
  mount --bind "$1" "$2" || exit 97
  mount -o remount,ro,bind "$2" 2>/dev/null || true
  shift 2
  exec "$@"
' _ "$WELSONJS_NTDLL_PATCHED" "$WELSONJS_NTDLL_SYSTEM" "$@"
