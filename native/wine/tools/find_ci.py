#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
"""Print the case-insensitive match of a relative path under a directory.

Windows container paths keep their original casing. Linux filesystems do not
treat RegAsm.exe and regasm.exe as the same name, so setup.sh looks files up
with this helper.

Usage: find_ci.py <root> <relative-path>
Exits 1 when no match exists.
"""

import os
import sys


def find_ci(root, relative):
    current = root
    for part in relative.replace("\\", "/").split("/"):
        if part in ("", "."):
            continue
        if part == "..":
            raise SystemExit("refusing path with ..: %s" % relative)
        try:
            names = os.listdir(current)
        except (FileNotFoundError, NotADirectoryError):
            return None
        matched = [name for name in names if name.lower() == part.lower()]
        if not matched:
            return None
        current = os.path.join(current, matched[0])
    return current


def main(argv):
    if len(argv) != 3:
        raise SystemExit("usage: find_ci.py <root> <relative-path>")
    found = find_ci(argv[1], argv[2])
    if not found:
        return 1
    print(found)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
