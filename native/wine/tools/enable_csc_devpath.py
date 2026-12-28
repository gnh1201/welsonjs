#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
"""Let Roslyn csc.exe load framework assemblies from DEVPATH.

The Wine prefix extracts Framework64 but not the GAC. csc.exe then fails to
load System.dll unless its config enables developer installation and DEVPATH
points at the framework directory.

Usage: enable_csc_devpath.py <csc.exe.config>
The edit is idempotent.
"""

import sys

MARKER = '<developmentMode developerInstallation="true" />'


def enable_devpath(text):
    if MARKER in text:
        return text
    needle = "<runtime>"
    if needle not in text:
        raise SystemExit("csc.exe.config has no <runtime> element")
    return text.replace(needle, needle + "\n    " + MARKER, 1)


def main(argv):
    if len(argv) != 2:
        raise SystemExit("usage: enable_csc_devpath.py <csc.exe.config>")
    path = argv[1]
    with open(path, encoding="utf-8") as handle:
        text = handle.read()
    updated = enable_devpath(text)
    if updated != text:
        with open(path, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(updated)


if __name__ == "__main__":
    main(sys.argv)
