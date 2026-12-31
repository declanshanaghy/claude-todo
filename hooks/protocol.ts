import type { Kept, Todo } from '../types'
import { attachmentLine } from './media'

// The texts the mod submits as prompts. The model does the asking, planning
// and launching; the mod only tracks and controls what it launched.

const TAG_RULES = (n: number) => `Linking rules (the todo pane tracks work by these, so follow them exactly):
- A single background Agent's description starts with "[todo:${n}] ".
- A Workflow script's meta.name starts with "todo-${n}-".
- Report every status change with the mcp__todo__update tool.`

// Every todo works on its own branch in its own worktree, commits as it goes,
// and lands on the base branch as one squashed commit, rebased onto whatever
// other todos landed meanwhile and checked again, so each commit on the base
// passes on its own (bisectable) and says what it did and why. Parallel todos
// meet at the push: whoever lands second rebases onto the first and resolves
// the conflicts, so no todo's work is lost and none is forced.
const GIT_RULES = (n: number) => `Git rules: copy them, with <base> filled in, into the prompt of every agent that changes files.
- Work only in your own git worktree, on its own branch; never edit, commit in or check out anything in the main checkout. A worktree starts at <base>'s last commit, so uncommitted changes in the main checkout aren't in it.
- Commit as you go on your branch: small work-in-progress commits are fine there, since they're squashed before landing. Never finish with work uncommitted.
- Validate: run the project's own checks (what its README, package scripts or CI workflow run: tests, lint, typecheck, build). Fix what fails and commit the fixes. If they can't be made to pass, stop: land nothing, and report the failing check.
- Land, only once the checks pass. Other todos will have landed since you started, so:
  1. Squash: git fetch origin, then git reset --soft $(git merge-base HEAD origin/<base>) and git commit with the landing message below. Your branch is now one commit.
  2. git rebase origin/<base>. A conflict usually means another todo running in parallel changed the same files. Read its side (git log -p origin/<base> -- <file>) and resolve keeping both changes' intent; never drop theirs to keep yours. Continue the rebase.
  3. Run every check again on the rebased commit. Fix anything by amending that one commit (git commit --amend), so what lands passes on its own.
  4. git push origin HEAD:<base>. Rejected because <base> moved (another todo landed first)? git fetch origin and go back to 2.
  5. A conflict you can't resolve with confidence, or checks that fail after the rebase: git rebase --abort, push nothing, and report the conflicting files and your branch, which keeps the work.
  6. Finished and checked, but landing is blocked by something outside your work (files it depends on are uncommitted or await the user's review, <base> has unpushed commits, the push is refused for auth or by a hook): push nothing, keep your branch, and report the landing as blocked, naming the blocker. Don't work around it.
  Never force-push, and push nothing but HEAD:<base>. With no origin remote, commit only and say so.
- The landing message: a summary line of at most 72 characters, "<area>: <what it does, imperative>"; a blank line; why it was needed and what changed, wrapped at 72 columns; the checks it passed; then the line "Todo: #${n}", then your usual commit attribution trailer. One todo lands as one commit: no merge, fixup or work-in-progress commits on <base>.
- Report back: your branch, the landed commit's hash and summary line, each check run and its result, and whether it landed, what blocked its landing, or why the work failed.`

// What a todo's agents tell the pane while they work: how far along they are
// and the step they are on, which it draws with the todo. Each agent reports
// for itself, so the rules travel in every agent's prompt, as the git rules do.
export const STEP_MAX = 50
const PROGRESS_RULES = (n: number) => `Progress rules: copy them into the prompt of every agent launched for this todo, whether it writes, merges or lands.
- Report where you are with the mcp__todo__progress tool, {n: ${n}, percent, step}: once as you start, again every time you move on to a new step, and within a long step at least every few minutes, so the pane never shows work you have left behind.
- percent: a whole number from 0 to 100, your honest estimate of how much of your own task is finished, validating and landing included. Never 100 before your part is finished: landed, or for an agent that doesn't land, committed with its checks passing.
- step: what you are working on right now, in one plain line of at most ${STEP_MAX} characters ("Running the test suite", "Rebasing onto main").
- It only informs the pane: if the tool is missing or refuses, carry on with the work.`

