// opsx-board: a live pane for the OpenSpec lifecycle of the change this session works on.
// It observes the workflow (CLI JSON, files, git, session events) and changes no workflow file.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, PromptAutocompleteSuggestion, RenderInput, Register } from 'claude-code'

import type {
  AgentRun,
  Binding,
  BindingSource,
  BoardHints,
  CandidateInfo,
  DesignView,
  Flags,
  Live,
  LiveWork,
  MainUsage,
  OpenSpecRoot,
  Others,
  Phase,
  PlanningItem,
  ReaderDoc,
  RepoPr,
  Report,
  SessionFigures,
  Snapshot,
  TaskGroup,
  Usage,
  WorkRepo,
} from '../types'
import {
  PRE_CHANGE,
  addUsage,
  agentTokens,
  boardHome,
  claimOldLedgers,
  clearLiveWork,
  freshWork,
  fromModelUsage,
  isWorking,
  mergeRepos,
  projectLedgers,
  readOthers,
  tokensOf,
  usageBeyond,
  writeLedger,
  zeroUsage,
} from './ledger'
import { currentStage, phaseOfStage, statusLine } from './model'
import { flowOf, nextStep, stagesOf } from './stages'
import { groupViews } from './stages/apply'
import { findingsNote, isApplyRun, isCommandTurn, isDesigning, isExploring, isReporterWorking, isReportOf, isRunning, isTurnRunning } from './stages/evidence'
import { prWords, readBranchPullRequest, remoteHostOf } from './hosts'
import {
  changeFromArgs,
  changeFolderOfPath,
  changeFromBranch,
  closestNames,
  completeNames,
  completingCommand,
  countDone,
  countFindings,
  createdChanges,
  designFromArgs,
  formatDuration,
  formatTokens,
  inferGroup,
  isChangeName,
  isTracked,
  parseVerifyVerdict,
  phaseOfCommand,
} from './parse'
import { openItem, planFiles, refreshPlan } from './providers'
import { gitCommonDir, isInside, realPath, repositoryName, resolveRoot, sameFolderIn, samePath, worktreesOf } from './roots'
import {
  archivedChanges,
  changeProgress,
  collectDesigns,
  collectGit,
  collectSnapshot,
  currentBranch,
  hasChange,
  loadHints,
  openExternal,
  projectSchema,
  readFile,
  readTaskGroups,
  signature,
} from './sources'
import { PANE, renderPane, renderReader } from './view'

type Engine = EngineInterface

// The session values the pane draws from, each declared in ../types/index.d.ts.
const bindingAtom = atom({ plugin: 'opsx-board', key: 'binding' } as const, { candidates: [] } as Binding)
const snapshotAtom = atom({ plugin: 'opsx-board', key: 'snapshot' } as const, null as Snapshot | null)
const liveAtom = atom({ plugin: 'opsx-board', key: 'live' } as const, { designRuns: [] } as Live)
const agentsAtom = atom({ plugin: 'opsx-board', key: 'agents' } as const, [] as AgentRun[])
const mainAtom = atom({ plugin: 'opsx-board', key: 'main' } as const, {} as MainUsage)
const reportsAtom = atom({ plugin: 'opsx-board', key: 'reports' } as const, [] as Report[])
const othersAtom = atom(
  { plugin: 'opsx-board', key: 'others' } as const,
  { usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, sessions: 0, activeChanges: [] } as Others,
)
const figuresAtom = atom({ plugin: 'opsx-board', key: 'figures' } as const, {} as SessionFigures)
const foldedAtom = atom({ plugin: 'opsx-board', key: 'folded' } as const, {} as Flags)
const expandedAtom = atom({ plugin: 'opsx-board', key: 'expanded' } as const, {} as Flags)
const readerAtom = atom({ plugin: 'opsx-board', key: 'reader' } as const, null as ReaderDoc | null)
const hintsAtom = atom({ plugin: 'opsx-board', key: 'hints' } as const, null as BoardHints | null)
const rootAtom = atom({ plugin: 'opsx-board', key: 'root' } as const, null as OpenSpecRoot | null)
const reposAtom = atom({ plugin: 'opsx-board', key: 'repos' } as const, {} as Record<string, WorkRepo[]>)

const TITLE = 'OpenSpec board'
const COMMAND = 'opsx-board'
const TOOL = 'progress'
const TOOL_NAME = 'mcp__opsx-board__progress'
const TICK_MS = 4000
const GIT_MS = 30_000
const PR_MS = 60_000
const LEDGER_MS = 5000
const RECENT_MS = 30 * 60 * 1000
const NAMES_MS = 5000
const MAX_COMPLETIONS = 8
const PROGRESS_MS = 30_000
const MAX_SUGGESTIONS = 3
// The built-in agents that never implement a task. The hints add the project's own.
const NO_REPORT = ['Explore', 'Plan', 'claude-code-guide', 'statusline-setup']
const EDIT_TOOLS = ['Edit', 'Write', 'NotebookEdit', 'Bash', 'PowerShell'] as const

// Module variables start over on a hot reload; register and session.start run again then.
let isReportTool = false
let cwd = ''
let sessionId = ''
// The ledger folder of the project, and the folder of the change it was found for.
let ledger: { folder: string; home: string; root: string; dir: string } | undefined
// The OpenSpec root of the session's folder, and that folder. Resolving runs the CLI, which takes
// most of a second, so it runs once per folder, and again only on a sign that the root moved.
let openspecRootOf: { cwd: string; root: Promise<OpenSpecRoot> } | undefined
// Per change: the folder whose `openspec/` holds the copy that the session last read or wrote,
// since it last changed folder, such as a worktree of the planning repository.
const workRoots = new Map<string, string>()
// What the board found each folder that holds a change to be, by the folder as the session's
// tools spell it, since the session last changed folder.
const workFolders: { spelled: string; kind: FolderKind; path: string }[] = []
// Counts the moves of the OpenSpec root and of the session's folder: what a lookup found under an
// earlier count is kept no longer.
let rootGeneration = 0
// What the board found the repository of each folder to be, and the folder that git shares
// across the worktrees of each worktree, read again once GIT_MS old, or after a git command.
const repoCache = new Map<string, { at: number; found: Promise<RepoAt | undefined> }>()
const commonDirs = new Map<string, { at: number; found: Promise<string | undefined> }>()
// The branches of the change's repositories whose pull request this session read closed.
const closedReads: { repo: string; branch: string }[] = []
// The changes whose old, shared ledgers this session has already looked for.
const claimedChanges = new Set<string>()
let lastSignature = ''
let lastGitAt = 0
let lastPrAt = 0
// When the board last asked the hosts of the change's other repositories for their pull requests.
let lastReposAt = 0
// What this session last told the other sessions it does, and when.
let lastLiveKey = ''
let lastLiveAt = 0
// The ledger that holds this session's live work, and the name of the session's repository.
let liveWritten: { change: string; dir: string } | undefined
let liveWhere: { folder: string; name: string } | undefined
// How often a session that works writes its ledger again, so the others see it still works.
const LIVE_BEAT_MS = 20_000
let lastLedgerAt = 0
let isLedgerDirty = false
let isRefreshing = false
let isQueued = false
let isQueuedGit = false
let isQueuedPr = false
let lastCommandKey = ''
// The change names of a folder that completions offer, read again once NAMES_MS old.
let changeNames: { dir: string; at: number; active: string[]; archived: { name: string; date: string }[] } | undefined
// The task counts the picker shows, by folder and change, with the touch time they were read at.
const progressCache = new Map<string, { done: number; total: number; touchedAt: number; at: number }>()

const applyNote = (change: string) => `

## Progress display (opsx-board)

A status pane shows this run. While you implement OpenSpec change \`${change}\`:
- Before you start a task that you run yourself (for example group 0 or the Verification group), call \`${TOOL_NAME}\` with \`{"change": "${change}", "group": "<N>", "task": "<N.M>", "state": "start"}\`, and call it with \`"state": "done"\` after the task.
- The subagents of the task groups get the same instruction from the pane. You do not need to repeat it in their prompts.
The tool only updates the display and changes no file. It returns "ok", or an error when the change, group or task cannot be right. A refused report records nothing: correct it and call the tool again, or, if you cannot, go on with the task.`

const subagentNote = (change: string) => `

[opsx-board] While you work on OpenSpec change "${change}": before each task, call the tool ${TOOL_NAME} with {"change": "${change}", "group": "<N>", "task": "<N.M>", "state": "start"}, and after it, call the tool again with "state": "done". If you are blocked, use "state": "blocked" and a short "note". The tool only updates a status display. It returns "ok", or an error when the change, group or task cannot be right: then correct it and call the tool again, or, if you cannot, go on with the task.`

async function sessionCwd($: Engine): Promise<string> {
  cwd ||= await $.session.cwd()

  return cwd
}

/**
 * The OpenSpec root of the session's folder, as the CLI resolves it: once per folder. Without an
 * answer, from an older CLI or one that failed, the session's folder, as before OpenSpec knew
 * stores.
 */
async function openspecRoot($: Engine): Promise<OpenSpecRoot> {
  const here = await sessionCwd($)
  if (openspecRootOf?.cwd !== here) {
    const own = (): OpenSpecRoot => ({ path: here, source: 'session' })
    const root = resolveRoot($, here).then(found => found ?? own(), own)
    openspecRootOf = { cwd: here, root }
    // Behind the caller, so a failure here, such as a session that ended, stays here.
    void root.then(found => update($, rootAtom, () => found)).catch(() => undefined)
  }

  return openspecRootOf.root
}

/** The folder whose `openspec/` holds the session's changes: its OpenSpec root. */
async function planningDir($: Engine): Promise<string> {
  return (await openspecRoot($)).path
}

/**
 * Asks the CLI for the root again, on a sign that it may have moved, such as a workflow command
 * or a store setting, and refreshes the board when it did. Meanwhile, and when the CLI gives no
 * answer, such as on a timeout, the board keeps the root it knows.
 */
async function checkRoot($: Engine): Promise<void> {
  try {
    const here = await sessionCwd($)
    const known = openspecRootOf?.cwd === here ? await openspecRootOf.root : undefined
    const fresh = await resolveRoot($, here).catch(() => undefined)
    if (fresh === undefined || cwd !== here) {
      return
    }
    openspecRootOf = { cwd: here, root: Promise.resolve(fresh) }
    // The folders where the session worked count for the root they were found under.
    if (known !== undefined && !samePath(known.path, fresh.path)) {
      rootGeneration += 1
      workRoots.clear()
      workFolders.length = 0
    }
    await update($, rootAtom, () => fresh)
    if (known === undefined || !samePath(known.path, fresh.path) || known.problem !== fresh.problem) {
      void refresh($, { isForced: true, isGit: true, isPr: true })
    }
  } catch {
    // It runs behind a command, so a failure, such as a session that ended, stays here.
  }
}

/**
 * Follows the session into or out of a worktree, and says whether it moved. Only the board's
 * timer calls this: a timer reads the session's folder, a subagent's hook its own. The new
 * folder may have another OpenSpec root, and the folders where the session worked on its
 * changes count no longer.
 */
