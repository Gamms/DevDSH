# DevDSH 扩展目录

[English](README.md) | 中文

[Русский](README.ru.md) · [快速入门](../../README.zh.md) · [构建](../setup/README.zh.md) · [配置](../configuration/README.zh.md) · **58 个扩展** · [更新与排错](../maintenance/README.zh.md)

源码中包含 58 个包。名称和版本取自各自的 `package.json`。一个包可以注册多个服务。部分功能需要单独[配置](../configuration/README.zh.md)。

## 项目、模型与协作 (21)

| 包 | 版本 | 用途 |
| --- | --- | --- |
| [`dev-connect`](../../plugins/dev-connect/) | `1.0.0` | 按需连接 ACP 智能体、本地 Webhook 和 Telegram 摘要。 |
| [`dev-memory`](../../plugins/dev-memory/) | `0.1.0` | 搜索记忆、导入上下文并压缩会话。记忆服务需单独启动。 |
| [`dev-models`](../../plugins/dev-models/) | `0.1.0` | 为任务和审查分配模型。 |
| [`dev-project`](../../plugins/dev-project/) | `0.1.0` | 按需启用项目日志，在分支中继续工作。 |
| [`dev-teams`](../../plugins/dev-teams/) | `1.0.0` | 管理访问模式和智能体之间的任务交接。 |
| [`dev-workspace`](../../plugins/dev-workspace/) | `1.0.0` | 项目预设、运行前检查和诊断。 |
| [`dsh-agent-compare`](../../plugins/dsh-agent-compare/) | `4.1.0` | 比较最多六种方案。每次运行都可能消耗模型额度。 |
| [`dsh-agent-message`](../../plugins/dsh-agent-message/) | `1.6.7` | 在同一进程的会话之间发送消息并跟踪送达状态。 |
| [`dsh-context`](../../plugins/dsh-context/) | `0.100.1` | 显示上下文用量，按缓存价格估算费用。 |
| [`dsh-llm-fallbacks`](../../plugins/dsh-llm-fallbacks/) | `0.4.1` | 主路由失败时尝试备用模型。 |
| [`dsh-openspec-workflow`](../../plugins/dsh-openspec-workflow/) | `0.1.0` | OpenSpec 变更面板与命令，内含 CLI 1.12.0。 |
| [`dsh-plugin-atlassian`](../../plugins/dsh-plugin-atlassian/) | `0.1.0` | 通过 OAuth 连接 Jira 和 Confluence。 |
| [`dsh-plugin-subscriptions`](../../plugins/dsh-plugin-subscriptions/) | `0.8.0` | 连接服务商并管理可用模型。 |
| [`dsh-quality-review`](../../plugins/dsh-quality-review/) | `0.1.0` | 按需使用模型复核回答。 |
| [`dsh-routing-suite`](../../plugins/dsh-routing-suite/) | `0.1.2` | 为请求选择响应策略。 |
| [`@jiesou/dsh-stream-rules`](../../plugins/dsh-stream-rules/) | `0.1.13` | 提示 PowerShell 错误和 TypeScript 路径大小写问题。 |
| [`@shengsheng/dsh-taskboard`](../../plugins/dsh-taskboard/) | `0.1.9` | 任务看板、卡片、运行历史和工单导入。 |
| [`dsh-telegram`](../../plugins/dsh-telegram/) | `0.5.0` | 从机器人私聊中管理会话，需配置用户白名单。 |
| [`dsh-tokenledger`](../../plugins/dsh-tokenledger/) | `0.1.0` | 本地统计令牌用量，默认关闭与服务商的后台对账。 |
| [`dsh-vision-router`](../../plugins/dsh-vision-router/) | `3.1.1` | 处理图片。识别功能需要可用的本地服务商。 |
| [`dsh-selection-ask`](../../plugins/selection-ask/) | `0.1.1` | 在消息草稿中引用选中的文本。 |

## 管理工具 (6)

| 包 | 版本 | 用途 |
| --- | --- | --- |
| [`dsh-open-in-agent`](../../waves/admin/dsh-open-in-agent/) | `0.1.0` | 在项目终端启动已安装的 CLI，使用前请检查其权限。 |
| [`dsh-ops`](../../waves/admin/dsh-ops/) | `0.5.11` | 原生文件操作和 Niubash，需要先准备运行时。 |
| [`dsh-relay`](../../waves/admin/dsh-relay/) | `0.5.1` | 中继访问，默认关闭。 |
| [`dsh-remote`](../../waves/admin/dsh-remote/) | `1.5.0` | 手动连接 SSH 工作区，遥测已关闭。 |
| [`dsh-ru-pii`](../../waves/admin/dsh-ru-pii/) | `0.1.0` | 按需对个人信息脱敏，启用后会阻止媒体附件。 |
| [`dsh-web-launcher`](../../waves/admin/dsh-web-launcher/) | `0.3.2` | 从应用启动 Web 界面。 |

## 开发工具 (10)

