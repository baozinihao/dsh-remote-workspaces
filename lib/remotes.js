/**
 * Remote location plumbing for WSL distros and SSH targets.
 *
 * Everything here is plain Node (child_process + fs): the Host half runs in the
 * Desktop process, so `wsl.exe` and `ssh.exe` are executed directly. Functions
 * never throw for a user-caused failure; they return `{ ok: false, error }` so the
 * dialog and the agent tool can show one message.
 */

import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Timeout for a short probe (distro list, connectivity check). */
const PROBE_TIMEOUT_MS = 20_000
/** Timeout for a directory listing round-trip. */
const LIST_TIMEOUT_MS = 30_000
/** Timeout for an agent-requested command; long enough for a build step. */
export const EXEC_TIMEOUT_MS = 15 * 60_000

/** Strip NULs and a UTF-8/UTF-16 BOM, and normalize CRLF. */
function cleanText(text) {
  return text.replace(/\u0000/g, '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
}

/**
 * Decode a captured child buffer.
 *
 * `wsl.exe` prints some of its own messages as UTF-16LE while a Linux
 * program's stdout is UTF-8; interleaved NUL bytes identify the former.
 */
function decode(buffer) {
  if (buffer === undefined || buffer === null) return ''
  if (typeof buffer === 'string') return cleanText(buffer)
  if (!Buffer.isBuffer(buffer)) return cleanText(String(buffer))
  let utf16 = false
  const sample = Math.min(buffer.length, 400)
  for (let index = 1; index < sample; index += 2) {
    if (buffer[index] === 0) { utf16 = true; break }
  }
  const text = buffer.toString(utf16 ? 'utf16le' : 'utf8')
  return cleanText(text)
}

/**
 * Run one executable without a shell, capturing both streams.
 * @returns `{ code, stdout, stderr, timedOut }`; `code` is -1 when the process could not start.
 */
export function run(file, args, options = {}) {
  const timeout = options.timeout ?? PROBE_TIMEOUT_MS
  return new Promise((resolve) => {
    const child = execFile(file, args, {
      windowsHide: true,
      timeout,
      maxBuffer: 16 * 1024 * 1024,
      encoding: 'buffer',
    }, (error, stdout, stderr) => {
      const failedToStart = error !== undefined && error !== null && typeof error.code === 'string'
      const code = error === undefined || error === null
        ? 0
        : failedToStart
          ? -1
          : typeof error.code === 'number'
            ? error.code
            : 1
      resolve({
        code,
        stdout: decode(stdout),
        stderr: decode(stderr),
        timedOut: error?.killed === true && options.signal?.aborted !== true,
        aborted: options.signal?.aborted === true,
        startError: failedToStart ? error.message : undefined,
      })
    })
    if (options.signal !== undefined) {
      const abort = () => { child.kill() }
      if (options.signal.aborted) abort()
      else options.signal.addEventListener('abort', abort, { once: true })
    }
  })
}

/** Quote one string for a POSIX shell single-quoted context. */
export function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

/** True when `path` is a WSL UNC path (`\\wsl.localhost\<distro>\...`). */
export function isWslUncPath(path) {
  return /^\\\\wsl(\$|\.localhost)\\[^\\]+/i.test(String(path))
}

/** Parse a WSL UNC path into its distro and Linux path; `undefined` for other paths. */
export function parseWslUncPath(path) {
  const match = /^\\\\wsl(?:\$|\.localhost)\\([^\\]+)(.*)$/i.exec(String(path))
  if (match === null) return undefined
  const distro = match[1]
  const rest = match[2].replace(/\\/g, '/')
  return { distro, linuxPath: rest === '' ? '/' : rest }
}

/** Build the canonical Windows UNC path for a directory inside a WSL distro. */
export function wslUncPath(distro, linuxPath) {
  const normalized = normalizeLinuxPath(linuxPath)
  return `\\\\wsl.localhost\\${distro}${normalized.replace(/\//g, '\\')}`
}

/** Collapse `..`/`.` and duplicate separators, keeping a leading `/`. */
export function normalizeLinuxPath(path) {
  const raw = String(path ?? '/').trim()
  const parts = []
  for (const part of raw.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') { parts.pop(); continue }
    parts.push(part)
  }
  return `/${parts.join('/')}`
}

/** Parent of a normalized Linux path (itself at the root). */
export function linuxParent(path) {
  const normalized = normalizeLinuxPath(path)
  if (normalized === '/') return '/'
  const cut = normalized.lastIndexOf('/')
  return cut <= 0 ? '/' : normalized.slice(0, cut)
}

/** Final segment of a normalized Linux path (`/` for the root). */
export function linuxBasename(path) {
  const normalized = normalizeLinuxPath(path)
  return normalized === '/' ? '/' : normalized.slice(normalized.lastIndexOf('/') + 1)
}

/** Join a normalized Linux directory and one child name. */
export function linuxJoin(directory, name) {
  const normalized = normalizeLinuxPath(directory)
  return normalized === '/' ? `/${name}` : `${normalized}/${name}`
}

/** One POSIX script that prints the canonical directory and its children as TSV. */
export function listDirectoryScript(path) {
  const target = shQuote(normalizeLinuxPath(path))
  return [
    `cd -- ${target} 2>/dev/null || { printf 'E_NOT_DIR\\n'; exit 0; }`,
    `printf 'OK\\t%s\\n' "$(pwd -P)"`,
    'for entry in .* *; do',
    '  [ "$entry" = "." ] && continue',
    '  [ "$entry" = ".." ] && continue',
    '  [ -e "$entry" ] || continue',
    '  if [ -d "$entry" ]; then kind=d',
    '  elif [ -f "$entry" ]; then kind=f',
    '  else kind=o',
    '  fi',
    '  printf \'%s\\t%s\\n\' "$kind" "$entry"',
    'done',
  ].join('\n')
}

/** One POSIX script that prints a directory's canonical path, or E_NOT_DIR. */
export function resolveDirectoryScript(path) {
  return `cd -- ${shQuote(normalizeLinuxPath(path))} 2>/dev/null || { printf 'E_NOT_DIR\\n'; exit 0; }\nprintf 'OK\\t%s\\n' "$(pwd -P)"`
}

/** One POSIX script that reports the current user's home directory. */
export const HOME_SCRIPT = `printf 'OK\\t%s\\n' "$HOME"`

/** Parse the TSV a listing/resolve script printed. */
export function parseListOutput(stdout) {
  const lines = stdout.split('\n').filter(line => line.length > 0)
  if (lines.length === 0 || !lines[0].startsWith('OK\t')) {
    if (lines[0] === 'E_NOT_DIR') return { ok: false, error: 'NOT_A_DIRECTORY' }
    return { ok: false, error: 'UNEXPECTED_OUTPUT' }
  }
  const path = lines[0].slice('OK\t'.length)
  const entries = []
  for (const line of lines.slice(1)) {
    const tab = line.indexOf('\t')
    if (tab <= 0) continue
    const kind = line.slice(0, tab)
    const name = line.slice(tab + 1)
    if (name === '' || name === '.' || name === '..') continue
    entries.push({ name, type: kind === 'd' ? 'directory' : kind === 'f' ? 'file' : 'other' })
  }
  entries.sort((left, right) => left.name.localeCompare(right.name))
  return { ok: true, path, entries }
}

/** Parse the home-directory script output. */
export function parseHomeOutput(stdout) {
  const line = stdout.split('\n').find(candidate => candidate.startsWith('OK\t'))
  return line === undefined ? undefined : line.slice('OK\t'.length)
}

/** Every WSL distribution name, in `wsl -l -q` order. */
export async function listWslDistros() {
  const result = await run('wsl.exe', ['-l', '-q'])
  if (result.code !== 0) {
    return {
      ok: false,
      error: result.startError === undefined
        ? `wsl.exe exited with ${result.code}: ${(result.stderr || result.stdout).trim() || 'no output'}`
        : `WSL is not available: ${result.startError}`,
    }
  }
  const distros = result.stdout
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith('Windows'))
  return { ok: true, distros }
}

