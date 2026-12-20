import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSessions } from './sessions.js'

const start = { action: 'start', name: '对话_1-A', prompt: 'hello' }
const send = { ...start, action: 'send', prompt: 'next' }
const forget = { action: 'forget', name: start.name }
const list = { action: 'list' }
const ok = (fields = {}) => JSON.stringify({
  status: 'SUCCESS', conversation_id: 'conv-1', response: 'answer', ...fields,
})

test('start and send use exact argv, retaining model and effort but not timeout', async () => {
  const sessions = createSessions()
  const calls = []
  const host = { scope: 'a', run: async (...args) => { calls.push(args); return ok() } }
  const prompt = 'say "hi" & echo\n你好'
  assert.equal(await sessions({ ...start, model: 'vendor/m-1.0', effort: 'low', prompt }, host), 'answer')
  assert.equal(await sessions({ ...send, timeoutSec: 5 }, host), 'answer')
  const flags = ['--disable-slash-commands', '--mode', 'plan', '--print-timeout']
  const options = ['--output-format', 'json', '--model', 'vendor/m-1.0', '--effort', 'low']
  assert.deepEqual(calls, [
    [[...flags, '90s', ...options, '-p', prompt], 90000],
    [[...flags, '5s', ...options, '--conversation', 'conv-1', '-p', 'next'], 5000],
  ])
})

test('names are local to a scope and instance; forget never calls the CLI', async () => {
  const sessions = createSessions()
  const a = { scope: 'a', run: async () => ok() }
  const b = { scope: 'b', run: async () => ok({ conversation_id: 'conv-2' }) }
  assert.equal(await sessions(start, a), 'answer')
  assert.match(await sessions(start, a), /already exists/)
  assert.equal(await sessions(list, a), start.name)
  assert.equal(await sessions(list, b), 'No sessions.')
  assert.match(await sessions(send, b), /not found/)
  assert.match(await createSessions()(send, a), /not found/)
  assert.equal(await sessions(start, b), 'answer')
  assert.match(await sessions(forget, { scope: 'a' }), /locally/)
  assert.match(await sessions(send, a), /not found/)
  assert.equal(await sessions(send, b), 'answer')
  assert.equal(await sessions(start, a), 'answer')
})

test('invalid arguments never reach run', async () => {
  const sessions = createSessions()
  let calls = 0
  const host = { scope: 'a', run: async () => { calls++; return ok() } }
  for (const invalid of [
    { action: 'continue' }, { name: '' }, { name: 'a.b' }, { name: '汉'.repeat(49) },
    { prompt: '  ' }, { prompt: 'x\0' }, { prompt: 'x'.repeat(16001) },
    { model: '--continue' }, { effort: 'maximal' }, { ...send, effort: 'low' },
    { ...list, model: 'm' }, { timeoutSec: 4 }, { timeoutSec: 481 },
    { timeoutSec: 5.5 }, { timeoutSec: '90' }, { timeoutSec: null },
  ]) assert.match(await sessions({ ...start, ...invalid }, host), /^Error:/)
  assert.match(await sessions(start, { ...host, scope: '' }), /^Error:/)
  assert.equal(calls, 0)
  assert.equal(await sessions({ ...start, name: '汉'.repeat(48), timeoutSec: 480 }, host), 'answer')
})

test('errors and invalid replies expose no raw text and reserve no name', async () => {
  const sessions = createSessions()
  for (const run of [
    () => { throw new Error('PRIVATE') }, async () => { throw new Error('PRIVATE') },
    async () => 'PRIVATE', async () => 'null', async () => ok({ status: 'FAIL', response: 'PRIVATE' }),
    async () => ok({ conversation_id: '' }), async () => ok({ conversation_id: '--continue' }),
    async () => ok({ response: ' ' }), async () => ok({ response: { text: 'PRIVATE' } }),
    async () => ok({ response: 'x'.repeat(1_048_576) }),
  ]) {
    const error = await sessions(start, { scope: 'a', run })
    assert.match(error, /^Error:/)
    assert.doesNotMatch(error, /PRIVATE/)
    assert.equal(await sessions(list, { scope: 'a' }), 'No sessions.')
  }
  assert.equal(await sessions(start, { scope: 'a', run: async () => ok() }), 'answer')
})

test('mismatched conversation does not overwrite a valid mapping', async () => {
  const sessions = createSessions()
  const host = { scope: 'a', run: async () => ok() }
  await sessions(start, host)
  const run = async () => ok({ conversation_id: 'wrong', response: 'PRIVATE' })
  const error = await sessions(send, { ...host, run })
  assert.match(error, /mismatch/)
  assert.doesNotMatch(error, /PRIVATE/)
  assert.equal(await sessions(send, host), 'answer')
})

test('reject synchronous reentry and pending mutations, allow unrelated scopes', async () => {
  const sessions = createSessions()
  const host = { scope: 'a', run: async () => ok() }
  let release, nested
  const run = () => {
    nested = sessions(start, host)
    return new Promise(resolve => { release = resolve })
  }
  const pending = sessions(start, { ...host, run })
  assert.match(await nested, /busy/)
  assert.match(await sessions(forget, host), /busy/)
  assert.equal(await sessions(start, { ...host, scope: 'b' }), 'answer')
  release(ok())
  assert.equal(await pending, 'answer')
  const next = sessions(send, { ...host, run })
  assert.match(await sessions(send, host), /busy/)
  release(ok())
  assert.equal(await next, 'answer')
})

test('diagnostics use fixed argv; diagnostic and turn output are bounded', async () => {
  const sessions = createSessions()
  const long = 'x'.repeat(20000)
  const calls = []
  const host = { scope: 'a', run: async argv => { calls.push(argv); return long } }
  for (const action of ['doctor', 'models']) {
    assert.equal((await sessions({ action }, host)).length, 16000)
  }
  assert.deepEqual(calls, [['--version'], ['models']])
  const run = async () => ok({ response: long })
  assert.equal((await sessions(start, { ...host, run })).length, 16000)
  assert.equal(await sessions(list, host), start.name)
})

test('scope and total limits include pending starts and recover after failure or forget', async () => {
  const sessions = createSessions()
  const host = { scope: 'a', run: async () => ok() }
  for (let i = 0; i < 32; i++) {
    assert.equal(await sessions({ ...start, name: String(i) }, host), 'answer')
  }
  assert.match(await sessions(start, host), /limit/)
  for (let i = 32; i < 255; i++) {
    assert.equal(await sessions(start, { ...host, scope: String(i) }), 'answer')
  }
  const pending = sessions(start, { scope: 'b', run: async () => 'invalid' })
  const extra = { ...host, scope: 'c' }
  assert.match(await sessions(start, extra), /limit/)
  assert.match(await pending, /^Error:/)
  assert.equal(await sessions(start, extra), 'answer')
  assert.match(await sessions(start, { ...host, scope: 'd' }), /limit/)
  await sessions({ ...forget, name: '0' }, host)
  assert.equal(await sessions(start, host), 'answer')
})
