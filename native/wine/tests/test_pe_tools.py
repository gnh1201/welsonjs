#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
"""Unit checks for the PE helpers. These tests do not use Microsoft binaries."""

import ctypes
import importlib.util
import io
import os
import platform
import struct
import sys
import tarfile
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def load(name):
    path = os.path.join(ROOT, "tools", name + ".py")
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


patch_ntdll = load("patch_ntdll")
embed_mui = load("embed_mui")
redir_imports = load("redir_imports")
extract_image = load("extract_image")
reg_utf16 = load("reg_utf16")
patch_kernelbase = load("patch_kernelbase")
patch_kernel32 = load("patch_kernel32")
patch_d3d11 = load("patch_d3d11")


WINDOWS_X64 = sys.platform == "win32" and platform.machine() == "AMD64"


def native_function(code):
    """Place x86_64 code in executable memory (Windows only)."""
    kernel32 = ctypes.WinDLL("kernel32")
    kernel32.VirtualAlloc.restype = ctypes.c_void_p
    kernel32.VirtualAlloc.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_uint32, ctypes.c_uint32]
    address = kernel32.VirtualAlloc(None, len(code), 0x3000, 0x40)
    ctypes.memmove(address, code, len(code))
    return ctypes.WINFUNCTYPE(ctypes.c_long, *[ctypes.c_void_p] * 4)(address)


def section_header(name, vs, va, rs, rp):
    header = bytearray(40)
    header[0 : len(name)] = name.encode("ascii")
    struct.pack_into("<IIII", header, 8, vs, va, rs, rp)
    return header


def pe32plus(sections, data_dirs):
    """Build a minimal PE32+ image. sections is a list of (name, vs, va, raw)."""
    dos = bytearray(0x80)
    dos[0:2] = b"MZ"
    struct.pack_into("<I", dos, 0x3C, 0x80)

    opt = bytearray(0xF0)
    struct.pack_into("<H", opt, 0, 0x20B)
    struct.pack_into("<I", opt, 32, 0x1000)
    struct.pack_into("<I", opt, 36, 0x200)
    struct.pack_into("<I", opt, 56, 0x4000)
    struct.pack_into("<I", opt, 108, 16)
    for index, (rva, size) in data_dirs.items():
        struct.pack_into("<II", opt, 112 + index * 8, rva, size)

    coff = bytearray(20)
    struct.pack_into("<H", coff, 0, 0x8664)
    struct.pack_into("<H", coff, 2, len(sections))
    struct.pack_into("<H", coff, 16, 0xF0)

    header_len = 0x80 + 4 + 20 + 0xF0 + 40 * len(sections)
    raw_cursor = (header_len + 0x1FF) & ~0x1FF
    headers = bytearray(dos + b"PE\0\0" + coff + opt)
    raws = []
    for name, vs, va, raw in sections:
        headers += section_header(name, vs, va, len(raw), raw_cursor)
        raws.append((raw_cursor, raw))
        raw_cursor = (raw_cursor + len(raw) + 0x1FF) & ~0x1FF
    headers.extend(b"\0" * (raws[0][0] - len(headers)))
    blob = bytearray(headers)
    for cursor, raw in raws:
        if len(blob) < cursor:
            blob.extend(b"\0" * (cursor - len(blob)))
        blob.extend(raw)
    return blob


def ntdll_like():
    text = bytearray(0x200)
    edata = bytearray(0x800)
    dll = b"ntdll.dll\0"
    foo = b"Foo\0"
    strings_off = 52
    edata[strings_off : strings_off + len(dll)] = dll
    name_off = strings_off + len(dll)
    edata[name_off : name_off + len(foo)] = foo
    namerva = 0x2000 + strings_off
    struct.pack_into(
        "<IIHHIIIIIII",
        edata,
        0,
        0,
        0,
        0,
        0,
        namerva,
        1,
        1,
        1,
        0x2000 + 40,
        0x2000 + 44,
        0x2000 + 48,
    )
    struct.pack_into("<I", edata, 40, 0x1000)
    struct.pack_into("<I", edata, 44, 0x2000 + name_off)
    struct.pack_into("<H", edata, 48, 0)
    return pe32plus(
        [(".text", 0x20, 0x1000, text), (".edata", 0x100, 0x2000, edata)],
        {0: (0x2000, 0x80)},
    )


