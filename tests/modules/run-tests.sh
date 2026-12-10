#!/usr/bin/env bash
# Tests of lib/ modules (tests/modules/*-tests.js)
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
#
# Runs every tests/modules/*-tests.js on Node.js and, with --wine, under `wine cscript`
# (the JScript engine of Wine). The ES3 syntax of each tested module and test file is
# checked when the acorn package is installed (NODE_PATH or a local node_modules).
#
# Usage:
#   tests/modules/run-tests.sh [--wine] [name ...]     e.g. run-tests.sh --wine punycode

set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_dir="$(cd "$script_dir/../.." && pwd)"
use_wine=0
names=()

for arg in "$@"; do
    case "$arg" in
        --wine) use_wine=1 ;;
        -h|--help) sed -n '/^# Usage:/,/^$/p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        -*) echo "Unknown option: $arg" >&2; exit 2 ;;
        *) names+=("$arg") ;;
    esac
done

fail() { echo "[ERROR] $*" >&2; exit 1; }
log() { echo "[*] $*"; }

command -v node >/dev/null 2>&1 || fail "Node.js is required"

if [ "${#names[@]}" -eq 0 ]; then
    for f in "$script_dir"/*-tests.js; do
        n="$(basename "$f")"; names+=("${n%-tests.js}")
    done
fi

status=0
for name in "${names[@]}"; do
    test_file="$script_dir/$name-tests.js"
    [ -f "$test_file" ] || fail "No such test: $test_file"

    if node -e "require('acorn')" >/dev/null 2>&1; then
        log "$name: ES3 syntax"
        node -e "
            var acorn = require('acorn'), fs = require('fs'), bad = 0;
            ['lib/$name.js', 'tests/modules/$name-tests.js'].forEach(function(f) {
                try { acorn.parse(fs.readFileSync('$repo_dir/' + f, 'utf8'), { ecmaVersion: 3, allowReturnOutsideFunction: true }); console.log('ok   ' + f); }
                catch (e) { console.log('FAIL ' + f + ': ' + e.message); bad = 1; }
            });
            process.exit(bad);
        " || status=1
    fi

    log "$name: Node.js"
    node "$test_file" || status=1

    if [ "$use_wine" -eq 1 ]; then
        command -v wine >/dev/null 2>&1 || fail "--wine needs wine"
        log "$name: wine cscript"
        win_path="$(winepath -w "$test_file" 2>/dev/null)" || fail "winepath failed"
        # a failing test exits non-zero; keep going so its output and the summary are printed
        out="$(WINEDEBUG=-all wine cscript //nologo "$win_path" 2>&1 | tr -d '\r')" || true
        echo "$out"
        if ! echo "$out" | grep -Eq '^[0-9]+ passed, [0-9]+ failed$'; then
            echo "(no summary line: the script stopped at an uncaught error, which Wine's cscript does not print)"
        fi
        echo "$out" | grep -Eq '^[0-9]+ passed, 0 failed$' || status=1
    fi
done

[ "$status" -eq 0 ] || fail "Tests failed"
log "All tests passed"
