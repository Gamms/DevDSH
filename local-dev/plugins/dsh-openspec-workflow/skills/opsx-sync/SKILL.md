---
name: opsx-sync
description: Перенести delta specs выбранного OpenSpec change в основные specs с сохранением остальных требований, оставив change активным.
license: MIT
metadata:
  source: '@fission-ai/openspec@1.12.0 core sync'
  adaptation: DSH, русский workflow
---

# Синхронизация спецификаций

Рабочая папка — проект текущей сессии; общение/артефакты на русском.
`openspec` = `node "<каталог CLI OpenSpec, указанный командой>/bin/openspec.js"`.
CLI требует BUILD; режимы и подтверждения сохраняются. Не используй глобальный CLI/npx.

1. Определи change по запросу/контексту, иначе `openspec list --json` и выбор.
2. Получи `openspec status --change <name> --json` и
   `openspec instructions specs --change <name> --json`.
   Прочитай delta specs по реальным artifactPaths и соответствующие main specs под
   `<planningHome.root>/openspec/specs/`. Сохрани существующие пути capability.
3. Проверь `openspec validate <name> --strict --no-interactive`.
   Сопоставь ADDED/MODIFIED/REMOVED/RENAMED Requirements с текущими main specs.
   Переноси изменения по смыслу, сохраняя остальные требования и сценарии.
   При неоднозначном удалении/переименовании или конфликте с чужой правкой уточни решение.
4. Для новой capability запиши Purpose и `## Requirements`, для существующей
   сохрани Purpose и незатронутые блоки. Не копируй delta-заголовки в main spec.
   Перечитай файлы перед записью. Уже синхронизированное изменение не дублируй.
5. Выполни `openspec validate --specs --strict --no-interactive`.
   Покажи добавленные/изменённые/удалённые требования и результат проверки.

Не архивируй, не перемещай и не удаляй change; tasks и production-код не меняются.
Команды CLI `openspec sync` нет: слияние выполняет агент через файловые инструменты.

## Связь с тикетом

Прочитай openspec_ticket action=read. Связь changes/<name> сохраняется
после архивации под исходным id; не удаляй её. После синхронизации новых основных
specs можно перенести тикет изменения на specs/<capability>/spec.md через action=set
с актуальной expectedRevision, если собственной связи ещё нет. Не заменяй чужую
связь без запроса, не считай запись метаданных обновлением статуса в Jira.
