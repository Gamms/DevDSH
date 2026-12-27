---
requires:
  bins: [openspec]
name: openspec-workflow
description: Статусы task и проверка выбранного OpenSpec change в DSH — единый tasks.md, evidence для done, validate --strict, конфликт ревизии, панель OpenSpec. Создание, разработка, правка и архив change — навыки opsx-propose, opsx-apply, opsx-update, opsx-archive.
---

# OpenSpec workflow в DSH

Адаптация packaged skills `wellorbetter/dsh-product-delivery-workflow@1.0.0`
под DSH: UI остаётся штатным OpenSpec board/viewer. Этот skill не создаёт
`.dsh/plans` и не заменяет `openspec/changes/<change>/tasks.md`.

## Железные правила

1. Пользовательские инструкции проекта важнее шаблона skill.
2. Нетривиальная feature при OpenSpec-first=on: сначала валидный change
   (proposal/spec/design/tasks), потом production-код. `openspec validate
   <change> --strict` — обязательный gate.
3. Источник задач один: `openspec/changes/<change>/tasks.md`. Stable ID
   (`5.1`, `R48`) не выдумывать заново. Сгенерированная спецификация не
   считается выполненной задачей.
4. Child-задачи — только native subagents DSH. Handoff не завершает task.
5. Генерация артефактов сама по себе не запускает apply, review или archive.
6. Панель Git показывает данные только для чтения. Изменения Git выполняй штатными инструментами по запросу пользователя с сохранением разрешений.

## Как работать

Базовые навыки OpenSpec 1.12.0 поставляются этим независимым плагином и доступны в `/skills`:
`opsx-explore`, `opsx-propose`, `opsx-apply`, `opsx-update`, `opsx-sync`, `opsx-archive`.
Одноимённые slash-команды загружают навык и отправляют запрос текущему агенту.
`/opsx-explore <тема>` исследует без правок, init и обязательного change.
Остальные команды используют локальный CLI и требуют BUILD. Исследование в ASK/PLAN
использует чтение файлов, поскольку shell выключен. Команды не переключают режимы.
В BUILD read-only explore задаётся инструкцией; для запрета записи выберите доступ только для чтения.
Propose/update не реализуют код; sync переносит delta specs без архивации.
`openspec explore` и `openspec sync` не являются CLI-командами; CLI `openspec update`
обновляет инструкции tools, а `/opsx-update` уточняет артефакты выбранного change.

1. `/openspec status` или панель «Изменения OpenSpec» — увидеть changes и выбранный change.
2. `/openspec select <change>` — bounded контекст change попадает в prompt.
3. Менять checkbox только после проверки; для `done` нужна evidence.
4. Конфликт ревизии: перечитать файл, не перезаписывать чужие строки.
