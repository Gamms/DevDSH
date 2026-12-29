# DevDSH

**电脑上的 AI 开发团队。** 在浏览器中或独立窗口里打开代码库，让智能体分析代码并与你确认计划。你可以让一个模型负责实现，另一个模型负责审查。

DevDSH 基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)，在便携包中提供 Web、桌面客户端和 58 个扩展。

[![Windows x64](local-dev/downloads/win-x64.svg)](https://github.com/Gamms/DevDSH/releases/download/v0.4.0-rc.1/DevDSH-0.4.0-rc.1-win-x64.zip) [![Linux x64](local-dev/downloads/linux-x64.svg)](https://github.com/Gamms/DevDSH/releases/download/v0.4.0-rc.1/DevDSH-0.4.0-rc.1-linux-x64.tar.gz) [![macOS · Apple Silicon](local-dev/downloads/macos-arm64.svg)](https://github.com/Gamms/DevDSH/releases/download/v0.4.0-rc.1/DevDSH-0.4.0-rc.1-macos-arm64.tar.gz) [![macOS · Intel](local-dev/downloads/macos-x64.svg)](https://github.com/Gamms/DevDSH/releases/download/v0.4.0-rc.1/DevDSH-0.4.0-rc.1-macos-x64.tar.gz)

[0.4.0-rc.1 发行版和 SHA-256](https://github.com/Gamms/DevDSH/releases/tag/v0.4.0-rc.1) · [所有版本](https://github.com/Gamms/DevDSH/releases)

[English](README.md) | 中文

DevDSH 将 Web、桌面客户端和 58 个扩展打包，支持 AI 辅助开发。[英文快速入门](https://github.com/Gamms/DevDSH/blob/main/local-dev/README.md)

## 安装和启动

选择系统对应的压缩包，核对 SHA-256 后解压至可写的新目录。已包含 Node.js、Electron 和 OpenSpec。在含有 `current.txt` 的 `DevDSH` 目录打开终端。

| 系统 | 桌面 | 浏览器 |
| --- | --- | --- |
| Windows x64 | `.\DevDSH-Desktop.cmd` | `.\DevDSH-Web.cmd` |
| Linux x64 (glibc) | `./DevDSH-Desktop.sh` | `./DevDSH-Web.sh` |
| macOS (Apple Silicon 或 Intel) | `./DevDSH-Desktop.command` | `./DevDSH-Web.command` |

- **Windows** — 使用 NTFS 上的短路径。首次运行前，在 PowerShell 中执行 `.\manage.cmd verify`。
- **Linux** — 解压 `.tar.gz` 时保留符号链接和权限。以普通用户身份启动。桌面端需要图形环境和 Electron 系统库。
- **macOS** — M 系列芯片请选择 Apple Silicon，Intel 处理器请选择 Intel。两个实验版本均已检查架构和文件结构，尚未在 Mac 上运行验证。DevDSH 未对其签名，也未通过 Apple 公证。

使用 Web 时请在本机打开终端中的私密链接。链接含有临时令牌。按 **Ctrl+C** 停止服务。

## 第一个任务

1. 在设置中通过账号或 API 密钥连接提供商并选择模型。费用由提供商决定。打开项目文件夹，新建标准模式对话。
2. 执行 `/preflight` 和 `/mode ask`，尝试下方请求。
3. 使用 `/mode plan` 审核计划，确认分支后通过 `/mode build` 开始修改。检查 Git 差异和测试结果。

> 找到应用读取配置的位置。列出文件，解释配置出错时会发生什么，并建议一个测试。暂时不要修改代码。

## 包含的功能

| 任务 | DevDSH 的用法 |
| --- | --- |
| 团队分工 | 给调研、开发、测试和审查分配模型，最多可比较六种方案。 |
| 从工单到代码 | 连接 Jira、Bitrix24 或 YouTrack，通过 OpenSpec 整理需求、确认步骤并逐项检查。 |
| 继续项目 | 搜索聊天，使用项目日志或导入上下文。外部记忆需要单独连接服务器。 |
| 检查结果 | 查看 Git 历史、语言服务器诊断、检查点和各模型的令牌用量。 |
| 使用自己的工具 | 连接 MCP、技能和外部 ACP 智能体。通过 Telegram 私聊管理会话。 |

集成服务需单独配置。

## 两种工作模式

**标准模式**支持团队、技能和 OpenSpec。在已有项目中执行 `/openspec status`。通过 `/opsx-explore` 描述问题，再用 `/opsx-propose` 创建提案。批准后执行 `/opsx-apply`。

**Freehand** 在新建对话时选择。模型只使用一个工具，Windows 上是 PowerShell，Linux 和 macOS 上是 Bash。它自行编辑 `.freehand/<session-id>/context.json`，你可查看下一次请求的上下文。请勿将 `.freehand/` 提交至 Git 或放入共享压缩包。

## 数据和升级

Web 和桌面端分别使用 `data/home` 和 `data/desktop`。请分别连接模型。升级前关闭两个客户端，备份 `data`，将新版本解压至独立目录。请勿公开配置文件和密钥。

## 指南

| 章节 | 语言 |
| --- | --- |
| 快速入门和 OpenSpec | [RU](local-dev/README.ru.md) · [中文](local-dev/README.zh.md) |
| 模型、记忆和工单 | [RU](local-dev/guides/configuration/README.ru.md) · [中文](local-dev/guides/configuration/README.zh.md) |
| 58 个扩展 | [RU](local-dev/guides/extensions/README.ru.md) · [中文](local-dev/guides/extensions/README.zh.md) |
| Windows 升级与回滚 | [RU](local-dev/portable/README.ru.md) · [中文](local-dev/portable/README.zh.md) |
| 故障排除 | [RU](local-dev/guides/maintenance/README.ru.md) · [中文](local-dev/guides/maintenance/README.zh.md) |
| 从源码构建 Windows 版本 | [RU](local-dev/guides/setup/README.ru.md) · [中文](local-dev/guides/setup/README.zh.md) |

## 开发者

DevDSH 的扩展、配置、打包脚本和测试位于 [local-dev](local-dev/)。[Linux 和 macOS 打包脚本](local-dev/portable/unix/build.py) 使用校验过 SHA-256 的发行文件和各平台原生组件。本发行版基于 DeepSeek Harness 0.4.0-rc.1，内核版本和文件名保留了 `rc.1`。

在 Linux 上打包需要 Python 3.10+、Bash、curl、GNU tar、gzip 和网络连接。从仓库根目录执行以下命令，压缩包及校验和将保存在 `$work` 中。脚本从已发布的 ZIP 读取通用模块，下载对应平台的依赖并在解压前验证文件。

```bash
work=$(mktemp -d)
python3 -B local-dev/portable/unix/build.py linux-x64 "$work"
python3 -B local-dev/portable/unix/build.py darwin-arm64 "$work"
python3 -B local-dev/portable/unix/build.py darwin-x64 "$work"
python3 -B local-dev/portable/unix/test_build.py "$work"
```

[上游项目](https://github.com/deepseek-ai/deepseek-harness) · [Freehand](https://github.com/overboming/dsh-freehand/tree/v0.1.2) · [MIT 许可](LICENSE) · [第三方组件](THIRD_PARTY_NOTICES.md)
