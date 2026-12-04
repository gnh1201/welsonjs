#!/usr/bin/env bash
# WelsonJS pas2js build script for Linux
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
#
# Builds pas2js (the Free Pascal project's Object Pascal to JavaScript
# transpiler) from source, at the commits pinned in source-pins.txt:
#
# 1. Fetches the pas2js repository (packages/: RTL and packages) and the parts
#    of the FPC source repository the compiler needs (utils/pas2js,
#    packages/pastojs, fcl-passrc, fcl-js, fcl-json) into <out-dir>/src, as
#    sparse, blob-less git checkouts. Each checkout must be at its pinned commit
#    (`git rev-parse HEAD`) without local changes, and the version constants in
#    pas2jscompiler.pp must equal the pinned version.
# 2. Compiles the unmodified utils/pas2js/pas2js.pp with fpc (3.2.2 or later)
#    for the target. Upstream's `make all` (fpmake) is not used: it also builds
#    other tools, and it cannot add the resource below. For a Windows target,
#    welsonjs-pas2js.rc is written from resources/welsonjs-pas2js.rc.in and
#    compiled with windres, and resources/welsonjsres.pas is loaded first
#    (-FaWelsonJSRes), which links the result into pas2js.exe: version
#    information (description, product name, version, pinned commits,
#    copyright) and the WelsonJS icon.
# 3. Writes <out-dir>/<target>: bin/pas2js[.exe], bin/pas2js.cfg, packages/,
#    rtl/rtl.js, LICENSE, COPYING.txt and BUILDINFO.txt. The new folder is built
#    in a staging folder and replaces the previous one only when it is complete.
#    A build is skipped when BUILDINFO.txt records the same pins, target and
#    resource files (--force repeats it).
# 4. Compiles samples/poc.pas as a smoke test when the result runs on this
#    machine (--no-smoke-test skips it), and prints the SHA-256 of the compiler
#    for the Sha256 key of transpilers.ini. The hash belongs to this build: it
#    differs between machines and FPC versions, so register your own.
#
# Usage:
#   native/pas2js/build-pas2js.sh [--out-dir <dir>] [--target <cpu-os>] [--fpc <path>]
#       [--fpc-option <option>]... [--windres <path>] [--no-install-fpc] [--force] [--no-smoke-test]
#
# --target is x86_64-linux or aarch64-linux (the machine's, by default), or
# x86_64-win64 / i386-win32 to cross-compile pas2js.exe; that needs an FPC cross
# compiler with the Windows units (pass their folder with --fpc-option -Fu<dir>
# if fpc.cfg does not have it) and a windres for the resource (found as
# x86_64-w64-mingw32-windres / i686-w64-mingw32-windres or windres; the Debian
# and Ubuntu packages are binutils-mingw-w64-x86-64 and binutils-mingw-w64-i686).
#
# Free Pascal: if fpc (or the one given with --fpc) is missing or older than 3.2.2
# and --fpc is not given, the script installs the distribution's fpc package
# with the package manager it finds (apt-get, dnf, yum, pacman or zypper), as
# root or with sudo, and prints the command first. It stops before installing
# when the repository's fpc is older than 3.2.2 (for example Ubuntu 20.04 has
# 3.0.4) and says where to get a newer one. --no-install-fpc turns the
# installation off. Only the native compiler is installed: a Windows target
# needs an FPC cross compiler and a windres that you provide (see above).
#
# Requirements: git, fpc 3.2.2 or later (installed as above if missing),
# sha256sum. Nothing else is installed system-wide (the fpc package above is the exception). run-poc.sh then needs
# Node.js.

set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script_path="$script_dir/$(basename "${BASH_SOURCE[0]}")"
repo_dir="$(cd "$script_dir/../.." && pwd)"

out_dir="$repo_dir/out/pas2js"
target=""
fpc="fpc"
fpc_options=()
windres=""
force=0
smoke_test=1
install_fpc=1
fpc_given=0

