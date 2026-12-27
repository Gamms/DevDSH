# Build DevDSH from source

English | [中文](README.zh.md)

[Русский](README.ru.md) · [First steps](../../README.md) · **Build** · [Configuration](../configuration/README.md) · [58 extensions](../extensions/README.md) · [Updates and troubleshooting](../maintenance/README.md)

Target platform is Windows x64. The [DeepSeek Harness 0.4.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.4.0-rc.1) core is a release candidate. Web needs steps 1–3. Desktop, the test suite and portable packaging also need step 4.

## 1. Check your tools

The tested toolchain uses Node.js 24.22.3 with npm, pnpm 11.28.5, .NET SDK 10.0.405, Git and tar.exe. Use PowerShell and a short, writable path on NTFS. Installation requires network access. Check that each command succeeds before continuing.

```powershell
node --version
npm.cmd --version
pnpm.cmd --version
git --version
dotnet --list-sdks
Get-Command tar.exe
```

## 2. Install dependencies and build the core

Run the first two commands in the parent directory. If you already have the sources, open the repository root containing `pnpm-lock.yaml` and start with `pnpm.cmd install`. Run all remaining commands there. pnpm installs the core dependencies. npm uses a separate `local-dev/package-lock.json` for extensions.

```powershell
git clone https://github.com/Gamms/DevDSH.git
Set-Location DevDSH
pnpm.cmd install --frozen-lockfile
npm.cmd ci --prefix local-dev --workspaces=false --ignore-scripts
pnpm.cmd run build
```

## 3. Prepare OPS and Niubash

Git excludes the native OPS files. Extract the Windows components from the `dsh-ops@0.5.11` npm package into a temporary directory. The provisioning script checks the worker binary and the Niubash file inventory.

```powershell
$stage = Join-Path $env:TEMP ("devdsh-ops-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $stage | Out-Null
npm.cmd pack dsh-ops@0.5.11 --ignore-scripts --pack-destination $stage
tar.exe -xf "$stage/dsh-ops-0.5.11.tgz" -C $stage package/runtime/win32-x64
$ops = Join-Path $stage 'package/runtime/win32-x64'
.\local-dev\waves\admin\provision-runtime.ps1 -RuntimeSource $ops -NiubashSource (Join-Path $ops 'niubash')
```

Look for `Validated 1 native runtime(s)`. Run `.\harness-web.cmd` to start Web and open the URL printed in the terminal. Press **Ctrl+C** to stop the server before continuing.

## 4. Prepare Desktop

Close Desktop. Install Electron, generate the application project and prepare its primary runtime.

```powershell
node apps/desktop/node_modules/electron/install.js
pnpm.cmd --dir apps/desktop exec tsx scripts/dev.ts --skip-build --project-only
pnpm.cmd --dir apps/desktop exec tsx scripts/prepare-primary-runtime.ts
```

For a complete Web and Desktop build, both checks should return `True`. Start Desktop with `.\harness-desktop.cmd`. Continue to [your first session](../../README.md).

```powershell
Test-Path .\apps\cli\lib\bin.js
Test-Path .\apps\desktop\.desktop-build\targets\win-x64\runtime\primary-runtime\runtime.json
```

## Verify the build

Open a separate PowerShell window at the repository root. The commands create a temporary profile and prepare module links. The tests need no provider credentials. Close this window afterward so your next launch uses your usual directories.

```powershell
$check = Join-Path $env:TEMP ("devdsh-check-" + [guid]::NewGuid())
$env:DSH_HOME = Join-Path $check 'home'
$env:DEVDSH_DESKTOP_ROOT = Join-Path $check 'desktop'
$env:DEVDSH_EXTENSIONS = (Resolve-Path .\local-dev).Path
node local-dev/prepare.mjs
npm.cmd --prefix local-dev --workspaces=false test
node local-dev/waves/admin/smoke.mjs
.\local-dev\node_modules\.bin\openspec.cmd validate port-workspace-tools --strict
pnpm.cmd exec vitest run scripts/build.spec.ts
git diff --check
```

The tests cover both profiles, Freehand and portable upgrades. The OPS smoke test runs the native worker. OpenSpec validates the structure of `port-workspace-tools`. For failures, see [troubleshooting](../maintenance/README.md).

## Create a portable folder

After the full build, close both clients. Packaging requires the prepared Desktop runtime, Computer Use and window capture components. In a fresh PowerShell window at the repository root, create a sibling release folder. Use a new folder name and a unique release ID.

Install Visual Studio Build Tools with MSVC x64 and the Windows SDK for the window capture helper. In PowerShell, load the developer environment with the following commands. In an existing x64 Developer PowerShell, run only the last command.

```powershell
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vs) { throw "Install the MSVC x64 build tools and Windows SDK" }
Import-Module "$vs\Common7\Tools\Microsoft.VisualStudio.DevShell.dll"
Enter-VsDevShell -VsInstallPath $vs -SkipAutomaticLocation -DevCmdArguments '-arch=x64 -host_arch=x64'
pnpm.cmd --dir packages/computer-use/app-cast run build:native
```

After `app-cast: built` appears, package the files. The packager writes a checksum manifest and includes offline guides in all three languages.

```powershell
$id = "win-" + (Get-Date -Format yyyyMMdd-HHmmss)
$out = Join-Path (Split-Path -Parent $PWD.Path) "DevDSH-$id"
node local-dev/portable/build.mjs $out $id
if ($LASTEXITCODE -ne 0) { throw "Portable build failed" }
& (Join-Path $out "manage.cmd") verify
```

Check for `files verified` in the output of `manage.cmd`. Test startup on a separate copy. Archive the clean release before first use to keep `data`, `backups` and credentials out of the archive. See [updates and rollback](../maintenance/README.md).
