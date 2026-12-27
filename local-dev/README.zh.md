# 适用于 Windows x64 的 DevDSH

[English](README.md) | 中文

[Русский](README.ru.md) · **快速入门** · [构建](guides/setup/README.zh.md) · [配置](guides/configuration/README.zh.md) · [58 个扩展](guides/extensions/README.zh.md) · [更新与排错](guides/maintenance/README.zh.md)

DevDSH 基于 DeepSeek Harness 0.4.0-rc.1，提供 Web 和桌面客户端，包含 58 个扩展。首次使用时，可以打开本地项目，询问代码的用途，再核对智能体引用的文件。

## 选择启动方式

| 现有文件 | 首先执行 | Web | 桌面端 |
| --- | --- | --- | --- |
| Git 克隆或 GitHub 源码压缩包 | [构建项目](guides/setup/README.zh.md) | `.\harness-web.cmd` | `.\harness-desktop.cmd` |
| 包含 `current.txt` 和 `versions\` 的便携版目录 | 运行 `.\manage.cmd verify` | `.\DevDSH-Web.cmd` | `.\DevDSH-Desktop.cmd` |

在源码或便携版的根目录中用 PowerShell 运行命令。Web 会在终端输出带有临时令牌的登录链接。请在本机浏览器中打开，并妥善保管该链接。在同一终端按 **Ctrl+C** 可停止 Web 服务。桌面端会打开独立的 Electron 窗口。

## 第一次会话

1. 打开模型设置，通过账户登录或 API 密钥连接服务提供商，然后从列表中选择模型。Web 和桌面端分别保存设置与聊天记录。
2. 打开项目目录，在标准模式下新建会话。使用 `/preflight` 确认工作区。一般任务使用 `/project-preset general`，开发任务使用 `/project-preset development`。
3. 输入 `/mode ask`，然后询问“请在 README 中找到启动命令，并指出定义该命令的文件。保持项目不变。” 对照实际文件检查回答。调用模型可能消耗服务商的额度。
4. 用 `/mode plan` 规划工作。在切换到 `/mode build` 前，检查当前分支和修改权限。每条命令单独发送到会话中。

## Freehand

在本地项目中**新建会话**，从智能体模式菜单中选择 **Freehand**。已有会话保留原模式。模型仅使用 `pwsh` 工具，自行编辑上下文，并在每一步后查看上下文大小。Harness 的权限设置仍然有效。如果无法使用该终端，执行会停止。

第一次请求后，请检查项目中的 `.freehand/<session-id>/context.json`。其中可能包含消息和命令输出。即使插件创建了本地 `.gitignore`，也请在提交代码或分发压缩包前排除 `.freehand/`。切换项目时请新建会话。暂不支持指向项目外部的上下文和图片链接。

此版本适配了 [Freehand 0.1.2](https://github.com/overboming/dsh-freehand/tree/v0.1.2)。服务商提供计价信息时会显示费用。需要使用技能、子智能体或 OpenSpec 时，请选择标准模式。

## 从任务到 OpenSpec 变更

在标准会话中打开目标仓库。已有项目运行 `/openspec status`。新项目可用 `/openspec init` 创建所需文件。在右侧 OpenSpec 面板中查看变更列表。

1. 用 `/opsx-explore <topic>` 分析任务，再用 `/opsx-propose <description>` 创建提案。也可以提供工单链接。
2. 使用 `/openspec select <change>` 选择变更。通过 `/opsx-update <change>` 完善文档，再用 `/openspec validate <change>` 校验结构。
3. 提案通过后运行 `/opsx-apply <change>`。对照 `tasks.md` 和项目测试检查结果。`/opsx-apply-all` 可依次处理多个变更。
4. 用 `/opsx-sync <change>` 同步需求。验收后运行 `/opsx-archive <change>` 归档。归档时也会检查同步状态。

请用实际值替换尖括号内的参数。智能体命令需要配置模型。本地 CLI 可独立校验文件结构。找不到命令时，请参阅[排错指南](guides/maintenance/README.zh.md)。