/** Run one POSIX script inside a WSL distro. */
export function wslRun(distro, script, timeout = LIST_TIMEOUT_MS, signal) {
  return run('wsl.exe', ['-d', distro, '-e', 'sh', '-c', script], { timeout, signal })
}

/** Run one POSIX script on an SSH target, non-interactively. */
export function sshRun(target, script, timeout = LIST_TIMEOUT_MS, signal) {
  return run('ssh.exe', [
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=10',
    '-o', 'ServerAliveInterval=15',
    '-o', 'StrictHostKeyChecking=accept-new',
    target,
    script,
  ], { timeout, signal })
}

/** Run one POSIX script on a remote target descriptor. */
export function remoteRun(remote, script, timeout = LIST_TIMEOUT_MS, signal) {
  return remote.kind === 'wsl'
    ? wslRun(remote.distro, script, timeout, signal)
    : sshRun(remote.target, script, timeout, signal)
}

/** A stable human label for a remote descriptor. */
export function remoteLabel(remote) {
  return remote.kind === 'wsl' ? `WSL ${remote.distro}` : `SSH ${remote.target}`
}

/**
 * Drop `wsl.exe`'s own host-side warnings (for example its localhost-proxy
 * notice), which are printed to the command's stderr but are not command output.
 */
export function withoutHostWarnings(text) {
  return String(text ?? '')
    .split('\n')
    .filter(line => !/^wsl: /i.test(line))
    .join('\n')
    .trim()
}

/** Turn a remote command failure into one actionable sentence. */
export function describeFailure(remote, result) {
  if (result.timedOut) return `${remoteLabel(remote)} did not answer before the timeout.`
  const detail = withoutHostWarnings(result.stderr || result.stdout).split('\n').slice(-6).join('\n')
  if (result.code === -1) return `${remoteLabel(remote)} could not start: ${result.startError ?? 'unknown error'}`
  if (result.code === 255) return `${remoteLabel(remote)} rejected the connection: ${detail || 'ssh exited with 255'}`
  return `${remoteLabel(remote)} command failed (exit ${result.code}): ${detail || 'no output'}`
}

