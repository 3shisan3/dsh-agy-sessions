const MAX_PER_SCOPE = 32
const MAX_TOTAL = 256
const MAX_OUTPUT = 16_000
const MAX_STDOUT = 1_048_576
const EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max']
const NAME = /^[A-Za-z0-9_\p{Unified_Ideograph}-]{1,48}$/u
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

function output(text) {
  if (text.length <= MAX_OUTPUT) return text
  const suffix = '\n[truncated]'
  return text.slice(0, MAX_OUTPUT - suffix.length).replace(/[\uD800-\uDBFF]$/, '') + suffix
}

function turnArgs(prompt, seconds, { model, effort, id }) {
  const argv = [
    '--disable-slash-commands', '--mode', 'plan',
    '--print-timeout', `${seconds}s`, '--output-format', 'json',
  ]
  if (model) argv.push('--model', model)
  if (effort) argv.push('--effort', effort)
  if (id) argv.push('--conversation', id)
  argv.push('-p', prompt)
  return argv
}

// Create once per plugin instance. Only the host supplies the scope and runner.
export function createSessions() {
  const scopes = new Map()
  const busy = new Set()
  let slots = 0 // Includes in-flight starts, even in other scopes.

  return async function sessions(args, { scope, run } = {}) {
    if (typeof scope !== 'string' || !scope.trim()) return 'Error: missing host scope.'
    if (busy.has(scope)) return 'Error: this scope is busy.'
    if (!args || typeof args !== 'object' || Array.isArray(args)) return 'Error: invalid arguments.'
    const { action, name, prompt, model, effort, timeoutSec = 90 } = args
    if (!Number.isInteger(timeoutSec) || timeoutSec < 5 || timeoutSec > 480) {
      return 'Error: timeoutSec must be an integer from 5 to 480.'
    }
    const start = action === 'start'
    if (!start && (model !== undefined || effort !== undefined)) {
      return 'Error: model and effort are only allowed on start.'
    }
    const entries = scopes.get(scope) ?? new Map()
    if (action === 'list') return [...entries.keys()].join('\n') || 'No sessions.'
    const diagnostic = action === 'doctor' || action === 'models'
    if (!diagnostic && !start && action !== 'send' && action !== 'forget') {
      return 'Error: unknown action.'
    }
    if (!diagnostic && (typeof name !== 'string' || !NAME.test(name))) {
      return 'Error: name must be 1–48 ASCII letters, digits, Han characters, _ or -.'
    }
    const existing = entries.get(name)
    if (start && existing) return 'Error: session already exists. Use send or forget.'
    if (!diagnostic && !start && !existing) return 'Error: session not found in this scope.'
    if (action === 'forget') {
      entries.delete(name)
      slots--
      if (!entries.size) scopes.delete(scope)
      return `Forgot ${name} locally. The agy conversation was not deleted.`
    }
    if (!diagnostic && (typeof prompt !== 'string' || prompt.length > 16_000 || !prompt.trim() || prompt.includes('\0'))) {
      return 'Error: provide a nonblank prompt of at most 16000 characters without NUL.'
    }
    if (model !== undefined && (typeof model !== 'string' || !MODEL.test(model))) return 'Error: invalid model ID.'
    if (effort !== undefined && !EFFORTS.includes(effort)) return 'Error: invalid effort.'
    if (start && (entries.size >= MAX_PER_SCOPE || slots >= MAX_TOTAL)) {
      return 'Error: session limit reached. Forget an unused mapping first.'
    }
    if (busy.size >= MAX_TOTAL) return 'Error: too many active requests.'

    // Reserve before calling run: even a synchronous callback can re-enter.
    busy.add(scope)
    if (start) slots++
    try {
      const argv = diagnostic
        ? [action === 'doctor' ? '--version' : 'models']
        : turnArgs(prompt, timeoutSec, existing ?? { model, effort })
      const stdout = await run(argv, timeoutSec * 1000)
      if (typeof stdout !== 'string' || stdout.length > MAX_STDOUT || !stdout.trim()) {
        return 'Error: missing or oversized agy output.'
      }
      if (diagnostic) return output(stdout.trim())

      const result = JSON.parse(stdout)
      const id = result?.conversation_id
      if (result?.status !== 'SUCCESS' || typeof id !== 'string' || !ID.test(id) ||
          typeof result.response !== 'string' || !result.response.trim()) {
        return 'Error: unsuccessful or invalid agy response.'
      }
      if (existing && existing.id !== id) return 'Error: conversation ID mismatch.'
      if (start) {
        entries.set(name, { id, model, effort })
        scopes.set(scope, entries)
      }
      return output(result.response)
    } catch {
      // CLI and JSON errors can contain prompts, account details or local paths.
      return 'Error: agy failed or returned invalid JSON. Check CLI availability and sign-in.'
    } finally {
      if (start && !entries.has(name)) slots--
      busy.delete(scope)
    }
  }
}
