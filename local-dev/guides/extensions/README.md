# DevDSH extension catalog

English | [中文](README.zh.md)

[Русский](README.ru.md) · [First steps](../../README.md) · [Build](../setup/README.md) · [Configuration](../configuration/README.md) · **58 extensions** · [Updates and troubleshooting](../maintenance/README.md)

This checkout includes 58 packages. Names and versions come from their `package.json` files. One package can register several services. Some features require [configuration](../configuration/README.md).

## Projects, models and collaboration (21)

| Package | Version | Purpose |
| --- | --- | --- |
| [`dev-connect`](../../plugins/dev-connect/) | `1.0.0` | Optional ACP agents, local webhook and Telegram digest. |
| [`dev-memory`](../../plugins/dev-memory/) | `0.1.0` | Memory search, context import and chat compaction. Memory servers run separately. |
| [`dev-models`](../../plugins/dev-models/) | `0.1.0` | Assign models to tasks and reviews. |
| [`dev-project`](../../plugins/dev-project/) | `0.1.0` | Optional project journal and branch-based continuation. |
| [`dev-teams`](../../plugins/dev-teams/) | `1.0.0` | Access modes and agent handoffs. |
| [`dev-workspace`](../../plugins/dev-workspace/) | `1.0.0` | Project presets, preflight checks and diagnostics. |
| [`dsh-agent-compare`](../../plugins/dsh-agent-compare/) | `4.1.0` | Compare up to six alternatives. Each run can use model quota. |
| [`dsh-agent-message`](../../plugins/dsh-agent-message/) | `1.6.7` | Send messages and track delivery between chats in one process. |
| [`dsh-context`](../../plugins/dsh-context/) | `0.100.1` | Context usage and cost estimates from cached prices. |
| [`dsh-llm-fallbacks`](../../plugins/dsh-llm-fallbacks/) | `0.4.1` | Try a fallback model when the primary route fails. |
| [`dsh-openspec-workflow`](../../plugins/dsh-openspec-workflow/) | `0.1.0` | OpenSpec change panel and commands with CLI 1.12.0. |
| [`dsh-plugin-atlassian`](../../plugins/dsh-plugin-atlassian/) | `0.1.0` | Connect Jira and Confluence through OAuth. |
| [`dsh-plugin-subscriptions`](../../plugins/dsh-plugin-subscriptions/) | `0.8.0` | Connect providers and manage available models. |
| [`dsh-quality-review`](../../plugins/dsh-quality-review/) | `0.1.0` | Optional model-based answer review. |
| [`dsh-routing-suite`](../../plugins/dsh-routing-suite/) | `0.1.2` | Select a response strategy for a request. |
| [`@jiesou/dsh-stream-rules`](../../plugins/dsh-stream-rules/) | `0.1.13` | Hints for PowerShell errors and TypeScript path casing. |
| [`@shengsheng/dsh-taskboard`](../../plugins/dsh-taskboard/) | `0.1.9` | Task board, cards, run history and ticket imports. |
| [`dsh-telegram`](../../plugins/dsh-telegram/) | `0.5.0` | Control sessions from a private bot chat. Requires a user allowlist. |
| [`dsh-tokenledger`](../../plugins/dsh-tokenledger/) | `0.1.0` | Local token accounting. Background provider reconciliation is off. |
| [`dsh-vision-router`](../../plugins/dsh-vision-router/) | `3.1.1` | Image processing. Recognition requires a local provider. |
| [`dsh-selection-ask`](../../plugins/selection-ask/) | `0.1.1` | Quote selected text in a message draft. |

## Administration (6)

| Package | Version | Purpose |
| --- | --- | --- |
| [`dsh-open-in-agent`](../../waves/admin/dsh-open-in-agent/) | `0.1.0` | Start an installed CLI in the project terminal. Check its permissions first. |
| [`dsh-ops`](../../waves/admin/dsh-ops/) | `0.5.11` | Native file operations and Niubash. Requires runtime provisioning. |
| [`dsh-relay`](../../waves/admin/dsh-relay/) | `0.5.1` | Relay access, disabled by default. |
| [`dsh-remote`](../../waves/admin/dsh-remote/) | `1.5.0` | Connect manually to SSH workspaces. Telemetry is off. |
| [`dsh-ru-pii`](../../waves/admin/dsh-ru-pii/) | `0.1.0` | Optional personal data masking. Blocks media attachments when enabled. |
| [`dsh-web-launcher`](../../waves/admin/dsh-web-launcher/) | `0.3.2` | Launch the Web interface from the app. |

## Development tools (10)

