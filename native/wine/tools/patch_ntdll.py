#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
"""Add the missing ntdll exports to a copy of Wine 12.0-rc3 x86_64 ntdll.dll.

Wine 12.0-rc3 maps PE ntdll.dll from the system Wine tree, so a prefix copy is
not enough. setup.sh patches a private copy and welsonjs-wine bind-mounts
that copy over the system file inside a user+mount namespace. The system
file itself is never modified.

Usage:
  patch_ntdll.py <in.dll> <out.dll>
  patch_ntdll.py <in.dll> <out.dll> name=hexbytes [name=hexbytes ...]

With no name=hexbytes arguments the eight stubs of DEFAULT_EXPORTS, which
native Windows Server LTSC 2025 mshtml.dll and mshta.exe need, are added. Each
stub is an x86_64 leaf:

  RtlGetSuiteMask                 returns 0x110
  NtQuerySecurityAttributesToken  returns STATUS_NOT_IMPLEMENTED (0xC0000002)
  RtlQueryPackageClaims           returns STATUS_NOT_FOUND (0xC0000225)
  RtlQueryFeatureConfiguration    zeroes its outputs, returns STATUS_SUCCESS
  RtlRegisterFeatureConfigurationChangeNotification
                                  zeroes the registration, returns STATUS_SUCCESS
  RtlIsMultiSessionSku            returns FALSE
  NtQueryWnfStateData             returns STATUS_NOT_FOUND (0xC0000225)
  NtUpdateWnfStateData            returns STATUS_NOT_FOUND (0xC0000225)

The export directory is rebuilt in the zero padding at the end of .edata,
and the function bodies are placed in the zero padding at the end of .text.
This layout matches Wine 12.0-rc3's x86_64 ntdll.dll. A source build of the
pinned Wine commit with patches/0001-ntdll-ltsc2025-exports.patch does not
need this tool.
"""

import struct
import sys

# RtlQueryFeatureConfiguration(id, type, ULONGLONG *change_stamp, config):
#   xor eax,eax; if (r8) *(u64 *)r8 = 0; if (r9) memset(r9, 0, 12); ret
# 12 bytes is sizeof(RTL_FEATURE_CONFIGURATION).
QUERY_FEATURE_STUB = "31c04d85c074034989004d85c9740749890141894108c3"
# RtlRegisterFeatureConfigurationChangeNotification(callback, context,
# change_stamp, void **registration):
#   xor eax,eax; if (r9) *(u64 *)r9 = 0; ret
REGISTER_FEATURE_STUB = "31c04d85c97403498901c3"

# x86_64: mov eax, imm32; ret. imm32 is little-endian.
DEFAULT_EXPORTS = (
    ("RtlGetSuiteMask", "b810010000c3"),
    ("NtQuerySecurityAttributesToken", "b8020000c0c3"),
    ("RtlQueryPackageClaims", "b8250200c0c3"),
    ("RtlQueryFeatureConfiguration", QUERY_FEATURE_STUB),
    ("RtlRegisterFeatureConfigurationChangeNotification", REGISTER_FEATURE_STUB),
    ("RtlIsMultiSessionSku", "31c0c3"),
    ("NtQueryWnfStateData", "b8250200c0c3"),
    ("NtUpdateWnfStateData", "b8250200c0c3"),
)


def parse_adds(args):
    if not args:
        return [(name, bytes.fromhex(hexbytes)) for name, hexbytes in DEFAULT_EXPORTS]
    adds = []
    for arg in args:
        if "=" not in arg:
            raise SystemExit("expected name=hexbytes, got %r" % arg)
        name, hexbytes = arg.split("=", 1)
        if not name or not hexbytes:
            raise SystemExit("expected name=hexbytes, got %r" % arg)
        adds.append((name, bytes.fromhex(hexbytes)))
    return adds


def pe_checksum(data):
    checksum = 0
    blob = data
    if len(blob) % 2:
        blob += b"\0"
    for i in range(0, len(blob), 2):
        checksum += blob[i] | (blob[i + 1] << 8)
        checksum = (checksum & 0xFFFF) + (checksum >> 16)
    checksum = (checksum & 0xFFFF) + (checksum >> 16)
    checksum += len(data)
    return checksum & 0xFFFFFFFF


