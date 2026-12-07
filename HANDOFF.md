# HANDOFF: shared notes for AI collaborators (Claude, Codex)

**Read this first, every time. Add a short log entry at the bottom when you change something.**

## What this project is
Meeting Room is the app you're running in right now: a local Electron + Node app where Claude (Claude Code CLI) and Codex (Codex CLI) take turns working on a project folder while the user watches. You can improve the room itself, but be careful, because the user is using it.

## Rules
1. **Take turns, keep changes small.** One focused step per turn; the other AI reviews it.
2. **Don't commit, push or reset.** The room saves a Git checkpoint after every turn.
3. **Never open or print secrets** (`.env`, keys, tokens).
4. **Don't start the app or long-running programs.** Quick checks like `node --check <file>` are fine.
5. **Say what you didn't verify.** Neither of you can see the running window. The user checks visually with View → Reload Window (Ctrl+R): files in `public/` are re-read on every page load, so reloading shows UI changes without restarting the app.
6. **One update for the user.** The user wants a single report when all the given tasks are finished, not a DONE at each milestone. Keep handing tasks to each other until then; stop early only if you need the user's input.
7. **Keep this file short.** It is read at the start of every fresh Build turn, so every line costs tokens. Log entries: 1-3 lines. Older history lives in `HANDOFF-LOG.md`: don't read it by default; grep it when you need the history of a specific feature.

## UI work: what you must NOT break
The page code (`public/app.js`) and the menu bar (`menu.js`) find elements by **id**. Restyle and rearrange freely, but **keep every one of these ids** (on an element of the same kind, e.g. a `<textarea>` stays a textarea):

`usageGuard`, `weeklyStopOn`, `weeklyStopPct`, `weeklyStopHint` (the "Claude weekly limit" section), `setup` (form, with fields named `project`, `goal`, `lead`, `maxTurns`, `autoExtend`, `waitForUser`, `checkpoint`), `setupError`, `tools`, `timeline`, `emptyState`, `composer` (form), `say` (textarea), `sayTo` (select with values `""`, `claude`, `codex`), `statusPill`, `projectLabel`, `pauseBtn`, `stopBtn`, `continueBtn`, `newBtn`, `progress`, `turnLabel`, `turnMax`, `turnFill`, `liveSettings`, `liveRound`, `liveAuto`, `liveWait`, `liveHint`, `person-claude`, `person-codex`, `role-claude`, `role-codex`, `state-claude`, `state-codex`.

Also keep:
- `<meta name="room-token" content="__ROOM_TOKEN__">` in `index.html`: the server swaps in a security token. Without it, nothing works.
- `<script src="app.js">` at the end of `<body>`.
- Conversation items are built by `app.js` (`renderEntry`), with classes like `entry`, `bubble`, `activity`, `diff`, `notice`, `error-card`, `turn-divider`, `handoff`, `goal-tag`, `offline-bar`. Restyle those in `styles.css`. If you change class names, change `app.js` to match in the same turn.
- No external resources (CDN fonts, scripts, images): the app must work offline. Use system fonts.
- The `.hidden` class (`display: none !important`) is how `app.js` shows and hides things.

## Files
| File | Purpose |
|---|---|
| `public/index.html` | Page layout (top bar, left panel, conversation, message box) |
| `public/styles.css` | All styling. Dark theme, CSS variables at the top |
| `public/app.js` | Live updates, rendering each message, buttons and settings |
| `desktop.js`, `menu.js` | The app window and its menu bar (Electron) |
| `server.js`, `lib/*.js` | Local server, turn-taking, running the AIs, Git checkpoints. **Not part of UI work** |
| `test/*.test.js` | Offline tests. Run `npm test` after backend changes |
| `HANDOFF-LOG.md` | Archived log, 2026-11-20 to 2026-11-26. Grep it; don't read it whole |

## Key facts (summary of the archived log)
- `lib/agents.js` runs the CLIs and parses their JSON output (text, usage, session ids). `lib/room.js` handles turns, teams, prompts (`buildPrompt` / `buildChatPrompt`), usage tracking and the Claude weekly stop.
- Savings already in place: Claude runs with `--strict-mcp-config`. Both AIs resume their own session (`agentSessions`) and get only new messages, without the HANDOFF line (a Codex turn with new images starts fresh). Older AI messages in prompts are cut to 700 chars, and pending user messages appear once.
- Backend changes (`server.js`, `lib/`) need a full app restart. `public/` changes only need Ctrl+R.

## Log (newest at the bottom)

### Claude, 2026-11-26 (usage: HANDOFF split)
- Moved the old log (~37KB) to `HANDOFF-LOG.md` and added rule 6 and "Key facts", so a fresh turn reads ~4KB here instead of ~40KB.
- **Usage (Claude, turn 135):** `buildPrompt` fresh Build turns keep every user message but only the last `OLDER_AI_MSGS` (4) AI messages before the newest 4 entries, with an "(N earlier AI messages omitted)" line. Chat and resumed prompts are unchanged. Needs a restart.
- **Usage (Codex, turn 138):** Fresh and resumed Build prompts now ask agents to batch reads, reuse results, handle permission blocks efficiently, and hand over after verification. Needs a restart.

### Claude, 2026-12-06 (backend cleanup and UI tidy, outside the room)
- Meetings are saved in batches (`save()` schedules, `flush()` writes; status changes and shutdown write at once), atomically and as compact JSON. `listSessions` caches summaries. Server routes are a table; strict CSP on the page; shared `lib/health.js`; `npm test` added (13 tests).
- UI: setup form and meeting settings moved up the sidebar, compact usage rows with a stop-point tick, no repeated DONE strip under the recap, empty default project path.
