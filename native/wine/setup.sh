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
#       [--build-wine] [--jobs N] [--engine classic|jscript9]
#       [--skip-extract] [--skip-managed] [--install-launcher] [--force]
#
# Default prefix: $XDG_DATA_HOME/welsonjs/wine-prefix
#   (or ~/.local/share/welsonjs/wine-prefix)
# Default work directory: native/out/wine (gitignored)
#
# Without --build-wine the script uses the installed Wine 10.0 and patches a
# private copy of its ntdll.dll. With --build-wine it builds the pinned
# commit in commit.txt with patches/ applied, and that build already exports
# the three ntdll entry points.

set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source-path=SCRIPTDIR
# shellcheck source=lib/common.sh
source "$script_dir/lib/common.sh"

prefix="$(default_prefix)"
work_dir="$(default_work_dir)"
image="$(read_pin image "$script_dir/image.txt")"
platform="$(read_pin platform "$script_dir/image.txt")"
build_wine=0
jobs="$(nproc 2>/dev/null || echo 4)"
engine="classic"
skip_extract=0
skip_managed=0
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
        --build-wine) build_wine=1; shift ;;
        --jobs) jobs="$2"; shift 2 ;;
        --engine) engine="$2"; shift 2 ;;
        --skip-extract) skip_extract=1; shift ;;
        --skip-managed) skip_managed=1; shift ;;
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

