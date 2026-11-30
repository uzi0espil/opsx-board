import { describe, expect, test } from 'claude-code/testing'

import { planFiles, planItems, providerOf, readWorkItemRef } from '../hooks/providers'
import { clickupError, taskInfo, taskMark, taskRefs } from '../hooks/providers/clickup'
import { jiraError, jiraKeys, jiraMark, parseJiraIssue, resultJson, stripTags } from '../hooks/providers/jira'
import type { PlanHints, WorkItemRef } from '../types'
import { JIRA_401, JIRA_ISSUES, JIRA_PROPOSAL_MD } from './fixtures'

const mcpText = (body: string, isError = false) => ({ content: [{ type: 'text' as const, text: body }], isError })

const PLAN: PlanHints = {
  label: 'Plan',
  section: 'Planning Items',
  isBeforeExplore: false,
  refs: [
    { provider: 'file', pattern: 'WI-\\d+', file: 'docs/backlog.md', history: 'docs/backlog-done.md' },
    { provider: 'file', pattern: 'BUG-\\d+', file: 'docs/bugs.md' },
    { provider: 'github', isPrClosing: true },
  ],
}

describe('work-item providers', () => {
  test('a line belongs to the first provider that names an item in it, and an item shows once', async () => {
    const md = [
      '## Planning Items',
      '',
      '- [~] **WI-12 · CSV export** — see #12',
      '- #12 the export issue, and #12 again',
      '- [ ] **BUG-3 · Crash**',
      '- [ ] **WI-12 · CSV export** — named twice',
    ].join('\n')
    expect(planItems(md, PLAN).items.map(item => `${item.provider}:${item.id}`)).toEqual(['file:WI-12', 'github:#12', 'file:BUG-3'])
    // A provider without a ref names nothing.
    expect(planItems(md, { ...PLAN, refs: PLAN.refs.filter(ref => ref.provider !== 'github') }).items.map(item => item.id)).toEqual(['WI-12', 'BUG-3'])
  })

  test('board.yaml names a provider the board holds, and once when it allows one ref', async () => {
    const check = { warnings: [] as string[] }
    const before: WorkItemRef[] = [{ provider: 'github', isPrClosing: true }]
    expect(readWorkItemRef({ provider: 'linear', project: 'X' }, [], check, 'refs[0]')).toBeUndefined()
    expect(readWorkItemRef({ provider: 'github' }, before, check, 'refs[1]')).toBeUndefined()
    expect(readWorkItemRef({ pattern: 'WI-\\d+', file: 'docs/backlog.md' }, before, check, 'refs[2]')).toEqual({
      provider: 'file',
      pattern: 'WI-\\d+',
      file: 'docs/backlog.md',
      history: undefined,
    })
    expect(check.warnings).toEqual(['refs[0]: provider "linear" is not built in yet', 'refs[1]: only the first github reference counts'])
  })

  test('ClickUp tasks: the links of a list line, the mark of a status type, and what the CLI gives', async () => {
    expect(
      taskRefs('- [9aa1bb2cc](https://app.clickup.com/t/9aa1bb2cc), https://app.clickup.com/t/9015123/DEV-1234, again https://app.clickup.com/t/9aa1bb2cc'),
    ).toEqual(['9aa1bb2cc', 'DEV-1234'])
    expect(taskRefs('https://www.figma.com/design/abc and https://app.clickup.com/v/li/901518867446')).toEqual([])
    const plan: PlanHints = { label: 'ClickUp', section: 'References', isBeforeExplore: false, refs: [{ provider: 'clickup' }] }
    const md = '## References\n\n- **ClickUp Task:** [9aa1bb2cc](https://app.clickup.com/t/9aa1bb2cc)\nProse names https://app.clickup.com/t/9zz0zz0zz.\n'
    expect(planItems(md, plan).items).toEqual([
      { id: '9aa1bb2cc', title: 'ClickUp Task', provider: 'clickup', via: 'proposal', task: { url: 'https://app.clickup.com/t/9aa1bb2cc' } },
    ])
    expect(['open', 'custom', 'done', 'closed'].map(taskMark)).toEqual([' ', '~', 'x', 'x'])
    const json = { id: '9aa1bb2cc', name: 'Persist the label', status: { status: 'in review', type: 'custom' }, url: 'https://app.clickup.com/t/9aa1bb2cc' }
    expect(taskInfo(json)).toEqual({ ...json, status: 'in review', type: 'custom' })
    for (const odd of [null, [], { ...json, url: 'javascript:alert(1)' }, { ...json, status: 'done' }, { ...json, name: 7 }]) {
      expect(taskInfo(odd)).toBeUndefined()
    }
    expect(clickupError("authentication required. Run 'clickup auth login' to authenticate", 4)).toBe('clickup is not logged in: run clickup auth login')
    expect(clickupError('rate limited\nmore', 1)).toBe('clickup: rate limited')
    // board.yaml names one clickup ref, with an optional branch pattern.
    const check = { warnings: [] as string[] }
    expect(readWorkItemRef({ provider: 'clickup', branch: '^([0-9a-z]{9,13})_' }, [], check, 'refs[0]')).toEqual({ provider: 'clickup', branch: '^([0-9a-z]{9,13})_' })
    expect(readWorkItemRef({ provider: 'clickup' }, [{ provider: 'clickup' }], check, 'refs[1]')).toBeUndefined()
    expect(check.warnings).toEqual(['refs[1]: only the first clickup reference counts'])
  })

  test('Jira issues: the keys of a list line, the state of an issue, and what the server says', async () => {
    expect(jiraKeys('SHOP-12 and OPS-7, see https://example.atlassian.net/browse/OPS-7, then SHOP-12', ['SHOP', 'OPS'])).toEqual(['SHOP-12', 'OPS-7'])
    // Another project, a key inside a word, a key with a letter after it, a key 0, and lowercase.
    for (const value of ['UTF-8 and SHA-256', 'XSHOP-3', 'SHOP-3x', 'SHOP-0', 'shop-12']) {
      expect(jiraKeys(value, ['SHOP', 'OPS'])).toEqual([])
    }
    // A branch name may hold the key in lowercase, followed by more words.
    expect(jiraKeys('feature/shop-15-split-payments', ['SHOP'], true)).toEqual(['SHOP-15'])
    // A version is no key; a key at the end of a sentence is one.
    expect(jiraKeys('deps/bump-ops-1.4.2', ['OPS'], true)).toEqual([])
    expect(jiraKeys('See OPS-12.', ['OPS'])).toEqual(['OPS-12'])
    // A project key that is not one never reaches the pattern.
    expect(jiraKeys('A.B-1', ['A.B'])).toEqual([])

    // List lines only, with the text beside each key as its first title.
    const plan: PlanHints = { label: 'Tickets', section: 'Tickets', isBeforeExplore: false, refs: [{ provider: 'jira', projects: ['SHOP', 'OPS'], isBranch: true }] }
    expect(planItems(JIRA_PROPOSAL_MD, plan).items).toEqual([
      { id: 'SHOP-12', title: 'Pay in parts', provider: 'jira', via: 'proposal', jira: {} },
      { id: 'OPS-7', title: 'Rotate the payment keys', provider: 'jira', via: 'proposal', jira: {} },
      { id: 'SHOP-404', title: 'was removed', provider: 'jira', via: 'proposal', jira: {} },
    ])
    // A link to the issue keeps its text, which may hold the title.
    expect(planItems('## Tickets\n\n- [SHOP-12 Pay in parts](https://example.atlassian.net/browse/SHOP-12)\n', plan).items.map(item => item.title)).toEqual(['Pay in parts'])
    // The title loses the key alone, not the same letters inside a longer word.
    expect(planItems('## Tickets\n\n- SHOP-1 replaces XSHOP-15 and SHOP-1x\n', plan).items.map(item => item.title)).toEqual(['replaces XSHOP-15 and SHOP-1x'])

    // The raw Jira shape and a flat one.
    expect(parseJiraIssue(JIRA_ISSUES['SHOP-12'])).toEqual({
      summary: 'Pay in parts at checkout',
      status: 'In Progress',
      category: 'indeterminate',
      resolution: undefined,
      type: 'Story',
    })
    expect(parseJiraIssue(JIRA_ISSUES['SHOP-15'])).toMatchObject({ summary: 'Split the payment', status: 'To Do', category: 'new', type: 'Task' })
    expect(parseJiraIssue({ key: 'X-1' })).toBeUndefined()
    expect(parseJiraIssue('text')).toBeUndefined()
    const base = { summary: 's', status: 'Done' }
    expect(jiraMark({ ...base, category: 'done', resolution: 'Done' })).toBe('x')
    expect(jiraMark({ ...base, category: 'done', resolution: "Won't Do" })).toBe('-')
    expect(jiraMark({ ...base, category: 'done', resolution: 'Duplicate' })).toBe('-')
    expect(jiraMark({ ...base, status: 'In Review', category: 'indeterminate' })).toBe('~')
    expect(jiraMark({ ...base, status: 'Backlog', category: 'new' })).toBe(' ')
    // Without a category, the status name decides.
    expect(jiraMark({ summary: 's', status: 'Closed' })).toBe('x')
    expect(jiraMark({ summary: 's', status: 'In Progress' })).toBe('~')
    expect(jiraMark({ summary: 's', status: 'Open' })).toBe(' ')

    // The server's data wrapper, an HTTP status, and a refused call.
    expect(resultJson(mcpText('{"data":{"resources":[]}}'))).toEqual({ resources: [] })
    expect(resultJson(mcpText('{"key":"A-1"}'))).toEqual({ key: 'A-1' })
    expect(resultJson(mcpText('not json'))).toBeUndefined()
    expect(jiraError(mcpText(JIRA_401, true))).toBe('the Atlassian connector cannot read Jira (HTTP 401): reconnect it in /mcp')
    expect(jiraError(mcpText(JIRA_ISSUES['SHOP-404'] as string, true))).toBe('not found')
    expect(jiraError(mcpText('Rate limit reached\nretry later', true))).toBe('Rate limit reached')
    expect(jiraError(undefined, new Error("Claude requested permissions to use mcp__a__getJiraIssue, but you haven't granted it yet."))).toBe('not allowed')
    // Jira's own "no permission to see it" is not a refusal of the permission rules.
    expect(jiraError(undefined, new Error('Issue does not exist or you do not have permission to see it.'))).not.toBe('not allowed')
    // Tags go until none is left; the result is text, and a `<` without a `>` stays as written.
    expect(stripTags('<p>Pay <b>in</b> parts</p>')).toBe('Pay in parts')
    expect(stripTags('<<b>p>x</<i>p>')).toBe('p>xp>')
    expect(stripTags('a < b <script')).toBe('a < b <script')
    // The number of an issue key is no HTTP status.
    expect(jiraError(mcpText('Failed to fetch issue SHOP-401: 500 Internal error', true))).toBe('Failed to fetch issue SHOP-401: 500 Internal error')
    expect(jiraError(mcpText('Failed to fetch issue SHOP-404: 500 Internal error', true))).toBe('Failed to fetch issue SHOP-404: 500 Internal error')
    // Only a missing issue is "not found": a site, a cloud id, or a tool not found is a failure to warn about.
    expect(jiraError(mcpText(JSON.stringify({ error: true, message: 'Failed to fetch issue: 404 Issue does not exist', statusCode: 404 }), true))).toBe('not found')
    for (const message of ['Tool getJiraIssue not found', 'Failed to fetch issue SHOP-12: 404 Cloud id not found', 'Site not found']) {
      expect(jiraError(mcpText(message, true))).toBe(message)
    }
  })

  test('a jira ref of board.yaml: its projects, a site, and the branch flag', async () => {
    const check = { warnings: [] as string[] }
    expect(readWorkItemRef({ provider: 'jira', projects: ['SHOP', 'ops', 'OPS'], site: 'example.atlassian.net', branch: false }, [], check, 'refs[0]')).toEqual({
      provider: 'jira',
      projects: ['SHOP', 'OPS'],
      site: 'example.atlassian.net',
      isBranch: false,
    })
    expect(readWorkItemRef({ provider: 'jira', projects: 'SHOP' }, [], check, 'refs[1]')).toEqual({ provider: 'jira', projects: ['SHOP'], site: undefined, isBranch: true })
    expect(readWorkItemRef({ provider: 'jira', projects: ['SHOP'] }, [{ provider: 'jira', projects: ['OPS'], isBranch: true }], check, 'refs[2]')).toBeUndefined()
    // A site that is not the host of an Atlassian Cloud site, or no project, never reaches the server.
    expect(readWorkItemRef({ provider: 'jira', projects: ['SHOP'], site: 'https://evil.example/x' }, [], check, 'refs[3]')).toBeUndefined()
    expect(readWorkItemRef({ provider: 'jira' }, [], check, 'refs[4]')).toBeUndefined()
    for (const site of ['login-atlassian.example', 'example.atlassian.net.evil.example', 'a.b.atlassian.net', 'atlassian.net']) {
      expect(readWorkItemRef({ provider: 'jira', projects: ['SHOP'], site }, [], { warnings: [] }, 'refs[5]')).toBeUndefined()
    }
    expect(check.warnings).toEqual([
      'refs[0]: "ops" is not a Jira project key',
      'refs[2]: only the first jira reference counts',
      'refs[3]: site "https://evil.example/x" is not the host of an Atlassian Cloud site, such as example.atlassian.net',
      'refs[4]: a jira reference needs projects, such as [SHOP]',
    ])
  })

  test('the files whose edits change the items, and the provider of an item written before items named theirs', async () => {
    expect(planFiles(PLAN)).toEqual(['docs/backlog.md', 'docs/backlog-done.md', 'docs/bugs.md'])
    expect(planFiles(undefined)).toEqual([])
    expect(providerOf({ id: '#12', title: '', issue: { number: 12 } })).toBe('github')
    expect(providerOf({ id: 'WI-1', title: '', file: 'docs/backlog.md' })).toBe('file')
  })
})
