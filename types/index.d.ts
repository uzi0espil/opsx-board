export type Usage = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export type Phase =
  | 'plan'
  | 'explore'
  | 'design'
  | 'propose'
  | 'apply'
  | 'review'
  | 'verify'
  | 'archive'
  | 'other'

/**
 * One task of a task list. `isIdInferred`: the line gives no id the board can read, such as
 * `2.3:`, so the id is the group number and the task's place in it, and may not be the author's.
 */
export type Task = { id: string; text: string; mark: string; line: number; isIdInferred?: true }

export type TaskGroup = { num: string; title: string; tasks: Task[] }

/**
 * One artifact of the change's schema. `level` is the length of its longest `requires` chain,
 * so artifacts of one level can be written side by side. `missing` names the required
 * artifacts that are not done yet.
 */
export type ArtifactRow = { id: string; status: string; outputPath?: string; requires?: string[]; level?: number; missing?: string[] }

/** The verdict that a review artifact states, read with the verdict hints of board.yaml. */
export type Verdict = { artifact: string; value: string; level: 'ok' | 'warn' | 'block'; note?: string; next?: string }

/** A GitHub issue reference: `repo` is `owner/name`, absent for the repository of the working directory. */
export type IssueRef = { repo?: string; number: number }

/** Where the board found a work item: the proposal section, the branch name, or the pull request that closes it. */
export type ItemVia = 'proposal' | 'branch' | 'pr'

/**
 * A work item of the Plan stage, as its provider found it. `mark` is its state as a checkbox
 * mark, absent when the provider cannot tell. The other fields belong to one provider each.
 */
export type PlanningItem = {
  id: string
  title: string
  /** The provider that found the item. Optional: an item written before this field existed survives a hot reload. */
  provider?: WorkItemRef['provider']
  via?: ItemVia
  mark?: string
  /** The `file` provider: the file that holds the item, relative to the repository root. */
  file?: string
  /** The `github` provider: the issue, and what `gh` gave. */
  issue?: IssueRef & { url?: string; state?: string }
  /** The `clickup` provider: the task's page. */
  task?: { url: string }
  /** The `jira` provider: the issue's page, once the board knows the site. */
  jira?: { url?: string }
  /** A word on the item's state, shown after its title, such as a ClickUp or a Jira status. */
  note?: string
  /** The board reads no state for the item: it shows as a link, and a click opens its page. */
  isLink?: boolean
}

/** A `file` ref: an ID pattern, the file that holds the items, and the file they move to once resolved. */
export type FileRef = { provider: 'file'; pattern: string; file: string; history?: string }

/**
 * A `github` ref: the GitHub issues of a change, which `gh` reads: those the proposal section
 * names, the one the branch name names, and those the pull request closes.
 */
export type GithubRef = {
  provider: 'github'
  /** `owner/name`: the repository of a bare `#N`. Else the one `gh` resolves from the working directory. */
  repo?: string
  /** A pattern whose first group is an issue number in the branch name. */
  branch?: string
  /** Whether the issues that the pull request closes count. */
  isPrClosing: boolean
}

/**
 * A `clickup` ref: the ClickUp tasks of a change, which the task links of the proposal section
 * name, and the one the branch name names. The `clickup` CLI, when it is installed, gives each
 * task's name and status.
 */
export type ClickupRef = {
  provider: 'clickup'
  /** A pattern whose first group is a task id in the branch name. */
  branch?: string
}

/**
 * A `jira` ref: the Jira issues of a change, whose keys the proposal section and the branch name
 * hold. The Atlassian MCP server of the session, when it is connected and allowed, gives each
 * issue's summary and status.
 */
export type JiraRef = {
  provider: 'jira'
  /** The keys of the Jira projects whose issues count, such as `SHOP`. */
  projects: string[]
  /** The host of the Jira site, such as `example.atlassian.net`. Else the only Jira site the connector reaches. */
  site?: string
  /** Whether a key in the branch name counts. */
  isBranch: boolean
}

/** A `work-item` ref of board.yaml, after its provider checked it. A provider adds its own ref type here. */
export type WorkItemRef = FileRef | GithubRef | ClickupRef | JiraRef

