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
# Resolve paths before cd "$build", so a relative --work-dir or --source-dir
# given on a direct call still points at the same directory.
work_dir="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$work_dir")"
if [ -n "$source_dir" ]; then
    source_dir="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$source_dir")"
fi
case "$jobs" in
    ''|*[!0-9]*) die "--jobs must be a number" ;;
esac

need_cmd git
need_cmd make
need_cmd gcc

commit="$(read_pin wine-commit "$welsonjs_wine_dir/source-pins.txt")"
repository="$(read_pin wine-repository "$welsonjs_wine_dir/source-pins.txt")"
tag="$(read_pin wine-tag "$welsonjs_wine_dir/source-pins.txt")"
# Only the checkout this script created is reset. A --source-dir the caller
# supplied is never reset or cleaned.
if [ -n "$source_dir" ]; then
    src="$source_dir"
    owned_src=0
else
    src="$work_dir/wine-src"
    owned_src=1
fi
build="$work_dir/wine-build"
install_dir="$work_dir/wine-install"

mkdir -p "$work_dir"

if [ ! -d "$src/.git" ]; then
    if [ "$owned_src" != 1 ] && [ -e "$src" ] && [ -n "$(ls -A "$src" 2>/dev/null || true)" ]; then
        die "--source-dir is not a Wine git checkout: $src"
    fi
    log "fetching Wine $tag ($commit)"
    rm -rf "$src"
    git clone --depth 1 --branch "$tag" "$repository" "$src"
fi

head="$(git -C "$src" rev-parse HEAD)"
dirty="$(git -C "$src" status --porcelain)"
if [ "$owned_src" = 1 ]; then
    # A previous run of this script leaves the tree dirty after applying patches.
    if [ "$head" != "$commit" ] || [ -n "$dirty" ]; then
        # The checkout is shallow, so it lacks the commit after the pin changes.
        if ! git -C "$src" cat-file -e "$commit^{commit}" 2>/dev/null; then
            log "fetching Wine $tag ($commit)"
            git -C "$src" fetch --depth 1 "$repository" "refs/tags/$tag"
        fi
        git -C "$src" reset --hard "$commit"
        git -C "$src" clean -fd
    fi
else
    [ "$head" = "$commit" ] || die "Wine checkout is $head, expected $commit"
    if [ -n "$dirty" ]; then
        # A previous run leaves the supplied checkout with the patches applied.
        # If reversing those patches restores a clean tree at the pinned commit,
        # the only changes are ours. Reverse them and apply them again below.
        patches_only=1
        applied=()
        reversed=()
        for patch in "$welsonjs_wine_dir"/patches/*.patch; do
            [ -f "$patch" ] || continue
            applied=("$patch" "${applied[@]}")
        done
        # Check every reversal before changing the checkout.
        for patch in "${applied[@]}"; do
            git -C "$src" apply -R --check "$patch" >/dev/null 2>&1 || { patches_only=0; break; }
        done
        if [ "$patches_only" = 1 ]; then
            for patch in "${applied[@]}"; do
                git -C "$src" apply -R "$patch" || { patches_only=0; break; }
                reversed=("$patch" "${reversed[@]}")
            done
        fi
        if [ "$patches_only" = 1 ] && [ -z "$(git -C "$src" status --porcelain)" ]; then
            log "reversed the patches left in $src by an earlier run"
        else
            # Leave the supplied checkout as it was found.
            for patch in "${reversed[@]}"; do
                git -C "$src" apply "$patch" || warn "could not restore $patch in $src"
            done
            die "--source-dir has local changes. This script does not reset a checkout you supplied. Reset it to $commit, or omit --source-dir."
        fi
    fi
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

[ -x "$install_dir/bin/wine" ] || die "Wine install did not produce a wine binary"
log "Wine installed in $install_dir"
