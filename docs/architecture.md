# Architecture

The mod is a hooks module that runs inside every Claude Code session. It never plans or launches a todo's work itself: it keeps the backlog, draws the pane, and hands Claude a protocol prompt. Claude asks, plans and launches subagents. The mod watches what gets launched and records it in a database that every session shares.

## The pieces

```mermaid
flowchart LR
  subgraph S["A Claude Code session"]
    direction TB
    P["Pane<br/>tree · actions · call browser"]
    H["Hooks module<br/>commands · tools · tracing · sync"]
    M["Claude (main loop)"]
    A["Subagents<br/>an Agent or a Workflow,<br/>each in its own git worktree"]
    P -- "press: exec, pause, stop…" --> H
    H -- "protocol prompt" --> M
    M -- "mcp__todo__update / list<br/>add · delete · exec" --> H
    M -- "launches" --> A
    A -. "tool calls, turns<br/>(seen through hooks)" .-> H
    A -- "mcp__todo__progress<br/>percent · step" --> H
    H -- "atoms: the session's copy" --> P
    H -- "$.agent.spawn on add, rename" --> D
  end
  S2["Other sessions<br/>in the same repo"]
  DB[("SQLite<br/>todos · agents · calls<br/>migrated · backups")]
  G[("origin<br/>base branch")]
  H <-- "sqlite3 CLI,<br/>one script per write" --> DB
  S2 <-- "same file" --> DB
  A -- "rebase, validate, push" --> G
```

| Piece | Role | Source |
|---|---|---|
| Hooks module | Registers `/todo`, the `mcp__todo__*` tools and the pane; links launched agents to their todo; records every tool call and the text its agents write between them; keeps the session's copy of the list in sync | `hooks/register.tsx` |
| Media | Finds the images and files a todo's text names, and copies what may not last beside the database | `hooks/media.ts` |
| Database layer | Builds each SQL script, runs it through `sqlite3`, parses the answer | `hooks/db.ts` |
| Pane and call browser | Draw the tree, the action chips and the read-only dialog from the session's copy | `hooks/pane.tsx`, `hooks/detail.tsx` |
| Protocol | The prompts Claude follows for exec (which starts with the `grill-me` interview), restart, resume and land, including the git rules | `hooks/protocol.ts` |
| Contract | The todo, agent and call shapes, and the state the pane reads | `types/index.d.ts` |

## Where state lives

| State | Where | Why there |
|---|---|---|
| Todos, agents, tool calls and turns | One SQLite file in Claude Code's plugin data folder, keyed by directory | Shared by every session and every copy of the mod; survives restarts |
| The session's copy of its directory's rows | `$.state` atoms | The pane draws from them, and a write to one redraws it |
| Pane layout (open rows, confirmations, focus ring, the view) | `$.state` atoms | Per session; nothing else needs it. What's open and the view outlast a reload |
| Attached images and files | Copies in a `media` folder beside the database; the todo's row holds each one's path | A pasted image lives only in the session's temp folder; the database never holds bytes |
| Settings | `/config` (`pluginConfigs`) or environment variables | Claude Code's standard plugin options |

A list belongs to the git repo the session is in (each worktree is its own repo), or to the home directory outside one. If a session moves to another repo (`/cd`, a worktree move), the next sync loads that repo's list. A `/clear` or `/new` carries on under a new session id with the session's state reset and no `session.start`, so the mod sets itself up again at that `SessionStart` (and at any sync tick that finds no database handle), and the repo's list comes back from the database. Its todos stay its own: `session.end` notes the ending session id, and that boot takes over the todos it owned. A todo paused before it ever ran has no run to take, so it belongs to no session.

## Writing without losing edits

`sqlite3` runs one script per process, so a transaction can't stay open while the mod's own logic runs. Instead, each write says which revision of the list it was computed from:

