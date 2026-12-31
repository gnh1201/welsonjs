#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
"""Embed a .mui file's .rsrc section into its companion PE32+ DLL.

Windows Server LTSC 2025 ships mshtml.dll as a language-neutral binary.
Its RT_STRING resources live in en-US\\mshtml.dll.mui. Wine 10.0's
LdrLoadAlternateResourceModule is a stub and does not load that .mui file,
so LoadStringW returns 0 and CMediaElement initialization fails with
0x8000ffff when modernizr calls createElement("video") or ("audio").

Embedding the MUI .rsrc section into the DLL makes LoadStringW find those
strings without a MUI loader. That is the verified fix. A Wine source patch
that only changes the stub's return value would still leave the strings
unloaded, and a real MUI loader is a much larger change than this step
(language fallback, search paths, activation context). See README.md.

Usage: embed_mui.py <in.dll> <in.dll.mui> <out.dll>
"""

import struct
import sys


def align_up(value, alignment):
    return (value + alignment - 1) & ~(alignment - 1)


def relocate_rsrc(buf, rsrc_base_off, delta, dir_off=0, visited=None):
    if visited is None:
        visited = set()
    if dir_off in visited:
        return
    visited.add(dir_off)
    off = rsrc_base_off + dir_off
    named, ids = struct.unpack_from("<HH", buf, off + 12)
    for i in range(named + ids):
        _name, val = struct.unpack_from("<II", buf, off + 16 + i * 8)
        if val & 0x80000000:
            relocate_rsrc(buf, rsrc_base_off, delta, val & 0x7FFFFFFF, visited)
        else:
            # IMAGE_RESOURCE_DATA_ENTRY: OffsetToData (RVA), Size, CodePage, Reserved
            entry = rsrc_base_off + val
            rva = struct.unpack_from("<I", buf, entry)[0]
            struct.pack_into("<I", buf, entry, rva + delta)


def find_rsrc(blob):
    pe = struct.unpack_from("<I", blob, 0x3C)[0]
    magic = struct.unpack_from("<H", blob, pe + 24)[0]
    nsec = struct.unpack_from("<H", blob, pe + 6)[0]
    optsz = struct.unpack_from("<H", blob, pe + 20)[0]
    dd = pe + 24 + (112 if magic == 0x20B else 96)
    rsrc_rva, rsrc_sz = struct.unpack_from("<II", blob, dd + 16)
    sec = pe + 24 + optsz
    for i in range(nsec):
        off = sec + i * 40
        vs, va, rs, rp = struct.unpack_from("<IIII", blob, off + 8)
        if va <= rsrc_rva < va + max(vs, rs):
            return magic, rsrc_rva, rsrc_sz, va, vs, rp, rs
    raise SystemExit("no .rsrc section")


def main(argv):
    if len(argv) != 4:
        raise SystemExit("usage: embed_mui.py <in.dll> <in.dll.mui> <out.dll>")
    dll_path, mui_path, out_path = argv[1], argv[2], argv[3]
    with open(dll_path, "rb") as handle:
        dll = bytearray(handle.read())
    with open(mui_path, "rb") as handle:
        mui = handle.read()
    if dll[:2] != b"MZ" or mui[:2] != b"MZ":
        raise SystemExit("both inputs must be PE files")

    _magic, m_rsrc_rva, m_rsrc_sz, m_va, m_vs, m_rp, m_rs = find_rsrc(mui)
    if m_rsrc_rva != m_va:
        raise SystemExit("expected the MUI .rsrc section to start at the section VA")
    rsrc_bytes = bytearray(mui[m_rp : m_rp + min(m_rs, max(m_vs, m_rsrc_sz))])

    pe = struct.unpack_from("<I", dll, 0x3C)[0]
    magic = struct.unpack_from("<H", dll, pe + 24)[0]
    if magic != 0x20B:
        raise SystemExit("expected a PE32+ DLL")
    nsec = struct.unpack_from("<H", dll, pe + 6)[0]
    optsz = struct.unpack_from("<H", dll, pe + 20)[0]
    sec_align, file_align = struct.unpack_from("<II", dll, pe + 24 + 32)
    size_of_img = struct.unpack_from("<I", dll, pe + 24 + 56)[0]
    dd = pe + 24 + 112
    sec_off = pe + 24 + optsz
    hdr_end = sec_off + nsec * 40
    # The first section in the table is not always the first section on disk,
    # and a section with no raw data has PointerToRawData 0. The header gap
    # ends at the earliest non-zero raw offset.
    raw_offsets = [
        struct.unpack_from("<I", dll, sec_off + i * 40 + 20)[0] for i in range(nsec)
    ]
    first_rp = min((offset for offset in raw_offsets if offset > 0), default=0)
    if hdr_end + 40 > first_rp:
        raise SystemExit("no space for a new section header")

    # Rename the existing .rsrc so the new section can keep the .rsrc name.
    for i in range(nsec):
        off = sec_off + i * 40
        if dll[off : off + 8].rstrip(b"\0") == b".rsrc":
            dll[off : off + 8] = b".rsrc0\0\0"

    new_va = align_up(size_of_img, sec_align)
    new_rp = align_up(len(dll), file_align)
    if len(dll) < new_rp:
        dll.extend(b"\0" * (new_rp - len(dll)))

    # The copied payload is up to max(VirtualSize, directory size) bytes.
    # VirtualSize must cover all of it, or the tail is outside the mapped section.
    new_vs = max(m_rsrc_sz, len(rsrc_bytes))
    new_rs = align_up(len(rsrc_bytes), file_align)
    if len(rsrc_bytes) < new_rs:
        rsrc_bytes.extend(b"\0" * (new_rs - len(rsrc_bytes)))

    relocate_rsrc(rsrc_bytes, 0, new_va - m_va)
    dll.extend(rsrc_bytes)

    new_sh = struct.pack(
        "<8sIIIIIIHHI",
        b".rsrc\0\0\0",
        new_vs,
        new_va,
        new_rs,
        new_rp,
        0,
        0,
        0,
        0,
        0x40000040,
    )
    dll[hdr_end : hdr_end + 40] = new_sh

    struct.pack_into("<H", dll, pe + 6, nsec + 1)
    struct.pack_into("<I", dll, pe + 24 + 56, align_up(new_va + new_vs, sec_align))
    struct.pack_into("<I", dll, pe + 24 + 64, 0)  # CheckSum
    struct.pack_into("<II", dll, dd + 16, new_va, m_rsrc_sz)  # Resource
    struct.pack_into("<II", dll, dd + 32, 0, 0)  # Security directory is no longer valid

    with open(out_path, "wb") as handle:
        handle.write(dll)
    print(
        "wrote %s: new .rsrc at va=%s rp=%s vs=%s rs=%s"
        % (out_path, hex(new_va), hex(new_rp), hex(new_vs), hex(new_rs))
    )


if __name__ == "__main__":
    main(sys.argv)
