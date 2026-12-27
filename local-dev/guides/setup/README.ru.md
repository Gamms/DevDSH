# Сборка DevDSH из исходников

[English](README.md) | [简体中文](README.zh.md) | **Русский**

[Первый запуск](../../README.ru.md) · **Сборка** · [Настройки](../configuration/README.ru.md) · [58 расширений](../extensions/README.ru.md) · [Обновление и диагностика](../maintenance/README.ru.md)

Целевая платформа — Windows x64. Ядро [DeepSeek Harness 0.4.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.4.0-rc.1) имеет статус предварительного выпуска. Для Web достаточно шагов 1–3. Для Desktop, тестов и переносимой поставки выполните также шаг 4.

## 1. Проверьте инструменты

Проверенный набор включает Node.js 24.22.3 с npm, pnpm 11.28.5, .NET SDK 10.0.405, Git и tar.exe. Используйте PowerShell и короткий путь на NTFS с правами записи. Установке потребуется доступ к сети. Проверяйте результат каждой команды, прежде чем продолжать.

```powershell
node --version
npm.cmd --version
pnpm.cmd --version
git --version
dotnet --list-sdks
Get-Command tar.exe
```

## 2. Установите зависимости и соберите ядро

Выполните первые две команды из родительской папки. Если исходники уже скачаны, откройте корень проекта с `pnpm-lock.yaml` и начните с `pnpm.cmd install`. Все следующие команды выполняются из этого корня. pnpm устанавливает зависимости ядра, а npm использует отдельный файл `local-dev/package-lock.json` для расширений.

```powershell
git clone https://github.com/Gamms/DevDSH.git
Set-Location DevDSH
pnpm.cmd install --frozen-lockfile
npm.cmd ci --prefix local-dev --workspaces=false --ignore-scripts
pnpm.cmd run build
```

## 3. Подготовьте OPS и Niubash

В Git нет нативных файлов OPS. Распакуйте компоненты Windows из npm-пакета `dsh-ops@0.5.11` во временный каталог. Скрипт проверит исполняемый файл и состав оболочки Niubash.

```powershell
$stage = Join-Path $env:TEMP ("devdsh-ops-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $stage | Out-Null
npm.cmd pack dsh-ops@0.5.11 --ignore-scripts --pack-destination $stage
tar.exe -xf "$stage/dsh-ops-0.5.11.tgz" -C $stage package/runtime/win32-x64
$ops = Join-Path $stage 'package/runtime/win32-x64'
.\local-dev\waves\admin\provision-runtime.ps1 -RuntimeSource $ops -NiubashSource (Join-Path $ops 'niubash')
```

При успешной проверке появится `Validated 1 native runtime(s)`. Для запуска Web выполните `.\harness-web.cmd`. Ссылка входа появится в терминале. Для перехода к следующему шагу остановите сервер сочетанием **Ctrl+C**.

## 4. Подготовьте Desktop

Закройте Desktop. Установите Electron, создайте проект приложения и подготовьте основную среду выполнения.

```powershell
node apps/desktop/node_modules/electron/install.js
pnpm.cmd --dir apps/desktop exec tsx scripts/dev.ts --skip-build --project-only
pnpm.cmd --dir apps/desktop exec tsx scripts/prepare-primary-runtime.ts
```

Для собранных Web и Desktop обе проверки должны вернуть `True`. Запускайте Desktop через `.\harness-desktop.cmd`. Перейдите к [первому сеансу](../../README.ru.md).

```powershell
Test-Path .\apps\cli\lib\bin.js
Test-Path .\apps\desktop\.desktop-build\targets\win-x64\runtime\primary-runtime\runtime.json
```

## Проверьте сборку

Откройте отдельное окно PowerShell в корне проекта. Команды создают временный профиль и подготавливают ссылки на модули. Тестам не нужны ключи провайдеров. После проверки закройте окно, чтобы обычный запуск снова использовал ваши каталоги.

```powershell
$check = Join-Path $env:TEMP ("devdsh-check-" + [guid]::NewGuid())
$env:DSH_HOME = Join-Path $check 'home'
$env:DEVDSH_DESKTOP_ROOT = Join-Path $check 'desktop'
$env:DEVDSH_EXTENSIONS = (Resolve-Path .\local-dev).Path
node local-dev/prepare.mjs
npm.cmd --prefix local-dev --workspaces=false test
node local-dev/waves/admin/smoke.mjs
.\local-dev\node_modules\.bin\openspec.cmd validate port-workspace-tools --strict
pnpm.cmd exec vitest run scripts/build.spec.ts
git diff --check
```

Тесты проверяют в том числе оба профиля, Freehand и обновление переносимой версии. Проверка OPS запускает нативный обработчик. OpenSpec проверяет структуру изменения `port-workspace-tools`. При ошибке откройте [таблицу диагностики](../maintenance/README.ru.md).

## Создайте переносимую папку

После полной сборки закройте оба клиента. Упаковщику нужны подготовленные компоненты Desktop, Computer Use и трансляции окон. В новом окне PowerShell из корня проекта создайте выпуск в соседней папке. Имя каталога и идентификатор выпуска должны быть новыми.

Для компонента захвата окон установите Visual Studio Build Tools с MSVC x64 и Windows SDK. В обычном PowerShell загрузите окружение разработчика следующими командами. Если уже открыт Developer PowerShell для x64, достаточно последней команды.

```powershell
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vs) { throw "Install the MSVC x64 build tools and Windows SDK" }
Import-Module "$vs\Common7\Tools\Microsoft.VisualStudio.DevShell.dll"
Enter-VsDevShell -VsInstallPath $vs -SkipAutomaticLocation -DevCmdArguments '-arch=x64 -host_arch=x64'
pnpm.cmd --dir packages/computer-use/app-cast run build:native
```

После сообщения `app-cast: built` упакуйте файлы. Подготовка создаёт манифест контрольных сумм и включает локальные руководства на трёх языках.

```powershell
$id = "win-" + (Get-Date -Format yyyyMMdd-HHmmss)
$out = Join-Path (Split-Path -Parent $PWD.Path) "DevDSH-$id"
node local-dev/portable/build.mjs $out $id
if ($LASTEXITCODE -ne 0) { throw "Portable build failed" }
& (Join-Path $out "manage.cmd") verify
```

Убедитесь, что `manage.cmd` сообщает `files verified`. Проверяйте запуск на отдельной копии папки. Архивируйте чистый выпуск до первого рабочего запуска, чтобы в архив не попали `data`, `backups` и учётные данные. [Обновление и откат](../maintenance/README.ru.md) описаны отдельно.
