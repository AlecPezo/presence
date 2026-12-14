// Presence for Claude Code. Copyright (c) 2026 AlecPezo. MIT License: see LICENSE.
import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { parseDuration } from './hooks/core'
import { lastBoundary, nextStart, parseHours } from './hooks/schedule'

const MINUTE = 60_000
const T0 = Date.UTC(2026, 11, 10, 20, 0)
const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const

const PANE = {
  plugin: 'presence',
  component: 'Pane',
  requestId: 'presence',
  props: {
    title: 'Presence',
    isFocused: false,
    bodyColumns: 44,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

type World = {
  submitted: string[]
  contexts: string[][]
  /** How many times the shared file was read whole (a stat alone does not count). */
  reads: number
  opened: string[]
  isOpen: boolean
  isShown: boolean
  files: Map<string, { text: string; version: number }>
  /** Turns the plugin ended, by id. */
  aborted: string[]
  /** Notifications the plugin sent, by text. */
  notes: string[]
}

const BOARD = 'C:\\Users\\tester\\.claude\\presence\\shared.json'

/** Nothing sits beneath the plugin in a test: these hooks stand for the engine. */
type Surface = (typeof SURFACES)[number]

const engine = (
  on: On,
  surface: Surface = 'desktop',
  now = T0,
  env: Record<string, string> = { USERPROFILE: 'C:/Users/tester' },
) => {
  const world: World = {
    submitted: [],
    contexts: [],
    reads: 0,
    opened: [],
    isOpen: false,
    isShown: true,
    files: new Map(),
    aborted: [],
    notes: [],
  }
  const clock = mock.clock(on, { now })
  mock.env(on, env)
  let versions = 0
  on('fs.stat', (_, e) => {
    const file = world.files.get(e.path)
    if (file === undefined) {
      throw new Error(`ENOENT: ${e.path}`)
    }

    return { value: { kind: 'file', size: file.text.length, mtimeMs: 0, isLink: false, version: file.version } }
  })
  on('fs.read', (_, e) => {
    const file = world.files.get(e.path)
    if (file === undefined) {
      throw new Error(`ENOENT: ${e.path}`)
    }
    if (e.path === BOARD) {
      world.reads += 1
    }

    return { value: file.text }
  })
  on('fs.write', (_, e) => {
    const current = world.files.get(e.path)?.version ?? 0
    if (e.ifVersion !== undefined && e.ifVersion !== current) {
      return { value: { isSet: false, version: current } }
    }
    versions += 1
    world.files.set(e.path, { text: e.text, version: versions })

    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: versions } }
  })
  const session = mock.session(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: 'C:\\work\\demo' }))
  on('session.id', () => ({ value: 'session-1' }))
  on('session.surfaces', () => ({ value: [surface] }))
  on('session.attach', (_, e) => ({ clientId: e.clientId }))
  on('session.info', () => ({ value: { transcriptPath: '' } }))
  on('command.register', (_, e) => ({ value: { command: e.name } as never }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__presence__${e.name}` } as never }))
  on('ui.open', (_, e) => {
    world.opened.push(e.id)
    world.isOpen = true
    world.isShown = true

    return { value: { isPlaced: true } }
  })
  on('ui.close', () => {
    world.isOpen = false

    return { value: undefined }
  })
  on('ui.panes', () => ({
    value: world.isOpen ? [{ id: 'presence', title: 'Presence', isShown: world.isShown, isFocused: false, isPlaced: true }] : [],
  }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.notify', (_, e) => {
    world.notes.push(e.text)

    return { value: { isSent: true, channel: 'terminal_bell' } }
  })
  on('ui.key', () => ({}))
  // The permission dialog's own answer when no hook decides: none.
  on('classic.PermissionRequest', () => ({}))
  // The engine's own verdict on a call: allowed.
  on('tool.check', () => ({ decision: 'allow' }))
  on('session.state', (_, e) => ({ status: e.status }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('turn.abort', (_, e) => {
    world.aborted.push(e.turnId)

    return { value: undefined }
  })
  on('prompt.submit', (_, e) => {
    world.submitted.push(e.text)
    world.contexts.push([...(e.context ?? [])])

    return { text: e.text, context: e.context }
  })

  return { clock, session, world }
}

const start = ($: Parameters<Parameters<typeof test>[1]>[0], surface: Surface = 'desktop') =>
  $.session.start({ cwd: 'C:\\work\\demo', surface, isInteractive: true })

test('durations read as minutes, or no timer', () => {
  expect(parseDuration('30m')).toBe(30)
  expect(parseDuration('45')).toBe(45)
  expect(parseDuration('1h')).toBe(60)
  expect(parseDuration('1h30m')).toBe(90)
  expect(parseDuration('1.5 hours')).toBe(90)
  expect(parseDuration('90 min')).toBe(90)
  expect(parseDuration('')).toBe(null)
  expect(parseDuration('no timer')).toBe(null)
  expect(parseDuration("until I'm back")).toBe(null)
  expect(parseDuration('soon')).toBe(undefined)
  expect(parseDuration('0')).toBe(undefined)
})

test('away holds a permission prompt; /back hands it back to Claude', async ($, on) => {
  const { clock, world } = engine(on)
  await start($)

  const away = await $.command.run({ command: 'afk', args: '30m' })
  expect(away.text).toContain('marked away until about')

  const asked = await $.classic.PermissionRequest({
    tool_name: 'Bash',
    tool_input: { command: 'npm install -g typescript' },
  })
  expect(asked.decision).toMatchObject({ behavior: 'deny' })
  expect(JSON.stringify(asked.decision)).toContain('away from their device')

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /held/ }))?.text).toContain('1 held')
  expect((await ui.find({ type: 'Text', text: /^Held for you/ }))?.text).toBe('Held for you (1)')
  expect(await ui.find({ type: 'Text', text: /npm install -g typescript/ })).toBeDefined()
  await ui.unmount()

  const back = await $.command.run({ command: 'back', args: '' })
  expect(back.text).toContain('will ask for them now')
  await clock.advance(1_000)
  expect(world.submitted).toHaveLength(1)
  expect(world.submitted[0]).toContain("I'm back at my device")

  const after = await $.classic.PermissionRequest({
    tool_name: 'Bash',
    tool_input: { command: 'npm install -g typescript' },
  })
  expect(after.decision).toBeUndefined()
})

test('a held question tells Claude to go on without waiting', async ($, on) => {
  engine(on)
  await start($)
  await $.command.run({ command: 'afk', args: '' })

  const status = await $.command.run({ command: 'presence', args: 'status' })
  expect(status.text).toContain('marked away until about')

  const asked = await $.classic.PermissionRequest({ tool_name: 'ExitPlanMode', tool_input: {} })
  expect(JSON.stringify(asked.decision)).toContain('plan was not shown')
})

test('the timer running out leaves the person away until /back', async ($, on) => {
  const { clock, world } = engine(on)
  await start($)
  await $.command.run({ command: 'afk', args: '1m' })
  await clock.advance(MINUTE + 3_000)
  expect((await $.command.run({ command: 'presence', args: 'status' })).text).toContain('expected to be back around')
  expect(world.notes.some(note => note.includes('still marked away'))).toBe(true)
  const asked = await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command: 'ls' } })
  expect(JSON.stringify(asked.decision)).toContain('away from their device')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /past/, in: 'pane-countdown' })).toBeDefined()
  await ui.unmount()
  await $.command.run({ command: 'back', args: '' })
  expect((await $.command.run({ command: 'presence', args: 'status' })).text).toContain('marked at this device')
})

test('/afk reads times loosely, in minutes, up to 48 hours', async ($, on) => {
  engine(on)
  await start($)
  expect(parseDuration('away from 2hours 30m')).toBe(150)
  expect(parseDuration('for 1 hour')).toBe(60)
  expect(parseDuration('90')).toBe(90)
  expect(parseDuration('45 minutes')).toBe(45)
  expect(parseDuration('away')).toBe(null)
  expect(parseDuration('72h')).toBe(48 * 60)
  const capped = await $.command.run({ command: 'afk', args: '3 days 72 hours' })
  expect(capped.text).toContain("Couldn't read")
  const long = await $.command.run({ command: 'afk', args: '72h' })
  expect(long.text).toContain('Capped at 48 hours')
})

test('the panel steps away from its own buttons', async ($, on) => {
  engine(on)
  await start($)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Step away for/ })).toBeDefined()
  await ui.press({ key: 'away-15' })
  expect((await ui.find({ type: 'Text', text: /left/, in: 'pane-countdown' }))?.text).toContain('15:00 left')
  await ui.press({ key: 'extend' })
  expect((await ui.find({ type: 'Text', text: /left/, in: 'pane-countdown' }))?.text).toContain('30:00 left')
  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Text', text: /At this device/ })).toBeDefined()
  await ui.unmount()
})

test('the panel draws on every surface, here and away, docked and as a widget', async ($, on) => {
  engine(on)
  await start($)

  for (const status of ['here', 'away'] as const) {
    if (status === 'away') {
      await $.command.run({ command: 'afk', args: '45m' })
      await $.classic.PermissionRequest({ tool_name: 'Edit', tool_input: { file_path: 'C:\\work\\demo\\app.ts' } })
    }
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, surface })
      expect(await ui.drawn()).toBeDefined()
      expect(await ui.find({ key: status === 'here' ? 'away-30' : 'back' })).toBeDefined()
      await ui.unmount()
    }
    const widget = await $.ui.mount({
      ...PANE,
      surface: 'desktop',
      props: { ...PANE.props, placement: 'widget', anchoredEdges: ['bottom', 'right'] },
    })
    const glance =
      status === 'here'
        ? await widget.find({ type: 'Text', text: /At this device/ })
        : await widget.find({ type: 'Text', text: /Away/, in: 'pane-countdown' })
    expect(glance).toBeDefined()
    await widget.unmount()
  }
})

test('in a terminal: commands, a one-line label while away, and the panel on request', async ($, on) => {
  const { world } = engine(on, 'terminal')
  await start($, 'terminal')
  expect(world.opened).toEqual([])

  // Here, one quiet line: the status and a way to step away.
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await band.find({ key: 'band-back' })).toBeUndefined()
  expect(await band.find({ type: 'Text', text: /^Presence: At this device$/ })).toBeDefined()
  expect((await band.find({ key: 'band-step-away' }))?.props.hotkey).toBe('a')

  await $.command.run({ command: 'afk', args: '20m' })
  expect(await band.find({ type: 'Text', text: /^Presence: Away$/ })).toBeDefined()
  // The terminal ticks the countdown itself, second by second.
  expect(await band.find({ type: 'Text', text: /20:00 left/, in: 'terminal-countdown' })).toBeDefined()
  await band.advance(1_000)
  expect(await band.find({ type: 'Text', text: /19:59 left/, in: 'terminal-countdown' })).toBeDefined()
  expect((await band.find({ key: 'band-back' }))?.props.hotkey).toBe('b')
  expect((await band.find({ key: 'band-extend' }))?.props.hotkey).toBe('e')
  await band.press({ key: 'band-back' })
  expect(await band.find({ key: 'band-back' })).toBeUndefined()
  await band.unmount()

  // The full panel opens on request, with a key for each button.
  const opened = await $.command.run({ command: 'presence', args: 'open' })
  expect(opened.text).toContain('Escape closes it')
  expect(world.opened).toEqual(['presence'])
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await pane.find({ key: 'away-15' }))?.props.hotkey).toBe('1')
  expect((await pane.find({ key: 'away-open' }))?.props.hotkey).toBe('n')
  expect(await pane.find({ type: 'Text', text: /^Keys: / })).toBeDefined()
  await pane.unmount()

  // The desktop's panel has no keys: a click there never steps anyone away.
  const desktop = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await desktop.find({ key: 'away-15' }))?.props.hotkey).toBeUndefined()
  await desktop.unmount()
})

test('the shared file is read whole only when another chat changed it', async ($, on) => {
  const { clock, world } = engine(on)
  await start($)
  await $.command.run({ command: 'afk', args: '30m' })
  await clock.advance(3_000)
  const before = world.reads
  // Ten checks with no change: a stat each, no read.
  await clock.advance(30_000)
  expect(world.reads).toBe(before)

  // Another chat writes: the next check reads it.
  const board = JSON.parse(world.files.get(BOARD)?.text ?? '{}') as { presence: { rev: number } }
  const back = { ...board, presence: { status: 'here', since: T0, until: null, rev: board.presence.rev + 1, by: 'panel' } }
  world.files.set(BOARD, { text: JSON.stringify(back), version: 5_000 })
  await clock.advance(3_000)
  expect(world.reads).toBe(before + 1)
  const status = await $.command.run({ command: 'presence', args: 'status' })
  expect(status.text).toContain('marked at this device')
})

test('an idle chat learns of the away with its next prompt, once', async ($, on) => {
  const { world } = engine(on)
  await start($)
  await $.command.run({ command: 'afk', args: '30m' })

  await $.prompt.submit({ text: 'Refactor the parser.' })
  expect(world.contexts.at(-1)?.join('\n')).toContain('stepped away from their device')
  await $.prompt.submit({ text: 'And add tests.' })
  expect(world.contexts.at(-1)).toEqual([])

  await $.command.run({ command: 'back', args: '' })
  await $.prompt.submit({ text: 'Thanks.' })
  expect(world.contexts.at(-1)?.join('\n')).toContain('back at their device')
})

test('a running chat hears of the away at its next request', async ($, on) => {
  const { session } = engine(on)
  await start($)
  await $.session.state({ status: 'busy' })
  await $.command.run({ command: 'afk', args: '20m' })

  const notes = session.appended().map(row => JSON.stringify(row.message.content))
  expect(notes.some(note => note.includes('stepped away from their device'))).toBe(true)
})

const BAND = {
  plugin: 'presence',
  component: 'AbovePrompt',
  requestId: 'band',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 8,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 8 },
    view: {},
  },
} as const

test('/presence debug says where the interface stands', async ($, on) => {
  engine(on)
  await start($)
  const before = await $.command.run({ command: 'presence', args: 'debug' })
  expect(before.text).toContain('terminal session: no')
  expect(before.text).toContain('label drawn on: nothing yet')
  expect(before.text).toContain('panel: not open')
  expect(before.text).toContain('one check of the shared file every 3 s; running')

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await band.unmount()
  const after = await $.command.run({ command: 'presence', args: 'debug' })
  expect(after.text).toContain('label drawn on: desktop')
})

/** What the label's Presence title says, as every app reads it. */
const titleOf = async (band: { find: (query: { key: string }) => Promise<{ props: Record<string, unknown> } | undefined> }) =>
  String((await band.find({ key: 'band-header' }))?.props.label ?? '')

test('the label shows on desktop, a phone and VS Code, and keeps a one-line label in a terminal', async ($, on) => {
  engine(on)
  await start($)
  for (const surface of ['desktop', 'mobile', 'vscode'] as const) {
    const band = await $.ui.mount({ ...BAND, surface })
    expect(await titleOf(band)).toContain('Presence: At this device')
    expect(await band.find({ key: 'band-responses' })).toBeDefined()
    expect(await band.find({ key: 'band-panel' })).toBeDefined()
    await band.unmount()
  }
  const terminal = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await terminal.find({ key: 'band-header' })).toBeUndefined()
  await terminal.unmount()

  // From a phone: open the Presence section, step away, come back.
  const phone = await $.ui.mount({ ...BAND, surface: 'mobile' })
  await phone.press({ key: 'band-header' })
  await phone.press({ key: 'band-away-30' })
  expect(await titleOf(phone)).toContain('Away · 30 min left')
  expect(await phone.find({ key: 'band-back' })).toBeDefined()
  await phone.press({ key: 'band-back' })
  expect(await titleOf(phone)).toContain('At this device')
  await phone.unmount()
})

test('on a narrow screen the label shortens its titles', async ($, on) => {
  engine(on)
  await start($)
  const phone = await $.ui.mount({ ...BAND, surface: 'mobile', props: { ...BAND.props, bodyColumns: 40 } })
  expect(await titleOf(phone)).toContain('Presence: Here')
  expect(String((await phone.find({ key: 'band-responses' }))?.props.label)).toContain('Response: Default')
  // Nothing opened the panel, so the short button opens it.
  expect((await phone.find({ key: 'band-panel' }))?.props.label).toBe('Panel')
  await phone.unmount()
})

for (const surface of ['desktop', 'vscode', 'mobile', 'terminal'] as const) {
  test(`nothing opens the side panel by itself (${surface})`, async ($, on) => {
    const { clock, world } = engine(on, surface)
    await start($, surface)
    await $.prompt.submit({ text: 'Carry on.', origin: { kind: 'composer' } } as never)
    await clock.advance(30_000)
    expect(world.opened).toEqual([])
  })
}

test('the label opens and closes the panel in one click on the desktop app', async ($, on) => {
  const { world } = engine(on)
  await start($)
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ key: 'band-panel' }))?.props.label).toBe('Open panel')

  await band.press({ key: 'band-panel' })
  expect(world.opened).toEqual(['presence'])
  expect((await band.find({ key: 'band-panel' }))?.props.label).toBe('Close panel')

  // Closed, it stays closed: a prompt does not bring it back.
  await band.press({ key: 'band-panel' })
  expect(world.isOpen).toBe(false)
  expect((await band.find({ key: 'band-panel' }))?.props.label).toBe('Open panel')
  await $.prompt.submit({ text: 'Next.', origin: { kind: 'composer' } } as never)
  expect(world.opened).toEqual(['presence'])

  await band.press({ key: 'band-panel' })
  expect(world.opened).toEqual(['presence', 'presence'])
  await band.unmount()
})

test('the panel button follows the Presence pane alone: hidden counts as closed', async ($, on) => {
  const { world, clock } = engine(on)
  await start($)
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await band.press({ key: 'band-panel' })
  expect((await band.find({ key: 'band-panel' }))?.props.label).toBe('Close panel')

  // Another pane comes to the front, or the side panel is put away: Presence is not on screen.
  world.isShown = false
  await clock.advance(3_000)
  expect((await band.find({ key: 'band-panel' }))?.props.label).toBe('Open panel')

  // The button then brings Presence back rather than closing it.
  await band.press({ key: 'band-panel' })
  expect(world.isOpen).toBe(true)
  expect(world.isShown).toBe(true)
  expect((await band.find({ key: 'band-panel' }))?.props.label).toBe('Close panel')

  // Closing removes the Presence pane itself.
  await band.press({ key: 'band-panel' })
  expect(world.isOpen).toBe(false)
  expect((await band.find({ key: 'band-panel' }))?.props.label).toBe('Open panel')
  await band.unmount()
})

test('the label options sit unframed in one column', async ($, on) => {
  engine(on)
  await start($)
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await band.press({ key: 'band-header' })
  await band.press({ key: 'band-responses' })
  const boxes = await band.findAll({ type: 'Box' })
  expect(boxes.some(box => box.props.borderStyle !== undefined)).toBe(false)
  expect(await band.find({ key: 'band-settings' })).toBeDefined()
  await band.unmount()
})

test('a half-written shared file does not reset the status', async ($, on) => {
  const { clock, world } = engine(on)
  await start($)
  await $.command.run({ command: 'afk', args: '30m' })
  world.files.set(BOARD, { text: '{"presence": {"sta', version: 1000 })
  await clock.advance(3_000)

  const status = await $.command.run({ command: 'presence', args: 'status' })
  expect(status.text).toContain('marked away')
})

test('the model can queue items while away, and they come back when the person returns', async ($, on) => {
  const { clock, world } = engine(on)
  await start($)
  await $.command.run({ command: 'afk', args: '30m' })

  const queued = await $.tool.call({
    tool: 'mcp__presence__queue_for_user',
    item: 'Which database should the new service use?',
    needs: 'decision',
  } as never)
  expect(JSON.stringify(queued)).toContain('Queued')

  await $.command.run({ command: 'back', args: '' })
  await clock.advance(1_000)
  expect(world.submitted.at(-1)).toContain('Which database should the new service use?')
})

test('away responses: Default by default, a profile per chat, and a chat-only response', async ($, on) => {
  const { world } = engine(on)
  await start($)
  const shown = await $.command.run({ command: 'presence', args: 'response' })
  expect(shown.text).toContain('"Default"')

  await $.command.run({ command: 'presence', args: 'response use Pause' })
  await $.command.run({ command: 'afk', args: '30m' })
  await $.prompt.submit({ text: 'Keep going on the parser.' })
  expect(world.contexts.at(-1)?.join('\n')).toContain('("Pause")')

  await $.command.run({ command: 'presence', args: 'response chat Only refactor; no new features.' })
  await $.prompt.submit({ text: 'Next step.' })
  expect(world.contexts.at(-1)?.join('\n')).toContain('Only refactor; no new features.')

  await $.command.run({ command: 'presence', args: 'response edit Night: Run the long test suite and report.' })
  const board = world.files.get(BOARD)?.text ?? ''
  expect(board).toContain('Night')
  expect(board).toContain('Default')
})

test('the label opens one section at a time: presence or away response', async ($, on) => {
  const { world } = engine(on)
  await start($)
  for (const surface of ['desktop', 'mobile', 'vscode'] as const) {
    const band = await $.ui.mount({ ...BAND, surface })
    expect(await band.find({ key: 'band-away-30' })).toBeUndefined()
    expect(await band.find({ key: 'band-profile-Pause' })).toBeUndefined()

    await band.press({ key: 'band-header' })
    expect(await band.find({ key: 'band-away-30' })).toBeDefined()
    expect(await band.find({ key: 'band-profile-Pause' })).toBeUndefined()

    await band.press({ key: 'band-responses' })
    expect(await band.find({ key: 'band-away-30' })).toBeUndefined()
    expect(await band.find({ key: 'band-profile-Pause' })).toBeDefined()
    // The descriptions live in the side panel now, not the label.
    expect(await band.find({ type: 'Text', text: /Keep working on what doesn't need me/ })).toBeUndefined()

    await band.press({ key: 'band-responses' })
    expect(await band.find({ key: 'band-profile-Pause' })).toBeUndefined()
    await band.unmount()
  }

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await band.press({ key: 'band-responses' })
  await band.press({ key: 'band-profile-Plan only' })
  expect((await band.find({ key: 'band-responses' }))).toBeDefined()
  expect(await band.find({ type: 'Text', text: /^Plan only$/ })).toBeDefined()
  world.opened.length = 0
  await band.press({ key: 'band-settings' })
  expect(world.opened).toContain('presence')
  await band.unmount()
})

test('the side panel shows Presence and the away responses in one view', async ($, on) => {
  const { world } = engine(on)
  await start($)
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await pane.find({ key: 'tab-presence' })).toBeUndefined()
  expect(await pane.find({ type: 'Text', text: /^Away responses$/ })).toBeDefined()
  expect(await pane.find({ key: 'away-30' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /How Claude acts while you're away/ })).toBeUndefined()
  expect(await pane.find({ type: 'Text', text: /Keep working on what doesn't need me/ })).toBeDefined()
  expect(await pane.find({ key: 'profile-use-Default' })).toBeUndefined()

  await pane.press({ key: 'profile-use-Pause' })
  expect(await pane.find({ key: 'profile-use-Pause' })).toBeUndefined()

  await pane.input({ key: 'chat-response', text: 'Write docs only.' })
  expect(await pane.find({ type: 'Text', text: /chosen, under this chat's own text/ })).toBeDefined()

  await pane.input({ key: 'edit-profile', text: 'Night: Run the long test suite.' })
  expect(world.files.get(BOARD)?.text ?? '').toContain('Run the long test suite.')
  expect(await pane.find({ key: 'profile-delete-Night' })).toBeDefined()
  await pane.press({ key: 'profile-delete-Night' })
  expect(await pane.find({ key: 'profile-delete-Night' })).toBeUndefined()

  expect(await pane.find({ type: 'Text', text: /At this device/ })).toBeDefined()
  await pane.unmount()

  const opened = await $.command.run({ command: 'presence', args: 'settings' })
  expect(opened.text).toContain('(Away responses)')
})

test('the label draws its fullest state on every app: away, a timer, several held', async ($, on) => {
  engine(on)
  await start($)
  await $.command.run({ command: 'afk', args: '45m' })
  for (const command of ['npm install', 'git push', 'rm -rf build', 'docker compose up']) {
    await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command } })
  }
  for (const surface of ['desktop', 'mobile', 'vscode'] as const) {
    for (const bodyColumns of [100, 40]) {
      const band = await $.ui.mount({ ...BAND, surface, props: { ...BAND.props, bodyColumns } })
      expect(await titleOf(band)).toContain('4 held')
      await band.press({ key: 'band-header' })
      expect(await band.find({ key: 'band-extend' })).toBeDefined()
      expect(await band.find({ key: 'band-back' })).toBeDefined()
      expect(await band.find({ type: 'Text', text: /^Waiting \(4\)$/ })).toBeDefined()
      expect(await band.find({ type: 'Text', text: /and 1 more in the panel/ })).toBeDefined()
      await band.press({ key: 'band-responses' })
      expect(await band.find({ key: 'band-extend' })).toBeUndefined()
      expect(await band.find({ key: 'band-settings' })).toBeDefined()
      await band.press({ key: 'band-responses' })
      await band.unmount()
    }
  }

  // Back with requests waiting: the Presence section opens by itself, I'm back goes.
  await $.command.run({ command: 'back', args: '' })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await band.find({ key: 'band-back' })).toBeUndefined()
  expect(await band.find({ key: 'band-away-30' })).toBeDefined()
  await band.unmount()
})

test('the desktop label ticks its countdown every second; a phone shows minutes', async ($, on) => {
  engine(on)
  await start($)
  await $.command.run({ command: 'afk', args: '30m' })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await band.find({ type: 'Text', text: /30:00 left/, in: 'band-countdown' })).toBeDefined()
  await band.advance(1_000)
  expect(await band.find({ type: 'Text', text: /29:59 left/, in: 'band-countdown' })).toBeDefined()
  await band.advance(60_000)
  expect(await band.find({ type: 'Text', text: /28:59 left/, in: 'band-countdown' })).toBeDefined()
  // Both halves of the title still open the Presence section.
  await band.press({ key: 'band-header-tail' })
  expect(await band.find({ key: 'band-extend' })).toBeDefined()
  await band.unmount()

  const phone = await $.ui.mount({ ...BAND, surface: 'mobile' })
  expect(await titleOf(phone)).toContain('Away · 30 min left')
  await phone.unmount()
})

test('a prompt left unanswered marks the person away, and Claude carries on', async ($, on) => {
  const { clock, world } = engine(on)
  await start($)
  await $.turn.start({ turnId: 'turn-1', text: 'Publish the package.' } as never)
  await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command: 'npm publish' } })
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' } as never)
  await clock.advance(9 * MINUTE)
  expect(world.aborted).toEqual([])

  await clock.advance(MINUTE + 1_000)
  expect(world.aborted).toEqual(['turn-1'])
  expect(world.submitted.at(-1)).toContain("didn't answer for 10 min")
  expect(world.notes.some(note => note.includes('marked you away'))).toBe(true)
  const status = await $.command.run({ command: 'presence', args: 'status' })
  expect(status.text).toContain('marked away')
  expect(status.text).toContain('npm publish')
})

test('an answered prompt never marks anyone away', async ($, on) => {
  const { clock, world } = engine(on)
  await start($)
  await $.turn.start({ turnId: 'turn-1', text: 'Publish the package.' } as never)
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' } as never)
  await clock.advance(5 * MINUTE)
  await $.session.state({ status: 'busy' } as never)
  await clock.advance(20 * MINUTE)
  expect(world.aborted).toEqual([])
  expect((await $.command.run({ command: 'presence', args: 'status' })).text).toContain('marked at this device')
})

test('stepping away with a prompt on screen holds it, and Claude carries on', async ($, on) => {
  const { clock, world } = engine(on)
  await start($)
  await $.turn.start({ turnId: 'turn-2', text: 'Clean up.' } as never)
  await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command: 'rm -rf dist' } })
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' } as never)
  await $.command.run({ command: 'afk', args: '30m' })
  await clock.advance(1_000)
  expect(world.aborted).toEqual(['turn-2'])
  expect(world.submitted.at(-1)).toContain('stepped away while this was waiting')
  expect((await $.command.run({ command: 'presence', args: 'status' })).text).toContain('rm -rf dist')
})

test('a chat that finishes while the person is away sends one notification', async ($, on) => {
  const { world } = engine(on)
  await start($)
  await $.command.run({ command: 'afk', args: '' })
  await $.turn.start({ turnId: 'turn-3', text: 'Fix the tests.' } as never)
  await $.turn.complete({
    turnId: 'turn-3',
    answer: '## Done\nAll 42 tests pass now.',
    reason: 'answer',
    durationMs: 5,
    isAborted: false,
  } as never)
  expect(world.notes.at(-1)).toContain('finished while you were away: Done')
})

test('the same request held twice is listed once, counted', async ($, on) => {
  engine(on)
  await start($)
  await $.command.run({ command: 'afk', args: '' })
  for (let time = 0; time < 2; time += 1) {
    await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command: 'npm test' } })
  }
  const status = await $.command.run({ command: 'presence', args: 'status' })
  expect(status.text).toContain('npm test ×2')
  expect(status.text?.match(/npm test/g)).toHaveLength(1)
})

test('the away budget stops a chat after its actions', { options: { away_action_limit: 2 } }, async ($, on) => {
  const { world } = engine(on)
  await start($)
  await $.command.run({ command: 'afk', args: '' })
  const verdicts = []
  for (const file of ['a.ts', 'b.ts', 'c.ts']) {
    verdicts.push(await $.tool.check({ tool: 'Read', input: { file_path: file } } as never))
  }
  expect(verdicts.map(verdict => verdict.decision)).toEqual(['allow', 'allow', 'deny'])
  expect(JSON.stringify(verdicts[2])).toContain('away budget is used up')
  expect(world.notes.some(note => note.includes('away budget of 2 actions'))).toBe(true)
  // The queue stays open, so what is left still reaches the person.
  const queued = await $.tool.check({ tool: 'mcp__presence__queue_for_user', input: {} } as never)
  expect(queued.decision).toBe('allow')
})

test('a project default response applies to every chat in the folder', async ($, on) => {
  const { world } = engine(on)
  await start($)
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pane.press({ key: 'profile-project-Plan only' })
  expect(await pane.find({ key: 'profile-use-Plan only' })).toBeUndefined()
  expect(world.files.get(BOARD)?.text ?? '').toContain('"c:/work/demo": "Plan only"')
  // This chat's own pick still comes first.
  await pane.press({ key: 'profile-use-Pause' })
  expect(await pane.find({ key: 'profile-use-Pause' })).toBeUndefined()
  await pane.unmount()

  const cleared = await $.command.run({ command: 'presence', args: 'response project clear' })
  expect(cleared.text).toContain('no default profile')
})

test('working hours read as typed, and their boundaries fall where expected', () => {
  const hours = parseHours('Mon-Fri 9:00-18:00')
  expect(hours?.start).toBe(540)
  expect(hours?.end).toBe(1080)
  expect(parseHours('9am-5:30pm')?.end).toBe(1050)
  expect(parseHours('soon')).toBeUndefined()
  expect(parseHours('')).toBeUndefined()
  if (hours === undefined) {
    return
  }
  // Thursday 10 December 2026, 8 PM local: the day's end has passed, and Friday 9 AM is next.
  const thursdayEvening = new Date(2026, 11, 10, 20, 0).getTime()
  expect(lastBoundary(hours, thursdayEvening)).toEqual({ at: new Date(2026, 11, 10, 18, 0).getTime(), kind: 'end' })
  expect(nextStart(hours, thursdayEvening)).toBe(new Date(2026, 11, 11, 9, 0).getTime())
  // On a Saturday the next start is Monday's.
  expect(nextStart(hours, new Date(2026, 11, 12, 12, 0).getTime())).toBe(new Date(2026, 11, 14, 9, 0).getTime())
  // A night shift ends the next morning.
  const night = parseHours('Sun-Thu 22:00-06:00')
  expect(night === undefined ? undefined : lastBoundary(night, new Date(2026, 11, 11, 7, 0).getTime())).toEqual({
    at: new Date(2026, 11, 11, 6, 0).getTime(),
    kind: 'end',
  })
})

test(
  'outside working hours the person is marked away until the next start',
  { options: { working_hours: 'Mon-Fri 9:00-18:00' } },
  async ($, on) => {
    const { clock } = engine(on, 'desktop', new Date(2026, 11, 10, 20, 0).getTime())
    await start($)
    await clock.advance(3_100)
    const away = await $.command.run({ command: 'presence', args: 'status' })
    expect(away.text).toContain('marked away until about')

    // Marking back in the evening holds: that boundary has been applied.
    await $.command.run({ command: 'back', args: '' })
    await clock.advance(9_000)
    expect((await $.command.run({ command: 'presence', args: 'status' })).text).toContain('marked at this device')
  },
)

test(
  'settings turn the terminal line and notifications off',
  { options: { terminal_line: false, notifications: false } },
  async ($, on) => {
    const { world } = engine(on, 'terminal')
    await start($, 'terminal')
    await $.command.run({ command: 'afk', args: '20m' })
    const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect(await band.find({ key: 'band-back' })).toBeUndefined()
    await band.unmount()
    await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command: 'ls' } })
    expect(world.notes).toEqual([])
  },
)

test('/afk alone is 48 hours; ten minutes past the return time with no /back, chats stop and idle', async ($, on) => {
  const { clock, world } = engine(on)
  await start($)
  await $.command.run({ command: 'afk', args: '' })
  expect((await $.command.run({ command: 'presence', args: 'status' })).text).toContain('48 hr left')

  await $.command.run({ command: 'afk', args: '1m' })
  await $.turn.start({ turnId: 'turn-9', text: 'Keep going.' } as never)
  await clock.advance(5 * MINUTE)
  expect((await $.tool.check({ tool: 'Read', input: { file_path: 'a.ts' } } as never)).decision).toBe('allow')
  await clock.advance(6 * MINUTE + 3_000)
  expect(world.aborted).toContain('turn-9')
  expect(world.notes.some(note => note.includes('waits idle until /back'))).toBe(true)
  const stopped = await $.tool.check({ tool: 'Read', input: { file_path: 'b.ts' } } as never)
  expect(JSON.stringify(stopped)).toContain('waits idle until they run /back')
})

test('a sync folder carries the status to other computers', { options: { sync_folder: 'D:/OneDrive/Sync/' } }, async ($, on) => {
  const { world } = engine(on)
  await start($)
  await $.command.run({ command: 'afk', args: '30m' })
  const synced = [...world.files.keys()].find(path => /OneDrive[\\/]Sync[\\/]claude-presence\.json$/.test(path))
  expect(synced).toBeDefined()
  expect(world.files.get(synced ?? '')?.text).toContain('"away"')
  expect((await $.command.run({ command: 'presence', args: 'debug' })).text).toContain('sync folder D:/OneDrive/Sync')
})

test('on a Mac or Linux, the shared file sits in ~/.claude under HOME', async ($, on) => {
  const { world } = engine(on, 'terminal', T0, { HOME: '/Users/tester' })
  await start($, 'terminal')
  await $.command.run({ command: 'afk', args: '30m' })
  const board = [...world.files.keys()].find(path => /Users[\\/]tester[\\/]\.claude[\\/]presence[\\/]shared\.json$/.test(path))
  expect(board).toBeDefined()
  expect((await $.command.run({ command: 'presence', args: 'feedback' })).text).toContain('github.com/AlecPezo/presence/issues')
})


test('the away and back commands can be renamed', { options: { away_command: '/brb', back_command: 'here' } }, async ($, on) => {
  engine(on)
  await start($)
  expect((await $.command.run({ command: 'brb', args: '20m' })).text).toContain('marked away until about')
  expect((await $.command.run({ command: 'here', args: '' })).text).toContain('Welcome back')
})

test('the away command answers to both /afk and /away by default', async ($, on) => {
  engine(on)
  await start($)
  expect((await $.command.run({ command: 'away', args: '20m' })).text).toContain('marked away until about')
  await $.command.run({ command: 'back', args: '' })
  expect((await $.command.run({ command: 'afk', args: '' })).text).toContain('marked away until about')
})

test('away and back are logged locally with the time and where', async ($, on) => {
  const { world } = engine(on, 'terminal')
  await start($, 'terminal')
  await $.command.run({ command: 'afk', args: '30m' })
  await $.command.run({ command: 'back', args: '' })
  const log = [...world.files.entries()].find(([path]) => /presence[\\/]log\.txt$/.test(path))?.[1].text ?? ''
  expect(log).toMatch(/^2026-12-10 \d\d:\d\d:\d\d {2}away until .+ \(by command, terminal, chat in demo\)$/m)
  expect(log).toMatch(/ {2}back {2}\(by command, terminal, chat in demo\)$/m)
  expect((await $.command.run({ command: 'presence', args: 'log' })).text).toContain('away until')
})

test('an update keeps the saved status, profiles and project defaults', async ($, on) => {
  const { world } = engine(on)
  // A file written by an early version: no project defaults, no hours mark, custom profiles.
  world.files.set(BOARD, {
    version: 1,
    text: JSON.stringify({
      presence: { status: 'away', since: T0, until: T0 + 60 * MINUTE, rev: 7, by: 'panel' },
      held: {},
      profiles: { Default: 'My own default.', Night: 'Run the nightly checks.' },
    }),
  })
  await start($)
  expect((await $.command.run({ command: 'presence', args: 'status' })).text).toContain('marked away until about')
  const profiles = await $.command.run({ command: 'presence', args: 'response' })
  expect(profiles.text).toContain('My own default.')
  expect(profiles.text).toContain('Night')
})

test('a chat can go back to Default even when its project has another default', async ($, on) => {
  engine(on)
  await start($)
  await $.command.run({ command: 'presence', args: 'response project Plan only' })
  expect((await $.command.run({ command: 'presence', args: 'response' })).text).toContain('"Plan only" (this project\'s default)')
  await $.command.run({ command: 'presence', args: 'response use Pause' })
  const back = await $.command.run({ command: 'presence', args: 'response use Default' })
  expect(back.text).toContain('This chat\'s away response is "Default":')
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await pane.find({ key: 'profile-use-Default' })).toBeUndefined()
  expect(await pane.find({ key: 'profile-use-Plan only' })).toBeDefined()
  await pane.unmount()
})