// What the mod adds to the prompt of each agent a todo starts, whoever wrote
// it. Agents of one session share a scratchpad, so without this two todos'
// helper files overwrite each other. `dir` is the folder made for this agent
// alone; undefined when it couldn't be, and the agent makes its own.
export const tempRules = (n: number, dir: string | undefined) => `Temporary files (todo #${n}): other agents are working on this machine at the same time.
- ${
  dir === undefined
    ? `First make a folder of your own with mktemp -d "\${TMPDIR:-/tmp}/todo-${n}-XXXXXXXX" and note the path it prints.`
    : `${dir} is your own folder, already made and empty; no other agent uses it.`
} Put every temporary file there: scripts, logs, screenshots, downloads, test data. Use its full path each time, and set TMPDIR to it for commands that make temporary files themselves.
- Use it instead of any scratchpad you are told of, which all agents of the session share, and never write straight into /tmp. This replaces any other temporary folder named in your task.
- Never write, move or delete anything in a temporary folder you didn't make or weren't given. You may read a file there if your task names it.
- Stop only processes you started, by their process id, never by name. If a port is taken, use another one.`

// How a run ends, as Claude reports it: the one rule that every protocol
// (exec, restart, resume, land) closes with. Finished work whose landing is
// held up outside the todo is blocked, never failed, so the pane offers
// ⇡ Land rather than a ⏵ Resume that would redo it.
const OUTCOME = `status is "done" only if the work landed (or there's no remote and it's committed). If the work is complete and its checks pass on its branch but landing it is blocked by something outside the todo (files it needs are uncommitted or await the user's review, <base> has unpushed commits, the push is refused for auth or by a hook), status is "blocked", with a summary naming the blocker and the branch; it keeps its worktree and branch for ⇡ Land to retry the landing. status is "failed" only when the work itself failed or its checks can't be made to pass, with a summary saying why and where the work is; it keeps its worktree and branch too. A notification that says it was stopped (by the user or by Claude) means status "stopped", with a summary of where its work is. Never leave the todo "running".`

// What a todo asks for in the user's own words, whole.
const asked = (t: Todo) => t.text ?? t.title

// The media a todo was given. A prompt the mod submits is text alone, so each
// file goes in by its path, and every agent is told to look at it.
const fileLines = (t: Todo) => (t.attachments ?? []).map(a => `   - ${attachmentLine(a)} (${a.mediaType}): ${a.path}`).join('\n')
const FILES = (t: Todo) =>
  t.attachments?.length
    ? `The user attached these files to the todo, and they are part of what it asks. Read each one now with the Read tool, before anything else. Copy this list, with its absolute paths, into the prompt of every agent you launch for this todo, and tell it to Read them first: an agent sees neither this chat nor files outside its worktree unless it is given their paths.
${fileLines(t)}
`
    : ''

// The worktrees a todo's agents kept, one line each.
const keptLines = (kept: readonly Kept[]) =>
  kept.length ? kept.map(k => `   - ${k.name}: ${k.path} (branch ${k.branch})`).join('\n') : '   - none found: no worktree of its agents is left'

// Which model runs the work: the cheapest one likely to finish it first time,
// judged from the settled prompt once it's known how the work splits. A run
// that fails costs more than one step up, so a close call goes up. The choice
// is kept on the todo (its Details show it), and a run that fell short is
// evidence for the next one.
const lastRun = (t: Todo) =>
  t.model !== undefined && (t.status === 'failed' || t.status === 'stopped')
    ? `
   - Its last run was on ${t.model}. It ended ${t.status}${t.summary ? `: ${t.summary}` : ''}. If it failed because the model fell short, rather than something outside it, start above that model.`
    : ''

