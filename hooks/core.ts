// Presence for Claude Code. Copyright (c) 2026 AlecPezo. MIT License: see LICENSE.
import type { HeldKind, HeldRecord, HeldRequest, Presence, Told } from '../types'

export const MINUTE = 60_000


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
export const NOT_TOLD: Told = { status: 'here', until: null, response: '' }

export const toldOf = (p: Presence, response: Response): Told => ({
  status: p.status,
  until: p.until,
  response: p.status === 'away' ? response.text : '',
})

/** The profile every chat follows unless it picks another or has its own response. */
export const DEFAULT_PROFILE = 'Default'

/** The profiles a new board starts with; the person edits, adds and removes them. */
export const STARTER_PROFILES: Readonly<Record<string, string>> = {
  [DEFAULT_PROFILE]:
    "Keep working on what doesn't need me, making safe, reversible choices. Nothing destructive. Queue anything for me with queue_for_user.",
  Pause:
    'Finish the step you are on, leave the work in a clean state, queue anything still open with queue_for_user, and stop until I am back.',
  'Plan only':
    "Don't change any files. Read, investigate and write up a plan, and queue the decisions that need me with queue_for_user.",
  'Push on':
    'Keep working at full speed. Decide anything reversible yourself and keep a list of the choices you made. Only queue what truly needs my approval.',
}

/**
 * The away response a chat follows: which profile (or `This chat`), its text,
 * and where the choice came from.
 */
export type Response = { name: string; text: string; from: 'chat' | 'profile' | 'project' | 'default' }

/** This chat's own response, else its chosen profile, else this project's default, else Default. */
export const responseFor = (
  profiles: Readonly<Record<string, string>>,
  chatProfile: string,
  chatResponse: string,
  projectProfile = '',
): Response => {
  if (chatResponse.trim() !== '') {
    return { name: 'This chat', text: chatResponse.trim(), from: 'chat' }
  }
  const fallback = STARTER_PROFILES[DEFAULT_PROFILE] ?? ''
  if (chatProfile !== '' && profiles[chatProfile] !== undefined) {
    return { name: chatProfile, text: profiles[chatProfile] ?? fallback, from: 'profile' }
  }
  if (projectProfile !== '' && profiles[projectProfile] !== undefined) {
    return { name: projectProfile, text: profiles[projectProfile] ?? fallback, from: 'project' }
  }

  return { name: DEFAULT_PROFILE, text: profiles[DEFAULT_PROFILE] ?? fallback, from: 'default' }
}

/**
 * What the shared file holds: the presence, each running chat's held count,
 * the response profiles, each project's default profile, and the last
 * working-hours boundary any chat applied.
 */
export type Board = {
  presence: Presence
  held: Record<string, HeldRecord>
  profiles: Record<string, string>
  projectProfiles: Record<string, string>
  scheduleMark: number
}

export const emptyBoard = (): Board => ({
  presence: DEFAULT_PRESENCE,
  held: {},
  profiles: { ...STARTER_PROFILES },
  projectProfiles: {},
  scheduleMark: 0,
})

/** The key a project's default profile is kept under: its folder, spelled one way. */
export const projectKey = (cwd: string): string => cwd.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

const asProjectProfiles = (value: unknown): Record<string, string> => {
  const chosen: Record<string, string> = {}
  if (typeof value === 'object' && value !== null) {
    for (const [key, name] of Object.entries(value)) {
      if (typeof name === 'string' && name.trim() !== '') {
        chosen[key] = name
      }
    }
  }

  return chosen
}

/**
 * Adds a held item to a chat's list. The same request held again (the same
 * kind and summary) is counted on the one entry, moved to the end, not repeated.
 */
export const addHeld = (list: readonly HeldRequest[], item: HeldRequest, max: number): HeldRequest[] => {
  const same = list.find(one => one.kind === item.kind && one.summary === item.summary)
  if (same === undefined) {
    return [...list, item].slice(-max)
  }
  const merged: HeldRequest = { ...same, at: item.at, count: (same.count ?? 1) + 1 }

  return [...list.filter(one => one !== same), merged].slice(-max)
}

