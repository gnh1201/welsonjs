#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
"""Export QueryProtectedPolicy from a private copy of Wine 12.0-rc3 x86_64 kernel32.dll.

When native mshtml.dll is hosted inside Wine's builtin ieframe.dll (used by
welsonjs-hta-mshtml.exe), mshtml.dll calls
api-ms-win-core-processthreads-l1-1-2.dll!QueryProtectedPolicy, which Wine
resolves to kernel32.dll. Wine 12.0-rc3 does not export QueryProtectedPolicy.

This script appends a .wlsn section containing the stub and a rebuilt export
directory that preserves all existing exports and forwarder strings.
"""

import struct
import sys

# BOOL WINAPI QueryProtectedPolicy(LPCGUID PolicyGuid, PULONG_PTR PolicyValue)
#   test rdx, rdx; jz +7; mov qword ptr [rdx], 0; xor eax, eax; ret
DEFAULT_EXPORTS = (
    ("QueryProtectedPolicy", "4885d2740748c7020000000031c0c3"),
)


def align(value, alignment):
    return (value + alignment - 1) & ~(alignment - 1)


def pe_checksum(data):
    checksum = 0
    blob = data if len(data) % 2 == 0 else data + b"\0"
    for i in range(0, len(blob), 2):
        checksum += blob[i] | (blob[i + 1] << 8)
        checksum = (checksum & 0xFFFF) + (checksum >> 16)
    checksum = (checksum & 0xFFFF) + (checksum >> 16)
    checksum += len(data)
    return checksum & 0xFFFFFFFF


