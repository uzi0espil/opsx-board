// The `jira` provider: Jira issues as work items. The proposal section and the branch name hold
// their keys (`SHOP-12`), for the projects board.yaml names. The Atlassian MCP server of the
// session gives each issue's summary and status, and a click shows its description in the
// reader. Without the server, an issue is a link to its page once the board knows the site. It
// calls two read tools only, getAccessibleAtlassianResources and getJiraIssue, and only when the
// person's permission rules allow them: it asks first, so a refresh never opens a dialog.
// board.yaml chooses the projects and the site, never a server or a tool.
import type { ItemVia, JiraRef, PlanningItem, ReaderDoc } from '../../types'
import { asString, asStrings, isDoc } from '../check'
import type { Check, Doc } from '../check'
import type { McpToolResult } from '../io'
import { isListLine } from '../parse'
import type { Collected, Io, Opened, ProviderContext, WorkItemProvider } from './base'

/** How long the state of an issue stays fresh before the server reads it again. */
export const ISSUE_MS = 120_000
/**
 * How long a failed read stays fresh: an issue, or a site the board could not resolve. Shorter
 * than the git refresh (30 s), so a refresh soon after the person fixes the cause reads again,
 * and a burst of refreshes does not call the server each time.
 */
export const FAILED_MS = 20_000
/** How long the board keeps the site it resolved: the connector may reach another site later. */
export const SITE_MS = 600_000
/** How long the board keeps the server it found. */
const SERVER_MS = 60_000
/** The most issues one change shows: each one costs a call. */
export const MAX_ISSUES = 12
/** Each warning of this provider starts with this, so a refresh can replace them. */
export const JIRA_WARNING = 'Jira: '
export const GET_ISSUE = 'getJiraIssue'
export const RESOURCES = 'getAccessibleAtlassianResources'
/** How an error of the connector's sign-in starts (HTTP 401 or 403): the site it read may be another one now. */
const CANNOT_READ = 'the Atlassian connector cannot read Jira (HTTP'
const FIELDS = ['summary', 'status', 'resolution', 'issuetype']

// ── the keys a line names ───────────────────────────────────────────────────

/** A Jira project key: an uppercase letter, then 1 to 9 uppercase letters, digits, or `_`. */
export const isProjectKey = (key: string): boolean => /^[A-Z][A-Z0-9_]{1,9}$/.test(key)

/**
 * The host of an Atlassian Cloud site, such as `example.atlassian.net`: no scheme, no path, and
 * no port. The link of each issue opens on it, so a board.yaml cannot send a click elsewhere.
 */
export const isSiteName = (site: string): boolean => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.atlassian\.net$/i.test(site)

/** An issue key, such as `SHOP-12`. */
const isIssueKey = (key: string): boolean => /^[A-Z][A-Z0-9_]{1,9}-[1-9]\d{0,8}$/.test(key)

/** The page of an issue on a site. */
export const browseUrl = (site: string, key: string): string => `https://${site}/browse/${key}`

/**
 * The issue keys of the projects that a text names, in their order and each once. A key in a
 * browse URL counts. `isLoose` also reads a lowercase key, as a branch name can hold one.
 */
export const jiraKeys = (text: string, projects: readonly string[], isLoose = false): string[] => {
  const valid = projects.filter(isProjectKey)
  if (valid.length === 0) {
    return []
  }
  const pattern = new RegExp(`(?<![A-Za-z0-9])(?:${valid.join('|')})-[1-9]\\d{0,8}(?![A-Za-z0-9_]|\\.\\d)`, isLoose ? 'gi' : 'g')

  return [...new Set([...text.matchAll(pattern)].map(match => match[0].toUpperCase()))]
}

const BROWSE_LINK = /\[([^\]]*)\]\(\s*https?:\/\/[^)\s]*\/browse\/[^)\s]*\s*\)/g
const BROWSE_URL = /https?:\/\/\S+\/browse\/\S+/g

/** The key where it stands alone, as `jiraKeys` finds it: not the same letters inside a longer word. */
const keyPattern = (key: string): RegExp => new RegExp(`(?<![A-Za-z0-9])${key}(?![A-Za-z0-9_]|\\.\\d)`, 'g')

/**
 * What a line says beside the one key it names: its text without the list marker, the key, its
 * URL, and bold marks. A link to the issue keeps its text, which may hold the title.
 */
