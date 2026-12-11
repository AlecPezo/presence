import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, ResolveInput } from 'claude-code'

import type { Elsewhere, HeldRecord, HeldRequest, Presence } from '../types'
import {
  DEFAULT_PRESENCE,
  MINUTE,
  NOT_TOLD,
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
  parseDuration,
  plural,
  projectName,
  statusSentence,
  summarize,
  toldOf,
  DEFAULT_PROFILE,
  STARTER_PROFILES,
  parseProfile,
  responseFor,
  resumeText,
} from './core'
import type { Board, Response } from './core'

type Dollar = EngineInterface

const PANE = 'presence'
const TITLE = 'Presence'
const PRESETS = [15, 30, 60, 120] as const
const EXTEND_MINUTES = 15
/** Below this many columns (a phone) the label shortens its titles. */
const NARROW_COLUMNS = 64
/** The width of the captions that start the label's option rows, so the buttons line up. */
const CAPTION_COLUMNS = 12
/** A prompt typed at this device this long after going away means the person is back. */
const AUTO_BACK_AFTER_MS = 3 * MINUTE
const MAX_HELD = 30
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
const paneTabAtom = atom({ plugin: 'presence', key: 'paneTab' } as const, 'presence')
const busyAtom = atom({ plugin: 'presence', key: 'isBusy' } as const, false)
/** Whether the Presence pane is placed and is the one the side panel shows. */
const panelOpenAtom = atom({ plugin: 'presence', key: 'isPanelOpen' } as const, false)
const engineMode = { plugin: 'engine', key: 'mode' } as const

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

