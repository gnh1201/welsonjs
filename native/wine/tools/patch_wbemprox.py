#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
"""Patch a copy of Wine 12.0-rc3 x86_64 wbemprox.dll so native WMI scripting works.

The LTSC 2025 wbemdisp.dll (WMI scripting) needs two things Wine 12.0-rc3's
wbemprox.dll does not do:

1. IClientSecurity::CopyProxy returns WBEM_E_FAILED. Native wbemdisp calls
   CopyProxy while it connects and drops the connection when it fails, so
   every later call fails with 0x80041001. The patched CopyProxy returns the
   same proxy with one more reference, which is valid for an in-process object.
2. to_longlong does not accept VT_R8. JScript passes every number as VT_R8,
   so StdRegProv parameters such as hDefKey are rejected with 0x80041001.
   The patched jump table sends VT_R8 to a small conversion stub.

Wine loads its builtin wbemprox from the system Wine tree, so setup.sh
patches a private copy and wine-run.sh bind-mounts it over the system file,
the same way the patched ntdll.dll is used. The system file is not modified.

Every patch is located by its expected bytes and is refused when the bytes
do not match, so a different Wine build is not patched blindly.

Usage:
  patch_wbemprox.py <in.dll> <out.dll>
"""

import struct
import sys

IMAGE_SCN_MEM_EXECUTE = 0x20000000


class PE:
    def __init__(self, data):
        self.data = data
        pe = struct.unpack_from("<I", data, 0x3C)[0]
        if data[pe:pe + 4] != b"PE\0\0":
            raise SystemExit("not a PE file")
        nsec = struct.unpack_from("<H", data, pe + 6)[0]
        opt_size = struct.unpack_from("<H", data, pe + 20)[0]
        magic = struct.unpack_from("<H", data, pe + 24)[0]
        if magic != 0x20B:
            raise SystemExit("expected a 64-bit PE (PE32+)")
        self.sections = []
        off = pe + 24 + opt_size
        for _ in range(nsec):
            name = bytes(data[off:off + 8]).rstrip(b"\0")
            vsize, va, rsize, raw = struct.unpack_from("<IIII", data, off + 8)
            chars = struct.unpack_from("<I", data, off + 36)[0]
            self.sections.append((name, va, vsize, raw, rsize, chars))
            off += 40

    def off_to_rva(self, off):
        for _, va, vsize, raw, rsize, _ in self.sections:
            if raw <= off < raw + rsize:
                return va + (off - raw)
        raise SystemExit("file offset %#x is not in a section" % off)

    def rva_to_off(self, rva):
        for _, va, vsize, raw, rsize, _ in self.sections:
            if va <= rva < va + max(vsize, rsize):
                return raw + (rva - va)
        raise SystemExit("rva %#x is not in a section" % rva)

    def find_unique(self, pattern, what):
        hits = []
        start = 0
        while True:
            i = self.data.find(pattern, start)
            if i < 0:
                break
            hits.append(i)
            start = i + 1
        if len(hits) != 1:
            raise SystemExit("expected one match for %s, found %d" % (what, len(hits)))
        return hits[0]

    def code_cave(self, size):
        for _, va, vsize, raw, rsize, chars in self.sections:
            if not chars & IMAGE_SCN_MEM_EXECUTE:
                continue
            body = bytes(self.data[raw:raw + rsize])
            for fill in (b"\x90", b"\xcc"):
                run = fill * (size + 8)
                i = body.find(run)
                if i >= 0:
                    return raw + i
        raise SystemExit("no code cave of %d bytes" % size)


def patch_copy_proxy(pe):
    # client_security_CopyProxy in Wine 12.0-rc3:
    #   sub rsp,0x28
    #   test BYTE PTR [rip+disp32],1      ; debug channel
    #   jne  log
    #   mov  eax,0x80041001              ; WBEM_E_FAILED
    #   add  rsp,0x28
    #   ret
    head = bytes.fromhex("4883ec28")
    tail = bytes.fromhex("b8011004804883c428c3")
    hits = []
    start = 0
    while True:
        i = pe.data.find(tail, start)
        if i < 0:
            break
        start = i + 1
        start_off = i - 13
        if not (bytes(pe.data[start_off:start_off + 4]) == head and pe.data[start_off + 4] == 0xF6
                and pe.data[start_off + 5] == 0x05 and pe.data[start_off + 10] == 0x01
                and pe.data[start_off + 11] == 0x75):
            continue
        # Several stubs return WBEM_E_FAILED the same way. The debug path
        # loads the function name, which identifies CopyProxy.
        j = pe.data.find(b"\x4c\x8d\x05", i, i + 40)
        if j < 0:
            continue
        disp = struct.unpack_from("<i", pe.data, j + 3)[0]
        target = j + 7 + disp
        if bytes(pe.data[target:target + 26]) == b"client_security_CopyProxy\0":
            hits.append(start_off)
    if len(hits) != 1:
        raise SystemExit("expected one CopyProxy stub, found %d" % len(hits))
    at = hits[0]
    # HRESULT CopyProxy(this, pProxy, ppCopy): rcx, rdx, r8
    code = bytes.fromhex(
        "4883ec28"      # sub rsp,0x28
        "4889542430"    # mov [rsp+0x30],rdx
        "4c89442438"    # mov [rsp+0x38],r8
        "4d85c0"        # test r8,r8
        "7426"          # jz e_pointer
        "4885d2"        # test rdx,rdx
        "741a"          # jz e_invalidarg
        "488b02"        # mov rax,[rdx]
        "4889d1"        # mov rcx,rdx
        "ff5008"        # call [rax+8]      ; IUnknown::AddRef
        "488b542430"    # mov rdx,[rsp+0x30]
        "4c8b442438"    # mov r8,[rsp+0x38]
        "498910"        # mov [r8],rdx
        "31c0"          # xor eax,eax       ; S_OK
        "eb0c"          # jmp out
        "b857000780"    # e_invalidarg: mov eax,0x80070057
        "eb05"          # jmp out
        "b803400080"    # e_pointer: mov eax,0x80004003
        "4883c428"      # out: add rsp,0x28
        "c3"            # ret
    )
    # Stay inside this function: the next function starts 0x50 bytes later.
    if len(code) > 0x50:
        raise SystemExit("CopyProxy replacement is too large")
    pe.data[at:at + len(code)] = code
    return at


