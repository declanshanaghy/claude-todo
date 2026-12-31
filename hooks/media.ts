import type { EngineInterface } from 'claude-code'

import type { Attachment } from '../types'
import { CWD } from './db'
import { altOf, baseName, isPicture, mediaTypeOf } from './images'

// What a todo's text carries besides text. A slash command is handed text
// alone: a pasted image arrives as `[Image #N]`, a dropped file as its path,
// an `@` mention as typed. Claude Code writes each pasted image to the
// session's image folder before the command runs, so that is where its bytes
// are found. Whatever may not outlive the session (every picture, PDF or
// recording, and any mentioned file outside the repo) is copied beside the
// database; the todo keeps a reference to it, never its bytes.

type $ = EngineInterface

const MEDIA = 'png|jpe?g|gif|webp|bmp|tiff?|heic|svg|pdf|mp3|m4a|wav|mp4|mov|webm'
const IS_MEDIA = new RegExp(`\\.(?:${MEDIA})$`, 'i')
const DOC_TYPES: Record<string, string> = { pdf: 'application/pdf', svg: 'image/svg+xml' }

const why = (err: unknown) => (err instanceof Error ? err.message : String(err))
const typeOf = (path: string) => DOC_TYPES[(path.split('.').pop() ?? '').toLowerCase()] ?? mediaTypeOf(path)

export type Mention = { ref: string; image: number } | { ref: string; path: string }

