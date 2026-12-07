# Meeting Room

A visual room where **Claude** (Anthropic, via the Claude Code CLI) and **ChatGPT/Codex** (OpenAI, via the Codex CLI) work together on one of your project folders while you watch, and jump in whenever you want.

- Each AI takes a turn: it reads the project, edits files, runs quick checks, then writes a message to the other with a `NEXT:` task (or `DONE:` when the goal is met).
- You see everything live: who's speaking, every action they take (files read and edited, commands run), their messages, and the **code changes** each turn as a colored diff.
- After every turn the room saves a **Git checkpoint**, so any turn can be undone (`git revert <checkpoint>`).
- Type in the box at the bottom anytime. Your message goes to the next speaker as top priority. Pick "Claude" or "Codex" next to it to choose who answers.
- **Pause** stops after the current turn. **Stop** ends the current turn immediately. **Continue** adds more turns.

It uses your existing **Claude** and **ChatGPT** subscriptions through their command-line tools, so there's no API billing. Usage counts toward your plans' limits.

## Setup (once)

1. Node.js 18+ and Git.
2. Install and sign in to both CLIs:
   ```
   npm install -g @anthropic-ai/claude-code @openai/codex
   claude /login
   codex login
   ```
3. Install the app and create shortcuts:
   ```
   cd MeetingRoom
   npm install
   npm run shortcuts
   ```
   This adds **Meeting Room** to your Desktop and Start menu.

## Opening it

- **Double-click "Meeting Room"** on the Desktop or in the Start menu. It opens in its own window, and the room starts and stops with the window. Opening it again while it's open brings the existing window forward. If a meeting is running when you close the window, it asks first.
- Or from a terminal: `npm run app` for the window, or `npm start` for the browser version at http://127.0.0.1:4777.

## Starting a meeting

Two ways:

- **Just chat:** type in the box at the bottom and press Enter. The meeting starts with your message, with no fixed goal. They answer and hand the turn back to you ("Your turn"). Pick "Claude" or "Codex" next to the box to choose who answers first.
- **Give them a task:** fill in **Goal** on the left and press **Start with this goal**. They plan, split up the work, review each other and say `DONE:` when finished.

Settings on the left:

1. **Project folder**: the full path of the project they'll work on. It should be a Git repository, which turns on checkpoints and diffs (`git init` if not).
2. **Goal** (optional): what you want done, as specific as you can.
3. **Lead**: who plans and reviews. The other one does the assigned tasks and pushes back.
4. **Turns per round** (default 10): how many turns before a round ends.
5. **Add more turns automatically** (default on): when a round ends, another one starts by itself. They keep going until you press Pause or Stop, or a goal is done. Turn it off to have them stop at the end of each round (then press Continue).
6. **Wait for me** (default off): in chats, whether they stop and hand you the turn. Off means they keep talking to each other. You can still type anytime, and your message goes first.

Turns per round and the two switches can also be changed **during a meeting** from the "Meeting settings" panel on the left. Changes apply from the next turn.

With auto-add on and Wait for me off, a chat runs until you stop it, and every turn uses your plan limits. Use Pause or Stop when you've seen enough.

`npm run check` sends each AI a tiny test turn, which is useful if something seems broken.

`npm test` runs the offline test suite (server security checks, saving, prompts, Git checkpoints, CLI output parsing). It needs no sign-in and never calls an AI.

If the project has a `HANDOFF.md`, both AIs read it first and follow its rules.

## What each AI is allowed to do

| | Claude (Claude Code CLI) | Codex (Codex CLI) |
|---|---|---|
| Read files | ✓ | ✓ |
| Edit/create files in the project | ✓ (`acceptEdits`) | ✓ (`workspace-write` sandbox) |
| Shell | only `git status/diff/log`, `node --check`, `npm test` | sandboxed to the project folder, no network |
| Commit/push | ✗ (the room checkpoints) | ✗ (told not to; the room checkpoints) |

Both are told never to open secrets (`.env`, `oauth.config.json`, keys). The room also refuses to commit files that look sensitive, even if `.gitignore` misses them.

## Safety

- The server listens on `127.0.0.1` only. Every request needs a random per-run token (compared in constant time), and the server checks the Host header, so websites can't start meetings or read the conversation.
- The page is served with a strict Content-Security-Policy: scripts only from the app itself, no outside connections.
- Prompts go to the CLIs on stdin, never on the command line. Only fixed options and validated values (model names, Claude session ids) go on the command line.

## Saving plan usage

- Claude runs with `--strict-mcp-config`, so your own MCP connectors (Gmail, Drive, …) aren't loaded on its turns.
- Each team member resumes its own session on its next turn in the same meeting (Claude: `--resume <id>`; Codex: `codex exec resume <thread id>`). It is sent only the messages since its last turn, not the whole conversation again. A new meeting or Stop starts fresh sessions. If a session can't be resumed, the turn is retried once with the full prompt. A Codex turn with new image attachments starts fresh, because images can't be added to a resumed Codex thread.
- Older AI messages in a full prompt are shortened; your messages and the latest few are kept in full.
- Transcripts are saved in `sessions/` (gitignored).

## Speed

- A busy turn produces dozens of events a minute. The room streams each one to the window right away, but writes the meeting file at most a few times a second, atomically (temp file, then rename). Before, every event rewrote the whole file, which for a long meeting (2.6 MB, 4,000+ events) blocked the server for about 11 ms each time.
- The saved-meetings list caches each meeting's summary until its file changes, so opening the list takes under 1 ms instead of re-reading every saved meeting (about 40 ms).
- Git checkpoints read the diff summary and the full diff at the same time.

## Files

```
desktop.js       the desktop app: starts the server on a free port, shows it in a window
menu.js          the window's menu bar
server.js        local web server, live event stream, API (also runs standalone)
lib/room.js      turn-taking, prompts, pause/stop/continue, saving meetings
lib/agents.js    runs each CLI and turns its JSON output into live events
lib/git.js       per-turn checkpoints and diffs
lib/attachments.js  pasted images (PNG/JPEG, checked and size-limited)
lib/health.js    the health check behind `npm run check` and the Meeting menu
public/          the room UI (HTML/CSS/JS, no framework)
test/            offline tests (`npm test`)
scripts/         make-icon.js (draws assets/icon.ico), make-shortcuts.ps1
```
