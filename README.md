# Presence

Tell Claude whether you're at your device. While you're away, anything that needs you (permission prompts, questions, plan approval) is held instead of left waiting, and Claude carries on with the rest. One status covers every running chat on this machine.

## Using it

- **Label above the message box** (desktop app, phone and VS Code): two titles, **Presence** (your status, the countdown and anything held) and **Away response** (what Claude does while you're away), with **I'm back** or **Continue** and **Open panel** / **Close panel** at the right. Click a title and its options open beneath it, one at a time, in lined-up rows with no frame: Presence has 15 min, 30 min, 1 hr, 2 hr or No timer (or, while you're away, your return time and **+15 min**) and what's waiting; Away response has the profiles and **Edit away responses…**.
- **Side panel:** a **Presence** tab with every control laid out, and an **Away responses** tab with the settings and what they mean. It opens only when you ask: **Open panel** in the label, `/presence` (or `/presence open`), or **Edit away responses…**. Nothing opens it when a chat starts. While Presence is on screen, the same button reads **Close panel** and closes the Presence pane only, so it leaves the side panel; the app's other panes are untouched. If Presence is behind another tab or the side panel is put away, the button reads **Open panel** and brings it back. `/presence debug` reports what's drawn where.
- **Terminal** (any terminal: Windows Terminal, PowerShell, macOS Terminal, iTerm2, Linux terminals, VS Code's or JetBrains' terminal, tmux, over SSH): `/away 30m` (or `1h`, `1h30m`, or nothing for no timer), `/back`, `/presence` for a quick picker, and `/presence status`. While you're away, or while requests wait, one line above the prompt says so, with **I'm back** and **+15 min** (or **Continue** and **Clear**). Click them, or press ctrl+x tab and then b, e, c or x. The rest of the time the terminal shows nothing extra. `/presence open` opens the full panel (keys: 1-4 step away, n no timer, b back, e +15 min, c continue, x clear; Escape closes it), and `/presence settings` opens its Away responses tab.
- **Your phone:** open a chat through Remote Control in the Claude app and the same row is there. `/back`, `/away 20m` and `/presence` (a picker) work from the phone too. Remote Control has to be on for the chat: Settings → Code → Connect new sessions to Remote Control, or the chat's own Remote Control switch.

## While you're away

- A permission prompt or question is answered for you with a note: you're away, and when you're expected back. Claude keeps working on what doesn't need you and collects the rest. Nothing is ever approved for you.
- Held requests show under the label's Presence title and in the panel, and other chats' panels count them. You get one notification per chat.
- Claude can also queue items for you itself (a question, decision, approval or review) with its `queue_for_user` tool, instead of stopping to wait.
- When you come back (**I'm back**, `/back`, or typing a prompt 3+ minutes after stepping away), every chat is told. Each idle chat with something waiting presents it at once as one short list you can answer; a running chat folds it into its work. If you just type a message, what's waiting rides along with it.
- When the timer runs out you're presumed back, and chats with something waiting notify you.
- In auto mode the classifier still approves what it can: only what would reach you is held.

## Away responses

What Claude does while you're away is up to you. Pick a profile for the current chat from **Away response** in the row above the message box. The full settings, with descriptions, are in the Presence side panel's **Away responses** tab (**Edit away responses…** in the row, or `/presence settings`):

- **Default** applies to every chat unless you choose otherwise. Edit its text to change the default everywhere.
- **Profiles** (Default, Pause, Plan only, Push on, and any you add) are shared by all chats. Pick one for the current chat only.
- **This chat only:** type a response that applies to this chat alone, over any profile. Clear it to go back.
- Add or replace a profile by typing `Name: what Claude should do` in the profile field. Each non-Default profile has a Delete button.

From the terminal or a phone: `/presence response` shows it; `/presence response use Pause`, `/presence response chat <text>`, `/presence response clear`, `/presence response edit <profile>: <text>`, `/presence response delete <profile>`.

Status is per machine: every running chat on this computer shares it (kept in `~/.claude/presence/shared.json`), and idle chats are left alone until they run again.

## Light by design

- Nothing is added to a chat's start: the commands and the queue tool are registered once the chat is up.
- In the background each chat does one thing: every 3 seconds it checks whether the shared file changed, and reads it only when it did. The countdown redraws once a minute.
- No side panel opens unless you ask for it, and the terminal shows a line only while you're away or something is waiting.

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
