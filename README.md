# DevDSH

**Персональная команда ИИ-разработчиков на вашем ПК.** Откройте репозиторий в браузере или в отдельном окне, поручите агентам изучить код и согласуйте план. Одной модели можно доверить реализацию, другой — проверку изменений.

DevDSH объединяет Web, Desktop и 58 расширений в переносимой сборке на базе [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).

[![Windows x64](local-dev/downloads/win-x64.svg)](https://github.com/Gamms/DevDSH/releases/download/v0.4.0-rc.1/DevDSH-0.4.0-rc.1-win-x64.zip) [![Linux x64](local-dev/downloads/linux-x64.svg)](https://github.com/Gamms/DevDSH/releases/download/v0.4.0-rc.1/DevDSH-0.4.0-rc.1-linux-x64.tar.gz) [![macOS · Apple Silicon](local-dev/downloads/macos-arm64.svg)](https://github.com/Gamms/DevDSH/releases/download/v0.4.0-rc.1/DevDSH-0.4.0-rc.1-macos-arm64.tar.gz) [![macOS · Intel](local-dev/downloads/macos-x64.svg)](https://github.com/Gamms/DevDSH/releases/download/v0.4.0-rc.1/DevDSH-0.4.0-rc.1-macos-x64.tar.gz)

[Выпуск 0.4.0-rc.1 и SHA-256](https://github.com/Gamms/DevDSH/releases/tag/v0.4.0-rc.1) · [Все выпуски](https://github.com/Gamms/DevDSH/releases)

English | [中文](README.zh.md)

DevDSH bundles Web, Desktop and 58 extensions for AI-assisted development. [Quick start in English](https://github.com/Gamms/DevDSH/blob/main/local-dev/README.md)

## Установка и запуск

Выберите архив для своей системы, сверьте SHA-256 и распакуйте в новую папку с правом записи. Внутри уже есть Node.js, Electron и OpenSpec. Откройте терминал в папке `DevDSH`, где лежит `current.txt`.

| Система | Отдельное окно | В браузере |
| --- | --- | --- |
| Windows x64 | `.\DevDSH-Desktop.cmd` | `.\DevDSH-Web.cmd` |
| Linux x64 с glibc | `./DevDSH-Desktop.sh` | `./DevDSH-Web.sh` |
| macOS на Apple Silicon или Intel | `./DevDSH-Desktop.command` | `./DevDSH-Web.command` |

- **Windows** — используйте короткий путь на NTFS. Перед первым запуском выполните `.\manage.cmd verify` в PowerShell.
- **Linux** — распакуйте `.tar.gz` с сохранением ссылок и прав. Запускайте от обычного пользователя. Для Desktop нужна графическая среда с библиотеками Electron.
- **macOS** — выберите Apple Silicon для чипов серии M или Intel для процессоров Intel. Обе сборки экспериментальные. Архитектура и структура архивов проверены, запуск на Mac пока не проверен. Сборки не подписаны разработчиком DevDSH и не проходили нотарификацию Apple.

Для Web откройте ссылку из терминала на этом компьютере. Ссылка содержит временный токен, храните её в секрете. Чтобы остановить сервер, нажмите **Ctrl+C**.

## Первая задача

1. В настройках подключите провайдера через аккаунт или API-ключ и выберите модель. Стоимость запросов зависит от провайдера. Откройте папку проекта и создайте чат в стандартном режиме.
2. Выполните `/preflight`, затем `/mode ask`. Попробуйте запрос ниже.
3. Перейдите в `/mode plan`, уточните план и проверьте текущую ветку. Когда готовы к изменениям, выберите `/mode build`. Сверьте результат с Git и выводом тестов.

> Найди, где приложение читает конфигурацию. Покажи файлы и объясни, что произойдёт при ошибке в настройках. Предложи один тест для этого случая. Пока ничего не меняй.

## Что входит в сборку

| Задача | Как помогает DevDSH |
| --- | --- |
| Разделить работу между агентами | Назначьте модели для исследования, разработки, тестов и ревью. Сравните до шести вариантов решения. |
| Довести задачу из трекера до кода | Подключите Jira, Bitrix24 или YouTrack. В OpenSpec соберите требования, согласуйте шаги и проверьте выполнение по списку задач. |
| Вернуться к проекту после перерыва | Используйте поиск по чатам, журнал проекта и импорт контекста. Для внешней памяти подключите отдельный сервер. |
| Проверить результат | Изучите историю Git, диагностику языкового сервера и контрольные точки. Отслеживайте расход токенов по моделям. |
| Работать со своими инструментами | Подключите MCP, навыки и внешних агентов через ACP. Включите Telegram для управления сеансами из личного чата. |

Для интеграций нужны отдельные подключения.

## Два способа вести задачу

**Стандартный режим** подходит для команд агентов, навыков и OpenSpec. В проекте с OpenSpec начните с `/openspec status`. Для новой задачи выполните `/opsx-explore` с описанием проблемы, затем `/opsx-propose`. После согласования запустите `/opsx-apply`.

**Freehand** выбирается при создании чата. У модели один инструмент — PowerShell на Windows или Bash на Linux и macOS. Модель сама редактирует контекст в `.freehand/<session-id>/context.json`. Вы можете открыть файл и увидеть, какие данные попадут в следующий запрос. Исключите папку `.freehand/` из Git и общих архивов.

## Данные и обновление

Web хранит настройки и чаты в `data/home`, Desktop — в `data/desktop`. Подключите модель в каждом клиенте отдельно. Перед обновлением закройте оба клиента, сохраните копию `data` и распакуйте новый выпуск в отдельный каталог. Не публикуйте профили и ключи.

## Руководства

| Раздел | Язык |
| --- | --- |
| Первый запуск и OpenSpec | [RU](local-dev/README.ru.md) · [EN](local-dev/README.md) |
| Модели, память и трекеры | [RU](local-dev/guides/configuration/README.ru.md) · [EN](local-dev/guides/configuration/README.md) |
| Каталог 58 расширений | [RU](local-dev/guides/extensions/README.ru.md) · [EN](local-dev/guides/extensions/README.md) |
| Обновление и откат Windows | [RU](local-dev/portable/README.ru.md) · [EN](local-dev/portable/README.md) |
| Диагностика | [RU](local-dev/guides/maintenance/README.ru.md) · [EN](local-dev/guides/maintenance/README.md) |
| Сборка Windows из исходников | [RU](local-dev/guides/setup/README.ru.md) · [EN](local-dev/guides/setup/README.md) |

## Для разработчиков

Расширения, профили, скрипты упаковки и тесты DevDSH находятся в [local-dev](local-dev/). [Скрипт сборки для Linux и macOS](local-dev/portable/unix/build.py) использует проверенные по SHA-256 файлы выпуска и нативные компоненты для каждой платформы. В основе выпуска — DeepSeek Harness 0.4.0-rc.1. Обозначение `rc.1` сохранено в версии ядра и именах файлов.

Для упаковки в Linux нужны Python 3.10+, Bash, curl, GNU tar, gzip и доступ к сети. Выполните команды из корня репозитория. Готовые архивы и контрольные суммы появятся в `$work`. Скрипт берёт общие модули из опубликованного ZIP, загружает зависимости для выбранной платформы и проверяет их до распаковки.

```bash
work=$(mktemp -d)
python3 -B local-dev/portable/unix/build.py linux-x64 "$work"
python3 -B local-dev/portable/unix/build.py darwin-arm64 "$work"
python3 -B local-dev/portable/unix/build.py darwin-x64 "$work"
python3 -B local-dev/portable/unix/test_build.py "$work"
```

[Исходный проект](https://github.com/deepseek-ai/deepseek-harness) · [Адаптация Freehand](https://github.com/overboming/dsh-freehand/tree/v0.1.2) · [Лицензия MIT](LICENSE) · [Сторонние компоненты](THIRD_PARTY_NOTICES.md)
