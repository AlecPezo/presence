// Presence for Claude Code. Copyright (c) 2026 AlecPezo. MIT License: see LICENSE.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, PluginOptions, Register, ResolveInput } from 'claude-code'

import type { Elsewhere, HeldRecord, HeldRequest, Presence } from '../types'
import {
  DEFAULT_PRESENCE,
  MINUTE,
  NOT_TOLD,
  addHeld,
  asBoard,
  emptyBoard,
  formatClock,
  formatSpan,
  heldLines,
  holdReason,
  isSamePresence,
  kindFor,
  kindLabel,
  noteFor,
  MAX_AWAY_MINUTES,
  parseDuration,
  typedMinutes,
  plural,
  projectKey,
  projectName,
  statusSentence,
  summarize,
  timesNote,
  toldOf,
  DEFAULT_PROFILE,
  STARTER_PROFILES,
  parseProfile,
  responseFor,
  resumeText,
} from './core'
import type { Board, Response } from './core'
import { lastBoundary, nextStart, parseHours } from './schedule'
import type { Hours } from './schedule'

type Dollar = EngineInterface

const PANE = 'presence'
const TITLE = 'Presence'
const PRESETS = [15, 30, 60, 120] as const
const EXTEND_MINUTES = 15
/** Below this many columns (a phone) the label shortens its titles. */
const NARROW_COLUMNS = 64
/** The width of the captions that start the label's option rows, so the buttons line up. */
const CAPTION_COLUMNS = 12
const MAX_HELD = 30
/** How long past the return time, with no /back, before a chat stops and waits idle. */
const IDLE_AFTER_MS = 10 * MINUTE
const STALE_HELD_MS = 12 * 60 * MINUTE
/** The tool the model calls to leave the person an item while they're away. */
const QUEUE_TOOL = 'queue_for_user'
/** How often a chat looks for another chat's change: one stat of the shared file, read only when it changed. */
const POLL_MS = 3000
/** How long after the person is back an idle chat asks for what waited: a command's hook has let go of the turn by then. */
const RESUME_DELAY_MS = 500

// Change a tag when its value's fields change: it declines what an earlier
// version stored, which outlives a reload.
const presenceAtom = atom({ plugin: 'presence', key: 'presence' } as const, DEFAULT_PRESENCE, {
  shape: 'presence-1',
})
const nowAtom = atom({ plugin: 'presence', key: 'now' } as const, 0)
const heldAtom = atom({ plugin: 'presence', key: 'held' } as const, [], { shape: 'held-1' })
const elsewhereAtom = atom({ plugin: 'presence', key: 'elsewhere' } as const, [], {
  shape: 'elsewhere-1',
})
const toldAtom = atom({ plugin: 'presence', key: 'told' } as const, NOT_TOLD, { shape: 'told-2' })
const profilesAtom = atom({ plugin: 'presence', key: 'profiles' } as const, { ...STARTER_PROFILES }, {
  shape: 'profiles-1',
})
// This chat's own choice, kept with the conversation so a resume brings it back.
const chatProfileAtom = atom({ plugin: 'presence', key: 'chatProfile' } as const, '')
const chatResponseAtom = atom({ plugin: 'presence', key: 'chatResponse' } as const, '')
const bandOpenAtom = atom({ plugin: 'presence', key: 'bandOpen' } as const, '')
const busyAtom = atom({ plugin: 'presence', key: 'isBusy' } as const, false)
/** Whether the Presence pane is placed and is the one the side panel shows. */
const panelOpenAtom = atom({ plugin: 'presence', key: 'isPanelOpen' } as const, false)
/** The profile this chat's project uses by default, mirrored from the board. */
const projectProfileAtom = atom({ plugin: 'presence', key: 'projectProfile' } as const, '')
const engineMode = { plugin: 'engine', key: 'mode' } as const

// ---- the person's settings (/config) -----------------------------------------------

type Settings = {
  /** Minutes a prompt may wait unanswered before the person is marked away; 0 never. */
  autoAwayMinutes: number
  /** Away outside these; undefined for none. */
  hours: Hours | undefined
  notifications: boolean
  notifyFinished: boolean
  /** Actions (tool calls) a chat may take while the person is away; 0 for no limit. */
  awayActionLimit: number
  terminalLine: boolean
  /** A folder a cloud drive syncs between the person's computers; empty for this computer alone. */
  syncFolder: string
  /** The away and back command names, without the slash: `afk` and `back` unless the person renames them. */
  awayCommand: string
  /** Every name the away command answers to: `afk` and `away` by default. */
  awayCommands: string[]
  backCommand: string
}

/** The settings from the plugin's `userConfig` values, each falling back to its default. */
const readSettings = (options: PluginOptions): Settings => {
  const number = (key: string, fallback: number): number => {
    const value = options[key]

    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
  }
  const flag = (key: string, fallback: boolean): boolean => {
    const value = options[key]

    return typeof value === 'boolean' ? value : fallback
  }
  const text = (key: string, fallback: string): string => {
    const value = options[key]

    return typeof value === 'string' ? value : fallback
  }

  return {
    autoAwayMinutes: number('auto_away_minutes', 10),
    hours: parseHours(text('working_hours', '')),
    notifications: flag('notifications', true),
    notifyFinished: flag('notify_when_finished', true),
    awayActionLimit: Math.floor(number('away_action_limit', 0)),
    terminalLine: flag('terminal_line', true),
    syncFolder: text('sync_folder', '').trim().replace(/[\\/]+$/, ''),
    ...awayNames(text('away_command', 'afk, away')),
    backCommand: commandName(text('back_command', 'back'), 'back'),
  }
}

/** The away command's names from a list such as `afk, away`; the first is the one hints show. */
const awayNames = (typed: string): { awayCommand: string; awayCommands: string[] } => {
  const names = [...new Set(typed.split(/[\s,]+/).filter(Boolean).map(name => commandName(name, '')).filter(Boolean))]
  const list = names.length > 0 ? names : ['afk', 'away']

  return { awayCommand: list[0] ?? 'afk', awayCommands: list }
}

/** A command name as typed (with or without its slash); the default when it is not one, or is /presence. */
const commandName = (typed: string, fallback: string): string => {
  const name = typed.trim().replace(/^\//, '').toLowerCase()

  return /^[a-z][a-z0-9-]{0,30}$/.test(name) && name !== 'presence' ? name : fallback
}

let settings: Settings = readSettings({})

// This load's own working values: a reload starts them over, and `register`
// and `session.start` run again.
let poller: { cancel: () => void } | undefined
let isPolling = false
let project = 'this chat'
/** The `since` of the away this session last sent a notification for. */
let notifiedFor = -1
/** Set when the person came back to an idle chat with things waiting: sent as a prompt a moment later. */
let resumePrompt: string | undefined
/** The presence this load last mirrored, so a poll that finds no change touches no state. */
let seen: Presence | undefined
let sessionId = ''
let isTerminalSession = false
/** Mirrors `busyAtom`, so a state change costs no read. */
let isBusyNow = false
/** Whether this plugin has its pane open (placed or not): only then is its visibility checked. */
let isPaneOpen = false
/** The minutes left the label last showed, so the countdown redraws once a minute, not every poll. */
let shownMinute = -1
/** The other chats' held counts as last drawn, to redraw only on a change. */
let seenElsewhere = '[]'
/** For `/presence debug`: what the last open of the panel answered, and where the label was drawn. */
let lastOpen = 'not opened yet'
const labelSurfaces = new Set<string>()
/** This chat's project folder, as the board keys its default profile. */
let projectPath = ''
/** The main loop's running turn, from its `turn.start`: what a released wait ends. */
let turnId: string | undefined
/** Whether this chat waits on the person now: a permission prompt or a question on screen. */
let isWaiting = false
/** Fires when a wait has gone unanswered for the set minutes. */
let waitTimer: { cancel: () => void } | undefined
/** What the person was last asked here while present: held if they leave it unanswered. */
let lastAsk: { tool: string; input: unknown } | undefined
/** The away (its `since`) the action count below belongs to. */
let budgetSince = -1
let awayActions = 0
let isBudgetTold = false

/** Remembers that an app drew the label, for `/presence debug`. */
const noteLabel = (surface: string): void => {
  if (!labelSurfaces.has(surface)) {
    labelSurfaces.add(surface)
    trace(`label drawn on ${surface}`)
  }
}

// A short trace kept in memory for `/presence debug`: start, opens, closes, panel seats.
const traceLines: string[] = []
const tracedRenders = new Set<string>()

const trace = (line: string): void => {
  traceLines.push(`${new Date().toISOString().slice(11, 19)} ${line}`)
  if (traceLines.length > 30) {
    traceLines.splice(0, traceLines.length - 30)
  }
}

// ---- the shared board ---------------------------------------------------------
//
// One file every chat on this machine reads and writes, whichever copy of the
// plugin it runs and wherever that copy was installed from: `$.store` is kept
// per install, so two installs (a marketplace's, a folder's) would not share it.

let boardPath: string | undefined

/** Claude Code's settings folder: `~/.claude`, or `CLAUDE_CONFIG_DIR`. */
const configDirOf = async ($: Dollar): Promise<string> =>
  (await $.env.get('CLAUDE_CONFIG_DIR')) ??
  `${(await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '.'}/.claude`

/**
 * The shared file: in the sync folder when one is set (a cloud drive carries it
 * to the person's other computers), else in Claude Code's settings folder.
 */
const pathOfBoard = async ($: Dollar): Promise<string> => {
  if (boardPath === undefined) {
    boardPath =
      settings.syncFolder === ''
        ? `${await configDirOf($)}/presence/shared.json`
        : `${settings.syncFolder}/claude-presence.json`
  }

  return boardPath
}

type BoardRead = { board: Board; version: number | undefined }

/** The board as this chat last read or wrote it: a stat that finds the same version skips the read. */
let cached: { board: Board; version: number } | undefined

/** The board and the version it stands at; undefined when it could not be read whole (mid-write). */
const readBoard = async ($: Dollar): Promise<BoardRead | undefined> => {
  const path = await pathOfBoard($)
  let version: number | undefined
  try {
    version = (await $.fs.stat(path)).version
  } catch {
    return { board: emptyBoard(), version: 0 }
  }
  if (cached !== undefined && cached.version === version) {
    return cached
  }
  try {
    const text = await $.fs.read(path)
    const board = asBoard(JSON.parse(typeof text === 'string' ? text : ''))
    cached = version === undefined ? undefined : { board, version }

    return { board, version }
  } catch {
    return undefined
  }
}

/** Writes the board only while it stands where it was read; false when another chat wrote first. */
const writeBoard = async ($: Dollar, board: Board, version: number | undefined): Promise<boolean> => {
  const path = await pathOfBoard($)
  const text = JSON.stringify(board, null, 2)
  cached = undefined
  if (version === undefined) {
    await $.fs.write(path, text)

    return true
  }
  const written = await $.fs.write(path, text, { ifVersion: version })
  if (written.isSet && written.version !== undefined) {
    cached = { board, version: written.version }
  }

  return written.isSet
}

/** Applies `change` to the board, again on a miss; the board as written, or undefined. */
const updateBoard = async (
  $: Dollar,
  change: (board: Board, now: number) => Board | undefined,
): Promise<Board | undefined> => {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const got = await readBoard($)
    if (got === undefined) {
      continue
    }
    const next = change(got.board, await $.clock.now())
    if (next === undefined) {
      return got.board
    }
    if (await writeBoard($, next, got.version)) {
      return next
    }
  }

  return undefined
}

