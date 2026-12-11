# Presence

Tell Claude whether you're at your device. While you're away, anything that needs you (permission prompts, questions, plan approval) is held instead of left waiting, and Claude carries on with the rest. One status covers every running chat on this machine.

## Using it

- **Label above the message box** (desktop app, phone and VS Code): two titles, **Presence** (your status, the countdown and anything held) and **Away response** (what Claude does while you're away), with **I'm back** or **Continue** and **Open panel** / **Close panel** at the right. Click a title and its options open beneath it, one at a time, in lined-up rows with no frame: Presence has 15 min, 30 min, 1 hr, 2 hr or 48 hr (or, while you're away, your return time and **+15 min**) and what's waiting; Away response has the profiles and **Edit away responses…**. In the desktop app the countdown ticks every second; a phone and VS Code show minutes.
- **Side panel:** a **Presence** tab with every control laid out, and an **Away responses** tab with the settings and what they mean. It opens only when you ask: **Open panel** in the label, `/presence` (or `/presence open`), or **Edit away responses…**. Nothing opens it when a chat starts. While Presence is on screen, the same button reads **Close panel** and closes the Presence pane only, so it leaves the side panel; the app's other panes are untouched. If Presence is behind another tab or the side panel is put away, the button reads **Open panel** and brings it back. `/presence debug` reports what's drawn where, and your settings.
- **Terminal** (any terminal: Windows Terminal, PowerShell, macOS Terminal, iTerm2, Linux terminals, VS Code's or JetBrains' terminal, tmux, over SSH): `/afk 2h 30m` to step away (`h` or `hours`, `m` or `minutes`, loose wording such as `/afk away from 2hours 30m` works; up to 48 hours; `/afk` alone for 48 hours, and again to come back), `/back` when you return, `/presence` for a quick picker and `/presence status`. These commands work the same in the desktop app. Run `/presence shortcut` once to put `/afk` on **ctrl+x a** (it adds the key to Claude Code's keybindings.json; the desktop app keeps its own shortcuts). One line above the prompt always shows your status: **Step away**, the `/afk 2h 30m` template and the away response profiles (pick one) while you're here; while you're away, a countdown that ticks every second with **I'm back** and **+15 min**; **Continue** and **Clear** when requests wait. Click them, or press ctrl+x tab and then a, b, e, c or x. The **Terminal status line** setting hides it. `/presence open` opens the full panel (keys: 1-4 step away, n 48 hr, b back, e +15 min, c continue, x clear; Escape closes it), and `/presence settings` opens its Away responses tab.
- **Your phone:** open a chat through Remote Control in the Claude app and the same row is there. `/back`, `/afk 20m` and `/presence` (a picker) work from the phone too. Remote Control has to be on for the chat: Settings → Code → Connect new sessions to Remote Control, or the chat's own Remote Control switch.

## While you're away

- A permission prompt or question is answered for you with a note: you're away, and when you're expected back. Claude keeps working on what doesn't need you and collects the rest. Nothing is ever approved for you.
- A prompt already on screen when you step away is held too, and Claude carries on.
- **Auto-away:** if a permission prompt or question goes unanswered for 10 minutes, you're marked away, that prompt is held, and Claude carries on with your away response.
- The same request held more than once shows once, with a count (for example `npm test ×3`).
- Held requests show under the label's Presence title and in the panel, and other chats' panels count them. You get one notification per chat, and one when a chat finishes its work while you're away (with the first line of its answer).
- Claude can also queue items for you itself (a question, decision, approval or review) with its `queue_for_user` tool, instead of stopping to wait.
- When you come back (**I'm back**, `/back`, or `/afk` again), every chat is told. Only you say when you're back: the timer, typing a message, or the start of working hours never do. Each idle chat with something waiting presents it at once as one short list you can answer; a running chat folds it into its work. If you just type a message, what's waiting rides along with it.
- When the timer runs out you stay away: the label shows the time as passed, and you get one notification. Ten minutes later, with still no `/back`, each chat stops what it is doing and waits idle until you return.
- In auto mode the classifier still approves what it can: only what would reach you is held.

## Away responses

What Claude does while you're away is up to you. Pick a profile for the current chat from **Away response** in the row above the message box. The full settings, with descriptions, are in the Presence side panel's **Away responses** tab (**Edit away responses…** in the row, or `/presence settings`):

- **Default** applies to every chat unless you choose otherwise. Edit its text to change the default everywhere.
- **Profiles** (Default, Pause, Plan only, Push on, and any you add) are shared by all chats. Pick one for the current chat only.
- **Project default:** **Default for <project>** next to a profile makes every chat in that folder use it, unless a chat picks another. Press it again to clear it.
- **This chat only:** type a response that applies to this chat alone, over any profile. Clear it to go back.
- Add or replace a profile by typing `Name: what Claude should do` in the profile field. Each non-Default profile has a Delete button.

From the terminal or a phone: `/presence response` shows it; `/presence response use Pause`, `/presence response project Plan only`, `/presence response project clear`, `/presence response chat <text>`, `/presence response clear`, `/presence response edit <profile>: <text>`, `/presence response delete <profile>`.

Status is per machine: every running chat on this computer shares it (kept in `~/.claude/presence/shared.json`), and idle chats are left alone until they run again.

## Settings

Change these in `/config` (or with `claude plugin configure presence`). They apply to chats started afterwards.

| Setting | Default | What it does |
|---|---|---|
| Auto-away after (minutes) | 10 | A permission prompt or question unanswered this long marks you away. 0 turns it off. |
| Working hours | empty | Away outside these hours, for example `Mon-Fri 9:00-18:00` or `9am-5:30pm`. At the end of the day you're marked away, with the next start as your expected return; you still come back with `/back`. |
| Notifications | on | Held requests, chats waiting on you, the away time ending. |
| Notify when a chat finishes while I'm away | on | One notification with the first line of the answer. |
| Away budget (actions) | 0 (no limit) | After this many actions (tool calls) while you're away, Claude stops, queues what's left and sums up. |
| Terminal status line | on | The one line above the prompt in a terminal. |

## Light by design

- Nothing is added to a chat's start: the commands and the queue tool are registered once the chat is up.
- In the background each chat does one thing: every 3 seconds it checks whether the shared file changed, and reads it only when it did. The plugin redraws the countdown once a minute; the desktop app and the terminal tick its seconds themselves, without calling the plugin.
- No side panel opens unless you ask for it, and the terminal shows one line.

## Installing

From its GitHub repository, at the prompt of a Claude Code terminal session:

```
/plugin install presence --marketplace <owner>/<repo>
```

or from a shell: `claude plugin install presence --marketplace <owner>/<repo>`. In the desktop app: click + next to the prompt box, then Plugins, Add marketplace with `<owner>/<repo>`, then Add plugin.

From the `presence.plugin` file instead:

1. `presence.plugin` is a zip file. On Windows, rename it to `presence.zip` first (Windows only unzips `.zip`), then extract it into a folder you keep, for example `Documents\presence`.
2. In a terminal, run:

```
claude plugin install presence --marketplace "C:\path\to\that\folder"
```

Start a new chat afterwards. To remove it: `claude plugin uninstall presence`.
