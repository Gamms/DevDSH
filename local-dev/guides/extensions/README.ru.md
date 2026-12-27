# Каталог расширений DevDSH

[English](README.md) | [简体中文](README.zh.md) | **Русский**

[Первый запуск](../../README.ru.md) · [Сборка](../setup/README.ru.md) · [Настройки](../configuration/README.ru.md) · **58 расширений** · [Обновление и диагностика](../maintenance/README.ru.md)

В исходниках 58 пакетов. Имена и версии взяты из их `package.json`. Один пакет может регистрировать несколько служб. Часть функций включается отдельно в [настройках](../configuration/README.ru.md).

## Проекты, модели и совместная работа (21)

| Пакет | Версия | Назначение |
| --- | --- | --- |
| [`dev-connect`](../../plugins/dev-connect/) | `1.0.0` | Связь с агентами ACP, локальный вебхук и сводка Telegram по выбору пользователя. |
| [`dev-memory`](../../plugins/dev-memory/) | `0.1.0` | Поиск по памяти, импорт контекста и сжатие чата. Серверы памяти запускаются отдельно. |
| [`dev-models`](../../plugins/dev-models/) | `0.1.0` | Назначение моделей для задач и проверки результата. |
| [`dev-project`](../../plugins/dev-project/) | `0.1.0` | Журнал проекта по выбору пользователя и продолжение работы в ветке. |
| [`dev-teams`](../../plugins/dev-teams/) | `1.0.0` | Режимы доступа и передача работы между агентами. |
| [`dev-workspace`](../../plugins/dev-workspace/) | `1.0.0` | Профили проекта, предварительные проверки и диагностика. |
| [`dsh-agent-compare`](../../plugins/dsh-agent-compare/) | `4.1.0` | Сравнение до шести вариантов. Каждый запуск расходует квоту модели. |
| [`dsh-agent-message`](../../plugins/dsh-agent-message/) | `1.6.7` | Передача сообщений между чатами одного процесса и квитанции доставки. |
| [`dsh-context`](../../plugins/dsh-context/) | `0.100.1` | Заполнение контекста и оценка стоимости по кэшированным ценам. |
| [`dsh-llm-fallbacks`](../../plugins/dsh-llm-fallbacks/) | `0.4.1` | Резервная цепочка моделей при сбое основного маршрута. |
| [`dsh-openspec-workflow`](../../plugins/dsh-openspec-workflow/) | `0.1.0` | Панель изменений и команды OpenSpec. Встроенный CLI 1.12.0. |
| [`dsh-plugin-atlassian`](../../plugins/dsh-plugin-atlassian/) | `0.1.0` | Подключение Jira и Confluence через OAuth. |
| [`dsh-plugin-subscriptions`](../../plugins/dsh-plugin-subscriptions/) | `0.8.0` | Подключение поставщиков и управление доступными моделями. |
| [`dsh-quality-review`](../../plugins/dsh-quality-review/) | `0.1.0` | Дополнительная оценка ответа моделью по запросу. |
| [`dsh-routing-suite`](../../plugins/dsh-routing-suite/) | `0.1.2` | Выбор стратегии ответа на запрос. |
| [`@jiesou/dsh-stream-rules`](../../plugins/dsh-stream-rules/) | `0.1.13` | Подсказки по ошибкам PowerShell и регистру путей TypeScript. |
| [`@shengsheng/dsh-taskboard`](../../plugins/dsh-taskboard/) | `0.1.9` | Доска задач, карточки, история запусков и импорт тикетов. |
| [`dsh-telegram`](../../plugins/dsh-telegram/) | `0.5.0` | Управление сеансами из личного чата с ботом. Нужен список пользователей. |
| [`dsh-tokenledger`](../../plugins/dsh-tokenledger/) | `0.1.0` | Локальный учёт токенов. Фоновая сверка с провайдерами выключена. |
| [`dsh-vision-router`](../../plugins/dsh-vision-router/) | `3.1.1` | Обработка изображений. Распознавание требует доступного локального провайдера. |
| [`dsh-selection-ask`](../../plugins/selection-ask/) | `0.1.1` | Цитирование выделенного текста в черновике сообщения. |

## Администрирование (6)

| Пакет | Версия | Назначение |
| --- | --- | --- |
| [`dsh-open-in-agent`](../../waves/admin/dsh-open-in-agent/) | `0.1.0` | Запуск установленного CLI в терминале проекта. Проверьте права выбранного CLI. |
| [`dsh-ops`](../../waves/admin/dsh-ops/) | `0.5.11` | Нативные файловые операции и Niubash. Требуется подготовка среды. |
| [`dsh-relay`](../../waves/admin/dsh-relay/) | `0.5.1` | Доступ через ретранслятор. По умолчанию выключен. |
| [`dsh-remote`](../../waves/admin/dsh-remote/) | `1.5.0` | Работа по SSH с ручным подключением. Телеметрия выключена. |
| [`dsh-ru-pii`](../../waves/admin/dsh-ru-pii/) | `0.1.0` | Маскирование персональных данных по выбору пользователя. Блокирует медиавложения. |
| [`dsh-web-launcher`](../../waves/admin/dsh-web-launcher/) | `0.3.2` | Запуск веб-интерфейса из приложения. |

