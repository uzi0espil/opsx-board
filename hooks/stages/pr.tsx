// The PR stage: the pull request of the change, read from its host (see ../hosts); on GitLab the
// MR stage. A stage only while the board reads a pull request, or holds one. A change with work
// in other repositories, such as the code repositories of a store's change, has a pull request
// in each: the stage then counts the merged ones, and lists each repository under it. A row
// opens its pull request in the browser.
import type { PrHost, PullRequest, Snapshot } from '../../types'
import { prWords } from '../hosts'
import { clip, fit, shipRow } from '../ui'
import type { PaneContext, Stage, StageContext, StageKind } from './base'

/** A repository on the stage: its name, its host, its branch, and its pull request once one exists. */
type PrRow = { key: string; name: string; host: PrHost | undefined; branch?: string; pr?: PullRequest }

/**
 * The repositories of a change with work in more than one, each once: the one that holds the
 * change, then the others whose host the board reads. The one that holds the change counts as
 * the others do: with a pull request, or on a branch of its own while the board reads its host.
 * On its default branch without one, such as a store whose changes go straight to `main`, it
 * needs none. None for a change of one repository.
 */
const rowsOf = (snap: Snapshot | null): PrRow[] => {
  const others = (snap?.repoPrs ?? []).filter(item => item.host !== 'none' || item.pr !== undefined)
  if (snap === null || others.length === 0) {
    return []
  }
  const isHolder = snap.pr !== undefined || (snap.prHost !== 'none' && snap.isRepoOnDefault !== true)
  const holder = isHolder ? [{ name: snap.repoName ?? 'openspec', host: snap.prHost, branch: snap.branch, pr: snap.pr }] : []
  // By name, so every session of the change lists them in the same order.
  const sorted = [...others].sort((a, b) => a.name.localeCompare(b.name))
  const rows = [...holder, ...sorted.map(item => ({ name: item.name, host: item.host, branch: item.branch, pr: item.pr }))]

  // Two repositories may share a name, such as two forks: the key tells their rows apart.
  return rows.map((row, index) => ({ ...row, key: rows.findIndex(other => other.name === row.name) === index ? `pr:${row.name}` : `pr:${row.name}-${index}` }))
}

/** A pull request as a row shows it: `#12 open → develop`. */
const prNote = (host: PrHost | undefined, pr: PullRequest): string =>
  `${prWords(host).ref(pr.number)} ${pr.state.toLowerCase()}${pr.base === undefined ? '' : ` → ${pr.base}`}`

/**
 * The stage of a change with pull requests in several repositories: done once every one is
 * merged, active while one is open or some are merged and others to come, partial once all are
 * merged or closed and one closed. Before any exists, pending. Once the change is archived, no
 * pull request is to come: partial with some merged, else none.
 */
function evaluateRows(ctx: StageContext, rows: readonly PrRow[]): Stage {
  const count = (state: string) => rows.filter(row => row.pr?.state === state).length
  const [merged, open] = [count('MERGED'), count('OPEN')]
  const missing = rows.filter(row => row.pr === undefined).length
  const isEnded = missing === 0 || ctx.isArchived
  const state: Stage['state'] =
    merged === rows.length ? 'done' : open > 0 ? 'active' : isEnded ? (merged > 0 ? 'partial' : 'na') : merged > 0 ? 'active' : 'pending'

  return {
    key: 'pr',
    label: prWords(rows.map(row => row.host).find(host => host !== undefined && host !== 'none')).label,
    isOptional: false,
    state,
    note: `${merged}/${rows.length} merged`,
    isInReview: open > 0,
    isInfo: true,
  }
}

export const prStage: StageKind = {
  key: 'pr',

  /**
   * The pull request as it stands: none yet, open (in review), merged, or closed without the merge.
   * It shows only: a pull request may come before, during, or after Apply, and before or after
   * the archive, so it never holds Next back, and only the archive finishes a change.
   */
  evaluate(ctx: StageContext): Stage | undefined {
    const { snap } = ctx
    const rows = rowsOf(snap)
    if (rows.length > 0) {
      return evaluateRows(ctx, rows)
    }
    const pr = snap?.pr
    // Without a pull request to read, the board shows no PR stage.
    if (snap?.prHost === 'none' && pr === undefined) {
      return undefined
    }
    const words = prWords(snap?.prHost)
    const isOpen = pr?.state === 'OPEN'

    return {
      key: 'pr',
      label: words.label,
      isOptional: false,
      state: pr === undefined ? (ctx.isArchived ? 'na' : 'pending') : isOpen ? 'active' : pr.state === 'MERGED' ? 'done' : 'na',
      note: pr === undefined ? undefined : `${words.ref(pr.number)} ${pr.state.toLowerCase()}`,
      isInReview: isOpen,
      isInfo: true,
    }
  },

  shipRows(pane: PaneContext, stage: Stage) {
    const snap = pane.ctx.snap
    if (snap === null) {
      return []
    }
    const rows = rowsOf(snap)
    if (rows.length > 0) {
      return [shipRow(pane.kit, undefined, stage, stage.note), ...rows.map(row => repoRow(pane, row, rows))]
    }
    const words = prWords(snap.prHost)
    const pr = snap.pr

    return [
      shipRow(pane.kit, 'pr', stage, pr === undefined ? stage.note : `${prNote(snap.prHost, pr)} · open in the browser ↗`, () =>
        pr === undefined
          ? pane.actions.toast(`No ${words.name} for this branch yet`)
          : void pane.actions.openExternal(pr.url, `${words.name} ${words.ref(pr.number)}`),
      ),
    ]
  },
}

/** The row of one repository: its name, then its pull request, or the branch that has none yet. */
function repoRow(pane: PaneContext, row: PrRow, rows: readonly PrRow[]) {
  const { Text, Button, body } = pane.kit
  const words = prWords(row.host)
  const width = Math.min(16, Math.max(...rows.map(item => item.name.length)))
  const pr = row.pr
  const note = pr === undefined ? `no ${words.name} yet${row.branch === undefined ? '' : ` · ${row.branch}`}` : `${prNote(row.host, pr)} ↗`

  return (
    <Button
      key={row.key}
      plain
      onPress={() =>
        pr === undefined ? pane.actions.toast(`No ${words.name} for ${row.name} yet`) : void pane.actions.openExternal(pr.url, `${words.name} ${words.ref(pr.number)}`)
      }
    >
      <Text dimColor>{'· '}</Text>
      <Text>{` ${fit(row.name, width)} `}</Text>
      <Text dimColor>{clip(note, Math.max(0, body - width - 4))}</Text>
    </Button>
  )
}