const keyTitle = (line: string, keys: readonly string[]): string =>
  keys.length !== 1 || keys[0] === undefined
    ? ''
    : line
        .replace(BROWSE_LINK, '$1')
        .replace(BROWSE_URL, '')
        .replace(keyPattern(keys[0]), '')
        .replace(/^\s*(?:[-*+]|\d{1,9}[.)])\s*(?:\[[^\]]?\]\s*)?/, '')
        .replace(/\*\*|__/g, '')
        .replace(/^[\s·—–:-]+|[\s·—–:-]+$/g, '')
        .slice(0, 120)

const issueItem = (key: string, title: string, via: ItemVia): PlanningItem => ({ id: key, title, provider: 'jira', via, jira: {} })

// ── the server, the site, and the state of each issue ───────────────────────

export type JiraInfo = { summary: string; status: string; category?: string; resolution?: string; type?: string }
type Fetched = { at: number; info?: JiraInfo; error?: string }
type Site = { at: number; server: string; cloudId?: string; host?: string; error?: string }

// Per session: the server, the site, and what the server last gave for each issue.
let serverCache: { at: number; name?: string } | undefined
let siteCache: Site | undefined
const fetched = new Map<string, Fetched>()

/**
 * A text without its HTML tags. The board draws the result as text or markdown, never as HTML,
 * so this makes Jira's HTML readable and guards nothing. It repeats the replace until nothing
 * changes, the form that leaves no tag a second pass would take; a `<` with no `>` after it
 * stays as written.
 */
export const stripTags = (html: string): string => {
  let text = html
  let before: string
  do {
    before = text
    text = text.replace(/<[^>]*>/g, '')
  } while (text !== before)

  return text
}

/** Whether a cached read is still fresh: one with an error for FAILED_MS, else for `ms`. */
const isFresh = (entry: { at: number; error?: string }, now: number, ms: number): boolean =>
  now - entry.at < (entry.error === undefined ? ms : FAILED_MS)

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined)
const nameOf = (value: unknown): string | undefined =>
  text(value) ?? (isDoc(value) ? (text(value['displayName']) ?? text(value['name'])) : undefined)

/** The MCP server that has the Jira read tool, found by the tool's name: one that also lists the sites first. */
async function jiraServer(io: Io, now: number): Promise<string | undefined> {
  if (serverCache === undefined || now - serverCache.at > SERVER_MS) {
    const tools = await io.mcpTools()
    const names = tools.flatMap(tool => {
      const server = new RegExp(`^mcp__(.+)__${GET_ISSUE}$`).exec(tool)?.[1]

      return server === undefined ? [] : [server]
    })
    const withSites = names.find(name => tools.includes(`mcp__${name}__${RESOURCES}`))
    serverCache = { at: now, name: withSites ?? names[0] }
  }

  return serverCache.name
}

const isAllowed = (io: Io, server: string, tool: string, input: Doc): Promise<boolean> => io.isAllowed(`mcp__${server}__${tool}`, input)

/** The JSON of a tool result: the Atlassian server wraps it in `data`. */
export const resultJson = (result: McpToolResult): unknown => {
  const body = result.content.find(block => block.type === 'text')
  const raw = body !== undefined && 'text' in body && typeof body.text === 'string' ? body.text : undefined
  if (raw === undefined) {
    return result.structuredContent
  }
  try {
    const json = JSON.parse(raw) as unknown

    return isDoc(json) && 'data' in json ? json['data'] : json
  } catch {
    return undefined
  }
}

