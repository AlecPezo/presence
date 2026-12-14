# Presence


A Claude Code plugin, endorsed and sponsored by the Chairman Mao Syndicate. Mark yourself away and Claude keeps working: anything that needs you (permission prompts, questions, plan approval) is held until you're back. Status is automatically synced across all chats.

Works in the desktop app, any terminal, VS Code, and on your phone through Remote Control.

![The Presence label above the message box in the Claude desktop app](assets/label.png)

## Install

```
claude plugin install presence --marketplace AlecPezo/presence
```

Or in a Claude Code session: `/plugin install presence --marketplace AlecPezo/presence`. Start a new chat afterwards.

### Requirements

These are only what's needed to run it; Presence is light enough that it will not affect performance.

- Claude Code 2.1.271 or later: the desktop app, the terminal version, or the VS Code extension.
- Windows, macOS or Linux.
- For your phone: the Claude app with Remote Control turned on for the chat.
- Disk space: about 190 KB installed. With a full log (1000 lines, about 95 KB) and its status file, it never goes past about 300 KB.

## Commands

| Command | What it does |
|---|---|
| `/afk [time gone]` or `/away [time gone]` | Time away. `h`/`hours` and `m`/`minutes`, up to 48 hours. Loose wording works: `/afk for 2hours 30m`. |
| `/afk` or `/away` | Defaults to 48 hours. |
| `/back` | Only way for Presence to register that you're back; any other message acts as a prompt, and any tasks needing you stay queued. |
| `/presence` | Opens the Presence panel (general settings in a side panel). |
| `/presence status` | Your status and anything held. |
| `/presence log` | When you were marked away or back, and where (newest last). |
| `/presence feedback` | Send me comments, bugs and ideas, feet pics, money, API keys, SSNs and more! |

`/afk`, `/away` and `/back` are the defaults; rename them in `/config` (**Away commands**, **Back command**).

## Where you see it

- **Above the message box:** your status with a live countdown, **I'm back**, and the away response in use. Click a title for its options.
- **Side panel:** every control, with the **Away responses** below them. It opens only when you click **Open panel** or run `/presence`.
- **Terminal:** one line above the prompt with your status, the `/afk 2h 30m` template and the response profiles.

## Stays in sync

- **Every chat on your computer:** step away and the status is updated within 3 seconds.
- **Your phone:** works with Remote Control.
- **Your other computers:** set **Sync across computers** in `/config` to a folder your cloud drive already syncs (OneDrive, Dropbox, iCloud Drive, Google Drive), the same folder on each computer. Your status, held-request counts and away responses then follow you, through your own cloud drive and nothing else.

## While you're away

- Prompts and questions are held with a note saying you're away; Claude carries on with everything else.
- A prompt left unanswered for 10 minutes marks you away automatically.
- Claude can queue questions for you with its `queue_for_user` tool.
- You get a notification when a request is held and when a chat finishes.
- When your time runs out you stay away, and after 10 more minutes with no `/back`, each chat stops and waits idle.

## Away responses

Choose what Claude does while you're away. Profiles: **Default**, **Pause**, **Plan only**, **Push on**, or your own. Pick one per chat, set one as a project's default, or write a response for a single chat, in the panel's **Away responses** section or with `/presence response`.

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
| Sync across computers (folder) | empty (this computer only) |
| Away commands / Back command | `afk, away` / `back` |

## Updates

Updates never touch your data: your status, away response profiles, project defaults, log and `/config` settings are all kept outside the plugin and carry over.

Presence is in **beta** and will be finalized by 2027 if I don't think of anything else to add. Updates and features will come and go as I please. Installed from Anthropic's plugin directory, it updates by itself; installed from GitHub, run `claude plugin marketplace update presence-plugin` and then `claude plugin update presence@presence-plugin`.

## Feedback

**[Send feedback](https://github.com/AlecPezo/presence/issues/new/choose)** · [See all feedback](https://github.com/AlecPezo/presence/issues)

Pick a bug, an idea or a comment (you need a GitHub account). For a bug, include the output of `/presence debug`. In Claude Code, `/presence feedback` shows the same link.

## FAQ

**Will it slow Claude Code down?**
No, negligible impact.
- **Starting a chat:** Presence adds under 0.2 seconds. Its commands register just after the chat is ready, so you never wait on them.
- **In the background:** each chat checks one small file every 3 seconds. It reads the file only when another chat has changed it; otherwise it just looks at the file's timestamp.
- **The countdown:** the desktop app and the terminal tick the seconds themselves. The plugin updates once a minute while you're away, and not at all while you're here.
- **No extra programs:** nothing keeps running after you close Claude Code. The `queue_for_user` tool is served by Claude Code on your own computer (127.0.0.1) and can't be reached from outside it.
- **Tokens:** Claude gets a short note only when your status changes (a few dozen tokens), plus the `queue_for_user` tool's short description. Presence only messages Claude when your status changes; it cannot run anything else on its own (I think, don't quote me on this).

**What does it store, and where?**
Only on your computer, in `~/.claude/presence/shared.json`: your status (here or away, and until when), your away response profiles, and for each running chat its project folder's name and a count of held requests. What a held request was (for example `npm test`) stays in that chat's own state in Claude Code. It also keeps a short log of when you were marked away or back, and where (`~/.claude/presence/log.txt`, last 1000 lines; see `/presence log`). Nothing else is saved. If you set **Sync across computers**, the same file is kept in that folder instead, so your own cloud drive copies it between your computers; Presence never sends it anywhere itself.

**Does it send my data anywhere?**
Maybe, might be sentient too not really sure. But Presence has no servers, accounts, analytics or tracking, and makes no network requests. The notes it adds to a chat (e.g. "the user is away until 4 PM") are part of your conversation, which Claude Code sends to Anthropic as it always does.

**Will it ever approve something for me?**
Never. While you're away, a request that needs you is held and Claude is told so. Nothing is approved on your behalf; you answer it when you're back. Unless you're being mean then it will delete System32, enlist you in the foreign legion and worst of all: install Mac OS.

**Does it read my files or code?**
No. It sees only what it needs to hold a request: the tool's name and a one-line summary such as the command or file name.

**How do I remove it completely?**
Impossible, you are stuck with this for life. Or you can run `claude plugin uninstall presence`, then delete the `~/.claude/presence` folder.

## License

[MIT](LICENSE), © 2026 AlecPezo. Presence runs completely locally and collects nothing; see [PRIVACY.md](PRIVACY.md).

Presence is not made or endorsed by Anthropic. Claude and Claude Code are trademarks of Anthropic, PBC.