const PICK_MODEL = (t: Todo) => `   Then pick the model for each agent you will launch: the cheapest one with a high chance of finishing its part correctly first time. The user has asked for this choice, so always pass it as model, even when it is dearer than this session's model. From cheapest to dearest (haiku costs a small fraction of the rest; each step after sonnet doubles the price):
   - haiku: mechanical work with nothing left to judge: lookups, renames, small edits the prompt spells out, checks that prove the result
   - sonnet: well-scoped work: a bug fix, a feature or a doc in a few known files, following patterns already there
   - opus: complex work: many files that must agree, large refactors, subtle state or concurrency, a cause still to be found
   - fable: the hardest work only: long autonomous runs or deep reasoning where opus would likely fall short
   - Judge from the final prompt and the code it touches: how much is left to decide, how far a change reaches, whether the checks would catch a mistake, and what a wrong result costs. A failed run costs more than one step up, so if two models are close, take the dearer.${lastRun(t)}
   - A model the user named for this work wins. If a launch is refused because its model isn't available, take the next one up.
   - Tell the user the choice and why in one line; don't ask about it.
`

const RUN_STEPS = (t: Todo, cap: number) => `Base branch: before launching, run git branch --show-current in the main checkout; that branch is <base>. If git status there shows uncommitted changes, tell the user in one line that the todo won't see them, then go on.
3. Classify the final prompt:
   - simple: one coherent piece of work a single agent can finish without coordination
   - multi-step: separable subtasks, or several files/areas that parallel writers should change
${PICK_MODEL(t)}4. Simple → call mcp__todo__update {n: ${t.n}, mode: "agent", status: "running", model: "<model>: <why, in a few words>"}, then launch Agent with run_in_background: true, model: "<model>", isolation: "worktree", a description starting "[todo:${t.n}] ", and the final prompt plus any context it needs and the git and progress rules below. The agent lands its own work. Do not wait for it.
5. Multi-step → call mcp__todo__update {n: ${t.n}, mode: "workflow", status: "planning"}, then:
   a. EnterPlanMode. Take what the final prompt settles as given and don't ask it again; ask with AskUserQuestion only what splitting the work into subtasks newly opens.
   b. Write the plan: a mermaid execution tree (waves, which agents are writers in worktrees, the merge step) and a subtask table with each agent's model and why. ExitPlanMode for approval.
   c. On approval, call Workflow with an inline script:
      - meta.name "todo-${t.n}-<slug>"; meta.phases "Wave 1" … "Wave K"
      - every agent() gets label "w<K>:<name>" and phase "Wave <K>"; every agent that changes files gets isolation: "worktree" and a label ending "@wt"
      - every agent() gets model: "<the model picked for its part>"; the merge agent's is never cheaper than the dearest writer's
      - data flows down the dependency tree only: pass each parent's returned result into its children's prompts; no queues or side channels
      - at most ${cap} agents in total; default to pipeline(), use a barrier only where a stage needs all prior results
      - every agent()'s prompt carries the progress rules below, so each reports its own percent and step
      - a writer follows the git rules but doesn't land: it commits on its worktree branch, runs the checks that cover its part, and returns its branch name
      - the last wave is one "w<K>:merge@wt" agent in its own worktree: it merges every returned branch into its branch, resolving conflicts between writers by keeping both intents, then validates and lands per the git rules; it is the only agent that pushes
      - the script returns a one-line summary that says whether the work landed, and if not, what blocked its landing or why the work failed
   d. Call mcp__todo__update {n: ${t.n}, status: "running", model: "<each model and how many agents run on it>: <why, in a few words>"}.
6. When the background task's completion notification arrives, call mcp__todo__update {n: ${t.n}, status, summary: "<one line>", branch: "<its branch>", landed: "<the pushed commit's hash, if it landed>"}. ${OUTCOME} Once it landed, remove its worktree (git worktree remove) and delete its local branch.
If the user dismisses a question at any point, call mcp__todo__update {n: ${t.n}, status: "${t.hasRun ? 'stopped' : 'pending'}"} and stop.

${GIT_RULES(t.n)}

${PROGRESS_RULES(t.n)}

${TAG_RULES(t.n)}`