## Инструменты разработки (10)

| Пакет | Версия | Назначение |
| --- | --- | --- |
| [`craft-mermaid`](../../waves/dev/craft-mermaid/) | `1.0.0` | Подготовка диаграмм Mermaid. |
| [`dsh-browser`](../../waves/dev/dsh-browser/) | `0.1.0` | Автоматизация браузера. Нужен совместимый браузер. |
| [`dsh-checkpoint-rewind`](../../waves/dev/dsh-checkpoint-rewind/) | `0.6.52` | Контрольные точки и возврат к предыдущему состоянию. |
| [`@linxin666/dsh-client-ui-git-graph`](../../waves/dev/dsh-client-ui-git-graph/) | `0.4.14` | История коммитов и ветки локального Git-репозитория. |
| [`@jiaoqsh/dsh-document`](../../waves/dev/dsh-document/) | `0.1.3` | Извлечение содержимого документов через `read_document`. |
| [`dsh-free-search`](../../waves/dev/dsh-free-search/) | `0.9.92` | Поиск через выбранного внешнего поставщика. По умолчанию Bing, ru-RU. |
| [`dsh-freehand`](../../waves/dev/dsh-freehand/) | `0.1.2` | Отдельный режим агента с оболочкой и редактируемым файлом контекста. |
| [`dsh-lsp-actions`](../../waves/dev/dsh-lsp-actions/) | `0.5.40` | Диагностика кода через настроенный языковой сервер в режиме разработки. |
| [`dsh-mcp-manager`](../../waves/dev/dsh-mcp-manager/) | `0.6.0` | Настройки серверов MCP и управление подключениями. |
| [`dsh-open-in-vscode`](../../waves/dev/dsh-open-in-vscode/) | `0.1.6` | Открытие папки проекта в установленном VS Code. |

## Интерфейс (21)

| Пакет | Версия | Назначение |
| --- | --- | --- |
| [`dock-base`](../../waves/ui/dock-base/) | `0.1.2` | Размещение панелей рабочей области. |
| [`dock-files`](../../waves/ui/dock-files/) | `0.2.0` | Навигация по файлам активного проекта. |
| [`dsh-activity-pane`](../../waves/ui/dsh-activity-pane/) | `0.4.0` | Обзор работающих чатов и запросов, ожидающих ответа. |
| [`dsh-always-status-bar`](../../waves/ui/dsh-always-status-bar/) | `0.1.0` | Постоянное отображение строки состояния сообщений. |
| [`@changfenhuang/dsh-annotation`](../../waves/ui/dsh-annotation/) | `1.4.11` | Заметки к выделенным фрагментам ответа. |
| [`dsh-better-sidebar`](../../waves/ui/dsh-better-sidebar/) | `0.18.0` | Боковая панель с проводником, редактором и терминалом. |
| [`@linxin666/dsh-client-ui-message-edit`](../../waves/ui/dsh-client-ui-message-edit/) | `0.4.18` | Редактирование текстовых сообщений пользователя. |
| [`dsh-composer-history`](../../waves/ui/dsh-composer-history/) | `0.8.35` | История ввода в поле сообщения. |
| [`@dsh-external/dsh-drop-to-path`](../../waves/ui/dsh-drop-to-path/) | `0.1.1` | Вставка путей к файлам при перетаскивании или вставке из буфера. |
| [`dsh-effort-slider`](../../waves/ui/dsh-effort-slider/) | `1.3.4` | Настройка уровня рассуждений у поддерживаемых моделей. |
| [`dsh-file-mentions`](../../waves/ui/dsh-file-mentions/) | `1.2.4` | Открытие файлов и папок по путям в ответе. |
| [`@changfenhuang/dsh-genui`](../../waves/ui/dsh-genui/) | `0.22.0` | Интерактивные элементы в ответах. Сбор и отправка статистики выключены. |
| [`dsh-gui-customization`](../../waves/ui/dsh-gui-customization/) | `0.6.5` | Оформление и параметры интерфейса. |
| [`dsh-keyword-searcher`](../../waves/ui/dsh-keyword-searcher/) | `0.1.5` | Полнотекстовый поиск по локальным чатам. |
| [`dsh-notification`](../../waves/ui/dsh-notification/) | `0.2.0` | Уведомления о завершении работы или необходимости ответа. |
| [`dsh-openwhispr`](../../waves/ui/dsh-openwhispr/) | `0.1.0` | Голосовой ввод через отдельно установленное приложение. |
| [`dsh-plan-note`](../../waves/ui/dsh-plan-note/) | `0.1.2` | Замечания к выделенным фрагментам плана перед согласованием. |
| [`dsh-skill-mcp-panel`](../../waves/ui/dsh-skill-mcp-panel/) | `2.1.0` | Боковая панель навыков и серверов MCP. |
| [`dsh-sleep-send`](../../waves/ui/dsh-sleep-send/) | `1.2.3` | Отправка сообщения в выбранное время. |
| [`@vlln/dsh-task-status`](../../waves/ui/dsh-task-status/) | `0.3.1` | Ход фоновых задач над полем ввода. |
| [`dsh-turn-navigator`](../../waves/ui/dsh-turn-navigator/) | `0.5.0` | Переход между репликами длинного чата. |
