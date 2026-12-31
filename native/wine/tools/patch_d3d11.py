#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
"""Patch d3d11_device_SetExceptionMode in Wine 12.0-rc3 x86_64 d3d11.dll to return S_OK.

Native Windows Server LTSC 2025 mshtml.dll creates a D3D11 device and calls
ID3D11Device::SetExceptionMode(0), propagating its HRESULT directly. Wine 12.0-rc3's
stub returns E_NOTIMPL (0x80004001), which causes mshtml.dll to discard the
D3D11 device, fall back to a missing WARP adapter, and spin at 100% CPU without
painting the window.
"""

import struct
import sys

SYMBOL_STRING = b"d3d11_device_SetExceptionMode\0"
# mov eax, 0x80004001 (E_NOTIMPL) -> mov eax, 0 (S_OK)
MOV_E_NOTIMPL = b"\xb8\x01\x40\x00\x80"
MOV_S_OK = b"\xb8\x00\x00\x00\x00"


def pe_checksum(data):
    checksum = 0
    blob = data if len(data) % 2 == 0 else data + b"\0"
    for i in range(0, len(blob), 2):
        checksum += blob[i] | (blob[i + 1] << 8)
        checksum = (checksum & 0xFFFF) + (checksum >> 16)
    checksum = (checksum & 0xFFFF) + (checksum >> 16)
    checksum += len(data)
    return checksum & 0xFFFFFFFF


def patch_d3d11(src, dst):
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
        secs.append(dict(name=name, va=va, vs=vs, rp=rp, rs=rs))

    str_off = data.find(SYMBOL_STRING)
    if str_off == -1:
        raise SystemExit("could not find %r in %s" % (SYMBOL_STRING, src))

    str_rva = None
    for sec in secs:
        if sec["rp"] <= str_off < sec["rp"] + sec["rs"]:
            str_rva = sec["va"] + (str_off - sec["rp"])
            break
    if str_rva is None:
        raise SystemExit("string offset 0x%x is outside PE sections" % str_off)

    text = next((s for s in secs if s["name"] == ".text"), None)
    if text is None:
        raise SystemExit("%s has no .text section" % src)

    hits = []
    t_start = text["rp"]
    t_end = t_start + min(text["vs"], text["rs"])
    for i in range(t_start, t_end - 7):
        # REX.W/WR lea reg, [rip + disp32]
        if data[i] in (0x48, 0x4C) and data[i + 1] == 0x8D and (data[i + 2] & 0xC7) == 0x05:
            disp = struct.unpack_from("<i", data, i + 3)[0]
            cur_rva = text["va"] + (i - t_start)
            if cur_rva + 7 + disp == str_rva:
                hits.append(i)

    if len(hits) != 1:
        raise SystemExit("expected 1 reference to d3d11_device_SetExceptionMode, found %d" % len(hits))

    ref_off = hits[0]
    win_start = max(t_start, ref_off - 0x40)
    win_end = min(t_end, ref_off + 0x60)
    patched = 0
    cursor = win_start
    while True:
        pos = data.find(MOV_E_NOTIMPL, cursor, win_end)
        if pos == -1:
            break
        data[pos : pos + 5] = MOV_S_OK
        patched += 1
        cursor = pos + 5

    if patched < 1:
        raise SystemExit("no E_NOTIMPL return found near d3d11_device_SetExceptionMode")

    struct.pack_into("<I", data, opt + 64, 0)
    struct.pack_into("<I", data, opt + 64, pe_checksum(data))
    with open(dst, "wb") as handle:
        handle.write(data)
    return patched


def main(argv):
    if len(argv) != 3:
        raise SystemExit("usage: patch_d3d11.py <in.dll> <out.dll>")
    patch_d3d11(argv[1], argv[2])


if __name__ == "__main__":
    main(sys.argv)
