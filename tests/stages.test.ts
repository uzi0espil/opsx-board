import { describe, expect, test } from 'claude-code/testing'

import { nextNote } from '../hooks/model'
import { readHints } from '../hooks/schema'
import { STAGES, flowOf, nextStep, stageKind, stagesOf } from '../hooks/stages'
import type { AgentRun, Live, Snapshot } from '../types'

const LIVE: Live = { designRuns: [] }

const snapshot = (fields: Partial<Snapshot>): Snapshot => ({
  change: 'csv-export',
  root: '/repo',
  dir: '/repo/openspec/changes/csv-export',
  specs: [],
  exists: true,
  artifacts: [],
  isPlanningComplete: false,
  specsCount: 0,
  groups: [],
  planning: [],
  designs: [],
  commits: [],
  refreshedAt: 0,
  warnings: [],
  ...fields,
})

const hintsWith = (plan: string) =>
  readHints(
    'spec-driven',
    `version: 1
stages:
  - { id: plan, collects: work-item, section: Plan${plan} }
  - { id: design, collects: design, section: Visual Design, command: designer }
refs:
  - { kind: design, provider: file, pattern: 'designs/(\\w+)/', dir: 'designs/{id}' }
`,
    '/repo/board.yaml',
  )

describe('stages', () => {
  test('each kind of stage once, and the flow in the order the hints give', async () => {
    expect(new Set(STAGES.map(kind => kind.key)).size).toBe(STAGES.length)
    expect(stageKind('apply')?.key).toBe('apply')
    // Plan and Design are stages only when the hints define them.
    expect(stagesOf(null, LIVE, [], 0).map(stage => stage.key)).toEqual(['explore', 'propose', 'apply', 'verify', 'pr', 'archive'])
    expect(stagesOf(null, LIVE, [], 0, [], hintsWith(', before: explore')).map(stage => stage.key)).toEqual([
      'plan',
      'explore',
      'design',
      'propose',
      'apply',
      'verify',
      'pr',
      'archive',
    ])
    expect(stagesOf(null, LIVE, [], 0, [], hintsWith('')).map(stage => stage.key).slice(0, 3)).toEqual(['explore', 'plan', 'design'])
  })

  test('Next offers the step of the first stage whose condition holds', async () => {
    const planning = snapshot({ artifacts: [{ id: 'proposal', status: 'done' }, { id: 'design', status: 'ready' }] })
    expect(nextStep(flowOf(planning, LIVE, [], 0))).toEqual({ text: '/opsx:continue csv-export', why: 'next: design' })
    expect(nextStep(flowOf(snapshot({ exists: false }), LIVE, [], 0))).toEqual({ text: '/opsx:propose csv-export', why: 'no change folder yet' })
  })

  test('no Next while the work of a stage runs, or for an archived change', async () => {
    const planning = snapshot({ artifacts: [{ id: 'proposal', status: 'ready' }] })
    const agent: AgentRun = {
      id: 'a1',
      type: 'general-purpose',
      description: 'Write the design',
      phase: 'propose',
      status: 'running',
      startedAt: 0,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      isBackground: false,
    }
    expect(nextStep(flowOf(planning, LIVE, [agent], 0))).toBeUndefined()
    expect(nextStep(flowOf(snapshot({ archivedAs: '2026-11-11-csv-export', isPlanningComplete: true }), LIVE, [], 0))).toBeUndefined()
  })

  test('pull requests in several repositories: the merged ones count, and an archived change awaits none', () => {
    const repo = (name: string, state?: string, host: 'github' | 'gitlab' = 'github') => ({
      repo: `/${name}/.git`,
      dir: `/${name}`,
      name,
      branch: 'csv-export',
      at: 1,
      host,
      ...(state === undefined ? {} : { pr: { number: 1, state, url: `https://example.com/${name}/1` } }),
    })
    const prOf = (fields: Partial<Snapshot>) => {
      const stage = stagesOf(snapshot({ prHost: 'github', ...fields }), LIVE, [], 0).find(item => item.key === 'pr')

      return [stage?.state, stage?.note, stage?.isInReview, stage?.label]
    }
    // The repository that holds the change has no pull request yet; on its default branch it needs none.
    expect(prOf({ repoPrs: [repo('api', 'MERGED'), repo('web')] })).toEqual(['active', '1/3 merged', false, 'PR'])
    expect(prOf({ isRepoOnDefault: true, repoPrs: [repo('api', 'MERGED'), repo('web')] })).toEqual(['active', '1/2 merged', false, 'PR'])
    expect(prOf({ isRepoOnDefault: true, repoPrs: [repo('api', 'OPEN'), repo('web')] })).toEqual(['active', '0/2 merged', true, 'PR'])
    expect(prOf({ isRepoOnDefault: true, repoPrs: [repo('api'), repo('web')] })).toEqual(['pending', '0/2 merged', false, 'PR'])
    expect(prOf({ isRepoOnDefault: true, repoPrs: [repo('api', 'MERGED'), repo('web', 'MERGED')] })).toEqual(['done', '2/2 merged', false, 'PR'])
    expect(prOf({ isRepoOnDefault: true, repoPrs: [repo('api', 'MERGED'), repo('web', 'CLOSED')] })).toEqual(['partial', '1/2 merged', false, 'PR'])
    // Archived, no pull request is to come.
    expect(prOf({ archivedAs: '2026-12-16-csv-export', isRepoOnDefault: true, repoPrs: [repo('api', 'MERGED'), repo('web')] })).toEqual(['partial', '1/2 merged', false, 'PR'])
    expect(prOf({ archivedAs: '2026-12-16-csv-export', isRepoOnDefault: true, repoPrs: [repo('api'), repo('web')] })).toEqual(['na', '0/2 merged', false, 'PR'])
    // A store without a host, and code repositories on GitLab: the stage takes their words.
    expect(prOf({ prHost: 'none', repoPrs: [repo('api', 'OPEN', 'gitlab')] })).toEqual(['active', '0/1 merged', true, 'MR'])
  })

  test('the status line names the next step without the change it begins with', () => {
    const step = (text: string) => ({ text, why: '' })
    expect(nextNote(step('/opsx:verify csv-export'), 'csv-export')).toBe('next /opsx:verify')
    // Other arguments stay: a design's view, a change other than the line's.
    expect(nextNote(step('/designer update export-dialog'), 'csv-export')).toBe('next /designer update export-dialog')
    expect(nextNote(step('/opsx:apply csv-export-2'), 'csv-export')).toBe('next /opsx:apply csv-export-2')
    // A command that waits for its argument, before any change.
    expect(nextNote(step('/opsx:propose '), undefined)).toBe('next /opsx:propose')
    expect(nextNote(undefined, 'csv-export')).toBeUndefined()
  })
})