async function followCwd($: Engine): Promise<boolean> {
  const now = await $.session.cwd().catch(() => '')
  if (cwd === '' || now === '' || now === cwd) {
    return false
  }
  cwd = now
  openspecRootOf = undefined
  rootGeneration += 1
  workRoots.clear()
  workFolders.length = 0
  lastSignature = ''
  lastGitAt = 0
  lastPrAt = 0
  lastReposAt = 0

  return true
}

/**
 * What a folder whose `openspec/` holds a change is to the board:
 * - `root`: the OpenSpec root.
 * - `follow`: the root's folder in another worktree of the root's repository, when that is not
 *   the session's repository, such as a worktree of a store made for the change. The board reads
 *   the change there, at the path git gives, which it checked.
 * - `own`: a folder of the session's own repository, such as a subagent's worktree. The board
 *   follows the session into a worktree by its folder, so it reads none of these.
 * - `other`: any other folder, such as a clone or a download that the session looks into. The
 *   board runs nothing there; git runs only in the root, to list its worktrees.
 */
type FolderKind = 'root' | 'follow' | 'own' | 'other'

async function folderOf($: Engine, folder: string): Promise<{ kind: FolderKind; path: string }> {
  const generation = rootGeneration
  const [root, here] = [await planningDir($), await sessionCwd($)]
  // The root and the session's folder compare in any case, as the file systems of Windows and
  // macOS do. That is safe: the board then reads at the root's own path, or the root's changes.
  if (isInside(folder, root, true) && isInside(root, folder, true)) {
    return { kind: 'root', path: root }
  }
  const known = workFolders.find(item => samePath(item.spelled, folder))
  if (known !== undefined) {
    return known
  }
  const isOwnRepository = await isSessionRepository($, root, here)
  const trees = isOwnRepository ? [] : ((await worktreesOf($, root)) ?? [])
  const real = await realPath($, folder)
  const same = sameFolderIn(root, trees).find(path => samePath(path, folder) || samePath(path, real))
  const found: { kind: FolderKind; path: string } =
    same !== undefined
      ? { kind: 'follow', path: same }
      : isInside(folder, here, true)
        ? { kind: 'own', path: folder }
        : { kind: 'other', path: folder }
  // The root or the session's folder moved meanwhile: what this lookup found counts no longer.
  if (generation !== rootGeneration) {
    return { kind: 'other', path: folder }
  }
  // A folder that is none of the board's may become a worktree later, or git may fail once.
  if (found.kind !== 'other') {
    workFolders.push({ spelled: folder, ...found })
  }

  return found
}

/**
 * Whether the OpenSpec root lies in the session's own repository: the folder that git shares
 * across the worktrees of a repository is the same for both. A repository inside another, such
 * as a service cloned into the folder of its store, is another.
 */
async function isSessionRepository($: Engine, root: string, here: string): Promise<boolean> {
  if (samePath(root, here)) {
    return true
  }
  const [ofRoot, ofHere] = await Promise.all([gitCommonDir($, root), gitCommonDir($, here)])
  if (ofRoot === undefined || ofHere === undefined) {
    return false
  }
  // Git gives the path of the main checkout relative to the folder, and that of another
  // worktree as it stored it: the same folder may come by two spellings.
  return samePath(ofRoot, ofHere) || samePath(await realPath($, ofRoot), await realPath($, ofHere))
}

/**
 * Notes the folder where the session read or wrote a file of a change, when the board reads the
 * change there, and says whether that folder is new for the change.
 */
async function noteWorkRoot($: Engine, found: { root: string; change: string }): Promise<boolean> {
  const generation = rootGeneration
  const { kind, path } = await folderOf($, found.root)
  if (generation !== rootGeneration || (kind !== 'root' && kind !== 'follow') || samePath(workRoots.get(found.change), path)) {
    return false
  }
  workRoots.set(found.change, path)

  return true
}

/**
 * The folder that holds the bound change: the one where the session last read or wrote it,
 * while that folder holds it; else the OpenSpec root, unless the session moved and only the
 * folder it left still holds the change, such as a worktree it kept.
 */
async function changeRoot($: Engine, dir: string, change: string, previous: Snapshot | null): Promise<string> {
  const worked = workRoots.get(change)
  if (worked !== undefined && !samePath(worked, dir) && (await hasChange($, worked, change))) {
    return worked
  }
  const before = previous?.change === change ? previous.root : undefined
  if (before === undefined || samePath(before, dir) || (await hasChange($, dir, change))) {
    return dir
  }

  return (await hasChange($, before, change)) ? before : dir
}

/**
 * The repository of a folder: the folder that git shares across its worktrees, which tells
 * repositories apart, its name, the top of the worktree that holds the folder, and that
 * worktree's branch. `isDefault`: the worktree is on the branch changes land on, the default
 * branch (`main` or `master` while none is known), or on none, a detached HEAD.
 */
type RepoAt = { repo: string; name: string; top: string; branch?: string; isDefault: boolean }

async function repositoryAt($: Engine, folder: string): Promise<RepoAt | undefined> {
  const now = await $.clock.now()
  const known = repoCache.get(folder)
  if (known !== undefined && now - known.at < GIT_MS) {
    return known.found
  }
  const found = lookUpRepository($, folder).catch(() => undefined)
  repoCache.set(folder, { at: now, found })

  return found
}

async function lookUpRepository($: Engine, folder: string): Promise<RepoAt | undefined> {
  const copy = await $.vcs.detect({ path: folder })
  const common = copy === null || copy.vcs !== 'git' ? undefined : await commonDirOf($, copy.root)
  if (copy === null || common === undefined) {
    return undefined
  }
  const branch = copy.branch ?? undefined
  const isDefault =
    branch === undefined || branch === 'HEAD' || (copy.defaultBranch === null ? branch === 'main' || branch === 'master' : branch === copy.defaultBranch)

  return { repo: (await realPath($, common)) ?? common, name: repositoryName(common), top: copy.root, branch, isDefault }
}

/** The folder that git shares across the worktrees of a worktree's repository: once per worktree. */
async function commonDirOf($: Engine, top: string): Promise<string | undefined> {
  const now = await $.clock.now()
  const known = [...commonDirs].find(([key]) => samePath(key, top))?.[1]
  if (known !== undefined && now - known.at < GIT_MS) {
    return known.found
  }
  const found = gitCommonDir($, top).catch(() => undefined)
  commonDirs.set(top, { at: now, found })

  return found
}

/**
 * Notes the repository of a folder where the session works on the bound change, such as a code
 * repository of a store's change, and says whether the change's list changed. It counts when it
 * is another repository than the one that holds the change, and on a branch of its own. The
 * session's own repository counts with the branch of the session's folder, so a subagent's
 * worktree of it adds no branch of its own. A repository whose branch has an open or merged pull
 * request keeps that branch: work on another branch later, such as an unrelated fix, is none of
 * the change's. Only a change the session took up counts (see `Binding.isTakenUp`): one it binds
 * only as the store's only active change may be none of its work. An archived change takes no
 * repository.
 */
async function noteWorkRepo($: Engine, folder: string): Promise<boolean> {
  const binding = await read($, bindingAtom)
  const { change } = binding
  const isTakenUp = isTakenUpIn(binding)
  if (change === undefined) {
    return false
  }
  const generation = rootGeneration
  const root = await planningDir($)
  // The OpenSpec root itself, such as the session's folder in a single repository, needs no git.
  if (samePath(folder, root)) {
    return false
  }
  const [found, planning, own] = await Promise.all([repositoryAt($, folder), repositoryAt($, root), repositoryAt($, await sessionCwd($))])
  if (found === undefined || generation !== rootGeneration || (planning !== undefined && samePath(found.repo, planning.repo))) {
    return false
  }
  const at = own !== undefined && samePath(own.repo, found.repo) ? own : found
  // A branch of the session's, or the one of this work, that names the change: the session works on it.
  const isNamed = [own?.branch, at.branch].some(name => name !== undefined && changeFromBranch(name, [change]) !== undefined)
  if (!isTakenUp && !(isNamed && (await takeUp($, change)))) {
    return false
  }
  if (at.branch === undefined || at.isDefault) {
    return false
  }
  const branch = at.branch
  // A branch that names another active change, or that this session lists for another change, is
  // that change's: the session moved on to this one before it left the branch. One that names
  // this change is this change's, also when the session made it before the change.
  if (changeFromBranch(branch, [change]) === undefined) {
    const others = (await activeChanges($, root)).filter(name => name !== change)
    const ownRepos = await read($, reposAtom)
    const isElsewhere = Object.entries(ownRepos).some(
      ([other, items]) => other !== change && items.some(item => samePath(item.repo, at.repo) && item.branch === branch),
    )
    if (isElsewhere || changeFromBranch(branch, others) !== undefined) {
      return false
    }
  }
  const snap = await read($, snapshotAtom)
  const shown = snap?.change === change ? snap : undefined
  const withPr = shown?.repoPrs?.find(item => samePath(item.repo, at.repo))
  if (shown?.archivedAs !== undefined || (withPr !== undefined && hasOpenOrMerged(withPr) && withPr.branch !== branch)) {
    return false
  }
  const listed = (await read($, reposAtom))[change] ?? []
  if (listed.some(item => samePath(item.repo, at.repo) && item.branch === branch && samePath(item.dir, at.top))) {
    return false
  }
  // The work on a branch began when the session first saw it there, also in another folder.
  const since = listed.find(item => samePath(item.repo, at.repo) && item.branch === branch)?.at ?? (await $.clock.now())
  await update($, reposAtom, repos => ({
    ...repos,
    [change]: [...(repos[change] ?? []).filter(item => !samePath(item.repo, at.repo)), { repo: at.repo, dir: at.top, name: at.name, branch, at: since }],
  }))
  isLedgerDirty = true

  return true
}

/** Whether the session took its change up; a binding from before the flag, when the session made it. */
const isTakenUpIn = (binding: Binding): boolean => binding.isTakenUp ?? (binding.source !== undefined && binding.source !== 'list')

/** The workflow commands that carry the bound change on, also when they name none. */
const CARRYING_ON = ['opsx:continue', 'opsx:update', 'opsx:apply', 'opsx:verify', 'opsx:sync', 'opsx:archive']

/**
 * Marks the bound change as taken up by the session, and says whether it was not before. The
 * session's own repository then counts at once.
 */
async function takeUp($: Engine, change: string): Promise<boolean> {
  const binding = await read($, bindingAtom)
  if (binding.change !== change || binding.isTakenUp === true) {
    return false
  }
  await update($, bindingAtom, b => (b.change === change ? { ...b, isTakenUp: true } : b))
  $.clock.after(100, () => void refresh($, { isForced: true, isGit: true }))

  return true
}

/** Whether this session read the pull request of a repository's branch closed. */
const isReadClosed = (item: WorkRepo): boolean => closedReads.some(read => samePath(read.repo, item.repo) && read.branch === item.branch)

/**
 * The other repositories of a change: this session's, then those that the ledgers of the
 * change's other sessions name, the newest of each. `dir`: the OpenSpec root, whose repository
 * holds the change and is none of these. Each comes with a folder where it is now: its worktree,
 * else, once that worktree is removed, the repository's main folder. The board runs nothing
 * where no folder is, so a repository without either is left out.
 */
