"""Cross-package DevDSH 0.4.0-rc.1 from its published JS bundles on Linux."""

import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

here = Path(__file__).resolve().parent
lock = json.loads((here.parents[2] / "scripts/primary-runtime/lock.json").read_text())
assets = json.loads((here / "assets.json").read_text())
targets = ["linux-x64", "darwin-arm64", "darwin-x64"]
version = "0.4.0-rc.1"
prefix = f"DevDSH/versions/{version}/"


def download(item):
    file, (url, digest) = item
    path = Path(file)
    temp = path.with_suffix(path.suffix + ".part")
    if not path.exists():
        subprocess.run(
            ["curl", "-fsSL", "--retry", "3", "-o", str(temp), url], check=True
        )
    source = path if path.exists() else temp
    sha = hashlib.sha256()
    with source.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            sha.update(chunk)
    if sha.hexdigest() != digest:
        raise ValueError(f"Checksum failed: {source}")
    if source == temp:
        temp.rename(path)


def sources(target):
    a = lock["targets"][target.replace("darwin", "mac")]
    v = lock["nodeVersion"]
    r = lock["pythonRelease"]
    py = lock["pythonVersion"]
    yield f"https://nodejs.org/dist/v{v}/node-v{v}-{a['nodeArchive']}", a["nodeSha256"]
    yield (
        f"https://github.com/astral-sh/python-build-standalone/releases/download/{r}/cpython-{py}%2B{r}-{a['pythonTarget']}-install_only_stripped.tar.gz",
        a["pythonSha256"],
    )
    for w in lock["wheels"] + a["wheels"]:
        yield w["url"], w["sha256"]


# Resolve peer binaries by their original package aliases, including the nested Vite esbuild.
def packages(target):
    result = {}
    with zipfile.ZipFile("win.zip") as archive:
        for path in archive.namelist():
            if (
                not path.endswith("/package.json")
                or "/node_modules/" not in path
                or "/primary-runtime/" in path
            ):
                continue
            try:
                meta = json.loads(archive.read(path))
            except ValueError:
                continue
            for name, spec in meta.get("optionalDependencies", {}).items():
                if target not in name or "musl" in name:
                    continue
                parent = path[len(prefix) :].split("node_modules/")[0]
                if "/vite/node_modules/" in path:
                    parent = "node_modules/vite/node_modules/esbuild/"
                if spec.startswith("workspace:"):
                    spec = meta["version"]
                package = (
                    name + "@" + spec.lstrip("^")
                    if not spec.startswith("npm:")
                    else spec[4:]
                )
                result[parent + "node_modules/" + name] = package

    result["primary-runtime/dependencies/pnpm"] = "pnpm@11.28.5"
    result["local-dev/waves/admin/dsh-ops"] = "dsh-ops@0.5.11"
    return result


def archive_name(package):
    return Path(package.replace("/", "_") + ".tgz")


def save(path, data):
    path.write_text(json.dumps(data, indent=2) + "\n")


def unpack_zip(archive, dest):
    with zipfile.ZipFile(archive) as z:
        for info in z.infolist():
            mode = info.external_attr >> 16
            out = dest / info.filename
            if stat.S_ISLNK(mode):
                out.parent.mkdir(parents=True, exist_ok=True)
                out.symlink_to(z.read(info).decode())
            else:
                z.extract(info, dest)
                if mode & 0o111:
                    out.chmod(0o755)


def extract(archive, dest, *args):
    dest.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        ["tar", "-xzf", str(archive), "-C", str(dest), "--no-same-owner", *args],
        check=True,
    )


