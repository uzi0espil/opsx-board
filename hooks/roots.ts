// Where the board reads OpenSpec: the root that the `openspec` CLI resolves for the session's
// folder, as the workflow's own commands do. That is the nearest folder with `openspec/`, or a
// store: a planning repository registered on the machine, which a code repository names with
// `store:` in its `openspec/config.yaml`, or which the global `defaultStore` names. A file of a
// repository names a store only by its id; the path comes from the person's registry.
import type { EngineInterface } from 'claude-code'

import type { OpenSpecRoot } from '../types'
import { openspecAnswer } from './sources'

type Engine = EngineInterface

/** A path to compare: forward slashes, no trailing slash, and a Windows path in lower case. */
const comparable = (path: string): string => {
  const slashed = path.replace(/\\/g, '/').replace(/\/+$/, '')

  return /^[A-Za-z]:/.test(slashed) ? slashed.toLowerCase() : slashed
}

/** Whether two paths name the same folder, as the host writes them or as the CLI does. */
export const samePath = (a: string | undefined, b: string | undefined): boolean =>
  a !== undefined && b !== undefined && comparable(a) === comparable(b)

/**
 * Whether `path` is the folder `folder` or lies in it; in any case with `isAnyCase`, as the file
 * systems of Windows and macOS compare names.
 */
export const isInside = (path: string, folder: string, isAnyCase = false): boolean => {
  const inner = isAnyCase ? comparable(path).toLowerCase() : comparable(path)
  const outer = isAnyCase ? comparable(folder).toLowerCase() : comparable(folder)

  return inner === outer || inner.startsWith(`${outer}/`)
}

/**
 * The folder in each worktree that stands where `root` stands in its own: the root's path below
 * the top of its worktree, such as `planning` of a monorepo, under the top of each.
 */
export const sameFolderIn = (root: string, trees: readonly string[]): string[] => {
  const slashed = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '')
  const top = trees.filter(tree => isInside(root, tree)).sort((a, b) => b.length - a.length)[0]
  if (top === undefined) {
    return []
  }
  const below = slashed(root).slice(slashed(top).length)

  return trees.map(tree => `${slashed(tree)}${below}`)
}

/** A folder and the folders above it, nearest first, in its own spelling; no drive or file system root. */
export const ancestors = (dir: string): string[] => {
  const folders: string[] = []
  let current = dir.replace(/[\\/]+$/, '')
  while (current !== '' && !/^[A-Za-z]:$/.test(current)) {
    folders.push(current)
    const cut = Math.max(current.lastIndexOf('/'), current.lastIndexOf('\\'))
    current = cut <= 0 ? '' : current.slice(0, cut)
  }

  return folders
}

type ContextJson = {
  root?: { path?: unknown; source?: unknown; store_id?: unknown } | null
  status?: { severity?: unknown; code?: unknown; message?: unknown; fix?: unknown }[]
}

const SOURCES = ['nearest', 'declared', 'global_default'] as const

/**
 * The root that `openspec context --json` gives for the folder `dir`. The session's folder and
 * the folders above it keep the host's spelling, so a single repository reads the paths it read
 * before. No root gives the session's folder; a store that does not resolve gives it too, with
 * OpenSpec's words why. An answer that is no context, such as that of a CLI without the
 * command, gives none.
 */
export const rootOfContext = (json: unknown, dir: string): OpenSpecRoot | undefined => {
  if (typeof json !== 'object' || json === null || !('root' in json || 'status' in json)) {
    return undefined
  }
  const answer = json as ContextJson
  const path = answer.root?.path
  if (typeof path === 'string' && path !== '') {
    const named = answer.root?.source
    const source = SOURCES.find(item => item === named) ?? 'nearest'
    const storeId = answer.root?.store_id

    return {
      path: ancestors(dir).find(folder => samePath(folder, path)) ?? path.replace(/\\/g, '/').replace(/\/+$/, ''),
      source,
      ...(typeof storeId === 'string' && storeId !== '' ? { storeId } : {}),
    }
  }
  const error = (Array.isArray(answer.status) ? answer.status : []).find(item => item.severity === 'error')
  // No OpenSpec root here at all: the session's folder, as before OpenSpec knew stores.
  if (error === undefined || error.code === 'no_openspec_root') {
    return { path: dir, source: 'session' }
  }
  const words = [error.message, error.fix].filter(part => typeof part === 'string' && part !== '').join(' ')

  return { path: dir, source: 'session', problem: words === '' ? String(error.code) : words }
}