```mermaid
sequenceDiagram
  participant H as Hooks module
  participant Q as sqlite3
  H->>Q: BEGIN IMMEDIATE · bump rev where rev = R · write rows · COMMIT
  alt rev was still R
    Q-->>H: exit 0, rev is now R+1
    H->>H: update the session's copy
  else another session wrote first
    Q-->>H: CHECK constraint failed (the guard row), nothing written
    H->>Q: re-read the list
    H->>H: apply the same edit again (up to 5 tries)
  end
```

Agents, calls and turns (an agent's text between calls, kept as rows of the calls table) are written through as they change: they're keyed by id and only ever written by the session that recorded them, so they need no revision check. Every two seconds the session re-reads when the database file's modification times change, picking up new calls by sequence number.

A failed run (most often a write the host aborts as the turn it served ends) is reported once and doesn't stop the next write. Only a missing `sqlite3` or data folder makes the pane read-only.

## A todo's life

A todo is always in one of nine states. `MARK` in `hooks/marks.tsx` gives each one its symbol and color, and every button is filled with the color of the state it leads to, so a button's color tells you where it takes the todo. ▶ Exec, 🔥 Fire, ⏵ Resume and ⇡ Land launch a run, so they wear running's green although the todo passes through drafting on the way; ↻ Restart wears drafting's blue, as it goes back to the chat. ☰ Details, a todo's or a subtask's, changes no status either, so it wears a cyan of its own (the `details` tone) and stands apart from the statuses. ✎ Rename wears its own lime `edit` tone, ✕ Delete the red `danger` tone (350°, softer than stopped's pure red), and the other buttons that change no status (✓ Leave, ↩ Keep/Cancel/Back) and ↺ Reset, which only hands the todo back, share the magenta `stay` tone. The colors are raw hex, not theme keys, so they don't follow `/theme`: the theme's keys cluster and have no lighter twin of each. Every status and tone instead takes its own hue, a multiple of 30° round the wheel (stopped a pure red at 0°, done's purple 150° from running's green, blocked's rose at 330°), but Delete's red, which sits at 350° so it reads as red, not rose, and pending's grey, and each carries a `focus` twin of the same hue, halfway to white. The engine inverts a Button under the focus ring or the pointer, which would swap a chip's fill with its dark text and turn it black, so `statusChip` draws the chip the ring is on, and every chip's `hover` (scoped by its own keyed `tip:` Box, so it lights that chip alone), already inverted in the focused twin: the engine's inversion then changes nothing, and the chip brightens instead. None is grey: grey and dim mean disabled (`GREYS` in `hooks/marks.tsx`), and a test walks every chip in every state to keep it so. A todo's button is drawn only while it can act, so only the header's 🔥 Fire is ever dimmed. When the button the focus ring is on disappears, the ring moves to its todo's header (from Fire, to the header's last toggle).

```mermaid
%%{init: {"themeVariables": {"fontSize": "20px"}, "state": {"nodeSpacing": 60, "rankSpacing": 70}}}%%
stateDiagram-v2
  direction TB
  [*] --> pending: ＋ add

  pending --> drafting: ▶ Exec
  drafting --> planning: multi-step
  drafting --> running: simple → one Agent
  planning --> running: plan approved → Workflow

  running --> paused: ⏸ Pause
  paused --> drafting: ⏵ Resume
  running --> stopped: ■ Stop
  paused --> stopped: ■ Stop
  running --> done: Claude reports landed
  running --> failed: Claude reports the work failed
  running --> blocked: Claude reports it finished, landing blocked
  failed --> blocked: Claude reports it finished (asked to)
  blocked --> drafting: ⇡ Land
  blocked --> done: Claude reports it landed by hand
  blocked --> running: Claude launches the land (blocker cleared)

  stopped --> drafting: ▶ Exec · ↻ Restart · ⏵ Resume
  failed --> drafting: ▶ Exec · ↻ Restart · ⏵ Resume

  drafting --> pending: ↺ Reset (never ran)
  planning --> pending: ↺ Reset (never ran)
  drafting --> stopped: ↺ Reset (has run)
  planning --> stopped: ↺ Reset (has run)
  drafting --> paused: prompt refused · resume started nothing
  drafting --> failed: prompt refused · resume started nothing
  drafting --> blocked: prompt refused · land started nothing · resume found it finished

  pending --> [*]: ✕ Delete (branch kept)
  stopped --> [*]: ✕ Delete (branch kept)
  failed --> [*]: ✕ Delete (branch kept)
  blocked --> [*]: ✕ Delete (branch kept)
  done --> [*]: ✕ Delete (branch kept) · expires
```

