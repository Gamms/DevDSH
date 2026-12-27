# Windows x64 便携版 DevDSH

[English](README.md) | 中文

[Русский](README.ru.md)

本指南适用于包含 `current.txt`、`manage.cmd` 和 `versions\` 的目录。若下载的是源码，请参阅[构建指南](https://github.com/Gamms/DevDSH#devdsh)。

## 校验并启动

1. 核对压缩包的 SHA-256 与可信来源提供的校验值。将其解压到路径较短、可写的新 NTFS 目录。扩展依赖目录联接。
2. 在解压目录打开 PowerShell 并执行校验。该命令按清单检查当前版本的文件。若校验失败，请将可信压缩包重新解压到其他目录。

```powershell
.\manage.cmd verify
```

出现 `files verified` 后，运行 `.\DevDSH-Desktop.cmd` 启动 Electron，或运行 `.\DevDSH-Web.cmd` 启动 Web。请在本机打开终端打印的链接，其中包含临时令牌。按 **Ctrl+C** 可停止 Web 服务。请在两个客户端中分别配置模型服务商。

## 数据与帮助

Web 默认使用 `data\home`，桌面端默认使用 `data\desktop`。用 `DEVDSH_DATA_ROOT` 更改公共目录，也可以通过 `DSH_HOME` 和 `DEVDSH_DESKTOP_ROOT` 分别指定路径。请把这些目录放在 `versions` 之外，并妥善保管 `data` 和 `backups`。

从 `current.txt` 获取当前版本标识。打开 `versions\<id>\local-dev\README.zh.md` 查看配置、Freehand、OpenSpec 和扩展目录。Git 操作需要安装 Git。记忆服务、ACP 适配器和语言服务器需要单独配置。

## 更新

关闭两个客户端。另行备份数据，将新版本解压到当前目录旁，并在新目录中执行校验。在**旧目录**运行以下命令，把 `..\DevDSH-next` 换成含 `current.txt` 的新版本目录。请保持启动客户端时的路径变量不变。

```powershell
.\manage.cmd update "..\DevDSH-next"
.\manage.cmd verify
```

更新程序会校验并复制新版本，将配置快照保存在 `backups\<id>`，然后更新 `current.txt`。继续使用旧目录中的启动脚本。请保留 `versions` 中的旧版本以便回滚。

## 回滚

关闭客户端并使用相同的配置路径。在执行更新的目录中运行回滚命令。系统会恢复旧版本及更新前的配置快照。

```powershell
.\manage.cmd rollback
.\manage.cmd verify
```

更新后的数据会单独保存在备份中的 `after-…` 目录里。若配置位于其他驱动器，则保存在其旁边。请记下 `Restored` 输出的路径，核对两个客户端的会话列表后再处理旧备份。