/** What a failed call says, in a few words. The server can return a whole HTML page. */
export const jiraError = (result: McpToolResult | undefined, thrown?: unknown): string => {
  if (result === undefined) {
    const message = String(thrown ?? 'the call failed')

    return /haven't granted|not granted|requested permissions? to use/i.test(message) ? 'not allowed' : (message.split(/\r?\n/)[0]?.slice(0, 100) ?? 'the call failed')
  }
  const body = result.content.find(block => block.type === 'text')
  let message = body !== undefined && 'text' in body && typeof body.text === 'string' ? body.text : ''
  let status: number | undefined
  try {
    const json = JSON.parse(message) as unknown
    if (isDoc(json)) {
      message = text(json['message']) ?? message
      status = typeof json['statusCode'] === 'number' ? json['statusCode'] : undefined
    }
  } catch {
    // A plain text error.
  }
  const first = message.split(/\r?\n/)[0] ?? ''
  status ??= Number(/(?<![\w-])(401|403|404)\b/.exec(first)?.[1] ?? NaN) || undefined
  if (status === 401 || status === 403) {
    return `${CANNOT_READ} ${status}): reconnect it in /mcp`
  }
  // Jira says so of an issue that is gone, or that the person may not see.
  const isIssue = /\bissue\b/i.test(first) && !/\b(site|cloud|tool|resource)\b/i.test(first)
  if (/issue does not exist/i.test(first) || (isIssue && (status === 404 || /not found/i.test(first)))) {
    return 'not found'
  }
  const line = stripTags(first).trim()

  return line === '' ? 'the call failed' : line.slice(0, 100)
}

/**
 * After a read of an issue that the connector may not make (HTTP 401 or 403), the board forgets
 * the site it resolved: the connector may reach another site now, so the next read lists them again.
 */
const forgetSiteOn = (cloudId: string, result: McpToolResult | undefined, thrown: unknown): void => {
  if ((result === undefined || result.isError) && siteCache?.cloudId === cloudId && jiraError(result, thrown).startsWith(CANNOT_READ)) {
    siteCache = undefined
  }
}

const CATEGORY: Record<string, string> = { 'to do': 'new', new: 'new', 'in progress': 'indeterminate', indeterminate: 'indeterminate', done: 'done' }

/** The issue of a result: the raw Jira shape, a flat one, or either inside `issue`. */
const issueOf = (json: unknown): Doc | undefined => {
  const issue = isDoc(json) && isDoc(json['issue']) ? json['issue'] : json

  return isDoc(issue) ? (isDoc(issue['fields']) ? issue['fields'] : issue) : undefined
}

/** The summary, the state, and the type of an issue; anything else is none. */
export const parseJiraIssue = (json: unknown): JiraInfo | undefined => {
  const fields = issueOf(json)
  if (fields === undefined) {
    return undefined
  }
  const status = fields['status']
  const summary = text(fields['summary'])
  const statusName = nameOf(status)
  if (summary === undefined || statusName === undefined) {
    return undefined
  }
  const rawCategory = isDoc(status) && isDoc(status['statusCategory']) ? status['statusCategory'] : fields['statusCategory']
  const categoryName = isDoc(rawCategory) ? (text(rawCategory['key']) ?? text(rawCategory['name'])) : text(rawCategory)

  return {
    summary,
    status: statusName,
    category: categoryName === undefined ? undefined : CATEGORY[categoryName.toLowerCase()],
    resolution: nameOf(fields['resolution']),
    type: nameOf(fields['issuetype'] ?? fields['issueType']),
  }
}

/** The checkbox mark of a state: to do `[ ]`, in progress `[~]`, done `[x]`, closed without the work `[-]`. */
export const jiraMark = (info: JiraInfo): string => {
  const category =
    info.category ?? (/^(done|closed|resolved)$/i.test(info.status) ? 'done' : /progress|review|testing/i.test(info.status) ? 'indeterminate' : 'new')
  if (category === 'done') {
    return info.resolution !== undefined && /won.?t|not (a bug|planned)|duplicate|cannot|declined|obsolete|rejected|invalid/i.test(info.resolution) ? '-' : 'x'
  }

  return category === 'indeterminate' ? '~' : ' '
}

/**
 * The site of the issues: the one board.yaml names, else the only Jira site the connector
 * reaches. The board keeps a resolved site for SITE_MS, and a site it could not resolve for
 * FAILED_MS. A tool the rules do not allow yet is asked about again at each refresh.
 */
