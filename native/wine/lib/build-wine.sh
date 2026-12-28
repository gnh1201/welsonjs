#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
#
# Fetch the pinned Wine commit, apply native/wine/patches, and install a
# 64-bit build into the work directory. The system Wine is not replaced.
#
# Usage:
#   build-wine.sh --work-dir DIR [--jobs N] [--source-dir DIR]

set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source-path=SCRIPTDIR
# shellcheck source=common.sh
source "$script_dir/common.sh"

work_dir=""
jobs="$(nproc 2>/dev/null || echo 4)"
source_dir=""

while [ $# -gt 0 ]; do
    case "$1" in
        --work-dir) work_dir="$2"; shift 2 ;;
        --jobs) jobs="$2"; shift 2 ;;
        --source-dir) source_dir="$2"; shift 2 ;;
        -h|--help)
            echo "Usage: build-wine.sh --work-dir DIR [--jobs N] [--source-dir DIR]"
            exit 0
            ;;
        *) die "unknown option: $1" ;;
    esac
done

[ -n "$work_dir" ] || die "--work-dir is required"
case "$jobs" in
    ''|*[!0-9]*) die "--jobs must be a number" ;;
esac

need_cmd git
need_cmd make
need_cmd gcc

commit="$(read_pin wine-commit "$welsonjs_wine_dir/source-pins.txt")"
repository="$(read_pin wine-repository "$welsonjs_wine_dir/source-pins.txt")"
tag="$(read_pin wine-tag "$welsonjs_wine_dir/source-pins.txt")"
src="${source_dir:-$work_dir/wine-src}"
build="$work_dir/wine-build"
install_dir="$work_dir/wine-install"

mkdir -p "$work_dir"

if [ ! -d "$src/.git" ]; then
    log "fetching Wine $tag ($commit)"
    rm -rf "$src"
    git clone --depth 1 --branch "$tag" "$repository" "$src"
fi

head="$(git -C "$src" rev-parse HEAD)"
[ "$head" = "$commit" ] || die "Wine checkout is $head, expected $commit"
if [ -n "$(git -C "$src" status --porcelain)" ]; then
    # A previous patch application leaves the tree dirty. Reset and reapply
    # so the build always starts from the pinned commit plus our patches.
    git -C "$src" reset --hard "$commit"
    git -C "$src" clean -fd
fi

log "applying Wine patches"
for patch in "$welsonjs_wine_dir"/patches/*.patch; do
    [ -f "$patch" ] || continue
    git -C "$src" apply --check "$patch"
    git -C "$src" apply "$patch"
done

log "configuring Wine (--enable-win64)"
rm -rf "$build"
mkdir -p "$build"
(
    cd "$build"
    "$src/configure" --prefix="$install_dir" --enable-win64
    make -j "$jobs"
    make install
)

[ -x "$install_dir/bin/wine" ] || [ -x "$install_dir/bin/wine64" ] || die "Wine install did not produce a wine binary"
log "Wine installed in $install_dir"