// What settles a todo's prompt before it runs. A todo is stored as the text the
// person typed and nothing else, so ▶ Exec has Claude interview them with the
// grill-me skill, handed that text as it is, and the decisions they confirm
// become the prompt. One that ran before is interviewed afresh, its last prompt
// given as background. The skill is the person's own install, so without it
// Claude interviews them the same way unaided. The person can end it
// whenever they like ("move on"): what is open then takes Claude's own
// recommendation.
const GRILL = (t: Todo) =>
  `1. Settle with the user what work this todo needs, before planning or launching anything. Straight away call the Skill tool with {skill: "grill-me", args: ${JSON.stringify(asked(t))}} and follow it to its end. That text is the user's own: don't rewrite it first, and don't offer drafted prompts to pick from.${t.prompt === undefined ? '' : `
   - It was run before, with this prompt: background for the interview, not settled decisions. ${t.prompt}`}
   - If there is no grill-me skill, interview the user the same way yourself: look up every fact you can, ask only the decisions that are theirs, with AskUserQuestion rounds (up to 4 questions each, your recommended option first), until nothing is open or silently assumed; then show the decisions and ask for a final confirmation.
   - Change no files meanwhile: only look things up.
   - If the user gives an image or file in an answer, keep it with the todo: mcp__todo__update {n: ${t.n}, attachments: ["<its absolute path>"]}, and name that path in the final prompt.
   - The user ends the interview whenever they choose: "finished grilling", "move on", "next", "that's enough" or anything to that effect, typed or given as an answer, means they are done and is itself the final confirmation. Ask nothing more, in planning either (a plan still gets its approval): settle whatever is open with the option you would have recommended, and list those defaults in one line and in the final prompt.
   - The interview's final confirmation is the go-ahead: once the user gives it, write the final prompt from the decisions, as a whole, self-contained task for an agent that hasn't seen this conversation (what to change, where, every decision made, and how to tell it's done), and go on without asking again. If they decide the work isn't worth doing, treat it as a dismissed question (below).`

export function execPrompt(t: Todo, cap: number): string {
  return `[todo] Execute todo #${t.n} "${t.title}". Follow this protocol exactly.
${FILES(t)}${GRILL(t)}
2. Call mcp__todo__update {n: ${t.n}, prompt: "<the final prompt>"}.
${RUN_STEPS(t, cap)}`
}

// 🔥 Fire: an agent picks what to work on, then Claude grills the person on each
// pick and launches it, one at a time. Each pick goes through mcp__todo__exec,
// so it runs the same protocol as ▶ Exec, and the next one starts only once the
// person is done with the one before. `free` is how many more agents may run.
const oneTodo = (t: Todo) => `   - #${t.n} ${JSON.stringify(asked(t))}${t.prompt === undefined ? '' : `: ${t.prompt}`}${(t.attachments ?? []).map(a => `\n     attached: ${a.path}`).join('')}`