def patch_vt_r8(pe):
    # Locate to_longlong by its VT_I4 case:
    #   movsxd rax,DWORD PTR [r14+0x8]
    #   mov    [rsi],rax
    #   mov    DWORD PTR [r8],3         ; CIM_SINT32
    #   jmp    epilogue
    vt_i4 = bytes.fromhex("4963460848890641c70003000000")
    i4_off = pe.find_unique(vt_i4, "to_longlong VT_I4 case")
    jmp_off = i4_off + len(vt_i4)
    if pe.data[jmp_off] != 0xE9:
        raise SystemExit("unexpected code after the VT_I4 case")
    epilogue_off = jmp_off + 5 + struct.unpack_from("<i", pe.data, jmp_off + 1)[0]

    # The scalar jump table follows lea rcx,[rip+disp32]; movsxd rdx,[rcx+rdx*4].
    table_off = None
    for i in range(max(0, i4_off - 0x400), i4_off):
        # lea rcx,[rip+disp32]; movzwl ax,dx; movsxd rdx,[rcx+rdx*4]
        # This is the scalar VARIANT switch. The later switch, used for
        # VT_ARRAY elements, indexes with eax instead and must not be patched.
        if (pe.data[i:i + 3] == b"\x48\x8d\x0d"
                and pe.data[i + 7:i + 14] == b"\x0f\xb7\xd0\x48\x63\x14\x91"):
            disp = struct.unpack_from("<i", pe.data, i + 3)[0]
            table_rva = pe.off_to_rva(i + 7) + disp
            table_off = pe.rva_to_off(table_rva)
            break
    if table_off is None:
        raise SystemExit("could not find the to_longlong jump table")
    table_rva = pe.off_to_rva(table_off)
    vt_r8 = 5
    entry = table_off + vt_r8 * 4
    default_rva = (table_rva + struct.unpack_from("<i", pe.data, entry)[0]) & 0xFFFFFFFF
    vt_r4_rva = (table_rva + struct.unpack_from("<i", pe.data, table_off + 4 * 4)[0]) & 0xFFFFFFFF
    if default_rva != vt_r4_rva:
        raise SystemExit("VT_R8 is already handled by this wbemprox.dll")

    # The stub runs inside to_longlong after it saved the VARIANT in r14,
    # the LONGLONG output in rsi and the CIMTYPE output in rdi (the function
    # starts with mov rdi,r8, so [rdi] and the [r8] of the VT_I4 case are the
    # same address), and after
    # the jump table computation reused rcx and rdx. It jumps to the shared
    # epilogue, which returns S_OK.
    cave = pe.code_cave(24)
    cave_rva = pe.off_to_rva(cave)
    body = bytes.fromhex(
        "f2490f2c4608"  # cvttsd2si rax,QWORD PTR [r14+0x8]
        "488906"        # mov [rsi],rax
        "c70703000000"  # mov DWORD PTR [rdi],3   ; CIM_SINT32
    )
    jmp_from = cave_rva + len(body) + 5
    epilogue_rva = pe.off_to_rva(epilogue_off)
    code = body + b"\xe9" + struct.pack("<i", epilogue_rva - jmp_from)
    pe.data[cave:cave + len(code)] = code
    struct.pack_into("<i", pe.data, entry, cave_rva - table_rva)
    return cave


def main():
    if len(sys.argv) != 3:
        raise SystemExit("usage: patch_wbemprox.py <in.dll> <out.dll>")
    pe = PE(bytearray(open(sys.argv[1], "rb").read()))
    a = patch_copy_proxy(pe)
    b = patch_vt_r8(pe)
    with open(sys.argv[2], "wb") as handle:
        handle.write(pe.data)
    print("patched CopyProxy at file offset %#x, VT_R8 stub at %#x" % (a, b))


if __name__ == "__main__":
    main()