/** The profiles and this project's default this load last mirrored, to redraw and re-tell only on a change. */
let seenProfiles = ''
let seenProjectProfile = ''

const adoptProfiles = async ($: Dollar, board: Board): Promise<void> => {
  const text = JSON.stringify(board.profiles)
  if (text !== seenProfiles) {
    seenProfiles = text
    await update($, profilesAtom, () => board.profiles)
  }
  const mine = board.projectProfiles[projectPath] ?? ''
  if (mine !== seenProjectProfile) {
    seenProjectProfile = mine
    await update($, projectProfileAtom, () => mine)
  }
}

/** The away response this chat follows now: its own, its profile, its project's, else Default. */
const currentResponse = async ($: Dollar): Promise<Response> =>
  responseFor(
    await read($, profilesAtom),
    await read($, chatProfileAtom),
    await read($, chatResponseAtom),
    await read($, projectProfileAtom),
  )

/** Reads the shared presence (from `read` when given); an away whose timer ran out turns back to here. */
const readShared = async ($: Dollar, at?: number, read?: BoardRead): Promise<Presence> => {
  const got = read ?? (await readBoard($))
  if (got === undefined) {
    return seen ?? DEFAULT_PRESENCE
  }
  await adoptProfiles($, got.board)
  // The timer only says when the person expects to be back: they stay away
  // until they say they're back themselves.
  return got.board.presence
}

const changeShared = async (
  $: Dollar,
  change: (p: Presence, now: number) => Omit<Presence, 'rev'>,
): Promise<Presence> => {
  let written: Presence | undefined
  await updateBoard($, (board, now) => {
    written = { ...change(board.presence, now), rev: board.presence.rev + 1 }

    return { ...board, presence: written }
  })
  if (written === undefined) {
    throw new Error('presence: could not write the shared status')
  }
  await adopt($, written)
  await logChange($, written)

  return written
}

/** The status this load last wrote to the log, so a repeat (back while back) adds no line. */
let loggedStatus: string | undefined

/** Where this chat runs, for the log: the app, VS Code, a terminal, or a phone. */
const placeOf = async ($: Dollar): Promise<string> => {
  if (isTerminalSession) {
    return 'terminal'
  }
  const surfaces = await $.session.surfaces()

  return surfaces.includes('desktop')
    ? 'desktop app'
    : surfaces.includes('vscode')
      ? 'VS Code'
      : surfaces.includes('mobile')
        ? 'phone'
        : 'no app attached'
}

/**
 * One line in the log, `~/.claude/presence/log.txt`, when this chat marks the
 * person away or back: the time, what changed, how, and where. Kept on this
 * computer only (never in the sync folder), at most 1000 lines.
 */
