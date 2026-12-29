"""Run with python3 -B local-dev/portable/unix/test_build.py [staging-directory]."""

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import build

stage = Path(sys.argv.pop(1)).resolve() if len(sys.argv) > 1 else None


class PackagingTest(unittest.TestCase):
    def test_artifact_checksums(self):
        with tempfile.TemporaryDirectory() as tmp:
            sample = Path(tmp) / "sample"
            sample.write_bytes(b"sample")
            digest = hashlib.sha256(b"sample").hexdigest()
            build.download((sample, ("unused", digest)))
            sample.write_bytes(b"different")
            with self.assertRaises(ValueError):
                build.download((sample, ("unused", digest)))

    def test_rejects_wrong_architecture(self):
        with tempfile.TemporaryDirectory(prefix="DevDSH test ") as tmp:
            root = Path(tmp)
            dest = root / "versions" / build.version
            dest.mkdir(parents=True)
            (root / "current.txt").write_text(build.version)
            (dest / "platform.txt").write_text("wrong-target")
            script = root / "DevDSH-Web.sh"
            script.write_bytes((build.here / "launch.sh").read_bytes())
            result = subprocess.run(
                ["bash", str(script)],
                capture_output=True,
                check=False,
                text=True,
                env={"PATH": "/usr/bin:/bin"},
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("wrong-target", result.stderr)

    @unittest.skipIf(stage is None, "pass a directory containing built targets")
    def test_bundles(self):
        for target in build.targets:
            with self.subTest(target=target):
                root = stage / target / "DevDSH"
                dest = root / "versions" / build.version
                self.assertFalse((root / "data").exists())
                self.assertEqual((dest / "platform.txt").read_text().strip(), target)
                platform, arch = target.split("-")
                for name in (
                    "desktop-runtime.json",
                    "devdsh-portable.json",
                    "primary-runtime/runtime.json",
                ):
                    manifest = json.loads((dest / name).read_text())
                    self.assertEqual(
                        (manifest["platform"], manifest["arch"]), (platform, arch)
                    )
                meta = json.loads((dest / "desktop-runtime.json").read_text())
                for pkg in meta["sharedPackages"]:
                    data = json.loads((dest / pkg["path"] / "package.json").read_text())
                    self.assertEqual(data["version"], pkg["version"])
                    self.assertNotIn("win32-x64", pkg["name"])
                    self.assertNotIn("sherpa-onnx-win-", pkg["name"])
                ext = "sh" if platform == "linux" else "command"
                for mode in ("Web", "Desktop"):
                    launcher = root / f"DevDSH-{mode}.{ext}"
                    self.assertTrue(os.access(launcher, os.X_OK))
                    self.assertEqual(
                        launcher.read_bytes().rstrip(),
                        (build.here / "launch.sh").read_bytes().rstrip(),
                    )
                    subprocess.run(["bash", "-n", str(launcher)], check=True)
                electron = (
                    "electron/electron"
                    if platform == "linux"
                    else "electron/Electron.app/Contents/MacOS/Electron"
                )
                ops = dest / "local-dev/waves/admin/dsh-ops/runtime" / target
                worker = ops / "dsh-ops-worker"
                self.assertEqual(
                    hashlib.sha256(worker.read_bytes()).hexdigest(),
                    json.loads((ops / "provenance.json").read_text())["sha256"],
                )
                for executable in [
                    dest / electron,
                    dest / "primary-runtime/dependencies/node/bin/node",
                    worker,
                    dest / "node_modules/@vscode" / f"ripgrep-{target}" / "bin/rg",
                ]:
                    self.assertTrue(os.access(executable, os.X_OK), executable)
                    with executable.open("rb") as stream:
                        header = stream.read(20)
                    if platform == "linux":
                        self.assertEqual(header[:4], b"\x7fELF")
                        self.assertEqual(header[18:20], b"\x3e\x00")
                    else:
                        self.assertEqual(header[:4], b"\xcf\xfa\xed\xfe")
                        self.assertEqual(
                            header[4:8],
                            bytes.fromhex(
                                "0c000001" if arch == "arm64" else "07000001"
                            ),
                        )
                self.assertTrue(
                    os.access(dest / "local-dev/node_modules/.bin/openspec", os.X_OK)
                )
                self.assertTrue(
                    (
                        dest / "node_modules/node-pty/prebuilds" / target / "pty.node"
                    ).is_file()
                )
                local = dest / "local-dev"
                count = sum(
                    len(list((local / group).glob("*/package.json")))
                    for group in ("plugins", "waves/dev", "waves/admin", "waves/ui")
                )
                self.assertEqual(count, 58)


if __name__ == "__main__":
    unittest.main()