usage() {
    sed -n '/^# Usage:/,/^#$/p' "$script_path" | sed 's/^# \{0,1\}//'
}

fail() { echo "[ERROR] $*" >&2; exit 1; }
log() { echo "[*] $*"; }

while [ $# -gt 0 ]; do
    case "$1" in
        --out-dir)       [ $# -ge 2 ] || fail "--out-dir needs a value"; out_dir="$2"; shift 2 ;;
        --target)        [ $# -ge 2 ] || fail "--target needs a value"; target="$2"; shift 2 ;;
        --fpc)           [ $# -ge 2 ] || fail "--fpc needs a value"; fpc="$2"; fpc_given=1; shift 2 ;;
        --no-install-fpc) install_fpc=0; shift ;;
        --fpc-option)    [ $# -ge 2 ] || fail "--fpc-option needs a value"; fpc_options+=("$2"); shift 2 ;;
        --windres)       [ $# -ge 2 ] || fail "--windres needs a value"; windres="$2"; shift 2 ;;
        --force)         force=1; shift ;;
        --no-smoke-test) smoke_test=0; shift ;;
        -h|--help)       usage; exit 0 ;;
        *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
done

machine_target=""
case "$(uname -s)-$(uname -m)" in
    Linux-x86_64)              machine_target="x86_64-linux" ;;
    Linux-aarch64|Linux-arm64) machine_target="aarch64-linux" ;;
esac
[ -n "$target" ] || target="$machine_target"
case "$target" in
    x86_64-linux|aarch64-linux) exe="pas2js"; windows=0 ;;
    x86_64-win64|i386-win32)    exe="pas2js.exe"; windows=1 ;;
    "") fail "No default target for $(uname -s) $(uname -m); use --target" ;;
    *)  fail "Unsupported target: $target (x86_64-linux, aarch64-linux, x86_64-win64, i386-win32)" ;;
esac
cpu="${target%%-*}"
os="${target#*-}"

for tool in git sha256sum; do
    command -v "$tool" >/dev/null 2>&1 || fail "$tool is required"
done
# --- source-pins.txt ---
pin() {
    local value
    value="$(awk -v k="$1" '$1 == k { print $2 }' "$script_dir/source-pins.txt")"
    [ -n "$value" ] || fail "source-pins.txt has no $1"
    echo "$value"
}
pas2js_repo="$(pin pas2js-repository)"
pas2js_commit="$(pin pas2js-commit)"
fpc_repo="$(pin fpc-repository)"
fpc_commit="$(pin fpc-commit)"
version="$(pin version)"
for c in "$pas2js_commit" "$fpc_commit"; do
    [[ "$c" =~ ^[0-9a-f]{40}$ ]] || fail "source-pins.txt: not a full commit hash: $c"
done
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "source-pins.txt: bad version: $version"

# --- FPC ---
version_ge() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1)" = "$2" ]; }
min_fpc="3.2.2"

