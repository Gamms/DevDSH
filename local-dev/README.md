# DevDSH for Windows x64

English | [中文](README.zh.md)

[Русский](README.ru.md) · **First steps** · [Build](guides/setup/README.md) · [Configuration](guides/configuration/README.md) · [58 extensions](guides/extensions/README.md) · [Updates and troubleshooting](guides/maintenance/README.md)

DevDSH packages Web and Desktop with DeepSeek Harness 0.4.0-rc.1 and 58 extensions. For a first session, open a local project, ask about its code and check which files the agent used.

## Choose how to start

| What you have | First action | Web | Desktop |
| --- | --- | --- | --- |
| Git clone or GitHub source archive | [Build the project](guides/setup/README.md) | `.\harness-web.cmd` | `.\harness-desktop.cmd` |
| Portable folder with `current.txt` and `versions\` | Run `.\manage.cmd verify` | `.\DevDSH-Web.cmd` | `.\DevDSH-Desktop.cmd` |

Run the commands in PowerShell from the root of your checkout or portable folder. Web prints a sign-in URL in the terminal. Open it in a browser on the same computer. The URL contains a temporary token. Press **Ctrl+C** in that terminal to stop Web. Desktop opens an Electron window.

## Your first session

1. Open model settings and connect a provider using its sign-in flow or an API key. Choose a model from its catalog. Web and Desktop keep separate settings and chat histories.
2. Open a project folder and create a chat in the standard mode. Use `/preflight` to check the workspace. Select `/project-preset general` for general tasks or `/project-preset development` for development.
3. Enter `/mode ask` and try “Find the startup command in the README and point to the file that defines it. Leave the project unchanged.” Check the answer against the files. A model request may use provider quota.
4. Use `/mode plan` to plan the work. Check the current branch and permissions before switching to `/mode build`. Send each command as a separate chat message.

## Freehand

Create a **new chat** in a local project and select **Freehand** in the agent mode menu. Existing chats keep their mode. The model uses a single `pwsh` tool, edits its context and sees the context size after every step. Harness permissions still apply. Execution stops if the shell is unavailable.

After the first request, look for `.freehand/<session-id>/context.json` in the project. It can contain messages and command output. Exclude `.freehand/` from Git and shared archives even when the plugin creates a local `.gitignore`. Start a new chat when switching projects. Context and image links outside the project are unsupported.

This build adapts [Freehand 0.1.2](https://github.com/overboming/dsh-freehand/tree/v0.1.2). Cost appears when the provider supplies pricing data. Use the standard mode for skills, subagents and OpenSpec.

## From a task to an OpenSpec change

Open the repository in a standard chat. For an existing project, run `/openspec status`. Use `/openspec init` to create the files in a new project. The right-hand OpenSpec panel lists changes.

1. Explore the task with `/opsx-explore <topic>`. Create a proposal using `/opsx-propose <description>`. You can supply an issue URL.
2. Select a change with `/openspec select <change>`. Refine the documents with `/opsx-update <change>` and check their structure with `/openspec validate <change>`.
3. Once the proposal is approved, run `/opsx-apply <change>`. Check the work against `tasks.md` and the project tests. The `/opsx-apply-all` command processes multiple changes in sequence.
4. Synchronize requirements with `/opsx-sync <change>`. After acceptance, run `/opsx-archive <change>`. Archiving also checks synchronization.

Replace angle-bracket arguments with your own values. Agent commands require a configured model. The local CLI can validate file structure on its own. If a command is missing, see [troubleshooting](guides/maintenance/README.md).
