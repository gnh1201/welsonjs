#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
# https://github.com/gnh1201/welsonjs
"""Extract selected files from a Windows container tar.

crane export of mcr.microsoft.com/windows/server:ltsc2025 produces a tar
whose members are rooted at Files/ and may use backslashes. Many .NET and
PowerShell files are tar hardlinks to another path in the same archive,
including hardlinks whose targets sit outside the manifest. The tar therefore
has to be seekable: pass --tar, or the tool spools stdin to a temporary file.

Only manifest paths are written, under --dest. Original filename casing is
preserved. Hardlinks, including nested hardlinks, are materialized as regular
files. Microsoft binaries are written only to the directory the caller names.

Manifest lines:
  file <windows-relative-path>
  optional <windows-relative-path>
  prefix <windows-relative-directory/>

Usage:
  crane export --platform windows/amd64 IMAGE image.tar
  extract_image.py --tar image.tar --manifest image/files.txt --dest DIR
"""

import argparse
import os
import sys
import tarfile
import tempfile


def normalize(name):
    """Lowercase archive path used only for matching."""
    return strip_root(name).lower()


def strip_root(name):
    """Archive path below Files/, with forward slashes and original casing."""
    name = name.replace("\\", "/")
    while name.startswith("./"):
        name = name[2:]
    name = name.lstrip("/")
    if name.lower().startswith("files/"):
        name = name[6:]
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


def index_members(tar):
    by_name = {}
    for member in tar.getmembers():
        key = normalize(member.name)
        if key:
            by_name[key] = member
    return by_name


def member_bytes(tar, member, by_name, stack):
    key = normalize(member.name)
    if key in stack:
        raise SystemExit("hardlink cycle at %s" % member.name)
    if member.isfile():
        source = tar.extractfile(member)
        if source is None:
            raise SystemExit("could not read %s" % member.name)
        return source.read()
    if member.islnk():
        target_key = normalize(member.linkname)
        target = by_name.get(target_key)
        if target is None:
            raise SystemExit(
                "hardlink target missing: %s -> %s" % (member.name, member.linkname)
            )
        stack.add(key)
        try:
            return member_bytes(tar, target, by_name, stack)
        finally:
            stack.remove(key)
    raise SystemExit("not a file or hardlink: %s" % member.name)


def extract_tar(tar_path, manifest, dest):
    files, optional, prefixes = load_manifest(manifest)
    os.makedirs(dest, exist_ok=True)
    extracted = set()
    sample = []
    with tarfile.open(tar_path, mode="r:*") as tar:
        by_name = index_members(tar)
        for member in tar.getmembers():
            name = normalize(member.name)
            if len(sample) < 12 and name:
                sample.append(name)
            if not (member.isfile() or member.islnk()):
                continue
            if ".wh." in name or name.endswith("/.wh..wh..opq"):
                continue
            if not wanted(name, files, optional, prefixes):
                continue
            relative = strip_root(member.name)
            target = safe_join(dest, relative)
            os.makedirs(os.path.dirname(target) or dest, exist_ok=True)
            payload = member_bytes(tar, member, by_name, set())
            with open(target, "wb") as out:
                out.write(payload)
            extracted.add(name)
    return files, optional, prefixes, extracted, sample


def spool_stdin():
    tmp = tempfile.NamedTemporaryFile(prefix="welsonjs-image-", suffix=".tar", delete=False)
    try:
        while True:
            chunk = sys.stdin.buffer.read(1024 * 1024)
            if not chunk:
                break
            tmp.write(chunk)
        tmp.close()
        return tmp.name
    except BaseException:
        # Also KeyboardInterrupt, which is not an Exception.
        tmp.close()
        os.unlink(tmp.name)
        raise


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--dest", required=True)
    parser.add_argument("--tar", help="seekable tar file; stdin is spooled when omitted")
    args = parser.parse_args(argv[1:])

    tar_path = args.tar
    spooled = None
    if not tar_path:
        spooled = spool_stdin()
        tar_path = spooled
    try:
        files, optional, prefixes, extracted, sample = extract_tar(
            tar_path, args.manifest, args.dest
        )
    finally:
        if spooled:
            os.unlink(spooled)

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
