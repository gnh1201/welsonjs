#!/usr/bin/env bash
# WelsonJS TranspilerService and app.js transpile tests (#586)
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
#
# 1. Compiles the managed sources of WelsonJS.ManagedObject (without the WinForms
#    files, which Mono cannot build here) together with TranspilerServiceTests.cs
#    and runs them on Mono. They drive TranspilerService against a real pas2js.
# 2. Runs app-transpile-harness.js on Node.js: the real require() of app.js with a
#    mocked service and a mocked WScript.Shell Exec.
#
# Usage:
#   native/pas2js/tests/run-tests.sh [--pas2js-dir <dir>] [--work-dir <dir>]
#
# --pas2js-dir is the folder with bin/pas2js made by build-pas2js.sh (by default
# <repository>/native/out/pas2js/<platform of the machine>). --work-dir receives the
# build and the scratch files (by default <repository>/native/out/pas2js/tests; it is
# deleted and made again). Requirements: Linux, mono (mcs and the runtime) and
# Node.js. See README.md.

set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script_path="$script_dir/$(basename "${BASH_SOURCE[0]}")"
repo_dir="$(cd "$script_dir/../../.." && pwd)"
base_out="$repo_dir/native/out/pas2js"
managed="$repo_dir/native/WelsonJS.Augmented/WelsonJS.ManagedObject"

pas2js_dir=""
work_dir="$base_out/tests"

usage() {
    sed -n '/^# Usage:/,/^#$/p' "$script_path" | sed 's/^# \{0,1\}//'
}

fail() { echo "[ERROR] $*" >&2; exit 1; }
log() { echo "[*] $*"; }

while [ $# -gt 0 ]; do
    case "$1" in
        --pas2js-dir) [ $# -ge 2 ] || fail "--pas2js-dir needs a value"; pas2js_dir="$2"; shift 2 ;;
        --work-dir)   [ $# -ge 2 ] || fail "--work-dir needs a value"; work_dir="$2"; [ -n "$work_dir" ] || fail "--work-dir needs a non-empty path"; shift 2 ;;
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
[ "$(uname -s)" = "Linux" ] || fail "These tests run on Linux (they use POSIX paths and symbolic links)"
[ -x "$pas2js_dir/bin/pas2js" ] || fail "pas2js was not found at $pas2js_dir/bin/pas2js; run native/pas2js/build-pas2js.sh first"
[ -f "$pas2js_dir/bin/pas2js.cfg" ] || fail "$pas2js_dir/bin/pas2js.cfg is missing"
pas2js_dir="$(cd "$pas2js_dir" && pwd)"
command -v mcs >/dev/null 2>&1 || fail "mcs is required (Debian/Ubuntu: apt-get install mono-mcs)"
command -v mono >/dev/null 2>&1 || fail "mono is required (Debian/Ubuntu: apt-get install mono-runtime)"
command -v node >/dev/null 2>&1 || fail "Node.js is required"

# only a folder this script made may be deleted
if [ -e "$work_dir" ]; then
    [ -f "$work_dir/.welsonjs-pas2js-tests" ] || [ -z "$(ls -A "$work_dir")" ] || fail "$work_dir exists and is not a work folder of this script; use another --work-dir"
    rm -rf -- "$work_dir"
fi
mkdir -p "$work_dir/scratch" "$work_dir/appdata"
work_dir="$(cd "$work_dir" && pwd)"
touch "$work_dir/.welsonjs-pas2js-tests"

log "Compiling the Mono tests"
mcs -nowarn:0168,0219,0414,0649,0169,0618,0612 -out:"$work_dir/TranspilerServiceTests.exe" -r:System.Xml \
    "$managed/ByRefArgument.cs" "$managed/DebugEvents.cs" "$managed/External/SZDDComp.cs" "$managed/IniDocument.cs" "$managed/ManagedObject.cs" \
    "$managed/ManagedObjectWrapper.cs" "$managed/MsCompress.cs" "$managed/NamedSharedMemory.cs" "$managed/ProcessControl.cs" \
    "$managed/ProfileStringFile.cs" "$managed/RcwCollector.cs" "$managed/TranspilerService.cs" \
    "$script_dir/DialogStub.cs" "$script_dir/TranspilerServiceTests.cs"

log "Running the Mono tests"
mono_status=0
XDG_CONFIG_HOME="$work_dir/appdata" mono "$work_dir/TranspilerServiceTests.exe" "$work_dir/scratch" "$pas2js_dir" || mono_status=$?

log "Running the Node.js harness for app.js"
node_status=0
node "$script_dir/app-transpile-harness.js" "$work_dir/scratch/hello.js.out" "$repo_dir/app.js" || node_status=$?

if [ "$mono_status" -ne 0 ] || [ "$node_status" -ne 0 ]; then
    fail "Tests failed (Mono: exit $mono_status, Node.js: exit $node_status)"
fi
log "All tests passed"
