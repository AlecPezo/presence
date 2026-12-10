export type PresenceStatus = 'here' | 'away'

/**
 * Whether the person is at this machine. One value for every chat on the
 * machine: it lives in the shared board file, and each chat mirrors it into
 * its own `$.state` to draw from.
 */
export type Presence = {
  status: PresenceStatus
  /** When this status began, in ms since the epoch. */
  since: number
  /** When an away is expected to end, in ms since the epoch; null for no timer, and while here. */
  until: number | null
  /** Bumped on every change, so a chat can tell a change from a re-read. */
  rev: number
  /** What made the change: `panel`, `command`, `timer`, `prompt`, `picker`. */
  by: string
}

/**
 * `permission`, `question`, `plan`: a call held for the person. `queued`: an
 * item the model itself queued for them with its queue tool.
 */
export type HeldKind = 'permission' | 'question' | 'plan' | 'queued'

/** Something in this chat waiting for the person: a held call, or an item the model queued. */
export type HeldRequest = {
  id: string
  kind: HeldKind
  tool: string
  summary: string
  at: number
}

/** What Claude was last told in this chat about the person's presence, and how to act on it. */
export type Told = {
  status: PresenceStatus
  until: number | null
  /** The away response it was told to follow (its text), so a change is told too. */
  response: string
}

/** Another running chat on this machine that is holding requests. */
export type Elsewhere = {
  sessionId: string
  project: string
  count: number
}

/** What a chat publishes to the shared board about what it holds. */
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
      isBusy: boolean
      isTerminal: boolean
      /** When the person last closed the panel by hand, ms since the epoch; 0 for never. */
      closedAt: number
      /** Whether the side panel is open and placed, as the plugin last saw it. */
      isPanelOpen: boolean
      /** The response profiles, as the shared board last had them, by name. */
      profiles: Shaped<Record<string, string>>
      /** The profile this chat follows; empty for the default one. */
      chatProfile: string
      /** A response for this chat alone, over any profile; empty for none. */
      chatResponse: string
      /** Which section of the label is open: 'presence', 'responses', or '' for neither. */
      bandOpen: string
      /** The side panel's open tab: 'presence' or 'responses'. */
      paneTab: string
    }
  }
}
