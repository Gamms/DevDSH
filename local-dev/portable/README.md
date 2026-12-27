# Portable DevDSH for Windows x64

English | [中文](README.zh.md)

[Русский](README.ru.md)

Use this guide for a folder containing `current.txt`, `manage.cmd` and `versions\`. If you have the source code, see the [build guide](https://github.com/Gamms/DevDSH#devdsh).

## Verify and start

1. Compare the archive’s SHA-256 with a checksum from a trusted source. Extract it into a new writable NTFS folder with a short path. Extensions use directory junctions.
2. Open PowerShell in the extracted folder and run the check. It compares active version files against the manifest. On failure, extract a trusted archive again in another directory.

```powershell
.\manage.cmd verify
```

After `files verified`, run `.\DevDSH-Desktop.cmd` for Electron or `.\DevDSH-Web.cmd` for Web. Open the URL printed in the terminal on this computer. The URL contains a temporary token. Press **Ctrl+C** to stop Web. Configure a model provider in each client.

## Data and help

Web defaults to `data\home` and Desktop to `data\desktop`. Override the common location with `DEVDSH_DATA_ROOT`. Set `DSH_HOME` and `DEVDSH_DESKTOP_ROOT` for separate paths. Keep these directories outside `versions`. Keep `data` and `backups` private.

Find the active ID in `current.txt`. Open `versions\<id>\local-dev\README.md` for profiles, Freehand, OpenSpec and the extension catalog. Git operations require Git. Start memory services, ACP adapters and language servers separately.

## Update

Close both clients. Back up your data separately and extract the new build next to the current folder. Verify it from the new folder. In the **old folder**, run the following commands, replacing `..\DevDSH-next` with the new folder containing `current.txt`. Keep the same path variables used to launch the clients.

```powershell
.\manage.cmd update "..\DevDSH-next"
.\manage.cmd verify
```

The update verifies and copies the new version, snapshots profiles in `backups\<id>` and changes `current.txt`. Continue using the old folder’s launchers. Keep the previous version in `versions` for rollback.

## Roll back

Close the clients and use the same paths. Run rollback from the folder where you applied the update. It restores the previous version and the profile snapshot taken before the update.

```powershell
.\manage.cmd rollback
.\manage.cmd verify
```

Post-update data is retained under `after-…` in the backup or beside the profile on a different drive. Record the paths printed after `Restored`. Check the chat list in each client before retiring old copies.
