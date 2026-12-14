// Presence for Claude Code. Copyright (c) 2026 AlecPezo. MIT License: see LICENSE.
/**
 * The away countdown, drawn by the app itself and ticking every second there
 * (the desktop app and the terminal draw it; a phone and VS Code show minutes).
 * Nothing calls back to the plugin as it ticks: the plugin redraws once a
 * minute at most, and this region redraws alone in between.
 *
 * It counts from the plugin's clock (`now`, when it was drawn) by the wall
 * clock, so a hidden window or a slow frame never leaves it behind; while the
 * window is out of focus it does not redraw at all.
 */
import type { ClientModule } from 'claude-code'

type CountdownProps = {
  /** When the away ends, ms since the epoch. */
  until: number
  /** The plugin's clock when it drew this. */
  now: number
  /** Text before and after the time, such as ` · ` and ` left`. */
  prefix: string
  suffix: string
  bold: boolean
  /** Shown once the time has run out: the person is still away. */
  ended: string
}

type CountdownState = { base: number; at: number; ticks: number }

const pad = (value: number): string => String(value).padStart(2, '0')

/** `29:59`, or `1:05:09` past an hour. */
const clock = (ms: number): string => {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60

  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`
}

const Countdown: ClientModule<CountdownProps, CountdownState> = (props, surface) => {
  const { Text } = surface.elements
  let state = surface.state
  if (state === undefined) {
    surface.every(1000, () => {
      const current = surface.state
      if (current !== undefined && surface.isWindowFocused) {
        surface.setState({ ...current, ticks: current.ticks + 1 })
      }
    })
  }
  if (state === undefined || state.base !== props.now) {
    state = { base: props.now, at: Date.now(), ticks: 0 }
    surface.setState(state)
  }
  // The wall clock where it moves; the frame count where it does not (a test).
  const passed = Math.max(state.ticks * 1000, Date.now() - state.at)
  const left = props.until - state.base - passed
  const text = left <= 0 ? props.ended : `${props.prefix}${clock(left)}${props.suffix}`

  return props.bold ? Text({ weight: 'semibold', children: text }) : Text({ children: text })
}

export default Countdown