# 0 when $fpc runs and is $min_fpc or later.
fpc_ok() {
    local v
    command -v "$fpc" >/dev/null 2>&1 || return 1
    v="$("$fpc" -iV 2>/dev/null)" || return 1
    [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 1
    version_ge "$v" "$min_fpc"
}

# The version the package manager would install (the available repository package,
# not one already installed). Empty if it cannot be told. The first x.y.z in the
# raw version ("1:3.2.2+dfsg-46", "3.2.2-5.el7") is what is returned.
fpc_repo_version() {
    local pm="$1" raw=""
    case "$pm" in
        apt-get)
            raw="$(apt-cache policy fpc 2>/dev/null | awk '/Candidate:/ { print $2; exit }')"
            [ "$raw" != "(none)" ] || raw=""
            ;;
        dnf)
            raw="$(dnf -q repoquery --latest-limit=1 --qf '%{version}' fpc 2>/dev/null | head -n1 || true)"
            ;;
        yum)
            # `yum info fpc` lists an installed package before the available one, so the
            # first Version field can be an older already-installed FPC. Ask for available.
            raw="$(yum -q list available fpc 2>/dev/null | awk '
                BEGIN { skip = 1 }
                /^Available Packages/ { skip = 0; next }
                skip { next }
                NF >= 2 { print $2; exit }
            ')"
            if [ -z "$raw" ]; then
                raw="$(yum -q info available fpc 2>/dev/null | awk '/^Version/ { print $3; exit }')"
            fi
            ;;
        pacman)
            raw="$(pacman -Si fpc 2>/dev/null | awk '/^Version/ { print $3; exit }')"
            ;;
        zypper)
            raw="$(zypper --non-interactive --quiet info fpc 2>/dev/null | awk '/^Version/ { print $3; exit }')"
            ;;
    esac
    if [[ "$raw" =~ ([0-9]+\.[0-9]+\.[0-9]+) ]]; then
        printf '%s' "${BASH_REMATCH[1]}"
    fi
}

# Installs Free Pascal with the package manager of the system (apt-get, dnf, yum, pacman or zypper), as root or
# with sudo. Stops, before installing anything, when the repository's fpc is older than $min_fpc.
install_fpc_package() {
    local pm="" candidate="" cmd=()
    for tool in apt-get dnf yum pacman zypper; do
        if command -v "$tool" >/dev/null 2>&1; then pm="$tool"; break; fi
    done
    [ -n "$pm" ] || fail "No supported package manager (apt-get, dnf, yum, pacman, zypper) was found. Install Free Pascal $min_fpc or later (https://www.freepascal.org/download.html), or use --fpc."
    case "$pm" in
        apt-get) cmd=(apt-get install -y fpc) ;;
        dnf)     cmd=(dnf install -y fpc) ;;
        yum)     cmd=(yum install -y fpc) ;;
        pacman)  cmd=(pacman -S --needed --noconfirm fpc) ;;
        zypper)  cmd=(zypper --non-interactive install fpc) ;;
    esac
    candidate="$(fpc_repo_version "$pm")"
    if [ -n "$candidate" ]; then
        version_ge "$candidate" "$min_fpc" \
            || fail "The $pm repository of this system has FPC $candidate, older than $min_fpc, so it was not installed. Install Free Pascal $min_fpc or later from https://www.freepascal.org/download.html (or Lazarus, or fpcupdeluxe) and run this script again, or use --fpc <path>."
        log "$pm offers FPC $candidate"
    else
        log "$pm: the version of its fpc package is not known before installing; it is checked afterwards"
    fi
    local prefix=()
    if [ "$(id -u)" -ne 0 ]; then
        command -v sudo >/dev/null 2>&1 || fail "Root is needed to install Free Pascal and sudo was not found. Run as root: ${cmd[*]}   (or install it yourself, or use --fpc)"
        prefix=(sudo)
    fi
    local update=0
    if [ "$pm" = "apt-get" ] && [ -z "$candidate" ]; then update=1; fi
    echo "[!] Free Pascal $min_fpc or later was not found, so it is installed with the package manager (--no-install-fpc stops this):"
    if [ "$update" -eq 1 ]; then echo "    ${prefix[*]:-} apt-get update"; fi
    echo "    ${prefix[*]:-} ${cmd[*]}"
    if [ "$update" -eq 1 ]; then
        ${prefix[@]+"${prefix[@]}"} apt-get update || fail "apt-get update failed"
        candidate="$(fpc_repo_version apt-get)"
        if [ -n "$candidate" ]; then
            version_ge "$candidate" "$min_fpc" \
                || fail "After apt-get update, the apt-get repository has FPC $candidate, older than $min_fpc, so it was not installed. Install Free Pascal $min_fpc or later from https://www.freepascal.org/download.html (or Lazarus, or fpcupdeluxe) and run this script again, or use --fpc <path>."
            log "apt-get offers FPC $candidate after apt-get update"
        else
            log "apt-get: the version of its fpc package is still not known after apt-get update; it is checked afterwards"
        fi
    fi
    ${prefix[@]+"${prefix[@]}"} "${cmd[@]}" || fail "Installing fpc with $pm failed (${cmd[*]})"
    hash -r
}