def mui_like():
    # Empty resource directory: 16-byte header, no entries.
    rsrc = bytearray(0x200)
    return pe32plus(
        [(".rsrc", 16, 0x1000, rsrc)],
        {2: (0x1000, 16)},
    )


def dll_for_mui():
    text = bytearray(0x200)
    return pe32plus([(".text", 0x20, 0x1000, text)], {})


def urlmon_like():
    raw = bytearray(0x400)
    # Import descriptor at the start of the section, VA 0x1000.
    name = b"api-ms-win-shell-namespace-l1-1-0.dll\0"
    name_rva = 0x1000 + 40
    struct.pack_into("<IIIII", raw, 0, 0, 0, 0, name_rva, 0)
    raw[40 : 40 + len(name)] = name
    return pe32plus([(".rdata", 0x200, 0x1000, raw)], {1: (0x1000, 40)})


class PeToolTests(unittest.TestCase):
    def test_default_stub_immediates(self):
        expected = {
            "RtlGetSuiteMask": 0x110,
            "NtQuerySecurityAttributesToken": 0xC0000002,
            "RtlQueryPackageClaims": 0xC0000225,
            "RtlQueryFeatureConfiguration": 0,
            "RtlRegisterFeatureConfigurationChangeNotification": 0,
            "RtlIsMultiSessionSku": 0,
            "NtQueryWnfStateData": 0xC0000225,
            "NtUpdateWnfStateData": 0xC0000225,
        }
        self.assertEqual(len(patch_ntdll.DEFAULT_EXPORTS), len(expected))
        for name, hexbytes in patch_ntdll.DEFAULT_EXPORTS:
            code = bytes.fromhex(hexbytes)
            if expected[name] == 0:
                self.assertEqual(code[:2], b"\x31\xc0")
                self.assertEqual(code[-1], 0xC3)
            else:
                self.assertEqual(code[0], 0xB8)
                self.assertEqual(code[5], 0xC3)
                self.assertEqual(struct.unpack_from("<I", code, 1)[0], expected[name])

    def test_patch_ntdll_adds_exports(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = os.path.join(tmp, "ntdll.dll")
            dst = os.path.join(tmp, "ntdll.patched.dll")
            blob = bytearray(ntdll_like())
            pe_off = struct.unpack_from("<I", blob, 0x3C)[0]
            struct.pack_into("<I", blob, pe_off + 24 + 60, 0x400)
            with open(src, "wb") as handle:
                handle.write(blob)
            patch_ntdll.main(["patch_ntdll.py", src, dst])
            with open(dst, "rb") as handle:
                data = handle.read()
            self.assertIn(b"RtlGetSuiteMask\0", data)
            self.assertIn(b"NtQuerySecurityAttributesToken\0", data)
            self.assertIn(b"RtlQueryPackageClaims\0", data)
            self.assertIn(bytes.fromhex("b810010000c3"), data)
            self.assertIn(bytes.fromhex("b8020000c0c3"), data)
            self.assertIn(bytes.fromhex("b8250200c0c3"), data)
            # The original export is still present.
            self.assertIn(b"Foo\0", data)

    def test_patch_ntdll_rejects_duplicate_names(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = os.path.join(tmp, "ntdll.dll")
            with open(src, "wb") as handle:
                handle.write(ntdll_like())
            with self.assertRaisesRegex(SystemExit, "already exported: Bar"):
                patch_ntdll.main(["patch_ntdll.py", src, src + ".out", "Bar=90c3", "Bar=90c3"])

    @unittest.skipUnless(WINDOWS_X64, "runs x86_64 code with the Windows calling convention")
    def test_feature_stubs_zero_their_outputs(self):
        stubs = dict(patch_ntdll.DEFAULT_EXPORTS)
        query = native_function(bytes.fromhex(stubs["RtlQueryFeatureConfiguration"]))
        stamp = (ctypes.c_ubyte * 16)(*[0xAA] * 16)
        config = (ctypes.c_ubyte * 16)(*[0xAA] * 16)
        self.assertEqual(query(1, 1, stamp, config), 0)
        self.assertEqual(bytes(stamp), b"\0" * 8 + b"\xaa" * 8)
        self.assertEqual(bytes(config), b"\0" * 12 + b"\xaa" * 4)
        self.assertEqual(query(1, 1, None, None), 0)
        register = native_function(bytes.fromhex(stubs["RtlRegisterFeatureConfigurationChangeNotification"]))
        registration = (ctypes.c_ubyte * 16)(*[0xAA] * 16)
        self.assertEqual(register(None, None, None, registration), 0)
        self.assertEqual(bytes(registration), b"\0" * 8 + b"\xaa" * 8)
        self.assertEqual(register(None, None, None, None), 0)

    @unittest.skipUnless(WINDOWS_X64, "runs x86_64 code with the Windows calling convention")
    def test_path_create_from_url_wrapper_keeps_encoded_delimiters(self):
        cases = (
            # url, path the original function returns, expected path
            ("file:///C:/a.woff", "C:\\a.woff", "C:\\a.woff"),
            ("file:///C:/a.woff?v=3#x", "C:\\a.woff?v=3#x", "C:\\a.woff"),
            ("file:///C:/a.svg#x", "C:\\a.svg#x", "C:\\a.svg"),
            ("file:///C:/a%231.woff", "C:\\a#1.woff", "C:\\a#1.woff"),
            ("file:///C:/a%3f1.woff", "C:\\a?1.woff", "C:\\a?1.woff"),
            ("file:///C:/a%231%3F2%20.woff?v=%23", "C:\\a#1?2 .woff?v=#", "C:\\a#1?2 .woff"),
            ("file:///C:/a%2", "C:\\a%2", "C:\\a%2"),
        )
        prototype = ctypes.WINFUNCTYPE(
            ctypes.c_long, ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32), ctypes.c_uint32
        )
        for url, decoded, expected in cases:
            for result in (0, -2147024809):
                @prototype
                def original(_url, path, length, _flags):
                    if result == 0:
                        ctypes.memmove(path, ctypes.create_unicode_buffer(decoded), 2 * len(decoded) + 2)
                        length[0] = len(decoded)
                    return result

                # The wrapper calls the code after it: mov rax, original; jmp rax.
                target = ctypes.cast(original, ctypes.c_void_p).value
                wrapper = native_function(
                    patch_kernelbase.PCFU_WRAPPER + b"\x48\xb8" + struct.pack("<Q", target) + b"\xff\xe0"
                )
                path = ctypes.create_unicode_buffer("untouched", 260)
                length = ctypes.c_uint32(260)
                got = wrapper(ctypes.c_wchar_p(url), path, ctypes.byref(length), 0)
                self.assertEqual(got, result)
                self.assertEqual(path.value, expected if result == 0 else "untouched")
                self.assertEqual(length.value, len(expected) if result == 0 else 260)

    def test_embed_mui_adds_resource_section(self):
        with tempfile.TemporaryDirectory() as tmp:
            dll = os.path.join(tmp, "mshtml.dll")
            mui = os.path.join(tmp, "mshtml.dll.mui")
            out = os.path.join(tmp, "mshtml.out.dll")
            with open(dll, "wb") as handle:
                handle.write(dll_for_mui())
            with open(mui, "wb") as handle:
                handle.write(mui_like())
            embed_mui.main(["embed_mui.py", dll, mui, out])
            with open(out, "rb") as handle:
                data = handle.read()
            pe = struct.unpack_from("<I", data, 0x3C)[0]
            nsec = struct.unpack_from("<H", data, pe + 6)[0]
            self.assertEqual(nsec, 2)
            dd = pe + 24 + 112
            rsrc_rva, rsrc_sz = struct.unpack_from("<II", data, dd + 16)
            self.assertEqual(rsrc_sz, 16)
            self.assertNotEqual(rsrc_rva, 0)
            self.assertIn(b".rsrc\0", data)

    def test_embed_mui_uses_earliest_nonzero_raw_offset(self):
        with tempfile.TemporaryDirectory() as tmp:
            dll = os.path.join(tmp, "mshtml.dll")
            mui = os.path.join(tmp, "mshtml.dll.mui")
            out = os.path.join(tmp, "mshtml.out.dll")
            blob = bytearray(
                pe32plus(
                    [
                        (".bss", 0x20, 0x1000, bytearray()),
                        (".text", 0x20, 0x2000, bytearray(0x200)),
                    ],
                    {},
                )
            )
            pe = struct.unpack_from("<I", blob, 0x3C)[0]
            optsz = struct.unpack_from("<H", blob, pe + 20)[0]
            sec_off = pe + 24 + optsz
            # First section has no raw data. The old check treated that as
            # "no room for a section header".
            struct.pack_into("<I", blob, sec_off + 20, 0)
            with open(dll, "wb") as handle:
                handle.write(blob)
            with open(mui, "wb") as handle:
                handle.write(mui_like())
            embed_mui.main(["embed_mui.py", dll, mui, out])
            with open(out, "rb") as handle:
                data = handle.read()
            pe = struct.unpack_from("<I", data, 0x3C)[0]
            self.assertEqual(struct.unpack_from("<H", data, pe + 6)[0], 3)

    def test_embed_mui_relocates_resource_data_addresses(self):
        # Root directory -> type directory -> data entry -> payload "HELLO!".
        m_va = 0x1000
        rsrc = bytearray(0x200)
        struct.pack_into("<HH", rsrc, 12, 0, 1)
        struct.pack_into("<II", rsrc, 16, 6, 0x80000000 | 24)
        struct.pack_into("<HH", rsrc, 24 + 12, 0, 1)
        struct.pack_into("<II", rsrc, 24 + 16, 1, 48)
        struct.pack_into("<IIII", rsrc, 48, m_va + 64, 6, 0, 0)
        rsrc[64:70] = b"HELLO!"
        # VirtualSize larger than the directory size: the section must map all of it.
        mui_blob = pe32plus([(".rsrc", 0x80, m_va, rsrc)], {2: (m_va, 0x70)})
        with tempfile.TemporaryDirectory() as tmp:
            dll = os.path.join(tmp, "mshtml.dll")
            mui = os.path.join(tmp, "mshtml.dll.mui")
            out = os.path.join(tmp, "mshtml.out.dll")
            with open(dll, "wb") as handle:
                handle.write(dll_for_mui())
            with open(mui, "wb") as handle:
                handle.write(mui_blob)
            embed_mui.main(["embed_mui.py", dll, mui, out])
            with open(out, "rb") as handle:
                data = handle.read()
            pe = struct.unpack_from("<I", data, 0x3C)[0]
            nsec = struct.unpack_from("<H", data, pe + 6)[0]
            optsz = struct.unpack_from("<H", data, pe + 20)[0]
            dd = pe + 24 + 112
            new_va, dir_size = struct.unpack_from("<II", data, dd + 16)
            self.assertEqual(dir_size, 0x70)
            self.assertNotEqual(new_va, m_va)
            sec_off = pe + 24 + optsz
            found = None
            for i in range(nsec):
                off = sec_off + i * 40
                if data[off : off + 8].rstrip(b"\0") == b".rsrc":
                    found = struct.unpack_from("<IIII", data, off + 8)
            self.assertIsNotNone(found)
            vs, va, rs, rp = found
            self.assertEqual(va, new_va)
            self.assertGreaterEqual(vs, 0x80)
            sub = struct.unpack_from("<I", data, rp + 16 + 4)[0] & 0x7FFFFFFF
            self.assertEqual(sub, 24)
            entry = struct.unpack_from("<I", data, rp + 24 + 16 + 4)[0]
            self.assertEqual(entry, 48)
            rva, size = struct.unpack_from("<II", data, rp + 48)
            self.assertEqual(size, 6)
            self.assertEqual(rva, new_va + 64)
            self.assertEqual(data[rp + (rva - new_va) : rp + (rva - new_va) + 6], b"HELLO!")

    def test_redir_imports_rejects_legacy_delay_descriptor(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = os.path.join(tmp, "urlmon.dll")
            dst = os.path.join(tmp, "urlmon.redir.dll")
            raw = bytearray(0x400)
            # Delay-import descriptor with the RVA bit clear (legacy VA).
            struct.pack_into("<II", raw, 0, 0, 0x1000 + 32)
            raw[32:40] = b"old.dll\0"
            blob = pe32plus([(".rdata", 0x100, 0x1000, raw)], {13: (0x1000, 32)})
            with open(src, "wb") as handle:
                handle.write(blob)
            with self.assertRaises(SystemExit):
                redir_imports.main(
                    ["redir_imports.py", src, dst, "old.dll=a.dll"]
                )

    def test_redir_imports_rewrites_api_set(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = os.path.join(tmp, "urlmon.dll")
            dst = os.path.join(tmp, "urlmon.redir.dll")
            with open(src, "wb") as handle:
                handle.write(urlmon_like())
            redir_imports.main(
                [
                    "redir_imports.py",
                    src,
                    dst,
                    "api-ms-win-shell-namespace-l1-1-0.dll=shell32.dll",
                ]
            )
            with open(dst, "rb") as handle:
                data = handle.read()
            self.assertIn(b"shell32.dll\0", data)
            self.assertNotIn(b"api-ms-win-shell-namespace-l1-1-0.dll", data)

    def test_extract_image_keeps_only_manifest_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            manifest = os.path.join(tmp, "files.txt")
            dest = os.path.join(tmp, "out")
            with open(manifest, "w", encoding="utf-8") as handle:
                handle.write("file windows/system32/cscript.exe\n")
                handle.write("prefix windows/fonts/\n")
            tar_path = os.path.join(tmp, "image.tar")
            with tarfile.open(tar_path, mode="w") as tar:
                for name, payload in (
                    ("Files/Windows/System32/cscript.exe", b"cscript"),
                    ("Files/Windows/Fonts/malgun.ttf", b"font"),
                    ("Files/Windows/System32/notepad.exe", b"skip"),
                ):
                    info = tarfile.TarInfo(name)
                    info.size = len(payload)
                    tar.addfile(info, io.BytesIO(payload))
            _files, _optional, _prefixes, extracted, _sample = extract_image.extract_tar(
                tar_path, manifest, dest
            )
            self.assertEqual(
                extracted,
                {"windows/system32/cscript.exe", "windows/fonts/malgun.ttf"},
            )
            with open(os.path.join(dest, "Windows/System32/cscript.exe"), "rb") as handle:
                self.assertEqual(handle.read(), b"cscript")
            self.assertFalse(os.path.exists(os.path.join(dest, "Windows/System32/notepad.exe")))

    def test_extract_image_materializes_hardlinks_and_keeps_case(self):
        with tempfile.TemporaryDirectory() as tmp:
            manifest = os.path.join(tmp, "files.txt")
            dest = os.path.join(tmp, "out")
            tar_path = os.path.join(tmp, "image.tar")
            with open(manifest, "w", encoding="utf-8") as handle:
                handle.write("prefix windows/microsoft.net/framework64/v4.0.30319/\n")
                handle.write("file windows/system32/cscript.exe\n")
            payload = b"MZ-regasm"
            with tarfile.open(tar_path, mode="w") as tar:
                target = tarfile.TarInfo(
                    "Files/Windows/Microsoft.NET/Framework/v4.0.30319/RegAsm.exe"
                )
                target.size = len(payload)
                tar.addfile(target, io.BytesIO(payload))
                link = tarfile.TarInfo(
                    "Files/Windows/Microsoft.NET/Framework64/v4.0.30319/RegAsm.exe"
                )
                link.type = tarfile.LNKTYPE
                link.linkname = "Files/Windows/Microsoft.NET/Framework/v4.0.30319/RegAsm.exe"
                tar.addfile(link)
                nested = tarfile.TarInfo(
                    "Files/Windows/Microsoft.NET/Framework64/v4.0.30319/Tools/RegAsm.exe"
                )
                nested.type = tarfile.LNKTYPE
                nested.linkname = (
                    "Files/Windows/Microsoft.NET/Framework64/v4.0.30319/RegAsm.exe"
                )
                tar.addfile(nested)
                cscript = tarfile.TarInfo("Files/Windows/System32/cscript.exe")
                cscript.size = 7
                tar.addfile(cscript, io.BytesIO(b"cscript"))
            extract_image.extract_tar(tar_path, manifest, dest)
            regasm = os.path.join(
                dest, "Windows/Microsoft.NET/Framework64/v4.0.30319/RegAsm.exe"
            )
            nested_path = os.path.join(
                dest, "Windows/Microsoft.NET/Framework64/v4.0.30319/Tools/RegAsm.exe"
            )
            with open(regasm, "rb") as handle:
                self.assertEqual(handle.read(), payload)
            with open(nested_path, "rb") as handle:
                self.assertEqual(handle.read(), payload)
            self.assertFalse(
                os.path.exists(
                    os.path.join(dest, "windows/microsoft.net/framework64/v4.0.30319/regasm.exe")
                )
            )

    def test_reg_utf16_preserves_korean(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = os.path.join(tmp, "in.reg")
            dst = os.path.join(tmp, "out.reg")
            with open(src, "w", encoding="utf-8") as handle:
                handle.write('Windows Registry Editor Version 5.00\n"맑은 고딕"="Malgun Gothic"\n')
            reg_utf16.main(["reg_utf16.py", src, dst])
            with open(dst, "rb") as handle:
                data = handle.read()
            self.assertTrue(data.startswith(b"\xff\xfe"))
            text = data.decode("utf-16")
            self.assertIn("맑은 고딕", text)
            self.assertIn("\r\n", text)


    def test_patch_kernel32_appends_wlsn_section(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = os.path.join(tmp, "kernel32.dll")
            dst = os.path.join(tmp, "kernel32.patched.dll")
            blob = bytearray(ntdll_like())
            pe_off = struct.unpack_from("<I", blob, 0x3C)[0]
            struct.pack_into("<I", blob, pe_off + 24 + 60, 0x400)
            with open(src, "wb") as handle:
                handle.write(blob)
            patch_kernel32.main(["patch_kernel32.py", src, dst])
            with open(dst, "rb") as handle:
                data = handle.read()
            self.assertIn(b".wlsn", data)
            self.assertIn(b"QueryProtectedPolicy\0", data)
            self.assertIn(bytes.fromhex("4885d2740748c7020000000031c0c3"), data)

    def test_patch_d3d11_patches_set_exception_mode(self):
        # Synthetic .text with lea rdx, [rip + disp32] pointing to symbol in .rdata
        # and mov eax, 0x80004001 (E_NOTIMPL) right after it.
        text = bytearray(0x200)
        # At RVA 0x1010: lea rdx, [rip + disp] -> target RVA 0x2000 => disp = 0x2000 - 0x1017 = 0xfe9
        text[0x10:0x13] = b"\x48\x8d\x15"
        struct.pack_into("<i", text, 0x13, 0x2000 - 0x1017)
        text[0x17:0x1C] = b"\xb8\x01\x40\x00\x80"
        rdata = bytearray(0x200)
        sym = b"d3d11_device_SetExceptionMode\0"
        rdata[0 : len(sym)] = sym
        pe = pe32plus([(".text", 0x40, 0x1000, text), (".rdata", 0x40, 0x2000, rdata)], {})
        with tempfile.TemporaryDirectory() as tmp:
            src = os.path.join(tmp, "d3d11.dll")
            dst = os.path.join(tmp, "d3d11.patched.dll")
            with open(src, "wb") as handle:
                handle.write(pe)
            patched = patch_d3d11.patch_d3d11(src, dst)
            self.assertEqual(patched, 1)
            with open(dst, "rb") as handle:
                data = handle.read()
            self.assertNotIn(b"\xb8\x01\x40\x00\x80", data)
            self.assertIn(b"\xb8\x00\x00\x00\x00", data)

    def test_patch_kernelbase_guards_url_get_location(self):
        text = bytearray(0x200)
        prologue = bytes.fromhex("4883ec58488d542420")
        text[0x00:0x09] = prologue
        text[0x20:0x29] = prologue
        edata = bytearray(0x400)
        dll = b"kernelbase.dll\0"
        n1 = b"UrlGetLocationA\0"
        n2 = b"UrlGetLocationW\0"
        so = 64
        edata[so : so + len(dll)] = dll
        o1 = so + len(dll)
        edata[o1 : o1 + len(n1)] = n1
        o2 = o1 + len(n1)
        edata[o2 : o2 + len(n2)] = n2
        struct.pack_into(
            "<IIHHIIIIIII",
            edata,
            0,
            0, 0, 0, 0,
            0x2000 + so,
            1, 2, 2,
            0x2000 + 40,
            0x2000 + 48,
            0x2000 + 56,
        )
        struct.pack_into("<II", edata, 40, 0x1000, 0x1020)
        struct.pack_into("<II", edata, 48, 0x2000 + o1, 0x2000 + o2)
        struct.pack_into("<HH", edata, 56, 0, 1)
        pe = pe32plus(
            [(".text", 0x40, 0x1000, text), (".edata", 0x100, 0x2000, edata)],
            {0: (0x2000, 0x100)},
        )
        with tempfile.TemporaryDirectory() as tmp:
            src = os.path.join(tmp, "kernelbase.dll")
            dst = os.path.join(tmp, "kernelbase.patched.dll")
            with open(src, "wb") as handle:
                handle.write(pe)
            rvas = patch_kernelbase.patch_kernelbase(src, dst)
            self.assertEqual(rvas, {"UrlGetLocationA": 0x1000, "UrlGetLocationW": 0x1020})
            with open(dst, "rb") as handle:
                data = handle.read()
            self.assertIn(b"\x48\x85\xc9\x75\x03\x31\xc0\xc3" + prologue, data)

    def test_patch_kernelbase_strips_query_in_path_create_from_url_w(self):
        text = bytearray(0x400)
        ugl_prologue = bytes.fromhex("4883ec58488d542420")
        pcfu_prologue = bytes.fromhex("415741564155")
        text[0x00:0x09] = ugl_prologue
        text[0x20:0x29] = ugl_prologue
        text[0x40:0x46] = pcfu_prologue
        edata = bytearray(0x400)
        dll = b"kernelbase.dll\0"
        n1 = b"UrlGetLocationA\0"
        n2 = b"UrlGetLocationW\0"
        n3 = b"PathCreateFromUrlW\0"
        so = 80
        edata[so : so + len(dll)] = dll
        o1 = so + len(dll)
        edata[o1 : o1 + len(n1)] = n1
        o2 = o1 + len(n1)
        edata[o2 : o2 + len(n2)] = n2
        o3 = o2 + len(n2)
        edata[o3 : o3 + len(n3)] = n3
        struct.pack_into(
            "<IIHHIIIIIII",
            edata,
            0,
            0, 0, 0, 0,
            0x2000 + so,
            1, 3, 3,
            0x2000 + 40,
            0x2000 + 52,
            0x2000 + 64,
        )
        struct.pack_into("<III", edata, 40, 0x1000, 0x1020, 0x1040)
        struct.pack_into("<III", edata, 52, 0x2000 + o1, 0x2000 + o2, 0x2000 + o3)
        struct.pack_into("<HHH", edata, 64, 0, 1, 2)
        pe = pe32plus(
            [(".text", 0x60, 0x1000, text), (".edata", 0x120, 0x2000, edata)],
            {0: (0x2000, 0x120)},
        )
        with tempfile.TemporaryDirectory() as tmp:
            src = os.path.join(tmp, "kernelbase.dll")
            dst = os.path.join(tmp, "kernelbase.patched.dll")
            with open(src, "wb") as handle:
                handle.write(pe)
            rvas = patch_kernelbase.patch_kernelbase(src, dst)
            self.assertEqual(
                rvas,
                {"UrlGetLocationA": 0x1000, "UrlGetLocationW": 0x1020, "PathCreateFromUrlW": 0x1040},
            )
            with open(dst, "rb") as handle:
                data = handle.read()
            self.assertIn(patch_kernelbase.PCFU_WRAPPER + pcfu_prologue, data)

if __name__ == "__main__":
    unittest.main()