async function reposOfChange($: Engine, change: string, dir: string): Promise<WorkRepo[]> {
  const [own, others] = await Promise.all([read($, reposAtom), read($, othersAtom)])
  const mine = await withPrFlags($, change, own[change] ?? [])
  const theirs = others.change === change ? (others.repos ?? []) : []
  if (mine.length === 0 && theirs.length === 0) {
    return []
  }
  const planning = await repositoryAt($, dir)
  const merged = mergeRepos(mine, theirs, samePath, isReadClosed).filter(item => planning === undefined || !samePath(item.repo, planning.repo))
  const exists = (folder: string) => $.fs.exists(folder).catch(() => false)
  const placed = await Promise.all(
    merged.map(async item => {
      // `/dev/api/.git` lies in the main folder `/dev/api`; a bare repository is its own folder.
      const main = /[\\/]\.git$/.test(item.repo) ? item.repo.replace(/[\\/]\.git$/, '') : item.repo
      const folder = (await exists(item.dir)) ? item.dir : (await exists(main)) ? main : undefined

      return folder === undefined ? [] : [{ ...item, dir: folder }]
    }),
  )

  return placed.flat()
}

/** The hosts of the remotes of the session's folder and of the folder that holds the change. */
async function trustedHosts($: Engine, root: string): Promise<string[]> {
  const hosts = await Promise.all([await sessionCwd($), root].map(folder => remoteHostOf($, folder).catch(() => undefined)))

  return hosts.filter((host): host is string => host !== undefined)
}

/** A pull request of a repository's branch that is open or merged: the branch is the change's. */
const hasOpenOrMerged = (item: RepoPr): boolean => item.pr?.state === 'OPEN' || item.pr?.state === 'MERGED'

/** This session's repositories of a change, each marked when the board read an open or merged pull request of its branch. */
async function withPrFlags($: Engine, change: string, repos: readonly WorkRepo[]): Promise<WorkRepo[]> {
  const snap = await read($, snapshotAtom)
  const shown = snap?.change === change ? (snap.repoPrs ?? []) : []

  return repos.map(item => {
    const hasPr = shown.some(read => samePath(read.repo, item.repo) && read.branch === item.branch && hasOpenOrMerged(read))

    return hasPr ? { ...item, hasPr } : item
  })
}

/** What the board read before for a repository of the change, while its branch and its folder are the same. */
const readBefore = (previous: readonly RepoPr[] | undefined, repo: WorkRepo): RepoPr | undefined =>
  previous?.find(item => samePath(item.repo, repo.repo) && item.branch === repo.branch && samePath(item.dir, repo.dir))

/** A repository whose pull request may still change: none yet, or open. One without a host never does. */
const isRepoPending = (item: RepoPr): boolean => item.host !== 'none' && item.pr?.state !== 'MERGED' && item.pr?.state !== 'CLOSED'

/**
 * The pull request of each repository's branch, from the repository's own host. A merged pull
 * request is final, and a closed one is read again only on a pull request command (`isAll`).
 * `trusted`: the hosts of the folders the board trusts, the session's and the OpenSpec root's.
 */
async function readRepoPrs(
  $: Engine,
  repos: readonly WorkRepo[],
  previous: readonly RepoPr[] | undefined,
  options: { isHostDue: boolean; isAll: boolean; isArchived: boolean; trusted: readonly string[]; now: number },
): Promise<RepoPr[]> {
  return Promise.all(
    repos.map(async repo => {
      const before = readBefore(previous, repo)
      const state = before?.pr?.state
      if (before !== undefined && (state === 'MERGED' || (state === 'CLOSED' && !options.isAll))) {
        return { ...repo, host: before.host, pr: before.pr }
      }
      // An archived change awaits no new pull request, but for a pull request command.
      if (before !== undefined && before.pr === undefined && options.isArchived && !options.isAll) {
        return { ...repo, host: before.host }
      }
      const read = { ...repo, ...(await readBranchPullRequest($, repo.dir, repo.branch, before, options)) }
      const known = closedReads.findIndex(item => samePath(item.repo, repo.repo) && item.branch === repo.branch)
      if (read.pr?.state === 'CLOSED' && known < 0) {
        closedReads.push({ repo: repo.repo, branch: repo.branch })
      } else if (read.pr !== undefined && read.pr.state !== 'CLOSED' && known >= 0) {
        closedReads.splice(known, 1)
      }

      return read
    }),
  )
}

async function tick($: Engine): Promise<void> {
  const isMoved = await followCwd($)
  await noteLiveWork($).catch(() => undefined)
  void flushLedger($, false)
  await refresh($, isMoved ? { isForced: true, isGit: true, isPr: true } : {})
}

/**
 * The hints the session works with: those of the bound change's schema once a snapshot has
 * read them, else those of the project's schema, read now.
 */
async function currentHints($: Engine): Promise<BoardHints> {
  const known = await read($, hintsAtom)
  if (known !== null) {
    return known
  }
  const dir = await planningDir($)
  const hints = await loadHints($, dir, await projectSchema($, dir))
  await update($, hintsAtom, current => current ?? hints)

  return hints
}

async function currentPhase($: Engine): Promise<Phase> {
  const [live, snap, agents, hints] = await Promise.all([read($, liveAtom), read($, snapshotAtom), read($, agentsAtom), currentHints($)])
  const now = await $.clock.now()
  const recent = live.command !== undefined && now - live.command.at < RECENT_MS ? phaseOfCommand(live.command.name, hints) : undefined
  if (recent !== undefined) {
    return recent
  }
  if (isExploring(live)) {
    return 'explore'
  }
  if (isDesigning(live, hints)) {
    return 'design'
  }

  // Talk before any change exists is planning.
  return snap === null ? 'plan' : phaseOfStage(currentStage(stagesOf(snap, live, agents, now, [], hints)))
}

async function showStatus($: Engine): Promise<void> {
  const [snap, live, agents, reports, binding, others] = await Promise.all([
    read($, snapshotAtom),
    read($, liveAtom),
    read($, agentsAtom),
    read($, reportsAtom),
    read($, bindingAtom),
    read($, othersAtom),
  ])
  const now = await $.clock.now()
  const hints = await read($, hintsAtom)
  const own = agents.filter(agent => agent.change === binding.change)
  const shown = snap !== null && snap.change === binding.change ? snap : null
  // The flow and the next step the pane draws: the phases with tokens only tell whether
  // Explore ran, which moves neither the current stage nor Next.
  const elsewhere = freshWork(others, binding.change, now)
  const flow = flowOf(shown, live, own, now, [], hints, elsewhere)
  $.ui.status(statusLine(shown, flow.stages, groupViews(shown, own, reports, live, hints, elsewhere), live, nextStep(flow)))
}

/** A toast about the workflow. */
function notify($: Engine, text: string): void {
  $.ui.toast(text)
}

/** Opens the pane by itself, on a workflow command, unless the person closed it for this change. */
async function openPane($: Engine): Promise<void> {
  const binding = await read($, bindingAtom)
  if (binding.dismissedFor !== undefined && binding.dismissedFor === (binding.change ?? PRE_CHANGE)) {
    return
  }
  await $.ui.open({ id: PANE, title: TITLE })
}

/**
 * Binds the session to a change, and moves the tokens spent before any change into it.
 * A name that is not kebab-case is refused: it would reach `cmd /c` and a ledger path.
 */
async function bind($: Engine, change: string, source: BindingSource, isTaking = source !== 'list'): Promise<boolean> {
  if (!isChangeName(change)) {
    return false
  }
  // Another change: what its other sessions did and do now is read at once, not at the next round.
  if ((await read($, bindingAtom)).change !== change) {
    $.clock.after(100, () => void refreshOthers($))
  }
  await update($, bindingAtom, b => ({
    ...b,
    change,
    source,
    isTakenUp: isTaking || (b.change === change && isTakenUpIn(b)),
    candidates: [],
    candidateInfo: undefined,
    query: undefined,
  }))
  await update($, mainAtom, main => {
    const pre = main[PRE_CHANGE]
    if (pre === undefined) {
      return main
    }
    const target = { ...(main[change] ?? {}) }
    for (const [phase, usage] of Object.entries(pre)) {
      target[phase] = addUsage(target[phase] ?? zeroUsage(), usage)
    }
    const rest = { ...main }
    delete rest[PRE_CHANGE]

    return { ...rest, [change]: target }
  })
  await update($, agentsAtom, list => list.map(agent => (agent.change === undefined ? { ...agent, change } : agent)))
  await update($, liveAtom, live =>
    live.exploreRuns === undefined
      ? live
      : { ...live, exploreRuns: live.exploreRuns.map(run => (run.change === undefined ? { ...run, change } : run)) },
  )
  isLedgerDirty = true

  return true
}

/**
 * The active change folders with a kebab-case name. The planning-integrity rule counts a
 * folder with proposal.md or tasks.md. This list also counts a folder with only
 * `.openspec.yaml`, so the pane follows `/opsx:new` before the proposal exists.
 */
async function activeChanges($: Engine, dir: string): Promise<string[]> {
  const entries = await $.fs.list(`${dir}/openspec/changes`).catch(() => [])
  const names = entries
    .filter(entry => entry.kind === 'dir' && entry.name !== 'archive' && isChangeName(entry.name))
    .map(entry => entry.name)
  const found: string[] = []
  for (const name of names) {
    const base = `${dir}/openspec/changes/${name}`
    if ((await $.fs.exists(`${base}/proposal.md`)) || (await $.fs.exists(`${base}/tasks.md`)) || (await $.fs.exists(`${base}/.openspec.yaml`))) {
      found.push(name)
    }
  }

  return found
}

/**
 * The changes newest first, by the time of their folder, proposal, or tasks: a change just
 * created or worked on heads the picker.
 */
async function newestFirst($: Engine, dir: string, changes: readonly string[]): Promise<string[]> {
  return byNewest(changes, await touchedTimes($, dir, changes))
}

/** When each change was last touched: the newest time of its folder, its proposal, and its tasks. */
async function touchedTimes($: Engine, dir: string, changes: readonly string[]): Promise<Map<string, number>> {
  const timeOf = async (path: string) => (await $.fs.stat(path).catch(() => undefined))?.mtimeMs ?? 0
  const times = new Map<string, number>()
  for (const name of changes) {
    const base = `${dir}/openspec/changes/${name}`
    times.set(name, Math.max(await timeOf(base), await timeOf(`${base}/proposal.md`), await timeOf(`${base}/tasks.md`)))
  }

  return times
}

const byNewest = (changes: readonly string[], times: ReadonlyMap<string, number>): string[] =>
  [...changes].sort((a, b) => (times.get(b) ?? 0) - (times.get(a) ?? 0) || a.localeCompare(b))

/**
 * What the picker shows of each change: its tasks done and in all, and when it was last touched.
 * A change's count is read again once PROGRESS_MS old, or as soon as the change is touched.
 */
async function candidateInfo($: Engine, dir: string, changes: readonly string[], times: ReadonlyMap<string, number>): Promise<Record<string, CandidateInfo>> {
  const now = await $.clock.now()
  const info: Record<string, CandidateInfo> = {}
  for (const name of changes) {
    const key = `${dir}|${name}`
    const touchedAt = times.get(name) ?? 0
    let known = progressCache.get(key)
    if (known === undefined || known.touchedAt !== touchedAt || now - known.at >= PROGRESS_MS) {
      const progress = await changeProgress($, dir, name).catch(() => ({ done: 0, total: 0 }))
      known = { ...progress, touchedAt, at: now }
      progressCache.set(key, known)
    }
    info[name] = { done: known.done, total: known.total, touchedAt }
  }

  return info
}

