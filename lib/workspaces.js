/**
 * Workspace registration for remote directories.
 *
 * WSL: a distro directory is reachable from the Host through the canonical
 * `\\wsl.localhost\<distro>\…` path, so it registers as an ordinary local
 * Workspace and every existing tool keeps working.
 *
 * SSH: the Host can read the directory over `ssh.exe`, but no local filesystem
 * path can open it. A Workspace therefore needs a local mount point the user
 * already has (an sshfs/WinFsp drive or a share); the SSH target is remembered
 * so `remote_exec` and the agent guidance can keep addressing the remote world.
 */

import { basename } from 'node:path'
import {
  listWslDistros, localDirectoryExists, normalizeLinuxPath, remoteLabel,
  resolveRemoteDirectory, wslUncPath,
} from './remotes.js'
import { rememberMount } from './state.js'

/** A descriptor for one WSL distribution. */
export function wslRemote(distro) {
  return { kind: 'wsl', distro }
}

/** A descriptor for one SSH target (`alias` from `~/.ssh/config` or `user@host`). */
export function sshRemote(target) {
  return { kind: 'ssh', target }
}

/**
 * Resolve the remote world a Session directory belongs to.
 * @param cwd - the Session's working directory.
 * @param mounts - remembered SSH mount mappings.
 * @returns a descriptor with its remote root, or undefined for a local directory.
 */
export function remoteFromCwd(cwd, mounts = []) {
  if (typeof cwd !== 'string' || cwd === '') return undefined
  const wslMatch = /^\\\\wsl(?:\$|\.localhost)\\([^\\]+)(.*)$/i.exec(cwd)
  if (wslMatch !== null) {
    const rest = wslMatch[2].replace(/\\/g, '/')
    return { kind: 'wsl', distro: wslMatch[1], root: rest === '' ? '/' : rest }
  }
  const normalized = cwd.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  let best
  for (const mount of mounts) {
    const root = mount.localPath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    if (root === '') continue
    if (normalized !== root && !normalized.startsWith(`${root}/`)) continue
    if (best === undefined || root.length > best.root.length) best = { mount, root }
  }
  if (best === undefined) return undefined
  const tail = cwd.replace(/\\/g, '/').slice(best.mount.localPath.replace(/\\/g, '/').replace(/\/+$/, '').length)
  return {
    kind: 'ssh',
    target: best.mount.target,
    root: joinLinux(best.mount.remotePath, tail),
  }
}

/** Join a remote root and a `/`-separated tail. */
function joinLinux(root, tail) {
  const cleanRoot = normalizeLinuxPath(root)
  const cleanTail = String(tail ?? '').replace(/^\/+/, '')
  if (cleanTail === '') return cleanRoot
  return cleanRoot === '/' ? `/${cleanTail}` : `${cleanRoot}/${cleanTail}`
}

/** Resolve the visible workspace title for a remote directory. */
function remoteTitle(path, label) {
  const name = basename(normalizeLinuxPath(path).replace(/\/+$/, '')) || normalizeLinuxPath(path)
  return name === '/' || name === '' ? label : `${name} · ${label}`
}

/**
 * Register (or resolve) the Workspace for one WSL directory.
 * @returns `{ workspacePath, title, created }`.
 */
export async function addWslWorkspace(ctx, { distro, path, title }) {
  const remote = wslRemote(distro)
  const resolved = await resolveRemoteDirectory(remote, path)
  if (!resolved.ok) throw new Error(resolved.error)
  const workspacePath = wslUncPath(distro, resolved.path)
  if (!await localDirectoryExists(workspacePath)) {
    throw new Error(`Windows cannot open "${workspacePath}". Start the ${distro} distribution and try again.`)
  }
  return registerWorkspace(ctx, workspacePath, title ?? remoteTitle(resolved.path, `WSL ${distro}`))
}

/**
 * Register (or resolve) the Workspace for one SSH directory through a local
 * mount point the user already has.
 *
 * @param request.localMount - existing local directory that shows the remote tree.
 */
export async function addSshWorkspace(ctx, { target, path, localMount, title }, env = process.env) {
  const remote = sshRemote(target)
  const resolved = await resolveRemoteDirectory(remote, path)
  if (!resolved.ok) throw new Error(`cannot reach ${remoteLabel(remote)}: ${resolved.error}`)
  if (typeof localMount !== 'string' || localMount.trim() === '') {
    const error = new Error(
      `"${resolved.path}" is reachable over SSH but no local mount shows it to the app. `
      + 'Mount it first (sshfs-win drive, or sshfs inside WSL) and add the mounted path as the workspace.',
    )
    error.code = 'MOUNT_REQUIRED'
    error.remotePath = resolved.path
    throw error
  }
  if (!await localDirectoryExists(localMount)) {
    const error = new Error(`the mount point "${localMount}" is not an existing directory`)
    error.code = 'MOUNT_MISSING'
    throw error
  }
  const workspace = await registerWorkspace(
    ctx, localMount, title ?? remoteTitle(resolved.path, `SSH ${target}`),
  )
  await rememberMount({
    kind: 'ssh',
    target,
    remotePath: resolved.path,
    localPath: workspace.workspacePath,
  }, env)
  return { ...workspace, remotePath: resolved.path, target }
}

/**
 * Create the Workspace over an existing directory, reusing one already
 * registered for that path and applying the requested title.
 */
async function registerWorkspace(ctx, workspacePath, title) {
  const registry = ctx.get('workspaceRegistry')
  if (registry === undefined) throw new Error('workspace registry is not available')
  const existing = await registry.resolveByPath(workspacePath)
  const workspace = existing ?? await registry.create(workspacePath)
  let appliedTitle = workspace.title
  // Only name a Workspace this call created; a re-add must not overwrite a title
  // the user chose in the sidebar.
  if (existing === undefined && title !== undefined && title !== '' && title !== workspace.title) {
    await workspace.setTitle(title)
    appliedTitle = title
  }
  return { workspacePath, title: appliedTitle, created: existing === undefined }
}

/** Every distribution the Host can see. */
export async function wslDistros() {
  const result = await listWslDistros()
  return result.ok ? result.distros : []
}
