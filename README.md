# Presence

A Claude Code plugin. Mark yourself away and Claude keeps working: anything that needs you (permission prompts, questions, plan approval) is held until you're back, never approved for you. One status covers every running chat on your computer.

Works in the desktop app, any terminal, VS Code, and on your phone through Remote Control.

## Install

```
claude plugin install presence --marketplace AlecPezo/presence
```

Or in a Claude Code session: `/plugin install presence --marketplace AlecPezo/presence`. Start a new chat afterwards.

## Commands

| Command | What it does |
|---|---|
| `/afk 2h 30m` | Away for that long. `h`/`hours` and `m`/`minutes`, up to 48 hours. Loose wording works: `/afk away from 2hours 30m`. |
| `/afk` | Away for 48 hours. Run it again to come back. |
| `/back` | You're back. Each chat lists what waited for you. |
| `/presence` | Opens the Presence panel (a quick picker in a terminal or on a phone). |
| `/presence status` | Your status and anything held. |
| `/presence shortcut` | Puts `/afk` on **ctrl+x a** in a terminal. |

## Where you see it

- **Above the message box:** your status with a live countdown, **I'm back**, and the away response in use. Click a title for its options.
- **Side panel:** every control, plus the **Away responses** tab. It opens only when you click **Open panel** or run `/presence`.
- **Terminal:** one line above the prompt with your status, the `/afk 2h 30m` template and the response profiles.

## While you're away

- Prompts and questions are held with a note saying you're away; Claude carries on with everything else.
- A prompt left unanswered for 10 minutes marks you away automatically.
- Claude can queue questions for you with its `queue_for_user` tool.
- You get a notification when a request is held and when a chat finishes.
- Only you mark yourself back. When your time runs out you stay away, and 10 minutes later each chat stops and waits idle.

## Away responses

Choose what Claude does while you're away. Profiles: **Default**, **Pause**, **Plan only**, **Push on**, or your own. Pick one per chat, set one as a project's default, or write a response for a single chat, in the panel's **Away responses** tab or with `/presence response`.

## Settings

In `/config`:

| Setting | Default |
|---|---|
| Auto-away after (minutes) | 10 (0 = off) |
| Working hours, e.g. `Mon-Fri 9:00-18:00` | off |
| Notifications | on |
| Notify when a chat finishes while I'm away | on |
| Away budget (actions before a chat stops) | 0 (no limit) |
| Terminal status line | on |

## Uninstall

```
claude plugin uninstall presence
```
