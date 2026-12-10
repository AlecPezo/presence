export type PresenceStatus = 'here' | 'away'

/**
 * Whether the person is at this machine. One value for every session on the
 * machine: it lives in `$.store` under `presence`, and each session mirrors it
 * into its own `$.state` to draw from.
 */
export type Presence = {
  status: PresenceStatus
  /** When this status began, in ms since the epoch. */
  since: number
  /** When an away is expected to end, in ms since the epoch; null for no timer, and while here. */
  until: number | null
  /** Bumped on every change, so a session can tell a change from a re-read. */
  rev: number
  /** What made the change: `panel`, `command`, `timer`, `prompt`, `picker`. */
  by: string
}

export type HeldKind = 'permission' | 'question' | 'plan'

/** A request Claude made in this session while the person was away, held instead of shown. */
export type HeldRequest = {
  id: string
  kind: HeldKind
  tool: string
  summary: string
  at: number
}

/** What Claude was last told in this session about the person's presence. */
export type Told = {
  status: PresenceStatus
  until: number | null
}

/** Another running session on this machine that is holding requests. */
export type Elsewhere = {
  sessionId: string
  project: string
  count: number
}

/** What a session publishes to `$.store` under `held:<sessionId>`. */
export type HeldRecord = {
  project: string
  count: number
  at: number
}

declare module 'claude-code' {
  interface PluginState {
    presence: {
      presence: Shaped<Presence>
      now: number
      held: Shaped<HeldRequest[]>
      elsewhere: Shaped<Elsewhere[]>
      told: Shaped<Told>
      isExpanded: boolean
      isBusy: boolean
      isTerminal: boolean
      /** When the person last closed the panel by hand, ms since the epoch; 0 for never. */
      closedAt: number
    }
  }
}
