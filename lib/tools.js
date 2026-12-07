/**
 * Agent-facing tools for remote worlds.
 *
 * `remote_exec` is the command path: a WSL workspace's Session directory is a
 * `\\wsl.localhost\…` path that Windows binaries cannot run from, and an SSH
 * workspace is a mount whose real project lives on the remote host. Both cases
 * need one supported way to say "run this where the project actually is".
 *
 * `remote_workspace` is the management path: targets, browsing, and adding a
 * Workspace — the same Host operations the dialog calls.
 */

import {
  EXEC_TIMEOUT_MS, hasSshClient, listRemoteDirectory, listSshHosts, remoteHome,
  remoteLabel, remoteRun, shQuote, withoutHostWarnings,
} from './remotes.js'
import { readState } from './state.js'
import { addSshWorkspace, addWslWorkspace, remoteFromCwd, wslDistros } from './workspaces.js'

/** Largest command output returned to the model. */
const MAX_OUTPUT_CHARS = 40_000

/** Text output shared by both tools. */
const textOutput = {
  schema: {
    type: 'object',
    properties: { ok: { type: 'boolean' }, text: { type: 'string' } },
    required: ['ok', 'text'],
    additionalProperties: true,
  },
  render(_args, value) {
    return [{ type: 'text', text: String(value?.text ?? '') }]
  },
}

/** Trim one command result for the model, keeping the head and the tail. */
function clip(text) {
  if (text.length <= MAX_OUTPUT_CHARS) return text
  const half = Math.floor(MAX_OUTPUT_CHARS / 2)
  return `${text.slice(0, half)}\n… [${text.length - MAX_OUTPUT_CHARS} characters omitted] …\n${text.slice(-half)}`
}

/** The Session's working directory, read from the services that own it. */
function sessionCwd(ctx, exec) {
  const session = exec?.agent?.session
  if (session === undefined || session === null) return undefined
  try {
    const workingDirectory = ctx.get('workingDirectory')
    if (typeof workingDirectory?.get === 'function') {
      const value = workingDirectory.get(session)
      if (typeof value === 'string' && value !== '') return value
    }
  } catch {
    // Falls through to the stored header below.
  }
  const header = session.header
  return typeof header?.cwd === 'string' ? header.cwd : undefined
}

/** Parse an explicit `wsl[:distro]` or `ssh:target` selector. */
function explicitRemote(selector) {
  const text = String(selector ?? '').trim()
  if (text === '') return undefined
  if (text === 'wsl') return { kind: 'wsl' }
  if (text === 'ssh') return { kind: 'ssh' }
  const match = /^(wsl|ssh):(.+)$/i.exec(text)
  if (match === null) return undefined
  return match[1].toLowerCase() === 'wsl'
    ? { kind: 'wsl', distro: match[2].trim() }
    : { kind: 'ssh', target: match[2].trim() }
}

/**
 * Resolve the remote world one call addresses.
 * @returns `{ remote, root, source }` or an error string.
 */
async function resolveRemoteTarget(ctx, exec, selector) {
  const mounts = (await readState()).mounts
  const explicit = explicitRemote(selector)
  if (explicit !== undefined) {
    if (explicit.kind === 'wsl') {
      const distros = await wslDistros()
      if (distros.length === 0) return { error: 'WSL is not available on this Host.' }
      const distro = explicit.distro ?? distros[0]
      if (!distros.includes(distro)) {
        return { error: `unknown WSL distribution "${distro}"; available: ${distros.join(', ')}` }
      }
      const cwd = sessionCwd(ctx, exec)
      const inferred = remoteFromCwd(cwd, mounts)
      const root = inferred?.kind === 'wsl' && inferred.distro === distro ? inferred.root : undefined
      return { remote: { kind: 'wsl', distro }, root, source: 'argument' }
    }
    return { remote: { kind: 'ssh', target: explicit.target }, root: undefined, source: 'argument' }
  }
  const cwd = sessionCwd(ctx, exec)
  const inferred = remoteFromCwd(cwd, mounts)
  if (inferred === undefined) {
    return {
      error: 'this Session is not in a WSL or SSH workspace; pass target as "wsl:<distro>" or "ssh:<user@host>"',
    }
  }
  return {
    remote: inferred.kind === 'wsl'
      ? { kind: 'wsl', distro: inferred.distro }
      : { kind: 'ssh', target: inferred.target },
    root: inferred.root,
    source: `session directory ${cwd}`,
  }
}