| 包 | 版本 | 用途 |
| --- | --- | --- |
| [`craft-mermaid`](../../waves/dev/craft-mermaid/) | `1.0.0` | 绘制 Mermaid 图表。 |
| [`dsh-browser`](../../waves/dev/dsh-browser/) | `0.1.0` | 自动操作兼容的浏览器。 |
| [`dsh-checkpoint-rewind`](../../waves/dev/dsh-checkpoint-rewind/) | `0.6.52` | 创建检查点并回到早期状态。 |
| [`@linxin666/dsh-client-ui-git-graph`](../../waves/dev/dsh-client-ui-git-graph/) | `0.4.14` | 查看本地 Git 分支和提交历史。 |
| [`@jiaoqsh/dsh-document`](../../waves/dev/dsh-document/) | `0.1.3` | 用 `read_document` 提取文档内容。 |
| [`dsh-free-search`](../../waves/dev/dsh-free-search/) | `0.9.92` | 向选定的外部服务商发送搜索请求。默认使用 Bing，区域为 ru-RU。 |
| [`dsh-freehand`](../../waves/dev/dsh-freehand/) | `0.1.2` | 提供一个终端工具和可编辑上下文文件的智能体预设。 |
| [`dsh-lsp-actions`](../../waves/dev/dsh-lsp-actions/) | `0.5.40` | 开发模式下通过配置好的语言服务器诊断代码。 |
| [`dsh-mcp-manager`](../../waves/dev/dsh-mcp-manager/) | `0.6.0` | 配置 MCP 服务器并管理连接。 |
| [`dsh-open-in-vscode`](../../waves/dev/dsh-open-in-vscode/) | `0.1.6` | 使用已安装的 VS Code 打开项目目录。 |

## 界面 (21)

| 包 | 版本 | 用途 |
| --- | --- | --- |
| [`dock-base`](../../waves/ui/dock-base/) | `0.1.2` | 布局工作区面板。 |
| [`dock-files`](../../waves/ui/dock-files/) | `0.2.0` | 浏览当前项目的文件。 |
| [`dsh-activity-pane`](../../waves/ui/dsh-activity-pane/) | `0.4.0` | 查看运行中的会话和等待回答的请求。 |
| [`dsh-always-status-bar`](../../waves/ui/dsh-always-status-bar/) | `0.1.0` | 持续显示消息状态栏。 |
| [`@changfenhuang/dsh-annotation`](../../waves/ui/dsh-annotation/) | `1.4.11` | 批注回答中的选段。 |
| [`dsh-better-sidebar`](../../waves/ui/dsh-better-sidebar/) | `0.18.0` | 包含文件浏览器、编辑器和终端的侧栏。 |
| [`@linxin666/dsh-client-ui-message-edit`](../../waves/ui/dsh-client-ui-message-edit/) | `0.4.18` | 编辑纯文本用户消息。 |
| [`dsh-composer-history`](../../waves/ui/dsh-composer-history/) | `0.8.35` | 调取消息输入历史。 |
| [`@dsh-external/dsh-drop-to-path`](../../waves/ui/dsh-drop-to-path/) | `0.1.1` | 通过拖放或粘贴文件插入路径。 |
| [`dsh-effort-slider`](../../waves/ui/dsh-effort-slider/) | `1.3.4` | 调整支持该选项的模型的推理强度。 |
| [`dsh-file-mentions`](../../waves/ui/dsh-file-mentions/) | `1.2.4` | 通过回答中的路径打开文件和目录。 |
| [`@changfenhuang/dsh-genui`](../../waves/ui/dsh-genui/) | `0.22.0` | 在回答中显示交互组件，已关闭用量收集和上报。 |
| [`dsh-gui-customization`](../../waves/ui/dsh-gui-customization/) | `0.6.5` | 自定义界面与主题。 |
| [`dsh-keyword-searcher`](../../waves/ui/dsh-keyword-searcher/) | `0.1.5` | 对本地会话执行全文检索。 |
| [`dsh-notification`](../../waves/ui/dsh-notification/) | `0.2.0` | 在工作完成或需要回复时发出通知。 |
| [`dsh-openwhispr`](../../waves/ui/dsh-openwhispr/) | `0.1.0` | 通过单独安装的应用输入语音。 |
| [`dsh-plan-note`](../../waves/ui/dsh-plan-note/) | `0.1.2` | 批准计划前对选中部分提出意见。 |
| [`dsh-skill-mcp-panel`](../../waves/ui/dsh-skill-mcp-panel/) | `2.1.0` | 在侧栏中查看技能和 MCP 服务器。 |
| [`dsh-sleep-send`](../../waves/ui/dsh-sleep-send/) | `1.2.3` | 定时发送消息。 |
| [`@vlln/dsh-task-status`](../../waves/ui/dsh-task-status/) | `0.3.1` | 在输入框上方显示后台任务进度。 |
| [`dsh-turn-navigator`](../../waves/ui/dsh-turn-navigator/) | `0.5.0` | 在长会话的各轮对话之间跳转。 |