/**
 * The active changes of a folder, newest first, and its archived changes that are not active
 * again. Typing a name asks at each key, so the names are read again only once NAMES_MS old.
 */
async function namesOf($: Engine, dir: string): Promise<{ active: string[]; archived: { name: string; date: string }[] }> {
  const now = await $.clock.now()
  if (changeNames !== undefined && changeNames.dir === dir && now - changeNames.at < NAMES_MS) {
    return changeNames
  }
  const active = await newestFirst($, dir, await activeChanges($, dir))
  const archived = (await archivedChanges($, dir)).filter(item => !active.includes(item.name))
  changeNames = { dir, at: now, active, archived }

  return changeNames
}

/**
 * The rows the typeahead gets for the first argument of `/opsx-board` or of an `/opsx:`
 * command that takes a change: the change names that hold the word typed. Any other word
 * gets none, and reads no file.
 */
async function completions($: Engine, text: string, start: number, token: string): Promise<PromptAutocompleteSuggestion[]> {
  const command = completingCommand(text, start)
  if (command === undefined) {
    return []
  }
  const { active, archived } = await namesOf($, await planningDir($))
  const changes = active.map(name => ({ name, description: 'active change' }))
  const rows =
    command === COMMAND
      ? [
          { name: 'auto', description: 'lets the session choose the change' },
          { name: 'close', description: 'closes the pane' },
          ...changes,
          ...archived.map(item => ({ name: item.name, description: `archived ${item.date}` })),
        ]
      : changes

  return completeNames(
    rows.map(row => row.name),
    token,
    MAX_COMPLETIONS,
  ).map(name => ({ text: name, description: rows.find(row => row.name === name)?.description }))
}

/**
 * The change that a branch names: the branch of the session's folder, then the branch of the
 * OpenSpec root when that is another folder, such as a store of planning.
 */
async function changeOfBranches($: Engine, dir: string, changes: readonly string[]): Promise<string | undefined> {
  const here = await sessionCwd($)
  for (const folder of samePath(here, dir) ? [dir] : [here, dir]) {
    const branch = await currentBranch($, folder)
    const match = branch === undefined ? undefined : changeFromBranch(branch, changes)
    if (match !== undefined) {
      return match
    }
  }

  return undefined
}

// The bindings that only a command, a pin, a pick, or the session's own work changes.
const STICKY: readonly BindingSource[] = ['command', 'pinned', 'pick', 'created', 'written']

/**
 * Binds the change that the OpenSpec root makes plain: its only active change, else the one the
 * branch names; else offers the active changes to pick. The global default store is the root of
 * every folder without OpenSpec, so a session there binds a change of it only by its own work,
 * such as a workflow command, and else is offered them.
 */
async function resolveBinding($: Engine, root: OpenSpecRoot): Promise<void> {
  const binding = await read($, bindingAtom)
  if (binding.source !== undefined && STICKY.includes(binding.source)) {
    return
  }
  const dir = root.path
  const changes = await activeChanges($, dir)
  const isDefaultStore = root.source === 'global_default'
  const only = changes.length === 1 && !isDefaultStore ? changes[0] : undefined
  if (only !== undefined) {
    if (binding.change !== only) {
      await bind($, only, 'list')
    }
    return
  }
  if (changes.length > 1 || (isDefaultStore && changes.length === 1)) {
    const match = isDefaultStore ? undefined : await changeOfBranches($, dir, changes)
    if (match !== undefined) {
      if (binding.change !== match) {
        await bind($, match, 'branch')
      }
      return
    }
    if (binding.change === undefined || !changes.includes(binding.change)) {
      const times = await touchedTimes($, dir, changes)
      const candidates = byNewest(changes, times)
      const info = await candidateInfo($, dir, candidates, times)
      // Unless the session bound a change meanwhile, by a tool call that ended during this read.
      await update($, bindingAtom, b =>
        b.change !== binding.change ? b : { ...b, change: undefined, source: undefined, candidates, candidateInfo: info },
      )
    }
  }
  // No active change: a bound change stays, so an archived change still shows its end state, and
  // no change of a root the session left stays offered.
  if (changes.length === 0 && binding.change === undefined && binding.candidates.length > 0) {
    await update($, bindingAtom, b => (b.change !== undefined ? b : { ...b, candidates: [], candidateInfo: undefined }))
  }
}

async function announce($: Engine, before: Snapshot | null, after: Snapshot): Promise<void> {
  if (before === null || before.change !== after.change) {
    return
  }
  if (!before.isPlanningComplete && after.isPlanningComplete) {
    notify($, `${after.change}: all artifacts are written. Review them, then run /opsx:apply`)
  }
  for (const verdict of after.verdicts ?? []) {
    if (!(before.verdicts ?? []).some(old => old.artifact === verdict.artifact)) {
      notify($, `${verdict.artifact}: ${verdict.value}`)
    }
  }
  const agents = await read($, agentsAtom)
  for (const group of after.groups) {
    const old = before.groups.find(item => item.num === group.num)
    const isNowDone = group.tasks.length > 0 && countDone(group) === group.tasks.length
    const wasDone = old !== undefined && old.tasks.length > 0 && countDone(old) === old.tasks.length
    if (isNowDone && !wasDone) {
      const own = agents.filter(agent => agent.change === after.change && agent.group === group.num)
      const tokens = own.reduce((sum, agent) => sum + agentTokens(agent), 0)
      notify($, `Group ${group.num} done: ${group.title}${tokens > 0 ? ` · ${formatTokens(tokens)} tokens` : ''}`)
    }
  }
  if (before.pr === undefined && after.pr !== undefined) {
    const words = prWords(after.prHost)
    notify($, `${words.title} ${words.ref(after.pr.number)} ${after.pr.state.toLowerCase()}`)
  }
  // A pull request opened in a repository the change already lists.
  for (const item of after.repoPrs ?? []) {
    const old = (before.repoPrs ?? []).find(known => samePath(known.repo, item.repo) && known.branch === item.branch)
    if (old !== undefined && old.pr === undefined && item.pr !== undefined) {
      const words = prWords(item.host)
      notify($, `${item.name}: ${words.title} ${words.ref(item.pr.number)} ${item.pr.state.toLowerCase()}`)
    }
  }
  if (before.archivedAs === undefined && after.archivedAs !== undefined) {
    notify($, `${after.change} archived`)
  }
}

/**
 * What the session does for the change now, for the other sessions of the change: the agents
 * that run for it, the tasks in progress, and the workflow command whose turn runs. A task is in
 * progress while the one that reported it works: its agent, or the main turn it came in.
 * Undefined while the session does nothing.
 */
async function liveWorkOf($: Engine, change: string, now: number): Promise<LiveWork | undefined> {
  const [binding, agents, reports, live] = await Promise.all([read($, bindingAtom), read($, agentsAtom), read($, reportsAtom), read($, liveAtom)])
  // A change bound only as the only active one may be none of the session's work.
  if (binding.change !== change || !isTakenUpIn(binding)) {
    return undefined
  }
  const running = agents.filter(agent => agent.change === change && isRunning(agent))
  const isTurn = isTurnRunning(live)
  const latest = new Map<string, Report>()
  for (const report of reports) {
    if (isReportOf(report, change)) {
      latest.set(report.group, report)
    }
  }
  const tasks = [...latest.values()].flatMap(report =>
    report.state === 'start' && report.task !== undefined && isReporterWorking(report, running, live) ? [{ group: report.group, task: report.task }] : [],
  )
  const work: LiveWork = {
    where: '',
    at: now,
    ...(isCommandTurn(live) && live.command?.change === change ? { command: live.command.name } : {}),
    ...(isTurn ? { isTurnRunning: true } : {}),
    agents: running.map(agent => ({ type: agent.type, startedAt: agent.startedAt, ...(agent.group === undefined ? {} : { group: agent.group }) })),
    tasks,
  }

  if (!isWorking(work)) {
    return undefined
  }
  // The repository's name, once per folder: git runs only for a session that works.
  const here = await sessionCwd($)
  if (liveWhere === undefined || liveWhere.folder !== here) {
    const name = (await repositoryAt($, here).catch(() => undefined))?.name ?? here.split(/[\\/]/).filter(Boolean).at(-1) ?? here
    liveWhere = { folder: here, name }
  }

  return { ...work, where: liveWhere.name }
}

/**
 * Marks the ledger for writing when what the session does changes, and every LIVE_BEAT_MS while
 * it works: the other sessions take live work that is not written again for a while as ended.
 */
async function noteLiveWork($: Engine): Promise<void> {
  const { change } = await read($, bindingAtom)
  // The session left the change it told the others it works on: that ledger says so at once.
  if (liveWritten !== undefined && liveWritten.change !== change) {
    const written = liveWritten
    liveWritten = undefined
    sessionId ||= await $.session.id()
    await clearLiveWork($, written.dir, written.change, sessionId).catch(() => undefined)
  }
  const now = await $.clock.now()
  const work = change === undefined ? undefined : await liveWorkOf($, change, now)
  const key = work === undefined ? '' : JSON.stringify({ ...work, at: 0, change })
  if (key !== lastLiveKey || (work !== undefined && now - lastLiveAt >= LIVE_BEAT_MS)) {
    lastLiveKey = key
    lastLiveAt = now
    isLedgerDirty = true
  }
}

async function flushLedger($: Engine, isForced: boolean, isEnding = false): Promise<void> {
  const now = await $.clock.now()
  if (!isLedgerDirty || (!isForced && now - lastLedgerAt < LEDGER_MS)) {
    return
  }
  const project = await projectLedger($)
  sessionId ||= await $.session.id()
  if (project === undefined) {
    return
  }
  const [binding, main, agents, repos] = await Promise.all([read($, bindingAtom), read($, mainAtom), read($, agentsAtom), read($, reposAtom)])
  const change = binding.change ?? PRE_CHANGE
  isLedgerDirty = false
  lastLedgerAt = now
  const live = binding.change === undefined || isEnding ? undefined : await liveWorkOf($, binding.change, now)
  await writeLedger($, project.dir, {
    change,
    sessionId,
    root: project.root,
    updatedAt: now,
    main: main[change] ?? {},
    agents: agents
      .filter(agent => (agent.change ?? PRE_CHANGE) === change)
      .map(agent => ({ id: agent.id, type: agent.type, group: agent.group, usage: agent.usage, totalTokens: agent.totalTokens })),
    repos: binding.change === undefined ? undefined : await withPrFlags($, binding.change, repos[binding.change] ?? []),
    // A session that ends does nothing any more.
    live,
  }).then(
    () => {
      liveWritten = live === undefined ? undefined : { change, dir: project.dir }
    },
    () => {
      isLedgerDirty = true
    },
  )
}

/**
 * The ledger folder of the project that holds the change: the folder of the bound change, else
 * the session's own. A project is the repository of that folder, which every worktree of it
 * shares, else the folder itself. So every session of a change shares its ledgers, also one
 * that works in a code repository of a store. Found again when that folder changes; undefined
 * while the repository of another folder is not known, so the tokens wait for the next flush.
 */
