#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
"""Build native HTA support shims into a Wine prefix System32 directory.

1. ext-ms-win-shell32-shellfolders-l1-1-0.dll
   Forwards SHGetFolderPathW/A to shell32.dll (imported by native urlmon/wininet).

2. shlwapi.dll proxy + shlwapi_wine.dll
   Copies Wine's x86_64 shlwapi.dll to shlwapi_wine.dll and compiles a proxy
   shlwapi.dll that preserves every exact Wine export ordinal (both named
   forwarders and unnamed ordinal thunks) while adding
   PathFileExistsAndAttributesW, which native mshta.exe imports from shlwapi.
"""

import os
import shutil
import struct
import subprocess
import sys
import tempfile


def parse_pe_exports(dll_path):
    with open(dll_path, "rb") as handle:
        data = handle.read()
    pe = struct.unpack_from("<I", data, 0x3C)[0]
    numsec = struct.unpack_from("<H", data, pe + 6)[0]
    optsz = struct.unpack_from("<H", data, pe + 20)[0]
    opt = pe + 24
    secs = []
    for i in range(numsec):
        off = opt + optsz + 40 * i
        vs, va, rs, rp = struct.unpack_from("<IIII", data, off + 8)
        secs.append((va, vs, rp, rs))

    def rva2off(rva):
        for va, vs, rp, rs in secs:
            if va <= rva < va + max(vs, rs) and rs:
                return rp + (rva - va)
        raise SystemExit("bad RVA 0x%x in %s" % (rva, dll_path))

    exp_rva, _ = struct.unpack_from("<II", data, opt + 112)
    eo = rva2off(exp_rva)
    base, nfunc, nnames, af, an, ao = struct.unpack_from("<IIIIII", data, eo + 16)

    ord_to_name = {}
    for i in range(nnames):
        nrva = struct.unpack_from("<I", data, rva2off(an) + 4 * i)[0]
        no = rva2off(nrva)
        end = data.index(b"\0", no)
        name = data[no:end].decode("ascii")
        ord_idx = struct.unpack_from("<H", data, rva2off(ao) + 2 * i)[0]
        ord_to_name[base + ord_idx] = name

    active_ords = []
    for i in range(nfunc):
        rva = struct.unpack_from("<I", data, rva2off(af) + 4 * i)[0]
        if rva:
            active_ords.append(base + i)
    return active_ords, ord_to_name


