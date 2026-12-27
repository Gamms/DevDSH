# Admin wave

Apply `cordis.patch.yml` to mount OPS, Open in Agent, the Web Launcher, and the Remote UI. Remote starts disconnected and checks for package updates manually. The admin layer exposes native OPS file tools and Bash. Relay, PTC, and dynamic discovery are disabled in this layer.

The Windows x64 OPS runtime is stored under the ignored `dsh-ops/runtime/win32-x64` directory. From this directory, provision it with Node 24 and the corresponding dsh-ops 0.5.11 runtime directory containing the native executable, its receipt, and Bash IPC helpers:

```powershell
.\provision-runtime.ps1 -RuntimeSource 'D:\path\to\dsh-ops\runtime\win32-x64'
node smoke.mjs
```

The provisioner verifies the native worker and fetches the pinned Niubash 1.5.0 distribution. For an offline setup, pass `-NiubashSource` with a previously provisioned Niubash directory. Use `-Node` to select an explicit Node executable.

Set `DEVDSH_PII=on` in the host process environment to activate Russian PII masking and the `/pii` session command. The active filter projects model requests through `llm/stream`, rejects attachments it cannot inspect, and guards the named external-delegation tools. The smoke check uses sample text and a provider callback fixture. External delegation exposed by custom tools requires an independent guard.
