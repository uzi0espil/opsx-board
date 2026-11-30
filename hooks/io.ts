// What a module of the board may do outside it: read a file, run a read command, and call a read
// tool of an MCP server. The engine's loader follows `$` only through calls it can resolve, so a
// module reached through an object (a provider) never takes `$`: it takes these functions, built
// here where `$` is spelled.
import type { EngineInterface, McpToolResult } from 'claude-code'

export type RunResult = Awaited<ReturnType<EngineInterface['process']['run']>>

export type { McpToolResult } from 'claude-code'

export type Io = {
  /** A file's text, or undefined when it cannot be read. */
  read(path: string): Promise<string | undefined>
  /** A command run by argv, with no shell; undefined when it cannot start. */
  run(argv: readonly string[], cwd: string, timeoutMs?: number): Promise<RunResult | undefined>
  /** The tools of the session's MCP servers, by their full names (`mcp__<server>__<tool>`); none when the list fails. */
  mcpTools(): Promise<string[]>
  /** Whether the person's permission rules allow a tool call now. A query: nothing runs, and no dialog opens. */
  isAllowed(tool: string, input: Record<string, unknown>): Promise<boolean>
  /** A tool of a connected MCP server, called with the session's connection. Rejects when the call cannot run. */
  callMcp(server: string, tool: string, args: Record<string, unknown>): Promise<McpToolResult>
}

// A function declaration: past an import, the loader follows `$` only into one.
export function ioOf($: EngineInterface): Io {
  return {
    read: path =>
      $.fs.read(path).then(
        text => (typeof text === 'string' ? text : undefined),
        () => undefined,
      ),
    run: (argv, cwd, timeoutMs = 20_000) => $.process.run(argv, { cwd, timeoutMs }).catch(() => undefined),
    mcpTools: () =>
      $.tool.list().then(
        tools => tools.flatMap(tool => (tool.mcp ? [tool.name] : [])),
        () => [],
      ),
    isAllowed: (tool, input) =>
      $.tool.check({ tool, input }).then(
        verdict => verdict.decision === 'allow',
        () => false,
      ),
    callMcp: (server, tool, args) => $.mcp.call(server, tool, args),
  }
}
