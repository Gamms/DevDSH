# Profiles, models and integrations

English | [中文](README.zh.md)

[Русский](README.ru.md) · [First steps](../../README.md) · [Build](../setup/README.md) · **Configuration** · [58 extensions](../extensions/README.md) · [Updates and troubleshooting](../maintenance/README.md)

Choose the client you intend to run. Its profile holds chats, settings and credentials. After changing environment variables, restart the client from the same PowerShell window. Keep secrets out of the repository and command history.

## Locate the active profile

| Launch type | Web | Desktop |
| --- | --- | --- |
| Source build | `%LOCALAPPDATA%\DevDSH\home` | `%LOCALAPPDATA%\DevDSH\desktop\home` |
| Portable build | `data\home` | `data\desktop\home` |

Set `DSH_HOME` to override the Web path. For Desktop, set `DEVDSH_DESKTOP_ROOT`. Desktop uses its `home` and `browser` subdirectories. In a portable build, `DEVDSH_DATA_ROOT` changes the base `data` directory. Back up both profiles and the Desktop browser directory.

Within the profile, Web uses `profiles\web\devdsh.patch.yml` and Desktop uses `profiles\desktop\cordis.patch.yml`. Keep custom entries outside the block between `# BEGIN DevDSH extensions` and `# END DevDSH extensions`. The preparation script creates a neighboring `.bak` before replacing an existing file.

## Configure models

Connect a provider in subscription settings first. Open LLM Fallbacks to configure a backup route. To apply a configuration on startup, create `devdsh-models.json` in the active `home` directory. Replace the examples with identifiers from your connected model catalog.

```json
{
  "rootChain": ["provider/main", "provider/backup"],
  "roles": {
    "development": "provider/writer",
    "review": "provider/reviewer"
  }
}
```

After restarting, enter `/model-role`. Use `/model-role work` and `/model-role review` to switch models in this chat. For agent teams, `development` and `review` map to `writer` and `reviewer`. Other stages use `research`, `planning` and `testing`. Harness restrictions on subagent models still apply.

For a dedicated review route, set `DEVDSH_REVIEW=on`, `DEVDSH_REVIEW_PROVIDER` and `DEVDSH_REVIEW_MODEL`. Without a separate route, review uses the current model. Reviews and comparisons can incur additional usage. Routing Suite selects a response strategy. Roles and fallback chains select the model.

## Workspace and skills

| Task | Action |
| --- | --- |
| Agent teams | Add `DEV_TEAMS_EXECUTION=teams` to the project’s `.dev.env` and create a new development session. |
| Verification | `/features completionGate on` enables reminders. `/features verifyCommand npm test` suggests a check to the agent. |
| Rule proposals | Inspect `/evolve pending` and `/evolve diff <id>`. Use `/evolve approve <id>` to write the accepted change. |
| Skills | Search with `/skill-catalog`. Try `powershell-windows` and `windows-diagnostics` for Windows, `manage-taskboard` and `handoff` for tasks. Start a retrospective with `/retro`. |
| Local extension | Put the trusted package `dev-local-example` in `home\local-extensions\dev-local-example`. Set `home\devdsh-extensions.json` to `["dev-local-example"]`. Restart and run `/local-extensions`. |

## Memory and local data

Open **Memory** on the right. Start the services separately. Cognee defaults to `http://127.0.0.1:8010` and OpenViking to `http://127.0.0.1:1933`. Override them with `COGNEE_URL` and `OPENVIKING_URL`. Supply `COGNEE_API_KEY` and `OPENVIKING_API_KEY` to the host if needed. Check the destination server before uploading a file.

The first chat search creates `session-query.sqlite`. Set `DSH_SESSION_QUERY_DB` to change its path. The optional per-workspace project journal can contain paths, commands and prompt excerpts. It keeps up to 5 MB per project for up to 30 days.

## Tasks and external services

Save a task-list URL in tracker settings. In OpenSpec, load tickets and select rows to import as tasks or turn into specifications. Manual synchronization from a card can update the external issue. Background sync is off by default. `DEVDSH_TRACKER_SYNC=on` enables two-way synchronization and checks against `.dsh/tasks`.

| Connection | Requirements |
| --- | --- |
| Jira and Confluence | Complete OAuth in Atlassian settings and choose a site. Use a URL with JQL for Jira. Callback ports are `3334` for Web and `3335` for Desktop. Override with `DEVDSH_ATLASSIAN_PORT`. |
| Bitrix24 | Use MCP with `tasks.task.list` and `tasks.task.get` or an inbound REST webhook with Tasks access. Save the portal URL before entering the webhook. |
| YouTrack | Connect MCP with `search_issues` and `get_issue` or supply a permanent token for an HTTPS site. Re-enter the token if you change sites. |
| Telegram | Set `DSH_TELEGRAM_TOKEN` and `DSH_TELEGRAM_ALLOWED_USER_IDS` with comma-separated numeric IDs. Send `/menu` in a private bot chat. |
| ACP | Set `DEVDSH_ACP_CODEX` or `DEVDSH_ACP_CLAUDE` to the absolute path of an installed and authenticated adapter. The commands `/acp codex` and `/acp claude` delegate a task to an external agent. |
| Local webhook | Set `DEVDSH_WEBHOOK=on` and a separate `DEVDSH_WEBHOOK_TOKEN` secret of 32–128 base64url characters without `=`. Run `/webhook start`, `/webhook status` and `/webhook stop` in the same chat. |

Tracker tokens and webhooks are stored in `home\ticket-connections`. Atlassian credentials are in `home\.dsh-atlassian`. Review `openspec/ticket-source.json` for internal project information before publishing. To disable an integration, remove its environment variables and restart. Changes already sent to external services remain there.

## Access and privacy

Connect SSH manually. For mobile access, set `DEVDSH_MOBILE=on` and `DEVDSH_MOBILE_PASSWORD`. Check `/mobile status`, run `/mobile start` only on a trusted network and stop access with `/mobile stop`.

`DEVDSH_PII=on` enables text masking and blocks media attachments. Review what third-party tools, search, webhooks and delegated agents send separately. Check the permission flags before launching an external CLI from the terminal.
