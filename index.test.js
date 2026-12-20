import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from './index.js'
test('host refuses restricted, remote and disposed executions', async () => {
  let tool, dispose, mode = 'workspace-write'
  apply({ tools: { register(t) { tool = t } }, effect(f) { dispose = f() },
    sandboxPolicy: { resolve: () => ({ mode, workspaceRoot: process.cwd() }) } })
  const exec = { agent: { id: 'lead', session: { id: 's' } }, signal: new AbortController().signal }
  const list = { action: 'list' }
  await assert.rejects(tool.execute(list, exec), /full-access/)
  mode = 'danger-full-access'
  await assert.rejects(tool.execute(list, { ...exec, host: { id: 'other' } }), /Local/)
  await assert.rejects(tool.execute({ ...list, cwd: '/' }, exec), /Invalid/)
  assert.equal(await tool.execute(list, exec), 'No sessions.')
  dispose()
  await assert.rejects(tool.execute(list, exec), { name: 'AbortError' })
})