/** ` ×3` for a request held three times; nothing for one. */
export const timesNote = (item: HeldRequest): string => ((item.count ?? 1) > 1 ? ` ×${item.count ?? 1}` : '')

const asProfiles = (value: unknown): Record<string, string> => {
  const profiles: Record<string, string> = {}
  if (typeof value === 'object' && value !== null) {
    for (const [name, text] of Object.entries(value)) {
      if (typeof text === 'string' && name.trim() !== '' && text.trim() !== '') {
        profiles[name] = text
      }
    }
  }
  if (Object.keys(profiles).length === 0) {
    return { ...STARTER_PROFILES }
  }
  // The earlier, longer Default, never edited, becomes the current one.
  if (profiles[DEFAULT_PROFILE]?.startsWith("Keep going with everything that doesn't need me. Make reasonable, reversible")) {
    profiles[DEFAULT_PROFILE] = STARTER_PROFILES[DEFAULT_PROFILE] ?? ''
  }
  if (profiles[DEFAULT_PROFILE] === undefined) {
    profiles[DEFAULT_PROFILE] = STARTER_PROFILES[DEFAULT_PROFILE] ?? ''
  }

  return profiles
}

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

  return {
    presence: asPresence(stored.presence),
    held,
    profiles: asProfiles(stored.profiles),
    projectProfiles: asProjectProfiles(stored.projectProfiles),
    scheduleMark: isFiniteNumber(stored.scheduleMark) ? stored.scheduleMark : 0,
  }
}

/** `Name: text` as a profile (a full-width `：` too); undefined when there is no name or no text. */
export const parseProfile = (typed: string): { name: string; text: string } | undefined => {
  const at = typed.search(/[:：]/)
  if (at < 1) {
    return undefined
  }
  const name = typed.slice(0, at).trim().slice(0, 40)
  const text = typed.slice(at + 1).trim()

  return name === '' || text === '' ? undefined : { name, text }
}

export const isSamePresence = (a: Presence, b: Presence): boolean =>
  a.status === b.status && a.since === b.since && a.until === b.until && a.rev === b.rev && a.by === b.by

const UNIT = /(\d+(?:\.\d+)?)\s*(hours|hour|hrs|hr|h|minutes|minute|mins|min|m)(?![a-z])/g
/** Words around a time that say nothing about it: `away from 2hours 30m`, `for 1 hour`. */
const FILLER =
  /\b(away|afk|from|for|in|about|around|roughly|and|be|back|gone|i'?m|im|i|will|out|no ?timer|none|open|off|until|indefinite(ly)?)\b|[,.∞]/g

/**
 * Minutes as typed, before the cap: `30` (a bare number is minutes), `30m`,
 * `1h`, `2hours 30m`, `1.5h`, `90 min`, `away from 2hours 30m`; null for no
 * time at all (empty, `away`, `no timer`); undefined when unreadable.
 */
export const typedMinutes = (text: string): number | null | undefined => {
  const typed = text.trim().toLowerCase()
  let total = 0
  let isRead = false
  for (const match of typed.matchAll(UNIT)) {
    total += Number(match[1] ?? 0) * ((match[2] ?? '').startsWith('h') ? 60 : 1)
    isRead = true
  }
  const rest = typed.replace(UNIT, ' ').replace(FILLER, ' ').trim()
  if (!isRead && /^\d+(\.\d+)?$/.test(rest)) {
    return Number(rest) > 0 ? Math.max(1, Math.round(Number(rest))) : undefined
  }
  if (rest !== '') {
    return undefined
  }

  return isRead ? (total > 0 ? Math.max(1, Math.round(total)) : undefined) : null
}

/** The longest away timer: 48 hours. The smallest step is a minute. */
export const MAX_AWAY_MINUTES = 48 * 60

/** {@link typedMinutes}, capped at 48 hours. */
export const parseDuration = (text: string): number | null | undefined => {
  const minutes = typedMinutes(text)

  return typeof minutes === 'number' ? Math.min(minutes, MAX_AWAY_MINUTES) : minutes
}

/** `2:40 PM` in the person's own time zone. */
export const formatClock = (ms: number): string => {
  try {
    // Another day's time says which: a 48-hour away ends on a later day.
    const isToday = new Date(ms).toDateString() === new Date().toDateString()

    return isToday
      ? new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
      : new Date(ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })
  } catch {
    const date = new Date(ms)

    return `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`
  }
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
  kind === 'question' ? 'Question' : kind === 'plan' ? 'Plan approval' : kind === 'queued' ? 'Queued' : 'Approval'

/** The prompt an idle chat gets when the person is back and it has things waiting for them. */
export const resumeText = (held: readonly HeldRequest[]): string => {
  const list = held
    .slice(-12)
    .map(item => `- ${kindLabel(item.kind)}: ${item.summary}${timesNote(item)}`)
    .join('\n')

  return `I'm back at my device. Here is what was waiting for me:\n${list}\nPresent these as one short list I can answer at once, ask again for anything that was held, then carry on.`
}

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

  return p.until <= now
    ? `You are marked away. You expected to be back around ${formatClock(p.until)}; run /back when you are.`
    : `You are marked away until about ${formatClock(p.until)} (${formatSpan(Math.max(1, Math.ceil((p.until - now) / MINUTE)))} left).`
}

