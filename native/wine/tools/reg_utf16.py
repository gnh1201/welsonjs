#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
"""Rewrite a .reg file as UTF-16 LE with a BOM, which wine regedit expects.

Korean FontSubstitutes values are stored as UTF-8 in the repository. Wine's
regedit reads a .reg file as UTF-16 or as the ANSI code page, so a UTF-8
file without conversion corrupts those names.

Usage: reg_utf16.py <in.reg> <out.reg>
"""

import sys


def main(argv):
    if len(argv) != 3:
        raise SystemExit("usage: reg_utf16.py <in.reg> <out.reg>")
    with open(argv[1], "rb") as handle:
        data = handle.read()
    if data.startswith(b"\xff\xfe"):
        text = data.decode("utf-16")
    else:
        text = data.decode("utf-8-sig")
    # wine regedit wants CRLF in a .reg file.
    text = text.replace("\r\n", "\n").replace("\n", "\r\n")
    if not text.endswith("\r\n"):
        text += "\r\n"
    with open(argv[2], "wb") as handle:
        handle.write(b"\xff\xfe")
        handle.write(text.encode("utf-16-le"))


if __name__ == "__main__":
    main(sys.argv)