// The media `text` names, in order, each once: `[Image #N]`, an `@` mention
// (quoted when it has spaces), and an absolute or `~` path to a picture, PDF
// or recording, as a terminal pastes a dropped file (quoted, its spaces
// escaped, or bare: a space never runs on into another path, mention or
// URL). Any other path is only talked about, not attached.
export function mentionsIn(text: string): Mention[] {
  const out = new Map<string, Mention>()
  const patterns = [
    String.raw`\[Image #(?<image>\d+)\]`,
    String.raw`(?<![^\s(])@"(?<atQuoted>[^"\n]+)"`,
    String.raw`(?<![^\s(])@(?<at>(?:\\.|[^\s\\"])+)`,
    String.raw`(?<![^\s(])(?<q>["'])(?<quoted>(?:~|/)[^\n]*?\.(?:${MEDIA}))\k<q>`,
    String.raw`(?<![^\s(])(?<bare>(?:~/|/)(?:[^\s"']|[^\S\n](?![~/@[]|\S*://))*?\.(?:${MEDIA}))(?![\w/])`,
  ]
  for (const m of text.matchAll(new RegExp(patterns.join('|'), 'gi'))) {
    const g = m.groups ?? {}
    const ref = m[0].replace(/^(@(?!").*?)[.,;:!?)]+$/, '$1')
    if (g['image'] !== undefined) out.set(ref, { ref, image: Number(g['image']) })
    else {
      // A mention may name lines (`@a.ts#L3-9`) and end a sentence.
      const at = g['at']?.replace(/#L\d+(?:-L?\d+)?$/i, '').replace(/[.,;:!?)]+$/, '')
      const path = g['atQuoted'] ?? g['quoted'] ?? (at ?? g['bare'] ?? '').replace(/\\(.)/g, '$1')
      if (path !== '') out.set(ref, { ref, path })
    }
  }
  return [...out.values()]
}

// Runs a file command, throwing what it said when it fails.
async function must($: $, argv: string[]) {
  const r = await $.process.run(argv, CWD)
  if (r.exitCode !== 0) throw new Error(r.stderr.trim() || `${argv[0]} exited ${r.exitCode}`)
}

async function sizeOf($: $, path: string) {
  try {
    const s = await $.fs.stat(path)
    return s.kind === 'file' ? s.size : undefined
  } catch {
    return undefined
  }
}

// Claude Code's own temp folder for this user.
async function claudeTmp($: $) {
  const uid = (await $.process.run(['id', '-u'], CWD)).stdout.trim()
  return `${(await $.env.get('CLAUDE_CODE_TMPDIR')) ?? '/tmp'}/claude-${uid}`
}

// Makes a new, empty temp folder no other agent has, for one agent of todo
// #n; throws why it couldn't.
export async function agentTmp($: $, n: number) {
  const tmp = await claudeTmp($)
  await must($, ['mkdir', '-p', tmp])
  const r = await $.process.run(['mktemp', '-d', `${tmp}/todo-${n}-XXXXXXXX`], CWD)
  const made = r.stdout.trim()
  if (r.exitCode !== 0 || !made.startsWith(`${tmp}/`)) throw new Error(r.stderr.trim() || `mktemp exited ${r.exitCode} naming no folder`)
  return made
}

// The saved copy of the session's image #n. Claude Code keeps a session's
// pasted images in `<tmp>/claude-<uid>/<project>/<session>/images`, named by
// number; the session's id alone finds the folder, whatever the project's is
// called. Throws naming where it looked.
async function pastedImage($: $, n: number) {
  const id = await $.session.id()
  const tmp = await claudeTmp($)
  const r = await $.process.run(['sh', '-c', 'ls -d "$1"/*/"$2"/images/"$3".*', 'sh', tmp, id, String(n)], CWD)
  const hit = r.stdout.split('\n').find(p => p !== '')
  if (r.exitCode !== 0 || hit === undefined) throw new Error(`Claude Code saved no image #${n} in ${tmp}/*/${id}/images`)
  return hit
}

async function fullPath($: $, path: string) {
  if (path.startsWith('/')) return path
  if (path.startsWith('~/')) return `${(await $.env.get('HOME')) ?? '~'}${path.slice(1)}`
  return `${await $.session.cwd()}/${path.replace(/^\.\//, '')}`
}

export type Attached = { files: Attachment[]; missed: string[] }

// Resolves what `text` mentions, and the files `paths` names outright, to
// attachments. `have` are the todo's own already, which are left alone.
// `missed` says what could not be attached and why; it never throws, so the
// text is stored whatever became of its media.
export async function attach(
  $: $,
  o: { text: string; paths?: readonly string[]; have?: readonly Attachment[]; data: string; repo?: string },
): Promise<Attached> {
  const files: Attachment[] = []
  const missed: string[] = []
  const had = new Set((o.have ?? []).map(a => a.ref))
  const asked = new Set(o.paths ?? [])
  const all: Mention[] = [...mentionsIn(o.text), ...[...asked].map(p => ({ ref: p, path: p }))]
  let stamp: string | undefined
  for (const m of all) {
    if (had.has(m.ref)) continue
    had.add(m.ref)
    try {
      const from = 'image' in m ? await pastedImage($, m.image) : await fullPath($, m.path)
      const bytes = await sizeOf($, from)
      if (bytes === undefined) {
        // `@someone`, a folder, or a path only talked about stays text.
        if ('image' in m || asked.has(m.ref)) missed.push(`${m.ref}: no file at ${from}`)
        continue
      }
      const file: Attachment = { ref: m.ref, name: baseName(from), path: from, bytes, mediaType: typeOf(from) }
      const isKept = !IS_MEDIA.test(from) && o.repo !== undefined && from.startsWith(`${o.repo}/`)
      if (!isKept) {
        stamp ??= `${(await $.session.id()).slice(0, 8)}-${(await $.clock.now()).toString(36)}`
        const to = `${o.data}/media/${stamp}-${files.length}-${file.name.replace(/[^\w.-]+/g, '_')}`
        try {
          await must($, ['mkdir', '-p', `${o.data}/media`])
          await must($, ['cp', from, to])
          file.path = to
          file.isCopy = true
        } catch (err) {
          missed.push(`${m.ref} is attached where it is, ${from}, as it could not be copied: ${why(err)}`)
        }
      }
      files.push(file)
    } catch (err) {
      missed.push(`${m.ref}: ${why(err)}`)
    }
  }
  return { files, missed }
}

// Removes the copies the mod made for a todo that is gone; the originals stay.
// Resolves what could not be removed.
export async function dropCopies($: $, files: readonly Attachment[]) {
  const left: string[] = []
  for (const f of files) {
    if (!f.isCopy) continue
    try {
      await must($, ['rm', '-f', f.path])
    } catch (err) {
      left.push(`${f.path} could not be removed: ${why(err)}`)
    }
  }
  return left
}

export const canDraw = (a: Attachment) => isPicture(a.path)

// One line naming an attachment, for a prompt or the Details dialog.
export const attachmentLine = (a: Attachment) => (a.ref.includes(a.name) ? altOf(a) : `${a.ref} ${altOf(a)}`)