async function siteOf(io: Io, server: string, hint: string | undefined, now: number): Promise<Site> {
  if (hint !== undefined) {
    return { at: now, server, cloudId: hint, host: hint }
  }
  if (siteCache?.server === server && isFresh(siteCache, now, SITE_MS)) {
    return siteCache
  }
  if (!(await isAllowed(io, server, RESOURCES, {}))) {
    // The check calls nothing, so the board keeps no answer: it calls the tool once the rules allow it.
    return { at: now, server, error: `allow mcp__${server}__${RESOURCES} in the permission rules, or name the site in board.yaml` }
  }
  let result: McpToolResult | undefined
  let thrown: unknown
  try {
    result = await io.callMcp(server, RESOURCES, {})
  } catch (error) {
    thrown = error
  }
  const json = result !== undefined && !result.isError ? resultJson(result) : undefined
  const resources = (isDoc(json) && Array.isArray(json['resources']) ? json['resources'] : Array.isArray(json) ? json : []).filter(
    (resource): resource is Doc =>
      isDoc(resource) &&
      (!Array.isArray(resource['products']) || resource['products'].some(product => isDoc(product) && product['id'] === 'jira')),
  )
  const host = (resource: Doc) => /^https:\/\/([^/\s]+)\/?$/.exec(text(resource['url']) ?? '')?.[1]
  const only = resources.length === 1 ? resources[0] : undefined
  const onlyHost = only === undefined ? undefined : host(only)
  // A site read before stands while a new read of the sites fails, so the rows keep their states;
  // the error makes the board read the sites again after FAILED_MS.
  const before = siteCache?.server === server && siteCache.cloudId !== undefined ? siteCache : undefined
  const site: Site =
    result === undefined || result.isError
      ? { ...before, at: now, server, error: jiraError(result, thrown) }
      : only === undefined
        ? {
            at: now,
            server,
            error: resources.length === 0 ? 'the connector reaches no Jira site' : 'the connector reaches several Jira sites: name one with site in board.yaml',
          }
        : { at: now, server, cloudId: text(only['cloudId']) ?? text(only['id']) ?? onlyHost, host: onlyHost !== undefined && isSiteName(onlyHost) ? onlyHost : undefined }
  siteCache = site

  return site
}

/**
 * An issue's summary and state; a fresh one comes from the cache, and a failed read is fresh for
 * FAILED_MS only. The board asks the permission rules about each call, with the input it sends,
 * and calls nothing they do not allow. A failed read keeps the state the issue had, with its
 * error, so the row stays and a warning says why; an issue the server cannot find has no state.
 */
async function fetchIssue(io: Io, server: string, cloudId: string, key: string, now: number): Promise<Fetched> {
  const cacheKey = `${server}|${cloudId}|${key}`
  const known = fetched.get(cacheKey)
  if (known !== undefined && isFresh(known, now, ISSUE_MS)) {
    return known
  }
  const input = { cloudId, issueIdOrKey: key, fields: FIELDS }
  if (!(await isAllowed(io, server, GET_ISSUE, input))) {
    // Not kept: the rules may allow it at the next refresh.
    return { at: now, error: `allow mcp__${server}__${GET_ISSUE} in the permission rules to show the issue states` }
  }
  let result: McpToolResult | undefined
  let thrown: unknown
  try {
    result = await io.callMcp(server, GET_ISSUE, input)
  } catch (error) {
    thrown = error
  }
  forgetSiteOn(cloudId, result, thrown)
  const info = result !== undefined && !result.isError ? parseJiraIssue(resultJson(result)) : undefined
  const error = info !== undefined ? undefined : result !== undefined && !result.isError ? 'the server gave no issue' : jiraError(result, thrown)
  const entry: Fetched = { at: now, info: info ?? (error === 'not found' ? undefined : known?.info), error }
  fetched.set(cacheKey, entry)

  return entry
}

// ── an issue in the reader ──────────────────────────────────────────────────

const VIA_TEXT: Record<ItemVia, string> = {
  proposal: 'the proposal names it',
  branch: 'the branch name names it',
  pr: 'the pull request names it',
}

const MAX_BODY = 20_000

/**
 * A description as text: Jira gives HTML for a body that markdown cannot hold (a panel, a
 * mention, an image), so its tags become line breaks and list marks.
 */
const bodyText = (body: string): string =>
  !/<\/?(p|div|br|ul|ol|li|h\d|table|span|a)\b[^>]*>/i.test(body)
    ? body
    : stripTags(
        body
          .replace(/<br\s*\/?>|<\/(p|div|h\d|tr|table|ul|ol)>/gi, '\n')
          .replace(/<li[^>]*>/gi, '- ')
          .replace(/<\/li>/gi, '\n'),
      )
        .replace(/&nbsp;/g, ' ')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&')
        .replace(/\n{3,}/g, '\n\n')
        .trim()

