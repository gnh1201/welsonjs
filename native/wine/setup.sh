#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
#
# Provision a Wine prefix for WelsonJS from the Windows Server LTSC 2025
# container image. Microsoft binaries are extracted locally and are not
# stored in this repository.
#
# Usage:
#   native/wine/setup.sh [--prefix DIR] [--work-dir DIR] [--image REF]
#       [--wine-bin PATH] [--build-wine] [--jobs N] [--engine classic|jscript9]
#       [--skip-extract] [--skip-managed] [--managed-object-dll PATH]
#       [--install-launcher] [--force]
#
# Default prefix: $XDG_DATA_HOME/welsonjs/wine-prefix
#   (or ~/.local/share/welsonjs/wine-prefix)
# Default work directory: native/out/wine (gitignored)
#
# Without --build-wine the script uses the installed Wine 12.0-rc3 and patches a
# private copy of its ntdll.dll. With --build-wine it builds the pinned
# commit in commit.txt with patches/ applied, and that build already exports
# the three ntdll entry points.

set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source-path=SCRIPTDIR
# shellcheck source=lib/common.sh
source "$script_dir/lib/common.sh"
# shellcheck source-path=SCRIPTDIR
# shellcheck source=lib/install-d2d1.sh
source "$script_dir/lib/install-d2d1.sh"

prefix="$(default_prefix)"
work_dir="$(default_work_dir)"
image="$(read_pin image "$script_dir/image.txt")"
platform="$(read_pin platform "$script_dir/image.txt")"
wine_bin_arg="${WELSONJS_WINE_BIN:-}"
build_wine=0
jobs="$(nproc 2>/dev/null || echo 4)"
engine="classic"
skip_extract=0
skip_managed=0
managed_object_dll=""
install_launcher=0
force=0

usage() {
    sed -n '/^# Usage:/,/^#$/p' "$script_dir/setup.sh" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
    case "$1" in
        --prefix) prefix="$2"; shift 2 ;;
        --work-dir) work_dir="$2"; shift 2 ;;
        --image) image="$2"; shift 2 ;;
        --wine-bin) wine_bin_arg="$2"; shift 2 ;;
        --build-wine) build_wine=1; shift ;;
        --jobs) jobs="$2"; shift 2 ;;
        --engine) engine="$2"; shift 2 ;;
        --skip-extract) skip_extract=1; shift ;;
        --skip-managed) skip_managed=1; shift ;;
        --managed-object-dll) managed_object_dll="$2"; shift 2 ;;
        --install-launcher) install_launcher=1; shift ;;
        --force) force=1; shift ;;
        -h|--help) usage; exit 0 ;;
        *) die "unknown option: $1" ;;
    esac
done

case "$engine" in
    classic|jscript9) ;;
    *) die "--engine must be classic or jscript9" ;;
esac
case "$jobs" in
    ''|*[!0-9]*) die "--jobs must be a number" ;;
esac

need_cmd python3
need_cmd tar
need_cmd sha256sum
need_cmd readlink