const logChange = async ($: Dollar, p: Presence): Promise<void> => {
  const what = p.status === 'away' ? `away${p.until === null ? '' : ` until ${formatClock(p.until)}`}` : 'back'
  if (loggedStatus === what) {
    return
  }
  loggedStatus = what
  try {
    const path = `${await configDirOf($)}/presence/log.txt`
    const how = p.by === 'command' ? 'command' : p.by === 'panel' ? 'button' : p.by
    const when = new Date(await $.clock.now()).toISOString().replace('T', ' ').slice(0, 19)
    const line = `${when}  ${what}  (by ${how}, ${await placeOf($)}, chat in ${project})`
    let old = ''
    if (await $.fs.stat(path).then(() => true, () => false)) {
      old = String(await $.fs.read(path))
    }
    const lines = [...old.split('\n').filter(Boolean), line].slice(-1000)
    await $.fs.write(path, `${lines.join('\n')}\n`)
  } catch (error) {
    trace(`log: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** `/presence log`: the last lines of the log. */
const logTail = async ($: Dollar): Promise<string> => {
  const path = `${await configDirOf($)}/presence/log.txt`
  try {
    const lines = String(await $.fs.read(path)).split('\n').filter(Boolean).slice(-15)

    return lines.length === 0 ? 'Nothing logged yet.' : `Away and back, newest last (${path}):\n${lines.join('\n')}`
  } catch {
    return 'Nothing logged yet.'
  }
}

const setAway = ($: Dollar, minutes: number | null, by: string): Promise<Presence> =>
  changeShared($, (p, now) => ({
    status: 'away',
    since: p.status === 'away' ? p.since : now,
    // No time given: the longest away, 48 hours.
    until: now + (minutes ?? MAX_AWAY_MINUTES) * MINUTE,
    by,
  }))

const setHere = ($: Dollar, by: string): Promise<Presence> =>
  changeShared($, (p, now) =>
    p.status === 'here' ? { ...p } : { status: 'here', since: now, until: null, by },
  )

const extendAway = ($: Dollar, minutes: number): Promise<Presence> =>
  changeShared($, (p, now) =>
    p.status === 'away'
      ? { ...p, until: Math.max(p.until ?? now, now) + minutes * MINUTE, by: 'panel' }
      : { status: 'away', since: now, until: now + minutes * MINUTE, by: 'panel' },
  )

/** Mirrors the shared presence into this session, and reacts when it changed. */
const adopt = async ($: Dollar, p: Presence, at?: number): Promise<void> => {
  if (seen !== undefined && isSamePresence(seen, p)) {
    return
  }
  const before = seen ?? (await read($, presenceAtom))
  seen = p
  if (isSamePresence(before, p)) {
    return
  }
  const now = at ?? (await $.clock.now())
  await update($, presenceAtom, () => p)
  await update($, nowAtom, () => now)
  if (p.status === 'away' && before.status !== 'away') {
    notifiedFor = -1
    // A prompt on screen as the person leaves is held like any other.
    await releaseWaiting($, p)
  }
  if (before.status === 'away' && p.status === 'here') {
    const held = await read($, heldAtom)
    if (held.length > 0) {
      await update($, bandOpenAtom, () => 'presence')
      if (p.by === 'timer' || p.by === 'hours') {
        // Presumed back, not seen: say what waits, and let the person start it.
        await notify(
          $,
          `Your away timer ended. ${plural(held.length, 'item')} waiting for you in ${project}.`,
          'back',
        )
      } else {
        // The person said they're back: every idle chat with something waiting
        // presents it now, so they can answer at once. A running one is told.
        await resumeIfIdle($)
      }
    }
  }
  await tellIfRunning($, p, now)
}

// ---- telling Claude -------------------------------------------------------------

const appendNote = async ($: Dollar, text: string): Promise<void> => {
  await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })
}

/** A running chat hears a change at its next model request; an idle one with its next prompt. */
const tellIfRunning = async ($: Dollar, p: Presence, now: number): Promise<void> => {
  if (!isBusyNow) {
    return
  }
  const response = await currentResponse($)
  const note = noteFor(await read($, toldAtom), p, now, response)
  if (note === undefined) {
    return
  }
  await update($, toldAtom, () => toldOf(p, response))
  await appendNote($, note)
}

/** After this chat's response changed: a running chat hears it now, an idle one with its next prompt. */
const retellResponse = async ($: Dollar): Promise<void> => {
  await tellIfRunning($, seen ?? (await readShared($)), await $.clock.now())
}

// ---- held requests ----------------------------------------------------------------

const mySessionId = async ($: Dollar): Promise<string> => {
  if (sessionId === '') {
    sessionId = await $.session.id()
  }

  return sessionId
}

/** Writes this chat's held count to the board; a chat that ended without saying so is dropped then. */
const publishHeld = async ($: Dollar, held: readonly HeldRequest[]): Promise<void> => {
  const mine = await mySessionId($)
  await updateBoard($, (board, now) => {
    if (held.length === 0 && board.held[mine] === undefined) {
      return undefined
    }
    const rest = Object.fromEntries(
      Object.entries(board.held).filter(([id, record]) => id !== mine && now - record.at <= STALE_HELD_MS),
    )
    const record: HeldRecord = { project, count: held.length, at: now }

    return { ...board, held: held.length === 0 ? rest : { ...rest, [mine]: record } }
  })
}

const clearHeld = async ($: Dollar): Promise<void> => {
  if ((await read($, heldAtom)).length === 0) {
    return
  }
  await update($, heldAtom, () => [])
  await publishHeld($, [])
}

/** Holds a call that needs the person while they're away: the reason the model reads, else undefined. */
const holdIfAway = async ($: Dollar, tool: string, input: unknown): Promise<string | undefined> => {
  const p = await readShared($)
  await adopt($, p)
  if (p.status !== 'away') {
    // Shown to the person: remembered, should it go unanswered while they turn out to be away.
    lastAsk = { tool, input }

    return undefined
  }
  const now = await $.clock.now()
  const kind = kindFor(tool)
  const item: HeldRequest = {
    id: `${now}-${Math.floor(Math.random() * 1_000_000)}`,
    kind,
    tool,
    summary: summarize(tool, input),
    at: now,
  }
  const held = await update($, heldAtom, list => addHeld(list, item, MAX_HELD))
  // A chat that hasn't had the away note yet (and the response to follow) gets it now.
  const response = await currentResponse($)
  const note = noteFor(await read($, toldAtom), p, now, response)
  if (note !== undefined) {
    await update($, toldAtom, () => toldOf(p, response))
    await appendNote($, note)
  }
  await publishHeld($, held)
  if (notifiedFor !== p.since) {
    notifiedFor = p.since
    await notify($, `Claude in ${project} is holding a request until you're back: ${item.summary}`, 'held')
  }

  return holdReason(kind, p, now)
}

const stopWaitTimer = (): void => {
  waitTimer?.cancel()
  waitTimer = undefined
}

/** A prompt went unanswered for the set minutes: the person is marked away, which releases it. */
const autoAway = async ($: Dollar): Promise<void> => {
  waitTimer = undefined
  if (!isWaiting || seen?.status === 'away') {
    return
  }
  await notify(
    $,
    `Nothing answered in ${project} for ${settings.autoAwayMinutes} min, so Presence marked you away. Claude carries on with what doesn't need you.`,
    'auto-away',
  )
  await setAway($, null, 'auto')
}

/**
 * The person is away while this chat waits on them (they left with a prompt
 * on screen, or never answered it): the wait is held like any other ask. Its
 * turn ends, and a note from Presence starts the next, so Claude carries on.
 */
const releaseWaiting = async ($: Dollar, p: Presence): Promise<void> => {
  const running = turnId
  if (!isWaiting || running === undefined) {
    return
  }
  isWaiting = false
  stopWaitTimer()
  const ask = lastAsk ?? { tool: 'request', input: undefined }
  lastAsk = undefined
  const now = await $.clock.now()
  const kind = kindFor(ask.tool)
  const item: HeldRequest = {
    id: `${now}-${Math.floor(Math.random() * 1_000_000)}`,
    kind,
    tool: ask.tool,
    summary: summarize(ask.tool, ask.input),
    at: now,
  }
  const held = await update($, heldAtom, list => addHeld(list, item, MAX_HELD))
  await publishHeld($, held)
  try {
    await $.turn.abort({ turnId: running })
  } catch (error) {
    trace(`release: ${error instanceof Error ? error.message : String(error)}`)

    return
  }
  const why =
    p.by === 'auto'
      ? `The user didn't answer for ${settings.autoAwayMinutes} min, so Presence marked them away.`
      : 'The user stepped away while this was waiting for them.'
  const text = `[Presence] ${why} What you were waiting on is held for them: ${item.summary}.\n${holdReason(kind, p, now)}`
  // A moment later: a command's own hook (/away) holds its turn until it returns.
  $.clock.after(RESUME_DELAY_MS, () => {
    void $.prompt.submit({ text, wait: false }).catch(() => undefined)
  })
}

/**
 * The away budget: past the set number of actions while the person is away,
 * every further action is refused with a note to stop and sum up. The queue
 * tool stays open, so what is left still reaches them.
 */
const overBudget = async ($: Dollar, tool: string): Promise<string | undefined> => {
  const p = seen
  if (p?.status === 'away' && p.until !== null && (await $.clock.now()) >= p.until + IDLE_AFTER_MS && tool !== `mcp__presence__${QUEUE_TOOL}`) {
    return '[Presence] The user is past their return time and has not said they are back. Stop here: run nothing else, and end your turn with a short summary. The chat waits idle until they run /back.'
  }
  const limit = settings.awayActionLimit
  if (limit <= 0 || p === undefined || p.status !== 'away' || tool === `mcp__presence__${QUEUE_TOOL}`) {
    return undefined
  }
  if (budgetSince !== p.since) {
    budgetSince = p.since
    awayActions = 0
    isBudgetTold = false
  }
  awayActions += 1
  if (awayActions <= limit) {
    return undefined
  }
  if (!isBudgetTold) {
    isBudgetTold = true
    await notify($, `Claude in ${project} stopped: it used the away budget of ${limit} actions.`, 'budget')
  }

  return `[Presence] The away budget is used up: ${limit} actions while the user is away. Don't run anything else. Queue what is left with queue_for_user and end your turn with a short summary; the user picks it up when they are back.`
}

/**
 * After the person says they're back: an idle chat with held requests asks for
 * them again. A timer submits the prompt a moment later: a command's own hook
 * may not, since the prompt would wait on the turn that hook holds.
 */
const resumeIfIdle = async ($: Dollar): Promise<boolean> => {
  const held = await read($, heldAtom)
  if (held.length === 0 || isBusyNow) {
    return false
  }
  resumePrompt = resumeText(held)
  await clearHeld($)
  $.clock.after(RESUME_DELAY_MS, () => {
    void resumeIfWanted($).catch(() => undefined)
  })

  return true
}

/** Sends the waiting resume prompt once the chat is idle (here, or when its turn ends). */
const resumeIfWanted = async ($: Dollar): Promise<void> => {
  if (resumePrompt === undefined || isBusyNow) {
    return
  }
  const text = resumePrompt
  resumePrompt = undefined
  void $.prompt.submit({ text, asUser: true }).catch(() => undefined)
}

/** The model's own queue: an item it leaves the person while they're away, shown when they return. */
const queueForUser = async ($: Dollar, item: string, needs: string): Promise<string> => {
  const now = await $.clock.now()
  const p = await readShared($, now)
  const entry: HeldRequest = {
    id: `${now}-${Math.floor(Math.random() * 1_000_000)}`,
    kind: 'queued',
    tool: QUEUE_TOOL,
    summary: `${needs === '' ? '' : `${needs}: `}${item}`.replace(/\s+/g, ' ').trim().slice(0, 200),
    at: now,
  }
  const held = await update($, heldAtom, list => addHeld(list, entry, MAX_HELD))
  await publishHeld($, held)
  if (p.status !== 'away') {
    return 'Queued. The user is at their device right now, so you can also ask them directly.'
  }

  return `Queued (${held.length} waiting). It will be shown to the user, and handed back to you, as soon as they are back. Carry on with what doesn't need them.`
}

/** The other chats holding requests, from a board already read; drawn again only on a change. */
const refreshElsewhere = async ($: Dollar, board: Board, now: number): Promise<void> => {
  const mine = await mySessionId($)
  const found: Elsewhere[] = Object.entries(board.held)
    .filter(([id, record]) => id !== mine && record.count > 0 && now - record.at <= STALE_HELD_MS)
    .map(([id, record]) => ({ sessionId: id, project: record.project, count: record.count }))
  const text = JSON.stringify(found)
  if (text !== seenElsewhere) {
    seenElsewhere = text
    await update($, elsewhereAtom, () => found)
  }
}

// ---- what the person sees outside the panel ---------------------------------------

const notify = async ($: Dollar, text: string, key: string): Promise<void> => {
  if (!settings.notifications) {
    return
  }
  try {
    await $.ui.notify(text, { title: 'Claude Code · Presence', key })
  } catch {
    // Notifications are a courtesy: a refusal changes nothing here.
  }
}

/** How the response in use is named: this chat's own, a profile, or a profile this project uses. */
const responseLabel = (response: Response): string =>
  response.from === 'chat' ? 'This chat' : response.from === 'project' ? `${response.name} (project)` : response.name

/** Minutes left on an away, at least one while any remains. */
const minutesLeft = (until: number, now: number): number => Math.max(1, Math.ceil((until - now) / MINUTE))

/** The first line of a reply, without Markdown marks, short enough for a notification. */
const firstLine = (text: string): string => {
  const line =
    text
      .split('\n')
      .map(one => one.replace(/^[\s#>*\-`_]+/, '').replace(/[*_`]/g, '').trim())
      .find(one => one !== '') ?? ''

  return line.length > 120 ? `${line.slice(0, 119)}…` : line
}

/**
 * The side panel's Away responses tab: what being away means to Claude, every
 * profile with its full text, and the places to change them, this project's
 * default among them.
 */
const responsesTab = async ($: Dollar, e: ResolveInput<'Pane'>) => {
  const { Box, Button, Input, Text } = $.ui.resolve(e)
  const profiles = await read($, profilesAtom)
  const chatProfile = await read($, chatProfileAtom)
  const chatResponse = await read($, chatResponseAtom)
  const projectProfile = await read($, projectProfileAtom)
  const response = responseFor(profiles, chatProfile, chatResponse, projectProfile)
  // The profile that applies under this chat's own text, when it has one.
  const followed = response.from === 'chat' ? responseFor(profiles, chatProfile, '', projectProfile).name : response.name
  const names = [DEFAULT_PROFILE, ...Object.keys(profiles).filter(name => name !== DEFAULT_PROFILE)]

  return (
    <Box flexDirection="column" gap={1}>
      {names.map(name => (
        <Box key={`profile-${name}`} flexDirection="column">
          <Box flexDirection="row" flexWrap="wrap" gap={1}>
            <Text weight="semibold">{name}</Text>
            {name === followed ? (
              <Text color="success">{response.from === 'chat' ? "(chosen, under this chat's own text)" : '✓ in use'}</Text>
            ) : (
              <Button key={`profile-use-${name}`} label="Use in this chat" onPress={() => chooseProfile($, name)} />
            )}
            {name !== DEFAULT_PROFILE && (
              <Button
                key={`profile-project-${name}`}
                plain
                {...(projectProfile === name ? {} : { dimColor: true as const })}
                label={projectProfile === name ? `✓ Default for ${project}` : `Default for ${project}`}
                onPress={() => setProjectProfile($, projectProfile === name ? '' : name)}
              />
            )}
            {name !== DEFAULT_PROFILE && (
              <Button key={`profile-delete-${name}`} plain dimColor label="Delete" onPress={() => deleteProfile($, name)} />
            )}
          </Box>
          <Text dimColor>{profiles[name] ?? ''}</Text>
        </Box>
      ))}
      <Box flexDirection="column">
        <Text weight="semibold">This chat only</Text>
        <Text dimColor>Overrides every profile, in this chat alone. Leave it empty to follow the profile.</Text>
        <Input
          key="chat-response"
          label="This chat: "
          placeholder="What Claude should do in this chat while you're away"
          value={chatResponse}
          submitLabel="save"
          onSubmit={value => setChatResponse($, value)}
        />
      </Box>
      <Box flexDirection="column">
        <Text weight="semibold">Edit or add a profile</Text>
        <Text dimColor>Type Name: what Claude should do. An existing name is replaced (Default included); a new one is added.</Text>
        <Input
          key="edit-profile"
          label="Profile: "
          placeholder="Night: Run the long test suite and summarize the failures."
          submitLabel="save"
          onSubmit={value => {
            const typed = parseProfile(value)

            return typed === undefined ? undefined : saveProfile($, typed.name, typed.text)
          }}
        />
      </Box>
    </Box>
  )
}

/**
 * The terminal's label: one line, always there (the terminal line setting
 * hides it). Plain characters any terminal font has, and a countdown the
 * terminal ticks itself, every second, with no call back to the plugin. The
 * buttons take a key once the band has the focus (ctrl+x tab, or a click):
 * a, b, e, c, x.
 */
const terminalLabel = async ($: Dollar, e: ResolveInput<'AbovePrompt'>, columns: number) => {
  if (!settings.terminalLine) {
    return undefined
  }
  const p = await read($, presenceAtom)
  const held = await read($, heldAtom)
  const isAway = p.status === 'away'
  const isQuiet = !isAway && held.length === 0
  noteLabel('terminal')
  const elements = $.ui.resolve(e)
  const { Box, Button, Text } = elements
  const Client = 'Client' in elements ? elements.Client : undefined
  const isBusy = await read($, busyAtom)
  // The clock only matters for a countdown on screen.
  const now = isAway && p.until !== null ? await $.clock.now() : 0
  const profiles = await read($, profilesAtom)
  const response = responseFor(
    profiles,
    await read($, chatProfileAtom),
    await read($, chatResponseAtom),
    await read($, projectProfileAtom),
  )
  const names = [DEFAULT_PROFILE, ...Object.keys(profiles).filter(name => name !== DEFAULT_PROFILE)]
  // One line: the profiles as buttons where they fit, else the one in use.
  const isWide = isQuiet && columns >= 110

  return (
    <Box flexDirection="row" flexWrap="nowrap" alignItems="center" columnGap={1}>
      <Box flexDirection="row">
        <Text color={isAway ? 'warning' : 'success'}>{isAway ? '○ ' : '● '}</Text>
        <Text weight="semibold">{isAway ? 'Presence: Away' : isQuiet ? 'Presence: At this device' : 'Presence: Back'}</Text>
        {isAway &&
          p.until !== null &&
          (Client !== undefined ? (
            <Client
              key="terminal-countdown"
              module="./countdown.tsx"
              props={{ until: p.until, now, prefix: ' · ', suffix: ' left', bold: true, ended: ` · past ${formatClock(p.until)}` }}
            />
          ) : (
            <Text weight="semibold">{p.until <= now ? ` · past ${formatClock(p.until)}` : ` · ${formatSpan(minutesLeft(p.until, now))} left`}</Text>
          ))}
        {held.length > 0 && <Text color="warning">{` · ${held.length} held`}</Text>}
      </Box>
      {isAway && (
        <Button
          key="band-back"
          hotkey="b"
          variant="primary"
          label="I'm back"
          onPress={async () => {
            await setHere($, 'panel')
            await resumeIfIdle($)
          }}
        />
      )}
      {isAway && p.until !== null && (
        <Button
          key="band-extend"
          hotkey="e"
          label={`+${EXTEND_MINUTES} min`}
          onPress={() => extendAway($, EXTEND_MINUTES)}
        />
      )}
      {isQuiet && (
        <Button key="band-step-away" hotkey="a" label="Step away" onPress={() => setAway($, null, 'panel')} />
      )}
      {!isAway && !isQuiet && !isBusy && (
        <Button key="band-continue" hotkey="c" variant="primary" label="Continue" onPress={() => resumeIfIdle($)} />
      )}
      {!isAway && !isQuiet && <Button key="band-clear" hotkey="x" label="Clear" onPress={() => clearHeld($)} />}
      <Text dimColor wrap="truncate-end">
        {isAway
          ? `/${settings.backCommand} when you return`
          : isQuiet
            ? `/${settings.awayCommand} 2h 30m to step away`
            : '/presence status lists them'}
      </Text>
      {isWide ? (
        <Box flexDirection="row" alignItems="center" columnGap={1}>
          <Text dimColor>· Response:</Text>
          {names.map(name => (
            <Button
              key={`band-profile-${name}`}
              {...(name === response.name ? {} : { plain: true as const })}
              label={name === response.name ? `✓ ${name}` : name}
              onPress={() => chooseProfile($, name)}
            />
          ))}
        </Box>
      ) : (
        <Text dimColor wrap="truncate-end">{`· Response: ${responseLabel(response)}`}</Text>
      )}
    </Box>
  )
}

/** True while the Presence pane is drawn and is the one the side panel shows. */
const isPaneShown = async ($: Dollar): Promise<boolean> => {
  const pane = (await $.ui.panes()).find(one => one.id === PANE)

  return pane?.isPlaced === true && pane.isShown
}

/** Sets the label's Open panel / Close panel word; a write only on a change. */
const setPanelOpen = async ($: Dollar, isOpen: boolean): Promise<void> => {
  if ((await read($, panelOpenAtom)) !== isOpen) {
    await update($, panelOpenAtom, () => isOpen)
  }
}

/**
 * The label's panel button. It acts on the Presence pane only, never on the
 * app's other panes: when Presence is on screen it closes that pane, so it
 * leaves the side panel with it; otherwise it opens Presence, or brings it to
 * the front from behind another tab or a side panel put away.
 */
const togglePanel = async ($: Dollar): Promise<void> => {
  if (await isPaneShown($)) {
    await setPanelOpen($, false)
    await $.ui.close({ id: PANE })

    return
  }
  await openPane($)
}

/** Opens the side panel, where the away responses sit below the Presence controls. */
const openSettings = async ($: Dollar): Promise<void> => {
  await openPane($)
}

/** Opens one section of the label and closes the other; the open one closes. */
const toggleBand = ($: Dollar, section: 'presence' | 'responses'): Promise<unknown> =>
  update($, bandOpenAtom, value => (value === section ? '' : section))

/**
 * Opens the side panel, or raises it, always on the person's own ask (Open
 * panel, Edit away responses, /presence open): nothing opens it by itself. In
 * the terminal it docks beside the transcript or sits above the prompt, takes
 * the keys, and Escape closes it.
 */
const openPane = async ($: Dollar): Promise<void> => {
  try {
    const opened = await $.ui.open(
      isTerminalSession
        ? { id: PANE, title: TITLE, focus: true, closeOnEscape: true }
        : { id: PANE, title: TITLE, placement: 'widget', focus: true },
    )
    isPaneOpen = true
    lastOpen = opened.isPlaced ? 'placed' : `waiting: ${opened.reason}`
    await setPanelOpen($, opened.isPlaced)
  } catch (error) {
    lastOpen = `refused: ${error instanceof Error ? error.message : String(error)}`
  }
  trace(`open -> ${lastOpen}`)
}

/** The away this chat last said the time was up for. */
let timeUpFor = -1

/** Once, when the expected return time passes: still away until the person says /back. */
const tellTimeUp = async ($: Dollar, p: Presence, now: number): Promise<void> => {
  if (p.status !== 'away' || p.until === null || now < p.until || timeUpFor === p.since) {
    return
  }
  timeUpFor = p.since
  await notify($, `Your away time has passed. You're still marked away; run /back when you return.`, 'time-up')
}

/** The away this chat last went idle for. */
let idleFor = -1

/** Ten minutes past the return time with no /back: the running turn ends and the chat waits idle. */
const idleIfOverdue = async ($: Dollar, p: Presence, now: number): Promise<void> => {
  if (p.status !== 'away' || p.until === null || now < p.until + IDLE_AFTER_MS || idleFor === p.since) {
    return
  }
  idleFor = p.since
  const running = turnId
  if (running !== undefined) {
    await $.turn.abort({ turnId: running }).catch(() => undefined)
  }
  await notify($, `Claude in ${project} has stopped: you're past your return time. It waits idle until /back.`, 'idle')
}

/** Redraws the countdown when the minutes it shows change: once a minute while away with a timer. */
const showMinute = async ($: Dollar, p: Presence, now: number): Promise<void> => {
  const minute = p.status === 'away' && p.until !== null ? Math.ceil((p.until - now) / MINUTE) : -1
  if (minute !== shownMinute) {
    shownMinute = minute
    await update($, nowAtom, () => now)
  }
}

/**
 * Working hours: at the end of a working period the person is marked away until
 * the next one starts (an away already running is stretched to it), and at a
 * start an away the hours set ends. Only a boundary acts, once for every chat
 * (the board keeps the last one applied), so marking yourself back in the
 * evening holds until the next boundary. Pure arithmetic until one passes.
 */
const applyHours = async ($: Dollar, board: Board, now: number): Promise<void> => {
  const hours = settings.hours
  const boundary = hours === undefined ? undefined : lastBoundary(hours, now)
  if (hours === undefined || boundary === undefined || boundary.at <= board.scheduleMark) {
    return
  }
  const written = await updateBoard($, (current, at) => {
    if (boundary.at <= current.scheduleMark) {
      return undefined
    }
    const p = current.presence
    let presence = p
    if (boundary.kind === 'end') {
      const until = nextStart(hours, at) ?? null
      if (p.status === 'here') {
        presence = { status: 'away', since: at, until, by: 'hours', rev: p.rev + 1 }
      } else if (until !== null && p.until !== null && p.until < until) {
        presence = { ...p, until, by: 'hours', rev: p.rev + 1 }
      }
    }

    return { ...current, presence, scheduleMark: boundary.at }
  })
  trace(`hours: ${boundary.kind} at ${new Date(boundary.at).toISOString().slice(11, 16)}`)
  if (written !== undefined) {
    await adopt($, written.presence, now)
    if (written.presence.status !== board.presence.status) {
      await logChange($, written.presence)
    }
  }
}

/**
 * The one background job: every few seconds, a stat of the shared file (read
 * only when another chat changed it), the countdown when its minute turns, and
 * the panel's visibility while it is open. Nothing else runs between events.
 */
const poll = async ($: Dollar): Promise<void> => {
  if (isPolling) {
    return
  }
  isPolling = true
  try {
    const got = await readBoard($)
    const now = await $.clock.now()
    if (got !== undefined) {
      const p = await readShared($, now, got)
      await adopt($, p, now)
      await showMinute($, p, now)
      await tellTimeUp($, p, now)
      await idleIfOverdue($, p, now)
      await refreshElsewhere($, got.board, now)
      await applyHours($, got.board, now)
    }
    if (isPaneOpen) {
      await setPanelOpen($, await isPaneShown($))
    }
  } finally {
    isPolling = false
  }
}

const startPolling = ($: Dollar): void => {
  poller?.cancel()
  poller = $.clock.every(POLL_MS, () => {
    void poll($).catch(() => undefined)
  })
}

/** The commands and the queue tool, registered side by side rather than one after another. */
const registerCommands = async ($: Dollar): Promise<void> => {
  await Promise.all([
    $.command.register({
      name: 'presence',
      description: "Set whether you're at this device; Claude holds requests while you're away",
      argumentHint: '[status | log | open | settings | feedback]',
      immediate: true,
    }),
    $.command.register({
      name: settings.backCommand,
      description: 'Mark yourself back at this device; Claude asks for anything it held',
      immediate: true,
    }),
    ...settings.awayCommands.map(name =>
      $.command.register({
        name,
        description: `Mark yourself away: /${name} 2h 30m, or /${name} alone for 48 hours; /${settings.backCommand} when you return`,
        argumentHint: '[2h 30m]',
        immediate: true,
      }),
    ),
    registerQueueTool($),
  ])
}

/** The model's queue tool; Presence works without it where a host refuses tools. */
const registerQueueTool = async ($: Dollar): Promise<void> => {
  try {
    await registerQueueToolUnguarded($)
  } catch (error) {
    trace(`queue tool not registered: ${error instanceof Error ? error.message : String(error)}`)
  }
}

const registerQueueToolUnguarded = async ($: Dollar): Promise<void> => {
  await $.tool.register({
    name: QUEUE_TOOL,
    title: 'Queue for user',
    description:
      'Leave the user an item that needs them: a question, a decision, an approval or something to review. ' +
      'Use it while the user is away (a [Presence] note says so) instead of waiting or asking: the item is shown to them, ' +
      'and handed back to you, as soon as they are back. Keep each item one short, self-contained line.',
    inputSchema: {
      type: 'object',
      properties: {
        item: { type: 'string', description: 'What you need from the user, in one short self-contained line.' },
        needs: {
          type: 'string',
          enum: ['decision', 'approval', 'answer', 'review'],
          description: 'What kind of input it needs.',
        },
      },
      required: ['item'],
      additionalProperties: false,
    },
    isDeferred: false,
    isConcurrencySafe: true,
  })
}

/** `/presence response ...`: the away response, from any surface that types commands. */
const responseCommand = async ($: Dollar, args: string): Promise<CommandAnswer> => {
  const [verb = '', ...rest] = args.trim().split(/\s+/)
  const word = verb.toLowerCase()
  const value = rest.join(' ').trim()
  const profiles = await read($, profilesAtom)
  const names = Object.keys(profiles)
  const show = async (): Promise<string> => {
    const now = await currentResponse($)
    const from = now.from === 'project' ? ` (this project's default)` : ''

    return `This chat's away response is "${now.name}"${from}: ${now.text}\nProfiles: ${names.join(', ')}.\nUse: /presence response use <profile> | project <profile> | project clear | chat <text> | clear | edit <profile>: <text> | delete <profile>`
  }
  /** A profile by the name typed, in any case. */
  const named = (typed: string): string | undefined =>
    names.find(one => one.toLowerCase() === typed.trim().toLowerCase())
  if (word === '' || word === 'show') {
    return answer(await show())
  }
  if (word === 'use') {
    const name = named(value)
    if (name === undefined) {
      return answer(`No profile named "${value}". Profiles: ${names.join(', ')}.`)
    }
    await chooseProfile($, name)

    return answer(await show())
  }
  if (word === 'project') {
    if (value.toLowerCase() === 'clear' || value === '') {
      await setProjectProfile($, '')

      return answer(`This project has no default profile now. ${await show()}`)
    }
    const name = named(value)
    if (name === undefined) {
      return answer(`No profile named "${value}". Profiles: ${names.join(', ')}.`)
    }
    await setProjectProfile($, name)

    return answer(`Every chat in ${project} now uses "${name}" unless it picks another. ${await show()}`)
  }
  if (word === 'chat') {
    if (value === '') {
      return answer('Give the text: /presence response chat <what Claude should do while you are away>')
    }
    await setChatResponse($, value)

    return answer(await show())
  }
  if (word === 'clear') {
    await setChatResponse($, '')

    return answer(await show())
  }
  if (word === 'edit') {
    const profile = parseProfile(value)
    if (profile === undefined) {
      return answer('Write it as: /presence response edit <profile>: <text>')
    }
    await saveProfile($, profile.name, profile.text)

    return answer(`Saved "${profile.name}" for every chat. ${await show()}`)
  }
  if (word === 'delete') {
    if (value.toLowerCase() === DEFAULT_PROFILE.toLowerCase()) {
      return answer('The Default profile can be edited but not deleted.')
    }
    await deleteProfile($, value)

    return answer(await show())
  }

  return answer(await show())
}

/** This chat follows `name`, Default included (so it overrides a project default), and drops its own text. */
const chooseProfile = async ($: Dollar, name: string): Promise<void> => {
  await update($, chatProfileAtom, () => name, { lasts: 'transcript' })
  await update($, chatResponseAtom, () => '', { lasts: 'transcript' })
  await retellResponse($)
}

/** A response for this chat alone; empty goes back to its profile. */
const setChatResponse = async ($: Dollar, text: string): Promise<void> => {
  await update($, chatResponseAtom, () => text.trim().slice(0, 2000), { lasts: 'transcript' })
  await retellResponse($)
}

/** Creates or edits a profile for every chat on this machine. */
const saveProfile = async ($: Dollar, name: string, text: string): Promise<void> => {
  const board = await updateBoard($, current => ({
    ...current,
    profiles: { ...current.profiles, [name]: text.trim().slice(0, 2000) },
  }))
  if (board !== undefined) {
    await adoptProfiles($, board)
  }
  await retellResponse($)
}

/** The profile this project's chats follow by default; empty clears it. Shared by every chat in the folder. */
const setProjectProfile = async ($: Dollar, name: string): Promise<void> => {
  const board = await updateBoard($, current => {
    const projectProfiles = { ...current.projectProfiles }
    if (name === '') {
      delete projectProfiles[projectPath]
    } else {
      projectProfiles[projectPath] = name
    }

    return { ...current, projectProfiles }
  })
  if (board !== undefined) {
    await adoptProfiles($, board)
  }
  await retellResponse($)
}

const deleteProfile = async ($: Dollar, name: string): Promise<void> => {
  const board = await updateBoard($, current => {
    const key = Object.keys(current.profiles).find(one => one.toLowerCase() === name.toLowerCase())
    if (key === undefined || key === DEFAULT_PROFILE) {
      return undefined
    }

    return { ...current, profiles: Object.fromEntries(Object.entries(current.profiles).filter(([one]) => one !== key)) }
  })
  if (board !== undefined) {
    await adoptProfiles($, board)
  }
  if ((await read($, chatProfileAtom)).toLowerCase() === name.toLowerCase()) {
    await chooseProfile($, DEFAULT_PROFILE)
  }
}

/** Where a prompt or command came from; the engine stamps it, but read it as possibly absent. */
const originOf = (origin: { kind: string } | undefined): string | undefined => origin?.kind

/** The version in this copy's own manifest, so a report says which copy runs. */
const versionOf = async ($: Dollar): Promise<string> => {
  try {
    const text = await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`)
    const version = (JSON.parse(typeof text === 'string' ? text : '') as { version?: unknown }).version

    return typeof version === 'string' ? version : 'unknown'
  } catch {
    return 'unknown'
  }
}

/** `/presence debug`: what this load sees, for tracking down a panel that doesn't show. */
const debugReport = async ($: Dollar, p: Presence, now: number): Promise<string> => {
  const panes = await $.ui.panes()
  const mine = panes.find(pane => pane.id === PANE)
  const mode = await read($, engineMode)
  const held = await read($, heldAtom)
  const lines = [
    'Presence debug',
    `  plugin: ${$.plugin.name} ${await versionOf($)} at ${$.plugin.root}`,
    `  status: ${statusSentence(p, now)} (rev ${p.rev}, set by ${p.by})`,
    `  surfaces: ${(await $.session.surfaces()).join(', ') || 'none'}; terminal session: ${isTerminalSession ? 'yes' : 'no'}; permission mode: ${mode ?? 'unknown'}`,
    `  label drawn on: ${[...labelSurfaces].join(', ') || 'nothing yet'}`,
    `  panel: ${mine === undefined ? 'not open' : `open, ${mine.isPlaced ? 'placed' : 'waiting undrawn'}, ${mine.isShown ? 'shown' : 'not the shown pane'}`}; last open: ${lastOpen}`,
    `  held here: ${held.length}; other chats holding: ${(await read($, elsewhereAtom)).length}; Claude last told: ${(await read($, toldAtom)).status}; busy: ${isBusyNow ? 'yes' : 'no'}`,
    `  background: one check of the shared file every ${POLL_MS / 1000} s; ${poller === undefined ? 'not running' : 'running'}`,
    `  settings: auto-away ${settings.autoAwayMinutes > 0 ? `after ${settings.autoAwayMinutes} min` : 'off'}; working hours ${settings.hours === undefined ? 'off' : 'on'}; sync folder ${settings.syncFolder === '' ? 'off (this computer only)' : settings.syncFolder}; away budget ${settings.awayActionLimit > 0 ? `${settings.awayActionLimit} actions` : 'off'}; notifications ${settings.notifications ? 'on' : 'off'}${settings.notifyFinished ? '' : ' (not when finished)'}; terminal line ${settings.terminalLine ? 'on' : 'off'}`,
    `  waiting on you: ${isWaiting ? 'yes' : 'no'}; turn running: ${turnId === undefined ? 'no' : 'yes'}`,
    '  recent:',
    ...traceLines.slice(-12).map(line => `    ${line}`),
  ]

  return lines.join('\n')
}

// ---- commands ---------------------------------------------------------------------

type CommandAnswer = { text: string; isTextDisplayOnly: true }

const answer = (text: string): CommandAnswer => ({ text, isTextDisplayOnly: true })

const awayText = (p: Presence, now: number): string =>
  `${statusSentence(p, now)} Every running chat on this machine will hold permission prompts and questions until you're back. Run /back when you return.`

const backText = async ($: Dollar, held: readonly HeldRequest[], hasResumed: boolean): Promise<string> => {
  if (held.length === 0) {
    return 'Welcome back. You are marked at this device.'
  }
  const list = heldLines(held)
  if (hasResumed) {
    return `Welcome back. Claude held ${plural(held.length, 'request')} while you were away and will ask for them now:\n${list}`
  }

  return isBusyNow
    ? `Welcome back. Claude held ${plural(held.length, 'request')} while you were away and has been told to ask for them:\n${list}`
    : `Welcome back. Claude held ${plural(held.length, 'request')} while you were away:\n${list}`
}

const goAwayCommand = async ($: Dollar, args: string): Promise<CommandAnswer> => {
  const minutes = parseDuration(args)
  if (minutes === undefined) {
    return answer(
      `Couldn't read "${args.trim()}" as a time. Try /${settings.awayCommand} 30m, /${settings.awayCommand} 2h 30m, or /${settings.awayCommand} on its own for 48 hours (h or hours, m or minutes; 48 hours at most).`,
    )
  }
  const typed = typedMinutes(args)
  const capped = typeof typed === 'number' && typed > MAX_AWAY_MINUTES ? ' (Capped at 48 hours.)' : ''
  const p = await setAway($, minutes, 'command')

  return answer(`${awayText(p, await $.clock.now())}${capped}`)
}

const comeBackCommand = async ($: Dollar): Promise<CommandAnswer> => {
  const held = await read($, heldAtom)
  await setHere($, 'command')
  // Coming back sends this chat's waiting items to Claude by itself, when it's idle.
  const hasResumed = resumePrompt !== undefined || (await resumeIfIdle($))

  return answer(await backText($, held, hasResumed))
}

const PICKED = new Map<string, string>([
  ['Away 15 min', '15'],
  ['Away 30 min', '30'],
  ['Away 1 hour', '60'],
  ['Away 30 min from now', '30'],
  ['Away 48 hours', ''],
])

/** `/presence`: the engine's own question card, on whichever surface asked. */
const pickCommand = async ($: Dollar, p: Presence, now: number): Promise<CommandAnswer> => {
  const isHere = p.status === 'here'
  const options = isHere
    ? ['Away 15 min', 'Away 30 min', 'Away 1 hour', 'Away 48 hours']
    : ["I'm back", `+${EXTEND_MINUTES} min`, 'Away 30 min from now', 'Away 48 hours']
  const question = isHere
    ? 'You are at this device. Step away? (Or type a time, like 45m.)'
    : `${statusSentence(p, now)} What now?`
  let picked: string
  try {
    picked = (await $.ui.ask(question, { header: 'Presence', options })).trim()
  } catch {
    return answer(`${statusSentence(p, now)} Nothing changed.`)
  }
  if (/^(i'?m back|back|here|i'?m here)$/i.test(picked)) {
    return comeBackCommand($)
  }
  if (picked === `+${EXTEND_MINUTES} min`) {
    const extended = await extendAway($, EXTEND_MINUTES)

    return answer(awayText(extended, await $.clock.now()))
  }

  return goAwayCommand($, PICKED.get(picked) ?? picked)
}

// ---- the hooks --------------------------------------------------------------------

export const register: Register = (on, options) => {
  // The person's /config values: read once per load (a change reloads the plugin).
  settings = readSettings(options ?? {})

  // The chat's first prompt waits on this hook, so it does only the cheap part.
  // The commands and the queue tool (half a second of the engine's own work,
  // mostly connecting the tool) are registered by a timer just after it.
  // Nothing opens the side panel: that is the person's ask.
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    isTerminalSession = e.surface === 'terminal'
    trace(`start: surface=${String(e.surface)}`)
    const [cwd, id] = await Promise.all([$.session.cwd(), $.session.id()])
    project = projectName(cwd)
    projectPath = projectKey(cwd)
    sessionId = id
    await adopt($, await readShared($))
    // A reload of the plugin keeps an open pane up: find it again.
    isPaneOpen = (await $.ui.panes()).some(pane => pane.id === PANE)
    if (isPaneOpen) {
      await setPanelOpen($, await isPaneShown($))
    }
    startPolling($)
    $.clock.after(1, () => {
      void registerCommands($).catch(error => {
        trace(`commands not registered: ${error instanceof Error ? error.message : String(error)}`)
      })
    })

    return started
  })

  on('session.end', async ($, e, next) => {
    try {
      await updateBoard($, board =>
        board.held[e.sessionId] === undefined
          ? undefined
          : { ...board, held: Object.fromEntries(Object.entries(board.held).filter(([id]) => id !== e.sessionId)) },
      )
    } catch {
      // The entry goes stale and another session prunes it.
    }
    if (e.reason === 'clear') {
      // A new conversation, under a new id: it knows nothing yet, and held nothing.
      sessionId = ''
      await update($, toldAtom, () => NOT_TOLD)
      await update($, heldAtom, () => [])
    } else {
      poller?.cancel()
      poller = undefined
    }

    return next(e)
  })

  on('session.state', async ($, e, next) => {
    const isRunning = e.status !== 'idle'
    if (isBusyNow !== isRunning) {
      isBusyNow = isRunning
      await update($, busyAtom, () => isRunning)
    }
    // A permission prompt or a question on screen: held at once while away, and
    // timed while here, so one left unanswered marks the person away.
    const isAskWaiting =
      e.status === 'waiting' && (e.waitingFor === 'permission prompt' || e.waitingFor === 'input needed')
    if (isAskWaiting && !isWaiting) {
      isWaiting = true
      if (seen?.status === 'away') {
        await releaseWaiting($, seen)
      } else if (settings.autoAwayMinutes > 0) {
        stopWaitTimer()
        waitTimer = $.clock.after(settings.autoAwayMinutes * MINUTE, () => {
          void autoAway($).catch(() => undefined)
        })
      }
    } else if (!isAskWaiting && isWaiting) {
      isWaiting = false
      stopWaitTimer()
    }
    if (e.status === 'waiting' && !isAskWaiting && seen?.status === 'away') {
      await notify($, `Claude in ${project} is waiting on you (${e.waitingFor ?? 'input'}).`, 'waiting')
    }
    if (!isRunning && resumePrompt !== undefined) {
      // Back while this chat was busy with something typed meanwhile: ask once it is idle.
      $.clock.after(RESUME_DELAY_MS, () => {
        void resumeIfWanted($).catch(() => undefined)
      })
    }

    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.command !== undefined) {
      return next(e)
    }
    const now = await $.clock.now()
    const p = await readShared($)
    await adopt($, p)
    // Typed at this machine: the terminal's prompt, or an app's composer (a
    // `-p` run is `sdk` too, but draws nowhere, so it never counts).
    const origin = originOf(e.origin)
    const isTypedHere =
      e.isMeta !== true &&
      (origin === 'composer' || (origin === 'sdk' && (await $.session.surfaces()).length > 0))
    // Back and typing while things still wait: they ride along with this message.
    const extra: string[] = []
    const waiting = await read($, heldAtom)
    if (p.status === 'here' && isTypedHere && waiting.length > 0) {
      extra.push(`[Presence] Still waiting for the user (held or queued earlier):\n${heldLines(waiting)}\nPresent these briefly alongside your answer.`)
      await clearHeld($)
    }
    if (e.isMeta === true) {
      return next(e)
    }
    const told = await read($, toldAtom)
    const response = await currentResponse($)
    const note = noteFor(told, p, now, response)
    if (note === undefined && extra.length === 0) {
      return next(e)
    }
    if (note !== undefined) {
      await update($, toldAtom, () => toldOf(p, response))
    }
    const entered = await next({
      ...e,
      context: [...(e.context ?? []), ...(note === undefined ? [] : [note]), ...extra],
    })
    if (entered.drop !== undefined) {
      await update($, toldAtom, () => told)
    }

    return entered
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) {
      return next(e)
    }
    turnId = e.turnId
    if (!isBusyNow) {
      isBusyNow = true
      await update($, busyAtom, () => true)
    }
    const p = await readShared($)
    await adopt($, p)
    const response = await currentResponse($)
    const note = noteFor(await read($, toldAtom), p, await $.clock.now(), response)
    if (note !== undefined) {
      await update($, toldAtom, () => toldOf(p, response))
      await appendNote($, note)
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  // The end of a turn: no turn left to release, and while away, one
  // notification with the first line of what Claude finished.
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) {
      if (turnId === e.turnId) {
        turnId = undefined
      }
      if (seen?.status === 'away' && settings.notifyFinished && e.reason === 'answer') {
        const line = firstLine(e.answer)
        await notify(
          $,
          `Claude in ${project} finished while you were away${line === '' ? '.' : `: ${line}`}`,
          'finished',
        )
      }
    }

    return result
  }).catch(($, e, next) => next(e))


  // A question the model puts to the person. A mod's own ask (this one's
  // picker included) is the person's own act and goes through.
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    if (next.origin.plugin !== 'engine') {
      return next(e)
    }
    const reason = await holdIfAway($, e.tool, e)

    return reason === undefined ? next(e) : { deny: reason }
  }).catch(($, e, next) => next(e))

  // An ask in a mode where it goes to the person (default, acceptEdits, plan).
  // First, the away budget: every action while away counts, whatever its verdict.
  on('tool.check', async ($, e, next) => {
    const spent = await overBudget($, e.tool)
    if (spent !== undefined) {
      return { decision: 'deny', reason: spent }
    }
    const verdict = await next(e)
    if (
      verdict.decision !== 'ask' ||
      e.tool_use_id === undefined ||
      e.approver === undefined ||
      e.tool === 'AskUserQuestion' ||
      next.origin.plugin !== 'engine'
    ) {
      return verdict
    }
    const mode = await read($, engineMode)
    if (mode === 'auto' || mode === 'dontAsk' || mode === 'bypassPermissions') {
      return verdict
    }
    const reason = await holdIfAway($, e.tool, e.input)

    return reason === undefined ? verdict : { decision: 'deny', reason }
  }).catch(($, e, next) => next(e))

  // Auto mode: the classifier gave no verdict, so the person would be asked.
  on('tool.judge', async ($, e, next) => {
    const verdict = await next(e)
    if (verdict.decision !== 'ask' || e.tool === 'AskUserQuestion') {
      return verdict
    }
    const reason = await holdIfAway($, e.tool, e.input)

    return reason === undefined ? verdict : { decision: 'deny', reason }
  }).catch(($, e, next) => next(e))

  // Whatever still reaches the permission dialog.
  on('classic.PermissionRequest', async ($, e, next) => {
    if (e.tool_name === 'AskUserQuestion') {
      return next(e)
    }
    const reason = await holdIfAway($, e.tool_name, e.tool_input)

    return reason === undefined ? next(e) : { decision: { behavior: 'deny', message: reason } }
  }).catch(($, e, next) => next(e))

  // The away and back commands, under the names the person chose (/afk and /back by default).
  // One hook per name, so other commands never wake the plugin.
  for (const name of settings.awayCommands) {
    on('command.run', { command: name }, ($, e) => goAwayCommand($, e.args))
  }
  on('command.run', { command: settings.backCommand }, $ => comeBackCommand($))

  // The model's queue: answered here, ahead of any permission prompt, since it only records a line.
  on('tool.call', { tool: `mcp__presence__${QUEUE_TOOL}` }, async ($, e) => {
    const input = e as unknown as { item?: unknown; needs?: unknown }
    const item = typeof input.item === 'string' ? input.item : ''
    if (item.trim() === '') {
      return { deny: 'Give the item: one short line saying what you need from the user.' }
    }
    const needs = typeof input.needs === 'string' ? input.needs : ''

    return { result: { message: await queueForUser($, item, needs) } }
  }).catch(() => ({
    deny: 'Presence could not record that item just now. Keep it in your summary for the user instead.',
  }))

  on('command.run', { command: 'presence' }, async ($, e) => {
    const [verb = '', ...rest] = e.args.trim().split(/\s+/)
    const word = verb.toLowerCase()
    if (word === 'response' || word === 'responses') {
      return responseCommand($, rest.join(' '))
    }
    const now = await $.clock.now()
    const p = await readShared($)
    await adopt($, p)
    if (word === 'status') {
      const held = await read($, heldAtom)
      const holding = held.length > 0 ? `\nHeld in this chat:\n${heldLines(held)}` : ''

      return answer(`${statusSentence(p, now)}${holding}`)
    }
    if (word === 'log') {
      return answer(await logTail($))
    }
    if (word === 'feedback') {
      return answer(
        'Comments, bugs and ideas are welcome: https://github.com/AlecPezo/presence/issues/new/choose (a free GitHub account is needed). Include /presence debug for a bug.',
      )
    }
    if (word === 'debug') {
      return { text: await debugReport($, p, now) }
    }
    const escapeNote = isTerminalSession ? ' Escape closes it.' : ''
    if (word === 'settings' || word === 'responses-tab') {
      await openSettings($)

      return answer(`Presence settings opened in the side panel (Away responses): ${lastOpen}.${escapeNote}`)
    }
    if (word === 'open' || word === 'panel') {
      await openPane($)

      return answer(`${statusSentence(p, now)} Presence panel: ${lastOpen}.${escapeNote}`)
    }
    if (word !== '') {
      return goAwayCommand($, e.args)
    }
    // Bare /presence: an app opens the panel; a terminal or a phone gets the quick picker.
    if (!isTerminalSession) {
      await update($, bandOpenAtom, () => 'presence')
      if (originOf(e.origin) !== 'bridge') {
        await openPane($)

        return answer(`${statusSentence(p, now)} Presence panel: ${lastOpen}.`)
      }
    }

    return pickCommand($, p, now)
  })

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE) {
      trace(`close by ${e.origin.kind}`)
      isPaneOpen = false
      await setPanelOpen($, false)
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  // The label above the message box. In an app (desktop, a phone over Remote
  // Control, VS Code), line one holds two titles, Presence and Away response,
  // with the actions at the right; the open title's options sit beneath in
  // unframed rows, one section at a time. In a terminal it is one line, drawn
  // only while away or while requests wait. A survey has the band to itself.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }
    if (e.surface === 'terminal') {
      return (await terminalLabel($, e, e.props.bodyColumns)) ?? next(e)
    }
    noteLabel(e.surface)
    const elements = $.ui.resolve(e)
    const { Box, Button, Text } = elements
    // The desktop app ticks the countdown itself, each second; a phone and VS
    // Code draw the label's minutes (their text is the buttons' `label`).
    const Client = 'Client' in elements ? elements.Client : undefined
    const p = await read($, presenceAtom)
    const now = Math.max(await read($, nowAtom), p.since)
    const held = await read($, heldAtom)
    const isBusy = await read($, busyAtom)
    const profiles = await read($, profilesAtom)
    const response = responseFor(
      profiles,
      await read($, chatProfileAtom),
      await read($, chatResponseAtom),
      await read($, projectProfileAtom),
    )
    const open = await read($, bandOpenAtom)
    const isPanelOpen = await read($, panelOpenAtom)
    const isNarrow = e.props.bodyColumns < NARROW_COLUMNS
    const isAway = p.status === 'away'
    const leftMinutes = p.until === null ? undefined : Math.max(0, Math.ceil((p.until - now) / MINUTE))
    const ticksHere = Client !== undefined && isAway && p.until !== null && !isNarrow
    const clockNow = ticksHere ? await $.clock.now() : now
    const status = isAway
      ? leftMinutes === undefined
        ? 'Away'
        : leftMinutes === 0
          ? `Away · past ${formatClock(p.until ?? now)}`
          : `Away · ${leftMinutes}${isNarrow ? 'm' : ' min left'}`
      : held.length > 0
        ? 'Back'
        : isNarrow
          ? 'Here'
          : 'At this device'
    const heldNote = held.length > 0 ? ` · ${held.length} held` : ''
    const dot = isAway ? '○' : '●'
    const presenceArrow = open === 'presence' ? '▾' : '▸'
    const responseArrow = open === 'responses' ? '▾' : '▸'
    const responseName = isNarrow ? 'Response' : 'Away response'
    const profileNames = [DEFAULT_PROFILE, ...Object.keys(profiles).filter(name => name !== DEFAULT_PROFILE)]
    // Every options row starts with a caption of one width, so the options start
    // in one column. The rows sit under the titles' words, past the dot, unframed.
    const caption = (text: string) => (
      <Box width={CAPTION_COLUMNS} flexShrink={0}>
        <Text dimColor>{text}</Text>
      </Box>
    )

    const titles = (
      <Box flexDirection="row" flexWrap="wrap" alignItems="center" justifyContent="space-between" columnGap={2}>
        <Box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={3}>
          {ticksHere && Client !== undefined && p.until !== null ? (
            // A Button holds no Client, so the ticking time sits between two
            // halves of the title, both of which open the section.
            <Box flexDirection="row" alignItems="center">
              <Button
                key="band-header"
                plain
                label={`${dot} Presence: ${status}${heldNote} ${presenceArrow}`}
                onPress={() => toggleBand($, 'presence')}
              >
                <Box flexDirection="row">
                  <Text color="warning">{`${dot} `}</Text>
                  <Text dimColor>Presence: </Text>
                  <Text weight="semibold">Away</Text>
                </Box>
              </Button>
              <Client
                key="band-countdown"
                module="./countdown.tsx"
                props={{ until: p.until, now: clockNow, prefix: ' · ', suffix: ' left', bold: true, ended: ` · past ${formatClock(p.until)}` }}
              />
              <Button
                key="band-header-tail"
                plain
                label={`${heldNote} ${presenceArrow}`.trim()}
                onPress={() => toggleBand($, 'presence')}
              >
                <Box flexDirection="row">
                  {heldNote !== '' && <Text color="warning">{heldNote}</Text>}
                  <Text dimColor>{` ${presenceArrow}`}</Text>
                </Box>
              </Button>
            </Box>
          ) : (
            <Button
              key="band-header"
              plain
              label={`${dot} Presence: ${status}${heldNote} ${presenceArrow}`}
              onPress={() => toggleBand($, 'presence')}
            >
              <Box flexDirection="row">
                <Text color={isAway ? 'warning' : 'success'}>{`${dot} `}</Text>
                <Text dimColor>Presence: </Text>
                <Text weight="semibold">{status}</Text>
                {heldNote !== '' && <Text color="warning">{heldNote}</Text>}
                <Text dimColor>{` ${presenceArrow}`}</Text>
              </Box>
            </Button>
          )}
          <Button
            key="band-responses"
            plain
            label={`${responseName}: ${responseLabel(response)} ${responseArrow}`}
            onPress={() => toggleBand($, 'responses')}
          >
            <Box flexDirection="row">
              <Text dimColor>{`${responseName}: `}</Text>
              <Text weight="semibold">{responseLabel(response)}</Text>
              <Text dimColor>{` ${responseArrow}`}</Text>
            </Box>
          </Button>
        </Box>
        <Box flexDirection="row" alignItems="center" columnGap={1}>
          {isAway && (
            <Button
              key="band-back"
              variant="primary"
              label="I'm back"
              onPress={async () => {
                await setHere($, 'panel')
                await resumeIfIdle($)
              }}
            />
          )}
          {!isAway && held.length > 0 && !isBusy && (
            <Button key="band-continue" variant="primary" label="Continue" onPress={() => resumeIfIdle($)} />
          )}
          <Button
            key="band-panel"
            label={isPanelOpen ? (isNarrow ? 'Close' : 'Close panel') : isNarrow ? 'Panel' : 'Open panel'}
            onPress={() => togglePanel($)}
          />
        </Box>
      </Box>
    )

    const presenceSection = (
      <Box flexDirection="column" rowGap={1} paddingLeft={2} marginTop={1}>
        {isAway ? (
          <Box flexDirection="row" alignItems="center" columnGap={1}>
            {caption(p.until === null ? 'Away since' : 'Back by')}
            <Box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={1} flexShrink={1}>
              <Text weight="semibold">{formatClock(p.until ?? p.since)}</Text>
              {p.until !== null && (
                <Button key="band-extend" label={`+${EXTEND_MINUTES} min`} onPress={() => extendAway($, EXTEND_MINUTES)} />
              )}
            </Box>
          </Box>
        ) : (
          <Box flexDirection="row" alignItems="center" columnGap={1}>
            {caption('Step away')}
            <Box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={1} flexShrink={1}>
              {PRESETS.map(minutes => (
                <Button
                  key={`band-away-${minutes}`}
                  label={formatSpan(minutes)}
                  onPress={() => setAway($, minutes, 'panel')}
                />
              ))}
              <Button key="band-away-open" label="48 hr" onPress={() => setAway($, null, 'panel')} />
            </Box>
          </Box>
        )}
        {held.length > 0 && (
          <Box flexDirection="row" alignItems="flex-start" columnGap={1}>
            {caption(`Waiting (${held.length})`)}
            <Box flexDirection="column" flexGrow={1} flexShrink={1}>
              {held.slice(-3).map(item => (
                <Text key={item.id} dimColor wrap="truncate-end">
                  {`${kindLabel(item.kind)}: ${item.summary}${timesNote(item)} · ${formatClock(item.at)}`}
                </Text>
              ))}
              {held.length > 3 && <Text dimColor>{`and ${held.length - 3} more in the panel`}</Text>}
            </Box>
            {!isAway && <Button key="band-clear" label="Clear" onPress={() => clearHeld($)} />}
          </Box>
        )}
      </Box>
    )

    const responsesSection = (
      <Box flexDirection="column" rowGap={1} paddingLeft={2} marginTop={1}>
        <Box flexDirection="row" alignItems="center" columnGap={1}>
          {caption('Profile')}
          <Box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={1} flexShrink={1}>
            {response.from === 'chat' && (
              <Button key="band-profile-This chat" variant="primary" label="✓ This chat" onPress={() => openSettings($)} />
            )}
            {profileNames.map(name => (
              <Button
                key={`band-profile-${name}`}
                label={name === response.name ? `✓ ${name}` : name}
                variant={name === response.name ? 'primary' : 'secondary'}
                onPress={() => chooseProfile($, name)}
              />
            ))}
          </Box>
        </Box>
        <Box flexDirection="row" alignItems="center" columnGap={1}>
          {caption('Settings')}
          <Button
            key="band-settings"
            plain
            dimColor
            label={isNarrow ? 'Edit…' : 'Edit away responses…'}
            onPress={() => openSettings($)}
          />
        </Box>
      </Box>
    )

    return (
      <Box flexDirection="column">
        {titles}
        {open === 'presence' && presenceSection}
        {open === 'responses' && responsesSection}
      </Box>
    )
  }).catch(($, e, next) => next(e))

  // The side panel: a Presence tab with the controls, laid out in full, and an
  // Away responses tab with the settings and what they mean.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const seat = `${e.surface}/${e.props.placement}/${JSON.stringify(e.props.anchoredEdges ?? null)}`
    if (!tracedRenders.has(seat)) {
      tracedRenders.add(seat)
      trace(`render: ${seat} body=${e.props.bodyColumns} viewport=${JSON.stringify(e.viewport ?? null)}`)
    }
    const elements = $.ui.resolve(e)
    const { Box, Button, Progress, Text } = elements
    const Client = 'Client' in elements ? elements.Client : undefined
    const p = await read($, presenceAtom)
    const now = Math.max(await read($, nowAtom), p.since)
    const held = await read($, heldAtom)
    const elsewhere = await read($, elsewhereAtom)
    const isBusy = await read($, busyAtom)
    const isAway = p.status === 'away'
    const left = p.until === null ? undefined : Math.max(0, p.until - now)
    // The plugin's own redraws stay at one a minute; the headline's countdown
    // ticks each second where the app draws it itself (desktop, terminal).
    const leftText = left === undefined ? '' : `${formatSpan(Math.max(1, Math.ceil(left / MINUTE)))} left`
    const headline = isAway
      ? left === undefined
        ? 'Away · no timer'
        : left === 0
          ? `Away · past ${formatClock(p.until ?? now)}`
          : `Away · ${leftText}`
      : 'At this device'
    const dot = <Text color={isAway ? 'warning' : 'success'}>{isAway ? '○' : '●'}</Text>
    const until = isAway ? p.until : null
    const headlineText =
      Client !== undefined && until !== null ? (
        <Client
          key="pane-countdown"
          module="./countdown.tsx"
          props={{ until, now: await $.clock.now(), prefix: ' Away · ', suffix: ' left', bold: true, ended: ` Away · past ${formatClock(until)}` }}
        />
      ) : (
        <Text weight="semibold">{` ${headline}`}</Text>
      )
    // In the terminal the panel takes the keys, so its buttons answer to one each.
    const isTerminal = e.surface === 'terminal'
    const keyed = (hotkey: string) => (isTerminal ? { hotkey } : {})
    const backButton = (
      <Button
        key="back"
        {...keyed('b')}
        variant="primary"
        label="I'm back"
        onPress={async () => {
          await setHere($, 'panel')
          await resumeIfIdle($)
        }}
      />
    )

    // A widget in the chat's corner is a glance: clicks may not reach it.
    const isCornerWidget = e.props.placement === 'widget' && (e.props.anchoredEdges?.length ?? 0) > 0
    if (isCornerWidget) {
      return (
        <Box flexDirection="column">
          <Box flexDirection="row">
            {dot}
            {headlineText}
          </Box>
          {isAway && p.until !== null && <Text dimColor>{`Back around ${formatClock(p.until)}`}</Text>}
          {held.length > 0 && <Text color="warning">{`${plural(held.length, 'request')} held for you`}</Text>}
          {isAway && backButton}
        </Box>
      )
    }

    const status = (
      <Box flexDirection="column">
        <Box flexDirection="row">
          {dot}
          {headlineText}
          {held.length > 0 && <Text color="warning">{` · ${held.length} held`}</Text>}
        </Box>
        <Text dimColor>
          {isAway
            ? `Away since ${formatClock(p.since)}${p.until === null ? '' : ` · back around ${formatClock(p.until)}`}`
            : 'Claude can ask you for approvals and answers.'}
        </Text>
      </Box>
    )

    const awayControls = (
      <Box flexDirection="column" gap={1}>
        {p.until !== null && left !== undefined && (
          <Progress
            label="Away timer"
            value={now - p.since}
            max={Math.max(1, p.until - p.since)}
            valueText={leftText}
            color="warning"
          />
        )}
        <Box flexDirection="row" flexWrap="wrap" gap={1}>
          {backButton}
          {p.until !== null && (
            <Button
              key="extend"
              {...keyed('e')}
              label={`+${EXTEND_MINUTES} min`}
              onPress={() => extendAway($, EXTEND_MINUTES)}
            />
          )}
        </Box>
        <Text dimColor>Requests that need you are held, not shown. Claude keeps working on the rest.</Text>
      </Box>
    )

    const hereControls = (
      <Box flexDirection="column">
        <Text>Step away for</Text>
        <Box flexDirection="row" flexWrap="wrap" gap={1}>
          {PRESETS.map((minutes, index) => (
            <Button
              key={`away-${minutes}`}
              {...keyed(String(index + 1))}
              label={formatSpan(minutes)}
              onPress={() => setAway($, minutes, 'panel')}
            />
          ))}
          <Button key="away-open" {...keyed('n')} label="48 hr" onPress={() => setAway($, null, 'panel')} />
        </Box>
      </Box>
    )

    const shown = held.slice(-6)
    const heldBody = held.length > 0 && (
      <Box flexDirection="column">
        <Text weight="semibold">
          {isAway ? `Held for you (${held.length})` : `Held while you were away (${held.length})`}
        </Text>
        {shown.map(item => (
          <Text key={item.id}>
            {`• ${kindLabel(item.kind)}: ${item.summary}${timesNote(item)} `}
            <Text dimColor>{formatClock(item.at)}</Text>
          </Text>
        ))}
        {held.length > shown.length && <Text dimColor>{`and ${held.length - shown.length} more`}</Text>}
        {!isAway && isBusy && <Text dimColor>Claude knows you're back and will ask for these.</Text>}
        {!isAway && (
          <Box flexDirection="row" flexWrap="wrap" gap={1}>
            {!isBusy && (
              <Button
                key="continue"
                {...keyed('c')}
                variant="primary"
                label="Continue"
                onPress={() => resumeIfIdle($)}
              />
            )}
            <Button key="clear" {...keyed('x')} label="Clear" onPress={() => clearHeld($)} />
          </Box>
        )}
      </Box>
    )

    return (
      <Box flexDirection="column" gap={1}>
        {status}
        {isAway ? awayControls : hereControls}
        {heldBody}
        {elsewhere.length > 0 && (
          <Text dimColor>
            {`Other chats holding requests: ${elsewhere.map(other => `${other.project} (${other.count})`).join(', ')}`}
          </Text>
        )}
        <Text dimColor>
          {isTerminal
            ? 'Keys: 1-4 step away, n 48 hr, b back, e +15 min, c continue, x clear. Escape closes.'
            : `Applies to every running chat on this machine. Also: /${settings.awayCommand} 2h 30m, /${settings.backCommand}, /presence.`}
        </Text>
        <Text weight="semibold">Away responses</Text>
        {await responsesTab($, e)}
      </Box>
    )
  })
}