export function firePrompt(list: readonly Todo[], free: number): string {
  const pending = list.filter(t => t.status === 'pending')
  const busy = list.filter(t => ['drafting', 'planning', 'running', 'paused', 'blocked'].includes(t.status))
  return `[todo] Fire: have an agent pick the next todos to work on, then grill the user on each pick and launch it, one at a time. Follow this protocol exactly.
If a todo is still being grilled or planned in this chat, or an earlier Fire still has picks waiting, finish those first.
1. Launch one Agent and wait for its answer (run_in_background: false; if it runs in the background all the same, go on when its answer arrives), with model: "sonnet" and the description "Pick the next todos". It only reads: it changes no files and runs no todo. Give it the two lists below and have it look at the repo (its docs, its code, recent commits) to choose:
   - first, the todo best worked on now: what matters most, what other todos wait on, and what is ready to start. Its number and age alone are no reason.
   - then any others that can run in parallel with it, with each other and with the work already under way: they would not change the same files, and none needs another's result. If in doubt, leave it out; one pick is a fine answer.
   - at most ${free} in all, best first, each with its number and a one-line reason.
Pending todos to choose from:
${pending.map(oneTodo).join('\n')}
Already under way, not to be picked:
${busy.map(oneTodo).join('\n') || '   - none'}
2. Show the user the picks in order, with the reasons, in a short table. Don't ask them to approve it.
3. Take the picks one at a time, in order. Call mcp__todo__exec {n: <the pick>} and end your turn: its own protocol arrives as the next prompt, and starts by grilling the user. Never have two in the interview at once.
   - The user says when a pick's grilling is done: "finished grilling", "move on", "next" or anything to that effect. Then launch its work as its protocol says, and once that runs in the background, don't wait for it to finish: call mcp__todo__exec for the next pick and end your turn.
   - If the user drops a pick (dismisses its questions, or decides against it), that ends only that todo: go on to the next. If mcp__todo__exec refuses one, say why in one line and go on to the next.
   - If the user asks to stop firing, leave the picks that remain as they are.
4. After the last pick, say in one line which todos were launched and which were not.`
}

export function restartPrompt(t: Todo, cap: number): string {
  return `[todo] Restart todo #${t.n} "${t.title}" from scratch with its current prompt (it is already settled: don't interview the user about it; any old worktrees stay where they are):
Prompt: ${t.prompt ?? asked(t)}
${FILES(t)}${RUN_STEPS(t, cap)}`
}

// What a resume knows that a fresh agent would not: the work the todo's agents
// kept, and what they did, newest last.
export type ResumeContext = { kept: Kept[]; digest: string; canWake: boolean }

export function resumePrompt(t: Todo, ctx: ResumeContext): string {
  const kept = keptLines(ctx.kept)
  const wake =
    !ctx.canWake
      ? `2. Its agent can't be woken (stopped by the user, or its session is gone): go straight to 3.`
      : t.mode === 'workflow' && t.runId
        ? `2. Call Workflow with {scriptPath: ${JSON.stringify(t.scriptPath ?? '')}, resumeFromRunId: ${JSON.stringify(t.runId)}} so finished agents come back from cache.${ctx.kept.length ? ' First edit the script so its merge agent also merges the kept branches above that no finished agent returned (an interrupted writer re-runs in a new worktree, so its partial commits would otherwise be left out).' : ''} If that call is refused or fails (the run belongs to another session or an earlier process), go to 3.`
        : `2. Send the stopped background agent ${JSON.stringify(t.taskId ?? '')} a SendMessage: "Continue the task where you stopped." It carries on in the worktree it had. If the message is refused (e.g. it was stopped by the user and won't be resumed) or the agent is unknown, go to 3.`
  return `[todo] Resume todo #${t.n} "${t.title}".
Its prompt: ${t.prompt ?? asked(t)}
${FILES(t)}Its last report: ${t.summary ?? '(none)'}${t.branch ? ` (branch ${t.branch})` : ''}
Work it kept (git worktrees of its agents):
${kept}
What its agents did before it stopped, newest last:
${ctx.digest || '   (nothing recorded)'}

Base branch: run git branch --show-current in the main checkout; that branch is <base>.
1. First, from its last report and its branch (git log origin/<base>..<branch>, without changing anything): if its work is already complete and checked, and only landing it was blocked by something outside the todo, relaunch nothing and redo nothing. Call mcp__todo__update {n: ${t.n}, status: "blocked", summary: "<the blocker>; branch <its branch>"}, tell the user in one line that ⇡ Land retries the landing once the blocker is cleared, and stop. Otherwise go on.
${wake}
3. Fallback: launch Agent with run_in_background: true and a description starting "[todo:${t.n}] " (no isolation: it works in a kept worktree)${t.model === undefined ? '' : `, and the model its work was on (${t.model}; the dearest, if there were several), or one step up (haiku, sonnet, opus, fable) if its record shows that model falling short`}. Its prompt: the todo's prompt above, then that it resumes work an earlier agent left, the kept worktrees and the record above, and these steps: cd into the first kept worktree (if it's gone or none was kept, git worktree add a new one, from that branch if it still exists, else off origin/<base>); read git log origin/<base>..HEAD, git status and git diff to see what's done; merge any other kept branches into it, keeping both sides' intent; then finish the task and land it under the git rules below, reporting as the progress rules below say.
4. Call mcp__todo__update {n: ${t.n}, status: "running"} only once the agent or run is actually going again. If neither 2 nor 3 started anything, call mcp__todo__update {n: ${t.n}, status: "${t.status}", summary: "resume failed: <why>"} and stop.
5. On its completion notification call mcp__todo__update {n: ${t.n}, status, summary: "<one line>", branch: "<its branch>", landed: "<the pushed commit's hash, if it landed>"}. ${OUTCOME} Once it landed, remove its worktree and every kept worktree above, and delete their local branches.

${GIT_RULES(t.n)}

${PROGRESS_RULES(t.n)}

${TAG_RULES(t.n)}`
}