prefix="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$prefix")"
work_dir="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$work_dir")"
repo_real="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$welsonjs_repo_root")"
case "$prefix" in
    "$repo_real"|"$repo_real"/*)
        die "refusing to create the Wine prefix inside the repository: $prefix"
        ;;
esac

image_dir="$work_dir/image"
# Check this before creating either directory. Creating the work directory
# inside an existing prefix would modify a prefix this script may refuse,
# and for a new prefix it would make the new prefix look foreign.
case "$work_dir" in
    "$prefix"|"$prefix"/*)
        die "the work directory must not be the prefix or inside it: $work_dir"
        ;;
esac
mkdir -p "$work_dir" "$prefix"
export WINEPREFIX="$prefix"

# .welsonjs-wine is written before wineboot, so a run that fails before
# welsonjs-wine.env still counts as a prefix this script created.
if [ "$force" = 1 ]; then
    if [ -e "$prefix/.welsonjs-wine" ] || [ -e "$prefix/welsonjs-wine.env" ]; then
        log "removing previous prefix $prefix"
        stop_wineserver
        rm -rf "$prefix"
        mkdir -p "$prefix"
    elif [ -n "$(ls -A "$prefix" 2>/dev/null || true)" ]; then
        die "--force refuses to delete $prefix because this script did not create it"
    fi
elif [ -e "$prefix/welsonjs-wine.env" ] || [ -e "$prefix/.welsonjs-wine" ]; then
    log "prefix already exists; files will be refreshed. Use --force to recreate it."
elif [ -n "$(ls -A "$prefix" 2>/dev/null || true)" ]; then
    die "prefix $prefix already exists and was not created by this script"
fi
touch "$prefix/.welsonjs-wine"

ensure_crane() {
    if command -v crane >/dev/null 2>&1; then
        crane_bin="$(command -v crane)"
        return 0
    fi
    local dest="$work_dir/tools"
    mkdir -p "$dest"
    if [ -x "$dest/crane" ]; then
        crane_bin="$dest/crane"
        return 0
    fi
    need_cmd curl
    local tarball="$dest/go-containerregistry_Linux_x86_64.tar.gz"
    log "downloading crane v0.22.1"
    curl -fsSL -o "$tarball" \
        "https://github.com/google/go-containerregistry/releases/download/v0.22.1/go-containerregistry_Linux_x86_64.tar.gz"
    printf '%s  %s\n' \
        "0ab7a1d6932a213aed964ce97666c3077fe691c8606413674a8b3e0b9ec4cda0" \
        "$tarball" | sha256sum -c -
    tar -xzf "$tarball" -C "$dest" crane
    chmod +x "$dest/crane"
    crane_bin="$dest/crane"
}

ci_path() {
    python3 "$script_dir/tools/find_ci.py" "$image_dir" "$1"
}

manifest_id="$(sha256sum < "$script_dir/image/files.txt" | cut -d' ' -f1)"

# An extract made with the current image/files.txt is complete even when the
# image lacks an optional file. Extracts from before the manifest was recorded
# count as current when they have marlett.ttf.
image_extract_has_current_files() {
    grep -Fqx -- "manifest=$manifest_id" "$image_dir/.extract-id" && return 0
    ! grep -q '^manifest=' "$image_dir/.extract-id" && ci_path "windows/fonts/marlett.ttf" >/dev/null
}

image_extract_is_fresh() {
    local stamp="$image_dir/.extract-id"
    ci_path "windows/system32" >/dev/null || return 1
    ci_path "windows/microsoft.net/framework64/v4.0.30319" >/dev/null || return 1
    ci_path "windows/microsoft.net/assembly/gac_64" >/dev/null || return 1
    ci_path "windows/microsoft.net/assembly/gac_msil" >/dev/null || return 1
    # Older extracts predate the WMI scripting dependencies.
    ci_path "windows/system32/wbemcomn.dll" >/dev/null || return 1
    ci_path "windows/system32/wbem/wbemdisp.tlb" >/dev/null || return 1
    ci_path "windows/system32/mshta.exe" >/dev/null || return 1
    ci_path "windows/system32/msls31.dll" >/dev/null || return 1
    [ -f "$stamp" ] || return 1
    # -F: image references contain dots, which are not regular-expression wildcards here.
    grep -Fqx -- "image=$image" "$stamp" || return 1
    grep -Fqx -- "platform=$platform" "$stamp" || return 1
}

if [ "$skip_extract" = 1 ]; then
    image_extract_is_fresh || die "--skip-extract needs a previous extract in $image_dir, including the .NET GAC"
    log "reusing extracted image files in $image_dir"
elif image_extract_is_fresh && image_extract_has_current_files; then
    # An older extract can have System32 and Framework64 but no GAC.
    # Missing GAC_MSIL or GAC_64 makes this extract stale.
    log "reusing extracted image files in $image_dir"
else
    ensure_crane
    log "extracting $image ($platform) into $image_dir"
    rm -rf "$image_dir"
    mkdir -p "$image_dir"
    # Hardlink targets can sit outside the manifest, so the tar has to be
    # seekable. The temporary archive is removed after extraction.
    image_tar="$work_dir/ltsc2025.tar"
    rm -f "$image_tar"
    # The tar is several gigabytes. Remove it if export or extraction fails.
    trap 'rm -f "$image_tar"' EXIT
    "$crane_bin" export --platform "$platform" "$image" "$image_tar"
    python3 "$script_dir/tools/extract_image.py" \
        --tar "$image_tar" \
        --manifest "$script_dir/image/files.txt" \
        --dest "$image_dir"
    rm -f "$image_tar"
    trap - EXIT
    printf 'image=%s\nplatform=%s\nmanifest=%s\n' "$image" "$platform" "$manifest_id" > "$image_dir/.extract-id"
fi

pinned_version="$(read_pin version "$script_dir/source-pins.txt")"
pinned_tag="$(read_pin wine-tag "$script_dir/source-pins.txt")"
pinned_commit="$(read_pin wine-commit "$script_dir/source-pins.txt")"
wine_bin=""
if [ "$build_wine" = 1 ]; then
    "$script_dir/lib/build-wine.sh" --work-dir "$work_dir" --jobs "$jobs"
    wine_bin="$work_dir/wine-install/bin/wine"
    [ -x "$wine_bin" ] || die "built Wine binary not found: $wine_bin"
    export PATH="$work_dir/wine-install/bin:$PATH"
    ntdll_mode="builtin"
    ntdll_patched=""
    ntdll_system=""
else
    if [ -n "$wine_bin_arg" ]; then
        [ -x "$wine_bin_arg" ] || die "--wine-bin is not executable: $wine_bin_arg"
        wine_bin="$(readlink -f "$wine_bin_arg")"
    else
        wine_bin="$(command -v wine || true)"
        wine_ver_cur=""
        [ -n "$wine_bin" ] && wine_ver_cur="$("$wine_bin" --version 2>/dev/null || true)"
        if [ "$wine_ver_cur" != "wine-$pinned_version" ] && [ -x /opt/wine-devel/bin/wine ]; then
            opt_ver="$(/opt/wine-devel/bin/wine --version 2>/dev/null || true)"
            if [ "$opt_ver" = "wine-$pinned_version" ]; then
                wine_bin="/opt/wine-devel/bin/wine"
                log "using pinned Wine $pinned_version at $wine_bin"
            fi
        fi
        [ -n "$wine_bin" ] || die "wine not found on PATH. Install WineHQ wine-devel ($pinned_version) or run with --build-wine."
    fi
    wine_bin_dir="$(dirname "$wine_bin")"
    export PATH="$wine_bin_dir:$PATH"
    wine_version="$("$wine_bin" --version 2>/dev/null || true)"
    case "$wine_version" in
        "wine-$pinned_version"*) ;;
        *)
            warn "expected pinned Wine $pinned_tag ($pinned_commit); found: ${wine_version:-unknown} ($wine_bin)"
            warn "install WineHQ wine-devel $pinned_version (e.g. /opt/wine-devel/bin/wine and --wine-bin), or build from source with --build-wine"
            ;;
    esac
    ntdll_system="$(find_system_ntdll "$wine_bin")" || die "could not find Wine's x86_64 ntdll.dll"
    ntdll_patched="$work_dir/ntdll-welsonjs.dll"
    log "patching a private copy of $ntdll_system"
    python3 "$script_dir/tools/patch_ntdll.py" "$ntdll_system" "$ntdll_patched"
    ntdll_mode="bind"
    if ! unshare -Urm true; then
        die "unprivileged user namespaces are required to bind-mount the patched ntdll.dll. On Ubuntu, check kernel.apparmor_restrict_unprivileged_userns."
    fi
fi

export WINEPREFIX="$prefix"
export WINEARCH=win64
export WINEDEBUG=-all
export WINEDLLOVERRIDES="$WELSONJS_DLL_OVERRIDES"
# Wine 12.0-rc3 wbemprox.dll cannot serve the LTSC 2025 WMI scripting DLL:
# IClientSecurity::CopyProxy fails, and to_longlong rejects the VT_R8
# numbers JScript passes for StdRegProv hDefKey. Patch a private copy and
# bind-mount it over the Wine file, the same way as the patched ntdll.dll.
wine_dll_dir="$(dirname "$(find_system_ntdll "$wine_bin")")" || die "could not find Wine's x86_64 DLLs"
wbemprox_system="$wine_dll_dir/wbemprox.dll"
[ -f "$wbemprox_system" ] || die "could not find Wine's x86_64 wbemprox.dll"
wbemprox_patched="$work_dir/wbemprox-welsonjs.dll"
log "patching a private copy of $wbemprox_system"
python3 "$script_dir/tools/patch_wbemprox.py" "$wbemprox_system" "$wbemprox_patched"

kernelbase_system="$wine_dll_dir/kernelbase.dll"
[ -f "$kernelbase_system" ] || die "could not find Wine's x86_64 kernelbase.dll"
kernelbase_patched="$work_dir/kernelbase-welsonjs.dll"
log "patching a private copy of $kernelbase_system"
python3 "$script_dir/tools/patch_kernelbase.py" "$kernelbase_system" "$kernelbase_patched"

kernel32_system="$wine_dll_dir/kernel32.dll"
[ -f "$kernel32_system" ] || die "could not find Wine's x86_64 kernel32.dll"
kernel32_patched="$work_dir/kernel32-welsonjs.dll"
log "patching a private copy of $kernel32_system"
python3 "$script_dir/tools/patch_kernel32.py" "$kernel32_system" "$kernel32_patched"

d3d11_system="$wine_dll_dir/d3d11.dll"
[ -f "$d3d11_system" ] || die "could not find Wine's x86_64 d3d11.dll"
d3d11_patched="$work_dir/d3d11-welsonjs.dll"
log "patching a private copy of $d3d11_system"
python3 "$script_dir/tools/patch_d3d11.py" "$d3d11_system" "$d3d11_patched"

if ! unshare -Urm true; then
    die "unprivileged user namespaces are required to bind-mount the patched Wine DLLs. On Ubuntu, check kernel.apparmor_restrict_unprivileged_userns."
fi

export WELSONJS_NTDLL_MODE="$ntdll_mode"
export WELSONJS_NTDLL_PATCHED="$ntdll_patched"
export WELSONJS_NTDLL_SYSTEM="$ntdll_system"
export WELSONJS_WBEMPROX_PATCHED="$wbemprox_patched"
export WELSONJS_WBEMPROX_SYSTEM="$wbemprox_system"
export WELSONJS_KERNELBASE_PATCHED="$kernelbase_patched"
export WELSONJS_KERNELBASE_SYSTEM="$kernelbase_system"
export WELSONJS_KERNEL32_PATCHED="$kernel32_patched"
export WELSONJS_KERNEL32_SYSTEM="$kernel32_system"
export WELSONJS_D3D11_PATCHED="$d3d11_patched"
export WELSONJS_D3D11_SYSTEM="$d3d11_system"
# Wine 12.0-rc3 rpcrt4.dll does not export RpcBindingCreateW, which native
# LTSC 2025 wininet.dll delay-loads during wineboot/session startup.
rpcrt4_system="$wine_dll_dir/rpcrt4.dll"
[ -f "$rpcrt4_system" ] || die "could not find Wine's x86_64 rpcrt4.dll: $rpcrt4_system"
rpcrt4_patched="$work_dir/rpcrt4-welsonjs.dll"
log "patching a private copy of $rpcrt4_system"
python3 "$script_dir/tools/patch_ntdll.py" "$rpcrt4_system" "$rpcrt4_patched" RpcBindingCreateW=b8a7060000c3
export WELSONJS_RPCRT4_PATCHED="$rpcrt4_patched"
export WELSONJS_RPCRT4_SYSTEM="$rpcrt4_system"
export WELSONJS_HEADLESS=1

run_wine_overrides() {
    local overrides="$1"
    shift
    # winedbg.exe=d keeps a crash from opening the Wine Debugger dialog.
    # Headless setup otherwise blocks on that dialog under Xvfb.
    run_display "$welsonjs_wine_dir/lib/wine-run.sh" env \
        WINEPREFIX="$prefix" \
        WINEARCH=win64 \
        WINEDEBUG="${WINEDEBUG:--all}" \
        WINEDLLOVERRIDES="${overrides};winedbg.exe=d" \
        "$@"
}

run_wine() {
    run_wine_overrides "$WELSONJS_DLL_OVERRIDES" "$@"
}

wait_wineserver() {
    if command -v wineserver >/dev/null 2>&1; then
        wineserver -w >/dev/null 2>&1 || true
    fi
}

# Create the prefix before any native DLL is copied. Plain wineboot -i writes
# Internet Settings\Zones and ZoneMap. Disabling mscoree and mshtml skips the
# Mono and Gecko installer dialogs, which otherwise hang under Xvfb.
# The wineboot command sets its own WINEDLLOVERRIDES. The native overrides
# used later suppress creation of those registry keys.
log "creating the Wine prefix"
stop_wineserver
if [ -d "$prefix/drive_c/windows/system32" ] && [ -f "$wine_dll_dir/shlwapi.dll" ]; then
    cp -f "$wine_dll_dir/shlwapi.dll" "$prefix/drive_c/windows/system32/shlwapi.dll"
fi
run_wine_overrides "mscoree,mshtml=;shlwapi=b" "$wine_bin" wineboot -i
wait_wineserver

sys32="$prefix/drive_c/windows/system32"
mkdir -p "$sys32" "$sys32/en-US" "$sys32/wbem" \
    "$prefix/drive_c/windows/Fonts" \
    "$prefix/drive_c/Program Files/Common Files/System/ADO" \
    "$prefix/drive_c/windows/Microsoft.NET/Framework64/v4.0.30319" \
    "$sys32/WindowsPowerShell/v1.0" \
    "$prefix/drive_c/welsonjs"

copy_file() {
    local src="$1" dst="$2"
    [ -f "$src" ] || die "missing extracted file: $src"
    mkdir -p "$(dirname "$dst")"
    cp -f "$src" "$dst"
}

copy_optional() {
    local src="$1" dst="$2"
    if [ -f "$src" ]; then
        mkdir -p "$(dirname "$dst")"
        cp -f "$src" "$dst"
    fi
}

copy_tree() {
    local src="$1" dst="$2"
    [ -d "$src" ] || die "missing extracted directory: $src"
    mkdir -p "$dst"
    cp -a "$src"/. "$dst"/
}

log "copying native components into the prefix"
img32="$(ci_path "windows/system32")" || die "extracted System32 directory is missing"
for name in \
    cscript.exe jscript.dll jscript9legacy.dll scrrun.dll wshom.ocx \
    dispex.dll wshcon.dll wshext.dll msdart.dll mlang.dll reg.exe mscoree.dll \
    mshta.exe msls31.dll mshtml.dll ieframe.dll shdocvw.dll jscript9.dll iertutil.dll urlmon.dll \
    wininet.dll srpapi.dll msiso.dll wkscli.dll
do
    src="$(python3 "$script_dir/tools/find_ci.py" "$img32" "$name")" \
        || die "missing extracted file: windows/system32/$name"
    dest_name="$name"
    case "$name" in
        jscript9legacy.dll) dest_name="jscript9Legacy.dll" ;;
        msiso.dll) dest_name="msIso.dll" ;;
    esac
    cp -f "$src" "$sys32/$dest_name"
done

copy_optional_ci() {
    local rel="$1" dst="$2" src
    if src="$(python3 "$script_dir/tools/find_ci.py" "$image_dir" "$rel")"; then
        mkdir -p "$(dirname "$dst")"
        cp -f "$src" "$dst"
    else
        # A refresh from an image without this optional file must not keep
        # the copy left by the previous image.
        rm -f "$dst"
    fi
}

copy_required_ci() {
    local rel="$1" dst="$2" src
    src="$(python3 "$script_dir/tools/find_ci.py" "$image_dir" "$rel")" \
        || die "missing extracted file: $rel"
    mkdir -p "$(dirname "$dst")"
    cp -f "$src" "$dst"
}

copy_optional_ci "windows/system32/msado15.dll" "$sys32/msado15.dll"
copy_optional_ci "windows/system32/msadox.dll" "$sys32/msadox.dll"
copy_optional_ci "windows/system32/mshtml.tlb" "$sys32/mshtml.tlb"
copy_required_ci "windows/system32/en-us/mshtml.dll.mui" "$sys32/en-US/mshtml.dll.mui"
copy_required_ci "windows/system32/en-us/mlang.dll.mui" "$sys32/en-US/mlang.dll.mui"
copy_required_ci "windows/system32/en-us/reg.exe.mui" "$sys32/en-US/reg.exe.mui"
copy_required_ci "windows/system32/wbem/wbemdisp.dll" "$sys32/wbem/wbemdisp.dll"
copy_required_ci "windows/system32/wbemcomn.dll" "$sys32/wbemcomn.dll"
copy_required_ci "windows/system32/wbem/wbemdisp.tlb" "$sys32/wbem/wbemdisp.tlb"

ado_src="$(ci_path "program files/common files/system/ado")" || die "extracted ADO directory is missing"
ado_dst="$prefix/drive_c/Program Files/Common Files/System/ADO"
# Replace the ADO folder instead of overlaying it. An overlay would keep
# msado15.dll from an earlier image, and the fallback below would copy that
# old file into system32 when the selected image has no system32 copy.
rm -rf "$ado_dst"
copy_tree "$ado_src" "$ado_dst"
if [ ! -f "$sys32/msado15.dll" ]; then
    ado_msado="$(python3 "$script_dir/tools/find_ci.py" "$prefix/drive_c/Program Files/Common Files/System/ADO" "msado15.dll")" \
        || die "msado15.dll was not extracted"
    cp -f "$ado_msado" "$sys32/msado15.dll"
fi
if [ ! -f "$sys32/msdart.dll" ]; then
    if ado_msdart="$(python3 "$script_dir/tools/find_ci.py" "$prefix/drive_c/Program Files/Common Files/System/ADO" "msdart.dll")"; then
        cp -f "$ado_msdart" "$sys32/msdart.dll"
    fi
fi

fw_src="$(ci_path "windows/microsoft.net/framework64/v4.0.30319")" \
    || die "extracted Framework64 directory is missing"
# Replace Framework64 instead of overlaying it, so a rerun does not keep
# framework files that the selected image no longer contains.
rm -rf "$prefix/drive_c/windows/Microsoft.NET/Framework64/v4.0.30319"
copy_tree "$fw_src" "$prefix/drive_c/windows/Microsoft.NET/Framework64/v4.0.30319"
gac64_src="$(ci_path "windows/microsoft.net/assembly/gac_64")" \
    || die "extracted GAC_64 directory is missing"
gac_msil_src="$(ci_path "windows/microsoft.net/assembly/gac_msil")" \
    || die "extracted GAC_MSIL directory is missing"
mkdir -p "$prefix/drive_c/windows/Microsoft.NET/assembly"
# Replace the GAC instead of overlaying it. A rerun after an image change
# would otherwise leave assembly versions that the new image does not contain.
rm -rf "$prefix/drive_c/windows/Microsoft.NET/assembly/GAC_64" \
    "$prefix/drive_c/windows/Microsoft.NET/assembly/GAC_MSIL"
copy_tree "$gac64_src" "$prefix/drive_c/windows/Microsoft.NET/assembly/GAC_64"
copy_tree "$gac_msil_src" "$prefix/drive_c/windows/Microsoft.NET/assembly/GAC_MSIL"
ps_src="$(ci_path "windows/system32/windowspowershell/v1.0")" \
    || die "extracted Windows PowerShell directory is missing"
copy_tree "$ps_src" "$sys32/WindowsPowerShell/v1.0"
if ps_exe="$(python3 "$script_dir/tools/find_ci.py" "$sys32/WindowsPowerShell/v1.0" "powershell.exe")"; then
    cp -f "$ps_exe" "$sys32/powershell.exe"
fi

fw="$prefix/drive_c/windows/Microsoft.NET/Framework64/v4.0.30319"
for name in clr.dll clrjit.dll mscorrc.dll \
    vcruntime140_clr0400.dll vcruntime140_1_clr0400.dll \
    ucrtbase_clr0400.dll msvcp140_clr0400.dll
do
    if src="$(python3 "$script_dir/tools/find_ci.py" "$img32" "$name")"; then
        cp -f "$src" "$sys32/$name"
    elif src="$(python3 "$script_dir/tools/find_ci.py" "$fw" "$name")"; then
        cp -f "$src" "$sys32/$name"
    else
        # Neither location in the selected image has this optional file.
        rm -f "$sys32/$name"
    fi
done
regasm="$(python3 "$script_dir/tools/find_ci.py" "$fw" "RegAsm.exe")" \
    || die "Framework64 RegAsm.exe was not extracted"
mscorlib="$(python3 "$script_dir/tools/find_ci.py" "$fw" "mscorlib.dll")" \
    || die "Framework64 mscorlib.dll was not extracted"

log "embedding en-US mshtml strings and redirecting urlmon API-set imports"
python3 "$script_dir/tools/embed_mui.py" \
    "$sys32/mshtml.dll" "$sys32/en-US/mshtml.dll.mui" "$sys32/mshtml.mui.dll"
mv -f "$sys32/mshtml.mui.dll" "$sys32/mshtml.dll"
python3 "$script_dir/tools/redir_imports.py" \
    "$sys32/urlmon.dll" "$sys32/urlmon.redir.dll"
mv -f "$sys32/urlmon.redir.dll" "$sys32/urlmon.dll"

if command -v x86_64-w64-mingw32-gcc >/dev/null 2>&1; then
    shlwapi_system="$wine_dll_dir/shlwapi.dll"
    [ -f "$shlwapi_system" ] || die "could not find Wine's x86_64 shlwapi.dll"
    log "building native HTA shims (ext-ms-win-shell32-shellfolders, shlwapi proxy, d2d1 proxy)"
    python3 "$script_dir/tools/build_hta_shims.py" "$shlwapi_system" "$sys32"
    # build_hta_shims.py copies the d2d1.dll of the Wine in use to
    # d2d1_wine.dll. With the prebuilt WineHQ package that copy does not
    # contain patches/, so rebuild d2d1.dll from the pinned source with the
    # patches applied (patches/0002 fixes the coincident-bezier stall).
    if [ -f "$sys32/d2d1_wine.dll" ]; then
        install_patched_d2d1
    fi
else
    warn "x86_64-w64-mingw32-gcc not found; skipping native mshta.exe shims (install mingw-w64 for HTA GUI)"
    # Report every missing tool and that the d2d1 performance patch is absent.
    install_patched_d2d1
fi

font_dir="$prefix/drive_c/windows/Fonts"
for font in malgun.ttf malgunbd.ttf malgunsl.ttf gulim.ttc \
    segoeui.ttf segoeuib.ttf tahoma.ttf tahomabd.ttf arial.ttf \
    consola.ttf cour.ttf lucon.ttf micross.ttf
do
    copy_required_ci "windows/fonts/$font" "$font_dir/$font"
done
# Marlett draws the scrollbar and combo-box arrows; the other faces are the
# symbol, serif, CJK fallback and CSS fonts mshtml and pages ask for. They are
# optional: an extract made before they were listed (or --skip-extract on one)
# keeps working, and the next full extraction adds them.
extra_fonts_missing=0
for font in marlett.ttf symbol.ttf wingding.ttf webdings.ttf \
    times.ttf timesbd.ttf timesi.ttf timesbi.ttf \
    arialbd.ttf ariali.ttf arialbi.ttf \
    courbd.ttf couri.ttf courbi.ttf \
    consolab.ttf consolai.ttf consolaz.ttf \
    seguisym.ttf seguihis.ttf segmdl2.ttf segoeicons.ttf \
    msgothic.ttc simsun.ttc \
    verdana.ttf verdanab.ttf georgia.ttf georgiab.ttf \
    trebuc.ttf trebucbd.ttf comic.ttf comicbd.ttf impact.ttf
do
    if ci_path "windows/fonts/$font" >/dev/null; then
        copy_optional_ci "windows/fonts/$font" "$font_dir/$font"
    else
        # Do not keep the copy of an earlier image.
        rm -f "$font_dir/$font"
        extra_fonts_missing=1
    fi
done
if [ "$extra_fonts_missing" = 1 ]; then
    warn "some system fonts (for example marlett.ttf) are not in the extracted image; if this extract is older than image/files.txt, rerun setup.sh without --skip-extract"
fi

import_reg() {
    local src="$1" tmp
    tmp="$(mktemp --suffix=.reg)"
    # Clean up on failure too. A RETURN trap does not run when set -e stops the
    # script, so the temporary file is removed on each failure path instead.
    if ! python3 "$script_dir/tools/reg_utf16.py" "$src" "$tmp"; then
        rm -f "$tmp"
        die "could not convert $src to UTF-16"
    fi
    if ! run_wine_overrides "mscoree,mshtml=;shlwapi=b;wininet=b" "$wine_bin" regedit /s "$(to_win "$tmp")"; then
        rm -f "$tmp"
        die "regedit failed to import $src"
    fi
    rm -f "$tmp"
}

log "importing registry templates"
# Persist the crash-dialog setting before any regsvr32 call. Native
# dispex.dll is not registered here, but another DLL fault must not hang
# a headless run on the Wine Debugger window.
import_reg "$script_dir/reg/winedbg.reg"
import_reg "$script_dir/reg/dotnet.reg"
import_reg "$script_dir/reg/powershell.reg"
import_reg "$script_dir/reg/lockdown_zones.reg"
import_reg "$script_dir/reg/feature_zones.reg"
import_reg "$script_dir/reg/korean_fonts.reg"
import_reg "$script_dir/reg/system_fonts.reg"
import_reg "$script_dir/reg/jscript_replacement.reg"
import_reg "$script_dir/reg/mshtml_gpu.reg"
import_reg "$script_dir/reg/hta_zones.reg"
if [ "$engine" = "jscript9" ]; then
    run_wine "$wine_bin" reg add 'HKLM\Software\Policies\Microsoft\Internet Explorer\Main' \
        /v JScriptReplacement /t REG_DWORD /d 1 /f
fi

regsvr() {
    local dll="$1"
    run_wine "$wine_bin" regsvr32 /s "C:\\windows\\system32\\$dll"
}

log "registering COM servers"
for dll in jscript.dll jscript9Legacy.dll scrrun.dll wshom.ocx wshcon.dll msado15.dll jscript9.dll; do
    regsvr "$dll" || die "regsvr32 failed for $dll"
done
if [ -f "$sys32/msadox.dll" ]; then
    regsvr msadox.dll || warn "regsvr32 failed for msadox.dll"
fi
# dispex.dll is copied into system32 and overridden, but it is not passed to
# regsvr32. wineboot -i already registers its proxy/stub CLSID
# {10E2414A-EC59-49D2-BC51-5ADD2C36FEBC}, and native DllRegisterServer
# page-faults on Wine 12.0-rc3. That fault starts winedbg and, without the
# crash-dialog setting above, hangs headless setup on the debugger window.
if ! run_wine "$wine_bin" regsvr32 /s 'C:\windows\system32\wbem\wbemdisp.dll'; then
    warn "wbemdisp.dll did not register"
fi
# regsvr32 records the type library as wbemdisp.dll, but the LTSC 2025 DLL
# has no TYPELIB resource. The library is the separate wbemdisp.tlb.
run_wine "$wine_bin" reg add 'HKLM\Software\Classes\Typelib\{565783C6-CB41-11D1-8B02-00600806D9B6}\1.2\0\win64' \
    /ve /d 'C:\windows\system32\wbem\wbemdisp.tlb' /f >/dev/null \
    || die "could not point the WMI scripting type library at wbemdisp.tlb"

# RegAsm aborts when native urlmon/wininet are overridden: those DLLs import
# ext-ms-win-shell32-shellfolders-l1-1-0.SHGetFolderPathW, which Wine 12.0-rc3
# does not implement. Builtin urlmon and wininet are enough for registration.
regasm_overrides="mscoree=n;urlmon,wininet=b"

# Map a file under drive_c to a C:\ path. RegAsm must load mscorlib from
# C:\windows\Microsoft.NET\..., not from the Z:\ path of the same file.
# A Z:\ mscorlib path fails with RA0000: Could not load type System.Object
# because the parent does not exist.
to_c_win() {
    local path drive_c rel
    path="$(readlink -f "$1")"
    drive_c="$(readlink -f "$prefix/drive_c")"
    case "$path" in
        "$drive_c"/*) ;;
        *) die "path is not under the prefix drive_c: $path" ;;
    esac
    rel="${path#"$drive_c"/}"
    printf 'C:\\%s' "${rel//\//\\}"
}

system_dll="$(python3 "$script_dir/tools/find_ci.py" "$fw" "System.dll")" \
    || die "Framework64 System.dll was not extracted"

log "registering mscorlib and System COM classes"
run_wine_overrides "$regasm_overrides" "$wine_bin" "$(to_c_win "$regasm")" \
    /nologo "$(to_c_win "$mscorlib")"
run_wine_overrides "$regasm_overrides" "$wine_bin" "$(to_c_win "$regasm")" \
    /nologo "$(to_c_win "$system_dll")"

if [ "$skip_managed" = 1 ]; then
    warn "skipping WelsonJS.ManagedObject build and registration"
else
    log "building and registering WelsonJS.ManagedObject"
    proj="$welsonjs_repo_root/native/WelsonJS.Augmented/WelsonJS.ManagedObject"
    out_dll="$prefix/drive_c/welsonjs/WelsonJS.ManagedObject.dll"
    if [ -n "$managed_object_dll" ]; then
        [ -f "$managed_object_dll" ] || die "managed object DLL not found: $managed_object_dll"
        cp -f "$managed_object_dll" "$out_dll"
    else
        mapfile -t compile_list < <(python3 - "$proj/WelsonJS.ManagedObject.csproj" <<'PY'
import re, sys
text = open(sys.argv[1], encoding="utf-8").read()
for match in re.finditer(r'Compile Include="([^"]+)"', text):
    print(match.group(1).replace("\\", "/"))
PY
)
        # The image csc.exe is the .NET Framework compiler and only accepts
        # /langversion up to 5. ManagedObject uses C# 6 and C# 7 syntax
        # (interpolated strings, nameof, local functions), so the build uses
        # Roslyn: the SDK compiler when it is installed, otherwise the
        # Microsoft.Net.Compilers package run under Wine.
        csc_refs=()
        for ref in mscorlib.dll System.dll System.Core.dll System.Data.dll System.Drawing.dll System.Windows.Forms.dll System.Xml.dll; do
            ref_path="$(python3 "$script_dir/tools/find_ci.py" "$fw" "$ref")" \
                || die "missing framework reference $ref"
            csc_refs+=("$ref_path")
        done
        sdk_csc=""
        if command -v dotnet >/dev/null 2>&1; then
            sdk_csc="$(find /usr/lib/dotnet/sdk /usr/share/dotnet/sdk -path '*/Roslyn/bincore/csc.dll' -print -quit 2>/dev/null || true)"
        fi
        if [ -n "$sdk_csc" ]; then
            csc_args=(
                -nologo -noconfig -nostdlib -target:library -platform:anycpu -optimize+ -langversion:7.3
                "-keyfile:$proj/welsonjs_managedobject.snk"
                "-out:$out_dll"
            )
            for ref_path in "${csc_refs[@]}"; do
                csc_args+=("-r:$ref_path")
            done
            for rel in "${compile_list[@]}"; do
                [ -f "$proj/$rel" ] || die "missing ManagedObject source $rel"
                csc_args+=("$proj/$rel")
            done
            dotnet "$sdk_csc" "${csc_args[@]}"
        else
            roslyn_dir="$work_dir/roslyn"
            roslyn_pkg="$work_dir/Microsoft.Net.Compilers.4.2.0.nupkg"
            # .welsonjs-complete is written only after the copy finished. A cache
            # without it is unpacked again, unless it predates the marker and
            # already has both compiler files.
            if [ ! -f "$roslyn_dir/.welsonjs-complete" ]                 && { [ ! -f "$roslyn_dir/csc.exe" ] || [ ! -f "$roslyn_dir/csc.exe.config" ] || [ -e "$roslyn_dir/unpack" ]; }; then
                need_cmd curl
                need_cmd unzip
                log "downloading Roslyn compiler Microsoft.Net.Compilers 4.2.0"
                curl -fsSL -o "$roslyn_pkg" \
                    "https://www.nuget.org/api/v2/package/Microsoft.Net.Compilers/4.2.0"
                printf '%s  %s\n' \
                    "d1a8d866d6806202b2f1f5e21cb77839cef2606de9c0d9e6939a7e1f1baa4244" \
                    "$roslyn_pkg" | sha256sum -c -
                # Unpack into a temporary directory and publish it only when
                # the copy is complete, so an interrupted copy is not reused.
                roslyn_tmp="$work_dir/roslyn.tmp"
                rm -rf "$roslyn_tmp"
                mkdir -p "$roslyn_tmp"
                unzip -q -o "$roslyn_pkg" "tools/*" -d "$roslyn_tmp/unpack"
                # The package stores the compiler under tools/.
                cp -a "$roslyn_tmp/unpack/tools/." "$roslyn_tmp/"
                [ -f "$roslyn_tmp/csc.exe" ] || die "Roslyn csc.exe was not unpacked"
                [ -f "$roslyn_tmp/csc.exe.config" ] || die "Roslyn csc.exe.config was not unpacked"
                touch "$roslyn_tmp/.welsonjs-complete"
                rm -rf "$roslyn_dir"
                mv "$roslyn_tmp" "$roslyn_dir"
            fi
            [ -f "$roslyn_dir/csc.exe" ] || die "Roslyn csc.exe was not unpacked"
            [ -f "$roslyn_dir/csc.exe.config" ] || die "Roslyn csc.exe.config was not unpacked"
            if [ -f "$roslyn_dir/unpack/tools/csc.exe.config" ]; then
                cp -f "$roslyn_dir/unpack/tools/csc.exe.config" "$roslyn_dir/csc.exe.config"
            fi
            # Framework references and the output DLL use C:\ paths. The
            # compiler, key file, and sources stay on Z:\ because they live
            # outside the prefix.
            csc_args=(
                /nologo /noconfig /nostdlib /target:library /platform:anycpu /optimize+ /langversion:7.3
                "/keyfile:$(to_win "$proj/welsonjs_managedobject.snk")"
                "/out:$(to_c_win "$out_dll")"
            )
            for ref_path in "${csc_refs[@]}"; do
                csc_args+=("/r:$(to_c_win "$ref_path")")
            done
            for rel in "${compile_list[@]}"; do
                [ -f "$proj/$rel" ] || die "missing ManagedObject source $rel"
                csc_args+=("$(to_win "$proj/$rel")")
            done
            # Stage the compiler with Roslyn's files first, then add a
            # framework DLL only when that name is absent. The compiler
            # directory is searched before the GAC, so a Roslyn DLL is not
            # replaced by an older framework or GAC copy.
            stage="$work_dir/roslyn-stage"
            rm -rf "$stage"
            mkdir -p "$stage"
            for src in "$roslyn_dir"/*; do
                base="$(basename "$src")"
                # Copy the compiler and its config. A symlink would make
                # readlink and the CLR resolve csc.exe back to the Roslyn
                # directory, which does not contain the framework DLLs.
                case "$base" in
                    csc.exe|csc.exe.config) cp -f "$src" "$stage/$base" ;;
                    *) ln -s "$src" "$stage/$base" ;;
                esac
            done
            for src in "$fw"/*.dll; do
                [ -e "$src" ] || continue
                base="$(basename "$src")"
                if [ ! -e "$stage/$base" ]; then
                    ln -s "$src" "$stage/$base"
                fi
            done
            [ -e "$stage/csc.exe" ] || die "Roslyn staging directory has no csc.exe"
            csc_status=0
            run_wine_overrides "$regasm_overrides" "$wine_bin" "$(to_win "$stage")\\csc.exe" "${csc_args[@]}" \
                || csc_status=$?
            rm -rf "$stage"
            if [ "$csc_status" -ne 0 ]; then
                die "Roslyn csc.exe failed with status $csc_status"
            fi
        fi
    fi
    [ -f "$out_dll" ] || die "ManagedObject build did not produce WelsonJS.ManagedObject.dll"
    run_wine_overrides "$regasm_overrides" "$wine_bin" "$(to_c_win "$regasm")" \
        /codebase /nologo 'C:\welsonjs\WelsonJS.ManagedObject.dll'
fi

log "checking that native cscript starts"
smoke="$prefix/drive_c/welsonjs/smoke.js"
printf '%s\n' 'WScript.Echo("welsonjs-wine-ok " + ScriptEngineMajorVersion() + "." + ScriptEngineMinorVersion());' > "$smoke"
smoke_rc=0
smoke_out="$(run_wine "$wine_bin" cscript.exe //nologo 'C:\welsonjs\smoke.js')" || smoke_rc=$?
printf '%s\n' "$smoke_out"
case "$smoke_out" in
    *welsonjs-wine-ok*) ;;
    *) die "native cscript smoke test failed (exit $smoke_rc)" ;;
esac
if [ "$smoke_rc" -ne 0 ]; then
    die "native cscript smoke test failed (exit $smoke_rc)"
fi
stop_wineserver

{
    printf 'WELSONJS_WINE_COMMIT=%s\n' "$(tr -d '[:space:]' < "$script_dir/commit.txt")"
    printf 'WELSONJS_IMAGE=%s\n' "$image"
    printf 'WELSONJS_ENGINE=%s\n' "$engine"
    printf 'WELSONJS_WINE_BIN=%s\n' "$wine_bin"
    printf 'WELSONJS_NTDLL_MODE=%s\n' "$ntdll_mode"
    printf 'WELSONJS_NTDLL_PATCHED=%s\n' "$ntdll_patched"
    printf 'WELSONJS_NTDLL_SYSTEM=%s\n' "$ntdll_system"
    printf 'WELSONJS_WBEMPROX_PATCHED=%s\n' "$wbemprox_patched"
    printf 'WELSONJS_WBEMPROX_SYSTEM=%s\n' "$wbemprox_system"
    printf 'WELSONJS_KERNELBASE_PATCHED=%s\n' "$kernelbase_patched"
    printf 'WELSONJS_KERNELBASE_SYSTEM=%s\n' "$kernelbase_system"
    printf 'WELSONJS_KERNEL32_PATCHED=%s\n' "$kernel32_patched"
    printf 'WELSONJS_KERNEL32_SYSTEM=%s\n' "$kernel32_system"
    printf 'WELSONJS_D3D11_PATCHED=%s\n' "$d3d11_patched"
    printf 'WELSONJS_D3D11_SYSTEM=%s\n' "$d3d11_system"
    printf 'WELSONJS_RPCRT4_PATCHED=%s\n' "$rpcrt4_patched"
    printf 'WELSONJS_RPCRT4_SYSTEM=%s\n' "$rpcrt4_system"
} > "$prefix/welsonjs-wine.env"

if locale -a 2>/dev/null | grep -iE '^ko_KR\.(utf-8|utf8)$' >/dev/null; then
    log "ko_KR.UTF-8 is available"
else
    warn "ko_KR.UTF-8 is not generated. Korean text written by cscript to a pipe needs it."
    warn "Install it with the locales package, then: sudo locale-gen ko_KR.UTF-8"
fi

if [ "$install_launcher" = 1 ]; then
    mkdir -p "$HOME/.local/bin"
    ln -sfn "$script_dir/bin/welsonjs-wine" "$HOME/.local/bin/welsonjs-wine"
    log "installed $HOME/.local/bin/welsonjs-wine"
    case ":$PATH:" in
        *":$HOME/.local/bin:"*) ;;
        *) warn "add $HOME/.local/bin to PATH to run welsonjs-wine by name" ;;
    esac
fi

log "prefix ready: $prefix"
if [ "$prefix" = "$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$(default_prefix)")" ]; then
    log "run: $script_dir/bin/welsonjs-wine app.js helloworld"
else
    log "run: $script_dir/bin/welsonjs-wine --prefix $(printf '%q' "$prefix") app.js helloworld"
fi

if [ -n "$d2d1_fallback_reason" ]; then
    print_d2d1_fallback_warning summary
fi