/** Where a path lands with every link followed, as the file system says; undefined when it cannot. */
export async function realPath($: Engine, path: string): Promise<string | undefined> {
  return (await $.fs.stat(path, { resolve: true }).catch(() => undefined))?.realPath
}

/**
 * The OpenSpec root of a folder, as the CLI resolves it; undefined when the CLI gave no answer,
 * as an older one without `context` does, or one that failed. The CLI follows links where the
 * host may not, such as a folder reached through a symbolic link: a root that is the session's
 * folder, or one above it, by its real path keeps the host's spelling.
 */
export async function resolveRoot($: Engine, dir: string): Promise<OpenSpecRoot | undefined> {
  const found = rootOfContext(await openspecAnswer($, ['context', '--json'], dir), dir)
  const folders = ancestors(dir)
  if (found === undefined || found.source !== 'nearest' || folders.some(folder => folder === found.path)) {
    return found
  }
  const real = await realPath($, found.path)
  for (const folder of real === undefined ? [] : folders) {
    if (samePath(await realPath($, folder), real)) {
      return { ...found, path: folder }
    }
  }

  return found
}

/**
 * The folder that every worktree of the repository holding `dir` shares, which tells one
 * repository from another, also one inside another; undefined outside a repository.
 */
export async function gitCommonDir($: Engine, dir: string): Promise<string | undefined> {
  const ran = await $.process.run(['git', 'rev-parse', '--git-common-dir'], { cwd: dir, timeoutMs: 20_000 }).catch(() => undefined)
  const path = ran?.exitCode === 0 ? ran.stdout.trim() : ''
  // One path, absolute or relative to `dir`; any other answer is none.
  if (path === '' || /[\r\n]/.test(path)) {
    return undefined
  }

  return /^([A-Za-z]:)?[\\/]/.test(path) ? path : joinPath(dir, path)
}

/**
 * The name of a repository, from the folder that git shares across its worktrees: `api` for
 * `/dev/api/.git`, for `/dev/api.git` of a bare repository, and for `/dev/api/.bare`.
 */
export const repositoryName = (commonDir: string): string => {
  const parts = commonDir.replace(/\\/g, '/').replace(/\/+$/, '').split('/')
  const last = parts.at(-1) ?? ''
  const name = (last.startsWith('.') && parts.length > 1 ? (parts.at(-2) ?? last) : last).replace(/\.git$/, '')

  return name === '' ? last : name
}

/** A relative path joined to a folder, with `.` and `..` folded. */
export const joinPath = (dir: string, relative: string): string => {
  const parts: string[] = []
  for (const part of `${dir.replace(/\\/g, '/')}/${relative.replace(/\\/g, '/')}`.split('/')) {
    if (part === '..') {
      if (parts.length > 1) {
        parts.pop()
      }
    } else if (part !== '.' && !(part === '' && parts.length > 0)) {
      parts.push(part)
    }
  }

  return parts.length === 1 && parts[0] === '' ? '/' : parts.join('/')
}

/** The working trees of the repository that holds `dir`, as git lists them; undefined when git cannot tell. */
export async function worktreesOf($: Engine, dir: string): Promise<string[] | undefined> {
  const ran = await $.process.run(['git', 'worktree', 'list', '--porcelain'], { cwd: dir, timeoutMs: 20_000 }).catch(() => undefined)
  if (ran === undefined || ran.exitCode !== 0) {
    return undefined
  }

  return [...ran.stdout.matchAll(/^worktree (.+)$/gm)].map(match => (match[1] ?? '').trim()).filter(path => path !== '')
}
