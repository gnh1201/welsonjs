#!/usr/bin/env bash
# WelsonJS CrispEmbed build script for Linux
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
#
# The Linux counterpart of build-crispembed.ps1, for running crispembed-server
# on a separate server. It builds the same source (CrispEmbed at the commit in
# commit.txt, with its ggml submodule at the commit that CrispEmbed commit pins)
# with the same patches (patches/), and places a Linux CPU build in
# <out-dir>/linux-<arch>:
#   crispembed-server, crispembed (the CLI), crispembed-quantize, the ggml
#   shared libraries (ggml, ggml-base, ggml-cpu), the license and notice files
#   that CrispEmbed's package ships, BUILDINFO.txt and SHA256SUMS.txt.
#
# The build follows CrispEmbed's own Linux release: a fixed CPU baseline
# (GGML_NATIVE=OFF), no BLAS, and no OpenMP, so the binaries need nothing beyond
# the C and C++ runtimes. The executables link CrispEmbed statically
# (CRISPEMBED_BUILD_SHARED=OFF).
#
# The folder is flat and self-contained: every library is stored under its
# SONAME (for example libggml.so.0), with no symbolic links, and every binary
# finds the others through RUNPATH $ORIGIN (set with patchelf: CrispEmbed's
# executables set their own install RPATH, $ORIGIN/../lib), so the folder can be
# copied anywhere and run from there. The build fails when a binary lacks
# RUNPATH $ORIGIN or needs a library that cannot be found.
#
# Target: Ubuntu 26.04 LTS on x86_64 (x64) or aarch64 (arm64), with the
# distribution's GCC, CMake and Ninja. The build is native: the architecture is
# the one of the build machine. The Windows-only patch (icon and version
# information) has no effect here.
#
# Architectures:
#   x64   SSE4.2, AVX, AVX2, FMA, F16C and BMI2 (the GGML_NATIVE=OFF baseline,
#         as the Windows build); no AVX-512.
#   arm64 armv8.2-a+fp16+dotprod and no llamafile SGEMM, as CrispEmbed's Linux
#         release (for example AWS Graviton2 or Ampere Altra and newer).
#
# The work folder (--work-dir, by default $TMPDIR/welsonjs-crispembed-build) is
# deleted and recreated on every run, so the script uses only a new or empty
# folder, or one it created before (it holds .welsonjs-crispembed-build), that
# belongs to the current user. A lock (<work-dir>.lock) keeps two builds from
# using the same work folder at once.
#
# A build is skipped when <out-dir>/linux-<arch> was built from the same inputs
# (version, commit, architecture, OS release, patches and this script; the
# "Build ID" in BUILDINFO.txt) and its files match SHA256SUMS.txt.
#
# Source: the pinned commit and the ggml commit it pins are fetched with git. If
# that fails (--source auto), or with --source archive, the source archive in
# source-archive.txt (both commits in one folder, see README.md) is downloaded
# instead; it is used only if its SHA-256 matches.
#
# Usage:
#   native/crispembed/build-crispembed.sh [--out-dir <dir>] [--work-dir <dir>]
#       [--source auto|git|archive] [--jobs <n>] [--install-deps] [--force]
#
# Requirements: git, CMake, a C/C++ compiler (GCC), Ninja (optional; make
# otherwise), binutils (readelf), patchelf, flock (util-linux), curl and unzip
# (archive source only). --install-deps installs them with apt-get (sudo when
# not root).

set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script_path="$script_dir/$(basename "${BASH_SOURCE[0]}")"

out_dir="$script_dir/../../out/crispembed"
work_dir="${TMPDIR:-/tmp}/welsonjs-crispembed-build"
source_mode="auto"
jobs="$(nproc 2>/dev/null || echo 4)"
repository_url="https://github.com/CrispStrobe/CrispEmbed.git"
ggml_repository_url="https://github.com/CrispStrobe/ggml.git"
install_deps=0
force=0
# CMake targets and the executables they produce (crispembed-cli is crispembed).
targets=(crispembed-server crispembed-cli crispembed-quantize)
executables=(crispembed-server crispembed crispembed-quantize)

usage() {
    sed -n '/^# Usage:/,/^#$/p' "$script_path" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
    case "$1" in
        --out-dir)             out_dir="$2"; shift 2 ;;
        --work-dir)            work_dir="$2"; shift 2 ;;
        --source)              source_mode="$2"; shift 2 ;;
        --jobs)                jobs="$2"; shift 2 ;;
        --repository-url)      repository_url="$2"; shift 2 ;;
        --ggml-repository-url) ggml_repository_url="$2"; shift 2 ;;
        --install-deps)        install_deps=1; shift ;;
        --force)               force=1; shift ;;
        -h|--help)             usage; exit 0 ;;
        *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