def build(target):
    platform, arch = target.split("-")
    root = Path(target) / "DevDSH"
    root.mkdir(parents=True)
    dest = root / "versions" / version
    print("Host", target, flush=True)
    with zipfile.ZipFile("win.zip") as archive:
        for entry in archive.infolist():
            path = entry.filename.removeprefix(prefix)
            if path == entry.filename or entry.is_dir():
                continue
            if path.startswith(
                (
                    "electron/",
                    "primary-runtime/",
                    "RELEASE-MANIFEST.json",
                    "local-dev/waves/admin/dsh-ops/runtime/",
                )
            ):
                continue
            if re.search(
                r"(win32-(x64|arm64)|(?:/|-)win-(?:x64|arm64)/|\.exe$|\.dll$|\.cmd$|\.pdb$|/node-addon-system-(linux|darwin)-|/node-pty/(build|third_party)/)",
                path,
            ):
                continue
            if "/prebuilds/" in path and "/prebuilds/" + target + "/" not in path:
                continue
            file = dest / path
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(archive.read(entry))
            if path.endswith(
                ("/spawn-helper", "scripts/node-bin/node", ".sh", "/openspec.js")
            ):
                file.chmod(0o755)
    print("Native", target, flush=True)
    for path, package in packages(target).items():
        if package.startswith("dsh-ops@"):
            extract(
                archive_name(package),
                dest / path,
                "--strip-components=1",
                "package/runtime/" + target,
            )
            (dest / path / "runtime" / target / "dsh-ops-worker").chmod(0o755)
        else:
            extract(archive_name(package), dest / path, "--strip-components=1")
    runtime = dest / "primary-runtime"
    deps = runtime / "dependencies"
    for f in (deps / "pnpm/dist/node_modules").glob("@*/*/package.json"):
        pkg = json.loads(f.read_text())
        if platform not in pkg.get("os", [platform]) or arch not in pkg.get(
            "cpu", [arch]
        ):
            shutil.rmtree(f.parent)
    artifacts = list(sources(target))
    node = "node-v" + lock["nodeVersion"] + "-" + target
    extract(
        artifacts[0][1],
        deps / "node",
        "--strip-components=1",
        node + "/bin/node",
        node + "/LICENSE",
    )
    (deps / "node/node_modules").mkdir()
    extract(artifacts[1][1], deps)
    for _, digest in artifacts[2:]:
        unpack_zip(digest, deps / "python/lib/python3.12/site-packages")
    save(
        runtime / "runtime.json",
        {
            "desktopVersion": version,
            "platform": platform,
            "arch": arch,
            "python": lock["pythonVersion"],
            "node": lock["nodeVersion"],
            "pnpm": "11.28.5",
            "pythonPackages": lock["pythonPackages"],
        },
    )
    unpack_zip("electron-v44.11.5-" + target + ".zip", dest / "electron")
    if platform == "darwin":
        native = dest / "app/lib/native" / target
        native.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(
            dest
            / "node_modules/@deepseek-ai/libreoffice-kit/frame-forwarding/prebuilds"
            / target
            / "frame-forwarding.node",
            native / "frame-forwarding.node",
        )
    manifest = dest / "desktop-runtime.json"
    meta = json.loads(manifest.read_text())
    shared = []
    for path in sorted(
        [
            *(dest / "node_modules").glob("*/package.json"),
            *(dest / "node_modules").glob("@*/*/package.json"),
        ]
    ):
        pkg = json.loads(path.read_text())
        relative = path.parent.relative_to(dest)
        shared.append(
            {
                "name": str(relative.relative_to("node_modules")),
                "version": pkg["version"],
                "path": str(relative),
            }
        )
    meta.update(platform=platform, arch=arch, sharedPackages=shared)
    save(manifest, meta)
    save(
        dest / "devdsh-portable.json",
        {"id": version, "version": version, "platform": platform, "arch": arch},
    )
    (dest / "platform.txt").write_text(target + "\n")
    (root / "current.txt").write_text(version + "\n")
    cli = dest / "local-dev/node_modules/.bin/openspec"
    cli.parent.mkdir(exist_ok=True)
    cli.symlink_to("../@fission-ai/openspec/bin/openspec.js")
    for mode in ("Web", "Desktop"):
        script = root / (
            "DevDSH-" + mode + (".command" if platform == "darwin" else ".sh")
        )
        shutil.copyfile(here / "launch.sh", script)
        script.chmod(0o755)
    print("Ready", target, len(shared), flush=True)


def main():
    if len(sys.argv) != 3 or sys.argv[1] not in targets:
        sys.exit(
            "Usage: python3 build.py linux-x64|darwin-arm64|darwin-x64 /path/to/empty-workdir"
        )
    target = sys.argv[1]
    work = Path(sys.argv[2]).resolve()
    if work.is_relative_to(here.parents[2]):
        sys.exit("Use a working directory outside the source checkout")
    work.mkdir(parents=True, exist_ok=True)
    os.chdir(work)
    if Path(target).exists():
        sys.exit("Target already exists. Use a fresh directory.")
    download(("win.zip", assets["win.zip"]))
    needed = {str(archive_name(package)) for package in packages(target).values()}
    needed.add("electron-v44.11.5-" + target + ".zip")
    inputs = {name: assets[name] for name in needed}
    inputs.update({digest: (url, digest) for url, digest in sources(target)})
    with ThreadPoolExecutor(5) as pool:
        list(pool.map(download, inputs.items()))
    build(target)
    subprocess.run(["bash", str(here / "pack.sh"), target], check=True)


if __name__ == "__main__":
    main()
