/**
 * dsh-plan-note — host entry (client-only plugin).
 *
 * Adapted from 0-0-user/dsh-plan-note@0.1.2 (MIT). All UI logic lives in
 * exports["./client"] -> lib/client.js; this minimal host export allows Cordis
 * to mount the entry and expose dsh.client to the web/desktop frontend.
 */
export const name = 'dsh-plan-note'
export const inject = []
export function apply(_ctx) {
  // Client-only plugin; host hooks (user-questions/request, Telegram, db-verify-policy) remain untouched.
}
