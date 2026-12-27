# 客户端配置、模型与集成

[English](README.md) | 中文

[Русский](README.ru.md) · [快速入门](../../README.zh.md) · [构建](../setup/README.zh.md) · **配置** · [58 个扩展](../extensions/README.zh.md) · [更新与排错](../maintenance/README.zh.md)

先确定要启动的客户端。会话、设置和凭据分别保存在各客户端的配置目录中。更改环境变量后，请在同一 PowerShell 窗口重启客户端。请勿把密钥写入仓库或命令历史。

## 查找当前配置目录

| 启动方式 | Web | 桌面端 |
| --- | --- | --- |
| 源码构建版 | `%LOCALAPPDATA%\DevDSH\home` | `%LOCALAPPDATA%\DevDSH\desktop\home` |
| 便携版 | `data\home` | `data\desktop\home` |

通过 `DSH_HOME` 指定 Web 的配置路径。桌面端使用 `DEVDSH_DESKTOP_ROOT` 下的 `home` 和 `browser` 子目录。便携版可通过 `DEVDSH_DATA_ROOT` 更改公共 `data` 目录。请备份两套配置及桌面端的浏览器目录。

Web 在配置目录中使用 `profiles\web\devdsh.patch.yml`，桌面端使用 `profiles\desktop\cordis.patch.yml`。请将自定义内容放在 `# BEGIN DevDSH extensions` 与 `# END DevDSH extensions` 标记的区块之外。准备脚本替换已有文件前会在同一目录创建 `.bak` 备份。

## 配置模型

先在订阅设置中连接服务商。打开 LLM Fallbacks 配置备用路由。如需在启动时应用配置，请在当前 `home` 目录创建 `devdsh-models.json`。请用已连接的模型列表中的实际标识替换示例值。

```json
{
  "rootChain": ["provider/main", "provider/backup"],
  "roles": {
    "development": "provider/writer",
    "review": "provider/reviewer"
  }
}
```

重启后输入 `/model-role`。通过 `/model-role work` 和 `/model-role review` 切换当前会话的模型。在智能体团队中，`development` 与 `review` 分别对应 `writer` 和 `reviewer`。其他阶段可使用 `research`、`planning` 和 `testing`。子智能体仍受 Harness 的模型权限限制。

如需指定审查模型，请设置 `DEVDSH_REVIEW=on`、`DEVDSH_REVIEW_PROVIDER` 和 `DEVDSH_REVIEW_MODEL`。未单独配置时使用当前模型。审查和多方案比较可能消耗额外额度。Routing Suite 选择响应策略，角色和备用链决定使用的模型。

## 工作区与技能

| 任务 | 操作 |
| --- | --- |
| 智能体团队 | 在项目的 `.dev.env` 中加入 `DEV_TEAMS_EXECUTION=teams`，然后新建开发会话。 |
| 验证 | `/features completionGate on` 开启提醒。`/features verifyCommand npm test` 向智能体提示验证命令。 |
| 规则建议 | 通过 `/evolve pending` 和 `/evolve diff <id>` 查看建议。`/evolve approve <id>` 会写入已接受的修改。 |
| 技能 | 用 `/skill-catalog` 搜索技能。Windows 可用 `powershell-windows` 和 `windows-diagnostics`，任务管理可用 `manage-taskboard` 和 `handoff`。用 `/retro` 开始复盘。 |
| 本地扩展 | 将可信包 `dev-local-example` 放在 `home\local-extensions\dev-local-example`，把 `home\devdsh-extensions.json` 设为 `["dev-local-example"]`。重启后运行 `/local-extensions`。 |

## 记忆与本地数据

打开右侧的 **Memory** 面板。记忆服务需要单独启动。Cognee 默认使用 `http://127.0.0.1:8010`，OpenViking 默认使用 `http://127.0.0.1:1933`。可以通过 `COGNEE_URL` 和 `OPENVIKING_URL` 更改地址。必要时向宿主进程提供 `COGNEE_API_KEY` 和 `OPENVIKING_API_KEY`。上传文件前请核对目标服务器。

首次搜索会话时会创建 `session-query.sqlite`，可用 `DSH_SESSION_QUERY_DB` 更改位置。项目日志按工作区单独启用，可能包含路径、命令及部分提示词。每个项目最多保存 5 MB，最长 30 天。

## 任务与外部服务

在任务系统设置中保存列表链接。在 OpenSpec 面板加载工单，选择需要导入任务或生成规格的条目。卡片中的手动同步可能修改外部工单。后台同步默认关闭。`DEVDSH_TRACKER_SYNC=on` 会启用双向同步及与 `.dsh/tasks` 的核对。

| 连接 | 要求 |
| --- | --- |
| Jira 和 Confluence | 在 Atlassian 设置中完成 OAuth 并选择站点。Jira 使用含 JQL 的链接。Web 回调端口为 `3334`，桌面端为 `3335`，可用 `DEVDSH_ATLASSIAN_PORT` 更改。 |
| Bitrix24 | 使用支持 `tasks.task.list` 和 `tasks.task.get` 的 MCP，或拥有任务权限的入站 REST Webhook。输入 Webhook 前先保存门户地址。 |
| YouTrack | 连接支持 `search_issues` 和 `get_issue` 的 MCP，或为 HTTPS 站点提供永久令牌。切换站点时需要重新输入令牌。 |
| Telegram | 设置 `DSH_TELEGRAM_TOKEN` 和 `DSH_TELEGRAM_ALLOWED_USER_IDS`，后者为逗号分隔的数字用户 ID。在机器人私聊中发送 `/menu`。 |
| ACP | 将 `DEVDSH_ACP_CODEX` 或 `DEVDSH_ACP_CLAUDE` 设为已安装并登录的适配器的绝对路径。使用 `/acp codex` 或 `/acp claude` 将任务委派给外部智能体。 |
| 本地 Webhook | 设置 `DEVDSH_WEBHOOK=on` 和独立的 `DEVDSH_WEBHOOK_TOKEN`。密钥应为 32–128 个 base64url 字符，不含 `=`。在同一会话中使用 `/webhook start`、`/webhook status` 和 `/webhook stop`。 |

任务系统的令牌和 Webhook 保存在 `home\ticket-connections`，Atlassian 的授权信息保存在 `home\.dsh-atlassian`。发布前请检查 `openspec/ticket-source.json` 是否含内部项目信息。要停用集成，请移除相应环境变量并重启。已发送到外部服务的变更仍会保留。

## 访问与隐私

SSH 需要手动连接。移动访问需要设置 `DEVDSH_MOBILE=on` 和 `DEVDSH_MOBILE_PASSWORD`。用 `/mobile status` 查看状态，仅在可信网络中使用 `/mobile start`，结束时运行 `/mobile stop`。

`DEVDSH_PII=on` 启用文本脱敏并阻止媒体附件。请另行检查第三方工具、搜索、Webhook 和外部智能体发送的数据。通过终端启动外部 CLI 前，请先核对权限参数。
