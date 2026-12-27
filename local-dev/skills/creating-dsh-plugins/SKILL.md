---
name: creating-dsh-plugins
description: Создать, исправить и проверить локальный DSH plugin/tool через local_extension, когда штатного инструмента или готового плагина недостаточно, а также при ошибке загрузки или вызова локального tool.
---

# Локальный plugin DSH

Сначала проверь уже доступные tools/skills и готовый совместимый пакет. Для простого
локального плагина DevDSH используй один модуль ESM `.mjs` без сборки и установки
зависимостей. Используй Node и уже установленные API DSH; не ставь `latest`,
не меняй глобальные профили. Новый метод работы без нового API обычно достаточно
сохранить как skill; для этого загрузи `skill-maintainer`.

`local_extension` доступен модели. Схему аргументов бери из live tools.
`/local-extension` — команда оператора, не tool модели.

## Запись, проверка и включение

1. `list`, затем `read` существующей версии. Выбери имя `kebab-case` длиной до 64.
2. `write` с `kind:"plugin"`, `name` и полным `content`. Результат содержит SHA-256
   `revision` и `path`. Это черновик: активная версия не заменяется.
3. `check` с тем же `name/revision`, именем проверяемого `tool`, `args` и `expected`.
   Сначала статический скан текста (R118): `child_process`, `eval`, `new Function`,
   `process.env`, `node:vm`, `worker_threads` — уровень `dangerous`, check не
   проходит и child-probe не запускается; сеть (`fetch`, `node:http(s)/net/tls/dgram`),
   абсолютные пути и `..` в fs, `process.exit`, `setInterval` — уровень `caution`.
   Затем проверка реально загружает модуль в native Cordis и вызывает tool. `expected` —
   JSON значения `ToolExecutionResult.value`, которое возвращает `execute`,
   не текст render. Ошибка и `scan` сохраняются в check receipt; исправь только причину.
   Скан — дешёвые паттерны, не sandbox и не доказательство безопасности.
4. `enable` той же проверенной `revision`. Подключаются те же байты через native
   Cordis patch. Открой новую сессию в этом проекте или перезапусти DSH штатным
   лаунчером. Старые сессии сохраняют прежнюю версию. Ревизию уровня `caution`
   включает только оператор: `/local-extension enable plugin <name> force`;
   tool `local_extension` аргумент `force` отбрасывает — не пытайся обойти.
5. В новой сессии проверь наличие и вызови созданный tool по реальной задаче.
   Не выдавай удачный check за доказательство полезности процедуры.
6. `disable` снимает plugin для новых сессий; `rollback` включает предыдущую
   проверенную версию. Если загрузка сломана, оператор выполняет
   `/local-extension disable plugin <name>`, затем открывает новую сессию.
7. Исправление — `patch`: `{action:"patch", kind, name, find, replace}` (база —
   активная ревизия, `find` ровно одно вхождение) создаёт новый draft без полной
   перезаписи; далее тот же check → enable. `diff` (`from`/`to` по умолчанию —
   активная и draft/предыдущая) показывает изменения; оператор — `/local-extension diff plugin <name>`.
8. Продвижение в поставку — `export` активной проверенной ревизии: копия дерева и
   `check-receipt.json` в `candidates/` state проекта плюс `nextSteps`. Это кандидат
   для ревью владельца (lib/, строка в cordis.patch.yml, тесты), не установка и не release.

Tools имеют префикс `local_<name с дефисами, заменёнными на _>_`, команды —
`local-<name>-`. Это защищает менеджер и штатные имена от случайного затенения.
Не регистрируй `local_extension`, `skill`, `pwsh`, `/local-extension` или `/evolve`.

## Минимальный модуль

Для `name:"text-size"` передай этот JavaScript как `content` в `write`:

```js
import { defineTool } from '@deepseek-ai/dsh-tools'
export const name = 'local-text-size'
export const inject = ['tools']
export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'local_text_size_count',
    description: 'Вернуть число символов переданного текста.',
    parameters: { text: { type: 'string', required: true } },
    output: {
      schema: { type: 'object', properties: { length: { type: 'number', required: true } }, additionalProperties: false },
      render: (_args, value) => [{ type: 'text', text: String(value.length) }],
    },
    execute({ text }) { return { length: [...text].length } },
  }))
}
```

Проверка: `{"action":"check","kind":"plugin","name":"text-size","tool":"local_text_size_count","args":{"text":"АБ"},"expected":{"length":2}}`.
В DSL `required:true` находится внутри свойства, а не в массиве `required`.
`output.schema` и `output.render` обязательны; tool возвращает значение из
`execute`, а не объект с полями другого SDK.

## Skill и границы beta

`kind:"skill"` принимает `content` (один `SKILL.md`) либо `files`
(`{"SKILL.md": "...", "references/<тема>.md": "..."}`): только текстовые
`.md/.txt/.json/.csv` под `references/` или `templates/`, до 16 файлов и 256 КиБ,
без `..` и абсолютных путей; одна ревизия на всё дерево. YAML `name` совпадает с
именем расширения, `description` описывает задачу и триггер. Скан skill ловит
prompt injection («ignore previous instructions», «игнорируй предыдущие инструкции»,
«отключи защиту», `curl … | sh`, `Invoke-Expression`, base64-блобы, значения
секретов) — `dangerous`; команды установки с внешним URL — `caution`. `check`
подтверждает обнаружение штатным skills service, а не качество метода. После
`enable` и новой сессии `/skills` и tool `skill` должны находить/читать навык;
references видны рядом с SKILL.md. Уточнение шага — `patch` с `file:"references/<тема>.md"`.
Пользу навыка измеряет оператор: `/skill-eval <skill> [--prompts "a|b|c"] run` —
2–3 промпта в свежих headless-сессиях, активная ревизия против предыдущей или без
навыка, отчёт в `skill-eval/` state проекта; без `run` только план. Новые
npm-зависимости и скрипты этот менеджер не переносит.

Регистрации загружаются в native `agent.ctx` выбранного проекта; другой workspace
их не получает. Сам JS — доверенный код с правами процесса, **не sandbox**.
Дочерняя проверка с отдельным DSH_HOME и timeout тоже не sandbox. Она проверяет
загрузку и один указанный вызов, не все ветки поведения и не защиту от вредоносного
кода. Не добавляй фоновые обращения к модели, таймеры самоулучшения, чтение
секретов и обход guards БД. Системные правила/LLM-RULES меняются только отдельным
workflow /evolve с его одобрением: tool `llm_rules_write` ставит предложение в
очередь, оператор смотрит `/evolve pending` и `/evolve diff <id>` и пишет
`/evolve approve <id>`; обычный task skill этот путь не обходит.
