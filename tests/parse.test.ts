import { describe, expect, test } from 'claude-code/testing'

import {
  changeFromArgs,
  changeFromBranch,
  changeFolderOfPath,
  isNetworkPath,
  classifyCommits,
  closestNames,
  completeNames,
  completingCommand,
  countFindings,
  createdChanges,
  designFromArgs,
  formatAge,
  hostKind,
  inferGroup,
  isChangeName,
  matchChanges,
  parseCreated,
  parseDecisions,
  parseTasks,
  parseVerifyVerdict,
  parseVisualDesign,
  phaseOfCommand,
  readVerdict,
  reflowTables,
  remoteHost,
  tableCells,
} from '../hooks/parse'
import { planItems } from '../hooks/providers'
import { freshWork, isWorking, liveOfLedger, mergeRepos, reposOfLedger } from '../hooks/ledger'
import { ancestors, joinPath, repositoryName, rootOfContext, samePath } from '../hooks/roots'
import { findMarker, itemBlock } from '../hooks/providers/file'
import { readHints } from '../hooks/schema'
import { wrapWords } from '../hooks/ui'
import {
  ARCH_REVIEW_MD,
  DECISIONS_MD,
  GIT_LOG,
  OPENSPEC_YAML,
  PROPOSAL_MD,
  DEMO_BOARD_YAML,
  REVIEW_REPORT,
  BACKLOG_MD,
  TABLE_PROPOSAL_MD,
  TASKS_MD,
  WIDE_TABLES_MD,
} from './fixtures'

const HINTS = readHints('gated-spec-driven', DEMO_BOARD_YAML, '/repo/openspec/schemas/gated-spec-driven/board.yaml')
const PLAN = HINTS.plan ?? { label: 'Plan', section: 'Planning Items', isBeforeExplore: true, refs: [] }
const DESIGN = HINTS.design ?? { label: 'Design', section: 'Visual Design', skipArgs: [], path: 'x', dir: 'x' }
const VERDICT = HINTS.verdicts['arch-review'] ?? { values: [], block: [], warn: [], notes: [] }

