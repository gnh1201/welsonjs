#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
"""Guard UrlGetLocationA and UrlGetLocationW against NULL input in Wine kernelbase.dll.

Native Windows Server LTSC 2025 mshtml.dll / mshta.exe passes NULL to
UrlGetLocationW during HTA startup. Wine 10.0's UrlGetLocationA/W calls
ParseURLA/W without checking for NULL, causing a page fault.

This script locates UrlGetLocationA and UrlGetLocationW via the export table
and redirects their prologues through a NULL-guard trampoline placed in the
zero padding at the end of .text.
"""

import struct
import sys

TARGET_EXPORTS = ("UrlGetLocationA", "UrlGetLocationW")
# sub rsp, 0x58; lea rdx, [rsp+0x20]
EXPECTED_PROLOGUE = bytes.fromhex("4883ec58488d542420")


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

    target_rvas = {}
    for i in range(nnames):
        nrva = struct.unpack_from("<I", data, rva2off(an) + 4 * i)[0]
        no = rva2off(nrva)
        end = data.index(b"\0", no)
        name = data[no:end].decode("ascii", errors="replace")
        if name in TARGET_EXPORTS:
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
