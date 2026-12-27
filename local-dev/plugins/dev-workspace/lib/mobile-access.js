import { createMobileAccessController } from './mobile-access-core.js'
import { resolveDshHome } from './project-presets.js'

export const name = 'dev-mobile-access'
export const inject = ['commands', 'connection', 'webServer', 'credentials']
export function apply(ctx) {
  const controller = createMobileAccessController({ home: resolveDshHome(), context: ctx })
  ctx.effect(() => () => controller.dispose())
  ctx.commands.register({
    definitionId: 'dev-workspace/mobile', name: 'mobile', description: 'Мобильный доступ: status | start | stop | revoke-all',
    recordInput: false,
    async handler({ rawInput }) {
      try {
        switch (rawInput?.trim() || 'status') {
          case 'start':
            if (process.env.DEVDSH_MOBILE !== 'on') throw Error('Для запуска задайте DEVDSH_MOBILE=on на хосте')
            if (process.env.DEVDSH_MOBILE_PASSWORD) await controller.setPassword(process.env.DEVDSH_MOBILE_PASSWORD)
            await controller.start()
            break
          case 'stop': await controller.stop(); break
          case 'revoke-all': await controller.revokeAll(); break
          case 'status': break
          default: throw Error('status | start | stop | revoke-all')
        }
        const { status, urls, fingerprint, message } = controller.snapshot()
        return { kind: 'success', text: JSON.stringify({ status, urls, fingerprint, message }) }
      } catch (error) { return { kind: 'error', text: error.publicMessage || error.message } }
    },
  })
}
