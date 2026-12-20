import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter, getEventListeners } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { runAgy } from './runner.js'

const win = process.platform === 'win32'
const base = win ? 'C:/mock' : '/mock'
const cwd = path.join(base, 'project')
const home = path.join(base, 'home')
const local = path.join(home, 'local')
const external = path.join(base, 'tools')
const alias = path.join(base, 'alias')
const exe = dir => path.join(dir, win ? 'agy.exe' : 'agy')
const preferred = win ? path.join(local, 'agy', 'bin') : path.join(home, '.local', 'bin')

// Mock discovery as well as creation; no disk fixtures or installed CLI needed.
function fixture(t, act = () => {}, installed = [exe(preferred)]) {
  const original = process.env
  process.env = {
    HOME: home, LOCALAPPDATA: local,
    PATH: ['', '.', 'relative', cwd, path.join(cwd, 'bin'), alias, external].join(path.delimiter),
    DSH_KEY: 'private', API_TOKEN: 'private', NODE_OPTIONS: 'private', HTTPS_PROXY: 'private',
  }
  t.after(() => { process.env = original })
  t.mock.method(os, 'homedir', () => home)
  t.mock.method(fs, 'realpath', async p => {
    if (p === alias) return path.join(cwd, 'hidden')
    if (p === exe(external)) return exe(cwd)
    return p
  })
  t.mock.method(fs, 'stat', async file => ({ isFile: () => installed.includes(file) }))
  t.mock.method(fs, 'access', async () => {})
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.kill = t.mock.fn(() => true)
  const spawn = t.mock.method(childProcess, 'spawn', () => {
    queueMicrotask(() => act(child))
    return child
  })
  return { child, spawn, installed }
}

test('uses preferred absolute CLI, preserves literal argv and split UTF-8, filters env', async t => {
  const argv = ['--print', 'a & | $(x) " %foo%']
  const { spawn } = fixture(t, child => {
    const bytes = Buffer.from('你好\n')
    child.stdout.write(bytes.subarray(0, 1))
    child.stdout.write(bytes.subarray(1))
    child.stderr.write('private')
    child.emit('close', 0)
  })
  assert.equal(await runAgy(argv, 1000, { cwd }), '你好\n')
  const [file, args, opts] = spawn.mock.calls[0].arguments
  assert.equal(file, exe(preferred))
  assert.deepEqual(args, argv)
  assert.equal(opts.shell, false)
  assert.equal(opts.cwd, cwd)
  assert.equal(opts.env.HOME, home)
  for (const key of ['DSH_KEY', 'API_TOKEN', 'NODE_OPTIONS', 'HTTPS_PROXY']) {
    assert.equal(opts.env[key], undefined)
  }
  const dirs = opts.env.PATH.split(path.delimiter)
  assert.ok(dirs.includes(external))
  assert.ok(dirs.every(dir => path.isAbsolute(dir) && !dir.startsWith(cwd) && dir !== alias))
})

test('rejects project files, symlink targets, relative paths and bare-name fallback', async t => {
  const { spawn } = fixture(t, undefined, [cwd, path.join(cwd, 'bin'), path.join(cwd, 'hidden'),
    'relative', '.'].map(exe))
  await assert.rejects(runAgy([], 1000, { cwd }), { code: 'AGY_NOT_FOUND' })
  assert.equal(spawn.mock.callCount(), 0)
})

test('falls back to ~/.agy/bin and then an absolute PATH entry', async t => {
  const fallback = exe(path.join(home, '.agy', 'bin'))
  const other = path.join(base, 'other')
  const { spawn, installed } = fixture(t, child => child.emit('close', 0), [fallback, exe(other)])
  process.env.PATH += path.delimiter + other
  await runAgy([], 1000, { cwd })
  installed.shift()
  await runAgy([], 1000, { cwd })
  assert.deepEqual(spawn.mock.calls.map(call => call.arguments[0]), [fallback, exe(other)])
})

test('invalid inputs and pre-abort never spawn', async t => {
  const { spawn } = fixture(t)
  await assert.rejects(runAgy([], 50, { cwd: '.' }), { code: 'AGY_INVALID' })
  await assert.rejects(runAgy(['x\0y'], 50, { cwd }), { code: 'AGY_INVALID' })
  await assert.rejects(runAgy([], 0, { cwd }), { code: 'AGY_INVALID' })
  await assert.rejects(runAgy([], 50, { cwd, signal: AbortSignal.abort('private') }),
    { name: 'AbortError', message: 'AGY_ABORTED' })
  assert.equal(spawn.mock.callCount(), 0)
})

for (const code of ['AGY_TIMEOUT', 'AGY_ABORTED', 'AGY_OUTPUT_LIMIT']) {
  test(`${code} stops the process and releases listeners`, async t => {
    const controller = new AbortController()
    const { child } = fixture(t, proc => {
      if (code === 'AGY_ABORTED') controller.abort('private')
      if (code === 'AGY_OUTPUT_LIMIT') {
        proc.stdout.write(Buffer.alloc(4 * 1024 * 1024))
        proc.stderr.write('!')
      }
    })
    await assert.rejects(runAgy([], code === 'AGY_TIMEOUT' ? 30 : 1000, { cwd, signal: controller.signal }),
      { code, message: code })
    assert.deepEqual(child.kill.mock.calls.map(call => call.arguments), [['SIGKILL']])
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  })
}

for (const event of ['close', 'error']) {
  test(`redacts output and diagnostics on ${event}`, async t => {
    fixture(t, child => {
      child.stdout.write('private')
      child.stderr.write('private')
      child.emit(event, event === 'close' ? 1 : new Error('private'))
    })
    await assert.rejects(runAgy(['private'], 1000, { cwd }), { message: 'AGY_FAILED' })
  })
}