def build_shims(wine_shlwapi, sys32_dir, cc="x86_64-w64-mingw32-gcc"):
    with tempfile.TemporaryDirectory(prefix="welsonjs-hta-shims-") as tmp:
        # 1. ext-ms-win-shell32-shellfolders-l1-1-0.dll
        fwd_c = os.path.join(tmp, "shellfolders.c")
        fwd_def = os.path.join(tmp, "shellfolders.def")
        with open(fwd_c, "w", encoding="ascii") as handle:
            handle.write("int shellfolders_dummy(void) { return 0; }\n")
        with open(fwd_def, "w", encoding="ascii") as handle:
            handle.write(
                "LIBRARY ext-ms-win-shell32-shellfolders-l1-1-0.dll\n"
                "EXPORTS\n"
                "    SHGetFolderPathW = shell32.SHGetFolderPathW\n"
                "    SHGetFolderPathA = shell32.SHGetFolderPathA\n"
            )
        fwd_out = os.path.join(sys32_dir, "ext-ms-win-shell32-shellfolders-l1-1-0.dll")
        subprocess.run(
            [cc, "-shared", "-o", fwd_out, fwd_c, fwd_def, "-Wl,--kill-at"],
            check=True,
        )

        # 2. shlwapi_wine.dll + ordinal-preserving shlwapi.dll proxy
        shutil.copyfile(wine_shlwapi, os.path.join(sys32_dir, "shlwapi_wine.dll"))
        active_ords, ord_to_name = parse_pe_exports(wine_shlwapi)
        noname_ords = [o for o in active_ords if o not in ord_to_name]

        c_lines = [
            "#include <windows.h>",
            "",
            "static HMODULE g_real = NULL;",
            "static HMODULE get_real(void) {",
            "    if (!g_real) g_real = LoadLibraryA(\"shlwapi_wine.dll\");",
            "    return g_real;",
            "}",
            "",
            "BOOL WINAPI PathFileExistsAndAttributesW(LPCWSTR path, DWORD *attrs) {",
            "    if (!path) {",
            "        if (attrs) *attrs = INVALID_FILE_ATTRIBUTES;",
            "        return FALSE;",
            "    }",
            "    DWORD a = GetFileAttributesW(path);",
            "    if (attrs) *attrs = a;",
            "    return a != INVALID_FILE_ATTRIBUTES;",
            "}",
            "",
            "static FARPROC resolve_ord(unsigned short ord) {",
            "    HMODULE h = get_real();",
            "    return h ? GetProcAddress(h, (LPCSTR)(ULONG_PTR)ord) : NULL;",
            "}",
            "",
            "BOOL WINAPI DllMain(HINSTANCE inst, DWORD reason, LPVOID reserved) {",
            "    (void)inst; (void)reserved;",
            "    if (reason == DLL_PROCESS_ATTACH) get_real();",
            "    return TRUE;",
            "}",
            "",
            "__attribute__((used)) static FARPROC g_ord_ptrs[1024];",
            "FARPROC get_ord_ptr(unsigned short ord) {",
            "    if (ord < 1024) {",
            "        FARPROC p = g_ord_ptrs[ord];",
            "        if (!p) { p = resolve_ord(ord); g_ord_ptrs[ord] = p; }",
            "        return p;",
            "    }",
            "    return resolve_ord(ord);",
            "}",
            "",
        ]

        asm_lines = [".text"]
        for o in noname_ords:
            asm_lines.append(
                f".globl ord_{o}\n"
                f"ord_{o}:\n"
                f"  subq $40, %rsp\n"
                f"  movq %rcx, 48(%rsp)\n"
                f"  movq %rdx, 56(%rsp)\n"
                f"  movq %r8,  64(%rsp)\n"
                f"  movq %r9,  72(%rsp)\n"
                f"  movl ${o}, %ecx\n"
                f"  call get_ord_ptr\n"
                f"  movq 48(%rsp), %rcx\n"
                f"  movq 56(%rsp), %rdx\n"
                f"  movq 64(%rsp), %r8\n"
                f"  movq 72(%rsp), %r9\n"
                f"  addq $40, %rsp\n"
                f"  testq %rax, %rax\n"
                f"  jz 1f\n"
                f"  jmp *%rax\n"
                f"1:\n"
                f"  xorl %eax, %eax\n"
                f"  ret\n"
            )

        def_lines = ["LIBRARY shlwapi.dll", "EXPORTS"]
        for o in active_ords:
            if o in ord_to_name:
                name = ord_to_name[o]
                if name == "PathFileExistsAndAttributesW":
                    def_lines.append(f"    {name} @{o}")
                else:
                    def_lines.append(f"    {name} = shlwapi_wine.{name} @{o}")
            else:
                def_lines.append(f"    ord_{o} @{o} NONAME")
        if "PathFileExistsAndAttributesW" not in ord_to_name.values():
            def_lines.append("    PathFileExistsAndAttributesW")

        c_path = os.path.join(tmp, "shlwapi_proxy.c")
        s_path = os.path.join(tmp, "shlwapi_ords.S")
        def_path = os.path.join(tmp, "shlwapi_proxy.def")
        with open(c_path, "w", encoding="ascii") as handle:
            handle.write("\n".join(c_lines) + "\n")
        with open(s_path, "w", encoding="ascii") as handle:
            handle.write("\n".join(asm_lines) + "\n")
        with open(def_path, "w", encoding="ascii") as handle:
            handle.write("\n".join(def_lines) + "\n")

        shlwapi_out = os.path.join(sys32_dir, "shlwapi.dll")
        subprocess.run(
            [cc, "-shared", "-O2", "-o", shlwapi_out, c_path, s_path, def_path, "-lkernel32"],
            check=True,
        )

        # 3. d2d1_wine.dll + d2d1.dll proxy (AddArc, CombineWithGeometry, GeometryGroup FillGeometry)
        wine_d2d1 = os.path.join(os.path.dirname(wine_shlwapi), "d2d1.dll")
        d2d1_c = os.path.join(os.path.dirname(os.path.abspath(__file__)), "d2d1_proxy.c")
        if os.path.isfile(wine_d2d1) and os.path.isfile(d2d1_c):
            shutil.copyfile(wine_d2d1, os.path.join(sys32_dir, "d2d1_wine.dll"))
            d2d1_ords, d2d1_names = parse_pe_exports(wine_d2d1)
            hooked = {"D2D1CreateFactory", "D2D1CreateDevice", "D2D1CreateDeviceContext"}
            d2d1_def_lines = ["LIBRARY d2d1.dll", "EXPORTS"]
            for o in d2d1_ords:
                name = d2d1_names.get(o)
                if not name:
                    continue
                if name in hooked:
                    d2d1_def_lines.append(f"    {name} @{o}")
                else:
                    d2d1_def_lines.append(f"    {name} = d2d1_wine.{name} @{o}")
            d2d1_def = os.path.join(tmp, "d2d1_proxy.def")
            with open(d2d1_def, "w", encoding="ascii") as handle:
                handle.write("\n".join(d2d1_def_lines) + "\n")
            d2d1_out = os.path.join(sys32_dir, "d2d1.dll")
            subprocess.run(
                [cc, "-shared", "-O2", "-static-libgcc", "-o", d2d1_out, d2d1_c, d2d1_def, "-lm", "-lkernel32"],
                check=True,
            )



def main(argv):
    if len(argv) < 3 or len(argv) > 4:
        raise SystemExit("usage: build_hta_shims.py <wine-shlwapi.dll> <prefix-system32> [mingw-gcc]")
    cc = argv[3] if len(argv) == 4 else "x86_64-w64-mingw32-gcc"
    build_shims(argv[1], argv[2], cc)


if __name__ == "__main__":
    main(sys.argv)