Edges are labeled with the button that takes them; ■ Stop and ✕ Delete ask first. A dismissed interview question acts like ↺ Reset, an agent stopped outside the pane acts like ■ Stop, and `/todo exec` is ▶ Exec typed, which also starts a stopped or failed todo again. 🔥 Fire moves no todo itself: each todo it picks takes ▶ Exec's edge when its turn comes. `/todo resume` is ⏵ Resume typed, for the same todos; a todo paused before it ever ran starts as ▶ Exec would. Every other chip has a verb of its own name too (`/todo pause 3`, `/todo rename 3 <new title>`; see [Buttons by state](#buttons-by-state)). `/todo land` is ⇡ Land typed. A dropped prompt (`drafting → paused/failed/blocked/pending/stopped`) puts the todo back where it was. A lone Agent's end leaves its todo running: only Claude knows whether the work landed, and reports done, blocked or failed. Blocked is finished work, not failed work: its checks passed on its branch and only the landing was held up by something outside the todo (files it needs await your review or aren't committed, the base branch has an unpushed commit, a push refused for auth). So it offers no ⏵ Resume, which would launch an agent to redo finished work, nor ▶ Exec or ↻ Restart; ⇡ Land retries only the landing, and ▶ Exec and `/todo resume` refuse it, pointing to `/todo land`. When ⇡ Land finds the blocker still standing, the todo goes back to blocked; if it clears later in that session, Claude launches the `[todo:N] land` agent itself, without a second ⇡ Land, and that launch alone takes a blocked todo straight to running (no other Agent or Workflow launch moves or links a blocked todo). A todo recorded failed before blocked existed stays failed (nothing rewrites it), but its ⏵ Resume first checks whether the work was already finished and, if so, records it blocked instead of relaunching anything; asked to, Claude can also move it to blocked with `mcp__todo__update`.

`hooks/transitions.json` is the one table of the moves a todo may make. Every status write goes through one guard (`editTodos` in `hooks/register.tsx`), which reads the table's mirror in `hooks/transitions.ts` (a hooks module can't import JSON; `node scripts/transitions.mjs` checks the two are identical and `--write` regenerates the mirror). A move the table doesn't allow keeps the old status, says so once, and lets the rest of the write stand; `mcp__todo__update` answers such a move with an error naming the moves that are allowed, and writes nothing. A test drives every move and checks the code makes exactly the table's moves. `node scripts/state-check.mjs` model-checks this diagram against the table with TLA+'s TLC; [state-validation.md](state-validation.md) has why that tool, how to run it, and what it found.

| State | Mark | Meaning | Who moves it on |
|---|---|---|---|
| pending | ● | Ready to run: never run (or run, then reset before it started again) | You |
| drafting | ✎ | Claude is grilling you on what the todo needs, or resuming | Claude, via `mcp__todo__update` |
| planning | ◇ | Multi-step: plan-mode questions and the execution tree | Claude |
| running | ▶ (spins) | An Agent or Workflow is working | Claude's report once it ends (done, blocked, failed or stopped); an abort or refusal at once |
| paused | ⏸ | Halted with its run kept, so Resume picks up where it was | You |
| stopped | ■ | Halted for good; its worktree and branch are kept | You |
| done | ✓ | Landed (or committed, with no remote) | Expires after the keep period, or you (✕ Delete) |
| failed | ✗ | The work itself failed, or its checks can't pass; its worktree and branch are kept | You |
| blocked | ⊘ | The work is finished and checked on its branch, but landing it is blocked by something outside the todo; its summary names the blocker and the branch, both kept | You, once the blocker is cleared (⇡ Land); Claude, when it clears later in the session after a ⇡ Land found it still blocked |