// ⇡ Land: a blocked todo's work is finished and checked on its branch, and
// only its landing was held up by something outside it. Nothing is redone:
// Claude checks the blocker, and one agent retries the landing alone.
export function landPrompt(t: Todo, kept: readonly Kept[]): string {
  const branch = t.branch ?? '(not recorded: take it from the kept worktrees)'
  return `[todo] Land todo #${t.n} "${t.title}". Its work is finished and was checked on its branch; only landing it was blocked. Don't redo, rework or extend it. Follow this protocol exactly.
What blocked it: ${t.summary ?? '(no reason recorded)'}
Its branch: ${branch}
Work it kept (git worktrees of its agents):
${keptLines(kept)}

Base branch: run git branch --show-current in the main checkout; that branch is <base>.
1. Check the blocker from the main checkout, changing nothing (git status for files the work needs, git log origin/<base>..<base> for unpushed commits, git fetch origin for access).
2. Still blocked: launch nothing. Call mcp__todo__update {n: ${t.n}, status: "blocked", summary: "still blocked: <the blocker>; branch <its branch>"}, tell the user in one line what to clear, and stop. If the blocker clears later in this session, go on with step 3 yourself; don't wait for another ⇡ Land.
3. Cleared: launch Agent with run_in_background: true and a description starting "[todo:${t.n}] land" (no isolation: it works in the kept worktree), then call mcp__todo__update {n: ${t.n}, status: "running"}. Its prompt: that it lands finished work and changes nothing else, the branch and kept worktrees above, and these steps: cd into the worktree on that branch (gone? git worktree add one from the branch; the branch gone too? report the work lost); git fetch origin; if the branch's change is already on origin/<base> (landed by hand), push nothing and report that commit's hash as landed; otherwise land it under the git rules below, re-running every check on the rebased commit, and report as the progress rules below say. If it can't be launched, call mcp__todo__update {n: ${t.n}, status: "blocked", summary: "land didn't start: <why>; branch <its branch>"} and stop.
4. On its completion notification call mcp__todo__update {n: ${t.n}, status, summary: "<one line>", branch: "<its branch>", landed: "<the pushed commit's hash, if it landed>"}. ${OUTCOME} Once it landed, remove its worktree and every kept worktree above, and delete their local branches.

${GIT_RULES(t.n)}

${PROGRESS_RULES(t.n)}

${TAG_RULES(t.n)}`
}
