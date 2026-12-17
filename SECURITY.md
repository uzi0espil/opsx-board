# Security

## Report a vulnerability

Report it privately through
[private vulnerability reporting](https://github.com/uzi0espil/opsx-board/security/advisories/new).
Do not open a public issue for it.

Fixes go into the next release. Only the latest release gets fixes.

## What the plugin does in a session

The plugin runs inside the Claude Code session of the person who installs it. In that session it:

- reads the files of the OpenSpec root that `openspec context --json` resolves for the session:
  the repository the session works in, or the OpenSpec store that the repository names. It reads
  the OpenSpec changes, the schema, a `board.yaml`, and the files the `board.yaml` names. It
  reads a change also in another worktree of the root's repository, when that is not the
  session's own, where the session's own loop read or wrote a file of that change. It runs
  `git worktree list` in the root to know those worktrees, uses the path that git gives, and
  reads nothing in another folder, such as a clone or a download that the session looks into;
- reads `~/.claude/opsx-board/schemas/<schema>/board.yaml`, the person's own copy;
- writes token ledgers to `~/.claude/opsx-board/projects/<project>/ledgers/`, and reads the
  ledgers of the person's other sessions of the same project. A ledger also holds what its
  session does for the change now: the repository's folder name, the workflow command, the agent
  types with their task groups, and the tasks in progress. The board draws these names as text;
  a value with a line break, or longer than 200 characters, is left out. It copies the person's ledgers
  from `~/.claude/opsx-board/ledgers/`, where versions up to 0.2.0 kept them, and leaves a
  `MOVED.txt` there;
- runs `openspec`, `git`, `gh`, `glab`, and `clickup` in the session's working directory, or in
  the folder that holds the change: its OpenSpec root, or the worktree where the session works
  on it. On Windows, `openspec` runs through `cmd /c`, and not in a network folder
  (`\\server\share`), where `cmd` cannot start. Of the GitLab API, `glab api` makes GET requests
  only, and `clickup` runs `version` and `task view` only;
- learns the repository and the branch of a folder where the session or one of its subagents
  writes a file, through the engine and `git rev-parse --git-common-dir`. In another repository
  than the change's, on a branch of its own, it runs `git remote get-url origin` there, and `gh`
  or `glab` only when that remote's host is github.com, gitlab.com, or the host of the session's
  or the change's own repository: a repository that the session writes in cannot point a CLI at a
  host of its choosing. While the remote cannot be read, the board runs no CLI there and keeps
  what it read before. A ledger of another session of the same change may name such a folder;
  the board runs there only while the folder exists, else in the repository's main folder;
- calls two read tools of the session's Atlassian MCP server, `getAccessibleAtlassianResources`
  and `getJiraIssue`, for a `board.yaml` with a `jira` ref, and only when the person's
  permission rules allow the tool. It asks the rules first, so it opens no permission dialog;
- opens a URL, or a file of a listed type (HTML, PDF, image, Markdown, text, YAML, JSON), with
  the operating system's opener, when the person clicks it in the pane;
- registers a tool that agents call to report their task. The tool only updates the pane;
- fills the prompt with a slash command. It never runs the command.

Every change name passes a kebab-case check before it reaches a command line or a ledger path.
The patterns of a `board.yaml` must compile and have 300 characters or fewer.

## In scope

A repository, a change, or a `board.yaml` that makes the plugin:

- run a command, or a command with arguments, other than those above;
- call a tool other than those above, or one the person's permission rules do not allow;
- read or write a file outside the folders above;
- open a file of another type;
- hang or crash the session.

## Out of scope

A vulnerability of Claude Code, OpenSpec, `gh`, `glab`, `clickup`, `git`, or the Atlassian MCP
server itself. Report it to that project.
