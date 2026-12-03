#!/usr/bin/env bash
# WelsonJS pas2js setup script for Linux
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
#
# Downloads the official pas2js release in release-archives.txt (the Free
# Pascal project's Object Pascal to JavaScript transpiler, version.txt), checks
# its SHA-256, and unpacks it to <out-dir>/<platform>. Nothing is compiled from
# source and nothing is installed system-wide. Afterwards the script compiles
# samples/poc.pas as a smoke test (--no-smoke-test skips it).
#
# The output folder is <out-dir>/<platform> (platform: linux-x86_64 or
# linux-aarch64, chosen from the machine; --platform overrides it, for example
# win64-x86_64 to fetch the Windows release for inspection). It holds the
# release as it is (bin/, packages/, demo/, tools/) plus BUILDINFO.txt. The
# archive is unpacked into a staging folder first, and the previous output is
# replaced only once the new one is complete. A run is skipped when BUILDINFO.txt
# records the same archive hash and the compiler is in place (--force repeats it).
#
# Usage:
#   native/pas2js/build-pas2js.sh [--out-dir <dir>] [--platform <name>] [--force] [--no-smoke-test]
#
# Requirements: curl, unzip, sha256sum (coreutils). The smoke test runs on
# the build machine, so it is skipped for a platform other than the machine's.
# run-poc.sh then needs Node.js.

set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script_path="$script_dir/$(basename "${BASH_SOURCE[0]}")"

out_dir="$script_dir/../../out/pas2js"
platform=""
force=0
smoke_test=1

usage() {
    sed -n '/^# Usage:/,/^#$/p' "$script_path" | sed 's/^# \{0,1\}//'
}

fail() { echo "[ERROR] $*" >&2; exit 1; }
log() { echo "[*] $*"; }

while [ $# -gt 0 ]; do
    case "$1" in
        --out-dir)       [ $# -ge 2 ] || fail "--out-dir needs a value"; out_dir="$2"; shift 2 ;;
        --platform)      [ $# -ge 2 ] || fail "--platform needs a value"; platform="$2"; shift 2 ;;
        --force)         force=1; shift ;;
        --no-smoke-test) smoke_test=0; shift ;;
        -h|--help)       usage; exit 0 ;;
        *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
done

machine_platform=""
case "$(uname -s)-$(uname -m)" in
    Linux-x86_64)          machine_platform="linux-x86_64" ;;
    Linux-aarch64|Linux-arm64) machine_platform="linux-aarch64" ;;
esac
[ -n "$platform" ] || platform="$machine_platform"
[ -n "$platform" ] || fail "No pas2js release for $(uname -s) $(uname -m); use --platform"

for tool in curl unzip sha256sum; do
    command -v "$tool" >/dev/null 2>&1 || fail "$tool is required"
done

version="$(tr -d '[:space:]' < "$script_dir/version.txt")"
entry="$(grep -E "^$platform[[:space:]]" "$script_dir/release-archives.txt" || true)"
[ -n "$entry" ] || fail "release-archives.txt has no entry for $platform"
read -r _ archive_sha archive_url <<< "$entry"

mkdir -p "$out_dir"
out_dir="$(cd "$out_dir" && pwd)"
platform_dir="$out_dir/$platform"
stage_dir="$out_dir/.$platform.stage"
download_file="$out_dir/.$platform.zip"
exe="pas2js"
case "$platform" in win64-*) exe="pas2js.exe" ;; esac

if [ "$force" -eq 0 ] && [ -f "$platform_dir/BUILDINFO.txt" ] && [ -f "$platform_dir/bin/$exe" ] \
    && grep -qF "SHA-256: $archive_sha" "$platform_dir/BUILDINFO.txt"; then
    log "pas2js $version for $platform is already in $platform_dir (use --force to repeat)"
else
    rm -rf -- "$stage_dir" "$download_file"
    log "Downloading $archive_url"
    curl -fsSL --retry 3 -o "$download_file" "$archive_url" || fail "Download failed: $archive_url"
    actual_sha="$(sha256sum "$download_file" | cut -d' ' -f1)"
    if [ "$actual_sha" != "$archive_sha" ]; then
        rm -f -- "$download_file"
        fail "SHA-256 mismatch for $archive_url: expected $archive_sha, got $actual_sha"
    fi
    log "SHA-256 verified"

    mkdir -p "$stage_dir"
    unzip -q "$download_file" -d "$stage_dir"
    # The archive holds one top folder, pas2js-<platform>-<version>.
    top="$(find "$stage_dir" -mindepth 1 -maxdepth 1 -type d)"
    [ "$(echo "$top" | wc -l)" -eq 1 ] && [ -f "$top/bin/$exe" ] || fail "Unexpected archive layout: no single top folder with bin/$exe"
    case "$top" in *"-$version") ;; *) fail "The archive is not pas2js $version: $(basename "$top")" ;; esac
    chmod +x "$top/bin/"* 2>/dev/null || true
    {
        echo "pas2js $version built for WelsonJS (unmodified official release)"
        echo "Source: $archive_url"
        echo "SHA-256: $archive_sha"
        echo "Platform: $platform"
        echo "Fetched: $(date -u '+%Y-%m-%d %H:%M:%SZ')"
    } > "$top/BUILDINFO.txt"

    rm -rf -- "$platform_dir"
    mv -- "$top" "$platform_dir"
    rm -rf -- "$stage_dir" "$download_file"
    log "pas2js $version unpacked to $platform_dir"
fi

if [ "$smoke_test" -eq 1 ] && [ "$platform" = "$machine_platform" ]; then
    smoke_dir="$out_dir/smoke-$platform"
    rm -rf -- "$smoke_dir"
    mkdir -p "$smoke_dir"
    "$platform_dir/bin/pas2js" -Tnodejs -Jc -Jirtl.js "-FU$smoke_dir" "-FE$smoke_dir" "$script_dir/samples/poc.pas" > "$smoke_dir/compile.log" 2>&1 \
        || { cat "$smoke_dir/compile.log" >&2; fail "The smoke test failed: pas2js could not compile samples/poc.pas"; }
    [ -s "$smoke_dir/poc.js" ] || fail "The smoke test failed: no poc.js was written"
    log "Smoke test: samples/poc.pas compiled to $smoke_dir/poc.js"
fi