`drafting` and `planning` belong to the chat: the todo leaves them only when Claude reports, or when you press Reset.

### Buttons by state

Each button is filled with the color of the state it leads to (the launchers in running's, as above). Destructive buttons ask first, with the ring on the safe choice. A test ("each state draws exactly the chips docs/architecture.md lists for it") draws every row below and presses every button, so this table and the pane can't drift.

| State | Buttons | Leads to |
|---|---|---|
| pending | ▶ Exec · ✎ Rename · ✕ Delete · ☰ Details; with no prompt, level 1 is this row alone | drafting · pending, renamed · confirm → removed · call browser |
| drafting / planning | ↺ Reset (and a hint: "answer the questions in the chat…" after ▶ Exec, "continuing in the chat…" once it has run, "planning in the chat…"); level 1 shows the prompt, or "prompt being settled in the chat…" until Claude stores it | pending if it never ran, else stopped |
| running | ⏸ Pause · ■ Stop · ☰ Details | paused · confirm → stopped · call browser |
| paused | ⏵ Resume · ■ Stop · ☰ Details | drafting · confirm → stopped · call browser |
| stopped / failed | ⏵ Resume (if there's an agent or worktree to pick up) · ▶ Exec · ↻ Restart · ✓ Leave (right after a Stop) · ✕ Delete · ☰ Details, all on one row (six chips at most) | drafting · drafting · drafting · collapses it · confirm → removed · call browser |
| blocked | ⇡ Land · ✕ Delete · ☰ Details; level 1 shows `⊘ <what blocks it>`, and Details heads the summary "Landing blocked"; no ⏵ Resume, ▶ Exec or ↻ Restart | drafting (Claude checks the blocker, then one agent lands the kept branch) · confirm (naming the branch, which stays) → removed · call browser |
| done | ✕ Delete · ☰ Details | confirm → removed · call browser |
| in flight in another session | ⇄ Takeover · ☰ Details | confirm → stopped here · call browser |

Every chip is also a `/todo` verb of its own name taking `<n|title>` (`/todo rename <n> <new title>` takes the number, then the title): `exec`, `rename`, `delete`, `reset`, `pause`, `stop`, `resume`, `land`, `restart`, `leave`, `takeover`, `details`. The row and the verb read the same `offers()` (`hooks/moves.ts`) and call the same action function, so a verb works exactly where its chip is drawn; anywhere else it answers in one line with the todo's status and the verbs that do apply, and changes nothing. `exec` keeps its wider reach (a stopped or failed todo too). A verb whose chip asks first (Stop, Delete, Takeover) acts at once, since typing it is already the explicit request, and answers any confirmation the pane had open for that todo. A verb that submits a prompt (land, restart, as exec and resume) does so from a timer once the command answered; `details` opens the dialog with the pane holding the keys, and Esc goes back.

The confirmations:

| Confirm for | Buttons |
|---|---|
| Stop | ■ Stop · ↩ Keep (back to running or paused) |
| Delete | ✕ Delete · ↩ Cancel (back to the state it was in) |
| Takeover | ⇄ Takeover · ↩ Cancel (left in flight there) |

✕ Delete is on the row of every todo that isn't in flight, whether or not it has run: pending, stopped, failed, blocked and done. It removes the todo (and its agents' and calls' rows) and nothing else: a branch or worktree its run left stays, and when the todo records a branch the question (`Its branch <branch> stays.`) and the answer (`✕ #N deleted; its branch <branch> stays`) name it. A todo in flight has no Delete: `/todo delete` and `mcp__todo__delete` answer with the verb that takes it out of flight first, `/todo stop N` for a running or paused one, `/todo reset N` for a drafting or planning one, `/todo takeover N` for one held in another session, each of which leaves it in a state whose row offers ✕ Delete.

Pane-wide controls:

| Control | Where | Does |
|---|---|---|
| ＋ add todo… | top of the list | adds a pending todo |
| 🔥 Fire | header | `/todo fire`: an agent picks what to run next, then Claude execs each pick in turn; dimmed (disabled, never hidden) while none is pending or the agent cap is full, still a focus stop whose press only toasts why, and filled again once one is runnable |
| ☰ Details (subtask) | at the right end of each subtask's row, open or closed | opens the call browser; Esc returns to the subtask |
| status toggles `▶ ● ✗ ⏸ ■ ⊘ ✓` · all/none/default | header, before 🔥 Fire | each shows or hides its state's todos (drafting and planning go with ▶ running), drawn as its mark and count, dimmed and struck through while hidden. The default view is every unfinished todo: running, pending, failed, paused, stopped and blocked, so a paused or stopped todo, which ⏵ Resume can pick up, and a blocked one, which ⇡ Land can land, never vanish; only done is hidden. A view stored before blocked had a toggle shows blocked wherever it showed failed, a status a stored view names that is no more is left out, and one stored as exactly the old default (running, pending, failed) reads as the new default, while a view set by hand stays as set; done sorts last when shown. The last toggle cycles default → all → none → default and reads what its next press makes: `all` lights every one, then reads `none`; `none` turns every one off, so the tree shows no todo, then reads `default`, which restores the default. From none, lighting one status shows just that status. A footer counts what the view hides. The todo the ring is on, and one just stopped, stay in the list whatever the view, except none, which hides them too and moves a ring left on one to the toggle. The view is kept with the pane's layout; the counts and the status line always count the whole list |

## Media on a todo

Whatever the prompt box takes, a todo keeps. Claude Code hands a slash command text alone (no attachments, and `$.prompt.media` answers only a `prompt.submit` hook), so the mod finds each item from how it reads in that text:

| In the text | Where it is | What the todo keeps |
|---|---|---|
| `[Image #N]`, a pasted or dropped image | The session's image folder, which Claude Code fills before the command runs; the session's id finds it | A copy |
| A full path to a picture, PDF or recording, as a dropped file arrives | That path | A copy |
| `@file` | That path, from the session's directory | The path itself for the repo's own files, so they stay current; a copy for any other |
| Pasted text | Already expanded in the command | All of it, line breaks included: the title is its first line |

```mermaid
flowchart LR
  T["/todo add · pane input · rename<br/>/todo attach · MCP add, update"] --> M["attach (hooks/media.ts)"]
  I["session's image folder"] --> M
  F["files named by path or @"] --> M
  M -- "cp" --> C["media folder beside the database"]
  M -- "ref · path · type" --> R[("the todo's row")]
  R --> D["☰ Details: thumbnails, names"]
  R --> P["exec, restart, resume, fire prompts:<br/>each path, to Read first and pass on"]
```

A prompt the mod submits is text alone too, so the protocol lists each file by its absolute path and has Claude read it, then copy the list into every agent's prompt. A path merely talked about (a source file, a URL) stays text. Media that can't be found or copied never stops the todo being stored: the answer and a toast name it and the cause. ✕ Delete removes the copies with the todo, never an original.

## Running a todo

Nothing happens to a todo until it is run: adding or renaming one only stores its text and the media that came with it. ▶ Exec settles what it needs with you, then launches it:

```mermaid
sequenceDiagram
  actor U as You
  participant P as Pane
  participant H as Hooks module
  participant M as Claude
  participant W as Subagent (worktree)
  participant O as origin
  U->>P: ▶ Exec
  P->>H: execTodo: status drafting
  H->>M: protocol prompt, carrying the todo's text as typed
  loop until nothing is open, or you say "move on"
    M->>U: grill-me skill: the decisions that are yours
    U-->>M: answers
  end
  U-->>M: final confirmation
  M->>M: classify the work, pick the cheapest model likely to succeed
  M->>H: mcp__todo__update (prompt, mode, model, running)
  M->>W: Agent "[todo:N] …" or Workflow "todo-N-…"
  H->>H: tool.call / agent.spawn link it to #N
  loop its work
    W->>W: edit, commit
    W-->>H: each tool call recorded with input and response, and the text between them
    W->>H: mcp__todo__progress (percent, step) at each new step
  end
  W->>W: run the project's checks
  W->>O: fetch, rebase onto origin/base, push HEAD:base
  W-->>M: report: branch, commits, checks, landed hash
  M->>H: mcp__todo__update (done, blocked or failed, branch, landed)
```

The prompt stored on the todo is written from the decisions you confirmed. `grill-me` is the person's own skill, so the protocol says how to interview without it. In a multi-step run, plan mode takes those decisions as given and asks only what splitting the work newly opens. ↻ Restart reuses the stored prompt and skips the interview; ▶ Exec on a todo that ran holds a new one, with that prompt as background, and keeps the old run's record.

🔥 Fire comes before that diagram: it submits one prompt, tied to no todo, and what follows is the same exec once per pick.

```mermaid
sequenceDiagram
  actor U as You
  participant H as Hooks module
  participant M as Claude
  participant A as Picker agent (read-only)
  U->>H: 🔥 Fire
  H->>M: fire protocol: pending todos, what is under way, free agent slots
  M->>A: which is best now, and what can run beside it?
  A-->>M: the picks, best first, with reasons
  loop each pick, in order
    M->>H: mcp__todo__exec (its turn ends, the exec starts)
    H->>M: exec protocol: grill, then launch in the background
    U-->>M: "finished grilling" or "move on"
  end
```

The picks run side by side but are grilled one at a time, so an answer never lands on the wrong todo. The queue of picks lives in the chat, not in the mod: a todo not yet reached is still pending, so a session that ends halfway leaves nothing stuck.

The model is picked after the prompt is settled and the work classified, because only then is it known how hard each part is. The protocol describes what each model suits and says to take the cheapest with a high chance of getting it right first time, going up when two are close: a failed run costs more than one step up. A Workflow picks per agent. The choice and its reason are kept on the todo, and what an Agent was really launched on wins over what Claude reported, so a rerun after a failure or a stop starts from that evidence and a resume's fresh agent keeps the model.

### Temp files stay apart

Agents of one session share a scratchpad, so two todos running side by side could overwrite each other's helper files. The mod prevents it as each agent starts, in the `agent.spawn` hook: it makes a new folder with `mktemp` in Claude Code's temp folder and adds its path to that agent's prompt, with the rules (`tempRules` in `hooks/protocol.ts`): use it instead of the shared scratchpad, touch no other agent's folder, stop only processes you started. This covers a lone Agent, each agent of a Workflow, nested ones, a resume's fresh agent and a land agent, and doesn't depend on Claude passing a rule on. A woken agent still has the folder it started with. The mod removes none of them, since a report may point into one; the system clears its temp folder.

### What a run reports while it works

A todo in flight says how far it is and what it is on. The protocol's progress rules travel in the prompt of every agent a todo launches (a Workflow's writers and its merge agent, a resume's fresh agent and a land agent included), and tell it to call `mcp__todo__progress` as it starts, each time it moves on to a new step, and every few minutes within a long one, with a percent of its own task and the step in one line of at most 50 characters. The call moves no status and is not recorded among the agent's calls.

```mermaid
flowchart LR
  A1["Agent or Workflow agent"] -- "mcp__todo__progress<br/>n · percent · step" --> T{"Called from one of<br/>the todo's agents?"}
  T -- yes --> N["kept on that agent's row<br/>percent · step · when"]
  T -- no --> D["kept on the todo"]
  N --> P["progressOf (hooks/pane.tsx)"]
  D --> P
  P --> H1["header: #N title 40% ─── ▶"]
  P --> S1["line below: ⎿ Running the test suite"]
```

| Question | Answer | Why |
|---|---|---|
| Where is a report kept? | On the reporting agent's row, found by the loop the call came from | A Workflow's agents report side by side: one value on the todo would be overwritten by whichever spoke last |
| What is the todo's percent? | The mean over its run's agents: those that reported, a finished one standing at 100, and running ones that haven't yet at 0. Stopped and failed agents are left out | Each agent only knows its own part, and a fresh agent carries a stopped one's work on |
| What is its step? | The newest step a running agent gave, else the newest of all | The line says what is being worked on now |
| When is it drawn? | While the todo is running or paused: the percent beside the title, which a narrow pane never cuts, and the step on one dim line under the header, folded or open | At rest the todo's summary says how it ended |
| When does it start over? | ▶ Exec on a todo that ran strips what its kept agents reported, and ↻ Restart drops them with the run | A new run starts from nothing; a resume carries on, so it keeps them |
| What if the tool refuses? | The agent carries on | The report only informs the pane |

A dropped prompt (the host refusing it, a Stop standing) puts the todo back where it was and says why. An agent stopped outside the pane ends with an aborted turn, which marks its todo stopped and its agent as one that can't be woken. ⏵ Resume then has Claude start a fresh agent in the worktree the old one kept, briefed with its branch and the turns and calls already recorded; it does the same when a Workflow run belongs to another session, or after a takeover.

```mermaid
sequenceDiagram
  actor U as You
  participant H as Hooks module
  participant M as Claude
  participant W as Land agent (kept worktree)
  U->>H: ⇡ Land on a blocked todo
  H->>M: land protocol: the blocker (its summary), its branch, the kept worktrees
  M->>M: check the blocker, changing nothing
  alt still blocked
    M->>H: mcp__todo__update (blocked, "still blocked: …")
    opt the blocker clears later in this session
      M->>W: Agent "[todo:N] land …" (blocked → running)
      W-->>M: landed, still blocked, or failed
      M->>H: mcp__todo__update (done, blocked or failed)
    end
  else cleared
    M->>W: Agent "[todo:N] land …" (no isolation)
    W->>W: already on origin/base? report its hash · else squash, rebase, re-check
    W-->>M: landed, still blocked, or failed
    M->>H: mcp__todo__update (done, blocked or failed)
  end
```

## Parallel todos meet at the push

Each todo works on its own branch and never touches your checkout. Two todos that change the same files only meet when the second one lands:

```mermaid
flowchart TD
  C["Checks pass on the todo's branch"] --> B{"Landing blocked outside the todo?<br/>files awaiting review · unpushed base"}
  B -- yes --> BL["push nothing · todo blocked,<br/>branch kept for ⇡ Land"]
  B -- no --> S["git fetch · squash the branch<br/>into one commit (Todo: #N)"]
  S --> F["git rebase origin/base"]
  F --> X{Conflict?}
  X -- no --> V["Run every check again on that commit;<br/>fixes amend it"]
  X -- yes --> R["Read the other side's commits;<br/>resolve keeping both intents"]
  R --> OK{Resolved with confidence?}
  OK -- yes --> V
  OK -- no --> A["git rebase --abort · push nothing ·<br/>todo failed, branch kept"]
  V --> P["git push origin HEAD:base"]
  P --> J{Rejected?}
  J -- "yes: another todo landed first" --> G["git fetch"] --> F
  J -- "refused: auth or a hook" --> BL
  J -- no --> D["Done: worktree and branch removed"]
```

Nothing ever force-pushes. Each todo lands as exactly one commit that passed every check on its own, so the base branch's history stays bisectable: work-in-progress commits stay on the todo's branch. In a Workflow, the writers each commit on their own branch and only the final merge agent squashes and lands.

## Upgrading from 0.2

0.2 kept each session's todos in that session's state. At its first start under 0.3, a session moves its todos into the directory's list in one transaction, together with a backup row and a run-once marker, so a retry never adds them twice. Never-run duplicates merge, clashing numbers are renumbered, and the session's own agents and calls are written out under the new numbers. The backup is dropped at a later start.
