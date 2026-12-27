/** R210: Team execution uses the existing mode, budget and handoff owners. */
export const name = 'dev-teams-agent-teams-policy'
export const inject = ['devTeamsWorkMode', 'devTeamsDelegationBudget', 'devTeamsHandoff']

export const WORKFLOW_INSTRUCTIONS = [
  'Команда выполняет текущую задачу в одном checkout. Начни с 1–2 участников и переиспользуй их для продолжения и исправлений.',
  'В каждом поручении укажи цель, разрешённые пути, критерий приёмки, роль и ограничения; не откатывай чужие правки. Одновременно допускается один пишущий участник. Ownership/write_scopes доски не блокируют файлы.',
  'Выбирай готовые задачи сам: зависимости доски не запускают исполнителей автоматически. После завершения зависимости явно продолжи нужного участника.',
  'Доска Team хранит поручения и рабочий статус. Если OpenSpec включён, передавай change/task ID; tasks.md остаётся источником принятой готовности. Проверь Upstream Handoff, текущие файлы и evidence, затем обнови только принятую задачу существующим update с актуальной revision. Отказ, завершённая запись Team или handoff сами не ставят галочку.',
  'Верни замечания ревью прежнему исполнителю с путями и проверками; reviewer проверяет стабильную дельту. Разные имена не доказывают разные модели: используй назначенные роли и фактический маршрут.',
  'При resume сопоставь roster, доску и актуальные задачи/файлы. Участник сохраняет свой доступ: переход lead PLAN→BUILD не повышает права PLAN-читателя; для записи нужен совместимый BUILD-участник.',
  'ASK, analysis/doc/spec и штатный /plan не разрешают запуск или холодное возобновление. В обычном PLAN+auto доступны поручения в прежних границах, без create/update доски, shell и правки кода. Не меняй режим самостоятельно.',
  'OpenSpec и Atlassian необязательны для Team. При выключенном OpenSpec не создавай change; Jira используй только при отдельном включении и настройке. Не закрывай тикеты автоматически. Apply-all и пакет тикетов обрабатываются последовательно.',
].join('\n')

export function apply(ctx) {
  const modes = ctx.devTeamsWorkMode, budget = ctx.devTeamsDelegationBudget, handoff = ctx.devTeamsHandoff
  const roles = () => { try { return ctx.get('devTeamsAgentTeamsRoles') } catch { return undefined } }
  ctx.provide('devTeamsAgentTeamsPolicy', {
    instructions: WORKFLOW_INSTRUCTIONS,
    beforeSpawn({ parent, childId, request }) {
      modes.assertLaunch(parent)
      const lease = handoff.reserveTeam({ parent, childId, request })
      try { modes.prepareChild(parent, childId); return lease }
      catch (error) { lease.failed(); throw error }
    },
    async beforeWake({ parent, sender, targetId, request }) {
      modes.assertMessage(sender)
      const active = budget.isActive(targetId)
      if (!active) {
        modes.assertLaunch(sender)
        if (sender !== parent) modes.assertLaunch(parent)
        await modes.assertContinuation(parent, targetId)
      }
      const role = roles()?.roleFor(parent, targetId)
      const writer = handoff.reserveTeam({ parent, childId: targetId, request: { ...request, ...(role ? { role } : {}) } })
      let start
      try { start = budget.continuation(parent, targetId) }
      catch (error) { writer.failed(); throw error }
      return { failed() { start.failed(); writer.failed() } }
    },
  })
}

export default { name, inject, apply }
