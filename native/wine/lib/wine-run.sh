#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
#
# Executable wrapper around the patched-ntdll bind mount.
# xvfb-run is a /bin/sh script and cannot call the bash function wine_run,
# so setup.sh and welsonjs-wine pass this script instead.
#
# WELSONJS_NTDLL_MODE=bind runs the command through with-ntdll.sh.
# Any other value runs the command directly.

set -euo pipefail

here="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"

if [ "${WELSONJS_NTDLL_MODE:-}" = "bind" ] || [ -n "${WELSONJS_WBEMPROX_PATCHED:-}" ]; then
    exec "$here/with-ntdll.sh" "$@"
fi
exec "$@"