describe('parse', () => {
  test('tasks.md groups and checkbox marks follow the CLI', async () => {
    const groups = parseTasks(TASKS_MD)
    expect(groups.map(group => group.num)).toEqual(['0', '1', '2', '11'])
    expect(groups[0]?.tasks).toHaveLength(3)
    expect(groups[1]?.tasks.map(task => task.mark)).toEqual(['x', '~'])
    expect(groups[2]?.title).toBe('The CSV writer in `export-service`')
    expect(groups[3]?.tasks[0]?.id).toBe('11.11')
    // The table row of group 0 is not a task.
    expect(groups.flatMap(group => group.tasks)).toHaveLength(9)
    expect(groups.flatMap(group => group.tasks).some(task => task.isIdInferred)).toBe(false)
    // An id the board cannot read: the group number and the place, marked as made up.
    expect(parseTasks('## 2. Work\n\n- [ ] 2.1: Do one thing.\n- [ ] 2.2 Do another.\n')[0]?.tasks).toMatchObject([
      { id: '2.1', isIdInferred: true },
      { id: '2.2', text: 'Do another.' },
    ])
    expect(parseTasks('- [ ] 2.2 Do another.\n')[0]?.tasks[0]?.isIdInferred).toBeUndefined()
  })

  test('a review verdict, its level, and its note, with the hints of the schema', async () => {
    expect(readVerdict(ARCH_REVIEW_MD, 'arch-review', VERDICT)).toEqual({
      artifact: 'arch-review',
      value: 'REQUIRES-ADR',
      level: 'warn',
      note: 'ADR not created yet',
      next: undefined,
    })
    expect(readVerdict('## Verdict\n\n<!-- PASS | BLOCK -->\n**PASS-WITH-NOTES**\n', 'arch-review', VERDICT)?.value).toBe('PASS-WITH-NOTES')
    expect(readVerdict('## Verdict\n\n**REQUIRES-ADR**\n\nADR created: docs/adr/0027-csv-format.md\n', 'arch-review', VERDICT)?.note).toBe('ADR-0027')
    // The fallback form, and a blocking verdict with the command that revises the change.
    expect(readVerdict('Summary. VERDICT: block, see below.\n', 'arch-review', VERDICT)).toMatchObject({
      value: 'BLOCK',
      level: 'block',
      next: '/opsx:update {change}',
    })
    // A note shows only for a verdict that warns.
    expect(readVerdict('## Verdict\n\n**PASS**\n\nADR created: none\n', 'arch-review', VERDICT)?.note).toBeUndefined()
    expect(readVerdict('## Verdict\n\n**MAYBE**\n', 'arch-review', VERDICT)).toBeUndefined()
  })

  test('planning items and their live markers', async () => {
    const { items, none } = planItems(PROPOSAL_MD, PLAN)
    expect(none).toBeUndefined()
    expect(items).toEqual([
      {
        id: 'WI-12',
        title: 'CSV export of the library',
        provider: 'file',
        via: 'proposal',
        file: 'docs/backlog.md',
        mark: '~',
      },
    ])
    expect(findMarker(BACKLOG_MD, 'WI-12')).toBe('~')
    expect(findMarker(BACKLOG_MD, 'WI-13')).toBeUndefined()
    expect(planItems('## Planning Items\n\nNone — Tech Debt (P2)\n', PLAN).none).toBe('Tech Debt (P2)')
    // A BUG item belongs to the bugs file; an item outside the section does not count.
    const debt = planItems('## Backlog Items\n\n- [ ] **BUG-68 · Spec drift**\n\n## Impact\n\n- [ ] **WI-9 · Later**\n', PLAN)
    expect(debt.items).toEqual([{ id: 'BUG-68', title: 'Spec drift', provider: 'file', via: 'proposal', file: 'docs/bugs.md', mark: ' ' }])
    const nested = '- [~] **WI-1 · Parent** — x\n  - [ ] **WI-2 · Child** — y\n    - note\n\n- [ ] **WI-3 · Next** — z\n'
    expect(itemBlock(nested, 'WI-1')).toBe('- [~] **WI-1 · Parent** — x\n  - [ ] **WI-2 · Child** — y\n    - note')
    expect(itemBlock(nested, 'WI-2')).toBe('  - [ ] **WI-2 · Child** — y\n    - note')
    expect(itemBlock(nested, 'WI-9')).toBeUndefined()
  })

  test('visual design: a table, and a section written as prose', async () => {
    expect(parseVisualDesign(TABLE_PROPOSAL_MD, DESIGN)).toEqual([
      {
        label: 'Settings · Export dialog',
        view: 'export-dialog',
        statusText: 'approved (2026-10-11, revision 9 published)',
        isNeedsDesign: false,
      },
      { label: 'Gallery', view: undefined, statusText: 'needs-design', isNeedsDesign: true },
    ])
    expect(parseVisualDesign(PROPOSAL_MD, DESIGN)).toEqual([
      { label: 'export-dialog', view: 'export-dialog', statusText: 'named in the proposal', isNeedsDesign: true },
    ])
  })

  test('design decisions and the change date', async () => {
    expect(parseDecisions(DECISIONS_MD)).toEqual({ approvedAt: '2026-10-11', updatedAt: '2026-10-13', revisions: 7 })
    expect(parseDecisions('# x\n\nStatus: **Approved — revision 5** (2026-09-06)\n').approvedAt).toBe('2026-09-06')
    expect(parseCreated(OPENSPEC_YAML)).toBe('2026-10-22')
  })

  test('commits by kind', async () => {
    expect(classifyCommits(GIT_LOG, 'demo-change', HINTS.commits)).toEqual([
      { hash: 'a1b2c3d', subject: 'feat(demo-change): Task 1 Decisions and the ADR', kind: 'task', group: '1' },
      { hash: 'e4f5a6b', subject: 'docs(demo-change): add openspec change artifacts', kind: 'artifacts', group: undefined },
    ])
    // Without commit hints, the scope still finds the commits of the change, and none has a kind.
    expect(classifyCommits(GIT_LOG, 'demo-change').map(commit => commit.kind)).toEqual(['other', 'other'])
  })

  test('review findings and the verify verdict', async () => {
    expect(countFindings(REVIEW_REPORT, HINTS.findings)).toEqual({ MISSING: 1, DIVERGED: 1, PRACTICE: 1 })
    expect(countFindings(REVIEW_REPORT, undefined)).toEqual({})
    expect(parseVerifyVerdict('2 critical issue(s) found. Fix before archiving.')).toBe('2 critical')
    expect(parseVerifyVerdict('All checks passed. Ready for archive.')).toBe('all checks passed')
  })

  test('a table wider than the pane becomes a list; one that fits stays', async () => {
    const { text, reflowed } = reflowTables(WIDE_TABLES_MD, 80)
    expect(reflowed).toBe(2)
    expect(text).toContain(
      '- **1 · Stateless services** — Status: ✅\n\n  No new volume and no new file. `start.sh` keeps the resolved address',
    )
    // A row whose notes are short keeps them on its title line.
    expect(text).toContain('- **4 · Small modules** — Status: ✅ · Notes: No new module.')
    expect(text).toContain('- **0020 §1c · Transport constraints** — Compliant: Yes, with a note\n\n  The change builds')
    expect(text).not.toContain('|---')
    expect(text).toContain('## ADR Compliance')

    const narrow = '| a | b |\n|---|---|\n| 1 | 2 |\n'
    expect(reflowTables(narrow, 80)).toEqual({ text: narrow, reflowed: 0 })
    const fenced = '```\n| a | b |\n|---|---|\n```\n'
    expect(reflowTables(fenced, 3).reflowed).toBe(0)
    expect(tableCells('| `a\\|b` | c |')).toEqual(['`a|b`', 'c'])
  })

  test('word wrap for task text', async () => {
    expect(wrapWords('Add the streaming writer of 10 characters', 20)).toEqual(['Add the streaming', 'writer of 10', 'characters'])
    expect(wrapWords('a verylongwordthatbreaks b', 8)).toEqual(['a', 'verylong', 'wordthat', 'breaks b'])
    expect(wrapWords('', 10)).toEqual([])
  })

  test('the group an agent works on', async () => {
    const groups = parseTasks(TASKS_MD)
    expect(inferGroup('Implement task group 2', groups)).toBe('2')
    expect(inferGroup('Implement the CSV writer in `export-service`', groups)).toBe('2')
    expect(inferGroup('Do tasks 2.1 to 2.3 of the change', groups)).toBe('2')
    expect(inferGroup('Bump openspec to 1.14.1', groups)).toBeUndefined()
    expect(inferGroup('Group 7 work', groups)).toBeUndefined()
  })

  test('command arguments and branches', async () => {
    expect(phaseOfCommand('opsx:explore')).toBe('explore')
    expect(phaseOfCommand('opsx:propose')).toBe('propose')
    // The design command is a workflow command only where the hints name it.
    expect(phaseOfCommand('designer', HINTS)).toBe('design')
    expect(phaseOfCommand('designer')).toBeUndefined()
    expect(changeFromArgs(' demo-change ')).toBe('demo-change')
    expect(changeFromArgs('')).toBeUndefined()
    expect(changeFromArgs('make the gallery faster')).toBeUndefined()
    expect(isChangeName('csv-import')).toBe(true)
    expect(isChangeName('x&calc')).toBe(false)
    expect(isChangeName('../..')).toBe(false)
    expect(designFromArgs('component status-chip', DESIGN.skipArgs)).toBeUndefined()
    expect(designFromArgs('component status-chip')).toEqual({ view: 'component', mode: 'new' })
    expect(parseVisualDesign('## Visual Design\n\nSee `designs/../../secret/` first.\n', DESIGN)).toEqual([])
    expect(designFromArgs('update export-dialog')).toEqual({ view: 'export-dialog', mode: 'update' })
    expect(designFromArgs('app-shell')).toEqual({ view: 'app-shell', mode: 'new' })
    expect(changeFromBranch('worktree-demo-change', ['demo-change', 'other'])).toBe('demo-change')
    expect(changeFromBranch('feat/other', ['demo-change', 'other'])).toBe('other')
    expect(changeFromBranch('worktree-r2-wi-12-P2', ['demo-change'])).toBeUndefined()
  })

  test('the change a shell command creates or a file path lies in, and the picker search', async () => {
    expect(createdChanges('openspec new change "csv-export" 2>&1; openspec status --change "csv-export" --json')).toEqual(['csv-export'])
    expect(createdChanges("cd app && openspec new change 'csv-import' --schema spec-driven")).toEqual(['csv-import'])
    expect(createdChanges('openspec new change ../outside')).toEqual([])
    expect(createdChanges('openspec status --change csv-export --json')).toEqual([])
    expect(changeFolderOfPath('C:\\repo\\openspec\\changes\\csv-export\\proposal.md')).toEqual({ root: 'C:/repo', change: 'csv-export' })
    expect(changeFolderOfPath('/repo/openspec/changes/csv-export/specs/csv/spec.md')).toEqual({ root: '/repo', change: 'csv-export' })
    // A worktree of another repository, such as a store of planning.
    expect(changeFolderOfPath('/specs/.claude/worktrees/csv/openspec/changes/csv-export/tasks.md')).toEqual({
      root: '/specs/.claude/worktrees/csv',
      change: 'csv-export',
    })
    expect(changeFolderOfPath('/repo/openspec/changes/archive/2026-10-01-csv-export/tasks.md')).toBeUndefined()
    expect(changeFolderOfPath('/repo/openspec/specs/csv/spec.md')).toBeUndefined()
    expect(changeFolderOfPath('openspec/changes/csv-export/tasks.md')).toBeUndefined()
    expect(changeFolderOfPath('/repo/openspec/changes/x&calc/tasks.md')).toBeUndefined()
    expect(matchChanges(['csv-export', 'csv-import-86abc', 'gallery'], ' CSV 86abc ')).toEqual(['csv-import-86abc'])
    expect(matchChanges(['csv-export', 'gallery'], '')).toEqual(['csv-export', 'gallery'])
    expect(matchChanges(['csv-export', 'gallery'], 'pdf')).toEqual([])
  })

  test('the OpenSpec root that the CLI resolves, and paths compared as the host and the CLI write them', async () => {
    const root = (path: string, source: string, storeId?: string) => ({
      root: { path, source, ...(storeId === undefined ? {} : { store_id: storeId }), role: 'openspec_root' },
      members: [],
      status: [],
    })
    // A store: the path as OpenSpec writes it, with forward slashes.
    expect(rootOfContext(root('C:\\dev\\specs', 'declared', 'shop-specs'), 'C:\\dev\\svc')).toEqual({
      path: 'C:/dev/specs',
      source: 'declared',
      storeId: 'shop-specs',
    })
    expect(rootOfContext(root('/dev/specs', 'global_default', 'shop-specs'), '/dev/svc')?.source).toBe('global_default')
    // The session's own folder keeps the host's spelling, whatever the case of its drive.
    expect(rootOfContext(root('e:\\dev\\repo', 'nearest'), 'E:\\dev\\repo')).toEqual({ path: 'E:\\dev\\repo', source: 'nearest' })
    expect(rootOfContext(root('/dev/repo', 'implicit'), '/dev/repo/app')).toEqual({ path: '/dev/repo', source: 'nearest' })
    // A root above the session's folder keeps the host's spelling too.
    expect(rootOfContext(root('e:/dev/repo', 'nearest'), 'E:\\dev\\repo\\app')).toEqual({ path: 'E:\\dev\\repo', source: 'nearest' })
    // No root at all: the session's folder, with nothing to say.
    const none = { root: null, members: [], status: [{ severity: 'error', code: 'no_openspec_root', message: 'No OpenSpec root found from the current directory.' }] }
    expect(rootOfContext(none, '/dev/svc')).toEqual({ path: '/dev/svc', source: 'session' })
    // No answer, from a CLI without the command or one that failed: none, so the board keeps what it knows.
    expect(rootOfContext(undefined, '/dev/svc')).toBeUndefined()
    expect(rootOfContext({ error: 'unknown command' }, '/dev/svc')).toBeUndefined()
    // A store that does not resolve: OpenSpec's words, and its fix.
    const unknown = {
      root: null,
      members: [],
      status: [{ severity: 'error', code: 'unknown_store', message: "Unknown store 'shop'.", fix: 'Pass a registered store id.' }],
    }
    expect(rootOfContext(unknown, '/dev/svc')).toEqual({ path: '/dev/svc', source: 'session', problem: "Unknown store 'shop'. Pass a registered store id." })
    expect(samePath('E:\\Dev\\Repo\\', 'e:/dev/repo')).toBe(true)
    expect(samePath('/dev/Repo', '/dev/repo')).toBe(false)
    expect(samePath(undefined, '/dev/repo')).toBe(false)
    expect(ancestors('C:\\dev\\repo\\app')).toEqual(['C:\\dev\\repo\\app', 'C:\\dev\\repo', 'C:\\dev'])
    expect(ancestors('/dev/repo/')).toEqual(['/dev/repo', '/dev'])
    // A relative answer of git, joined to the folder it ran in.
    expect(joinPath('/dev/repo/packages/app', '../../.git')).toBe('/dev/repo/.git')
    expect(joinPath('E:\\dev\\repo', '.git')).toBe('E:/dev/repo/.git')
    expect(joinPath('E:\\dev', '../../.git')).toBe('E:/.git')
    expect(joinPath('/repo', './.git')).toBe('/repo/.git')
    expect(isNetworkPath('\\\\nas\\dev\\shop')).toBe(true)
    expect(isNetworkPath('//nas/dev/shop')).toBe(true)
    expect(isNetworkPath('/dev/shop')).toBe(false)
    expect(isNetworkPath('C:\\dev\\shop')).toBe(false)
  })

  test('the name of a repository, and the repositories of a ledger, each once', async () => {
    expect(['/dev/api/.git', '/dev/api.git', '/dev/api/.bare', 'C:\\dev\\api\\.git', '/dev/api/.git/'].map(repositoryName)).toEqual(['api', 'api', 'api', 'api', 'api'])
    const api = { repo: '/dev/api/.git', dir: '/dev/api', name: 'api', branch: 'csv-export', at: 2 }
    const web = { repo: '/dev/web/.git', dir: '/dev/web', name: 'web', branch: 'csv-export', at: 1 }
    // An entry without every field, or with a line break, is none.
    expect(reposOfLedger([api, { ...web, at: '1' }, { ...web, branch: 'a\nb' }, { ...web, dir: '' }, null, 'api'])).toEqual([api])
    expect(reposOfLedger(undefined)).toEqual([])
    expect(reposOfLedger([{ ...api, hasPr: true }, { ...web, hasPr: 'yes' }])).toEqual([{ ...api, hasPr: true }, web])
    // The session's own entry, else the newest; a branch with a pull request before both, the first one named.
    const older = { ...api, branch: 'old', at: 1 }
    const newer = { ...web, branch: 'new', at: 5 }
    expect(mergeRepos([api], [older, web, newer], samePath)).toEqual([api, newer])
    const firstPr = { ...api, branch: 'first', at: 1, hasPr: true }
    const laterPr = { ...api, branch: 'later', at: 3, hasPr: true }
    expect(mergeRepos([api], [laterPr, firstPr], samePath)).toEqual([firstPr])
  })

  test('the live work of a ledger: each field as the board writes it, and only while it holds', () => {
    const work = {
      where: 'web',
      at: 100,
      command: 'opsx:apply',
      isTurnRunning: true,
      agents: [{ type: 'general-purpose', group: '2', startedAt: 50 }, { type: 'Explore', startedAt: 60 }, { type: '', startedAt: 1 }, 'x'],
      tasks: [{ group: '2', task: '2.2' }, { group: '3' }],
    }
    expect(liveOfLedger(work)).toEqual({
      where: 'web',
      at: 100,
      command: 'opsx:apply',
      isTurnRunning: true,
      agents: [{ type: 'general-purpose', group: '2', startedAt: 50 }, { type: 'Explore', startedAt: 60 }],
      tasks: [{ group: '2', task: '2.2' }],
    })
    expect(liveOfLedger({ ...work, where: 'a\nb' })).toBeUndefined()
    expect(liveOfLedger({ ...work, at: 'now' })).toBeUndefined()
    expect(liveOfLedger(null)).toBeUndefined()
    expect(liveOfLedger({ where: 'web', at: 1, command: 5, isTurnRunning: 'yes' })).toEqual({ where: 'web', at: 1, agents: [], tasks: [] })
    expect(isWorking({ where: 'web', at: 1, agents: [], tasks: [] })).toBe(false)
    expect(isWorking({ where: 'web', at: 1, isTurnRunning: true, agents: [], tasks: [] })).toBe(true)
    // Only the other sessions of the change shown, and only while they wrote their work lately.
    const others = { usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, sessions: 2, activeChanges: [], change: 'demo-change' }
    const fresh = { where: 'web', at: 100_000, agents: [], tasks: [], isTurnRunning: true, session: 's2' }
    const old = { ...fresh, at: 1000, session: 's3' }
    expect(freshWork({ ...others, live: [fresh, old] }, 'demo-change', 120_000)).toEqual([fresh])
    expect(freshWork({ ...others, live: [fresh] }, 'other-change', 120_000)).toEqual([])
    expect(freshWork({ ...others, live: [fresh] }, undefined, 120_000)).toEqual([])
  })

  test('the first argument of a command that takes a change, and the names that complete it', async () => {
    const at = (text: string) => completingCommand(text, text.length - 1)
    expect(at('/opsx-board d')).toBe('opsx-board')
    expect(at('  /opsx:apply d')).toBe('opsx:apply')
    expect(at('/opsx:archive\td')).toBe('opsx:archive')
    // Only the first argument, of a command that begins the prompt and takes a change.
    expect(at('/opsx:apply demo-change d')).toBeUndefined()
    expect(at('please run /opsx-board d')).toBeUndefined()
    expect(at('/opsx:explore d')).toBeUndefined()
    expect(at('/opsx:propose d')).toBeUndefined()
    expect(at('/opsx-boardd')).toBeUndefined()

    const names = ['add-csv-export', 'csv-import', 'gallery', 'csv-import']
    // Those that start with the word come first, each group in the order given; any case.
    expect(completeNames(names, 'CSV', 8)).toEqual(['csv-import', 'add-csv-export'])
    expect(completeNames(names, 'x', 8)).toEqual(['add-csv-export'])
    // A name typed in full completes nothing more.
    expect(completeNames(names, 'gallery', 8)).toEqual([])
    expect(completeNames(names, 'csv-import', 8)).toEqual([])
    expect(completeNames(names, 'e', 2)).toEqual(['add-csv-export', 'gallery'])
  })

  test('the changes a mistyped name may mean, and the age of a picker row', async () => {
    const names = ['csv-export', 'csv-import', 'demo-change', 'gallery']
    // Two letters swapped, a letter left out, a part of a name.
    expect(closestNames(names, 'csv-exprot', 3)).toEqual(['csv-export'])
    expect(closestNames(names, 'demo-chnage', 3)).toEqual(['demo-change'])
    expect(closestNames(names, 'galery', 3)).toEqual(['gallery'])
    expect(closestNames(names, 'CSV', 3)).toEqual(['csv-export', 'csv-import'])
    // The closest first, then the order given; at most `max`.
    expect(closestNames(['csv-exports', 'csv-export'], 'csv-exprt', 3)).toEqual(['csv-export', 'csv-exports'])
    expect(closestNames(['a-1', 'a-2', 'a-3', 'a-4'], 'a', 3)).toEqual(['a-1', 'a-2', 'a-3'])
    expect(closestNames(names, 'pdf-render', 3)).toEqual([])

    const now = Date.UTC(2026, 11, 8, 12)
    expect(formatAge(now - 30_000, now)).toBe('now')
    expect(formatAge(now + 5000, now)).toBe('now')
    expect(formatAge(now - 12 * 60_000, now)).toBe('12m ago')
    expect(formatAge(now - 5 * 3_600_000, now)).toBe('5h ago')
    expect(formatAge(now - 3 * 86_400_000, now)).toBe('3d ago')
    expect(formatAge(Date.UTC(2026, 9, 1), now)).toBe('2026-10-01')
  })

  test('the host of a remote URL, and the kind its name tells', async () => {
    const hosts = [
      'https://github.com/o/r.git',
      'https://oauth2@GitLab.example.com/group/sub/r.git',
      'ssh://git@git.corp.example:2222/o/r.git',
      'git@github-work:o/r.git',
      'gitlab.com:o/r',
      'https://acme.ghe.com/o/r',
    ].map(remoteHost)
    expect(hosts).toEqual(['github.com', 'gitlab.example.com', 'git.corp.example', 'github-work', 'gitlab.com', 'acme.ghe.com'])
    expect(hosts.map(host => hostKind(host ?? ''))).toEqual(['github', 'gitlab', undefined, 'github', 'gitlab', 'github'])
    // A local path, a Windows drive, a file URL, and an odd name have no host.
    for (const url of ['/srv/git/r.git', '../r', 'C:/repos/r', 'C:\\repos\\r', 'file:///srv/git/r.git', 'https://ho$t/o/r', '']) {
      expect(remoteHost(url)).toBeUndefined()
    }
  })
})
