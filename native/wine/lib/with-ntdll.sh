#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
#
# Run a command in a private user+mount namespace where patched Wine DLLs
# are bind-mounted over the copies Wine loads from its own directory.
# The system files are not modified. The network namespace is left alone
# so HTTP modules work.
#
# WELSONJS_NTDLL_MODE=bind mounts WELSONJS_NTDLL_PATCHED over
# WELSONJS_NTDLL_SYSTEM.
# When WELSONJS_WBEMPROX_PATCHED is set, that copy is mounted over
# WELSONJS_WBEMPROX_SYSTEM.

set -euo pipefail

if ! command -v unshare >/dev/null 2>&1; then
    echo "[ERROR] unshare is required (util-linux)" >&2
    exit 1
fi

mounts=()

if [ "${WELSONJS_NTDLL_MODE:-}" = "bind" ]; then
    : "${WELSONJS_NTDLL_PATCHED:?WELSONJS_NTDLL_PATCHED is not set}"
    : "${WELSONJS_NTDLL_SYSTEM:?WELSONJS_NTDLL_SYSTEM is not set}"
    [ -f "$WELSONJS_NTDLL_PATCHED" ] || { echo "[ERROR] patched ntdll not found: $WELSONJS_NTDLL_PATCHED" >&2; exit 1; }
    [ -f "$WELSONJS_NTDLL_SYSTEM" ] || { echo "[ERROR] system ntdll not found: $WELSONJS_NTDLL_SYSTEM" >&2; exit 1; }
    mounts+=("$WELSONJS_NTDLL_PATCHED" "$WELSONJS_NTDLL_SYSTEM")
fi

add_optional_mount() {
    local label="$1" patched="$2" system="$3"
    if [ -n "$patched" ]; then
        [ -n "$system" ] || { echo "[ERROR] system $label path is not set" >&2; exit 1; }
        [ -f "$patched" ] || { echo "[ERROR] patched $label not found: $patched" >&2; exit 1; }
        [ -f "$system" ] || { echo "[ERROR] system $label not found: $system" >&2; exit 1; }
        mounts+=("$patched" "$system")
    fi
}

add_optional_mount wbemprox "${WELSONJS_WBEMPROX_PATCHED:-}" "${WELSONJS_WBEMPROX_SYSTEM:-}"
add_optional_mount kernelbase "${WELSONJS_KERNELBASE_PATCHED:-}" "${WELSONJS_KERNELBASE_SYSTEM:-}"
add_optional_mount kernel32 "${WELSONJS_KERNEL32_PATCHED:-}" "${WELSONJS_KERNEL32_SYSTEM:-}"
add_optional_mount d3d11 "${WELSONJS_D3D11_PATCHED:-}" "${WELSONJS_D3D11_SYSTEM:-}"
add_optional_mount rpcrt4 "${WELSONJS_RPCRT4_PATCHED:-}" "${WELSONJS_RPCRT4_SYSTEM:-}"

if [ "${#mounts[@]}" -eq 0 ]; then
    exec "$@"
fi

# -U user namespace, -r map root, -m mount namespace.
# -n is intentionally omitted: the verification scripts used it for isolation,
# but the launcher needs the host network.
# The mount pairs are passed before the command. Each pair is source, target.
# shellcheck disable=SC2016
exec unshare -Urm bash -c '
  set -euo pipefail
  count="$1"
  shift
  i=0
  while [ "$i" -lt "$count" ]; do
    mount --bind "$1" "$2" || exit 97
    mount -o remount,ro,bind "$2" 2>/dev/null || true
    shift 2
    i=$((i + 1))
  done
  exec "$@"
' _ "$(( ${#mounts[@]} / 2 ))" "${mounts[@]}" "$@"