const backBy = (p: Presence, now: number): string =>
  p.until === null
    ? 'no return time set'
    : p.until <= now
      ? `expected back around ${formatClock(p.until)}, a time that has passed; still away until they say they are back`
      : `expected back around ${formatClock(p.until)}, ${roughLeft(p.until - now)} from now`

const QUEUE_HINT =
  'To leave them a question, decision, approval or review, call the queue_for_user tool: it is shown to them, and handed back to you, as soon as they return.'

const RETURN_ASK =
  'Present everything waiting for them (what you queued, what was held, and the choices you made on your own) as one short list they can answer at once, then carry on.'

/** The model's note about where the person stands, or undefined when it already knows. */
export const noteFor = (told: Told, p: Presence, now: number, response: Response): string | undefined => {
  if (p.status === 'away') {
    const isResponseNew = told.response !== response.text
    if (told.status === 'away' && told.until === p.until && !isResponseNew) {
      return undefined
    }
    const follow = `While they are away, follow their away response ("${response.name}"): ${response.text}`
    if (told.status === 'away') {
      const when = told.until === p.until ? '' : ` Their return time changed (${backBy(p, now)}).`

      return `[Presence] The user is still away from their device.${when}${isResponseNew ? ` ${follow}` : ''} Requests that need them are still being held.`
    }

    return (
      `[Presence] The user has stepped away from their device (since ${formatClock(p.since)}, ${backBy(p, now)}). ` +
      'Until they are back, anything that needs them (permission prompts, AskUserQuestion, plan approval) is held automatically and not shown to them. ' +
      `${follow} ${QUEUE_HINT} You will get a note when they return.`
    )
  }
  if (told.status !== 'away') {
    return undefined
  }

  return p.by === 'timer' || p.by === 'hours'
    ? `[Presence] The user's away time has ended, so they are probably back at their device (not confirmed). Permission prompts and questions will be shown to them again. ${RETURN_ASK}`
    : `[Presence] The user is back at their device and can answer permission prompts and questions again. ${RETURN_ASK}`
}

/** What the model reads in place of a held call's result. */
export const holdReason = (kind: HeldKind, p: Presence, now: number): string => {
  const head = `[Presence] The user is away from their device (${backBy(p, now)}).`
  if (kind === 'question') {
    return `${head} This question was not shown to them but is queued for when they are back. If a reasonable, reversible default exists, go with it and say which you chose; otherwise leave it queued. Don't stop just to wait.`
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
    .map(item => `  • ${kindLabel(item.kind)}: ${item.summary}${timesNote(item)} (${formatClock(item.at)})`)
    .join('\n')
