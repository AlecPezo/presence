# Presence

Tell Claude whether you're at your device. While you're away, anything that needs you (permission prompts, questions, plan approval) is held instead of left waiting, and Claude carries on with the rest. One status covers every running chat on this machine.

## Using it

- **Desktop app, phone and VS Code:** one Presence row above the message box shows your status, the countdown and anything held. Click it for the dropdown: step away for 15 min, 30 min, 1 hr, 2 hr or No timer; **+15 min**; **I'm back**; **Continue**. Where an app doesn't draw that row, a side panel opens instead, and `/presence open` shows the side panel any time. `/presence debug` reports what's drawn where.
- **Terminal:** no row or panel. Use `/away 30m` (or `1h`, `1h30m`, or nothing for no timer), `/back`, `/presence` for a picker, and `/presence status`. While you're away, the line under the prompt says so.
- **Your phone:** open a chat through Remote Control in the Claude app and the same row is there. `/back`, `/away 20m` and `/presence` (a picker) work from the phone too. Remote Control has to be on for the chat: Settings → Code → Connect new sessions to Remote Control, or the chat's own Remote Control switch.

## While you're away

- A permission prompt or question is answered for you with a note: you're away, and when you're expected back. Claude keeps working on what doesn't need you and collects the rest. Nothing is ever approved for you.
- Held requests show in the row's dropdown, and other chats' panels count them. You get one notification per chat.
- When you come back (**I'm back**, `/back`, or typing a prompt 3+ minutes after stepping away), every running chat is told. The chat where you said so asks again for what it held; other chats that held something notify you and show **Continue**.
- When the timer runs out you're presumed back, and chats that held requests notify you.
- In auto mode the classifier still approves what it can: only what would reach you is held.

Status is per machine: every running chat on this computer shares it (kept in `~/.claude/presence/shared.json`), and idle chats are left alone until they run again.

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