/** An issue for the reader: its state, type, and people, then its description. */
const issueDoc = (item: PlanningItem, json: unknown, info: JiraInfo, url: string | undefined): Omit<ReaderDoc, 'from'> => {
  const fields = issueOf(json) ?? {}
  const description = fields['description']
  const body = typeof description === 'string' ? bodyText(description.trim()) : description === undefined || description === null ? '' : undefined
  const assignee = nameOf(fields['assignee'])
  const reporter = nameOf(fields['reporter'])
  const head = [
    `**${info.status}**${info.resolution === undefined ? '' : ` (${info.resolution})`}`,
    info.type,
    assignee === undefined ? undefined : `assigned to ${assignee}`,
    reporter === undefined ? undefined : `reported by ${reporter}`,
    VIA_TEXT[item.via ?? 'proposal'],
  ].filter((part): part is string => part !== undefined)
  const shown =
    body === undefined
      ? '_The description is in a format the board cannot show. Open the issue._'
      : body === ''
        ? '_No description._'
        : body.length > MAX_BODY
          ? `${body.slice(0, MAX_BODY)}\n\n_… the rest is in Jira._`
          : body

  return { title: `${item.id} · ${info.summary}`, text: [head.join(' · '), '', '---', '', shown].join('\n'), url }
}

// ── the provider ────────────────────────────────────────────────────────────

/** The items with the keys of the branch after the others, unless the proposal names them already. */
const withBranchKeys = (items: readonly PlanningItem[], branch: string | undefined, ref: JiraRef | undefined): PlanningItem[] => {
  const rest = items.filter(item => item.via !== 'branch')
  const keys = ref?.isBranch === true && branch !== undefined ? jiraKeys(branch, ref.projects, true) : []

  return [...rest, ...keys.filter(key => !rest.some(item => item.id === key)).map(key => issueItem(key, '', 'branch'))]
}

/** The items as the board shows them with no state: links once the site is known, else `[?]`. */
const stateless = (items: readonly PlanningItem[], site: string | undefined): PlanningItem[] =>
  items.map(item => ({
    ...item,
    mark: undefined,
    note: undefined,
    jira: { url: site === undefined ? item.jira?.url : browseUrl(site, item.id) },
    isLink: site !== undefined || item.jira?.url !== undefined ? true : undefined,
  }))

