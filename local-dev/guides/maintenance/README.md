# Updates, backups and troubleshooting

English | [中文](README.zh.md)

[Русский](README.ru.md) · [First steps](../../README.md) · [Build](../setup/README.md) · [Configuration](../configuration/README.md) · [58 extensions](../extensions/README.md) · **Updates and troubleshooting**

Identify your installation first. A folder with `current.txt` and `manage.cmd` uses the [portable instructions](https://github.com/Gamms/DevDSH/tree/main/local-dev/portable). For a Git checkout, follow the steps below. Finish running tasks and close both clients before making changes.

## Back up your data

1. Check [both client directories](../configuration/README.md), including overrides from `DSH_HOME`, `DEVDSH_DESKTOP_ROOT` and `DEVDSH_DATA_ROOT`. Back up the entire Desktop directory, including `home` and `browser`.
2. Make a separate backup outside the project. Use a tool that preserves NTFS junctions as links. Keep the original installation folders until you verify the new version.
3. Check that the copy includes settings, chats and databases. Freehand keeps its context in the project’s `.freehand/` directory. Back it up separately if you need to restore it. Keep backups out of Git and shared archives.

## Update a Git checkout

From the repository root in PowerShell, check the working tree and record the current commit ID.

```powershell
git status --short --branch
git rev-parse HEAD
git remote get-url origin
```

If the current branch is `main` tracking `Gamms/DevDSH` and the working tree is clean, fetch the update. If you have local changes or the branches have diverged, preserve your branch and test the update in a separate clone.

```powershell
git pull --ff-only
```

Repeat the [build](../setup/README.md) from dependency installation through OPS and Desktop preparation. For a source ZIP, extract the new version into a separate folder and follow the same steps. Test with temporary profiles first. Then start both clients with their normal paths and check chat history, model selection and Freehand availability in a new chat.

To return to the recorded commit, build it in a separate directory. Close the clients and preserve the newer data separately. Restore the pre-update profile copies with the matching application version. Older cores may have trouble reading newer session files.

## Test with an isolated profile

Open a fresh PowerShell window at the built repository root and start Web. Port `0` lets the system choose an available local port. These settings last only for this process and its children.

```powershell
$check = Join-Path $env:TEMP ("devdsh-check-" + [guid]::NewGuid())
$env:DSH_HOME = Join-Path $check 'home'
$env:DEVDSH_DESKTOP_ROOT = Join-Path $check 'desktop'
.\harness-web.cmd --host 127.0.0.1 --port 0
```

Open the terminal URL. An empty chat list is expected. Stop Web with **Ctrl+C** and run `.\harness-desktop.cmd` in the same window to check Desktop. Close the test clients and PowerShell. If only your normal profile fails, compare its configuration and extension paths with the backup.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| `Build DevDSH first` | The root lacks `apps\cli\lib\bin.js`. Check the result of `pnpm.cmd run build`. |
| `Desktop runtime missing` or `Desktop/runtime mismatch` | Repeat build step 4 after updating the core. The app and `runtime.json` must report the same version. |
| `Invalid OPS payload` | Repeat OPS provisioning in step 3 and run `node local-dev/waves/admin/smoke.mjs`. |
| `Package conflict` | Check the package path and the profile’s `.devdsh-extensions` file. Use a separate profile if another package owns that name. Keep the existing folder intact. |
| `Invalid DevDSH extension markers` | Back up the file and compare it with `.bak`. Restore one pair of markers in order, preserving custom entries outside the block. |
| `Invalid role or provider/model` | Check `devdsh-models.json`, the role names and the `provider/model` format with no spaces. |
| Freehand is missing | Check the mode menu in a new chat for a local folder. Restart with the matching DevDSH launcher to prepare the profile. |
| Previous chats are missing | Verify the selected client and profile path. Compare with the backup before editing settings. |
| Chat search fails | Close the client. Move `session-query.sqlite` and any `-wal` and `-shm` companions together to a backup location. Check `DSH_SESSION_QUERY_DB` first. The next search rebuilds the index. Original chats live in `sessions`. |

Use `/netcheck offline` and `/long-operations` for diagnostics. Check voice input with `/openwhispr status`. The `/install-openwhispr` command installs the application through WinGet. When reporting an issue, include the version, client, command and first error. Redact tokens, sign-in URLs, private paths and chat text.