prefix="$(python3 -c 'import os,sys; print(os.path.abspath(sys.argv[1]))' "$prefix")"
work_dir="$(python3 -c 'import os,sys; print(os.path.abspath(sys.argv[1]))' "$work_dir")"
repo_real="$(python3 -c 'import os,sys; print(os.path.abspath(sys.argv[1]))' "$welsonjs_repo_root")"
case "$prefix" in
    "$repo_real"|"$repo_real"/*)
        die "refusing to create the Wine prefix inside the repository: $prefix"
        ;;
esac

image_dir="$work_dir/image"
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
elif [ -e "$prefix/welsonjs-wine.env" ]; then
    log "prefix already exists; files will be refreshed. Use --force to recreate it."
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

if [ "$skip_extract" = 1 ]; then
    [ -d "$image_dir/windows/system32" ] || die "--skip-extract needs a previous extract in $image_dir"
    log "reusing extracted image files in $image_dir"
else
    ensure_crane
    log "extracting $image ($platform) into $image_dir"
    rm -rf "$image_dir"
    mkdir -p "$image_dir"
    "$crane_bin" export --platform "$platform" "$image" - \
        | python3 "$script_dir/tools/extract_image.py" \
            --manifest "$script_dir/image/files.txt" \
            --dest "$image_dir"
fi

wine_bin=""
if [ "$build_wine" = 1 ]; then
    "$script_dir/lib/build-wine.sh" --work-dir "$work_dir" --jobs "$jobs"
    if [ -x "$work_dir/wine-install/bin/wine" ]; then
        wine_bin="$work_dir/wine-install/bin/wine"
    else
        wine_bin="$work_dir/wine-install/bin/wine64"
    fi
    export PATH="$work_dir/wine-install/bin:$PATH"
    ntdll_mode="builtin"
    ntdll_patched=""
    ntdll_system=""
else
    need_cmd wine
    wine_bin="$(command -v wine)"
    wine_version="$("$wine_bin" --version 2>/dev/null || true)"
    case "$wine_version" in
        wine-10.0*) ;;
        *) warn "this prebuilt path was verified on Wine 10.0; found: ${wine_version:-unknown}" ;;
    esac
    ntdll_system="$(find_system_ntdll)" || die "could not find Wine's x86_64 ntdll.dll"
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
export WELSONJS_NTDLL_MODE="$ntdll_mode"
export WELSONJS_NTDLL_PATCHED="$ntdll_patched"
export WELSONJS_NTDLL_SYSTEM="$ntdll_system"
export WELSONJS_HEADLESS=1

run_wine() {
    run_display wine_run env \
        WINEPREFIX="$prefix" \
        WINEARCH=win64 \
        WINEDEBUG="${WINEDEBUG:--all}" \
        WINEDLLOVERRIDES="$WELSONJS_DLL_OVERRIDES" \
        "$@"
}

log "creating the Wine prefix"
stop_wineserver
run_wine "$wine_bin" wineboot -u
stop_wineserver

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
img32="$image_dir/windows/system32"
for name in \
    cscript.exe jscript.dll jscript9legacy.dll scrrun.dll wshom.ocx \
    dispex.dll wshcon.dll wshext.dll msdart.dll mlang.dll reg.exe mscoree.dll \
    mshtml.dll ieframe.dll shdocvw.dll jscript9.dll iertutil.dll urlmon.dll \
    wininet.dll srpapi.dll msiso.dll wkscli.dll
do
    # The extract tree uses lowercase names. The prefix copy keeps the
    # Windows file name Wine and the DLL overrides look up.
    src="$img32/$name"
    [ -f "$src" ] || die "missing extracted file: $src"
    dest_name="$name"
    case "$name" in
        jscript9legacy.dll) dest_name="jscript9Legacy.dll" ;;
        msiso.dll) dest_name="msIso.dll" ;;
    esac
    cp -f "$src" "$sys32/$dest_name"
done

copy_optional "$img32/msado15.dll" "$sys32/msado15.dll"
copy_optional "$img32/msadox.dll" "$sys32/msadox.dll"
copy_optional "$img32/mshtml.tlb" "$sys32/mshtml.tlb"
copy_file "$img32/en-us/mshtml.dll.mui" "$sys32/en-US/mshtml.dll.mui"
copy_file "$img32/en-us/mlang.dll.mui" "$sys32/en-US/mlang.dll.mui"
copy_file "$img32/en-us/reg.exe.mui" "$sys32/en-US/reg.exe.mui"
copy_file "$img32/wbem/wbemdisp.dll" "$sys32/wbem/wbemdisp.dll"

copy_tree "$image_dir/program files/common files/system/ado" \
    "$prefix/drive_c/Program Files/Common Files/System/ADO"
if [ ! -f "$sys32/msado15.dll" ]; then
    copy_file "$prefix/drive_c/Program Files/Common Files/System/ADO/msado15.dll" "$sys32/msado15.dll"
fi
if [ ! -f "$sys32/msdart.dll" ] && [ -f "$prefix/drive_c/Program Files/Common Files/System/ADO/msdart.dll" ]; then
    cp -f "$prefix/drive_c/Program Files/Common Files/System/ADO/msdart.dll" "$sys32/msdart.dll"
fi

copy_tree "$image_dir/windows/microsoft.net/framework64/v4.0.30319" \
    "$prefix/drive_c/windows/Microsoft.NET/Framework64/v4.0.30319"
copy_tree "$image_dir/windows/system32/windowspowershell/v1.0" \
    "$sys32/WindowsPowerShell/v1.0"
if [ -f "$sys32/WindowsPowerShell/v1.0/powershell.exe" ]; then
    cp -f "$sys32/WindowsPowerShell/v1.0/powershell.exe" "$sys32/powershell.exe"
fi

fw="$prefix/drive_c/windows/Microsoft.NET/Framework64/v4.0.30319"
for name in clr.dll clrjit.dll mscorrc.dll \
    vcruntime140_clr0400.dll vcruntime140_1_clr0400.dll \
    ucrtbase_clr0400.dll msvcp140_clr0400.dll
do
    if [ -f "$img32/$name" ]; then
        cp -f "$img32/$name" "$sys32/$name"
    elif [ -f "$fw/$name" ]; then
        cp -f "$fw/$name" "$sys32/$name"
    fi
done
[ -f "$fw/csc.exe" ] || die "Framework64 csc.exe was not extracted"
[ -f "$fw/RegAsm.exe" ] || die "Framework64 RegAsm.exe was not extracted"
[ -f "$fw/mscorlib.dll" ] || die "Framework64 mscorlib.dll was not extracted"

log "embedding en-US mshtml strings and redirecting urlmon API-set imports"
python3 "$script_dir/tools/embed_mui.py" \
    "$sys32/mshtml.dll" "$sys32/en-US/mshtml.dll.mui" "$sys32/mshtml.mui.dll"
mv -f "$sys32/mshtml.mui.dll" "$sys32/mshtml.dll"
python3 "$script_dir/tools/redir_imports.py" \
    "$sys32/urlmon.dll" "$sys32/urlmon.redir.dll"
mv -f "$sys32/urlmon.redir.dll" "$sys32/urlmon.dll"

font_dir="$prefix/drive_c/windows/Fonts"
for font in malgun.ttf malgunbd.ttf malgunsl.ttf gulim.ttc \
    segoeui.ttf segoeuib.ttf tahoma.ttf tahomabd.ttf arial.ttf \
    consola.ttf cour.ttf lucon.ttf micross.ttf
do
    copy_file "$image_dir/windows/fonts/$font" "$font_dir/$font"
done

import_reg() {
    local src="$1" tmp
    tmp="$(mktemp --suffix=.reg)"
    # shellcheck disable=SC2064
    trap 'rm -f "$tmp"' RETURN
    python3 "$script_dir/tools/reg_utf16.py" "$src" "$tmp"
    run_wine "$wine_bin" regedit /s "$(to_win "$tmp")"
    rm -f "$tmp"
    trap - RETURN
}

log "importing registry templates"
import_reg "$script_dir/reg/dotnet.reg"
import_reg "$script_dir/reg/powershell.reg"
import_reg "$script_dir/reg/lockdown_zones.reg"
import_reg "$script_dir/reg/feature_zones.reg"
import_reg "$script_dir/reg/korean_fonts.reg"
import_reg "$script_dir/reg/jscript_replacement.reg"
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
if ! regsvr dispex.dll; then
    warn "dispex.dll did not register (known page fault on Wine 10.0); the DLL is still copied"
fi
if ! run_wine "$wine_bin" regsvr32 /s 'C:\windows\system32\wbem\wbemdisp.dll'; then
    warn "wbemdisp.dll did not register"
fi

if [ "$skip_managed" = 1 ]; then
    warn "skipping WelsonJS.ManagedObject build and registration"
else
    log "building and registering WelsonJS.ManagedObject"
    proj="$welsonjs_repo_root/native/WelsonJS.Augmented/WelsonJS.ManagedObject"
    out_dll="$prefix/drive_c/welsonjs/WelsonJS.ManagedObject.dll"
    mapfile -t compile_list < <(python3 - "$proj/WelsonJS.ManagedObject.csproj" <<'PY'
import re, sys
text = open(sys.argv[1], encoding="utf-8").read()
for match in re.finditer(r'Compile Include="([^"]+)"', text):
    print(match.group(1).replace("\\", "/"))
PY
)
    csc_args=(
        /nologo /target:library /platform:anycpu /optimize+ /langversion:7.3
        "/keyfile:$(to_win "$proj/welsonjs_managedobject.snk")"
        "/lib:$(to_win "$fw")"
        "/out:$(to_win "$out_dll")"
    )
    for ref in System.dll System.Data.dll System.Drawing.dll System.Windows.Forms.dll System.Xml.dll; do
        [ -f "$fw/$ref" ] || die "missing framework reference $ref"
        csc_args+=("/r:$(to_win "$fw/$ref")")
    done
    for rel in "${compile_list[@]}"; do
        [ -f "$proj/$rel" ] || die "missing ManagedObject source $rel"
        csc_args+=("$(to_win "$proj/$rel")")
    done
    run_wine "$wine_bin" "$(to_win "$fw/csc.exe")" "${csc_args[@]}"
    [ -f "$out_dll" ] || die "csc did not produce WelsonJS.ManagedObject.dll"
    run_wine "$wine_bin" "$(to_win "$fw/RegAsm.exe")" /codebase /nologo "$(to_win "$out_dll")"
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
} > "$prefix/welsonjs-wine.env"

if locale -a 2>/dev/null | grep -qiE '^ko_KR\.(utf-8|utf8)$'; then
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
log "run: $script_dir/bin/welsonjs-wine app.js helloworld"
