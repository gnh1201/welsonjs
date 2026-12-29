#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
"""Patch Wine kernelbase.dll URL helpers for native mshtml.dll / urlmon.dll.

1. Guard UrlGetLocationA and UrlGetLocationW against NULL input:
   Native Windows Server LTSC 2025 mshtml.dll / mshta.exe passes NULL to
   UrlGetLocationW during HTA startup. Wine 12.0-rc3's UrlGetLocationA/W calls
   ParseURLA/W without checking for NULL, causing a page fault.

2. Strip trailing '?query' and '#fragment' in PathCreateFromUrlW:
   CSS @font-face rules commonly append cache-busting queries or fragments to
   relative font URLs (e.g. fontawesome-webfont.woff?v=3.2.1). Wine 12.0-rc3's
   PathCreateFromUrlW preserves '?...'/'#...' in the returned Win32 path, and
   on Linux/ext4 '?' is a legal filename character so CreateFileW fails with
   ERROR_FILE_NOT_FOUND on the literal '?v=3.2.1' name instead of opening the
   font file. Stripping '?'/'#' (after any '\\?\' extended-path prefix)
   matches Windows file:// resolution for all callers (urlmon, mshtml, shlwapi).

All trampolines are placed in the zero padding at the end of .text.
"""

import struct
import sys

TARGET_EXPORTS = ("UrlGetLocationA", "UrlGetLocationW")
# sub rsp, 0x58; lea rdx, [rsp+0x20]
EXPECTED_PROLOGUE = bytes.fromhex("4883ec58488d542420")

# PathCreateFromUrlW(LPCWSTR url, LPWSTR path, LPDWORD pcchPath, DWORD flags)
# Prologue in Wine 12.0-rc3 kernelbase.dll: push r15; push r14; push r13
# VirtualProtect(LPVOID addr, SIZE_T size, DWORD new_prot, LPDWORD old_prot)
# Wine 12.0-rc3 keeps image sections as VPROT_WRITECOPY even after
# VirtualProtect(..., PAGE_READWRITE), so a subsequent VirtualProtect(..., PAGE_READONLY)
# reports old_prot=PAGE_WRITECOPY (0x8). Native LTSC 2025 iertutil.dll asserts
# old_prot == PAGE_READWRITE (0x4) and __fastfail(c0000409)s otherwise.
VP_EXPORT = "VirtualProtect"
# 8-byte hotpatch NOP prologue in Wine 12.0-rc3: lea rsp, [rsp+0]
VP_PROLOGUE = bytes.fromhex("488da42400000000")
VP_WRAPPER = bytes.fromhex("4883ec3844894424204c894c2428e82700000085c0741e837c24200275174c8b4c24284d85c9740d41833908750741c701040000004883c438c3")

PCFU_EXPORT = "PathCreateFromUrlW"
PCFU_PROLOGUE = bytes.fromhex("415741564155")
# Wrapper (0x76 bytes): saves rdx/r8, calls orig_thunk at +0x76, on SUCCEEDED(hr)
# scans path (skipping leading \\?\ if present) and truncates at '?' or '#',
# updating *pcchPath when non-NULL.
PCFU_WRAPPER = bytes.fromhex(
    "4883ec38"              # sub rsp, 0x38
    "4889542420"            # mov [rsp+0x20], rdx
    "4c89442428"            # mov [rsp+0x28], r8
    "e863000000"            # call +0x63 (orig_thunk at offset 0x76)
    "85c0"                  # test eax, eax
    "785a"                  # js .done
    "488b542420"            # mov rdx, [rsp+0x20]
    "4885d2"                # test rdx, rdx
    "7450"                  # jz .done
    "31c9"                  # xor ecx, ecx
    "66833a5c"              # cmp word ptr [rdx], '\\'
    "751a"                  # jne .loop
    "66837a025c"            # cmp word ptr [rdx+2], '\\'
    "7513"                  # jne .loop
    "66837a043f"            # cmp word ptr [rdx+4], '?'
    "750c"                  # jne .loop
    "66837a065c"            # cmp word ptr [rdx+6], '\\'
    "7505"                  # jne .loop
    "b904000000"            # mov ecx, 4
    "440fb7144a"            # .loop: movzx r10d, word ptr [rdx+rcx*2]
    "4585d2"                # test r10d, r10d
    "7424"                  # jz .done
    "4183fa3f"              # cmp r10d, '?'
    "740b"                  # je .strip
    "4183fa23"              # cmp r10d, '#'
    "7405"                  # je .strip
    "48ffc1"                # inc rcx
    "ebe5"                  # jmp .loop
    "66c7044a0000"          # .strip: mov word ptr [rdx+rcx*2], 0
    "4c8b442428"            # mov r8, [rsp+0x28]
    "4d85c0"                # test r8, r8
    "7403"                  # jz .done
    "418908"                # mov [r8], ecx
    "4883c438"              # .done: add rsp, 0x38
    "c3"                    # ret
)


