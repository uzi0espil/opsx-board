// Pure: where a change stands, from the stages of its flow (./stages). The current stage, the
// phase the ledgers keep its tokens under, and the status line. No `$` here.
import type { Live, Phase, Snapshot } from '../types'
import { agentTokens } from './ledger'
import { formatTokens } from './parse'
import type { GroupView, NextStep, Stage } from './stages/base'
import { exploreRunsOf } from './stages/evidence'

/**
 * The stage the work is at: the furthest active one (an optional stage left blocked
 * behind it does not hold the work back), else the first blocked, else the first pending. A
 * stage that only shows how something stands, such as the pull request, is never the one.
 */
export const currentStage = (stages: readonly Stage[]): Stage | undefined => {
  const work = stages.filter(stage => stage.isInfo !== true)

  return (
    [...work].reverse().find(stage => stage.state === 'active') ??
    work.find(stage => stage.state === 'blocked') ??
    work.find(stage => stage.state === 'pending')
  )
}

export const phaseOfStage = (stage: Stage | undefined): Phase => {
  switch (stage?.key) {
    case 'plan':
    case 'explore':
    case 'design':
    case 'propose':
    case 'apply':
    case 'archive':
      return stage.key
    // The ledgers keep the tokens of the review and the pull request under `review`.
    case 'verify':
    case 'pr':
      return 'review'
    default:
      return 'other'
  }
}

/** The label of a stage with its short state: the task count of Apply, or "in review". */
export const stageText = (stage: Stage): string =>
  stage.key === 'apply' && stage.note !== undefined ? `${stage.label} ${stage.note}` : stage.isInReview ? `${stage.label} in review` : stage.label

/**
 * The next step as the status line names it: its command, without the change it names last,
 * since the line begins with the change. Other arguments stay, such as a design's view.
 */
export const nextNote = (next: NextStep | undefined, change: string | undefined): string | undefined => {
  const text = next?.text.trim()
  if (text === undefined || text === '') {
    return undefined
  }
  const command = change !== undefined && text.endsWith(` ${change}`) ? text.slice(0, -change.length - 1).trimEnd() : text

  return `next ${command}`
}

export const statusLine = (
  snap: Snapshot | null,
  stages: readonly Stage[],
  views: readonly GroupView[],
  live: Live,
  next?: NextStep,
): string | undefined => {
  const note = nextNote(next, snap?.change || undefined)
  if (snap === null) {
    const design = live.designRuns.at(-1)
    const explore = exploreRunsOf(live, undefined).at(-1)
    const withNext = (line: string) => (note === undefined ? line : `${line} · ${note}`)
    if (explore !== undefined && (design === undefined || explore.at >= design.at)) {
      const topic = explore.topic.length > 48 ? `${explore.topic.slice(0, 47)}…` : explore.topic

      return withNext(`opsx explore${topic === '' ? '' : ` ${topic}`}`)
    }

    return design === undefined ? undefined : withNext(`opsx design ${design.view}`)
  }
  const stage = currentStage(stages)
  const running = views.find(view => view.state === 'running')
  const parts = [`opsx ${snap.change}`]
  if (snap.archivedAs !== undefined) {
    parts.push('archived')
  } else if (stage !== undefined) {
    parts.push(stageText(stage))
  }
  if (running !== undefined) {
    const tokens = running.agents.reduce((sum, agent) => sum + agentTokens(agent), 0)
    parts.push(`G${running.group.num} ▶ ${formatTokens(tokens)}`)
  }
  if (note !== undefined) {
    parts.push(note)
  }

  return parts.join(' · ')
}