done

fail() { echo "[ERROR] $*" >&2; exit 1; }
log() { echo "[*] $*"; }
warn() { echo "[WARN] $*"; }

case "$source_mode" in auto|git|archive) ;; *) fail "--source must be auto, git or archive: $source_mode" ;; esac
case "$jobs" in ''|*[!0-9]*) fail "--jobs must be a number: $jobs" ;; esac

case "$(uname -s)" in Linux) ;; *) fail "This script builds on Linux; on Windows use build-crispembed.ps1" ;; esac
case "$(uname -m)" in
    x86_64)        arch="x64" ;;
    aarch64|arm64) arch="arm64" ;;
    *) fail "Unsupported architecture: $(uname -m) (x86_64 and aarch64 are supported)" ;;
esac

os_name="Linux"; os_id=""; os_version=""
if [ -r /etc/os-release ]; then
    os_name="$(. /etc/os-release && echo "${PRETTY_NAME:-${NAME:-Linux}}")"
    os_id="$(. /etc/os-release && echo "${ID:-}")"
    os_version="$(. /etc/os-release && echo "${VERSION_ID:-}")"
    if [ "$os_id" != "ubuntu" ] || [ "$os_version" != "26.04" ]; then
        warn "This script is written for Ubuntu 26.04 LTS; this is $os_name."
    fi
fi

# ================================
# DEPENDENCIES
# ================================
if [ "$install_deps" -eq 1 ]; then
    sudo_cmd=""
    if [ "$(id -u)" -ne 0 ]; then
        command -v sudo >/dev/null 2>&1 || fail "--install-deps needs root or sudo"
        sudo_cmd="sudo"
    fi
    log "Installing the build dependencies with apt-get"
    $sudo_cmd apt-get update
    $sudo_cmd env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        build-essential binutils cmake ninja-build git patchelf curl unzip ca-certificates
fi

missing=()
for tool in git cmake cc c++ readelf patchelf ldd sha256sum flock; do
    command -v "$tool" >/dev/null 2>&1 || missing+=("$tool")
