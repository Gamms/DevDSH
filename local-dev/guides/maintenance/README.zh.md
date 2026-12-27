# 更新、备份与排错

[English](README.md) | 中文

[Русский](README.ru.md) · [快速入门](../../README.zh.md) · [构建](../setup/README.zh.md) · [配置](../configuration/README.zh.md) · [58 个扩展](../extensions/README.zh.md) · **更新与排错**

请先确认安装方式。若目录中包含 `current.txt` 和 `manage.cmd`，请使用[便携版说明](https://github.com/Gamms/DevDSH/tree/main/local-dev/portable)。Git 工作副本请按下列步骤操作。更改前请结束正在执行的任务并关闭两个客户端。

## 备份数据

1. 确认[两个客户端的数据目录](../configuration/README.zh.md)，注意 `DSH_HOME`、`DEVDSH_DESKTOP_ROOT` 和 `DEVDSH_DATA_ROOT` 的覆盖设置。备份完整的桌面端目录，包括 `home` 和 `browser`。
2. 在项目外另存备份。选择能保留 NTFS 目录联接的备份工具。确认新版本可用前，请保留原安装目录。
3. 检查备份中是否包含设置、会话和数据库。Freehand 上下文位于工作项目的 `.freehand/` 目录。如需恢复，请单独备份。不要将备份提交到 Git 或共享压缩包。

## 更新 Git 工作副本

在项目根目录打开 PowerShell，检查工作区并记录当前提交标识。

```powershell
git status --short --branch
git rev-parse HEAD
git remote get-url origin
```

若当前分支为跟踪 `Gamms/DevDSH` 的 `main` 且工作区干净，可获取更新。若有本地修改或分支已分叉，请保留当前分支，在单独的克隆中测试更新。

```powershell
git pull --ff-only
```

从安装依赖开始重新执行[构建步骤](../setup/README.zh.md)，包括准备 OPS 和桌面端。若使用源码 ZIP，请解压到独立目录并执行相同步骤。先使用临时配置验证，再以原路径启动两个客户端，检查聊天历史、模型选择，以及新会话中的 Freehand 选项。

如需恢复到已记录的提交，请在独立目录构建该版本。关闭客户端并单独保存更新后产生的数据。恢复更新前的配置备份，并使用对应版本的应用。旧内核可能无法读取新版会话文件。

## 用独立配置测试启动

在已构建的项目根目录另开 PowerShell 窗口，启动 Web。端口 `0` 让系统选择可用的本地端口。这些设置只对当前进程及其子进程生效。

```powershell
$check = Join-Path $env:TEMP ("devdsh-check-" + [guid]::NewGuid())
$env:DSH_HOME = Join-Path $check 'home'
$env:DEVDSH_DESKTOP_ROOT = Join-Path $check 'desktop'
.\harness-web.cmd --host 127.0.0.1 --port 0
```

打开终端中的链接。空白聊天列表属于正常现象。按 **Ctrl+C** 停止 Web，在同一窗口运行 `.\harness-desktop.cmd` 检查桌面端。关闭测试客户端和 PowerShell。若只有原配置出现故障，请对照备份检查配置和扩展路径。

## 常见问题

| 现象 | 排查方法 |
| --- | --- |
| `Build DevDSH first` | 根目录下缺少 `apps\cli\lib\bin.js`。检查 `pnpm.cmd run build` 的结果。 |
| `Desktop runtime missing` 或 `Desktop/runtime mismatch` | 更新内核后重新执行构建第 4 步。应用版本必须与 `runtime.json` 中的版本相同。 |
| `Invalid OPS payload` | 重新执行第 3 步准备 OPS，然后运行 `node local-dev/waves/admin/smoke.mjs`。 |
| `Package conflict` | 检查包路径及配置中的 `.devdsh-extensions` 文件。若名称已被其他包占用，请使用独立配置并保留原目录。 |
| `Invalid DevDSH extension markers` | 备份后与 `.bak` 比较。恢复一对顺序正确的标记，并保留区块外的自定义内容。 |
| `Invalid role or provider/model` | 检查 `devdsh-models.json` 中的角色名称和不含空格的 `provider/model` 格式。 |
| 缺少 Freehand | 在本地目录新建会话并检查模式菜单。使用对应的 DevDSH 启动脚本重启客户端，让脚本准备配置。 |
| 以前的会话消失 | 检查当前客户端和配置路径。修改设置前请先对照备份。 |
| 会话搜索失败 | 关闭客户端，先核对 `DSH_SESSION_QUERY_DB`。将 `session-query.sqlite` 及存在的 `-wal` 和 `-shm` 文件一起移到备份目录。下次搜索将重建索引。原始会话保存在 `sessions`。 |

可用 `/netcheck offline` 和 `/long-operations` 诊断问题。使用 `/openwhispr status` 检查语音输入。`/install-openwhispr` 通过 WinGet 安装应用。报告问题时请附上版本、客户端、执行的命令和首条错误。请先移除令牌、登录链接、私有路径和会话文本。