export type PlanHints = {
  label: string
  /** The proposal section that lists the items. */
  section: string
  /** A running agent of this type marks the stage active. */
  agent?: string
  isBeforeExplore: boolean
  /** The work-item refs, in the order of board.yaml. */
  refs: WorkItemRef[]
}

export type DesignHints = {
  label: string
  /** The proposal section that names the designs. */
  section: string
  /** The command that designs a view, without its slash, and the first words that name no view. */
  command?: string
  skipArgs: string[]
  /** The commands Next offers, with `{id}` for the design. */
  nextNew?: string
  nextUpdate?: string
  /** A pattern whose first group is the design id. */
  path: string
  /** The folder of a design, relative to the repository root, with `{id}`. */
  dir: string
  /** Files and folders inside the design folder. */
  open?: string
  screenshots?: string
  decisions?: string
  /** A pattern: a proposal row or section that matches it asks for design work. */
  needs?: string
}

export type VerdictHints = {
  values: string[]
  block: string[]
  warn: string[]
  /** The command Next offers on a blocking verdict, with `{change}`. */
  next?: string
  notes: { pattern: string; text: string }[]
}

/** Commit subject patterns; `{change}` stands for the change name. */
export type CommitHints = { artifacts?: string; task?: string; reviewFix?: string; archive?: string }

/** A stage of the board: the stages of OpenSpec, and the Plan and Design stages a board.yaml adds. */
export type StageKey = 'plan' | 'explore' | 'design' | 'propose' | 'apply' | 'verify' | 'pr' | 'archive'

/**
 * A stage of the flow as board.yaml sets it. `label` renames it. A hidden stage leaves the rail,
 * the pane, and Next. Next skips an optional stage, and a pending one shows as not applicable.
 */
export type StageSetting = { key: StageKey; label?: string; isHidden?: boolean; isOptional?: boolean }

/**
 * What a board.yaml adds to an OpenSpec schema, after its check. Patterns stay strings, so
 * the value can live in the session state.
 */
export type BoardHints = {
  schema: string
  /** The board.yaml that was read, or undefined when the schema has none. */
  file?: string
  plan?: PlanHints
  design?: DesignHints
  verdicts: Record<string, VerdictHints>
  commits: CommitHints
  verifyLabel: string
  /** The agent whose report reviews the change, and the pattern of its finding lines. */
  reviewAgent?: string
  findings?: string
  skipReportAgents: string[]
  /**
   * Every stage of the board in the order of the flow, with what board.yaml sets for it.
   * Optional: hints written before this field existed survive a hot reload, in the default order.
   */
  flow?: StageSetting[]
  warnings: string[]
}

export type DesignView = {
  view: string
  statusText?: string
  isNeedsDesign: boolean
  hasArtifact: boolean
  /** The file a click opens in the browser, and the decision log the reader shows. */
  artifactPath?: string
  decisionsPath?: string
  screenshots: number
  approvedAt?: string
  updatedAt?: string
  revisions: number
  isInSession: boolean
}

export type CommitKind = 'artifacts' | 'task' | 'review-fix' | 'archive' | 'other'

export type Commit = {
  hash: string
  subject: string
  kind: CommitKind
  group?: string
}

/**
 * A pull request, or a GitLab merge request: `number` is its `iid` there, and `state` is `OPEN`,
 * `MERGED`, or `CLOSED` on both hosts. `base`: the branch it merges into, such as `main`, or
 * `develop` for a team that merges features there. `closes`: the issues the pull request
 * closes, when the hints ask for them.
 */
export type PullRequest = { number: number; state: string; url: string; base?: string; closes?: IssueRef[] }

/**
 * The host whose pull requests the board reads: `github` with `gh`, `gitlab` with `glab`, where
 * a pull request is a merge request. `none` when it reads none: the repository's `origin` remote
 * is on neither host, or the host's CLI is not installed.
 */
export type PrHost = 'github' | 'gitlab' | 'none'