def pe_checksum(data):
    checksum = 0
    blob = data if len(data) % 2 == 0 else data + b"\0"
    for i in range(0, len(blob), 2):
        checksum += blob[i] | (blob[i + 1] << 8)
        checksum = (checksum & 0xFFFF) + (checksum >> 16)
    checksum = (checksum & 0xFFFF) + (checksum >> 16)
    checksum += len(data)
    return checksum & 0xFFFFFFFF


def patch_kernelbase(src, dst):
    with open(src, "rb") as handle:
        data = bytearray(handle.read())
    if data[:2] != b"MZ":
        raise SystemExit("%s is not a PE file" % src)

    pe = struct.unpack_from("<I", data, 0x3C)[0]
    numsec = struct.unpack_from("<H", data, pe + 6)[0]
    optsz = struct.unpack_from("<H", data, pe + 20)[0]
    opt = pe + 24
    if struct.unpack_from("<H", data, opt)[0] != 0x20B:
        raise SystemExit("%s is not a PE32+ image" % src)

    secs = []
    for i in range(numsec):
        off = opt + optsz + 40 * i
        name = data[off : off + 8].rstrip(b"\0").decode("ascii", errors="replace")
        vs, va, rs, rp = struct.unpack_from("<IIII", data, off + 8)
        secs.append(dict(name=name, va=va, vs=vs, rp=rp, rs=rs, off=off))

    def rva2off(rva):
        for sec in secs:
            if sec["va"] <= rva < sec["va"] + max(sec["vs"], sec["rs"]) and sec["rs"]:
                return sec["rp"] + (rva - sec["va"])
        raise SystemExit("bad RVA 0x%x" % rva)

    exp_rva, _ = struct.unpack_from("<II", data, opt + 112)
    if not exp_rva:
        raise SystemExit("%s has no export directory" % src)
    eo = rva2off(exp_rva)
    _nfunc, nnames, af, an, ao = struct.unpack_from("<IIIII", data, eo + 20)

    wanted = set(TARGET_EXPORTS) | {PCFU_EXPORT, VP_EXPORT}
    target_rvas = {}
    for i in range(nnames):
        nrva = struct.unpack_from("<I", data, rva2off(an) + 4 * i)[0]
        no = rva2off(nrva)
        end = data.index(b"\0", no)
        name = data[no:end].decode("ascii", errors="replace")
        if name in wanted:
            ord_idx = struct.unpack_from("<H", data, rva2off(ao) + 2 * i)[0]
            frva = struct.unpack_from("<I", data, rva2off(af) + 4 * ord_idx)[0]
            target_rvas[name] = frva

    missing = [n for n in TARGET_EXPORTS if n not in target_rvas]
    if missing:
        raise SystemExit("missing expected exports in %s: %s" % (src, ", ".join(missing)))

    text = next((s for s in secs if s["name"] == ".text"), None)
    if text is None:
        raise SystemExit("%s has no .text section" % src)

    cave = (text["va"] + text["vs"] + 15) & ~15
    cave_end = text["va"] + text["rs"]
    if cave >= cave_end or any(data[rva2off(cave) : rva2off(cave) + (cave_end - cave)]):
        raise SystemExit(".text padding is not zero; refusing to overwrite code")

    cur = cave
    for name in TARGET_EXPORTS:
        rva = target_rvas[name]
        off = rva2off(rva)
        if bytes(data[off : off + len(EXPECTED_PROLOGUE)]) != EXPECTED_PROLOGUE:
            raise SystemExit(
                "unexpected prologue for %s at 0x%x: %s"
                % (name, rva, data[off : off + len(EXPECTED_PROLOGUE)].hex())
            )
        # test rcx, rcx; jnz +3; xor eax, eax; ret; <orig prologue>; jmp back
        stub = b"\x48\x85\xc9\x75\x03\x31\xc0\xc3" + EXPECTED_PROLOGUE
        back_rva = rva + len(EXPECTED_PROLOGUE)
        stub += b"\xe9" + struct.pack("<i", back_rva - (cur + len(stub) + 5))
        if cur + len(stub) > cave_end:
            raise SystemExit("not enough .text padding for %s" % name)
        data[rva2off(cur) : rva2off(cur) + len(stub)] = stub
        data[off : off + 5] = b"\xe9" + struct.pack("<i", cur - (rva + 5))
        cur = (cur + len(stub) + 15) & ~15

    # Optional: patch PathCreateFromUrlW if present and matching expected prologue
    # (keeps synthetic minimal PE unit tests working when PathCreateFromUrlW is absent).
    if PCFU_EXPORT in target_rvas:
        rva = target_rvas[PCFU_EXPORT]
        off = rva2off(rva)
        if bytes(data[off : off + len(PCFU_PROLOGUE)]) != PCFU_PROLOGUE:
            raise SystemExit(
                "unexpected prologue for %s at 0x%x: %s"
                % (PCFU_EXPORT, rva, data[off : off + len(PCFU_PROLOGUE)].hex())
            )
        stub = PCFU_WRAPPER + PCFU_PROLOGUE
        back_rva = rva + len(PCFU_PROLOGUE)
        stub += b"\xe9" + struct.pack("<i", back_rva - (cur + len(stub) + 5))
        if cur + len(stub) > cave_end:
            raise SystemExit("not enough .text padding for %s" % PCFU_EXPORT)
        data[rva2off(cur) : rva2off(cur) + len(stub)] = stub
        data[off : off + 5] = b"\xe9" + struct.pack("<i", cur - (rva + 5))
        data[off + 5] = 0x90
        cur = (cur + len(stub) + 15) & ~15

    if VP_EXPORT in target_rvas:
        rva = target_rvas[VP_EXPORT]
        off = rva2off(rva)
        if bytes(data[off : off + len(VP_PROLOGUE)]) != VP_PROLOGUE:
            raise SystemExit(
                "unexpected prologue for %s at 0x%x: %s"
                % (VP_EXPORT, rva, data[off : off + len(VP_PROLOGUE)].hex())
            )
        back_rva = rva + len(VP_PROLOGUE)
        stub = VP_WRAPPER + b"\xe9" + struct.pack("<i", back_rva - (cur + len(VP_WRAPPER) + 5))
        if cur + len(stub) > cave_end:
            raise SystemExit("not enough .text padding for %s" % VP_EXPORT)
        data[rva2off(cur) : rva2off(cur) + len(stub)] = stub
        data[off : off + 5] = b"\xe9" + struct.pack("<i", cur - (rva + 5))
        data[off + 5 : off + 8] = b"\x90\x90\x90"
        cur = (cur + len(stub) + 15) & ~15

    struct.pack_into("<I", data, text["off"] + 8, cur - text["va"])
    struct.pack_into("<I", data, opt + 64, 0)
    struct.pack_into("<I", data, opt + 64, pe_checksum(data))
    with open(dst, "wb") as handle:
        handle.write(data)
    return target_rvas


def main(argv):
    if len(argv) != 3:
        raise SystemExit("usage: patch_kernelbase.py <in.dll> <out.dll>")
    patch_kernelbase(argv[1], argv[2])


if __name__ == "__main__":
    main(sys.argv)
