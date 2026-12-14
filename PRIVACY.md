# Privacy

Presence collects no data and sends nothing anywhere.

- **What it stores:** your status (here or away, and until when), a count of held requests per running chat, and your away response profiles. It's all in one file on your own computer, `~/.claude/presence/shared.json`, so your chats can share it.
- **Across computers (optional):** if you set **Sync across computers**, that file is kept in the folder you chose, and your own cloud drive (OneDrive, Dropbox, iCloud Drive, Google Drive) copies it between your computers. Presence never uploads it itself.
- **Log:** a short log of when you were marked away or back, the time, and where (which app and project), in `~/.claude/presence/log.txt` on this computer only, last 1000 lines.
- **Per chat:** the profile or response you picked for a chat is kept with that chat in Claude Code.
- **What leaves your computer:** nothing from Presence itself. Like any Claude Code plugin, it adds short notes to your conversation (for example "the user is away"), and Claude Code sends your conversation to Anthropic as usual under Anthropic's own privacy policy.
- **No analytics, tracking or accounts.**
- **Removing it:** `claude plugin uninstall presence`, then delete `~/.claude/presence/` to remove the stored file.

Questions: open an issue at https://github.com/AlecPezo/presence/issues.
