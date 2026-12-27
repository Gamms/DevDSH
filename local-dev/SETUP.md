# DevDSH для Windows x64

DevDSH объединяет Web и Desktop на базе [DeepSeek Harness 0.4.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.4.0-rc.1). Это предварительная версия ядра. Сборка содержит 58 расширений, включая Freehand 0.1.2, OpenSpec, доску задач, инструменты Git, локальную память и средства работы с документами.

В репозитории хранятся исходники, файлы фиксации версий и скрипты сборки. Профили, ключи API, нативные исполняемые файлы OPS и персональные настройки создаются или устанавливаются на вашем компьютере.

## Сборка из исходников

Понадобятся Windows x64, PowerShell, Git, Node.js 24.22.3 с npm, pnpm 11.28.5, .NET SDK 10.0.405, утилита tar.exe и доступ к сети. Проверьте, что инструменты доступны в PATH. Для установки используйте короткий путь без пробелов. Все команды после перехода в каталог проекта выполняются из его корня.

```powershell
git clone https://github.com/Gamms/DevDSH.git
Set-Location DevDSH
pnpm.cmd install --frozen-lockfile
npm.cmd ci --prefix local-dev --workspaces=false --ignore-scripts
pnpm.cmd run build
```

Установите OPS 0.5.11 с оболочкой Niubash из пакета npm. Используйте отдельную временную папку, чтобы распакованные файлы не попали в Git. Скрипт проверяет контрольные суммы.

```powershell
$stage = Join-Path $env:TEMP ("devdsh-ops-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $stage | Out-Null
npm.cmd pack dsh-ops@0.5.11 --ignore-scripts --pack-destination $stage
tar.exe -xf "$stage/dsh-ops-0.5.11.tgz" -C $stage package/runtime/win32-x64
$ops = Join-Path $stage 'package/runtime/win32-x64'
.\local-dev\waves\admin\provision-runtime.ps1 -RuntimeSource $ops -NiubashSource (Join-Path $ops 'niubash')
```

Для Desktop и полного набора тестов дополнительно подготовьте Electron и среду выполнения.

```powershell
node apps/desktop/node_modules/electron/install.js
pnpm.cmd --dir apps/desktop exec tsx scripts/dev.ts --skip-build --project-only
pnpm.cmd --dir apps/desktop exec tsx scripts/prepare-primary-runtime.ts
```

## Запуск

| Команда PowerShell | Действие | Каталог данных по умолчанию |
| --- | --- | --- |
| `.\harness-web.cmd` | Запускает локальный сервер. Откройте ссылку из терминала в браузере. | `%LOCALAPPDATA%\DevDSH\home` |
| `.\harness-desktop.cmd` | Открывает окно Electron. | `%LOCALAPPDATA%\DevDSH\desktop` |

При первом запуске подключите провайдера моделей в настройках. Храните ключи в профиле. Ссылка входа Web содержит временный токен. Не публикуйте её в задачах и журналах.

Для **Freehand** создайте новый чат и выберите этот режим в меню агента. Файлы в `.freehand/` могут содержать сообщения и результаты команд. Добавьте этот каталог в исключения Git в своих рабочих проектах.

## Проверки

Выполняйте в отдельном окне PowerShell после сборки обоих клиентов. Тестовые профили создаются во временной папке. Для автоматических проверок ключи провайдеров не нужны.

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

## Где искать код

- В [apps](../apps) расположены клиенты, в [packages](../packages) и [vendor](../vendor) находятся модули ядра и сторонние компоненты.
- В [plugins](plugins) и [waves](waves) собраны расширения DevDSH. [prepare.mjs](prepare.mjs) подключает их к профилям Web и Desktop.
- В [test](test) и каталогах отдельных плагинов находятся тесты. В [portable](portable) есть скрипты подготовки и проверки переносимого выпуска.
- В [руководстве по расширениям](README.md) описаны настройки, переменные окружения, интеграции и правила хранения данных.

Для ядра действует [лицензия MIT](../LICENSE). Сведения о других компонентах приведены в [уведомлениях](../THIRD_PARTY_NOTICES.md) и каталогах соответствующих плагинов.
