/**
 * Durable state for the Remote Workspaces plugin.
 *
 * Only one fact needs to survive a restart: which SSH remote directory is
 * mounted at which local path, so `remote_exec` can infer the SSH target from a
 * Session's working directory. A small JSON file under `$DSH_HOME` follows the
 * convention other Host plugins in this profile use.
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** The profile's Harness home. */
export function dshHome(env = process.env) {
  return env.DSH_HOME || join(homedir(), '.dsh')
}

/** `state.json` path for this plugin. */
export function statePath(env = process.env) {
  return join(dshHome(env), 'remote-workspaces', 'state.json')
}

/** An empty state document. */
function emptyState() {
  return { version: 1, mounts: [] }
}

/** Accept only the shape the rest of the plugin understands. */
function normalizeState(value) {
  if (value === null || typeof value !== 'object') return emptyState()
  const mounts = Array.isArray(value.mounts)
    ? value.mounts.filter(mount => mount !== null && typeof mount === 'object'
      && typeof mount.localPath === 'string'
      && typeof mount.target === 'string'
      && typeof mount.remotePath === 'string')
    : []
  return { version: 1, mounts }
}

/** Read the state document, treating a missing or corrupt file as empty. */
export async function readState(env = process.env) {
  try {
    return normalizeState(JSON.parse(await readFile(statePath(env), 'utf8')))
  } catch {
    return emptyState()
  }
}

/** Replace the state document atomically. */
export async function writeState(state, env = process.env) {
  const target = statePath(env)
  await mkdir(dirname(target), { recursive: true })
  const temporary = `${target}.${process.pid}.tmp`
  await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  await rename(temporary, target)
  return state
}

/** Record one SSH mount mapping, replacing an entry for the same local path. */
export async function rememberMount(mapping, env = process.env) {
  const state = await readState(env)
  const mounts = state.mounts.filter(mount => mount.localPath !== mapping.localPath)
  mounts.push({ ...mapping, createdAt: mapping.createdAt ?? new Date().toISOString() })
  return writeState({ ...state, mounts }, env)
}
