#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: Namhyeon Go <gnh1201@catswords.re.kr>, and Catswords OSS contributors.
"""Regression checks for the d2d1 build fallback. No Wine source is downloaded."""

import os
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class D2D1FallbackTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        t = self.tmp.name
        self.root = os.path.join(t, "wine-root")
        os.makedirs(os.path.join(self.root, "lib"))
        os.makedirs(os.path.join(self.root, "patches"))
        for name in ("common.sh", "build-d2d1.sh", "install-d2d1.sh"):
            shutil.copy2(os.path.join(ROOT, "lib", name), os.path.join(self.root, "lib", name))
        self.bin = os.path.join(t, "bin")
        os.makedirs(self.bin)
        for name in ("bash", "dirname", "mkdir", "rm", "cp", "mv", "cat", "nproc", "git", "tar", "xargs", "sed"):
            path = shutil.which(name)
            if path:
                os.symlink(path, os.path.join(self.bin, name))
        self.wine = os.path.join(t, "wine")
        self.dll_dir = os.path.join(self.wine, "lib", "wine", "x86_64-windows")
        os.makedirs(self.dll_dir)
        os.makedirs(os.path.join(self.wine, "bin"))
        self.work = os.path.join(t, "work")
        self.sys32 = os.path.join(t, "sys32")
        os.makedirs(self.work)
        os.makedirs(self.sys32)
        for d in (self.dll_dir, self.sys32):
            name = "d2d1.dll" if d == self.dll_dir else "d2d1_wine.dll"
            with open(os.path.join(d, name), "wb") as f:
                f.write(b"stock d2d1")
        self.installed = os.path.join(self.sys32, "d2d1_wine.dll")
        with open(os.path.join(self.root, "source-pins.txt"), "w", encoding="utf-8") as f:
            f.write(
                "wine-repository file://" + os.path.join(t, "no-such-repository") + "\n"
                "wine-tag wine-12.0-rc3\n"
                "wine-commit c8cb72863a2413b76c292ed9f2bd79cfcd1ecb32\n"
                "version 12.0-rc3\n"
            )

    def fake(self, directory, name, body="exit 0"):
        path = os.path.join(directory, name)
        with open(path, "w", encoding="utf-8") as f:
            f.write("#!/bin/bash\n" + body + "\n")
        os.chmod(path, 0o755)
        return path

    def env(self):
        env = dict(os.environ)
        env["PATH"] = self.bin
        env.pop("NO_COLOR", None)
        return env

    def install_tools(self, omit=()):
        self.fake(self.bin, "x86_64-w64-mingw32-gcc")
        # Explicit paths keep the host's /opt/wine-devel tools out of the test.
        self.tools = {}
        for name in ("widl", "winegcc"):
            if name in omit:
                self.tools[name] = os.path.join(self.tmp.name, "missing-" + name)
            else:
                self.tools[name] = self.fake(os.path.join(self.wine, "bin"), name)

    def build(self):
        status = os.path.join(self.work, "status")
        out = os.path.join(self.work, "out.dll")
        args = [
            shutil.which("bash"), os.path.join(self.root, "lib", "build-d2d1.sh"),
            "--work-dir", self.work, "--wine-dll-dir", self.dll_dir,
            "--output", out, "--status-file", status,
            "--widl", self.tools["widl"], "--winegcc", self.tools["winegcc"],
        ]
        r = subprocess.run(args, env=self.env(), text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        detail = ""
        if os.path.exists(status):
            with open(status, encoding="utf-8") as f:
                detail = f.read()
        return r, detail

    def setup_step(self):
        # Use the same functions as setup.sh. The wrapper forwards the test's
        # widl/winegcc choices to the real build script.
        if hasattr(self, "tools"):
            real = os.path.join(self.root, "lib", "build-d2d1-real.sh")
            wrapper = os.path.join(self.root, "lib", "build-d2d1.sh")
            if not os.path.exists(real):
                os.rename(wrapper, real)
            self.fake(
                os.path.join(self.root, "lib"), "build-d2d1.sh",
                'exec "%s" "$@" --widl "%s" --winegcc "%s"' % (real, self.tools["widl"], self.tools["winegcc"]),
            )
        script = r'''
set -euo pipefail
script_dir="$1"
source "$script_dir/lib/common.sh"
source "$script_dir/lib/install-d2d1.sh"
work_dir="$2"
wine_dll_dir="$3"
sys32="$4"
jobs=1
pinned_tag=wine-12.0-rc3
build_wine=0
install_patched_d2d1
echo "setup continued"
print_d2d1_fallback_warning summary
'''
        return subprocess.run(
            [shutil.which("bash"), "-c", script, "_", self.root, self.work, self.dll_dir, self.sys32],
            env=self.env(), text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        )

    def read_installed(self):
        with open(self.installed, "rb") as f:
            return f.read()

    def assert_fallback(self, r, reason):
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertIn("setup continued", r.stdout)
        self.assertEqual(r.stdout.count("the d2d1 performance patch was NOT applied"), 2, r.stdout)
        self.assertEqual(r.stdout.count(reason), 2 if "[ERROR]" not in r.stdout else 3, r.stdout)
        self.assertIn("seconds of lag on mouse move and click", r.stdout)
        self.assertIn("re-run native/wine/setup.sh", r.stdout)
        self.assertIn("REMINDER FROM EARLIER IN SETUP", r.stdout)
        self.assertNotIn("\033[", r.stdout)
        self.assertEqual(self.read_installed(), b"stock d2d1")

    def test_missing_widl_and_winegcc_are_reported_together(self):
        self.install_tools(omit=("widl", "winegcc"))
        r, detail = self.build()
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("missing required tool(s): widl, winegcc", r.stdout)
        self.assertEqual(detail.strip(), "missing required tool(s): widl, winegcc")
        self.assertFalse(os.path.exists(os.path.join(self.work, "d2d1-build")))
        self.assert_fallback(self.setup_step(), "missing required tool(s): widl, winegcc")

    def test_missing_git_and_mingw(self):
        self.install_tools()
        os.unlink(os.path.join(self.bin, "git"))
        os.unlink(os.path.join(self.bin, "x86_64-w64-mingw32-gcc"))
        self.assert_fallback(self.setup_step(), "missing required tool(s): git, x86_64-w64-mingw32-gcc")

    def test_fetch_failure(self):
        self.install_tools()
        self.assert_fallback(self.setup_step(), "fetching Wine wine-12.0-rc3 source from")

    def test_build_failure_does_not_install_stale_dll(self):
        self.install_tools()
        with open(os.path.join(self.work, "d2d1-welsonjs.dll"), "wb") as f:
            f.write(b"stale dll")
        self.fake(os.path.join(self.root, "lib"), "build-d2d1.sh", "exit 7")
        del self.tools
        self.assert_fallback(self.setup_step(), "lib/build-d2d1.sh failed (exit 7)")

    def test_failed_copy_keeps_installed_dll(self):
        self.install_tools()
        # The build succeeds, then every copy leaves a partial file and fails.
        self.fake(os.path.join(self.root, "lib"), "build-d2d1-real.sh", 'while [ "$1" != --output ]; do shift; done; echo patched > "$2"')
        # Remove the link first: writing through it would change the host's cp.
        os.unlink(os.path.join(self.bin, "cp"))
        self.fake(self.bin, "cp", 'for last in "$@"; do :; done; echo partial > "$last"; exit 1')
        r = self.setup_step()
        self.assert_fallback(r, "copying the patched d2d1.dll")
        self.assertFalse(os.path.exists(self.installed + ".new"))

    def test_success_installs_patched_dll(self):
        self.fake(
            os.path.join(self.root, "lib"), "build-d2d1.sh",
            'while [ $# -gt 0 ]; do\n'
            '  if [ "$1" = "--output" ]; then printf patched > "$2"; fi\n'
            '  shift\n'
            'done',
        )
        r = self.setup_step()
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertNotIn("WARNING", r.stdout)
        self.assertEqual(self.read_installed(), b"patched")


if __name__ == "__main__":
    unittest.main(verbosity=1)