async function projectLedger($: Engine): Promise<{ home: string; root: string; dir: string } | undefined> {
  const [binding, snap] = await Promise.all([read($, bindingAtom), read($, snapshotAtom)])
  const here = await sessionCwd($)
  // A change just bound has no snapshot yet: its folder, as the snapshot will find it.
  const folder =
    binding.change === undefined
      ? here
      : snap?.change === binding.change
        ? snap.root
        : await changeRoot($, await planningDir($), binding.change, snap)
  if (ledger !== undefined && samePath(ledger.folder, folder)) {
    return ledger
  }
  const home = await boardHome($)
  if (home === undefined) {
    return undefined
  }
  let root: string
  if (samePath(folder, here)) {
    root = (await $.session.repo().catch(() => null))?.root || here
  } else {
    // What `$.session.repo()` reads for the session's folder, the engine's working copy, here
    // for another: the main working tree's root, which every worktree of a repository shares.
    const copy = await $.vcs.detect({ path: folder }).then(
      found => found,
      () => undefined,
    )
    if (copy === undefined) {
      // The engine cannot tell, such as for files on another machine: git's main working tree,
      // else the folder itself, found again at the next flush.
      const main = (await worktreesOf($, folder))?.[0]
      const guess = main ?? folder
      if (main === undefined) {
        return { home, root: guess, dir: projectLedgers(home, guess) }
      }
      root = main
    } else {
      root = copy === null ? folder : copy.mainRoot || copy.root
    }
  }
  ledger = { folder, home, root, dir: projectLedgers(home, root) }

  return ledger
}

async function refreshOthers($: Engine): Promise<void> {
  const project = await projectLedger($)
  sessionId ||= await $.session.id()
  if (project === undefined) {
    return
  }
  const [binding, snap] = await Promise.all([read($, bindingAtom), read($, snapshotAtom)])
  // Once per change and session: a change this project holds takes its old, shared ledgers.
  const change = binding.change
  if (change !== undefined && snap?.change === change && !claimedChanges.has(change)) {
    claimedChanges.add(change)
    await claimOldLedgers($, project.home, project.dir, change, project.root).catch(() => false)
  }
  const others = await readOthers($, project.dir, change, sessionId).catch(() => undefined)
  if (others !== undefined) {
    await update($, othersAtom, () => others)
  }
}

type RefreshRequest = { isForced?: boolean; isGit?: boolean; isPr?: boolean }

const designOnly = (designs: DesignView[], root: string, now: number): Snapshot => ({
  change: '',
  root,
  dir: '',
  specs: [],
  exists: false,
  artifacts: [],
  isPlanningComplete: false,
  specsCount: 0,
  groups: [],
  verdicts: [],
  planning: [],
  designs,
  commits: [],
  refreshedAt: now,
  warnings: [],
})

async function refresh($: Engine, request: RefreshRequest): Promise<void> {
  if (isRefreshing) {
    isQueued = true
    isQueuedGit ||= request.isGit === true
    isQueuedPr ||= request.isPr === true
    return
  }
  isRefreshing = true
  try {
    // One root for the whole refresh, also when a check of the root ends meanwhile.
    const openspecAt = await openspecRoot($)
    const dir = openspecAt.path
    const now = await $.clock.now()
    await resolveBinding($, openspecAt)
    const [binding, live, previous, known] = await Promise.all([read($, bindingAtom), read($, liveAtom), read($, snapshotAtom), read($, hintsAtom)])
    const designViews = live.designRuns.map(run => run.view)
    if (binding.change === undefined) {
      // Design mode: the views the design command touched, before any change exists. The
      // project's schema gives the hints.
      const hints = await loadHints($, dir, await projectSchema($, dir))
      const designs = live.designRuns.length === 0 ? [] : await collectDesigns($, dir, undefined, live.designRuns, hints.design)
      const key = `none|${JSON.stringify(designs)}|${binding.candidates.join(',')}|${JSON.stringify(hints)}`
      if (key !== lastSignature || request.isForced === true) {
        lastSignature = key
        await update($, hintsAtom, () => hints)
        await update($, snapshotAtom, () => (designs.length === 0 ? null : designOnly(designs, dir, now)))
      }
      return
    }
    const root = await changeRoot($, dir, binding.change, previous)
    const fingerprint = await signature($, root, binding.change, known, designViews)
    const isGitDue = request.isGit === true || now - lastGitAt > GIT_MS
    // A change with work on its branch, or one whose open pull request no branch read finds:
    // archived on its branch, or seen from the main branch.
    const isOffBranch = previous?.archivedAs !== undefined || previous?.branch === 'main' || previous?.branch === 'HEAD'
    const isMidFlight =
      previous !== null &&
      ((previous.archivedAs === undefined && previous.commits.some(commit => commit.kind === 'artifacts' || commit.kind === 'task')) ||
        (isOffBranch && previous.pr?.state === 'OPEN'))
    const isPrDue = request.isPr === true || (isMidFlight && now - lastPrAt > PR_MS)
    // The session's own repository is one of the change's when it holds not the change, such as
    // a code repository of a store: its branch, as git tells it now.
    if (isGitDue) {
      await noteWorkRepo($, await sessionCwd($)).catch(() => false)
    }
    const repos = await reposOfChange($, binding.change, dir)
    const before = previous?.change === binding.change ? previous.repoPrs : undefined
    // A repository new to the list, or with another branch, reads at once; one whose pull
    // request may still change, as often as the pull request of the change. An archived change
    // awaits no new pull request: only an open one may still merge.
    const isArchived = previous?.archivedAs !== undefined
    const isAwaited = (item: RepoPr) => isRepoPending(item) && (!isArchived || item.pr !== undefined)
    const isReposDue =
      repos.length !== (before?.length ?? 0) ||
      (repos.length > 0 &&
        (request.isPr === true || repos.some(repo => readBefore(before, repo) === undefined) || (now - lastReposAt > PR_MS && (before ?? []).some(isAwaited))))
    const isSame = fingerprint === lastSignature && previous?.change === binding.change && previous.root === root
    if (isSame && request.isForced !== true && !isGitDue && !isPrDue && !isReposDue) {
      return
    }
    // Only git or the pull request is due: refresh those, and run no openspec CLI.
    const collected =
      isSame && request.isForced !== true && previous !== null && known !== null
        ? { snap: await refreshGit($, root, previous, known, isGitDue, isPrDue, now), hints: known }
        : await collectSnapshot($, root, binding.change, { runs: live.designRuns, previous, isGitDue, isPrDue, now })
    const repoPrs =
      repos.length === 0
        ? undefined
        : isReposDue
          ? await readRepoPrs($, repos, before, { isHostDue: isGitDue, isAll: request.isPr === true, isArchived, trusted: await trustedHosts($, root), now })
          : repos.flatMap(repo => {
              const read = readBefore(before, repo)

              return read === undefined ? [] : [{ ...repo, host: read.host, ...(read.pr === undefined ? {} : { pr: read.pr }) }]
            })
    if (isReposDue && repos.length > 0) {
      lastReposAt = now
    }
    const holder = repos.length === 0 ? undefined : await repositoryAt($, root)
    const repoName = repos.length === 0 ? undefined : (holder?.name ?? root.replace(/\\/g, '/').split('/').filter(Boolean).at(-1))
    const snap: Snapshot = { ...collected.snap, repoPrs, repoName, isRepoOnDefault: holder?.isDefault }
    // The fingerprint names the files of the hints; new hints may name other files.
    const isNewHints = JSON.stringify(collected.hints) !== JSON.stringify(known)
    lastSignature = isNewHints ? '' : fingerprint
    if (isGitDue) {
      lastGitAt = now
    }
    if (isPrDue) {
      lastPrAt = now
    }
    if (isNewHints) {
      await update($, hintsAtom, () => collected.hints)
    }
    await update($, snapshotAtom, () => snap)
    // The ledger tells the other sessions which branches have a pull request, from this snapshot.
    if (isReposDue && repos.length > 0) {
      isLedgerDirty ||= (await read($, reposAtom))[binding.change] !== undefined
    }
    await announce($, previous, snap)
  } finally {
    isRefreshing = false
    await showStatus($).catch(() => undefined)
    if (isQueued) {
      const again: RefreshRequest = { isForced: true, isGit: isQueuedGit, isPr: isQueuedPr }
      isQueued = false
      isQueuedGit = false
      isQueuedPr = false
      $.clock.after(50, () => void refresh($, again))
    }
  }
}

async function noteCommand($: Engine, name: string, args: string): Promise<void> {
  const hints = await currentHints($)
  if (!isTracked(name, hints)) {
    return
  }
  const now = await $.clock.now()
  const key = `${name} ${args}`
  if (key === lastCommandKey) {
    return
  }
  lastCommandKey = key
  $.clock.after(5000, () => {
    if (lastCommandKey === key) {
      lastCommandKey = ''
    }
  })
  await update($, liveAtom, live => ({ ...live, command: { name, args, at: now } }))
  if (phaseOfCommand(name, hints) === 'design') {
    const run = designFromArgs(args, hints.design?.skipArgs)
    if (run !== undefined) {
      await update($, liveAtom, live => ({
        ...live,
        designRuns: [...live.designRuns.filter(item => item.view !== run.view), { ...run, at: now }],
      }))
    }
  } else if (name === 'opsx:explore') {
    // Explore takes a topic. Its argument binds only when it names an active change, which
    // explore then reads for context, as explore.md resolves it with `openspec status`.
    const named = changeFromArgs(args)
    if (named !== undefined && (await activeChanges($, await planningDir($))).includes(named)) {
      // Explore only reads the change: the session does not take it up.
      await bind($, named, 'command', false)
    }
    const { change } = await read($, bindingAtom)
    const run = { topic: args.trim(), at: now, change }
    await update($, liveAtom, live => ({ ...live, exploreRuns: [...(live.exploreRuns ?? []), run].slice(-20) }))
  } else {
    const change = changeFromArgs(args)
    if (change !== undefined) {
      await bind($, change, 'command')
    }
  }
  // The command is for the change the session is bound to now, also when it named none. One
  // that carries that change on takes it up; propose, new, and the design command may start
  // other work, and explore only reads.
  const { change: bound } = await read($, bindingAtom)
  if (bound !== undefined && CARRYING_ON.includes(name)) {
    await takeUp($, bound)
  }
  await update($, liveAtom, live => (live.command?.at === now ? { ...live, command: { ...live.command, change: bound } } : live))
  await openPane($)
  $.clock.after(100, () => void refresh($, { isForced: true, isGit: true }))
  // A workflow command is a moment to ask OpenSpec again where the root is: a store may have
  // been set up since. It runs behind the refresh, which keeps the root it knows.
  void checkRoot($)
}

