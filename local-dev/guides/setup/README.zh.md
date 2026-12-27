# 从源码构建 DevDSH

[English](README.md) | 中文

[Русский](README.ru.md) · [快速入门](../../README.zh.md) · **构建** · [配置](../configuration/README.zh.md) · [58 个扩展](../extensions/README.zh.md) · [更新与排错](../maintenance/README.zh.md)

目标平台为 Windows x64。内核 [DeepSeek Harness 0.4.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.4.0-rc.1) 是候选发布版。Web 需要完成第 1–3 步。桌面端、完整测试和便携版打包还需要完成第 4 步。

## 1. 检查工具

已验证的工具包括附带 npm 的 Node.js 24.22.3、pnpm 11.28.5、.NET SDK 10.0.405、Git 和 tar.exe。请在 PowerShell 中操作，选择 NTFS 上路径较短且可写的目录。安装时需要联网。请确认每条命令成功后再继续。

```powershell
node --version
npm.cmd --version
pnpm.cmd --version
git --version
dotnet --list-sdks
Get-Command tar.exe
```

## 2. 安装依赖并构建内核

在上级目录中运行前两条命令。若已有源码，请进入含 `pnpm-lock.yaml` 的项目根目录，从 `pnpm.cmd install` 开始。后续命令都在该根目录运行。pnpm 安装内核依赖，npm 通过独立的 `local-dev/package-lock.json` 安装扩展依赖。

```powershell
git clone https://github.com/Gamms/DevDSH.git
Set-Location DevDSH
pnpm.cmd install --frozen-lockfile
npm.cmd ci --prefix local-dev --workspaces=false --ignore-scripts
pnpm.cmd run build
```

## 3. 准备 OPS 和 Niubash

Git 仓库中不包含 OPS 原生文件。从 npm 包 `dsh-ops@0.5.11` 中提取 Windows 组件到临时目录。配置脚本会检查工作进程的可执行文件和 Niubash 文件清单。

```powershell
$stage = Join-Path $env:TEMP ("devdsh-ops-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $stage | Out-Null
npm.cmd pack dsh-ops@0.5.11 --ignore-scripts --pack-destination $stage
tar.exe -xf "$stage/dsh-ops-0.5.11.tgz" -C $stage package/runtime/win32-x64
$ops = Join-Path $stage 'package/runtime/win32-x64'
.\local-dev\waves\admin\provision-runtime.ps1 -RuntimeSource $ops -NiubashSource (Join-Path $ops 'niubash')
```

成功后应看到 `Validated 1 native runtime(s)`。运行 `.\harness-web.cmd` 启动 Web，打开终端输出的链接。继续下一步前按 **Ctrl+C** 停止服务。

## 4. 准备桌面端

关闭桌面端。安装 Electron，生成应用项目并准备主运行时。

```powershell
node apps/desktop/node_modules/electron/install.js
pnpm.cmd --dir apps/desktop exec tsx scripts/dev.ts --skip-build --project-only
pnpm.cmd --dir apps/desktop exec tsx scripts/prepare-primary-runtime.ts
```

完整构建 Web 和桌面端后，两项检查都应返回 `True`。运行 `.\harness-desktop.cmd` 启动桌面端，然后参阅[第一次会话](../../README.zh.md)。

```powershell
Test-Path .\apps\cli\lib\bin.js
Test-Path .\apps\desktop\.desktop-build\targets\win-x64\runtime\primary-runtime\runtime.json
```

## 验证构建

在项目根目录另开一个 PowerShell 窗口。以下命令会创建临时配置并准备模块链接。测试无需服务商密钥。完成后关闭该窗口，以便下次启动时使用原来的目录。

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

测试涵盖两个客户端的配置、Freehand 和便携版升级。OPS 冒烟测试会运行原生工作进程。OpenSpec 校验 `port-workspace-tools` 的结构。如有错误，请参阅[排错指南](../maintenance/README.zh.md)。

## 创建便携版目录

完整构建后关闭两个客户端。打包需要已准备好的桌面运行时、Computer Use 和窗口捕获组件。在项目根目录新开 PowerShell 窗口，在同级目录中创建发行版。请使用新目录名和唯一版本标识。

窗口捕获组件需要安装带有 MSVC x64 和 Windows SDK 的 Visual Studio Build Tools。使用以下命令在 PowerShell 中加载开发环境。如果已在 x64 Developer PowerShell 中，只需执行最后一条命令。

```powershell
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vs) { throw "Install the MSVC x64 build tools and Windows SDK" }
Import-Module "$vs\Common7\Tools\Microsoft.VisualStudio.DevShell.dll"
Enter-VsDevShell -VsInstallPath $vs -SkipAutomaticLocation -DevCmdArguments '-arch=x64 -host_arch=x64'
pnpm.cmd --dir packages/computer-use/app-cast run build:native
```

出现 `app-cast: built` 后即可打包。打包脚本会生成校验清单，并附带三种语言的离线指南。

```powershell
$id = "win-" + (Get-Date -Format yyyyMMdd-HHmmss)
$out = Join-Path (Split-Path -Parent $PWD.Path) "DevDSH-$id"
node local-dev/portable/build.mjs $out $id
if ($LASTEXITCODE -ne 0) { throw "Portable build failed" }
& (Join-Path $out "manage.cmd") verify
```

确认 `manage.cmd` 输出 `files verified`。用单独的副本测试启动。在首次正式运行前压缩干净的发行目录，以免将 `data`、`backups` 和凭据打包。另请参阅[更新与回滚](../maintenance/README.zh.md)。