/**
 * A repository of a change besides the one that holds it, such as a code repository of a store's
 * change: one where a session of the change works on a branch of its own. `repo`: the folder
 * that git shares across the repository's worktrees, which tells repositories apart. `dir`: the
 * worktree of that work, where `gh` or `glab` runs. `name`: the repository's folder name. `at`:
 * when a session first saw the work on that branch. `hasPr`: the session read an open or merged
 * pull request of the branch.
 */
export type WorkRepo = { repo: string; dir: string; name: string; branch: string; at: number; hasPr?: boolean }

/** A repository of a change with its host, and the pull request of its branch once one exists. */
export type RepoPr = WorkRepo & { host: PrHost; pr?: PullRequest }

/**
 * The OpenSpec root of the session's folder, as `openspec context --json` resolves it:
 * `nearest`, the nearest folder with `openspec/` (the session's folder, or one above it);
 * `declared`, the store that `store:` of a config-only `openspec/config.yaml` names;
 * `global_default`, OpenSpec's global `defaultStore`. `session`: the CLI resolves no root, or
 * has no `context` command (before OpenSpec 1.14), so the board reads the session's folder.
 * `problem`: why no root resolved, such as an unknown store, as OpenSpec words it.
 */
export type OpenSpecRoot = {
  path: string
  source: 'nearest' | 'declared' | 'global_default' | 'session'
  storeId?: string
  problem?: string
}

export type Snapshot = {
  change: string
  /**
   * The folder whose `openspec/` holds the change: the OpenSpec root of the session, or the
   * folder where the session reads or writes the change, such as a worktree.
   */
  root: string
  /** The change folder, active or archived; empty in design mode. */
  dir: string
  /** The capability folders under `specs/`. */
  specs: string[]
  schema?: string
  branch?: string
  exists: boolean
  createdAt?: string
  archivedAs?: string
  artifacts: ArtifactRow[]
  isPlanningComplete: boolean
  specsCount: number
  groups: TaskGroup[]
  /** Optional: a snapshot written before this field existed survives a hot reload. */
  verdicts?: Verdict[]
  planning: PlanningItem[]
  /**
   * The work items the proposal section names, all of them, as the parse gives them: a refresh
   * of git alone collects again from these, as `planning` may hold fewer, and titles a provider
   * set. Optional: a snapshot written before this field existed survives a hot reload.
   */
  planningNamed?: PlanningItem[]
  planningNone?: string
  designs: DesignView[]
  commits: Commit[]
  pr?: PullRequest
  /**
   * The host whose pull requests the board reads; with `none`, the board shows no PR stage.
   * Optional: a snapshot written before this field existed survives a hot reload.
   */
  prHost?: PrHost
  /**
   * The other repositories of the change and their pull requests, when the change has any;
   * `repoName` then names the repository that holds the change, and `isRepoOnDefault` tells
   * whether its folder is on its default branch, where the change may need no pull request.
   */
  repoPrs?: RepoPr[]
  repoName?: string
  isRepoOnDefault?: boolean
  refreshedAt: number
  warnings: string[]
}

export type AgentStatus = 'running' | 'done' | 'failed'

export type AgentRun = {
  id: string
  type: string
  description: string
  phase: Phase
  change?: string
  group?: string
  task?: string
  status: AgentStatus
  startedAt: number
  endedAt?: number
  usage: Usage
  totalTokens?: number
  toolUses?: number
  durationMs?: number
  isBackground: boolean
}

export type Report = {
  agentId?: string
  /**
   * The change the report is about: the one it names, else the one the session showed. A report
   * without one counts for any change: one written before this field existed, which survives a
   * hot reload, or one that came with no change named and none shown.
   */
  change?: string
  group: string
  task?: string
  state: string
  note?: string
  at: number
}

export type DesignRun = { view: string; mode: 'new' | 'update'; at: number }

/**
 * One `/opsx:explore` of the session: its argument, a topic or a change name, empty for
 * none, and the change the session was bound to. A run before any change moves into the
 * change that the session binds later, as its tokens do.
 */
export type ExploreRun = { topic: string; at: number; change?: string }

