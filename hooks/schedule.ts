// Presence for Claude Code. Copyright (c) 2026 AlecPezo. MIT License: see LICENSE.
/**
 * Working hours, as the person types them in /config: `Mon-Fri 9:00-18:00`,
 * `9-17` (Monday to Friday), `Mon,Wed,Fri 8:30-16:30`, `9am-5:30pm`, or a
 * night shift such as `Sun-Thu 22:00-06:00`. Outside them the person is away.
 *
 * Only the boundaries act (the end of a working period, and its start), so
 * someone who marks themselves back in the evening stays back until the next
 * one. Pure date arithmetic in the local time zone; nothing here touches I/O.
 */

export type Hours = {
  /** Working days, Sunday first, as `Date.getDay()` numbers them. */
  days: readonly boolean[]
  /** Minutes after midnight. An end at or before the start runs past midnight. */
  start: number
  end: number
}

export type Boundary = { at: number; kind: 'start' | 'end' }

const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

const dayIndex = (word: string): number => DAY_NAMES.indexOf(word.slice(0, 3))

const parseDays = (text: string): boolean[] | undefined => {
  const days = [false, false, false, false, false, false, false]
  for (const part of text.split(',')) {
    const [from = '', to] = part.split('-').map(word => word.trim())
    const first = dayIndex(from)
    const last = to === undefined ? first : dayIndex(to)
    if (first < 0 || last < 0) {
      return undefined
    }
    for (let day = first; ; day = (day + 1) % 7) {
      days[day] = true
      if (day === last) {
        break
      }
    }
  }

  return days
}

const toMinutes = (hour: string, minute: string | undefined, half: string | undefined): number | undefined => {
  let h = Number(hour)
  const m = minute === undefined ? 0 : Number(minute)
  if (half !== undefined) {
    if (h < 1 || h > 12) {
      return undefined
    }
    h = (h % 12) + (half === 'pm' ? 12 : 0)
  }
  if (h > 24 || m > 59 || (h === 24 && m > 0)) {
    return undefined
  }

  return (h % 24) * 60 + m
}

const HOURS =
  /^(?:([a-z]+(?:\s*[-,]\s*[a-z]+)*)\s+)?(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\s*(?:-|–|to)\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/

/** Working hours from what the person typed; undefined for empty or unreadable text. */
export const parseHours = (text: string): Hours | undefined => {
  const typed = text.trim().toLowerCase()
  const match = HOURS.exec(typed)
  if (typed === '' || match === null) {
    return undefined
  }
  const days = parseDays(match[1] ?? 'mon-fri')
  const start = toMinutes(match[2] ?? '', match[3], match[4])
  const end = toMinutes(match[5] ?? '', match[6], match[7])
  if (days === undefined || start === undefined || end === undefined || start === end) {
    return undefined
  }

  return { days, start, end }
}

/** The time `minutes` after midnight of the day `offset` days from `now`'s, in local time. */
const dayAt = (now: number, offset: number, minutes: number): number => {
  const date = new Date(now)

  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset, 0, minutes).getTime()
}

/** The working periods that begin within `from` to `to` days of `now`'s day, in order. */
const periods = (hours: Hours, now: number, from: number, to: number): { start: number; end: number }[] => {
  const found: { start: number; end: number }[] = []
  for (let offset = from; offset <= to; offset += 1) {
    const day = new Date(dayAt(now, offset, 0)).getDay()
    if (hours.days[day] === true) {
      found.push({
        start: dayAt(now, offset, hours.start),
        end: dayAt(now, hours.end <= hours.start ? offset + 1 : offset, hours.end),
      })
    }
  }

  return found
}

/** The latest start or end of working time at or before `now`, within the last week. */
export const lastBoundary = (hours: Hours, now: number): Boundary | undefined => {
  let latest: Boundary | undefined
  for (const period of periods(hours, now, -8, 0)) {
    for (const boundary of [
      { at: period.start, kind: 'start' as const },
      { at: period.end, kind: 'end' as const },
    ]) {
      if (boundary.at <= now && (latest === undefined || boundary.at > latest.at)) {
        latest = boundary
      }
    }
  }

  return latest
}

/** When working time next begins after `now`; undefined if no day is a working day. */
export const nextStart = (hours: Hours, now: number): number | undefined =>
  periods(hours, now, 0, 8).find(period => period.start > now)?.start
