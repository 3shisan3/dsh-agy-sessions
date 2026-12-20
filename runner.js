import childProcess from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const windows = process.platform === 'win32'
const command = windows ? 'agy.exe' : 'agy'
const outputLimit = 4 * 1024 * 1024

function failure(code) {
  const error = new Error(code)
  error.code = code
  if (code === 'AGY_ABORTED') error.name = 'AbortError'
  return error
}

function absolute(value) {
  if (typeof value !== 'string' || value.includes('\0')) return false
  // Reject drive-relative, current-drive, device and UNC paths on Windows.
  return windows ? /^[A-Za-z]:[\\/]/.test(value) : path.isAbsolute(value)
}

function outside(root, file) {
  const rel = path.relative(root, file)
  return path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep)
}

async function locate(cwd) {
  const project = await fs.realpath(cwd)
  const home = os.homedir()
  const dirs = []
  if (windows && absolute(process.env.LOCALAPPDATA)) {
    dirs.push(path.join(process.env.LOCALAPPDATA, 'agy', 'bin'))
  }
  if (absolute(home)) {
    dirs.push(path.join(home, '.local', 'bin'), path.join(home, '.agy', 'bin'))
  }
  dirs.push(...(process.env.PATH || '').split(path.delimiter))

  // Check both the supplied path and its real target (junctions and symlinks).
  const candidates = [...new Set(dirs)].filter(dir => absolute(dir) && outside(cwd, dir))
  const resolved = await Promise.all(candidates.map(dir => fs.realpath(dir).catch(() => null)))
  const safe = [...new Set(resolved)].filter(dir => absolute(dir) && outside(project, dir)
    && !dir.includes(path.delimiter))
  for (const dir of safe) {
    try {
      const file = await fs.realpath(path.join(dir, command))
      if (!absolute(file) || !outside(project, file)) continue
      if (windows && path.extname(file).toLowerCase() !== '.exe') continue
      if (!(await fs.stat(file)).isFile()) continue
      await fs.access(file, fs.constants.X_OK)
      return { file, env: childEnv(safe) }
    } catch {
      // Missing or inaccessible install; never fall back to an unqualified name.
    }
  }
}

function childEnv(dirs) {
  const env = { PATH: dirs.join(path.delimiter) }
  // Keep local login/config discovery, not host tokens, proxies or loader flags.
  for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SYSTEMROOT',
    'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'LANG', 'LC_ALL']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

/** Execute only host-built arguments after the caller checks full access. */
export async function runAgy(argv, timeoutMs, { cwd, signal } = {}) {
  if (!absolute(cwd) || !Array.isArray(argv) || argv.some(arg => typeof arg !== 'string' || arg.includes('\0'))
    || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 0x7fffffff) {
    throw failure('AGY_INVALID')
  }
  if (signal?.aborted) throw failure('AGY_ABORTED')
  const args = [...argv]
  return new Promise((resolve, reject) => {
    const stdout = []
    let bytes = 0
    let child
    let done = false
    const abort = () => finish('AGY_ABORTED')
    const fail = () => finish('AGY_FAILED')
    const timer = setTimeout(() => finish('AGY_TIMEOUT'), timeoutMs)
    signal?.addEventListener('abort', abort, { once: true })

    function finish(code) {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (!code) return resolve(Buffer.concat(stdout).toString('utf8'))
      if (child) {
        if (child.exitCode == null && child.signalCode == null) {
          try { child.kill('SIGKILL') } catch { /* already gone */ }
        }
        child.stdout?.destroy()
        child.stderr?.destroy()
      }
      reject(failure(code))
    }

    function collect(chunk, keep) {
      if (done) return
      bytes += chunk.length
      if (bytes > outputLimit) return finish('AGY_OUTPUT_LIMIT')
      if (keep) stdout.push(chunk)
    }

    locate(cwd).then(target => {
      if (done) return
      if (!target) return finish('AGY_NOT_FOUND')
      child = childProcess.spawn(target.file, args, {
        cwd, env: target.env, shell: false, windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      child.on('error', fail)
      child.stdout.on('error', fail).on('data', chunk => collect(chunk, true))
      child.stderr.on('error', fail).on('data', chunk => collect(chunk, false))
      child.once('close', code => code === 0 ? finish() : fail())
    }).catch(fail)
  })
}