done
[ ${#missing[@]} -eq 0 ] || fail "Missing tools: ${missing[*]}. Run with --install-deps, or: sudo apt-get install build-essential binutils cmake ninja-build git patchelf curl unzip"

# ================================
# INPUTS
# ================================
version="$(tr -d '[:space:]' < "$script_dir/version.txt")"
[[ "$version" =~ ^[A-Za-z0-9._-]+$ ]] || fail "Invalid CrispEmbed version: $version"
# The source is pinned to a full commit SHA: a tag can be moved upstream, a commit cannot.
commit="$(tr -d '[:space:]' < "$script_dir/commit.txt" | tr 'A-F' 'a-f')"
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || fail "commit.txt must contain a full 40-character commit SHA: $commit"

# A missing patches folder means a partial checkout: stop instead of building
# something else than the Windows build.
[ -d "$script_dir/patches" ] || fail "The patches folder was not found: $script_dir/patches"
patches=()
while IFS= read -r patch; do patches+=("$patch"); done < <(find "$script_dir/patches" -maxdepth 1 -type f -name '*.patch' | LC_ALL=C sort)
patch_names="(none)"
if [ ${#patches[@]} -gt 0 ]; then
    patch_names="$(for p in "${patches[@]}"; do basename "$p"; done | paste -sd, - | sed 's/,/, /g')"
fi

# The build ID covers every input, so a change to any of them rebuilds. The OS
# release is one of them: binaries built on a newer release need its glibc. The
# ggml commit is part of the CrispEmbed commit. Each file is hashed on its own
# and recorded as one line with its name, so different patch sets cannot
# produce the same input.
build_id="$(
    {
        printf 'inputs %s|%s|linux-%s|%s %s\n' "$version" "$commit" "$arch" "$os_id" "$os_version"
        for p in "${patches[@]}"; do printf 'patch %s  %s\n' "$(sha256sum < "$p" | cut -d' ' -f1)" "$(basename "$p")"; done
        printf 'script %s\n' "$(sha256sum < "$script_path" | cut -d' ' -f1)"
    } | sha256sum | cut -d' ' -f1
)"

mkdir -p "$out_dir"
out_dir="$(cd "$out_dir" && pwd -P)"
arch_dir="$out_dir/linux-$arch"
buildinfo_path="$arch_dir/BUILDINFO.txt"
checksums_path="$arch_dir/SHA256SUMS.txt"
stage_dir="$out_dir/.linux-$arch.staging"
old_dir="$out_dir/.linux-$arch.old"

# One build at a time per output folder and architecture: builds with
# different work folders would otherwise share the staging folder. Held until
# the output is replaced, and taken before the output is read.
exec 8>> "$out_dir/.linux-$arch.lock" || fail "Could not open the lock file $out_dir/.linux-$arch.lock"
flock -n 8 || fail "Another build is writing the output folder $arch_dir"
# An interrupted replacement leaves the previous output in old_dir.
if [ ! -e "$arch_dir" ] && [ -d "$old_dir" ]; then
    warn "Restoring the previous output, which an interrupted run left in $old_dir"
    mv -- "$old_dir" "$arch_dir"
fi

log "CrispEmbed version: $version, commit $commit (linux-$arch)"
log "Patches           : $patch_names"
log "Build ID          : $build_id"
log "Output            : $arch_dir"

# True when the folder holds exactly the files listed in SHA256SUMS.txt (plus
# that file) and every hash matches.
checksums_ok() {
    [ -f "$checksums_path" ] || return 1
    local listed present
    listed="$(sed -n 's/^[0-9a-f]\{64\}  //p' "$checksums_path" | LC_ALL=C sort)"
    [ -n "$listed" ] || return 1
    [ "$(grep -cv '^[0-9a-f]\{64\}  ' "$checksums_path")" -eq 0 ] || return 1
    present="$(cd "$arch_dir" && find . -maxdepth 1 -mindepth 1 ! -name SHA256SUMS.txt -printf '%f\n' | LC_ALL=C sort)"
    [ "$listed" = "$present" ] || return 1
    (cd "$arch_dir" && sha256sum --quiet --check SHA256SUMS.txt >/dev/null 2>&1)
}

# Skip the build when the output folder (for example, from an earlier run)
# was built from the same inputs and every file still matches SHA256SUMS.txt.
if [ "$force" -eq 0 ] && [ -f "$buildinfo_path" ] && grep -qxF "Build ID: $build_id" "$buildinfo_path"; then
    if checksums_ok; then
        log "The output was built from the same inputs and its files are intact. Skipping the build."
        exit 0
    fi
    warn "The output does not match SHA256SUMS.txt. Building again."
fi

# ================================
# SOURCE
# ================================
# The work folder is deleted and recreated, so it must not overlap the
# repository or the output, and must be new, empty, or created by this script
# (it holds the marker file).
work_marker=".welsonjs-crispembed-build"
mkdir -p "$work_dir"
work_dir="$(cd "$work_dir" && pwd -P)"
repo_dir="$(cd "$script_dir/../.." && pwd -P)"
case "$work_dir/" in //|"$HOME/"|"$repo_dir/"*|"$out_dir/"*) fail "Refusing to use $work_dir as the work folder (it is deleted)" ;; esac
case "$repo_dir/" in "$work_dir/"*) fail "Refusing to use $work_dir as the work folder (it holds the repository)" ;; esac
case "$out_dir/" in "$work_dir/"*) fail "Refusing to use $work_dir as the work folder (it holds the output folder)" ;; esac
# The default lives in a shared temp folder: refuse a folder that another
# account owns.
[ -O "$work_dir" ] || fail "The work folder $work_dir belongs to another user"
if [ ! -f "$work_dir/$work_marker" ] && [ -n "$(ls -A "$work_dir")" ]; then
    fail "The work folder $work_dir is not empty and was not created by this script; pass a new or empty folder with --work-dir"
fi
# One build at a time per work folder; the lock file is next to the folder,
# which is deleted below. It is opened for appending, so an existing file is
# never truncated.
exec 9>> "$work_dir.lock" || fail "Could not open the lock file $work_dir.lock"
flock -n 9 || fail "Another build is using the work folder $work_dir"
source_dir="$work_dir/CrispEmbed"
build_dir="$work_dir/build-linux-$arch"
rm -rf -- "$work_dir"
# Without -p, mkdir fails if another account created the folder after it was
# deleted, so the folder used below is always this user's own, private one.
mkdir -m 700 -- "$work_dir" || fail "Could not create the work folder $work_dir (it was created by someone else in the meantime)"
: > "$work_dir/$work_marker"

start_time="$(date +%s)"

# Fetches exactly one commit of a repository into a new folder. The checkout
# stays LF whatever the global core.autocrlf says, so the patches apply. A
# stalled connection (under 1 KB/s for 60 s) fails, so --source auto falls back
# to the archive. It runs inside an "if" condition, where set -e does not
# apply, so every step is checked explicitly.
get_git_commit() {
    local url="$1" pinned="$2" destination="$3" checked_out
    git init --quiet "$destination" &&
    git -C "$destination" config core.autocrlf false &&
    git -C "$destination" config advice.detachedHead false &&
    git -C "$destination" remote add origin "$url" &&
    git -C "$destination" -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=60 \
        fetch --quiet --depth 1 origin "$pinned" &&
    git -C "$destination" checkout --quiet FETCH_HEAD || return 1
    checked_out="$(git -C "$destination" rev-parse HEAD)" || return 1
    [ "$checked_out" = "$pinned" ] || { echo "Checked out $checked_out from $url, but $pinned is pinned" >&2; return 1; }
}

# Fetches the pinned CrispEmbed commit, then the ggml submodule at the commit
# its tree records (a gitlink), from the URL in its .gitmodules, which must be
# the expected one.
get_source_from_git() {
    local gitlink url
    get_git_commit "$repository_url" "$commit" "$source_dir" || return 1
    gitlink="$(git -C "$source_dir" ls-tree HEAD ggml)" || return 1
    [[ "$gitlink" =~ ^160000\ commit\ ([0-9a-f]{40})[[:space:]]+ggml$ ]] || { echo "The CrispEmbed commit has no ggml submodule: $gitlink" >&2; return 1; }
    ggml_commit="${BASH_REMATCH[1]}"
    url="$(git -C "$source_dir" config --file .gitmodules submodule.ggml.url)" || return 1
    [ "$url" = "$ggml_repository_url" ] || { echo "The ggml submodule URL is $url, expected $ggml_repository_url (pass --ggml-repository-url after checking it)" >&2; return 1; }
    rm -rf -- "$source_dir/ggml"
    get_git_commit "$url" "$ggml_commit" "$source_dir/ggml" || return 1
}

# Downloads the source archive from source-archive.txt (CrispEmbed and its ggml
# submodule in one top-level folder "CrispEmbed-<commit>"), verifies its SHA-256
# and extracts it with the top-level folder stripped.
get_source_from_archive() {
    command -v curl >/dev/null 2>&1 || fail "curl is needed for the archive source"
    command -v unzip >/dev/null 2>&1 || fail "unzip is needed for the archive source"
    local url expected actual archive_path root extract_dir
    url="$(sed -n 's/^[[:space:]]*url[[:space:]]*=[[:space:]]*\([^[:space:]]*\)[[:space:]]*$/\1/p' "$script_dir/source-archive.txt" | head -n 1)"
    expected="$(sed -n 's/^[[:space:]]*sha256[[:space:]]*=[[:space:]]*\([^[:space:]]*\)[[:space:]]*$/\1/p' "$script_dir/source-archive.txt" | head -n 1 | tr 'A-F' 'a-f')"
    [[ "$url" == https://* ]] || fail "source-archive.txt must contain an HTTPS url"
    [[ "$expected" =~ ^[0-9a-f]{64}$ ]] || fail "source-archive.txt must contain a sha256"
    [[ "$url" == *"$commit"* ]] || fail "The source archive does not match the pinned commit $commit: $url"

    archive_path="$work_dir/CrispEmbed-$commit.zip"
    log "Downloading the source archive: $url"
    curl --fail --location --silent --show-error --proto '=https' --tlsv1.2 \
         --connect-timeout 30 --speed-limit 1000 --speed-time 60 \
         --retry 3 --retry-delay 5 --output "$archive_path" "$url" || fail "Could not download the source archive: $url"

    actual="$(sha256sum "$archive_path" | cut -d' ' -f1)"
    [ "$actual" = "$expected" ] || fail "The source archive SHA-256 does not match (expected $expected, got $actual): $url"
    log "Source archive SHA-256 verified: $actual"

    # Every entry must be inside the top-level folder, with no ".." component.
    root="CrispEmbed-$commit/"
    while IFS= read -r name; do
        [[ "$name" == "$root"* ]] || fail "Unexpected entry outside $root in the source archive: $name"
        [[ "/$name/" != *"/../"* ]] || fail "Unsafe path in the source archive: $name"
    done < <(unzip -Z1 "$archive_path")

    extract_dir="$work_dir/extract"
    unzip -q "$archive_path" -d "$extract_dir"
    mv "$extract_dir/CrispEmbed-$commit" "$source_dir"
    rm -rf -- "$extract_dir" "$archive_path"
    [ -f "$source_dir/ggml/CMakeLists.txt" ] || fail "The source archive has no ggml submodule: $url"
    ggml_commit="(from the source archive)"
    source_origin="archive $url (sha256 $actual)"
}

source_origin=""
ggml_commit=""
if [ "$source_mode" != "archive" ]; then
    if get_source_from_git; then
        source_origin="git $repository_url, ggml $ggml_repository_url at $ggml_commit"
    elif [ "$source_mode" = "git" ]; then
        fail "Could not fetch the source with git"
    else
        warn "Could not fetch the source with git. Falling back to the source archive."
        rm -rf -- "$source_dir"
    fi
fi
if [ -z "$source_origin" ]; then
    get_source_from_archive
fi
log "Source: $source_origin"

# git apply also works outside a repository (archive source); keep the patched
# files LF like the rest of the source.
for patch in "${patches[@]}"; do
    log "git apply $(basename "$patch")"
    git -c core.autocrlf=false -C "$source_dir" apply --whitespace=nowarn "$patch"
done

# ================================
# BUILD
# ================================
generator_args=()
if command -v ninja >/dev/null 2>&1; then generator_args=(-G Ninja); fi

if [ "$arch" = "arm64" ]; then
    # CrispEmbed's Linux arm64 release: a fixed ARM baseline, and ggml's NEON
    # kernels instead of the llamafile SGEMM.
    arch_args=(-DGGML_CPU_ARM_ARCH=armv8.2-a+fp16+dotprod -DGGML_LLAMAFILE=OFF)
    arch_info="armv8.2-a+fp16+dotprod"
else
    # GGML_NATIVE=OFF turns on ggml's x86-64 baseline (GGML_SSE42, AVX, AVX2,
    # FMA, F16C, BMI2; AVX-512 off), and CrispEmbed's own targets follow it.
    arch_args=()
    arch_info="GGML_NATIVE=OFF: SSE4.2, AVX, AVX2, FMA, F16C, BMI2"
fi

configure=(
    -S "$source_dir" -B "$build_dir"
    "${generator_args[@]}"
    -DCMAKE_BUILD_TYPE=Release
    # A fixed CPU baseline instead of the build machine's CPU.
    -DGGML_NATIVE=OFF
    "${arch_args[@]}"
    # No BLAS (CrispEmbed's Linux release: libggml-blas.so would need an
    # unbundled libopenblas.so.0) and no OpenMP (ggml's own thread pool).
    -DGGML_BLAS=OFF
    -DGGML_OPENMP=OFF
    -DGGML_CCACHE=OFF
    # The executables link CrispEmbed statically.
    -DCRISPEMBED_BUILD_SHARED=OFF
)
log "cmake ${configure[*]}"
cmake "${configure[@]}"
cmake --build "$build_dir" --config Release --parallel "$jobs" --target "${targets[@]}"

# ================================
# PACKAGE
# ================================
# The output is assembled and checked in a staging folder, and replaces the
# previous output only when it is complete, so a failed run keeps the old one.
rm -rf -- "$stage_dir"
mkdir -p "$stage_dir"

# The executables are in the build folder or in <build>/bin (ggml sets
# CMAKE_RUNTIME_OUTPUT_DIRECTORY).
for exe in "${executables[@]}"; do
    found=""
    for dir in "$build_dir" "$build_dir/bin"; do
        if [ -f "$dir/$exe" ] && [ -x "$dir/$exe" ]; then found="$dir/$exe"; break; fi
    done
    [ -n "$found" ] || fail "$exe was not built (looked in $build_dir and $build_dir/bin)"
    cp "$found" "$stage_dir/"
done
# Each ggml library is stored once, under its SONAME (the name the binaries
# need, for example libggml.so.0), without the symbolic links of the build
# folder.
libraries=()
while IFS= read -r library; do libraries+=("$library"); done < <(
    find "$build_dir" -type f \( -name 'libggml*.so' -o -name 'libggml*.so.*' \) ! -path '*/CMakeFiles/*' | LC_ALL=C sort
)
[ ${#libraries[@]} -gt 0 ] || fail "No ggml library was built"
for library in "${libraries[@]}"; do
    soname="$(readelf -d "$library" | sed -n 's/.*(SONAME).*\[\(.*\)\].*/\1/p')"
    cp "$library" "$stage_dir/${soname:-$(basename "$library")}"
done

# The licenses that CrispEmbed's own package ships.
notices=(
    "LICENSE:LICENSE-CrispEmbed.txt"
    "NOTICE.marker:NOTICE.marker"
    "NOTICE.teleocr:NOTICE.teleocr"
    "NOTICE.sheenbidi:NOTICE.sheenbidi"
    "models/licenses/apache-2.0/LICENSE:Apache-2.0.txt"
    "vendor/sheenbidi/LICENSE:SheenBidi-LICENSE.txt"
    "ggml/LICENSE:LICENSE-ggml.txt"
)
for notice in "${notices[@]}"; do
    [ -f "$source_dir/${notice%%:*}" ] || fail "The license file was not found: ${notice%%:*}"
    cp "$source_dir/${notice%%:*}" "$stage_dir/${notice#*:}"
done

# Every binary finds the others in its own folder.
binaries=()
while IFS= read -r file; do binaries+=("$file"); done < <(
    cd "$stage_dir" && for exe in "${executables[@]}"; do echo "$stage_dir/$exe"; done; find "$stage_dir" -maxdepth 1 -type f -name 'lib*.so*' | LC_ALL=C sort
)
for file in "${binaries[@]}"; do patchelf --set-rpath '$ORIGIN' "$file"; done

# Every binary must find the others through RUNPATH $ORIGIN, and every library
# it needs must be in the folder or on the system.
problems=()
for file in "${binaries[@]}"; do
    name="$(basename "$file")"
    runpath="$(readelf -d "$file" | sed -n 's/.*(\(RUNPATH\|RPATH\)).*\[\(.*\)\].*/\2/p')"
    [ "$runpath" = '$ORIGIN' ] || problems+=("$name: RUNPATH is '$runpath', expected \$ORIGIN")
    while IFS= read -r line; do
        problems+=("$name: $line")
    done < <(env -u LD_LIBRARY_PATH ldd "$file" 2>&1 | grep 'not found' | sed 's/^[[:space:]]*//')
    while IFS= read -r line; do
        problems+=("$name: resolved outside the output folder: $line")
    done < <(env -u LD_LIBRARY_PATH ldd "$file" 2>&1 | grep -E '^[[:space:]]*lib(ggml|crispembed)' | grep -vF "=> $stage_dir/" | sed 's/^[[:space:]]*//')
done
if [ ${#problems[@]} -gt 0 ]; then
    printf '  %s\n' "${problems[@]}" >&2
    fail "The build output is incomplete"
fi
log "RUNPATH and library dependencies checked: ${#binaries[@]} executables and libraries"

# The server starts from the output folder: without a model it prints its usage
# and exits.
server_output="$(env -u LD_LIBRARY_PATH "$stage_dir/crispembed-server" 2>&1 || true)"
echo "$server_output" | grep -q "Usage: crispembed-server" || { echo "$server_output" >&2; fail "crispembed-server did not start"; }

compiler_info="$(cc --version | head -n 1)"
{
    echo "CrispEmbed $version ($commit) built for WelsonJS"
    echo "ggml: $ggml_commit"
    echo "Source: $source_origin"
    echo "Compiler: $compiler_info, $os_name"
    echo "Architecture: linux-$arch ($arch_info)"
    echo "Patches: $patch_names"
    echo "Build ID: $build_id"
    echo "Built: $(date -u '+%Y-%m-%d %H:%M:%SZ')"
} > "$stage_dir/BUILDINFO.txt"

# One "<sha256>  <file name>" line per file, written last.
(cd "$stage_dir" && find . -maxdepth 1 -type f ! -name SHA256SUMS.txt -printf '%f\n' | LC_ALL=C sort | xargs -d '\n' sha256sum > SHA256SUMS.txt)

# The previous output is moved aside, not deleted, until the new one is in
# place; a run interrupted in between restores it (above).
rm -rf -- "$old_dir"
if [ -e "$arch_dir" ]; then mv -- "$arch_dir" "$old_dir"; fi
mv -- "$stage_dir" "$arch_dir"
rm -rf -- "$old_dir"

elapsed=$(( $(date +%s) - start_time ))
log "Built CrispEmbed into $arch_dir in $((elapsed / 60)) min $((elapsed % 60)) s"
log "Files: $(cd "$arch_dir" && ls | paste -sd' ' -)"
