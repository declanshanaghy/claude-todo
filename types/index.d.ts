export type TodoStatus =
  | 'pending'
  | 'drafting'
  | 'planning'
  | 'running'
  | 'paused'
  | 'stopped'
  | 'done'
  | 'failed'
  // Its work is complete and checked on its branch, but landing it is
  // blocked by something outside the todo: ⇡ Land retries the landing.
  | 'blocked'

export type Todo = {
  n: number
  title: string
  // What was typed or pasted, line breaks and all, when the title (its first
  // line) doesn't hold the whole of it.
  text?: string
  // The images and files it was given, by reference: never their bytes.
  attachments?: Attachment[]
  status: TodoStatus
  prompt?: string
  mode?: 'agent' | 'workflow'
  // The model (or models) its last run was launched on, and why, in one line:
  // Claude picks the cheapest likely to succeed once the prompt is settled.
  model?: string
  // Agent/Workflow tool calls made for this todo; agent.spawn links by them.
  toolUseIds: string[]
  // What TaskStop takes: the Workflow's taskId, or the background Agent's id.
  taskId?: string
  runId?: string
  scriptPath?: string
  summary?: string
  // Its git branch, and the commit it pushed to the base branch once landed.
  branch?: string
  landed?: string
  // When it turned done; the tree hides it once its time there is up.
  doneAt?: number
  hasRun: boolean
  // The session that put it in flight; another session shows it, and can take
  // it over.
  owner?: string
  // Its agent can't be woken again (stopped by the person, or taken over from
  // another session): ▶ Resume starts a fresh agent on the work it kept.
  isAgentGone?: boolean
  // What a report from outside its known agents said (see AgentNode): how far
  // the run is, 0 to 100, and the step it is on, in one line.
  percent?: number
  step?: string
}

// A prompt the host refused because the session was stopped, held until the
// person's next message, with the todo's state before it went into the chat.
// 🔥 Fire's, which belongs to no todo, is held as todo 0.
export type Queued = { n: number; text: string; status: TodoStatus; taskId?: string; runId?: string }

// A worktree a todo's agent left behind, found by its agent id in git.
export type Kept = { agentId: string; name: string; path: string; branch: string }

export type AgentNode = {
  agentId: string
  todoN: number
  parentAgentId?: string
  name: string
  wave?: number
  kind: 'agent' | 'workflow'
  isWorktree: boolean
  status: 'running' | 'paused' | 'stopped' | 'done' | 'failed'
  startedAt: number
  // What it last reported through mcp__todo__progress: how much of its own
  // task is finished, 0 to 100, the step it is on, in one line of at most 50
  // characters, and when it said so. The pane draws them with its todo.
  percent?: number
  step?: string
  stepAt?: number
}

export type Call = {
  id: string
  agentId: string
  tool: string
  arg: string
  // Each argument, stringified and capped, for the detail dialog.
  fields: { k: string; v: string }[]
  filePath?: string
  response?: string
  state: 'run' | 'ok' | 'err' | 'interrupted'
  ms?: number
  startedAt: number
  // The pictures its result carried, by reference: never their bytes.
  images?: ImageRef[]
}

// A picture a call's result carried: the file it was read from, or the sidecar
// its base64 was spooled to (`spooled`), loaded only when the dialog draws it.
export type ImageRef = {
  name: string
  path: string
  // Its size in bytes, when known.
  bytes?: number
  // `image/png`, `image/jpeg`, …
  mediaType: string
  spooled?: boolean
}

// An image or file attached to a todo. `ref` is how its text names it
// (`[Image #6]`, `@notes.md`, a path); `isCopy` marks a file the mod copied
// beside the database, which goes when the todo does.
export type Attachment = ImageRef & { ref: string; isCopy?: boolean }

// What an agent wrote between its tool calls: one model step's visible text.
// Kept in the calls table beside the calls, told apart by `kind`.
export type Turn = {
  kind: 'turn'
  id: string
  agentId: string
  text: string
  startedAt: number
}

export type Confirm = 'stop' | 'delete' | 'takeover'

// A status the header toggles in or out of the list. drafting and planning
// are the start of a run, so they show (and count) as running.
export type View = Exclude<TodoStatus, 'drafting' | 'planning'>

export type PaneUi = {
  // What the drill-down has open: `t<n>` a todo, `s<n>` its subtasks line,
  // `a<n>:<agentId>` one subtask's recent turns and calls.
  expanded: string[]
  confirm: { n: number; kind: Confirm } | null
  renaming: number | null
  justStopped: number[]
  // /todo noshow: keep the pane closed until /todo show.
  isHidden: boolean
  // The statuses the list shows, toggled in the header; absent (stored by an
  // earlier version), the default view.
  filter?: View[]
  // What `filter` was before blocked had a toggle: it shows blocked todos
  // wherever it showed failed ones. Read until a toggle drops it.
  shown?: View[]
  // What `shown` was before paused and stopped joined the default view (the
  // old default exactly reads as the new one): read until a toggle drops it.
  views?: View[]
  // What `views` was before that: read once, then dropped.
  view?: View[]
}

// What the view-only detail dialog shows.
export type Detail = { kind: 'agent'; agentId: string } | { kind: 'todo'; n: number } | null

declare module 'claude-code' {
  // Merges into the engine's own interface, which a type alias can't.
  // eslint-disable-next-line @typescript-eslint/consistent-type-definitions
  interface PluginState {
    todo: {
      // This session's copy of its directory's todos; the database holds them.
      list: Shaped<Todo[]>
      // Before 0.3: the session's own todos, migrated at session start.
      todos: Shaped<Todo[]>
      // The list's directory, the session root it came from, and the rev and
      // last call seq this copy stands at; stamp is the file's last mtimes.
      dir: string
      root: string
      rev: number
      seq: number
      stamp: string
      me: string
      fault: string
      warned: string
      persisted: boolean
      db: { bin: string; file: string } | null
      agents: Shaped<AgentNode[]>
      calls: Shaped<Call[]>
      turns: Shaped<Turn[]>
      // The call browser's unfolded blocks, how many windows of older entries
      // it shows, and its thumbnails: an image's path to the PNG drawn for it
      // ('mem' held in memory, '' when it can't be drawn).
      unfolded: string[]
      earlier: number
      thumbs: Record<string, string>
      ui: Shaped<PaneUi>
      cpuCap: number
      spin: number
      detail: Detail
      returnTo: string | null
      queued: Queued[]
      // Whether a surface draws the pane now; the status line counts while not.
      placed: boolean
      // The key of the element the pane's focus ring is on.
      ring: string | null
      // The first row of the list the window under the pane's header shows.
      offset: number
      // A done todo's time in the tree in ms (0 keeps it), and the todos past it.
      ttl: number
      expired: number[]
      // Whether the pane draws its hover labels (/todo tooltips): this
      // session's copy of $.store's `tooltips`, which keeps it across
      // sessions, so the pane's render can read it.
      tooltips: boolean
    }
  }
}
