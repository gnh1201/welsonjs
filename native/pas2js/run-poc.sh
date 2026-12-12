#!/usr/bin/env bash
# WelsonJS pas2js proof of concept (#586), part 1: compile and run on Node.js
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
#
# Compiles every samples/*.pas with the pas2js from build-pas2js.sh (ObjFPC
# or Delphi mode as the source says, -Pecmascript5, -Tnodejs, one .js file with
# rtl.js included), runs the result on Node.js, and compares the output with
# samples/<name>.expected.txt. Then it runs check-es3.js on the generated
# files, which lists what they need beyond ES3.
#
# This shows that the compiler works and what the output needs. It does not run
# the output on the built-in JScript engine of WelsonJS: that needs Windows
# (see README.md, "What is not verified").
#
# Usage:
#   native/pas2js/run-poc.sh [--pas2js-dir <dir>] [--out-dir <dir>]
#
# --pas2js-dir is the folder with bin/pas2js (by default <repository>/native/out/pas2js/
# <platform of the machine>). --out-dir receives the generated files (by default
# <repository>/native/out/pas2js/poc). Requirements: Node.js, and the setup of build-pas2js.sh.

set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script_path="$script_dir/$(basename "${BASH_SOURCE[0]}")"
base_out="$script_dir/../out/pas2js"

pas2js_dir=""
out_dir="$base_out/poc"

usage() {
    sed -n '/^# Usage:/,/^#$/p' "$script_path" | sed 's/^# \{0,1\}//'
}

fail() { echo "[ERROR] $*" >&2; exit 1; }
log() { echo "[*] $*"; }

while [ $# -gt 0 ]; do
    case "$1" in
        --pas2js-dir) [ $# -ge 2 ] || fail "--pas2js-dir needs a value"; pas2js_dir="$2"; shift 2 ;;
        --out-dir)    [ $# -ge 2 ] || fail "--out-dir needs a value"; out_dir="$2"; shift 2 ;;
        -h|--help)    usage; exit 0 ;;
        *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
done

if [ -z "$pas2js_dir" ]; then
    case "$(uname -s)-$(uname -m)" in
        Linux-x86_64) pas2js_dir="$base_out/x86_64-linux" ;;
        Linux-aarch64|Linux-arm64) pas2js_dir="$base_out/aarch64-linux" ;;
        *) fail "No default pas2js folder for this machine; use --pas2js-dir" ;;
    esac
fi
pas2js="$pas2js_dir/bin/pas2js"
[ -x "$pas2js" ] || fail "pas2js was not found at $pas2js; run native/pas2js/build-pas2js.sh first"
command -v node >/dev/null 2>&1 || fail "Node.js is required"

mkdir -p "$out_dir"
out_dir="$(cd "$out_dir" && pwd)"
# remove only what an earlier run of this script wrote for the same samples
for source in "$script_dir"/samples/*.pas; do
    name="$(basename "$source" .pas)"
    rm -f -- "$out_dir/$name.js" "$out_dir/$name.log" "$out_dir/$name.actual.txt"
done

failed=0
generated=()
for source in "$script_dir"/samples/*.pas; do
    name="$(basename "$source" .pas)"
    expected="$script_dir/samples/$name.expected.txt"
    [ -f "$expected" ] || fail "samples/$name.expected.txt is missing"

    if ! "$pas2js" -Tnodejs -Pecmascript5 -Jc -Jirtl.js "-FU$out_dir" "-FE$out_dir" "$source" > "$out_dir/$name.compile.log" 2>&1; then
        cat "$out_dir/$name.compile.log" >&2
        echo "[FAIL] $name: pas2js could not compile it"
        failed=1
        continue
    fi
    if ! node "$out_dir/$name.js" > "$out_dir/$name.actual.txt" 2> "$out_dir/$name.run.log"; then
        cat "$out_dir/$name.run.log" >&2
        echo "[FAIL] $name: the generated JavaScript failed on Node.js"
        failed=1
        continue
    fi
    if diff -u "$expected" "$out_dir/$name.actual.txt"; then
        echo "[PASS] $name: output matches samples/$name.expected.txt"
        generated+=("$out_dir/$name.js")
    else
        echo "[FAIL] $name: output differs from samples/$name.expected.txt"
        failed=1
    fi
done

if [ ${#generated[@]} -gt 0 ]; then
    echo
    # exit code 1 when a generated file does not parse as ES3 (with acorn installed)
    node "$script_dir/check-es3.js" "${generated[@]}" || fail "A generated file does not parse as ES3"
fi

[ "$failed" -eq 0 ] || fail "At least one sample failed"
log "Generated files are in $out_dir"