async function startSession($: Engine, dir: string): Promise<void> {
  await $.command.register({
    name: COMMAND,
    description: 'Show the OpenSpec stage of this session’s change in a pane',
    argumentHint: '[change | auto | close]',
    // It changes only the board's own state, so it need not wait for a turn to end.
    immediate: true,
  })
  if (isReportTool) {
    await $.tool.register({
      name: TOOL,
      description:
        'Report OpenSpec task progress to the opsx-board status pane. Call it with state "start" before a task of an OpenSpec change and "done" after it. It only updates a display. It returns "ok", or an error when the change, group or task cannot be right.',
      inputSchema: {
        type: 'object',
        properties: {
          change: { type: 'string', description: 'The OpenSpec change name' },
          group: { type: 'string', description: 'The task group number, such as "2"' },
          task: { type: 'string', description: 'The task id, such as "2.3"' },
          state: { type: 'string', enum: ['start', 'done', 'blocked'] },
          note: { type: 'string', description: 'A short note, for a blocked task' },
        },
        required: ['group', 'state'],
      },
      isDeferred: false,
    })
  }
  cwd = dir
  // A new session finds its OpenSpec root and its project, and looks for old ledgers, afresh.
  openspecRootOf = undefined
  rootGeneration += 1
  workRoots.clear()
  workFolders.length = 0
  ledger = undefined
  claimedChanges.clear()
  changeNames = undefined
  progressCache.clear()
  repoCache.clear()
  commonDirs.clear()
  closedReads.length = 0
  lastReposAt = 0
  lastLiveKey = ''
  lastLiveAt = 0
  liveWritten = undefined
  liveWhere = undefined
  $.clock.every(TICK_MS, () => void tick($))
  $.clock.every(GIT_MS, () => void refreshOthers($))
  $.clock.after(200, () => {
    void refresh($, { isForced: true, isGit: true })
    void refreshOthers($)
  })
}

// On the main screen, Claude Code seats every pane inline and takes no mouse click: the ✕ of
// the frame does not answer, so the answer of `/opsx-board` says how to close the pane.
const MAIN_SCREEN_NOTE =
  'It sits inline above the prompt: on the main screen a pane does not dock, and its ✕ takes no click. Close it with /opsx-board close, or with ctrl+x tab, then ctrl+x x.'

/** `a`, `a or b`, `a, b, or c`. */
const orList = (names: readonly string[]): string =>
  names.length <= 2 ? names.join(' or ') : `${names.slice(0, -1).join(', ')}, or ${names.at(-1)}`

/**
 * Why `/opsx-board <name>` pins nothing: no such change, active or archived, in the OpenSpec
 * root, also once OpenSpec resolved the root again, and none where the session worked on it.
 * The answer names the changes the name may mean, else the active ones. The change the pane
 * shows always pins, also when it sits in a worktree the session left.
 */
async function missingChange($: Engine, name: string): Promise<string | undefined> {
  const holds = async (folder: string | undefined) => folder !== undefined && (await hasChange($, folder, name))
  if ((await read($, snapshotAtom))?.change === name || (await holds(await planningDir($))) || (await holds(workRoots.get(name)))) {
    return undefined
  }
  // A store may have been set up since the root was resolved.
  await checkRoot($)
  const dir = await planningDir($)
  if (await holds(dir)) {
    return undefined
  }
  // Read afresh: the typeahead's names may be older than a change just created.
  changeNames = undefined
  const { active, archived } = await namesOf($, dir)
  const close = closestNames([...active, ...archived.map(item => item.name)], name, MAX_SUGGESTIONS)
  if (close.length > 0) {
    return `No change "${name}" here. Did you mean ${orList(close)}?`
  }
  const listed = active.slice(0, 5)
  const more = active.length > listed.length ? ` (+${active.length - listed.length} more)` : ''

  return `No change "${name}" here, active or archived.${listed.length === 0 ? '' : ` Active: ${listed.join(', ')}${more}.`}`
}

async function runBoardCommand($: Engine, arg: string, isFullscreen: boolean): Promise<string> {
  // The command shows the board itself, also when the pane last showed a document.
  await update($, readerAtom, () => null)
  if (arg === 'close') {
    await $.ui.close({ id: PANE })

    return 'OpenSpec pane closed.'
  }
  if (arg === 'auto') {
    await update($, bindingAtom, b => ({ ...b, source: undefined, change: undefined }))
  } else if (arg !== '') {
    if (!isChangeName(arg)) {
      return `"${arg}" is not a change name. A change name is kebab-case, such as add-csv-export.`
    }
    const missing = await missingChange($, arg)
    if (missing !== undefined) {
      return missing
    }
    await bind($, arg, 'pinned')
  }
  await update($, bindingAtom, b => ({ ...b, dismissedFor: undefined }))
  const opened = await $.ui.open({ id: PANE, title: TITLE })
  $.clock.after(50, () => void refresh($, { isForced: true, isGit: true, isPr: true }))
  void checkRoot($)
  const binding = await read($, bindingAtom)

  if (!opened.isPlaced) {
    return `OpenSpec pane waits: ${opened.reason}`
  }
  const open = `OpenSpec pane open${binding.change === undefined ? '' : ` for ${binding.change}`}.`

  return isFullscreen ? open : `${open} ${MAIN_SCREEN_NOTE}`
}

async function noteSpawn($: Engine, agentId: string, input: { subagentType: string; description: string; prompt: string; background: boolean }, phase: Phase): Promise<void> {
  const [binding, snap] = await Promise.all([read($, bindingAtom), read($, snapshotAtom)])
  const now = await $.clock.now()
  const change = binding.change
  const groups = snap !== null && snap.change === change ? snap.groups : []
  const group = inferGroup(`${input.description}\n${input.prompt}`, groups)
  await update($, agentsAtom, list => {
    if (list.some(agent => agent.id === agentId)) {
      return list.map(agent => (agent.id === agentId ? { ...agent, status: 'running' as const, endedAt: undefined } : agent))
    }
    const run: AgentRun = {
      id: agentId,
      type: input.subagentType,
      description: input.description,
      phase,
      change,
      group,
      status: 'running',
      startedAt: now,
      usage: zeroUsage(),
      isBackground: input.background,
    }

    return [...list, run].slice(-300)
  })
  isLedgerDirty = true
  await showStatus($)
}

type TurnEnd = {
  turnId: string
  agentId?: string
  usage?: Parameters<typeof fromModelUsage>[0]
  durationMs: number
  reason: string
  answer: string
}

// Usage seen per turn through turn.step, so turn.complete adds only what the steps missed.
const stepUsage = new Map<string, Usage>()

/** The agent run for an id, created from `$.agent.list()` when its spawn was not heard. */
async function knownAgent($: Engine, agentId: string, durationMs: number): Promise<AgentRun> {
  const agents = await read($, agentsAtom)
  const known = agents.find(agent => agent.id === agentId)
  if (known !== undefined) {
    return known
  }
  const now = await $.clock.now()
  const listed = (await $.agent.list().catch(() => [])).find(agent => agent.id === agentId)
  const binding = await read($, bindingAtom)
  const added: AgentRun = {
    id: agentId,
    type: listed?.type ?? 'agent',
    description: listed?.description ?? '',
    phase: await currentPhase($),
    change: binding.change,
    status: 'running',
    startedAt: now - durationMs,
    usage: zeroUsage(),
    isBackground: true,
  }
  await update($, agentsAtom, list => (list.some(agent => agent.id === agentId) ? list : [...list, added].slice(-300)))

  return added
}

async function addMainUsage($: Engine, usage: Usage): Promise<void> {
  if (tokensOf(usage) === 0) {
    return
  }
  const [binding, phase] = await Promise.all([read($, bindingAtom), currentPhase($)])
  const key = binding.change ?? PRE_CHANGE
  await update($, mainAtom, main => {
    const byPhase = { ...(main[key] ?? {}) }
    byPhase[phase] = addUsage(byPhase[phase] ?? zeroUsage(), usage)

    return { ...main, [key]: byPhase }
  })
  isLedgerDirty = true
}

/** One model request ended: its tokens count at once, so a running agent's total grows live. */
async function noteStep($: Engine, turnId: string, agentId: string | undefined, usage: Usage): Promise<void> {
  stepUsage.set(turnId, addUsage(stepUsage.get(turnId) ?? zeroUsage(), usage))
  if (agentId === undefined) {
    await addMainUsage($, usage)
    return
  }
  await knownAgent($, agentId, 0)
  await update($, agentsAtom, list =>
    list.map(agent => (agent.id === agentId ? { ...agent, usage: addUsage(agent.usage, usage) } : agent)),
  )
  isLedgerDirty = true
}

/** What a turn's own usage holds beyond the steps heard for it. */
function unseenUsage(turn: TurnEnd): Usage {
  const total = fromModelUsage(turn.usage)
  const seen = stepUsage.get(turn.turnId)
  stepUsage.delete(turn.turnId)

  return seen === undefined ? total : usageBeyond(total, seen)
}

async function noteAgentEnd($: Engine, agentId: string, turn: TurnEnd): Promise<void> {
  const extra = unseenUsage(turn)
  const now = await $.clock.now()
  const known = await knownAgent($, agentId, turn.durationMs)
  await update($, agentsAtom, list =>
    list.map(agent =>
      agent.id === agentId
        ? {
            ...agent,
            usage: addUsage(agent.usage, extra),
            durationMs: (agent.durationMs ?? 0) + turn.durationMs,
            status: turn.reason === 'error' ? ('failed' as const) : ('done' as const),
            endedAt: now,
          }
        : agent,
    ),
  )
  const settled = (await read($, agentsAtom)).find(agent => agent.id === agentId) ?? known
  const hints = await currentHints($)
  if (hints.reviewAgent !== undefined && known.type === hints.reviewAgent) {
    const counts = countFindings(turn.answer, hints.findings)
    await update($, liveAtom, live => ({ ...live, reviewCounts: counts, reviewAt: now, reviewReport: turn.answer }))
    notify($, `${known.type}: ${hints.findings === undefined ? 'report received' : findingsNote(counts)}`)
  } else if (known.group !== undefined && known.phase === 'apply') {
    notify(
      $,
      `Group ${known.group} agent finished · ${formatTokens(agentTokens(settled))} tokens · ${formatDuration(settled.durationMs ?? turn.durationMs)}`,
    )
  }
  isLedgerDirty = true
  await showStatus($)
}

async function noteMainTurn($: Engine, turn: TurnEnd): Promise<void> {
  await addMainUsage($, unseenUsage(turn))
  const now = await $.clock.now()
  // The turn that ran the last workflow command is over, and with it that command's run.
  await update($, liveAtom, current => ({
    ...current,
    turnEndedAt: now,
    command: current.command === undefined || current.command.endedAt !== undefined ? current.command : { ...current.command, endedAt: now },
  }))
  if (turn.reason !== 'answer') {
    // An interrupt, an error, or a refusal stops an apply run, until the next main turn.
    await update($, liveAtom, current => ({ ...current, stoppedAt: now }))
  }
  const live = await read($, liveAtom)
  if (live.command?.name === 'opsx:verify' && now - live.command.at < RECENT_MS) {
    const verdict = parseVerifyVerdict(turn.answer)
    if (verdict !== undefined) {
      await update($, liveAtom, current => ({ ...current, verifyVerdict: verdict, verifyReport: turn.answer }))
    }
  }
  await showStatus($)
}

type AgentResult = {
  status?: string
  agentId?: string
  totalTokens?: number
  totalToolUseCount?: number
  totalDurationMs?: number
}

