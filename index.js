/**
 * dsh-remote-workspaces — Host half.
 *
 * Registers the authenticated JSON prefix the browser half calls, plus the two
 * agent tools. No shipped package is imported: everything here talks to the
 * live Cordis services on `ctx`.
 */

import { handle } from './lib/api.js'
import { registerTools } from './lib/tools.js'

export const name = 'dsh-remote-workspaces'

/** Host services this plugin needs before it can activate. */
export const inject = ['webServer', 'connection', 'tools']

/**
 * Register the HTTP prefix and the tools.
 * @param ctx - Host Cordis context.
 */
export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/remote-workspaces',
    handler: (req, res) => handle(ctx, req, res),
  }), 'dsh-remote-workspaces: /remote-workspaces routes')

  ctx.effect(() => registerTools(ctx), 'dsh-remote-workspaces: agent tools')
}