| Package | Version | Purpose |
| --- | --- | --- |
| [`craft-mermaid`](../../waves/dev/craft-mermaid/) | `1.0.0` | Create Mermaid diagrams. |
| [`dsh-browser`](../../waves/dev/dsh-browser/) | `0.1.0` | Automate a compatible browser. |
| [`dsh-checkpoint-rewind`](../../waves/dev/dsh-checkpoint-rewind/) | `0.6.52` | Create checkpoints and return to an earlier state. |
| [`@linxin666/dsh-client-ui-git-graph`](../../waves/dev/dsh-client-ui-git-graph/) | `0.4.14` | View local Git branches and commit history. |
| [`@jiaoqsh/dsh-document`](../../waves/dev/dsh-document/) | `0.1.3` | Extract document content with `read_document`. |
| [`dsh-free-search`](../../waves/dev/dsh-free-search/) | `0.9.92` | Send searches to a selected provider. Default is Bing, ru-RU. |
| [`dsh-freehand`](../../waves/dev/dsh-freehand/) | `0.1.2` | Agent preset with a shell and an editable context file. |
| [`dsh-lsp-actions`](../../waves/dev/dsh-lsp-actions/) | `0.5.40` | Code diagnostics through a configured language server in development mode. |
| [`dsh-mcp-manager`](../../waves/dev/dsh-mcp-manager/) | `0.6.0` | Configure MCP servers and manage connections. |
| [`dsh-open-in-vscode`](../../waves/dev/dsh-open-in-vscode/) | `0.1.6` | Open the project folder in an installed copy of VS Code. |

## Interface (21)

| Package | Version | Purpose |
| --- | --- | --- |
| [`dock-base`](../../waves/ui/dock-base/) | `0.1.2` | Arrange workspace panels. |
| [`dock-files`](../../waves/ui/dock-files/) | `0.2.0` | Browse the active project's files. |
| [`dsh-activity-pane`](../../waves/ui/dsh-activity-pane/) | `0.4.0` | See running chats and requests awaiting a reply. |
| [`dsh-always-status-bar`](../../waves/ui/dsh-always-status-bar/) | `0.1.0` | Keep message status bars visible. |
| [`@changfenhuang/dsh-annotation`](../../waves/ui/dsh-annotation/) | `1.4.11` | Annotate selected passages in an answer. |
| [`dsh-better-sidebar`](../../waves/ui/dsh-better-sidebar/) | `0.18.0` | Sidebar with file explorer, editor and terminal. |
| [`@linxin666/dsh-client-ui-message-edit`](../../waves/ui/dsh-client-ui-message-edit/) | `0.4.18` | Edit text-only user messages. |
| [`dsh-composer-history`](../../waves/ui/dsh-composer-history/) | `0.8.35` | Recall previous composer entries. |
| [`@dsh-external/dsh-drop-to-path`](../../waves/ui/dsh-drop-to-path/) | `0.1.1` | Insert file paths by dropping or pasting files. |
| [`dsh-effort-slider`](../../waves/ui/dsh-effort-slider/) | `1.3.4` | Adjust reasoning effort on supported models. |
| [`dsh-file-mentions`](../../waves/ui/dsh-file-mentions/) | `1.2.4` | Open files and folders from paths in replies. |
| [`@changfenhuang/dsh-genui`](../../waves/ui/dsh-genui/) | `0.22.0` | Interactive elements in replies. Usage collection and reporting are off. |
| [`dsh-gui-customization`](../../waves/ui/dsh-gui-customization/) | `0.6.5` | Customize the interface and theme. |
| [`dsh-keyword-searcher`](../../waves/ui/dsh-keyword-searcher/) | `0.1.5` | Full-text search across local chats. |
| [`dsh-notification`](../../waves/ui/dsh-notification/) | `0.2.0` | Notify when work finishes or a response is needed. |
| [`dsh-openwhispr`](../../waves/ui/dsh-openwhispr/) | `0.1.0` | Voice input through a separately installed application. |
| [`dsh-plan-note`](../../waves/ui/dsh-plan-note/) | `0.1.2` | Comment on selected plan passages before approval. |
| [`dsh-skill-mcp-panel`](../../waves/ui/dsh-skill-mcp-panel/) | `2.1.0` | Sidebar for skills and MCP servers. |
| [`dsh-sleep-send`](../../waves/ui/dsh-sleep-send/) | `1.2.3` | Schedule a message for a chosen time. |
| [`@vlln/dsh-task-status`](../../waves/ui/dsh-task-status/) | `0.3.1` | Show background task progress above the composer. |
| [`dsh-turn-navigator`](../../waves/ui/dsh-turn-navigator/) | `0.5.0` | Navigate turns in a long chat. |
