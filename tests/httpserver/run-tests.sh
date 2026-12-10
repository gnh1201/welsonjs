#!/usr/bin/env bash
# Tests of lib/httpserver.js
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
#
# 1. core-tests.js on Node.js: parser, responses, connections, routing, static files.
# 2. winsock-e2e.js on Node.js: the MSWinsock transport (with COM stand-ins) over real
#    TCP, driven by curl and raw sockets.
# 3. With --wine: core-tests.js again under `wine cscript` (the JScript engine of Wine).
# The ES3 syntax of lib/httpserver.js and the tests is checked when the acorn package is
# installed (NODE_PATH or a local node_modules).
#
# Usage:
#   tests/httpserver/run-tests.sh [--wine]

set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_dir="$(cd "$script_dir/../.." && pwd)"
use_wine=0

for arg in "$@"; do
    case "$arg" in
        --wine) use_wine=1 ;;
        -h|--help) sed -n '/^# Usage:/,/^$/p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) echo "Unknown option: $arg" >&2; exit 2 ;;
    esac
done

fail() { echo "[ERROR] $*" >&2; exit 1; }
log() { echo "[*] $*"; }

command -v node >/dev/null 2>&1 || fail "Node.js is required"
command -v curl >/dev/null 2>&1 || fail "curl is required"

status=0

if node -e "require('acorn')" >/dev/null 2>&1; then
    log "ES3 syntax"
    node -e "
        var acorn = require('acorn'), fs = require('fs'), bad = 0;
        ['lib/httpserver.js', 'tests/httpserver/core-tests.js', 'examples/httpserver.js'].forEach(function(f) {
            try { acorn.parse(fs.readFileSync('$repo_dir/' + f, 'utf8'), { ecmaVersion: 3 }); console.log('ok   ' + f); }
            catch (e) { console.log('FAIL ' + f + ': ' + e.message); bad = 1; }
        });
        process.exit(bad);
    " || status=1
else
    log "ES3 syntax: skipped (the acorn package is not installed)"
fi

log "Core tests (Node.js)"
node "$script_dir/core-tests.js" || status=1

log "Winsock transport over TCP (Node.js, curl)"
node "$script_dir/winsock-e2e.js" || status=1

if [ "$use_wine" -eq 1 ]; then
    command -v wine >/dev/null 2>&1 || fail "--wine needs wine"
    log "Core tests (wine cscript)"
    win_path="$(winepath -w "$script_dir/core-tests.js" 2>/dev/null)" || fail "winepath failed"
    # a failing test exits non-zero; keep going so its output and the summary are printed
    out="$(WINEDEBUG=-all wine cscript //nologo "$win_path" 2>&1 | tr -d '\r')" || true
    echo "$out"
    echo "$out" | grep -Eq '^[0-9]+ passed, 0 failed$' || status=1
fi

[ "$status" -eq 0 ] || fail "Tests failed"
log "All tests passed"