def add_exports(src, dst, adds=None):
    if adds is None:
        adds = [(name, bytes.fromhex(code)) for name, code in DEFAULT_EXPORTS]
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

    sec_align, file_align = struct.unpack_from("<II", data, opt + 32)
    size_of_headers = struct.unpack_from("<I", data, opt + 60)[0]
    sec_tbl = opt + optsz
    if sec_tbl + 40 * (numsec + 1) > size_of_headers:
        raise SystemExit("no room in PE header for a new section")

    secs = []
    for i in range(numsec):
        off = sec_tbl + 40 * i
        name = data[off : off + 8].rstrip(b"\0").decode("ascii", errors="replace")
        vs, va, rs, rp = struct.unpack_from("<IIII", data, off + 8)
        secs.append(dict(name=name, va=va, vs=vs, rp=rp, rs=rs, off=off))

    def rva2off(rva):
        for sec in secs:
            if sec["va"] <= rva < sec["va"] + max(sec["vs"], sec["rs"]) and sec["rs"]:
                return sec["rp"] + (rva - sec["va"])
        raise SystemExit("bad RVA 0x%x" % rva)

    def read_cstr(rva):
        off = rva2off(rva)
        end = data.index(b"\0", off)
        return bytes(data[off:end])

    exp_rva, exp_sz = struct.unpack_from("<II", data, opt + 112)
    if not exp_rva:
        raise SystemExit("%s has no export directory" % src)
    eo = rva2off(exp_rva)
    (
        flags,
        ts,
        maj,
        mino,
        namerva,
        base,
        nfunc,
        nnames,
        af,
        an,
        ao,
    ) = struct.unpack_from("<IIHHIIIIIII", data, eo)

    dll_name = read_cstr(namerva)
    eat = []
    for i in range(nfunc):
        rva = struct.unpack_from("<I", data, rva2off(af) + 4 * i)[0]
        if rva and exp_rva <= rva < exp_rva + exp_sz:
            eat.append(("fwd", read_cstr(rva)))
        else:
            eat.append(("rva", rva))

    name_entries = []
    for i in range(nnames):
        nrva = struct.unpack_from("<I", data, rva2off(an) + 4 * i)[0]
        ord_idx = struct.unpack_from("<H", data, rva2off(ao) + 2 * i)[0]
        name_entries.append((read_cstr(nrva), ord_idx))

    new_va = max(align(s["va"] + max(s["vs"], s["rs"]), sec_align) for s in secs)
    new_rp = align(len(data), file_align)
    if len(data) < new_rp:
        data.extend(b"\0" * (new_rp - len(data)))

    sec_buf = bytearray()
    existing_names = {n for n, _ in name_entries}
    for name, code in adds:
        name_b = name.encode("ascii")
        if name_b in existing_names:
            raise SystemExit("already exported: %s" % name)
        while len(sec_buf) % 16:
            sec_buf.append(0)
        code_rva = new_va + len(sec_buf)
        sec_buf.extend(code)
        eat.append(("rva", code_rva))
        name_entries.append((name_b, len(eat) - 1))

    name_entries.sort(key=lambda item: item[0])

    while len(sec_buf) % 16:
        sec_buf.append(0)
    new_exp_rva = new_va + len(sec_buf)

    new_nfunc = len(eat)
    new_nnames = len(name_entries)
    hdr_sz = 40
    af_off = hdr_sz
    an_off = af_off + 4 * new_nfunc
    ao_off = an_off + 4 * new_nnames
    str_off = align(ao_off + 2 * new_nnames, 4)

    str_buf = bytearray()

    def add_str(blob):
        rva = new_exp_rva + str_off + len(str_buf)
        str_buf.extend(blob + b"\0")
        return rva

    new_name_rva = add_str(dll_name)
    eat_rvas = []
    for kind, val in eat:
        eat_rvas.append(add_str(val) if kind == "fwd" else val)
    name_rvas = [add_str(n) for n, _ in name_entries]

    exp_buf = bytearray(str_off + len(str_buf))
    struct.pack_into(
        "<IIHHIIIIIII",
        exp_buf,
        0,
        flags,
        ts,
        maj,
        mino,
        new_name_rva,
        base,
        new_nfunc,
        new_nnames,
        new_exp_rva + af_off,
        new_exp_rva + an_off,
        new_exp_rva + ao_off,
    )
    for i, rva in enumerate(eat_rvas):
        struct.pack_into("<I", exp_buf, af_off + 4 * i, rva)
    for i, rva in enumerate(name_rvas):
        struct.pack_into("<I", exp_buf, an_off + 4 * i, rva)
    for i, (_, ord_idx) in enumerate(name_entries):
        struct.pack_into("<H", exp_buf, ao_off + 2 * i, ord_idx)
    exp_buf[str_off:] = str_buf
    sec_buf.extend(exp_buf)

    vs = len(sec_buf)
    rs = align(vs, file_align)
    sec_buf.extend(b"\0" * (rs - vs))
    data.extend(sec_buf)

    # IMAGE_SCN_CNT_CODE | IMAGE_SCN_CNT_INITIALIZED_DATA | MEM_EXECUTE | MEM_READ
    hdr = bytearray(40)
    hdr[0:5] = b".wlsn"
    struct.pack_into("<IIII", hdr, 8, vs, new_va, rs, new_rp)
    struct.pack_into("<I", hdr, 36, 0x60000060)
    data[sec_tbl + 40 * numsec : sec_tbl + 40 * (numsec + 1)] = hdr

    struct.pack_into("<H", data, pe + 6, numsec + 1)
    struct.pack_into("<I", data, opt + 56, align(new_va + vs, sec_align))
    struct.pack_into("<II", data, opt + 112, new_exp_rva, len(exp_buf))
    struct.pack_into("<I", data, opt + 64, 0)
    struct.pack_into("<I", data, opt + 64, pe_checksum(data))

    with open(dst, "wb") as handle:
        handle.write(data)
    return len(eat)


def main(argv):
    if len(argv) != 3:
        raise SystemExit("usage: patch_kernel32.py <in.dll> <out.dll>")
    add_exports(argv[1], argv[2])


if __name__ == "__main__":
    main(sys.argv)
