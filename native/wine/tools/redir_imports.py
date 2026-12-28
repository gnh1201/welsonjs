#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
"""Rewrite imported DLL names in a PE32+ copy.

Native urlmon.dll from Windows Server LTSC 2025 imports two API sets that
Wine 10.0 does not provide:

  api-ms-win-shell-namespace-l1-1-0.dll      SHParseDisplayName
  api-ms-win-core-commandlinetoargv-l1-1-0.dll  CommandLineToArgvW

Both functions are already exported by Wine's shell32.dll. Redirecting those
two import names to shell32.dll lets native urlmon.dll load, which native
mshtml.dll needs (ordinal 520 is missing from Wine's builtin urlmon.dll).
The replacement name must be no longer than the original name, because the
new name is written over the old string in place.

Usage:
  redir_imports.py <in.dll> <out.dll> old=new [old=new ...]

With no old=new arguments the two urlmon.dll redirects above are applied.
"""

import struct
import sys

DEFAULT_REDIRECTS = (
    ("api-ms-win-shell-namespace-l1-1-0.dll", "shell32.dll"),
    ("api-ms-win-core-commandlinetoargv-l1-1-0.dll", "shell32.dll"),
)


def parse_mapping(args):
    if not args:
        pairs = DEFAULT_REDIRECTS
    else:
        pairs = []
        for arg in args:
            if "=" not in arg:
                raise SystemExit("expected old=new, got %r" % arg)
            old, new = arg.split("=", 1)
            pairs.append((old, new))
    mapping = {}
    for old, new in pairs:
        if len(new) > len(old):
            raise SystemExit("replacement %r is longer than %r" % (new, old))
        mapping[old.lower()] = new
    return mapping


def main(argv):
    if len(argv) < 3:
        raise SystemExit(__doc__)
    src, dst = argv[1], argv[2]
    mapping = parse_mapping(argv[3:])
    with open(src, "rb") as handle:
        data = bytearray(handle.read())
    if data[:2] != b"MZ":
        raise SystemExit("%s is not a PE file" % src)

    pe = struct.unpack_from("<I", data, 0x3C)[0]
    numsec = struct.unpack_from("<H", data, pe + 6)[0]
    optsz = struct.unpack_from("<H", data, pe + 20)[0]
    magic = struct.unpack_from("<H", data, pe + 24)[0]
    if magic != 0x20B:
        raise SystemExit("%s is not a PE32+ image" % src)
    so = pe + 24 + optsz
    secs = []
    for i in range(numsec):
        vs, va, rs, rp = struct.unpack_from("<IIII", data, so + 40 * i + 8)
        secs.append((va, vs, rs, rp))

    def rva_to_off(rva):
        for va, vs, rs, rp in secs:
            if va <= rva < va + max(vs, rs) and rs:
                return rp + (rva - va)
        raise SystemExit("bad RVA 0x%x" % rva)

    def cstr(off):
        return data[off : data.index(b"\0", off)].decode("ascii")

    def rewrite(name_off, kind):
        name = cstr(name_off)
        new = mapping.get(name.lower())
        if new is None:
            return
        data[name_off : name_off + len(name) + 1] = new.encode("ascii") + bytes(
            len(name) + 1 - len(new)
        )
        done.append((kind, name, new))

    dd = pe + 24 + 112
    done = []

    imp_rva = struct.unpack_from("<I", data, dd + 8)[0]
    if imp_rva:
        off = rva_to_off(imp_rva)
        while True:
            ilt, _ts, _fc, name_rva, iat = struct.unpack_from("<IIIII", data, off)
            if not any((ilt, name_rva, iat)):
                break
            rewrite(rva_to_off(name_rva), "import")
            off += 20

    dimp_rva = struct.unpack_from("<I", data, dd + 8 * 13)[0]
    if dimp_rva:
        off = rva_to_off(dimp_rva)
        while True:
            attrs, name_rva = struct.unpack_from("<II", data, off)
            if not name_rva:
                break
            # Bit 0 clear means a legacy descriptor whose name is a VA, not an RVA.
            if (attrs & 1) == 0:
                raise SystemExit("delay-import descriptor is not RVA-based; refusing to rewrite it")
            rewrite(rva_to_off(name_rva), "delay")
            off += 32

    if not done:
        raise SystemExit("none of the requested import names were found in %s" % src)

    with open(dst, "wb") as handle:
        handle.write(data)
    for item in done:
        print("%s %s -> %s" % item)


if __name__ == "__main__":
    main(sys.argv)