export const jiraProvider: WorkItemProvider<JiraRef> = {
  name: 'jira',
  isMany: false,
  readsGit: true,
  warningPrefix: JIRA_WARNING,

  /** The project keys, an optional site, and whether the branch name counts. */
  ref(doc: Doc, check: Check, where: string): JiraRef | undefined {
    const projects = asStrings(doc['projects'])
    const wrong = projects.find(project => !isProjectKey(project))
    if (wrong !== undefined) {
      check.warnings.push(`${where}: "${wrong}" is not a Jira project key`)
    }
    const valid = projects.filter(isProjectKey)
    if (valid.length === 0) {
      check.warnings.push(`${where}: a jira reference needs projects, such as [SHOP]`)

      return undefined
    }
    const site = asString(doc['site'])
    if (site !== undefined && !isSiteName(site)) {
      check.warnings.push(`${where}: site "${site}" is not the host of an Atlassian Cloud site, such as example.atlassian.net`)

      return undefined
    }
    const branch = doc['branch']
    if (branch !== undefined && typeof branch !== 'boolean') {
      check.warnings.push(`${where}: branch must be true or false`)
    }

    return { provider: 'jira', projects: valid, site, isBranch: branch !== false }
  },

  /** Each list item gives the keys of the projects it names, also in a browse URL; a prose line names none. */
  itemsOfLine(line: string, refs: readonly JiraRef[]): PlanningItem[] {
    const projects = refs[0]?.projects ?? []
    if (!isListLine(line) || projects.length === 0) {
      return []
    }
    const keys = jiraKeys(line, projects)

    return keys.map(key => issueItem(key, keyTitle(line, keys), 'proposal'))
  },

  files: () => [],

  /**
   * The issues the proposal names, then those the branch names. With the Atlassian server, each
   * gets its summary, its status, and a mark; without it, each is a link once the site is known.
   */
  async collect(io: Io, proposal: readonly PlanningItem[], refs: readonly JiraRef[], context: ProviderContext): Promise<Collected> {
    const ref = refs[0]
    const items = withBranchKeys(proposal, context.branch, ref)
    const warnings: string[] = []
    if (items.length > MAX_ISSUES) {
      warnings.push(`${JIRA_WARNING}the board shows the first ${MAX_ISSUES} of ${items.length} issues`)
    }
    const shown = items.slice(0, MAX_ISSUES)
    if (shown.length === 0) {
      return { items: [], warnings }
    }
    const server = await jiraServer(io, context.now)
    if (server === undefined) {
      if (ref?.site === undefined) {
        warnings.push(`${JIRA_WARNING}connect the Atlassian connector to show the issue states, or name the site in board.yaml to link them`)
      }

      return { items: stateless(shown, ref?.site), warnings }
    }
    const site = await siteOf(io, server, ref?.site, context.now)
    if (site.cloudId === undefined) {
      return { items: stateless(shown, site.host), warnings: [...warnings, `${JIRA_WARNING}${site.error ?? 'no site'}`] }
    }
    const cloudId = site.cloudId
    const results = await Promise.all(shown.map(item => fetchIssue(io, server, cloudId, item.id, context.now)))
    const errors = new Set<string>()
    const read = shown.map((item, index): PlanningItem => {
      const result = results[index]
      const info = result?.info
      const url = site.host === undefined ? undefined : browseUrl(site.host, item.id)
      if (result?.error !== undefined && result.error !== 'not found') {
        errors.add(result.error)
      }
      if (info !== undefined) {
        return { ...item, title: info.summary, mark: jiraMark(info), note: info.status, jira: { url }, isLink: undefined }
      }
      if (result?.error === 'not found') {
        // The title the proposal gave it stays; an issue with none, as the branch names it, says so instead.
        const isTitled = item.title !== ''

        return { ...item, title: isTitled ? item.title : 'not found in Jira', mark: undefined, note: isTitled ? 'not found in Jira' : undefined, jira: { url }, isLink: undefined }
      }

      return stateless([item], site.host)[0] ?? item
    })

    return { items: read, warnings: [...warnings, ...[...errors].map(error => `${JIRA_WARNING}${error}`)] }
  },

  /** The issue as the server reads it now, in the reader; else its page in the browser, once the site is known. */
  async open(io: Io, item: PlanningItem, refs: readonly JiraRef[], context: ProviderContext): Promise<Opened> {
    const key = item.id
    const site = refs[0]?.site
    const known = item.jira?.url ?? (site === undefined ? undefined : browseUrl(site, key))
    const linkOr = (why: string, url = known): Opened => (url !== undefined ? { url, what: `Jira issue ${key}` } : { doc: { title: key, text: why } })
    if (!isIssueKey(key)) {
      return { doc: { title: key, text: `${key} is not a Jira issue key.` } }
    }
    const server = await jiraServer(io, context.now)
    if (server === undefined) {
      return linkOr(`No connected MCP server has the tool ${GET_ISSUE}. Connect the Atlassian connector, or name the site in board.yaml to open the issue in the browser.`)
    }
    const resolved = await siteOf(io, server, site, context.now)
    const url = known ?? (resolved.host === undefined ? undefined : browseUrl(resolved.host, key))
    if (resolved.cloudId === undefined) {
      return linkOr(`Cannot read ${key}: ${resolved.error ?? 'no site'}.`, url)
    }
    const input = { cloudId: resolved.cloudId, issueIdOrKey: key, view: 'evidence', responseContentFormat: 'markdown' }
    if (!(await isAllowed(io, server, GET_ISSUE, input))) {
      return linkOr(`Allow mcp__${server}__${GET_ISSUE} in the permission rules to read ${key} here.`, url)
    }
    let result: McpToolResult | undefined
    let thrown: unknown
    try {
      result = await io.callMcp(server, GET_ISSUE, input)
    } catch (error) {
      thrown = error
    }
    forgetSiteOn(resolved.cloudId, result, thrown)
    if (result === undefined || result.isError) {
      return linkOr(`Cannot read ${key}: ${jiraError(result, thrown)}.`, url)
    }
    const json = resultJson(result)
    const info = parseJiraIssue(json)
    if (info === undefined) {
      return linkOr(`The server gave a shape the board does not know for ${key}.`, url)
    }

    return { doc: issueDoc(item, json, info, url) }
  },
}

