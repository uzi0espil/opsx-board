# The board in detail

[← README](../README.md) · [board.yaml](board-yaml.md)

The examples on this page use the example of [board.yaml](board-yaml.md#add-stages-with-boardyaml): a
Plan stage of backlog items (`WI-12`), a Design stage of a `/designer` command, and a review
agent, labeled Review.

- [Where the pane sits](#where-the-pane-sits)
- [Which change the pane shows](#which-change-the-pane-shows)
- [Where the board reads the change](#where-the-board-reads-the-change)
- [Stages](#stages)
- [Clicks](#clicks)
- [The reader](#the-reader)
- [Apply run](#apply-run)
- [Next](#next)
- [Progress report tool](#progress-report-tool)
- [Tokens](#tokens)
- [What the board reads](#what-the-board-reads)

## Where the pane sits

Claude Code places the pane:

- docked beside the transcript, in the fullscreen layout from 110 columns;
- inline above the prompt, in a narrower terminal or on the main screen (`CLAUDE_CODE_NO_FLICKER=0`,
  tmux by default).

A workflow command opens the pane by itself from 144 columns, or from 110 once you have opened it
with `/opsx-board`. In a narrower terminal, `/opsx-board` opens it.

Claude Code seats a pane when it opens it. When a terminal that was too narrow widens to 110
columns in the fullscreen layout, the board closes its pane and opens it again, so that it docks
beside the transcript.

Close the pane with the `✕` on its frame, or with `/opsx-board close`. `/opsx-board` runs at once,
also while Claude works: it does not wait for the turn to end. On the main screen, the pane
stays inline at every width, and Claude Code takes no mouse click, so the `✕` does not answer.
There, close it with `/opsx-board close`, or focus it with `ctrl+x tab` and close it with
`ctrl+x x`. When `/opsx-board` opens the pane on the main screen, its answer says so.

## Which change the pane shows

Each session follows its own change. These bind it:

- The change that an `/opsx:*` command names, such as `/opsx:propose csv-export`. Also
  `/opsx-board <change>`, which pins the pane to the change until `/opsx-board auto`. It pins
  only a change of the session's OpenSpec root, active or archived, or one that the session read
  or wrote in another folder. For another name it pins nothing
  and names the changes that the name may mean, such as `Did you mean csv-export?`, else the
  active changes.
- The change that the session creates: an `openspec new change <name>` that it runs, as
  `/opsx:propose` and `/opsx:new` do. This binds also when the command named no change, such as
  a `/opsx:propose` that the model runs with a sentence. A pinned change stays.
- Until one of those binds, the only active change in the OpenSpec root, else the change that
  the branch of the session's folder names, else the change that the branch of the root names.
- While the session has no change yet, the first change that it writes a file in, also in
  another folder, such as a worktree of a store. A file written in another change later moves
  nothing.
- The change picked in the pane.

The pane lists the active changes to pick from, newest first. Each row shows the tasks of the
change, as a glyph (`○` none done, `◐` some, `✔` all) and a count such as `3/9`, and how long ago
its folder, proposal, or tasks changed, such as `2h ago`. A change without tasks shows its age
only. A search field above the list narrows it to the changes whose name holds every word typed,
in any case, and Enter picks the first of them. Without a search, the list shows the 12 newest.

The typeahead of the prompt completes change names. After `/opsx-board`, it offers `auto`,
`close`, the active changes, and the archived changes. After `/opsx:continue`, `/opsx:apply`,
`/opsx:verify`, `/opsx:sync`, and `/opsx:archive`, it offers the active changes. It lists up to 8
names that hold the word typed, in any case, those that start with it first. It offers nothing
before the first letter of the name, and nothing after `/opsx:explore`, whose argument is mostly a
topic.

The board reads the OpenSpec root of the folder that the session works in, and it follows the
session into a worktree and out of it. A session can leave a worktree that still holds the bound
change, for a folder without that change. Then the board keeps reading the change in the
worktree. When the session leaves a worktree that it removed, the board reads the change in the
new folder, also from the archive there.

## Where the board reads the change

The board reads the changes in the OpenSpec root of the session's folder, as
`openspec context --json` resolves it. OpenSpec 1.14 and later have this command. The root is:

1. The nearest folder, the session's own or one above it, whose `openspec/` holds `specs/` or
   `changes/`. A session in `packages/app` reads the `openspec/` of its repository.
2. Else the store that the nearest `openspec/config.yaml` names with `store: <id>`. A store is a
   folder that OpenSpec registers by an id. This fits a home repository that holds the changes,
   specs, skills, and commands of a set of services, each in its own repository: the
   repository of each service names the store in its `openspec/config.yaml`.
3. Else the store that the global OpenSpec config names as `defaultStore`.

With an older `openspec`, the board reads the session's folder, as before. When `openspec`
gives no answer, such as on a timeout, the board keeps the root it found before.

The default store is the root of every folder without OpenSpec. So there the board binds no
change by itself, by the only active change or by the branch: it offers the store's active
changes to pick, and binds one when a workflow command names it, or when the session creates
or writes it.

When the root is another folder than the session's, the pane shows where it reads, under the
change: `openspec: store shop-specs · /dev/shop-specs` for a store, else `openspec: <folder>`.
When OpenSpec finds no root, such as in a folder outside any repository while stores are
registered, the pane says so in OpenSpec's words, with the fix that OpenSpec gives.

The board asks OpenSpec again when a workflow command or `/opsx-board` runs, when the session
runs `openspec store`, `openspec config`, or `openspec init`, and when it writes an
`openspec/config.yaml`. A store set up during the session then shows without a restart.

A change of a store can be in work in another worktree of the store's repository, such as one
made for the change. When the session reads or writes a file of a change there,
`<folder>/openspec/changes/<change>/...`, the board reads that change in that folder for as long
as the folder holds it. These rules keep it to that case:

- The folder stands where the root stands in its own worktree, such as `planning/` below the
  top of each worktree, and `git worktree list`, run in the root, names that worktree. The
  board reads nothing in a clone or a download that the session looks into, and runs nothing
  there.
- The root's repository is not the session's own, by git: a service repository cloned inside
  the folder of its store is one of its own. In its own repository the board follows the
  session into a worktree by its folder, so a read of a subagent's worktree moves nothing.
- Only the session's own tool calls count, and only those that ran: a call that the person
  refused counts not. A subagent may work in a worktree of its own.
- When the session moves to another folder, or the root moves, those folders count no longer.

The branch and the commits come from the repository of the folder that holds the change: the
store, for a change in a store. The PR stage shows the pull request of that repository, and of
each other repository where the change's sessions work: see
[Pull requests in several repositories](#pull-requests-in-several-repositories).

## Stages

Explore and Design can run before a change exists. Then the pane shows the stage rail, the
explored topics with the tokens spent on them, and the design views. When `/opsx:propose <name>`
runs later in the same session, the pane binds the change and moves the explored topics and the
tokens into it. The session explores while `/opsx:explore` is its last workflow command. An
explore argument binds the pane only when it names an active change. An archived change binds
only through `/opsx-board <change>`.

A session explores in the context of the change that it is bound to. In a folder with exactly
one active change, the session binds that change by itself, so its explore tokens count for that
change.

Propose and Design stay active until the next step starts, because the person reviews their
output and asks for changes. When every artifact exists, Propose shows `in review` until one of
these signals shows that Apply started:

- `/opsx:apply`, `/opsx:verify`, `/opsx:sync`, or `/opsx:archive` runs for the change.
- A task gets its check.
- A commit of the apply run lands, such as the artifacts commit or a `Task N` commit.
- The change moves to the archive.

When the strict validation at the start of `/opsx:apply` refuses the change, the review goes on.
A pull request of the branch is not a signal. A design view shows `in review` while the design
command (`/designer`) is the last workflow command of the session, also after its
approval. The tokens of the review count for the stage in review.

## Clicks

Every row acts on a click:

| Row | Click |
|-----|-------|
| Section header | Folds or unfolds the section |
| Planning item (`WI-12`) | Shows it as its provider reads it, in the reader: a file's item as its block of the file, a GitHub issue, a ClickUp task, or a Jira issue with its description. A ClickUp task without the `clickup` CLI, or a Jira issue without the Atlassian connector, opens its page in the browser |
| Design view | Opens its file (`artifact.html`) in the browser; `decisions` opens its decision log in the reader |
| Artifact (proposal, arch-review, design, tasks) | Opens the file in the reader |
| `specs` | Lists the spec files; each opens in the reader |
| Task group | Folds or unfolds its tasks |
| Agent cell of a task group (`general-purpose 44k 2m`) | Opens the session of its agent |
| Task (clipped) | Unfolds its whole text in place; a second click folds it. A hover shows it in a floating card |
| Agent | Opens its session. The list shows the last 12 agents; `+N earlier · show all` shows every one, and `show the last 12` folds them again |
| `← Main session` | Shows the main session again. It appears under the stage chip, and in the reader, only while an agent's session is in view. The hotkey `m` presses it while the pane holds the keyboard |
| Review (Verify), verify | Shows the last report of the review agent, else of `/opsx:verify`, in the reader |
| PR, or MR on GitLab | Opens the pull request, or the merge request, in the browser (an archived change finds the one that merged it) |
| Next | Fills the prompt with the next command. It never runs the command. The pane hides it while a stage is in progress, see [Next](#next). The hotkey `n` presses it while the pane holds the keyboard, also when Next is scrolled out of view, and hands the keyboard back to the prompt, so Enter sends the command. In the picker's search field, `n` types |

## The reader

The reader is a view of the board pane. A document replaces the board in the same pane, and
`← Board` brings the board back, at the row that opened the document. The hotkey `b` presses
`← Board` while the pane holds the keyboard. Esc does not close the reader, because the engine
never passes Esc to a mod. Esc gives the keyboard back to the prompt. When the pane closes, or
when `/opsx-board` runs, the pane shows the board again.

The reader is not a second pane, for two reasons:

- The engine shows a new pane in front only while no pane holds the keyboard. A reader tab
  behind the board therefore stayed behind.
- The engine treats a pane that opens after a click as unrequested. An unrequested pane waits
  undrawn in a terminal narrower than 144 columns.

A table wider than the pane is shown as a list, one item per row. The reader says so, and the
app of the file shows the original. The reader reads its file at each refresh, so an open
`tasks.md` shows the checks as they land. `Open in its app` opens the file with the default app
of the system. The browser and the default app open through the system opener:
`rundll32 url.dll,FileProtocolHandler` on Windows, `open` on macOS, and `xdg-open` elsewhere.
The opener runs a program or a script as it opens it, so the board opens only URLs and
document files (`.html`, `.md`, `.pdf`, images, and a few more). The schema and its hints name
the files, and they come with the repository.

## Apply run

An apply run starts with `/opsx:apply` for the bound change. It lasts while that command is the
last workflow command of the session. It stops in two cases:

- The strict validation at the start of the run refuses the change. The run stays stopped.
- A main turn ends by an interrupt, an error, or a refusal. The next main turn resumes the run,
  such as the person's next prompt or the notification of a background agent.

Apply is done when every task is `[x]`. Tasks can stay open: some wait for the owner, some
come after the merge, and a change can be archived with them. An archived change with open tasks
shows Apply as partly done (`◐`) with its count, and the change is still finished.

Before its first task is done, an apply run is in progress for its whole length. Once a task is
done, it is in progress only while its command, one of its agents, or a main turn of the run
works. When none works, Next goes on to the next stage, and it does not offer `/opsx:apply`
again. After an interrupt or an error, Next offers `/opsx:apply` until the next main turn.

## Next

The status line under the prompt names the next step too, without the change that the line
begins with: `opsx csv-export · Propose in review · next /opsx:apply`. It shows also while the
pane is closed, and while Next is scrolled out of view in the pane.

Next offers nothing while a stage is in progress, and nothing for an archived change. Only the
archive finishes a change: a merged pull request does not, and the header shows `archived` also
when a `board.yaml` hides the Archive stage. A stage is in progress while one of these runs:

- The main turn of its command, such as `/opsx:propose`, `/opsx:verify`, or the design command.
- The apply run, for the Apply stage, see [Apply run](#apply-run).
- An agent that the session started in that stage. An interrupt does not stop a background agent.
- The review agent of the hints, for Verify, or the agent of the Plan stage.

Explore, Design, and Propose `in review` are active, but no work runs in them after the turn of
their command. Then Next offers the step that ends them.

Otherwise Next offers the step of the first stage of the flow that has one. Each stage says when
it has one:

| Stage | Next |
|-------|------|
| Design | the design command, while a blocked design holds the proposal back |
| Propose | `/opsx:propose` without a change folder, a revision while a verdict blocks the change, and `/opsx:continue` while artifacts remain |
| Apply | `/opsx:apply` once the artifacts are written, after a refusal, while no task is done, and after an interrupt |
| Verify | `/opsx:verify` once Apply has started and stopped, until the change is verified |
| Archive | `/opsx:archive`, with the tasks it leaves open in its reason |

Next skips a stage that a `board.yaml` hides or makes optional.

The PR stage only shows the pull request: none yet (`○`), open and in review (`▶`), merged
(`✔`), or closed (`–`). A team may open it before, during, or after Apply, and archive before or
after it, so it never holds Next back. An open pull request counts as a review that happened, so
Verify shows done. Without the CLI of the repository's host, `gh` for GitHub or `glab` for
GitLab, or in a repository on another host, the board cannot see a pull request, and it shows no
PR stage. A change merged into the main branch and not archived finds the pull request of the
last commit that changed its folder. The row names the branch the pull request merges into:
`#227 open → main`.

### Pull requests in several repositories

A change can have work in more than one repository, such as a change of a store with code in two
service repositories. The PR stage then lists each repository with its pull request and the
branch it merges into, or the branch that has none yet, and counts the merged ones:

```text
▶  PR      1/3 merged
·  specs #7 merged → main ↗
·  api   #12 open → develop ↗
·  web   no merge request yet · csv-export
```

The stage is done once every pull request is merged. Once the change is archived and no pull
request is open, the stage shows `◐` when some are merged, else `–`. A repository is one of the
change's when it is another repository than the one that holds the change, its worktree is on a
branch of its own, the session took the change up, and one of these holds:

- The session works in it: its folder is in that repository.
- The session, or one of its subagents, writes a file in it with Edit, Write, or NotebookEdit.

The session takes a change up when it pins or picks it, names it in a workflow command, creates
it, writes one of its files, or works on a branch that names it. A command that names no change
takes the bound one up when it carries that change on: continue, update, apply, verify, sync, or
archive. `/opsx:explore` only reads a change, and propose, new, or a design command may start
other work. A change that the pane shows only as the only active one, such as the one change of
a store, takes none of the session's repositories until then: the session may work on something
else. In the other repositories, a branch that names another active change, or that the session
last worked on there for another change, is none of this one's, unless its name tells this
change: a session that moves on to the next change before it leaves the branch of the last one
does not file the last one's pull request under the next.

A branch of its own is any branch but the default branch that git knows for the repository
(`main` or `master` while it knows none), and not a detached HEAD. The board finds a pull request
by the branch it comes from, so a team that merges features into `develop`, or into another
feature branch, sees its pull requests too. In the session's own repository, the branch is the
one of the session's folder: a subagent's worktree there adds no branch of its own.

A repository keeps the first branch of the change that has an open or merged pull request, in
every session of the change: a later branch, such as an unrelated fix that a session moves on
to, is none of the change's. A branch without a pull request, or with a closed one, gives way to
the next one. An archived change takes no more repositories, and the board looks for a pull
request it has none of only on a command such as `gh pr create` or `glab mr create`.

The repository that holds the change counts as the others do. On its default branch without a
pull request, such as a store whose changes go straight to `main`, it shows no row and needs none.

Each session names the repositories of the change in its ledger, so every session of the change
shows them, also one in the store's own checkout. Once a worktree is removed, the board reads its
pull request in the repository's main folder; a repository with neither shows no row. The board
asks `gh` or `glab` only about a repository on github.com, gitlab.com, or the host of the
session's or the store's own remote, so a repository on another host shows no row, also once its
remote moves there. One without
`gh` or `glab` shows none either. A repository that a session wrote in by mistake, on a branch of
its own, stays listed for the change.

## Progress report tool

During an apply run of a change with open tasks, the board asks the main agent and each new
subagent to call `mcp__opsx-board__progress` before and after each task. The pane then marks
the exact task in progress. The agents `Explore`, `Plan`, `claude-code-guide`, and
`statusline-setup` do not get the request, and neither do the review agent, the plan agent, and
the agents in `apply.skipReportAgents` of the hints. The setting `reportTool` in `/config` stops these requests. The pane then
infers the group from the agent's prompt.

The tool checks each report and refuses only what cannot be right. It records nothing and
answers with an error when the report names a change that does not exist, or, for the change
that the pane shows, a task group that the change does not have or a task of another group.
The error lists the groups or the tasks, so the agent can correct the report, and tells it to go
on with its task when it cannot. Before it refuses, the board reads the task files again, so a
group that the agent just added counts at once. A task list without numbered groups, or with
task ids that the board cannot read, refutes no group and no task. A task id of its own group,
such as 2.9 of group 2, counts: the agent may have added it in a worktree of its own. A report
of another change that exists, such as one from an agent that still applies a change while the
pane shows another, counts for that change.

A started task shows as in progress while the one that reported it works: its subagent, or the
main turn that the report came in. A `start` without a `done` ends with that agent or turn. An
agent that ended a turn works again when it starts another, as a teammate does when a message
wakes it. A report belongs to its change, so another change that the pane shows does not show it.

The request to the main agent rides on `/opsx:apply` as hidden context. A managed plugin can skip
the `skill.prompt` hooks of other plugins, so the plugin does not use that hook.

Every change name passes a kebab-case check before it reaches a command line or a ledger path.
On Windows the `openspec` CLI runs through `cmd /c`, which reads `&` and `|` as its own syntax.

## Tokens

Tokens count per model request, so a running agent's total grows while it works. Totals for a
change persist across sessions in
`~/.claude/opsx-board/projects/<project>/ledgers/<change>/<session>.json`, one file per session.

`<project>` is the name of the repository's folder and a hash of its path, such as
`opsx-demo-3f2a1c9e`. It is the repository that holds the bound change, so a session in the
repository of a service that reads a store counts its tokens in the store's project, with the
other sessions of the change. Before a change binds, it is the repository of the session's
folder. Every worktree of a repository shares it, so a change keeps its totals in and out of a
worktree. Outside a repository, the folder is the project. Two projects never share totals,
also for changes of the same name, and `also active` in the header lists only the changes of the
same project that other sessions worked on in the last 15 minutes.

Up to 0.2.0, the ledgers sat in `~/.claude/opsx-board/ledgers/<change>/`, shared by every
project. The first project that shows a change copies that change's old ledgers into its own
folder, and leaves a `MOVED.txt` in the old folder, so that no other project takes them too. The
old folder can be deleted by hand once no session of an older version runs.

## Other sessions at work

A change may have several sessions at once, such as one in each repository of a store's change.
Once a session took the change up (see
[Pull requests in several repositories](#pull-requests-in-several-repositories)), its ledger
also says what it does for the change now: the name of its repository,
the workflow command whose turn runs, its running agents with the task group of each, and the
tasks in progress that the progress tool reports. The session writes this again every 20 seconds
while it works, and once more when it stops or moves to another change. The other sessions read
it when they bind the change
and every 30 seconds after, and take work that was not written again for 90 seconds as ended.

The header then names each other session that works, such as
`elsewhere: web · /opsx:apply · 1 agent`, or `elsewhere: svc · working` for a main turn alone.
In Apply, a task group that another session works on, and this one does not, runs: its row
shows that session's repository and its agent, such as `web · general-purpose 2m`, and its task
in progress carries `← web`. Apply is under way once another session applies the change.

## What the board reads

The plugin observes the workflow. It reads the `openspec` CLI JSON, `openspec context` for the
OpenSpec root, the schema and its hints,
the change files, the files the hints name, git, `gh`, `glab`, and `clickup`, two read tools of
the Atlassian MCP server for Jira issues, and the session's own agent and token events. It
changes no workflow file.
