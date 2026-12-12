/**
 * The plugin's small JSON HTTP surface.
 *
 * The page's own Remote namespaces are compiled artifacts, so this plugin
 * exposes its Host operations on one authenticated prefix the browser half
 * calls with a relative `fetch`. DSH 0.2 admits requests through
 * Connection's `requestRejection` here; every later release drops that member
 * and delegates admission to the route's own `auth` policy instead, which
 * `apply` declares as `required`.
 */

import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  describeFailure, hasSshClient, listRemoteDirectory, listSshHosts, localDirectoryExists,
  probeRemote, remoteRun, remoteHome, resolveRemoteDirectory, shQuote,
} from './remotes.js'
import { readState } from './state.js'
import { addSshWorkspace, addWslWorkspace, sshRemote, wslDistros, wslRemote } from './workspaces.js'

/** Largest accepted JSON request body. */
const MAX_BODY_BYTES = 256 * 1024
/** Largest number of entries one listing returns. */
const MAX_ENTRIES = 500

/** Answer one request with JSON. */
function json(res, status, body) {
  const payload = `${JSON.stringify(body)}\n`
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

/** Read and parse a JSON request body within the size cap. */
function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('request body is too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) { resolve({}); return }
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        resolve(value !== null && typeof value === 'object' ? value : {})
      } catch {
        reject(new Error('request body is not valid JSON'))
      }
    })
    req.on('error', reject)
  })
}

/** True for a path the Host treats as one fixed location (drive-qualified or complete UNC). */
export function fullyQualifiedPath(path) {
  return /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/]+[^\\/]+)/.test(String(path))
}

/** Expand a leading `~` against the Host home directory. */
function expandLocalTilde(path) {
  const raw = String(path ?? '').trim()
  if (raw === '~') return homedir()
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return join(homedir(), raw.slice(2))
  return raw
}

