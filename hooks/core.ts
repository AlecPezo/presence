import type { HeldKind, HeldRecord, HeldRequest, Presence, Told } from '../types'

export const MINUTE = 60_000

/** Seven days: the longest away the timer takes. */
const MAX_MINUTES = 7 * 24 * 60

export const DEFAULT_PRESENCE: Presence = {
  status: 'here',
  since: 0,
  until: null,
  rev: 0,
  by: 'default',
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

/** Reads a stored presence, whatever an earlier version or a hand edit left there. */
export const asPresence = (value: unknown): Presence => {
  if (typeof value !== 'object' || value === null) {
    return DEFAULT_PRESENCE
  }
  const stored = value as Record<string, unknown>
  if (stored.status !== 'here' && stored.status !== 'away') {
    return DEFAULT_PRESENCE
  }
  const status = stored.status

  return {
    status,
    since: isFiniteNumber(stored.since) ? stored.since : 0,
    until: status === 'away' && isFiniteNumber(stored.until) ? stored.until : null,
    rev: isFiniteNumber(stored.rev) ? stored.rev : 0,
    by: typeof stored.by === 'string' ? stored.by : 'unknown',
  }
}

export const asHeldRecord = (value: unknown): HeldRecord | undefined => {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const stored = value as Record<string, unknown>
  if (typeof stored.project !== 'string' || !isFiniteNumber(stored.count) || !isFiniteNumber(stored.at)) {
    return undefined
  }

  return { project: stored.project, count: stored.count, at: stored.at }
}

/** What the model believes before it is told anything: the person is here. */
export const NOT_TOLD: Told = { status: 'here', until: null }

export const toldOf = (p: Presence): Told => ({ status: p.status, until: p.until })

/** What the shared file holds: the person's presence, and each running chat's held count. */
export type Board = { presence: Presence; held: Record<string, HeldRecord> }

export const emptyBoard = (): Board => ({ presence: DEFAULT_PRESENCE, held: {} })

export const asBoard = (value: unknown): Board => {
  if (typeof value !== 'object' || value === null) {
    return emptyBoard()
  }
  const stored = value as Record<string, unknown>
  const held: Record<string, HeldRecord> = {}
  if (typeof stored.held === 'object' && stored.held !== null) {
    for (const [id, record] of Object.entries(stored.held)) {
      const read = asHeldRecord(record)
      if (read !== undefined) {
        held[id] = read
      }
    }
  }

  return { presence: asPresence(stored.presence), held }
}

export const isSamePresence = (a: Presence, b: Presence): boolean =>
  a.status === b.status && a.since === b.since && a.until === b.until && a.rev === b.rev && a.by === b.by

const NO_TIMER = /^(no ?timer|none|open|off|indefinite(ly)?|until (i'?m |i am )?back|∞)$/
const UNIT = /(\d+(?:\.\d+)?)\s*(hours|hour|hrs|hr|h|minutes|minute|mins|min|m)(?![a-z])/g

/**
 * Minutes for `30`, `30m`, `1h`, `1h30m`, `1.5h`, `90 min`, `2 hours`; null
 * for no timer (empty, `no timer`, `until back`); undefined when unreadable.
 */
export const parseDuration = (text: string): number | null | undefined => {
  const typed = text.trim().toLowerCase()
  if (typed === '' || NO_TIMER.test(typed)) {
    return null
  }
  if (/^\d+(\.\d+)?$/.test(typed)) {
    return toMinutes(Number(typed))
  }
  let total = 0
  let isRead = false
  for (const match of typed.matchAll(UNIT)) {
    total += Number(match[1] ?? 0) * ((match[2] ?? '').startsWith('h') ? 60 : 1)
    isRead = true
  }
  const rest = typed.replace(UNIT, '').replace(/\band\b/g, '').replace(/[\s,]+/g, '')

  return isRead && rest === '' ? toMinutes(total) : undefined
}

const toMinutes = (minutes: number): number | undefined =>
  minutes > 0 ? Math.min(Math.max(1, Math.round(minutes)), MAX_MINUTES) : undefined

/** `2:40 PM` in the person's own time zone. */
export const formatClock = (ms: number): string => {
  try {
    return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  } catch {
    const date = new Date(ms)

    return `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`
  }
}

/** A countdown: `18:42`, or `1:05:09` past an hour. */
export const formatLeft = (ms: number): string => {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const ss = String(seconds).padStart(2, '0')

  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${ss}` : `${minutes}:${ss}`
}

/** `15 min`, `1 hr`, `1 hr 30 min`. */
export const formatSpan = (minutes: number): string => {
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) {
    return `${rest} min`
  }

  return rest === 0 ? `${hours} hr` : `${hours} hr ${rest} min`
}

/** `about 18 min`, `less than a minute`. */
export const roughLeft = (ms: number): string =>
  ms < MINUTE ? 'less than a minute' : `about ${formatSpan(Math.round(ms / MINUTE))}`

export const plural = (count: number, word: string): string =>
  `${count} ${word}${count === 1 ? '' : 's'}`

export const kindFor = (tool: string): HeldKind =>
  tool === 'AskUserQuestion' ? 'question' : tool === 'ExitPlanMode' ? 'plan' : 'permission'

export const kindLabel = (kind: HeldKind): string =>
  kind === 'question' ? 'Question' : kind === 'plan' ? 'Plan approval' : 'Approval'

const clip = (text: string, length = 90): string => {
  const line = text.replace(/\s+/g, ' ').trim()

  return line.length > length ? `${line.slice(0, length - 1)}…` : line
}

const field = (input: unknown, name: string): unknown =>
  typeof input === 'object' && input !== null ? (input as Record<string, unknown>)[name] : undefined

const text = (input: unknown, name: string): string | undefined => {
  const value = field(input, name)

  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

/** One short line saying what a held call wanted. */
export const summarize = (tool: string, input: unknown): string => {
  if (tool === 'AskUserQuestion') {
    const questions = field(input, 'questions')
    const first = Array.isArray(questions) ? text(questions[0], 'question') : undefined

    return clip(first ?? 'A question for you')
  }
  if (tool === 'ExitPlanMode') {
    return 'Review and approve the plan'
  }
  const command = text(input, 'command')
  if (command !== undefined) {
    return clip(`${tool}: ${command}`)
  }
  const path = text(input, 'file_path') ?? text(input, 'notebook_path') ?? text(input, 'path')
  if (path !== undefined) {
    const name = path.split(/[\\/]/).filter(part => part !== '').pop() ?? path

    return clip(`${tool}: ${name}`)
  }
  const target = text(input, 'url') ?? text(input, 'query') ?? text(input, 'description')
  if (target !== undefined) {
    return clip(`${tool}: ${target}`)
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool)

  return mcp === null ? tool : clip(`${mcp[1]}: ${mcp[2]}`)
}

export const projectName = (cwd: string): string =>
  cwd.split(/[\\/]/).filter(part => part !== '').pop() ?? 'this chat'

/** One sentence on where the person stands, for a command's output. */
export const statusSentence = (p: Presence, now: number): string => {
  if (p.status === 'here') {
    return 'You are marked at this device.'
  }
  if (p.until === null) {
    return `You are marked away since ${formatClock(p.since)}, with no timer.`
  }

  return `You are marked away until about ${formatClock(p.until)} (${formatLeft(p.until - now)} left).`
}

const backBy = (p: Presence, now: number): string =>
  p.until === null
    ? 'no return time set'
    : `expected back around ${formatClock(p.until)}, ${roughLeft(p.until - now)} from now`

/** The model's note about where the person stands, or undefined when it already knows. */
export const noteFor = (told: Told, p: Presence, now: number): string | undefined => {
  if (p.status === 'away') {
    if (told.status === 'away' && told.until === p.until) {
      return undefined
    }
    if (told.status === 'away') {
      return `[Presence] The user is still away from their device; their return time changed (${backBy(p, now)}). Requests that need them are still being held.`
    }

    return (
      `[Presence] The user has stepped away from their device (since ${formatClock(p.since)}, ${backBy(p, now)}). ` +
      'Until they are back, anything that needs them (permission prompts, AskUserQuestion, plan approval) is held automatically and not shown to them. ' +
      "Keep going with the work that doesn't need them and don't stop just to wait; collect what does need them and ask once they're back. " +
      'You will get a note when they return.'
    )
  }
  if (told.status !== 'away') {
    return undefined
  }

  return p.by === 'timer'
    ? "[Presence] The user's away timer has ended, so they are probably back at their device (not confirmed). Permission prompts and questions will be shown to them again; if you held anything for them, ask for it now."
    : '[Presence] The user is back at their device and can answer permission prompts and questions again. If you held anything for them while they were away, ask for it now.'
}

/** What the model reads in place of a held call's result. */
export const holdReason = (kind: HeldKind, p: Presence, now: number): string => {
  const head = `[Presence] The user is away from their device (${backBy(p, now)}).`
  if (kind === 'question') {
    return `${head} This question was not shown to them. If a reasonable default exists, go with it and say which you chose; otherwise keep the question and ask it when they are back (you will get a note). Don't stop just to wait.`
  }
  if (kind === 'plan') {
    return `${head} The plan was not shown for approval. Keep it ready and ask for approval again when they are back (you will get a note).`
  }

  return `${head} This call needs their approval, so it was held instead of shown and did not run. Don't retry it until they are back (you will get a note); carry on with work that doesn't need it, then ask for it again.`
}

/** The held list as a few lines for a command's output. */
export const heldLines = (held: readonly HeldRequest[]): string =>
  held
    .slice(-8)
    .map(item => `  • ${kindLabel(item.kind)}: ${item.summary} (${formatClock(item.at)})`)
    .join('\n')