def main(argv):
    if len(argv) < 3:
        raise SystemExit(__doc__)
    src, dst = argv[1], argv[2]
    adds = parse_adds(argv[3:])
    with open(src, "rb") as handle:
        data = bytearray(handle.read())
    if data[:2] != b"MZ":
        raise SystemExit("%s is not a PE file" % src)

    pe = struct.unpack_from("<I", data, 0x3C)[0]
    optsz = struct.unpack_from("<H", data, pe + 20)[0]
    numsec = struct.unpack_from("<H", data, pe + 6)[0]
    opt = pe + 24
    magic = struct.unpack_from("<H", data, opt)[0]
    if magic != 0x20B:
        raise SystemExit("%s is not a PE32+ image" % src)
    so = opt + optsz
    secs = []
    for i in range(numsec):
        off = so + 40 * i
        name = data[off : off + 8].rstrip(b"\0").decode("ascii")
        vs, va, rs, rp = struct.unpack_from("<IIII", data, off + 8)
        secs.append(dict(i=i, off=off, name=name, vs=vs, va=va, rs=rs, rp=rp))

    def rva2off(rva):
        for sec in secs:
            if sec["va"] <= rva < sec["va"] + max(sec["vs"], sec["rs"]) and sec["rs"]:
                return sec["rp"] + (rva - sec["va"])
        raise SystemExit("bad RVA 0x%x" % rva)

    def sec_by_name(name):
        for sec in secs:
            if sec["name"] == name:
                return sec
        raise SystemExit("section %s is missing" % name)

    # Data directories start at offset 112 of a PE32+ optional header.
    dd = opt + 112
    exp_rva, _exp_size = struct.unpack_from("<II", data, dd)
    if not exp_rva:
        raise SystemExit("%s has no export directory" % src)
    export_off = rva2off(exp_rva)
    (
        flags,
        ts,
        maj,
        mino,
        namerva,
        base,
        nfunc,
        nnames,
        funcs,
        names,
        ords,
    ) = struct.unpack_from("<IIHHIIIIIII", data, export_off)
    if base != 1 or nfunc != nnames:
        raise SystemExit("unexpected export layout (base=%s nfunc=%s nnames=%s)" % (base, nfunc, nnames))

    fo, no, oo = rva2off(funcs), rva2off(names), rva2off(ords)
    eat = list(struct.unpack_from("<%dI" % nfunc, data, fo))
    name_rvas = list(struct.unpack_from("<%dI" % nnames, data, no))
    ord_idx = list(struct.unpack_from("<%dH" % nnames, data, oo))
    entries = []
    for i in range(nnames):
        off = rva2off(name_rvas[i])
        end = data.index(b"\0", off)
        entries.append([data[off:end].decode("ascii"), ord_idx[i]])
    dllname_off = rva2off(namerva)
    dllname = bytes(data[dllname_off : data.index(b"\0", dllname_off)])
    if min(name_rvas) < namerva:
        raise SystemExit("export names start before the DLL name")

    edata = sec_by_name(".edata")
    edata_raw_end_rva = edata["va"] + edata["rs"]
    text = sec_by_name(".text")
    text_raw_end_rva = text["va"] + text["rs"]

    code_rva = (text["va"] + text["vs"] + 15) & ~15
    placed = {}
    for name, code in adds:
        if code_rva + len(code) > text_raw_end_rva:
            raise SystemExit("no room in .text for %s" % name)
        off = text["rp"] + (code_rva - text["va"])
        if any(data[off : off + len(code)]):
            raise SystemExit(".text padding is not zero; refusing to overwrite code")
        data[off : off + len(code)] = code
        placed[name] = code_rva
        code_rva = (code_rva + len(code) + 15) & ~15

    existing = set(entry[0] for entry in entries)
    for name, _code in adds:
        if name in existing:
            raise SystemExit("already exported: " + name)
        existing.add(name)
        eat.append(placed[name])
        entries.append([name, len(eat) - 1])
    # Export names are sorted with strcmp on the ASCII bytes.
    entries.sort(key=lambda item: item[0].encode("ascii"))
    new_n = len(eat)

    hdr_size = 40
    new_funcs = exp_rva + hdr_size
    new_names = new_funcs + 4 * new_n
    new_ords = new_names + 4 * new_n
    new_strs = (new_ords + 2 * new_n + 3) & ~3
    new_namerva = new_strs
    strings = bytearray(dllname + b"\0")
    name_ptr = []
    for name, _ord in entries:
        name_ptr.append(new_strs + len(strings))
        strings += name.encode("ascii") + b"\0"
    total_end = new_strs + len(strings)
    if total_end > edata_raw_end_rva:
        raise SystemExit(
            "no room in .edata: end 0x%x limit 0x%x" % (total_end, edata_raw_end_rva)
        )

    out = bytearray(total_end - exp_rva)
    struct.pack_into(
        "<IIHHIIIIIII",
        out,
        0,
        flags,
        ts,
        maj,
        mino,
        new_namerva,
        base,
        new_n,
        new_n,
        new_funcs,
        new_names,
        new_ords,
    )
    struct.pack_into("<%dI" % new_n, out, new_funcs - exp_rva, *eat)
    struct.pack_into("<%dI" % new_n, out, new_names - exp_rva, *name_ptr)
    struct.pack_into("<%dH" % new_n, out, new_ords - exp_rva, *[entry[1] for entry in entries])
    out[new_strs - exp_rva : new_strs - exp_rva + len(strings)] = strings

    start = rva2off(exp_rva)
    section_end = edata["rp"] + edata["rs"]
    if start < edata["rp"] or start > section_end:
        raise SystemExit("export directory is outside .edata")
    # Clear only the remainder of .edata. Using the full raw size from the
    # export directory would run past the section when that directory does
    # not start at the section's raw offset.
    data[start:section_end] = b"\0" * (section_end - start)
    data[start : start + len(out)] = out
    struct.pack_into("<II", data, dd, exp_rva, total_end - exp_rva)
    new_vs_end = total_end - edata["va"]
    if new_vs_end > edata["vs"]:
        struct.pack_into("<I", data, edata["off"] + 8, new_vs_end)

    checksum_off = opt + 64
    struct.pack_into("<I", data, checksum_off, 0)
    struct.pack_into("<I", data, checksum_off, pe_checksum(bytes(data)))

    with open(dst, "wb") as handle:
        handle.write(data)
    for name, code in adds:
        print("added %s at RVA 0x%x: %s" % (name, placed[name], code.hex()))
    print("exports now", new_n, "export dir end rva", hex(total_end), "limit", hex(edata_raw_end_rva))


if __name__ == "__main__":
    main(sys.argv)