/** Build and run one remote command, returning the model-facing text. */
async function runRemoteCommand(remote, root, command, signal, timeoutMs) {
  const preamble = root === undefined
    ? ''
    : `cd -- ${shQuote(root)} 2>/dev/null || { printf 'DSH_CWD_UNREACHABLE\\n'; exit 97; }\n`
  const result = await remoteRun(remote, `${preamble}${command}`, timeoutMs, signal)
  if (result.aborted) return { ok: false, text: 'command cancelled' }
  const parts = []
  if (root !== undefined) parts.push(`cwd: ${root}`)
  if (result.stdout.trim() !== '') parts.push(result.stdout.trimEnd())
  const stderr = withoutHostWarnings(result.stderr)
  if (stderr !== '') parts.push(`[stderr]\n${stderr}`)
  if (result.timedOut) parts.push(`[timed out after ${Math.round(timeoutMs / 1000)}s]`)
  else if (result.code !== 0) parts.push(`[exit code ${result.code}]`)
  if (result.stdout.includes('DSH_CWD_UNREACHABLE')) {
    parts.unshift(`cwd "${root}" does not exist on ${remoteLabel(remote)}`)
  }
  return { ok: result.code === 0, text: clip(parts.join('\n')) }
}

/** Register both agent tools on the Host context. */
export function registerTools(ctx) {
  const disposers = []

  disposers.push(ctx.tools.register({
    name: 'remote_exec',
    description: 'Run a POSIX shell command on the WSL distribution or SSH host that owns the current project. '
      + 'Use it whenever the working directory is a \\\\wsl.localhost\\… path (the distro is inferred) or when the '
      + 'project lives on an SSH host (pass target, for example "ssh:build-box"). Commands run with the remote '
      + 'directory as their working directory.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'POSIX shell command to run on the remote host.' },
        target: {
          type: 'string',
          description: 'Remote selector: "wsl", "wsl:<distro>", "ssh:<user@host or ssh-config alias>", or "ssh". Omit to infer it from the Session directory.',
        },
        cwd: { type: 'string', description: 'Remote working directory. Omit to use the project root the Session directory maps to.' },
        timeout_ms: { type: 'integer', description: 'Give up after this many milliseconds (default 120000, maximum 900000).' },
      },
      required: ['command'],
      additionalProperties: false,
    },
    output: textOutput,
    timeoutMs: EXEC_TIMEOUT_MS,
    async execute(args, exec) {
      const target = await resolveRemoteTarget(ctx, exec, args.target)
      if (target.error !== undefined) return { ok: false, text: target.error }
      const requestedCwd = typeof args.cwd === 'string' && args.cwd.trim() !== '' ? args.cwd.trim() : target.root
      const timeoutMs = Math.min(
        Math.max(Number.isFinite(args.timeout_ms) && args.timeout_ms > 0 ? Number(args.timeout_ms) : 120_000, 1_000),
        EXEC_TIMEOUT_MS,
      )
      return runRemoteCommand(target.remote, requestedCwd, String(args.command ?? ''), exec.signal, timeoutMs)
    },
  }))

  disposers.push(ctx.tools.register({
    name: 'remote_workspace',
    description: 'Inspect and add Workspaces for WSL distributions and SSH hosts. '
      + 'action "targets" lists WSL distros, SSH targets from the user\'s ssh config, and remembered SSH mounts; '
      + '"browse" lists one remote directory; "add" registers a Workspace for a remote directory '
      + '(a WSL directory becomes a \\\\wsl.localhost\\… path; an SSH directory needs a local mount and takes local_mount).',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['targets', 'browse', 'add'], description: 'Operation to perform.' },
        kind: { type: 'string', enum: ['wsl', 'ssh'], description: 'Remote world for "browse" and "add".' },
        distro: { type: 'string', description: 'WSL distribution name, for kind "wsl".' },
        target: { type: 'string', description: 'SSH target (alias or user@host), for kind "ssh".' },
        path: { type: 'string', description: 'Absolute remote directory path (POSIX, "/" separated).' },
        local_mount: { type: 'string', description: 'Existing local directory that mounts the SSH remote path, for kind "ssh".' },
        title: { type: 'string', description: 'Optional Workspace title.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: textOutput,
    timeoutMs: 120_000,
    async execute(args, exec) {
      try {
        if (args.action === 'targets') {
          const [distros, hosts, sshAvailable, state] = await Promise.all([
            wslDistros(), listSshHosts(), hasSshClient(), readState(),
          ])
          const lines = []
          lines.push(`WSL distributions: ${distros.length === 0 ? '(none)' : distros.join(', ')}`)
          lines.push(`SSH client: ${sshAvailable ? 'available' : 'not found'}`)
          lines.push(`SSH config: ${hosts.ok ? hosts.configPath : '(unreadable)'}`)
          lines.push('SSH targets:')
          if (hosts.ok && hosts.hosts.length > 0) {
            for (const host of hosts.hosts) {
              lines.push(`  - ${host.alias} (${host.user === undefined ? '' : `${host.user}@`}${host.host}${host.port === undefined ? '' : `:${host.port}`})`)
            }
          } else lines.push('  (none)')
          lines.push('Remembered SSH mounts:')
          if (state.mounts.length > 0) {
            for (const mount of state.mounts) lines.push(`  - ${mount.target}:${mount.remotePath} → ${mount.localPath}`)
          } else lines.push('  (none)')
          return { ok: true, text: lines.join('\n') }
        }

        const kind = args.kind
        if (kind !== 'wsl' && kind !== 'ssh') return { ok: false, text: 'kind must be "wsl" or "ssh"' }
        const remote = kind === 'wsl'
          ? { kind: 'wsl', distro: String(args.distro ?? '') }
          : { kind: 'ssh', target: String(args.target ?? '') }

        if (args.action === 'browse') {
          const path = String(args.path ?? '')
          const listing = path.trim() === ''
            ? await remoteHome(remote, exec.signal)
            : await listRemoteDirectory(remote, path, exec.signal)
          if (!listing.ok) return { ok: false, text: listing.error }
          if (listing.entries === undefined) {
            return { ok: true, text: `${listing.path} (home directory; call again with a path to list it)` }
          }
          const directories = listing.entries.filter(entry => entry.type === 'directory').map(entry => `${entry.name}/`)
          const files = listing.entries.filter(entry => entry.type !== 'directory').map(entry => entry.name)
          return {
            ok: true,
            text: `${remoteLabel(remote)}:${listing.path}\n`
              + (directories.length === 0 && files.length === 0
                ? '(empty)'
                : `${directories.join('\n')}${directories.length > 0 && files.length > 0 ? '\n' : ''}${files.join('\n')}`),
          }
        }

        if (args.action === 'add') {
          const path = String(args.path ?? '')
          if (path.trim() === '') return { ok: false, text: 'path is required' }
          if (kind === 'wsl') {
            if (!/^[A-Za-z0-9._-]+$/.test(remote.distro)) return { ok: false, text: 'distro is required' }
            const result = await addWslWorkspace(ctx, { distro: remote.distro, path, title: args.title })
            return { ok: true, text: `Workspace "${result.title}" added at ${result.workspacePath}` }
          }
          try {
            const result = await addSshWorkspace(ctx, {
              target: remote.target,
              path,
              localMount: typeof args.local_mount === 'string' ? args.local_mount : undefined,
              title: args.title,
            })
            return { ok: true, text: `Workspace "${result.title}" added at ${result.workspacePath} (${result.target}:${result.remotePath})` }
          } catch (error) {
            return { ok: false, text: error instanceof Error ? error.message : String(error) }
          }
        }

        return { ok: false, text: `unknown action "${args.action}"` }
      } catch (error) {
        return { ok: false, text: error instanceof Error ? error.message : String(error) }
      }
    },
  }))

  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}