/** List directories (and files, for orientation) under one local path. */
async function browseLocal(path) {
  const requested = expandLocalTilde(path)
  const target = requested === '' ? homedir() : requested
  if (!fullyQualifiedPath(target)) {
    return { ok: false, code: 'BAD_PATH', error: `"${target}" is not an absolute path.` }
  }
  let dirents
  try {
    dirents = await readdir(target, { withFileTypes: true })
  } catch (error) {
    return {
      ok: false,
      code: 'UNREADABLE',
      error: `cannot open "${target}": ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  const entries = []
  for (const dirent of dirents) {
    const type = dirent.isDirectory() ? 'directory' : dirent.isFile() ? 'file' : 'other'
    const entryPath = join(target, dirent.name)
    entries.push({ name: dirent.name, type, path: entryPath, hidden: dirent.name.startsWith('.') })
  }
  // Junctions and symlinks report `other` from the directory stream; follow them
  // so a linked directory stays navigable in the dialog.
  for (const entry of entries) {
    if (entry.type === 'other' && await localDirectoryExists(entry.path)) entry.type = 'directory'
  }
  entries.sort((left, right) => left.name.localeCompare(right.name))
  const truncated = entries.length > MAX_ENTRIES
  return {
    ok: true,
    path: target,
    parent: dirname(target),
    home: homedir(),
    separator: '\\',
    entries: truncated ? entries.slice(0, MAX_ENTRIES) : entries,
    truncated,
  }
}

/** Resolve and validate the remote descriptor one request names. */
async function remoteOf(request) {
  if (request.kind === 'wsl') {
    const distro = String(request.distro ?? '')
    if (!/^[A-Za-z0-9._-]+$/.test(distro) || distro.startsWith('-')) {
      throw Object.assign(new Error('a WSL distribution name is required'), { code: 'BAD_DISTRO' })
    }
    return wslRemote(distro)
  }
  if (request.kind === 'ssh') {
    const target = String(request.target ?? '').trim()
    if (target === '' || target.length > 256 || target.startsWith('-') || /\s/.test(target)) {
      throw Object.assign(new Error('an SSH target such as "myserver" or "user@host:22" is required'), { code: 'BAD_TARGET' })
    }
    return sshRemote(target)
  }
  throw Object.assign(new Error('kind must be "wsl" or "ssh"'), { code: 'BAD_KIND' })
}

/** List one directory in a remote world, using that world's own path syntax. */
async function browseRemote(request) {
  const remote = await remoteOf(request)
  const requestedPath = String(request.path ?? '').trim()
  let path = requestedPath
  if (path === '' || path === '~' || path.startsWith('~/')) {
    const home = await remoteHome(remote)
    if (!home.ok) return { ok: false, code: 'UNREACHABLE', error: home.error }
    path = path === '~' || path === '' ? home.path : `${home.path.replace(/\/+$/, '')}/${path.slice(2)}`
  }
  const listing = await listRemoteDirectory(remote, path)
  if (!listing.ok) return { ok: false, code: 'UNREACHABLE', error: listing.error }
  const entries = listing.entries
    .filter(entry => entry.type === 'directory' || entry.type === 'file')
    .map(entry => ({
      name: entry.name,
      type: entry.type,
      path: listing.path === '/' ? `/${entry.name}` : `${listing.path}/${entry.name}`,
      hidden: entry.name.startsWith('.'),
    }))
  const truncated = entries.length > MAX_ENTRIES
  return {
    ok: true,
    path: listing.path,
    parent: listing.path === '/' ? '/' : listing.path.slice(0, listing.path.lastIndexOf('/')) || '/',
    home: undefined,
    separator: '/',
    entries: truncated ? entries.slice(0, MAX_ENTRIES) : entries,
    truncated,
  }
}

/** Create one child directory in the requested world. */
async function makeDirectory(body) {
  const name = String(body.name ?? '').trim()
  if (name === '' || name === '.' || name === '..' || /[/\\]/.test(name)) {
    return { ok: false, code: 'BAD_NAME', error: 'the folder name must be a single path segment' }
  }
  if (body.kind === 'local') {
    const parent = expandLocalTilde(body.path)
    if (!fullyQualifiedPath(parent)) return { ok: false, code: 'BAD_PATH', error: 'the parent path is not absolute' }
    const { mkdir } = await import('node:fs/promises')
    try {
      const created = join(parent, name)
      await mkdir(created)
      return { ok: true, path: created }
    } catch (error) {
      return { ok: false, code: 'CREATE_FAILED', error: error instanceof Error ? error.message : String(error) }
    }
  }
  const remote = await remoteOf(body)
  const resolved = await resolveRemoteDirectory(remote, String(body.path ?? ''))
  if (!resolved.ok) return { ok: false, code: 'UNREACHABLE', error: resolved.error }
  const created = resolved.path === '/' ? `/${name}` : `${resolved.path}/${name}`
  const result = await remoteRun(remote, `mkdir -p ${shQuote(created)}`)
  if (result.code !== 0) return { ok: false, code: 'CREATE_FAILED', error: describeFailure(remote, result) }
  return { ok: true, path: created }
}

/** Everything the dialog needs to start. */
async function initialState() {
  const [distroResult, hostResult, sshAvailable, state] = await Promise.all([
    wslDistros(),
    listSshHosts(),
    hasSshClient(),
    readState(),
  ])
  return {
    ok: true,
    wsl: { distros: distroResult },
    ssh: {
      available: sshAvailable,
      hosts: hostResult.ok ? hostResult.hosts : [],
      configPath: hostResult.ok ? hostResult.configPath : undefined,
      readable: hostResult.ok ? hostResult.readable : false,
    },
    mounts: state.mounts,
    home: homedir(),
  }
}

/**
 * Route one request under the plugin's prefix.
 * @param ctx - Host context (services and the Connection guard).
 * @param req - node:http request.
 * @param res - node:http response.
 */
export async function handle(ctx, req, res) {
  // DSH 0.2 only: refuse a caller that Connection's Host/Origin and
  // browser-session policy rejects. On 0.3 this member is gone, the request was
  // already admitted by the route's `auth: 'required'` policy, and a caller
  // without a credential never reaches this function.
  const connection = ctx.get('connection')
  if (typeof connection?.requestRejection === 'function') {
    const rejection = connection.requestRejection({ headers: req.headers })
    if (rejection !== undefined) {
      json(res, rejection, { ok: false, code: 'FORBIDDEN', error: 'unauthorized' })
      return
    }
  }

  const url = new URL(req.url ?? '/', 'http://dsh.invalid')
  const route = url.pathname.replace(/^\/remote-workspaces\/?/, '')
  const method = req.method ?? 'GET'

  try {
    if (method === 'GET' && route === 'state') {
      json(res, 200, await initialState())
      return
    }
    if (method === 'GET' && route === 'browse') {
      const kind = url.searchParams.get('kind') ?? 'local'
      const path = url.searchParams.get('path') ?? ''
      if (kind === 'local') {
        json(res, 200, await browseLocal(path))
        return
      }
      const request = {
        kind,
        distro: url.searchParams.get('distro') ?? undefined,
        target: url.searchParams.get('target') ?? undefined,
        path,
      }
      json(res, 200, await browseRemote(request))
      return
    }
    if (method === 'POST' && route === 'mkdir') {
      json(res, 200, await makeDirectory(await readJson(req)))
      return
    }
    if (method === 'POST' && route === 'probe') {
      const body = await readJson(req)
      const remote = await remoteOf(body)
      const result = await probeRemote(remote)
      json(res, 200, result.ok
        ? { ok: true, platform: result.platform }
        : { ok: false, code: 'UNREACHABLE', error: result.error })
      return
    }
    if (method === 'POST' && route === 'add') {
      const body = await readJson(req)
      const kind = String(body.kind ?? '')
      const path = String(body.path ?? '')
      const title = body.title === undefined || body.title === null ? undefined : String(body.title)
      try {
        if (kind === 'wsl') {
          const distro = String(body.distro ?? '')
          if (!/^[A-Za-z0-9._-]+$/.test(distro) || distro.startsWith('-')) {
            json(res, 200, { ok: false, code: 'BAD_DISTRO', error: 'Choose a WSL distribution first.' })
            return
          }
          json(res, 200, { ok: true, kind, ...await addWslWorkspace(ctx, { distro, path, title }) })
          return
        }
        if (kind === 'ssh') {
          const target = String(body.target ?? '').trim()
          if (target === '' || target.startsWith('-') || /\s/.test(target)) {
            json(res, 200, { ok: false, code: 'BAD_TARGET', error: 'Choose an SSH target first.' })
            return
          }
          const localMount = body.localMount === undefined || body.localMount === null || body.localMount === ''
            ? undefined
            : String(body.localMount)
          const result = await addSshWorkspace(ctx, { target, path, localMount, title })
          json(res, 200, { ok: true, kind, ...result })
          return
        }
        json(res, 200, { ok: false, code: 'BAD_KIND', error: 'kind must be "wsl" or "ssh"' })
      } catch (error) {
        const code = typeof error?.code === 'string' ? error.code : 'ADD_FAILED'
        json(res, 200, {
          ok: false,
          code,
          error: error instanceof Error ? error.message : String(error),
          remotePath: error?.remotePath,
        })
      }
      return
    }
    if (method === 'GET' && route === 'mounts') {
      json(res, 200, { ok: true, mounts: (await readState()).mounts })
      return
    }
    json(res, 404, { ok: false, code: 'NOT_FOUND', error: `unknown route "${route}"` })
  } catch (error) {
    json(res, 200, {
      ok: false,
      code: typeof error?.code === 'string' ? error.code : 'FAILED',
      error: error instanceof Error ? error.message : String(error),
    })
  }
}