async function noteAgentResult($: Engine, result: AgentResult, isError: boolean): Promise<void> {
  const agentId = result.agentId
  if (result.status !== 'completed' || agentId === undefined) {
    return
  }
  await update($, agentsAtom, list =>
    list.map(agent =>
      agent.id === agentId
        ? {
            ...agent,
            totalTokens: result.totalTokens,
            toolUses: result.totalToolUseCount,
            durationMs: result.totalDurationMs ?? agent.durationMs,
            status: isError ? ('failed' as const) : ('done' as const),
          }
        : agent,
    ),
  )
  isLedgerDirty = true
}

/**
 * Binds the change that the session's own tool call created or wrote, when it is an active
 * change: of the OpenSpec root, or of the folder `dir` that a written file lies in. A created
 * change replaces any binding but a pin. A written file binds only a session that has no change
 * yet: a fix in another change moves no binding.
 */
async function bindOwnChange($: Engine, names: readonly string[], source: 'created' | 'written', dir?: string): Promise<boolean> {
  const binding = await read($, bindingAtom)
  // A file of the bound change that the session writes: it works on the change.
  if (binding.change !== undefined && names.includes(binding.change)) {
    await takeUp($, binding.change)
  }
  if (names.length === 0 || binding.source === 'pinned' || (source === 'written' && binding.change !== undefined)) {
    return false
  }
  const active = await activeChanges($, dir ?? (await planningDir($)))
  const name = [...names].reverse().find(item => active.includes(item))
  if (name === undefined || name === binding.change) {
    return false
  }

  return bind($, name, source)
}

type ToolUse = { tool: string; command?: string; file_path?: string; notebook_path?: string; agentId?: string }

async function noteToolUse($: Engine, input: ToolUse, isError: boolean): Promise<void> {
  if (input.tool === 'Bash' || input.tool === 'PowerShell') {
    const command = input.command ?? ''
    if (/\bopenspec\s+validate\b.*--strict/.test(command)) {
      const at = await $.clock.now()
      await update($, liveAtom, live => ({ ...live, isValidateOk: !isError, validateAt: at }))
    }
    // A store set up, registered, or chosen as the default may move the OpenSpec root.
    if (/\bopenspec\s+(store|config|init)\b/.test(command)) {
      void checkRoot($)
    }
    // A git command may switch a branch: the next refresh reads the repositories again.
    if (/\bgit\b/.test(command)) {
      repoCache.clear()
    }
    // Bound before the refresh, which reads the binding first.
    const isBound = await bindOwnChange($, createdChanges(command), 'created')
    if (isBound || /\b(openspec|git|gh|glab|mv|rm)\b/.test(command)) {
      void refresh($, { isForced: isBound, isGit: isBound || /\bgit\b/.test(command), isPr: /\bgit\s+push\b|\bgh\s+pr\b|\bglab\s+mr\b/.test(command) })
    }
    return
  }
  const path = (input.file_path ?? input.notebook_path ?? '').replace(/\\/g, '/')
  // A file the session or a subagent wrote: its repository may be one of the change's.
  const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) || '/' : ''
  if (!isError && folder !== '') {
    void noteWorkRepo($, folder).then(
      isNew => {
        if (isNew) {
          void refresh($, {})
        }
      },
      () => undefined,
    )
  }
  const written = isError ? undefined : changeFolderOfPath(path)
  if (written !== undefined) {
    // Where the session works on a change is where its own loop writes, in a folder the board
    // reads. A file of another folder of the session's repository, such as a subagent's
    // worktree, binds only a change of the OpenSpec root. The refresh below finds the bound
    // change in a new folder.
    const isMain = input.agentId === undefined
    if (isMain) {
      await noteWorkRoot($, written)
    }
    const { kind, path: folder } = await folderOf($, written.root)
    const dir = kind === 'other' ? undefined : isMain && kind !== 'own' ? folder : await planningDir($)
    if (dir !== undefined && (await bindOwnChange($, [written.change], 'written', dir))) {
      void refresh($, { isForced: true, isGit: true })
      return
    }
  }
  if (/(^|\/)openspec\/config\.ya?ml$/.test(path)) {
    void checkRoot($)
  }
  const hints = await read($, hintsAtom)
  // The files of the hints: the work-item files, and the design folders up to their id.
  const watched = [
    'openspec/',
    ...planFiles(hints?.plan),
    ...(hints?.design === undefined ? [] : [hints.design.dir.replace(/\{id\}.*$/, '')]),
  ]
  if (watched.some(part => part !== '' && path.includes(part))) {
    $.clock.after(300, () => void refresh($, {}))
  }
}

/**
 * A file the session read: one of a change tells the folder where the session works on that
 * change, such as a worktree of the planning repository. The board reads the bound change there:
 * a refresh finds it in its new folder.
 */
async function noteRead($: Engine, path: string | undefined, agentId: string | undefined): Promise<void> {
  // The session's own loop: a subagent may read in a worktree of its own.
  const found = path === undefined || agentId !== undefined ? undefined : changeFolderOfPath(path)
  if (found !== undefined && (await noteWorkRoot($, found)) && (await read($, bindingAtom)).change === found.change) {
    $.clock.after(100, () => void refresh($, {}))
  }
}

type ProgressInput = { agentId?: string; change?: unknown; group?: unknown; task?: unknown; state?: unknown; note?: unknown }

// The fields of a report as the board reads them: an empty value as none, and a group as `2` also
// when written `G2`, `Group 2` or `2.`.
const textOf = (value: unknown): string | undefined => {
  const text = value === undefined || value === null ? '' : String(value).trim()

  return text === '' ? undefined : text
}
const groupOf = (input: ProgressInput): string =>
  (textOf(input.group) ?? '')
    .replace(/^(?:group\s*|g)/i, '')
    .replace(/\.$/, '')

// How many group numbers or task ids a refusal lists.
const LISTED = 20
const listOf = (ids: readonly string[]): string => (ids.length > LISTED ? `${ids.slice(0, LISTED).join(', ')}, …` : ids.join(', '))
const GO_ON = 'If you cannot correct it, go on with your task: the report only feeds a display.'

/**
 * A progress report as the board takes it, with the change it is about, or why the board
 * refuses it. It refuses a change that does not exist, and, for the change the session shows, a
 * task group it does not have or a task of another group. A report of another change, such as
 * one an agent still applies while the pane shows another, counts for that change.
 *
 * The check refuses only what cannot be right. The snapshot may be older than a task the agent
 * just added, so the task files decide a miss. A task list without numbered groups, or with ids
 * the parse made up, cannot refute a group or a task. A task id of its own group, such as 2.9 of
 * group 2, may be one that the agent added in a worktree of its own, which the board does not read.
 */
async function checkReport($: Engine, input: ProgressInput): Promise<{ refusal: string } | { change: string | undefined }> {
  const [binding, snap] = await Promise.all([read($, bindingAtom), read($, snapshotAtom)])
  const shown = binding.change
  const named = textOf(input.change)
  if (named !== undefined && named !== shown) {
    if (!isChangeName(named)) {
      return { refusal: `"${named}" is not a change name. Nothing was recorded. ${GO_ON}` }
    }
    const missing = await missingChange($, named)

    return missing === undefined ? { change: named } : { refusal: `${missing} Nothing was recorded. ${GO_ON}` }
  }
  if (shown === undefined || snap === null || snap.change !== shown) {
    return { change: shown }
  }
  const group = groupOf(input)
  const task = textOf(input.task)
  const fits = (groups: readonly TaskGroup[]): boolean => {
    const found = groups.find(item => item.num === group)

    return (
      groups.some(item => item.num === '-') ||
      (found !== undefined && (task === undefined || task.startsWith(`${group}.`) || found.tasks.some(each => each.id === task || each.isIdInferred === true)))
    )
  }
  if (fits(snap.groups)) {
    return { change: shown }
  }
  const groups = await readTaskGroups($, snap).catch(() => [])
  if (groups.length === 0 || fits(groups)) {
    return { change: shown }
  }
  const found = groups.find(item => item.num === group)

  return {
    refusal:
      found === undefined
        ? `Change "${shown}" has no task group "${group}". Its groups: ${listOf(groups.map(item => item.num))}. Nothing was recorded. Give the group number alone, such as "2" for the heading "## 2. …". ${GO_ON}`
        : `Task "${task}" is not in task group "${group}" of change "${shown}". Its tasks: ${listOf(found.tasks.map(each => each.id))}. Nothing was recorded. ${GO_ON}`,
  }
}

async function noteProgress($: Engine, input: ProgressInput, change: string | undefined): Promise<void> {
  const now = await $.clock.now()
  const group = groupOf(input)
  const task = textOf(input.task)
  const state = textOf(input.state) ?? 'start'
  const note = textOf(input.note)
  // The report belongs to its change: another change the session shows does not show it.
  await update($, reportsAtom, list => [...list, { agentId: input.agentId, change, group, task, state, note, at: now }].slice(-500))
  const agentId = input.agentId
  if (agentId !== undefined) {
    await update($, agentsAtom, list => list.map(agent => (agent.id === agentId ? { ...agent, group, task } : agent)))
  }
  await showStatus($)
}

async function noteClose($: Engine): Promise<void> {
  await update($, bindingAtom, b => ({ ...b, dismissedFor: b.change ?? PRE_CHANGE }))
  // The pane opens on the board again.
  await update($, readerAtom, () => null)
}

async function noteFigures($: Engine, contextPercent: number | undefined, costUsd: number | undefined): Promise<void> {
  await update($, figuresAtom, () => ({ contextPercent, costUsd }))
}

// From this width, a fullscreen terminal docks a pane beside the transcript.
const DOCK_COLUMNS = 110
// The terminal width of the last re-seat, so a pane the engine keeps inline at a width is not
// closed and opened again at every draw.
let reseatedAt = 0

/**
 * The engine seats a pane when it opens it: inline above the prompt in a narrow terminal,
 * docked beside the transcript in a fullscreen one from 110 columns. A pane seated inline stays
 * inline when the terminal widens. A width change draws the pane again, so the board seats it
 * again then: it closes and opens its pane, which docks. Only the person opens a pane in a
 * narrow terminal, so the engine places the reopened pane from 110 columns.
 */
function reseat($: Engine, e: RenderInput<'Pane'>): void {
  const columns = e.viewport?.columns ?? 0
  if (e.props.placement !== 'inline' || e.viewport?.isFullscreen !== true || columns < DOCK_COLUMNS) {
    reseatedAt = 0

    return
  }
  if (columns === reseatedAt) {
    return
  }
  reseatedAt = columns
  $.clock.after(50, async () => {
    await $.ui.close({ id: PANE })
    await $.ui.open({ id: PANE, title: TITLE })
  })
}

/**
 * Where the board reads OpenSpec, when that is not the session's folder: a store of planning,
 * the repository above a subfolder, or the worktree where the session works on the change.
 */
const openspecPlace = (folder: string | undefined, root: OpenSpecRoot | null, here: string): string | undefined => {
  if (folder === undefined || folder === '' || samePath(folder, here)) {
    return undefined
  }
  const store = root?.storeId !== undefined && samePath(folder, root.path) ? `store ${root.storeId} · ` : ''

  return `openspec: ${store}${folder}`
}

