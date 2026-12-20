import { isAbsolute } from 'node:path'
import { createSessions } from './sessions.js'
import { runAgy } from './runner.js'

export const name = 'agy-sessions'
export const inject = ['tools', 'sandboxPolicy']

const actions = ['doctor', 'models', 'start', 'send', 'list', 'forget']
const properties = {
  action: { type: 'string', enum: actions },
  name: { type: 'string', description: 'Local alias for start, send or forget; 1–48 letters, digits, - or _.' },
  prompt: { type: 'string', description: 'Text for start or send. Never include secrets.' },
  model: { type: 'string', description: 'Optional ID from models; start only.' },
  effort: { type: 'string', enum: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], description: 'Start only, if supported.' },
  timeoutSec: { type: 'number', description: 'Integer deadline in seconds, 5–480, default 90.' },
}

export function apply(ctx) {
  const invoke = createSessions()
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort())
  ctx.tools.register({
    name: 'agy_session',
    description: 'Consult local Antigravity CLI in plan mode only when authorized. Use {action: doctor|models|start|send|list|forget}. Start/send take name and prompt; start optionally takes model and effort. Requires full access; may consume quota and share project data. Names last until reload. Forget removes only the alias.',
    parameters: { type: 'object', properties, required: ['action'] },
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
    isConcurrencySafe: () => false,
    timeoutMs: 510000,
    async execute(args, exec) {
      const session = exec.agent?.session
      if (!session?.id || exec.host?.id) throw new Error('Local DSH session required.')
      const { mode, workspaceRoot: cwd } = ctx.sandboxPolicy.resolve({ session })
      if (mode !== 'danger-full-access' || !cwd || !isAbsolute(cwd)) {
        throw new Error('Agy requires a local full-access session; no command was started.')
      }
      if (!args || !actions.includes(args.action) || Object.keys(args).some(k => !Object.hasOwn(properties, k))) {
        throw new Error('Invalid agy_session arguments.')
      }
      const signal = AbortSignal.any([lifetime.signal, exec.signal])
      signal.throwIfAborted()
      const scope = JSON.stringify([session.id, exec.agent.id, cwd])
      return invoke(args, { scope, run: (argv, ms) => runAgy(argv, ms, { cwd, signal }) })
    },
  })
}
