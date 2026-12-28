#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
"""Extract selected files from a Windows container tar read on stdin.

crane export of mcr.microsoft.com/windows/server:ltsc2025 produces a tar
whose members are rooted at Files/ and may use backslashes. This tool writes
only the paths named in the manifest, under --dest, using forward slashes
and the path below Files/. It never writes Microsoft binaries into the git
tree by itself: the caller chooses --dest, and setup.sh points that at
native/out/wine/image.

Manifest lines:
  file <windows-relative-path>
  optional <windows-relative-path>
  prefix <windows-relative-directory/>

Usage:
  crane export --platform windows/amd64 IMAGE - | \\
      extract_image.py --manifest image/files.txt --dest DIR
"""

import argparse
import os
import sys
import tarfile


def normalize(name):
    name = name.replace("\\", "/").lower()
    while name.startswith("./"):
        name = name[2:]
    name = name.lstrip("/")
    if name.startswith("files/"):
        name = name[len("files/") :]
    return name


def safe_join(dest, relative):
    relative = relative.replace("\\", "/")
    parts = []
    for part in relative.split("/"):
        if part in ("", "."):
            continue
        if part == "..":
            raise SystemExit("refusing path with ..: %s" % relative)
        parts.append(part)
    return os.path.join(dest, *parts)


def load_manifest(path):
    files = []
    optional = []
    prefixes = []
    with open(path, "r", encoding="utf-8") as handle:
        for raw in handle:
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            kind, _, value = line.partition(" ")
            value = value.strip().replace("\\", "/").lower()
            if kind == "file" and value:
                files.append(value)
            elif kind == "optional" and value:
                optional.append(value)
            elif kind == "prefix" and value:
                if not value.endswith("/"):
                    value += "/"
                prefixes.append(value)
            else:
                raise SystemExit("bad manifest line: %s" % raw.rstrip())
    return files, optional, prefixes


def wanted(name, files, optional, prefixes):
    if name in files or name in optional:
        return True
    return any(name.startswith(prefix) for prefix in prefixes)


def extract_tar(fileobj, manifest, dest):
    files, optional, prefixes = load_manifest(manifest)
    os.makedirs(dest, exist_ok=True)
    extracted = set()
    sample = []
    with tarfile.open(fileobj=fileobj, mode="r|*") as tar:
        for member in tar:
            name = normalize(member.name)
            if len(sample) < 12 and name:
                sample.append(name)
            if not member.isfile():
                continue
            if ".wh." in name or name.endswith("/.wh..wh..opq"):
                continue
            if not wanted(name, files, optional, prefixes):
                continue
            target = safe_join(dest, name)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            source = tar.extractfile(member)
            if source is None:
                continue
            with open(target, "wb") as out:
                while True:
                    chunk = source.read(1024 * 1024)
                    if not chunk:
                        break
                    out.write(chunk)
            extracted.add(name)
    return files, optional, prefixes, extracted, sample


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--dest", required=True)
    args = parser.parse_args(argv[1:])

    files, optional, prefixes, extracted, sample = extract_tar(
        sys.stdin.buffer, args.manifest, args.dest
    )
    missing = [name for name in files if name not in extracted]
    missing_prefix = []
    for prefix in prefixes:
        if not any(name.startswith(prefix) for name in extracted):
            missing_prefix.append(prefix)
    print("extracted %d files into %s" % (len(extracted), args.dest))
    for name in optional:
        if name not in extracted:
            print("optional file not in the image: %s" % name, file=sys.stderr)
    if missing or missing_prefix:
        for name in missing:
            print("missing required file: %s" % name, file=sys.stderr)
        for prefix in missing_prefix:
            print("missing required directory: %s" % prefix, file=sys.stderr)
        if not extracted:
            print("first archive paths:", file=sys.stderr)
            for name in sample:
                print("  %s" % name, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