async function drawPane($: Engine, e: RenderInput<'Pane'>) {
  reseat($, e)
  const doc = await read($, readerAtom)
  if (doc !== null) {
    return drawReader($, e, doc)
  }
  const [binding, snap, live, agents, main, reports, others, figures, folded, expanded, hints, root] = await Promise.all([
    read($, bindingAtom),
    read($, snapshotAtom),
    read($, liveAtom),
    read($, agentsAtom),
    read($, mainAtom),
    read($, reportsAtom),
    read($, othersAtom),
    read($, figuresAtom),
    read($, foldedAtom),
    read($, expandedAtom),
    read($, hintsAtom),
    read($, rootAtom),
  ])
  const now = await $.clock.now()
  const openspecAt = openspecPlace(snap !== null && snap.change === binding.change ? snap.root : root?.path, root, await sessionCwd($))

  return renderPane(
    $,
    e,
    { binding, snap, live, agents, main, reports, others, figures, folded, expanded, hints, now, openspecAt, rootProblem: root?.problem },
    {
      setFolded: async (key, isFolded) => {
        await update($, foldedAtom, map => ({ ...map, [key]: isFolded }))
      },
      setExpanded: async (num, isExpanded) => {
        await update($, expandedAtom, map => ({ ...map, [num]: isExpanded }))
      },
      pick: async change => {
        await bind($, change, 'pick')
        $.clock.after(20, () => void refresh($, { isForced: true, isGit: true }))
      },
      search: async query => {
        await update($, bindingAtom, b => ({ ...b, query }))
      },
      read: doc => showDoc($, doc),
      readPlanning: item => showPlanning($, item),
      openExternal: (target, what) => openOutside($, target, what),
    },
  )
}

/**
 * Shows a document in the reader view of the board pane, from its top. The reader is no
 * second pane. The engine shows a newly opened pane only while no pane holds the keys, and it
 * grants `focus` only to an empty prompt, so a reader tab behind the board could not be raised.
 * A pane opened after a press handler returned also counts as unasked, and it waits undrawn
 * below 144 columns.
 */
async function showDoc($: Engine, doc: ReaderDoc): Promise<void> {
  await update($, readerAtom, () => doc)
  await $.ui.scroll({ in: PANE, to: 'start' }).catch(() => undefined)
}

const ROW_TRIES = 4
const ROW_RETRY_MS = 100

/**
 * Scrolls the board to a row. A scroll to a key that the redraw has not drawn yet is refused,
 * so it tries again a few times, then gives up and leaves the board at its top.
 */
function scrollToRow($: Engine, key: string, tries: number): void {
  void $.ui.scroll({ in: PANE, to: { key }, block: 'center' }).then(
    moved => {
      if (moved.deny !== undefined && tries > 1) {
        $.clock.after(ROW_RETRY_MS, () => scrollToRow($, key, tries - 1))
      }
    },
    () => undefined,
  )
}

/** Back from the reader to the board, at the row that opened the document. */
async function showBoard($: Engine, from: string | undefined): Promise<void> {
  await update($, readerAtom, () => null)
  await $.ui.scroll({ in: PANE, to: 'start' }).catch(() => undefined)
  if (from !== undefined) {
    scrollToRow($, from, ROW_TRIES)
  }
}

/**
 * The branch, the commits, and the pull request of a snapshot whose files did not change, and
 * the work items of the providers that read git: the branch and the pull request may name
 * others. A provider keeps its own cache, so a GitHub issue asks `gh` again only when stale.
 */
async function refreshGit(
  $: Engine,
  dir: string,
  previous: Snapshot,
  hints: BoardHints,
  isGitDue: boolean,
  isPrDue: boolean,
  now: number,
): Promise<Snapshot> {
  const git = await collectGit($, dir, previous.change, previous, { isGitDue, isPrDue, hints, archivedAs: previous.archivedAs, now })
  const plan = await refreshPlan($, previous, hints.plan, { cwd: dir, branch: git.branch, pr: git.pr, now })

  return { ...previous, ...git, ...plan, refreshedAt: now }
}

/** A work item as its provider shows it: a text in the reader, or its page in the browser. */
async function showPlanning($: Engine, item: PlanningItem): Promise<void> {
  const snap = await read($, snapshotAtom)
  // The files of the folder that holds the change.
  const dir = snap?.root || (await planningDir($))
  const hints = await currentHints($)
  const opened = await openItem($, item, hints.plan, { cwd: dir, branch: snap?.branch, pr: snap?.pr, now: await $.clock.now() })
  if ('url' in opened) {
    await openOutside($, opened.url, opened.what)
    return
  }
  await showDoc($, { ...opened.doc, from: `plan:${item.id}` })
}

async function openOutside($: Engine, target: string, what: string): Promise<void> {
  const isOpened = await openExternal($, target)
  $.ui.toast(isOpened ? `Opened ${what}` : `Could not open ${what}: ${target}`)
}

/** The reader view reads its file at each draw, and redraws on each board refresh, so it stays current. */
async function drawReader($: Engine, e: RenderInput<'Pane'>, doc: ReaderDoc) {
  await read($, snapshotAtom)
  const text = doc.path === undefined ? doc.text : await readFile($, doc.path)

  return renderReader($, e, doc, text, {
    back: () => showBoard($, doc.from),
    openExternal: (target, what) => openOutside($, target, what),
  })
}

/** The note for a subagent: only during an apply run (see `isApplyRun`) of a change with open tasks. */
async function reportNoteFor($: Engine, subagentType: string, isPlain: boolean): Promise<string | undefined> {
  if (!isReportTool || !isPlain) {
    return undefined
  }
  const hints = await currentHints($)
  const skipped = [...NO_REPORT, ...hints.skipReportAgents, hints.reviewAgent, hints.plan?.agent]
  if (skipped.includes(subagentType)) {
    return undefined
  }
  const [binding, live, snap] = await Promise.all([read($, bindingAtom), read($, liveAtom), read($, snapshotAtom)])
  const change = binding.change
  if (change === undefined || snap === null || snap.change !== change || !isApplyRun(live, snap)) {
    return undefined
  }
  const isApplyDone = snap.groups.length > 0 && snap.groups.every(group => countDone(group) === group.tasks.length)

  return isApplyDone ? undefined : subagentNote(change)
}

async function applyNoteFor($: Engine): Promise<string | undefined> {
  const binding = await read($, bindingAtom)

  return isReportTool && binding.change !== undefined ? applyNote(binding.change) : undefined
}

export const register: Register = (on, options) => {
  isReportTool = options['reportTool'] !== false

  on('session.start', async ($, e, next) => {
    await startSession($, e.cwd)

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    // The ledger that says the session works says once more that it does not.
    isLedgerDirty ||= liveWritten !== undefined
    await flushLedger($, true, true).catch(() => undefined)

    return next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => ({ text: await runBoardCommand($, e.args.trim(), e.presentation.isFullscreen) }))

  // The progress note for the main agent rides on `/opsx:apply` as hidden context, typed or
  // run through the Skill tool. A managed plugin can skip `skill.prompt` hooks, so none is used.
  on('command.run', async ($, e, next) => {
    await noteCommand($, e.command, e.args)
    const ran = await next(e)
    const note = e.command === 'opsx:apply' ? await applyNoteFor($) : undefined

    return note === undefined ? ran : { ...ran, context: [...(ran.context ?? []), note] }
  })

  // The change names join the typeahead's rows, after those of the engine and other plugins.
  on('prompt.autocomplete', async ($, e, next) => {
    const ran = await next(e)
    // A read that fails costs the board's rows, never the typeahead.
    const mine = await completions($, e.text, e.start, e.token).catch(() => [])

    return mine.length === 0 ? ran : { suggestions: [...ran.suggestions, ...mine] }
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.command !== undefined) {
      await noteCommand($, e.command.name, e.command.args)
    }

    return next(e)
  })

  on('tool.call', { tool: 'Skill' }, async ($, e, next) => {
    const input = e as unknown as { skill?: string; args?: string }
    if (typeof input.skill === 'string') {
      await noteCommand($, input.skill, input.args ?? '')
    }
    const ran = await next(e)
    const note = input.skill === 'opsx:apply' && ran.deny === undefined ? await applyNoteFor($) : undefined

    return note === undefined || ran.deny !== undefined ? ran : { ...ran, context: [...(ran.context ?? []), note] }
  })

  on('agent.spawn', async ($, e, next) => {
    const phase = await currentPhase($)
    const isPlain = e.resume === undefined && e.workflow === undefined && !e.fork
    const note = await reportNoteFor($, e.subagentType, isPlain)
    const started = await next(note === undefined ? e : { ...e, prompt: e.prompt + note })
    if (started.agentId !== undefined) {
      await noteSpawn($, started.agentId, e, phase)
    }

    return started
  })

  // Each model request, the main loop's or a subagent's: its tokens count when it ends.
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    if (result.usage !== null) {
      await noteStep($, e.turnId, e.agentId, fromModelUsage(result.usage))
    }

    return result
  })

  // A main turn runs until it completes: during an apply run, Next waits for it. A main turn
  // after an interrupt goes on with the apply run: the person's next prompt, or a background
  // agent's notification, resumes it.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      const now = await $.clock.now()
      await update($, liveAtom, live => ({ ...live, stoppedAt: undefined, turnAt: now }))
    } else {
      // An agent that ended a turn works again, such as a teammate that a message wakes: its
      // reports count again.
      const agentId = e.agentId
      if ((await read($, agentsAtom)).some(agent => agent.id === agentId && !isRunning(agent))) {
        await update($, agentsAtom, list => list.map(agent => (agent.id === agentId ? { ...agent, status: 'running' as const, endedAt: undefined } : agent)))
        isLedgerDirty = true
        await showStatus($)
      }
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      await noteMainTurn($, e)
    } else {
      await noteAgentEnd($, e.agentId, e)
    }

    return next(e)
  })

  // Its own registration: a hook that waits on an Agent call may not hear that agent's tools.
  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    const ran = await next(e)
    await noteAgentResult($, (ran.result ?? {}) as AgentResult, ran.isError === true)

    return ran
  })

  // A read of a change's file tells where the session works on it.
  on('tool.call', { tool: 'Read' }, async ($, e, next) => {
    const ran = await next(e)
    // A call refused, at the permission dialog or by a hook, read nothing.
    if (ran.deny === undefined && ran.isError !== true) {
      await noteRead($, (e as unknown as { file_path?: string }).file_path, e.agentId)
    }

    return ran
  })

  on('tool.call', { tool: EDIT_TOOLS }, async ($, e, next) => {
    const ran = await next(e)
    // A call refused, at the permission dialog or by a hook, changed nothing.
    if (ran.deny === undefined) {
      await noteToolUse($, e as unknown as ToolUse, ran.isError === true)
    }

    return ran
  })

  on('tool.call', { tool: TOOL_NAME }, async ($, e) => {
    const input = e as unknown as ProgressInput
    // A report that cannot be right comes back as an error, so the agent can correct it. A check
    // that fails takes the report, for the change the session shows.
    const checked = await checkReport($, input).catch(async () => ({ change: (await read($, bindingAtom)).change }))
    if ('refusal' in checked) {
      return { deny: `[opsx-board] ${checked.refusal}` }
    }
    await noteProgress($, input, checked.change)

    return { result: 'ok' }
  })

  on('session.measure', async ($, e, next) => {
    await noteFigures($, e.context.percent, e.cost?.usd)

    return next(e)
  })

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && e.origin.kind === 'person') {
      await noteClose($)
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => drawPane($, e))
}