/** List one directory on a remote target. */
export async function listRemoteDirectory(remote, path, signal) {
  const result = await remoteRun(remote, listDirectoryScript(path), LIST_TIMEOUT_MS, signal)
  if (result.code !== 0) return { ok: false, error: describeFailure(remote, result) }
  const parsed = parseListOutput(result.stdout)
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error === 'NOT_A_DIRECTORY'
        ? `"${normalizeLinuxPath(path)}" is not a directory on ${remoteLabel(remote)}.`
        : `Unexpected output while listing "${normalizeLinuxPath(path)}" on ${remoteLabel(remote)}.`,
    }
  }
  return parsed
}

/** Resolve one directory on a remote target, or report why it is unusable. */
export async function resolveRemoteDirectory(remote, path, signal) {
  const result = await remoteRun(remote, resolveDirectoryScript(path), LIST_TIMEOUT_MS, signal)
  if (result.code !== 0) return { ok: false, error: describeFailure(remote, result) }
  const parsed = parseListOutput(result.stdout)
  if (!parsed.ok) {
    return {
      ok: false,
      error: `"${normalizeLinuxPath(path)}" is not a reachable directory on ${remoteLabel(remote)}.`,
    }
  }
  return { ok: true, path: parsed.path }
}

/** The target's home directory, used as the first browsable location. */
export async function remoteHome(remote, signal) {
  const result = await remoteRun(remote, HOME_SCRIPT, LIST_TIMEOUT_MS, signal)
  if (result.code !== 0) return { ok: false, error: describeFailure(remote, result) }
  const home = parseHomeOutput(result.stdout)
  return home === undefined || home === ''
    ? { ok: false, error: `${remoteLabel(remote)} did not report a home directory.` }
    : { ok: true, path: normalizeLinuxPath(home) }
}

/** A connectivity probe that reports the target's platform. */
export async function probeRemote(remote, signal) {
  const result = await remoteRun(remote, `printf 'OK\\t%s\\n' "$(uname -s 2>/dev/null || printf unknown)"`, LIST_TIMEOUT_MS, signal)
  if (result.code !== 0) return { ok: false, error: describeFailure(remote, result) }
  const line = result.stdout.split('\n').find(candidate => candidate.startsWith('OK\t'))
  return { ok: true, platform: line === undefined ? 'unknown' : line.slice('OK\t'.length) }
}

/** Expand `~` and `~user`-free relative paths to an absolute Linux path. */
export function expandTilde(path, home) {
  const raw = String(path ?? '').trim()
  if (raw === '~') return home ?? '/'
  if (raw.startsWith('~/')) return linuxJoin(home ?? '/', raw.slice(2))
  if (raw.startsWith('/')) return normalizeLinuxPath(raw)
  return raw
}

/** One SSH entry from the user's config, as far as it was resolvable. */
export function readSshConfigEntries(text) {
  const entries = []
  let current = undefined
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/#.*$/, '').trim()
    if (line === '') continue
    const [keywordRaw, ...rest] = line.split(/\s+/)
    const keyword = keywordRaw.toLowerCase()
    const value = rest.join(' ')
    if (keyword === 'host') {
      if (current !== undefined) entries.push(current)
      current = { patterns: rest, hostName: undefined, user: undefined, port: undefined }
      continue
    }
    if (current === undefined) continue
    if (keyword === 'hostname') current.hostName = value
    else if (keyword === 'user') current.user = value
    else if (keyword === 'port') current.port = value
  }
  if (current !== undefined) entries.push(current)
  const hosts = []
  for (const entry of entries) {
    // A wildcard block styles hosts declared elsewhere; it is not a target itself.
    const concrete = entry.patterns.filter(pattern => !/[*?]/.test(pattern))
    for (const alias of concrete) {
      hosts.push({
        alias,
        host: entry.hostName ?? alias,
        user: entry.user,
        port: entry.port,
      })
    }
  }
  const seen = new Set()
  return hosts.filter((host) => {
    if (seen.has(host.alias)) return false
    seen.add(host.alias)
    return true
  })
}

/** SSH targets the user already declared, plus whether the client exists. */
export async function listSshHosts() {
  const configPath = join(homedir(), '.ssh', 'config')
  let text = ''
  try {
    text = await readFile(configPath, 'utf8')
  } catch {
    return { ok: true, hosts: [], configPath, readable: false }
  }
  return { ok: true, hosts: readSshConfigEntries(text), configPath, readable: true }
}

/** Whether the Windows OpenSSH client is present. */
export async function hasSshClient() {
  const result = await run('ssh.exe', ['-V'])
  return result.code === 0 || /OpenSSH/i.test(`${result.stdout}${result.stderr}`)
}

/** Whether a local path exists and is a directory (for WSL UNC browsing). */
export async function localDirectoryExists(path) {
  try {
    const info = await stat(path)
    return info.isDirectory()
  } catch {
    return false
  }
}
