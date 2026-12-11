import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { parseDuration } from './hooks/core'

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
}

const BOARD = 'C:\\Users\\tester\\.claude\\presence\\shared.json'

/** Nothing sits beneath the plugin in a test: these hooks stand for the engine. */
type Surface = (typeof SURFACES)[number]

const engine = (on: On, surface: Surface = 'desktop') => {
  const world: World = { submitted: [], contexts: [], reads: 0, opened: [], isOpen: false, isShown: true, files: new Map() }
  const clock = mock.clock(on, { now: T0 })
  mock.env(on, { USERPROFILE: 'C:/Users/tester' })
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
  on('ui.notify', () => ({ value: { isSent: true, channel: 'terminal_bell' } }))
  // The permission dialog's own answer when no hook decides: none.
  on('classic.PermissionRequest', () => ({}))
  on('session.state', (_, e) => ({ status: e.status }))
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

  const away = await $.command.run({ command: 'away', args: '30m' })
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
  await $.command.run({ command: 'away', args: '' })

  const status = await $.command.run({ command: 'presence', args: 'status' })
  expect(status.text).toContain('with no timer')

  const asked = await $.classic.PermissionRequest({ tool_name: 'ExitPlanMode', tool_input: {} })
  expect(JSON.stringify(asked.decision)).toContain('plan was not shown')
})

test('the timer running out marks the person back', async ($, on) => {
  const { clock } = engine(on)
  await start($)
  await $.command.run({ command: 'away', args: '1m' })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /left/ }))?.text).toContain('Away')
  await clock.advance(MINUTE + 2_000)
  expect(await ui.find({ type: 'Text', text: /At this device/ })).toBeDefined()
  await ui.unmount()

  const asked = await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command: 'ls' } })
  expect(asked.decision).toBeUndefined()
})

test('the panel steps away from its own buttons', async ($, on) => {
  engine(on)
  await start($)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Step away for/ })).toBeDefined()
  await ui.press({ key: 'away-15' })
  expect((await ui.find({ type: 'Text', text: /left/ }))?.text).toContain('15 min left')
  await ui.press({ key: 'extend' })
  expect((await ui.find({ type: 'Text', text: /left/ }))?.text).toContain('30 min left')
  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Text', text: /At this device/ })).toBeDefined()
  await ui.unmount()
})

test('the panel draws on every surface, here and away, docked and as a widget', async ($, on) => {
  engine(on)
  await start($)

  for (const status of ['here', 'away'] as const) {
    if (status === 'away') {
      await $.command.run({ command: 'away', args: '45m' })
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
    const glance = await widget.find({ type: 'Text', text: status === 'here' ? /At this device/ : /Away/ })
    expect(glance).toBeDefined()
    await widget.unmount()
  }
})

test('in a terminal: commands, a one-line label while away, and the panel on request', async ($, on) => {
  const { world } = engine(on, 'terminal')
  await start($, 'terminal')
  expect(world.opened).toEqual([])

  // Here with nothing waiting, the terminal keeps its band to itself.
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await band.find({ key: 'band-back' })).toBeUndefined()

  await $.command.run({ command: 'presence', args: 'away 20m' })
  expect(await band.find({ type: 'Text', text: /Presence: Away · 20 min left/ })).toBeDefined()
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
  await $.command.run({ command: 'away', args: '30m' })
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
  await $.command.run({ command: 'away', args: '30m' })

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
  await $.command.run({ command: 'away', args: '20m' })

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

test('the label shows on desktop, a phone and VS Code, and stays out of a terminal while here', async ($, on) => {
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
  await $.command.run({ command: 'away', args: '30m' })
  world.files.set(BOARD, { text: '{"presence": {"sta', version: 1000 })
  await clock.advance(3_000)

  const status = await $.command.run({ command: 'presence', args: 'status' })
  expect(status.text).toContain('marked away')
})

test('the model can queue items while away, and they come back when the person returns', async ($, on) => {
  const { clock, world } = engine(on)
  await start($)
  await $.command.run({ command: 'away', args: '30m' })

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
  await $.command.run({ command: 'away', args: '30m' })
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
    expect(await band.find({ type: 'Text', text: /Keep going with everything/ })).toBeUndefined()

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

test('the side panel has an Away responses tab with the settings and descriptions', async ($, on) => {
  const { world } = engine(on)
  await start($)
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await pane.find({ key: 'tab-presence' })).toBeDefined()
  await pane.press({ key: 'tab-responses' })
  expect(await pane.find({ type: 'Text', text: /How Claude acts while you're away/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /Keep going with everything/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /In use in this chat: Default/ })).toBeDefined()

  await pane.press({ key: 'profile-use-Pause' })
  expect(await pane.find({ type: 'Text', text: /In use in this chat: Pause/ })).toBeDefined()

  await pane.input({ key: 'chat-response', text: 'Write docs only.' })
  expect(await pane.find({ type: 'Text', text: /In use in this chat: This chat/ })).toBeDefined()

  await pane.input({ key: 'edit-profile', text: 'Night: Run the long test suite.' })
  expect(world.files.get(BOARD)?.text ?? '').toContain('Run the long test suite.')
  expect(await pane.find({ key: 'profile-delete-Night' })).toBeDefined()
  await pane.press({ key: 'profile-delete-Night' })
  expect(await pane.find({ key: 'profile-delete-Night' })).toBeUndefined()

  await pane.press({ key: 'tab-presence' })
  expect(await pane.find({ type: 'Text', text: /At this device/ })).toBeDefined()
  await pane.unmount()

  const opened = await $.command.run({ command: 'presence', args: 'settings' })
  expect(opened.text).toContain('Away responses tab')
})

test('the label draws its fullest state on every app: away, a timer, several held', async ($, on) => {
  engine(on)
  await start($)
  await $.command.run({ command: 'away', args: '45m' })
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