const pathOfBoard = async ($: Dollar): Promise<string> => {
  if (boardPath === undefined) {
    const configDir =
      (await $.env.get('CLAUDE_CONFIG_DIR')) ??
      `${(await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '.'}/.claude`
    boardPath = `${configDir}/presence/shared.json`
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

/** The profiles this load last mirrored from the board, to redraw and re-tell only on a change. */
let seenProfiles = ''

const adoptProfiles = async ($: Dollar, profiles: Record<string, string>): Promise<void> => {
  const text = JSON.stringify(profiles)
  if (text === seenProfiles) {
    return
  }
  seenProfiles = text
  await update($, profilesAtom, () => profiles)
}

/** The away response this chat follows now: its own, else its profile, else Default. */
const currentResponse = async ($: Dollar): Promise<Response> =>
  responseFor(await read($, profilesAtom), await read($, chatProfileAtom), await read($, chatResponseAtom))

/** Reads the shared presence (from `read` when given); an away whose timer ran out turns back to here. */
const readShared = async ($: Dollar, at?: number, read?: BoardRead): Promise<Presence> => {
  const got = read ?? (await readBoard($))
  if (got === undefined) {
    return seen ?? DEFAULT_PRESENCE
  }
  await adoptProfiles($, got.board.profiles)
  const p = got.board.presence
  if (p.status !== 'away' || p.until === null) {
    return p
  }
  const now = at ?? (await $.clock.now())
  if (p.until > now) {
    return p
  }
  const back: Presence = { status: 'here', since: p.until, until: null, rev: p.rev + 1, by: 'timer' }
  // Every chat's timer sees the end; one write wins, the rest read it.
  if (await writeBoard($, { ...got.board, presence: back }, got.version)) {
    return back
  }

  return (await readBoard($))?.board.presence ?? back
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

  return written
}

const setAway = ($: Dollar, minutes: number | null, by: string): Promise<Presence> =>
  changeShared($, (p, now) => ({
    status: 'away',
    since: p.status === 'away' ? p.since : now,
    until: minutes === null ? null : now + minutes * MINUTE,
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
  }
  if (before.status === 'away' && p.status === 'here') {
    const held = await read($, heldAtom)
    if (held.length > 0) {
      await update($, bandOpenAtom, () => 'presence')
      if (p.by === 'timer') {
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
  const held = await update($, heldAtom, list => [...list, item].slice(-MAX_HELD))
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
  const held = await update($, heldAtom, list => [...list, entry].slice(-MAX_HELD))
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
  try {
    await $.ui.notify(text, { title: 'Claude Code · Presence', key })
  } catch {
    // Notifications are a courtesy: a refusal changes nothing here.
  }
}

/**
 * The side panel's Away responses tab: what being away means to Claude, every
 * profile with its full text, and the places to change them.
 */
const responsesTab = async ($: Dollar, e: ResolveInput<'Pane'>) => {
  const { Box, Button, Input, Text } = $.ui.resolve(e)
  const profiles = await read($, profilesAtom)
  const chatProfile = await read($, chatProfileAtom)
  const chatResponse = await read($, chatResponseAtom)
  const response = responseFor(profiles, chatProfile, chatResponse)
  const followed = chatProfile !== '' && profiles[chatProfile] !== undefined ? chatProfile : DEFAULT_PROFILE
  const names = [DEFAULT_PROFILE, ...Object.keys(profiles).filter(name => name !== DEFAULT_PROFILE)]

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column">
        <Text weight="semibold">How Claude acts while you're away</Text>
        <Text dimColor>
          When you mark yourself away, every running chat is told you're away and when you expect to be back.
          Anything that needs you (a permission prompt, a question, a plan to approve) is held instead of
          shown, and Claude follows the away response below. What it can't settle alone it queues for you;
          when you're back, each chat lists what's waiting so you can answer it at once.
        </Text>
      </Box>
      <Box flexDirection="column">
        <Text weight="semibold">{`In use in this chat: ${response.name}`}</Text>
        <Text dimColor>
          This chat's own response comes first, then the profile this chat uses, then Default. Profiles are
          shared by every chat on this machine.
        </Text>
      </Box>
      {names.map(name => (
        <Box flexDirection="column">
          <Box flexDirection="row" flexWrap="wrap" gap={1}>
            <Text weight="semibold">{name}</Text>
            {name === followed ? (
              <Text color="success">{response.name === 'This chat' ? '(chosen, under this chat’s own text)' : '✓ in use'}</Text>
            ) : (
              <Button key={`profile-use-${name}`} label="Use in this chat" onPress={() => chooseProfile($, name)} />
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
 * The terminal's label: one line, and only while it matters (away, or requests
 * waiting), so a terminal at work keeps its band to itself. Plain characters
 * any terminal font has. The buttons take a key once the band has the focus
 * (ctrl+x tab, or a click): b, e, c, x; the commands work in any terminal.
 */
const terminalLabel = async ($: Dollar, e: ResolveInput<'AbovePrompt'>) => {
  const p = await read($, presenceAtom)
  const held = await read($, heldAtom)
  const isAway = p.status === 'away'
  if (!isAway && held.length === 0) {
    return undefined
  }
  if (!labelSurfaces.has('terminal')) {
    labelSurfaces.add('terminal')
    trace('label drawn on terminal')
  }
  const { Box, Button, Text } = $.ui.resolve(e)
  const now = Math.max(await read($, nowAtom), p.since)
  const isBusy = await read($, busyAtom)
  const left =
    isAway && p.until !== null ? ` · ${formatSpan(Math.max(1, Math.ceil((p.until - now) / MINUTE)))} left` : ''

  return (
    <Box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={1}>
      <Text wrap="truncate-end">
        <Text color={isAway ? 'warning' : 'success'}>{isAway ? '○' : '●'}</Text>
        <Text weight="semibold">{isAway ? ` Presence: Away${left}` : ' Presence: Back'}</Text>
        {held.length > 0 && <Text color="warning">{` · ${held.length} held`}</Text>}
      </Text>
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
      {!isAway && !isBusy && (
        <Button key="band-continue" hotkey="c" variant="primary" label="Continue" onPress={() => resumeIfIdle($)} />
      )}
      {!isAway && <Button key="band-clear" hotkey="x" label="Clear" onPress={() => clearHeld($)} />}
      <Text dimColor wrap="truncate-end">
        {isAway ? '/back when you return' : '/presence status lists them'}
      </Text>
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

/** Opens the side panel on its Away responses tab: the settings and their descriptions. */
const openSettings = async ($: Dollar): Promise<void> => {
  await update($, paneTabAtom, () => 'responses')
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

/** Redraws the countdown when the minutes it shows change: once a minute while away with a timer. */
const showMinute = async ($: Dollar, p: Presence, now: number): Promise<void> => {
  const minute = p.status === 'away' && p.until !== null ? Math.ceil((p.until - now) / MINUTE) : -1
  if (minute !== shownMinute) {
    shownMinute = minute
    await update($, nowAtom, () => now)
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
      await refreshElsewhere($, got.board, now)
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
      argumentHint: '[away 30m | back | status | open | settings]',
      immediate: true,
    }),
    $.command.register({
      name: 'away',
      description: 'Mark yourself away: Claude holds anything that needs you until you return',
      argumentHint: '[15m | 1h | no timer]',
      immediate: true,
    }),
    $.command.register({
      name: 'back',
      description: 'Mark yourself back at this device; Claude asks for anything it held',
      immediate: true,
    }),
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

    return `This chat's away response is "${now.name}": ${now.text}\nProfiles: ${names.join(', ')}.\nUse: /presence response use <profile> | chat <text> | clear | edit <profile>: <text> | delete <profile>`
  }
  if (word === '' || word === 'show') {
    return answer(await show())
  }
  if (word === 'use') {
    const name = names.find(one => one.toLowerCase() === value.toLowerCase())
    if (name === undefined) {
      return answer(`No profile named "${value}". Profiles: ${names.join(', ')}.`)
    }
    await chooseProfile($, name)

    return answer(await show())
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

/** This chat follows `name` (Default: back to the default), and drops its own text. */
const chooseProfile = async ($: Dollar, name: string): Promise<void> => {
  await update($, chatProfileAtom, () => (name === DEFAULT_PROFILE ? '' : name), { lasts: 'transcript' })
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
    await adoptProfiles($, board.profiles)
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
    await adoptProfiles($, board.profiles)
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
      `Couldn't read "${args.trim()}" as a time. Try /away 30m, /away 1h30m, or /away on its own for no timer.`,
    )
  }
  const p = await setAway($, minutes, 'command')

  return answer(awayText(p, await $.clock.now()))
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
  ['Away, no timer', ''],
])

/** `/presence`: the engine's own question card, on whichever surface asked. */
const pickCommand = async ($: Dollar, p: Presence, now: number): Promise<CommandAnswer> => {
  const isHere = p.status === 'here'
  const options = isHere
    ? ['Away 15 min', 'Away 30 min', 'Away 1 hour', 'Away, no timer']
    : ["I'm back", `+${EXTEND_MINUTES} min`, 'Away 30 min from now', 'Away, no timer']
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

export const register: Register = on => {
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
    if (e.status === 'waiting' && seen?.status === 'away') {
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
    let p = await readShared($)
    await adopt($, p)
    // Typed at this machine: the terminal's prompt, or an app's composer (a
    // `-p` run is `sdk` too, but draws nowhere, so it never counts).
    const origin = originOf(e.origin)
    const isTypedHere =
      e.isMeta !== true &&
      (origin === 'composer' || (origin === 'sdk' && (await $.session.surfaces()).length > 0))
    if (p.status === 'away' && isTypedHere && now - p.since >= AUTO_BACK_AFTER_MS) {
      p = await setHere($, 'prompt')
      $.ui.toast("Welcome back. You were marked away, so Presence now shows you're at this device.")
    }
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
  on('tool.check', async ($, e, next) => {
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

  on('command.run', { command: 'away' }, ($, e) => goAwayCommand($, e.args))

  on('command.run', { command: 'back' }, $ => comeBackCommand($))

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
    if (word === 'away') {
      return goAwayCommand($, rest.join(' '))
    }
    if (word === 'back' || word === 'here') {
      return comeBackCommand($)
    }
    const now = await $.clock.now()
    const p = await readShared($)
    await adopt($, p)
    if (word === 'status') {
      const held = await read($, heldAtom)
      const holding = held.length > 0 ? `\nHeld in this chat:\n${heldLines(held)}` : ''

      return answer(`${statusSentence(p, now)}${holding}`)
    }
    if (word === 'debug') {
      return { text: await debugReport($, p, now) }
    }
    const escapeNote = isTerminalSession ? ' Escape closes it.' : ''
    if (word === 'settings' || word === 'responses-tab') {
      await openSettings($)

      return answer(`Presence settings opened in the side panel (Away responses tab): ${lastOpen}.${escapeNote}`)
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
      return (await terminalLabel($, e)) ?? next(e)
    }
    if (!labelSurfaces.has(e.surface)) {
      labelSurfaces.add(e.surface)
      trace(`label drawn on ${e.surface}`)
    }
    const { Box, Button, Text } = $.ui.resolve(e)
    const p = await read($, presenceAtom)
    const now = Math.max(await read($, nowAtom), p.since)
    const held = await read($, heldAtom)
    const isBusy = await read($, busyAtom)
    const profiles = await read($, profilesAtom)
    const response = responseFor(profiles, await read($, chatProfileAtom), await read($, chatResponseAtom))
    const open = await read($, bandOpenAtom)
    const isPanelOpen = await read($, panelOpenAtom)
    const isNarrow = e.props.bodyColumns < NARROW_COLUMNS
    const isAway = p.status === 'away'
    const minutesLeft = p.until === null ? undefined : Math.max(0, Math.ceil((p.until - now) / MINUTE))
    const status = isAway
      ? minutesLeft === undefined
        ? 'Away'
        : `Away · ${minutesLeft}${isNarrow ? 'm' : ' min left'}`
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
          <Button
            key="band-responses"
            plain
            label={`${responseName}: ${response.name} ${responseArrow}`}
            onPress={() => toggleBand($, 'responses')}
          >
            <Box flexDirection="row">
              <Text dimColor>{`${responseName}: `}</Text>
              <Text weight="semibold">{response.name}</Text>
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
              <Button key="band-away-open" label="No timer" onPress={() => setAway($, null, 'panel')} />
            </Box>
          </Box>
        )}
        {held.length > 0 && (
          <Box flexDirection="row" alignItems="flex-start" columnGap={1}>
            {caption(`Waiting (${held.length})`)}
            <Box flexDirection="column" flexGrow={1} flexShrink={1}>
              {held.slice(-3).map(item => (
                <Text key={item.id} dimColor wrap="truncate-end">
                  {`${kindLabel(item.kind)}: ${item.summary} · ${formatClock(item.at)}`}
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
            {response.name === 'This chat' && (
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
    const { Box, Button, Progress, Text } = $.ui.resolve(e)
    const p = await read($, presenceAtom)
    const now = Math.max(await read($, nowAtom), p.since)
    const held = await read($, heldAtom)
    const elsewhere = await read($, elsewhereAtom)
    const isBusy = await read($, busyAtom)
    const isAway = p.status === 'away'
    const left = p.until === null ? undefined : Math.max(0, p.until - now)
    // Minutes, not seconds: the panel redraws once a minute while away, not every second.
    const leftText = left === undefined ? '' : `${formatSpan(Math.max(1, Math.ceil(left / MINUTE)))} left`
    const headline = isAway ? (left === undefined ? 'Away · no timer' : `Away · ${leftText}`) : 'At this device'
    const dot = <Text color={isAway ? 'warning' : 'success'}>{isAway ? '○' : '●'}</Text>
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
          <Text>
            {dot}
            <Text weight="semibold">{` ${headline}`}</Text>
          </Text>
          {isAway && p.until !== null && <Text dimColor>{`Back around ${formatClock(p.until)}`}</Text>}
          {held.length > 0 && <Text color="warning">{`${plural(held.length, 'request')} held for you`}</Text>}
          {isAway && backButton}
        </Box>
      )
    }

    const tab = (await read($, paneTabAtom)) === 'responses' ? 'responses' : 'presence'
    const tabs = (
      <Box flexDirection="row" gap={1}>
        {(
          [
            ['presence', 'Presence'],
            ['responses', 'Away responses'],
          ] as const
        ).map(([id, name]) => (
          <Button
            key={`tab-${id}`}
            label={name}
            variant={tab === id ? 'primary' : 'secondary'}
            onPress={() => update($, paneTabAtom, () => id)}
          />
        ))}
      </Box>
    )
    if (tab === 'responses') {
      return (
        <Box flexDirection="column" gap={1}>
          {tabs}
          {await responsesTab($, e)}
        </Box>
      )
    }

    const status = (
      <Box flexDirection="column">
        <Text>
          {dot}
          <Text weight="semibold">{` ${headline}`}</Text>
          {held.length > 0 && <Text color="warning">{` · ${held.length} held`}</Text>}
        </Text>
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
          <Button key="away-open" {...keyed('n')} label="No timer" onPress={() => setAway($, null, 'panel')} />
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
            {`• ${kindLabel(item.kind)}: ${item.summary} `}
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
        {tabs}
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
            ? 'Keys: 1-4 step away, n no timer, b back, e +15 min, c continue, x clear. Escape closes.'
            : 'Applies to every running chat on this machine. Also: /away, /back, /presence.'}
        </Text>
      </Box>
    )
  })
}