export type Live = {
  /**
   * `change`: the change the session was bound to after the command. Optional for older state.
   * `endedAt`: when the main turn that ran the command ended; absent while it runs.
   */
  command?: { name: string; args: string; at: number; change?: string; endedAt?: number }
  isValidateOk?: boolean
  /** When the last `openspec validate --strict` ran. */
  validateAt?: number
  /** When a main turn ended by an interrupt, an error, or a refusal. The next main turn clears it. */
  stoppedAt?: number
  /** When the last main turn started and ended: a turn runs while it has not ended. Optional for older state. */
  turnAt?: number
  turnEndedAt?: number
  reviewCounts?: Record<string, number>
  reviewAt?: number
  reviewReport?: string
  verifyVerdict?: string
  verifyReport?: string
  designRuns: DesignRun[]
  /** Optional: a session state written before this field existed survives a hot reload. */
  exploreRuns?: ExploreRun[]
}

/**
 * What the reader view of the board pane shows: a file it reads at each draw, or a text it
 * was handed. `from` is the key of the board row that opened it, where `← Board` returns.
 * `url` is the page of the text, such as a GitHub issue, which a button opens in the browser.
 * Optional: a reader value written before this field existed survives a hot reload.
 */
export type ReaderDoc = { title: string; path?: string; text?: string; from?: string; url?: string }

/**
 * How the session found its change: a command's argument, a pin, the only active change, the
 * branch, a pick in the pane, an `openspec new change` the session ran, or a file the session
 * wrote in the change.
 */
export type BindingSource = 'command' | 'pinned' | 'list' | 'branch' | 'pick' | 'created' | 'written'

/**
 * `candidates`: the active changes to pick from, newest first. `query`: the search typed in
 * the picker. Optional for older state.
 */
export type Binding = {
  change?: string
  source?: BindingSource
  /**
   * The session took the change up: it pinned, picked, or created it, named it in a workflow
   * command other than explore, ran one that carries it on while it was bound, wrote a file of
   * it, or its branch names it. A change bound only as the only active one, and not taken up, may
   * be none of the session's work.
   */
  isTakenUp?: boolean
  candidates: string[]
  /** What the picker shows of each candidate: its tasks done and in all, and when it was last touched. */
  candidateInfo?: Record<string, CandidateInfo>
  dismissedFor?: string
  query?: string
}

export type CandidateInfo = { done: number; total: number; touchedAt: number }

/**
 * What a session does for its change now, as its ledger tells the other sessions of the change.
 * `where`: the name of the session's repository. `at`: when the session wrote it; the session
 * writes it again while it works, so an old one is of a session that stopped. `command`: the
 * workflow command whose turn runs. `agents`: the agents that run, each with the task group it
 * works on. `tasks`: the tasks in progress, as the progress tool reports them.
 */
export type LiveWork = {
  where: string
  at: number
  command?: string
  isTurnRunning?: boolean
  agents: { type: string; group?: string; startedAt: number }[]
  tasks: { group: string; task: string }[]
}

/** What another session of the change does now. */
export type OtherWork = LiveWork & { session: string }

/**
 * The other sessions of the bound change: their tokens, their count, the phases they spent
 * tokens in, the repositories where they work on the change, and what they do now. `change`:
 * the change they were read for.
 */
export type Others = {
  usage: Usage
  sessions: number
  activeChanges: string[]
  phases?: string[]
  repos?: WorkRepo[]
  live?: OtherWork[]
  change?: string
}

export type SessionFigures = { contextPercent?: number; costUsd?: number }

/** Main-loop usage: change name (or `_pre` before one is bound) → phase → usage. */
export type MainUsage = { [change: string]: { [phase: string]: Usage } }

export type Flags = { [key: string]: boolean }

declare module 'claude-code' {
  interface PluginState {
    'opsx-board': {
      binding: Binding
      snapshot: Snapshot | null
      live: Live
      agents: AgentRun[]
      main: MainUsage
      reports: Report[]
      others: Others
      figures: SessionFigures
      folded: Flags
      expanded: Flags
      reader: ReaderDoc | null
      /** The hints of the bound change's schema, else of the project's default schema. */
      hints: BoardHints | null
      /** The OpenSpec root of the session's folder, once resolved. */
      root: OpenSpecRoot | null
      /** Per change: the other repositories where this session works on it. */
      repos: { [change: string]: WorkRepo[] }
    }
  }
}