if ! fpc_ok; then
    if [ "$fpc_given" -eq 1 ]; then
        fail "$fpc is not Free Pascal $min_fpc or later (or was not found)"
    elif [ "$install_fpc" -eq 0 ]; then
        fail "fpc $min_fpc or later was not found; install Free Pascal (https://www.freepascal.org/download.html or your package manager) or use --fpc. Without --no-install-fpc this script installs it with the package manager."
    fi
    install_fpc_package
    fpc_ok || fail "fpc is still not $min_fpc or later after the installation ($(command -v "$fpc" 2>/dev/null || echo 'not found') $("$fpc" -iV 2>/dev/null || true)); install a newer one (https://www.freepascal.org/download.html) or use --fpc"
fi
# A path with a slash is made absolute: the compiler and windres are run from the build folder.
abs_tool() { case "$1" in */*) printf '%s/%s' "$(cd "$(dirname "$1")" && pwd)" "$(basename "$1")" ;; *) printf '%s' "$1" ;; esac; }
fpc="$(abs_tool "$fpc")"
fpc_version="$("$fpc" -iV)"
log "FPC $fpc_version ($(command -v "$fpc"))"

if [ "$windows" -eq 1 ]; then
    if [ -z "$windres" ]; then
        case "$target" in
            x86_64-win64) candidates="x86_64-w64-mingw32-windres windres" ;;
            i386-win32)   candidates="i686-w64-mingw32-windres windres" ;;
        esac
        for c in $candidates; do
            if command -v "$c" >/dev/null 2>&1; then windres="$(command -v "$c")"; break; fi
        done
        [ -n "$windres" ] || fail "windres is required for the version resource of pas2js.exe (binutils-mingw-w64), or use --windres"
    fi
    [ -x "$windres" ] || command -v "$windres" >/dev/null 2>&1 || fail "windres was not found: $windres"
    windres="$(abs_tool "$windres")"
    icon="$repo_dir/native/WelsonJS.Augmented/WelsonJS.Launcher/favicon.ico"
    [ -f "$icon" ] || fail "The WelsonJS icon was not found: $icon"
fi

mkdir -p "$out_dir"
out_dir="$(cd "$out_dir" && pwd)"
src_dir="$out_dir/src"
build_dir="$out_dir/build/$target"
target_dir="$out_dir/$target"
stage_dir="$out_dir/.$target.stage"

# Builds of one target in one output folder run one after another: a second run would delete the first one's
# build and staging folders. (Without flock, e.g. on macOS, there is no lock.)
if command -v flock >/dev/null 2>&1; then
    exec 9> "$out_dir/.build.lock"
    flock -w 1800 9 || fail "Another build in $out_dir did not finish within 30 minutes (lock: $out_dir/.build.lock)"
fi

# Probe the compiler for the target (cross compiler and units present).
probe_dir="$out_dir/build/probe-$target"
rm -rf -- "$probe_dir"
mkdir -p "$probe_dir"
printf 'program probe;\nbegin\nend.\n' > "$probe_dir/probe.pp"
if ! "$fpc" "-T$os" "-P$cpu" ${fpc_options[@]+"${fpc_options[@]}"} "-FU$probe_dir" "-FE$probe_dir" "$probe_dir/probe.pp" > "$probe_dir/probe.log" 2>&1; then
    cat "$probe_dir/probe.log" >&2
    fail "fpc cannot compile for $target (no compiler or units for it; see above). A Windows target needs an FPC cross compiler for it (see native/pas2js/README.md); the installation above provides only the native compiler."
fi
rm -rf -- "$probe_dir"

# --- Sources ---
# checkout <dir> <repository> <commit> <sparse paths...>
checkout() {
    local dir="$1" repo="$2" commit="$3"
    shift 3
    if [ ! -d "$dir/.git" ]; then
        rm -rf -- "$dir"
        mkdir -p "$dir"
        git -C "$dir" init -q
        git -C "$dir" remote add origin "$repo"
    fi
    [ "$(git -C "$dir" remote get-url origin)" = "$repo" ] || git -C "$dir" remote set-url origin "$repo"
    git -C "$dir" sparse-checkout set --cone "$@"
    if [ "$(git -C "$dir" rev-parse -q --verify HEAD 2>/dev/null || true)" != "$commit" ]; then
        # --force would drop tracked edits. Refuse them before the checkout, while they can still be kept.
        if [ -n "$(git -C "$dir" rev-parse -q --verify HEAD 2>/dev/null || true)" ] \
            && [ -n "$(git -C "$dir" status --porcelain --untracked-files=normal)" ]; then
            fail "$dir has local changes; remove the folder or run git -C \"$dir\" checkout -- . before fetching another pin"
        fi
        log "Fetching $repo $commit"
        git -C "$dir" fetch -q --depth 1 --filter=blob:none origin "$commit" || fail "git fetch failed: $repo $commit"
        git -C "$dir" -c advice.detachedHead=false checkout -q --force "$commit" || fail "git checkout failed: $commit"
    fi
    local head
    head="$(git -C "$dir" rev-parse HEAD)"
    [ "$head" = "$commit" ] || fail "$dir is at $head, not the pinned $commit"
    [ -z "$(git -C "$dir" status --porcelain --untracked-files=normal)" ] || fail "$dir has local changes; remove the folder or run git -C \"$dir\" checkout -- ."
    log "$(basename "$dir"): $head (verified)"
}
checkout "$src_dir/pas2js" "$pas2js_repo" "$pas2js_commit" packages
checkout "$src_dir/fpc" "$fpc_repo" "$fpc_commit" \
    utils/pas2js packages/pastojs packages/fcl-passrc packages/fcl-js packages/fcl-json
fpcsrc="$src_dir/fpc"

compiler_pp="$fpcsrc/packages/pastojs/src/pas2jscompiler.pp"
source_version="$(sed -n -E 's/^[[:space:]]*Version(Major|Minor|Release)[[:space:]]*=[[:space:]]*([0-9]+);.*/\2/p' "$compiler_pp" | head -n3 | paste -sd.)"
[ "$source_version" = "$version" ] || fail "pas2jscompiler.pp says version $source_version, source-pins.txt says $version"

# --- Up to date? ---
resource_sum=""
if [ "$windows" -eq 1 ]; then
    resource_sum="$(cat "$script_dir/resources/welsonjsres.pas" "$script_dir/resources/welsonjs-pas2js.rc.in" "$icon" | sha256sum | cut -d' ' -f1)"
fi
# The compiler's version and build date (fpc -iVD) and, for a Windows target, the windres that makes the resource:
# another build of the same version, or another windres, can give other bytes.
tool_identity="fpc $("$fpc" -iVD 2>/dev/null | tr '\n' ' ')"
if [ "$windows" -eq 1 ]; then tool_identity="$tool_identity windres $("$windres" --version 2>/dev/null | head -n1)"; fi
build_key="pas2js $pas2js_commit fpc $fpc_commit target $target fpc-version $fpc_version tools $tool_identity resources ${resource_sum:-none} options ${fpc_options[*]-}"
if [ "$force" -eq 0 ] && [ -f "$target_dir/BUILDINFO.txt" ] && [ -f "$target_dir/bin/$exe" ] \
    && [ -f "$target_dir/bin/pas2js.cfg" ] && [ -f "$target_dir/rtl/rtl.js" ] && [ -d "$target_dir/packages" ] \
    && grep -qxF "Key: $build_key" "$target_dir/BUILDINFO.txt"; then
    log "pas2js $version for $target is already built in $target_dir (use --force to rebuild)"
else
    # --- Build ---
    rm -rf -- "$build_dir" "$stage_dir"
    mkdir -p "$build_dir/units" "$build_dir/bin"
    res_args=()
    if [ "$windows" -eq 1 ]; then
        cp -- "$script_dir/resources/welsonjsres.pas" "$build_dir/welsonjsres.pas"
        cp -- "$icon" "$build_dir/welsonjs.ico"
        sed -e "s|@VERSION@|$version|g" \
            -e "s|@VERSION_COMMAS@|${version//./,}|g" \
            -e "s|@PAS2JS_REPOSITORY@|$pas2js_repo|g" \
            -e "s|@PAS2JS_COMMIT@|$pas2js_commit|g" \
            -e "s|@PAS2JS_SHORT@|${pas2js_commit:0:10}|g" \
            -e "s|@FPC_REPOSITORY@|$fpc_repo|g" \
            -e "s|@FPC_COMMIT@|$fpc_commit|g" \
            -e "s|@FPC_SHORT@|${fpc_commit:0:10}|g" \
            -e "s|@TARGET@|$target|g" \
            "$script_dir/resources/welsonjs-pas2js.rc.in" > "$build_dir/welsonjs-pas2js.rc"
        ! grep -q '@[A-Z_]*@' "$build_dir/welsonjs-pas2js.rc" || fail "welsonjs-pas2js.rc still has a placeholder"
        (cd "$build_dir" && "$windres" -O res -i welsonjs-pas2js.rc -o welsonjs-pas2js.res) > "$build_dir/windres.log" 2>&1 \
            || { cat "$build_dir/windres.log" >&2; fail "windres could not compile welsonjs-pas2js.rc"; }
        res_args=("-Fu$build_dir" "-FaWelsonJSRes")
    fi
    log "Compiling pas2js $version for $target"
    # The pinned source folders come first: fpc searches the -Fu folders in the
    # order they are given, so an older precompiled pastojs/fcl-passrc/fcl-js/
    # fcl-json from the FPC installation or from a --fpc-option folder is not used.
    (cd "$build_dir" && "$fpc" "-T$os" "-P$cpu" -B -Sc -O2 -Xs -XX -CX -vew \
        "-Fu$fpcsrc/utils/pas2js" "-Fu$fpcsrc/packages/pastojs/src" "-Fu$fpcsrc/packages/fcl-passrc/src" \
        "-Fu$fpcsrc/packages/fcl-js/src" "-Fu$fpcsrc/packages/fcl-json/src" "-Fi$fpcsrc/packages/pastojs/src" \
        ${res_args[@]+"${res_args[@]}"} \
        ${fpc_options[@]+"${fpc_options[@]}"} \
        "-FU$build_dir/units" "-FE$build_dir/bin" \
        "$fpcsrc/utils/pas2js/pas2js.pp") > "$build_dir/compile.log" 2>&1 \
        || { cat "$build_dir/compile.log" >&2; fail "fpc could not compile pas2js (log: $build_dir/compile.log)"; }
    [ -f "$build_dir/bin/$exe" ] || fail "fpc did not write $build_dir/bin/$exe"
    # Every unit of the compiler must have been compiled from the pinned sources.
    for unit in pas2jscompiler pas2jsfscompiler fppas2js pasresolver pparser pscanner pastree jswriter jstree fpjson jsonparser; do
        [ -f "$build_dir/units/$unit.ppu" ] \
            || fail "$unit was not compiled from the pinned sources (an installed or --fpc-option unit was used instead); check the -Fu folders"
    done

    # --- Assemble ---
    mkdir -p "$stage_dir/bin" "$stage_dir/rtl"
    cp -- "$build_dir/bin/$exe" "$stage_dir/bin/$exe"
    cp -R -- "$src_dir/pas2js/packages" "$stage_dir/packages"
    cp -- "$fpcsrc/utils/pas2js/dist/rtl.js" "$stage_dir/rtl/rtl.js"
    cp -- "$src_dir/pas2js/LICENSE" "$stage_dir/LICENSE"
    cp -- "$src_dir/pas2js/COPYING.txt" "$stage_dir/COPYING.txt"
    # The same settings as the pas2js.cfg of upstream's fpmake, for this layout.
    cat > "$stage_dir/bin/pas2js.cfg" <<'CFG'
#
# pas2js.cfg written by WelsonJS native/pas2js/build-pas2js (the same settings
# as the minimal config file of upstream's fpmake, for this folder layout)
#
# Write always a nice logo ;)
-l

# Display Warnings, Notes and Hints
-vwnh

# Allow C-operators
-Sc

#IFDEF FPC_SUBTARGET_NAMESPACED
-Fu$CfgDir/../packages/*/namespaced
-Fi$CfgDir/../packages/*/src
#else
-Fu$CfgDir/../packages/*/src
#endif
-Fu$CfgDir/../rtl

#IFDEF nodejs
-Jirtl.js
#ENDIF

# Put all generated JavaScript into one file
-Jc

# end.
CFG
    {
        echo "pas2js $version built from source for WelsonJS (native/pas2js/build-pas2js.sh)"
        echo "Target: $target"
        echo "pas2js: $pas2js_repo $pas2js_commit"
        echo "FPC source: $fpc_repo $fpc_commit"
        echo "Built with: FPC $fpc_version"
        if [ "$windows" -eq 1 ]; then
            echo "Resource: native/pas2js/resources/welsonjs-pas2js.rc.in, icon native/WelsonJS.Augmented/WelsonJS.Launcher/favicon.ico (windres: $windres)"
        fi
        echo "Built: $(date -u '+%Y-%m-%d %H:%M:%SZ')"
        echo "SHA-256 ($exe): $(sha256sum "$stage_dir/bin/$exe" | cut -d' ' -f1)"
        echo "Key: $build_key"
    } > "$stage_dir/BUILDINFO.txt"

    rm -rf -- "$target_dir"
    mv -- "$stage_dir" "$target_dir"
    log "pas2js $version built in $target_dir"
fi

# --- Smoke test ---
if [ "$smoke_test" -eq 1 ] && [ "$target" = "$machine_target" ]; then
    smoke_dir="$out_dir/smoke-$target"
    rm -rf -- "$smoke_dir"
    mkdir -p "$smoke_dir"
    "$target_dir/bin/$exe" -Tnodejs -Jc -Jirtl.js "-FU$smoke_dir" "-FE$smoke_dir" "$script_dir/samples/poc.pas" > "$smoke_dir/compile.log" 2>&1 \
        || { cat "$smoke_dir/compile.log" >&2; fail "The smoke test failed: pas2js could not compile samples/poc.pas"; }
    [ -s "$smoke_dir/poc.js" ] || fail "The smoke test failed: no poc.js was written"
    log "Smoke test: samples/poc.pas compiled to $smoke_dir/poc.js"
fi

sha="$(sha256sum "$target_dir/bin/$exe" | cut -d' ' -f1)"
echo
echo "Compiler: $target_dir/bin/$exe"
echo "SHA-256:  $sha"
if [ "$windows" -eq 1 ]; then
    printf '\nCopy the folder %s to out\\pas2js\\ in WelsonJS on Windows and register this build in\n' "$target"
    printf 'transpilers.ini (see transpilers.example.ini), for example:\n'
    printf '  Executable=out\\pas2js\\%s\\bin\\pas2js.exe\n  Sha256=%s  pas2js.exe\n' "$target" "$sha"
else
    echo "(The Sha256 key of transpilers.ini takes the hash of the Windows pas2js.exe you run; build it with"
    echo " build-pas2js.ps1 on Windows, or here with --target x86_64-win64.)"
fi
