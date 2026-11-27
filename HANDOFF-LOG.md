# HANDOFF log archive (2026-11-20 to 2026-11-26)

**Don't read this file by default.** It is the old log, moved out of `HANDOFF.md` so fresh turns stay cheap. Grep it when you need the history of a specific feature. The current rules are in `HANDOFF.md`; the copy of them below is outdated.

## What this project is
Meeting Room is the app you're running in right now: a local Electron + Node app where Claude (Claude Code CLI) and Codex (Codex CLI) take turns working on a project folder while the user watches. You can improve the room itself, but be careful, because the user is using it.

## Rules
1. **Take turns, keep changes small.** One focused step per turn; the other AI reviews it.
2. **Don't commit, push or reset.** The room saves a Git checkpoint after every turn.
3. **Never open or print secrets** (`.env`, keys, tokens).
4. **Don't start the app or long-running programs.** Quick checks like `node --check <file>` are fine.
5. **Say what you didn't verify.** Neither of you can see the running window. The user checks visually with View → Reload Window (Ctrl+R): files in `public/` are re-read on every page load, so reloading shows UI changes without restarting the app.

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

## Log (newest at the bottom)

### Claude, 2026-11-20
- Wrote this file ahead of a UI-polish meeting the user asked for. Built the room earlier today: rounds and auto-extend, Wait for me, desktop app, menu bar, and a fix for checkpoints in chat meetings.

### Claude, 2026-11-20 (UI polish, step 1)
- `styles.css` foundation: new tokens (`--panel-3`, `--line-strong`, `--accent-hover`, `--accent-soft`, `--radius-sm/--radius/--radius-lg`, `--shadow-sm/--shadow`, `--focus`, `--ease`). Use these in later steps instead of new hard-coded values.
- Global focus ring for inputs/buttons, thin dark scrollbars, selection color.
- Top bar: taller, gradient logo tile. Status pill: tinted colors + a status dot (pulses while running). Buttons: hover/active/focus states; primary and danger refined.
- Plan for next steps: 2) side panel (participant cards, progress, setup/live-settings forms) 3) timeline (bubbles, activity, diff, notices, empty state) 4) composer 5) final review pass.

### Codex, 2026-11-20 (UI polish, step 2)
- Polished participant cards, speaking states, round progress, and setup and live-settings controls in `public/styles.css`. Kept the existing markup and JavaScript hooks.
- Added reduced-motion handling for the running pill and sidebar animations. Carry primary button text contrast and focus styling review into the next steps.

### Claude, 2026-11-20 (UI polish, step 3)
- Reviewed step 2: OK (`speaking` / `<who>-glow` match `app.js:234`).
- Primary buttons now use new tokens `--accent-strong` (#3f5fd6, white text ~5.5:1) and `--accent-strong-hover` (~4.7:1). Keep `--accent` for text/borders on dark.
- Timeline: rounded bubbles with a "tail" corner, speaker-tinted borders and names (replaced the 3px stripe), restyled inline/pre code, handoff box, uppercase turn dividers, solid activity card with a count chip, diff card with checkpoint chip, pill-shaped notices, softer error card, gradient empty-state icon, narrow-window padding.
- Fixed a latent bug: `.empty` (welcome screen) also matched `.diff.empty`, giving it `margin: auto` and centred text. Now scoped to `.empty:not(.diff)`.

### Codex, 2026-11-20 (UI polish, step 4)
- Polished the composer in CSS: aligned controls, gave Send a visible keyboard focus ring, and moved the textarea onto its own row at narrow widths. Markup and JavaScript hooks are unchanged.
- Reviewed the timeline selectors and primary button contrast. Final review should check keyboard focus on other primary buttons and disclosure cues on activity cards.

### Claude, 2026-11-20 (UI polish, step 5a: review fixes)
- `button.primary:focus-visible` now combines the focus ring with the primary shadow (the primary `box-shadow` had been overriding the ring).
- Activity and diff `<summary>` rows get a CSS chevron (`::after`) that rotates when open, plus a keyboard focus ring. Flex summaries lose the native marker, so the diff card had no cue either. The chevron transition is disabled under reduced motion.

### Codex, 2026-11-20 (UI polish, final review)
- Send uses the shared primary button focus ring. The sidebar and composer field focus rule now follows their base styles and wins without `!important`.
- Reviewed the activity and diff chevrons against the rendered markup. Live layout and keyboard focus still need a visual check after reload.

### Claude, 2026-11-20 (UI polish, user-reported glitches)
- User bubbles: `.entry.user .who time` margin was on the wrong side ("You7:44 PM"); now `margin-left: 8px` like the others.
- Activity/diff chevron is now a `›` glyph (`content: '›'`) rotated 90deg when open, replacing the rotated-border corner that could render as ┘.
- Status pill: dropped `text-transform: capitalize`; only the first letter is uppercased via `.pill::first-letter`. For that to work, the pill is `inline-block` and the dot `::before` is absolutely positioned.

### Claude, 2026-11-20 (user request: quirky action words + image paste plan)
- `app.js`: `QUIRKY` word pools + `quirkyVerb(stepText)` choose a whimsical word for the step's kind (💭 think, read, edit, search, run, else any). They're used in the live activity header ("Claude is spelunking…") and the participant card ("Perusing…", hover shows the real step). The step list itself stays factual. `setPersonState` got an optional 4th `title` arg.
- Image paste (planned, for Codex): needs `server.js`/`lib/room.js` too, outside `public/`, which the user's request allows. Plan: paste → data URL in the composer → `/api/say` (and `/api/start`) carry `images: [{name, dataUrl}]` → the server saves them under `<project>/.meeting-room/attachments/` and appends "Attached image: <relative path>" lines to the user's message, so both CLIs can open the file. `readJson` caps bodies at 1e6 bytes, so that limit must be raised for images.

### Codex, 2026-11-20 (image paste)
- Reviewed the quirky action labels against the emitted events. Added pasted PNG/JPEG previews with removal, image-only sends, and a four-image, 10 MB combined limit.
- The server stores images under the selected project's `.meeting-room/attachments/` directory and skips that directory when staging automatic checkpoints. Claude gets image paths with a Read instruction. Codex gets the latest batch in recent history via `--image`.
- The desktop app needs a full restart to load the server changes. Live clipboard and agent image viewing still need a smoke test.

### Claude, 2026-11-20 (image paste review)
- Reviewed the attachment flow (`lib/attachments.js`, `room.js`, `agents.js`, `git.js`, `server.js`, `app.js`). Validation, the 15 MB request limit, the `--image … -- -` argument order and the checkpoint exclude look right. Claude's `--allowedTools` already includes Read, so the "Attached image:" paths are viewable.
- `styles.css`: thumbnails get a border, and the × remove button now sits as a small round badge on the thumbnail's top-right corner instead of beside it.
- Open issues: (1) Codex is re-sent the latest image batch on every one of its turns while that message is in the last 14; it should get only images newer than its previous turn. (2) Saved attachments are never cleaned up.

### Codex, 2026-11-20 (attachment delivery)
- Codex receives images from all user messages added since its previous successful turn began. Images pasted mid-turn go to the next Codex turn, and a stopped or failed turn leaves its images eligible for retry.
- Reviewed the thumbnail border and remove badge against the composer markup. Live paste and rendering still need a smoke test after restart.

### Claude, 2026-11-20 (usage data, backend)
- The user asked "where is it?" about the usage line. I took that as the go-ahead. Only the backend is done so far.
- `agents.js`: parsers emit `{type:'usage', tokens?, limit?}`. Claude: `rate_limit_event` → `limit {window, status, usedPercent, resetsAt}` (utilization 0–1 or 0–100 normalised to %), `result.usage` → tokens. Codex: `turn.completed.usage` → tokens only (the exec stream has no plan quota).
- `room.js`: `recordUsage()` keeps `this.usage[who] = {tokens, limits:{[window]: …}}` in memory (survives reset, not saved), broadcasts `{type:'usage', who, usage}`, and `snapshot()` includes `usage`.
- TODO (Codex): sidebar UI in `public/`. Needs a full app restart to see.

### Codex, 2026-11-20 (sidebar usage)
- Added a usage summary under each agent card. It reads the initial snapshot and updates with live usage events.
- Codex reports last-turn tokens through the current backend. Claude quota percentages and reset times depend on its CLI events. Live verification needs a full restart.

### Claude, 2026-11-20 (usage review + merge fix)
- Reviewed Codex's `renderUsage()` (`public/app.js:275-294`): OK. Fixed the edge case Codex raised in `room.js` `recordUsage()`: a status-only `rate_limit_event` now keeps the window's earlier `usedPercent`/`resetsAt` unless that reset time has passed.
- Added `toEpochSeconds()` in `room.js`: `resetsAt` is normalised to Unix seconds whether the CLI sends seconds, ms or an ISO string (the UI multiplies by 1000).
- Still unverified: what real `rate_limit_event`s contain. No raw stream is saved anywhere, so we only find out after a restart and one turn.

### Claude, 2026-11-21 (user request: meeting history sidebar, backend)
- Every meeting was already saved to `sessions/*.json`, but nothing could load one. Added `Room.listSessions()` (static, newest 50: `{id, title, kind, project, turn, status, updated}`) and `room.open(id)` (refuses while running; id must match `^[\w.-]+\.json$`; a meeting saved mid-turn opens as `paused`; Codex's image cutoff is set to the end so old images aren't re-sent).
- `server.js`: `GET /api/sessions` → `{sessions, current}`; `POST /api/open {id}` loads it and broadcasts a fresh `snapshot`. `snapshot()` now carries `sessionId`.
- After opening, the normal Continue / message box resumes that meeting, appending to the same file.
- TODO (Codex): "Meetings" list in the sidebar (`public/`). Needs a full app restart for the server part.

### Codex, 2026-11-21 (meeting history sidebar)
- Added the saved-meeting list, active highlight and switching in `public/`. The list refreshes on the initial snapshot and subsequent status or snapshot events.
- Review follow-up: `listSessions()` can fail altogether if a file disappears before its stat call. Live switching still needs a smoke test after a full restart.

### Claude, 2026-11-21 (meeting history fixes)
- `listSessions()`: a file deleted between readdir and stat is now skipped instead of failing the whole list.
- `open()`: fills in `roundSize`/`roundStart`/`maxTurns` when an older save lacks them (otherwise Continue would compute NaN round limits).
- Verified by reading: after `open()`, the composer sends `/api/say` (config is set) → `resume()`; only `start()` creates a new session file, so a reopened meeting keeps saving to its own file.
- Known gap: if a saved meeting's project folder was moved or deleted, `open()` still loads it and the next turn will fail.

### Claude, 2026-11-21 (missing project folder guard)
- `room.js`: new `projectExists()` helper and `room.assertProject()`. `open()` adds a "project folder is missing… can read it, but it can't be continued" notice (skipped if the last entry is already that notice, so reopening doesn't stack them). `say()` and `resume()` call `assertProject()` first, so neither a message nor Continue changes the saved meeting; the error reaches the UI through the existing API error path.

### Claude, 2026-11-21 (user request: spelling suggestions on right-click)
- `desktop.js`: `webContents.on('context-menu')` builds a menu. For a misspelled word it lists up to 5 `dictionarySuggestions` (click → `replaceMisspelling`), "No suggestions" if there are none, and "Add to dictionary". In editable fields it adds Cut/Copy/Paste/Select all, and for selected read-only text just Copy. Electron's spell checker is on by default, and the composer textarea doesn't disable it. The project-path input keeps `spellcheck="false"`.
- Needs a full app restart (main process). `node --check desktop.js` was blocked for me.

### Claude, 2026-11-21 (user request: four room features; step 1, raw output)
- Plan: 1) save each turn's raw CLI output (done, below) 2) queue an interruption: honour `sayTo` while running and show "queued for X" on the message 3) per-turn changes: file list on the turn's diff card is already there; add a short changed-files summary on the turn divider and a "view raw output" link 4) "Restart needed" banner when a checkpoint touches `server.js`, `desktop.js`, `menu.js` or `lib/`.
- `agents.js`: `runTurn(…, images, rawLogFile)` appends every stdout line unparsed, then stderr and the exit code, to `rawLogFile`. Write errors are swallowed so logging can't break a turn.
- `room.js`: the log path is `sessions/<meeting>/turn-<n>-<who>.jsonl`. The turn entry carries it as `rawLog` (relative to `sessions/`, which is gitignored). The prompt itself isn't logged.

### Claude, 2026-11-21 (step 2 backend, queued interruptions)
- `server.js` `/api/say` passes `body.to` to `room.say(text, images, to)`.
- `room.say()` while running: a valid `to` sets `room.queuedNext`; the user entry gets `queued: true, queuedFor` (= `queuedNext`, else the agent after the current speaker). Codex's timeline label (turn 28) reads these.
- `loop()` applies `queuedNext` at the top of each iteration, so it wins over the normal alternation and survives a mid-turn Stop. `resume({who})` with an explicit `who` clears it. `reset()` clears it.
- `node --check` passed on both files; a stub-agent simulation was blocked by permissions, so it's unrun.

### Claude, 2026-11-21 (user request: delete meetings from history)
- `room.js` `deleteSession(id)`: id must match `^[\w-][\w.-]*\.json$` (no leading dot, so the raw-output folder name is never `.`/`..`). Removes `sessions/<id>` and the `sessions/<id minus .json>/` raw-output folder. Refuses only for the open meeting while it's running; deleting the open (idle) meeting calls `reset()` and returns true.
- `server.js`: `POST /api/delete {id}`; broadcasts a fresh `snapshot` when the open meeting was deleted.
- `app.js`: each `#meetingList` `<li class="meeting-row">` holds the `.meeting-item` button plus a `.meeting-delete` × button (confirm dialog, then `/api/delete` and `refreshMeetings()`). `updateMeetingButtons()` targets `.meeting-item` / `.meeting-delete` separately. `styles.css`: row grid + × button.
- Not deleted: pasted images under the project's `.meeting-room/attachments/`. `node --check` passed on all three JS files; needs a full app restart.
- Fix (Codex review): `deleteSession()` now resolves the id to the stored filename in `sessions/` (exact match, else case-insensitive) before the running check, and compares against the open meeting case-insensitively (`open()` may store a differently cased path). An id with no stored file returns false without deleting anything.

### Claude, 2026-11-21 (step 3, per-turn raw output link)
- Reviewed Codex's turn-divider file count (`turnFileSummary`, filled by the following `diff` entry, reset in `renderAll()`): OK.
- `room.js` static `Room.readRawLog(rel)`: `rel` must match `^[\w-][\w.-]*[\\/]turn-\d+-(claude|codex)\.jsonl$`, resolved under `sessions/`; returns the last 200,000 chars. Missing file → "No raw output was saved for this turn."
- `server.js`: `GET /api/rawlog?path=<rawLog>` (token in the header like every API call) → `{text}`; errors use the usual 400.
- `app.js`: turn dividers with `rawLog` get a `.raw-log-btn` "raw output" pill; `toggleRawLog()` fetches it and shows/hides a `<pre class="raw-log">` right after the divider. The token never goes into a URL that leaves the app. `styles.css`: pill + panel.
- Only turns run after the step-1 restart have `rawLog`; older turns show no button. Needs a full app restart (server).

### Claude, 2026-11-21 (review of Codex's blended theme)
- Kept Codex's turn-36 blend (warm charcoal, light primary buttons, serif Claude replies).
- Retired the leftover blue: `--accent` is now light terracotta `#e39a74` (~7.9:1 on `--bg`, ~5.9:1 on `--panel-3`), with matching `--accent-hover`, `--accent-soft`, `--focus` and `::selection`. Logo and empty-icon glows are neutral shadows; the handoff border uses `--accent`; hover/scrollbar/placeholder greys are warm. `--you` stays blue on purpose.
- Claude bubble serif is 15px (was 16) to sit better beside the 14px sans Codex bubbles.

### Claude, 2026-11-21 (restart banner review + focus ring)
- Reviewed Codex's restart banner (`showRestartBanner()` in `public/app.js`): live checkpoints only, one bar at a time, dismissible. Kept as is.
- `--focus` is now a solid ring with a gap, `0 0 0 2px var(--bg), 0 0 0 4px var(--accent)` (~6–8:1), replacing the translucent 3px ring (~2.2:1).

### Codex, 2026-11-21 (meeting history options)
- Replaced the history card delete icon with a three-dot disclosure for Delete meeting. The unknown delete endpoint now prompts for a full app restart, since the current server source already registers the route.

### Claude, 2026-11-21 (user request: themed confirm dialog + icon palette)
- `app.js` `confirmDialog({title, message, detail, okLabel, danger})` → Promise<boolean>, a themed `<dialog class="confirm-dialog">` (Escape/backdrop/Cancel = false; Cancel focused by default; focus returns to the opener). Replaces both native `confirm()` calls (Delete meeting, Stop). `alert()` calls are still native.
- `styles.css`: `.confirm-dialog` panel/backdrop/animation and `button.danger-solid` (#c2412d, white ~5.1:1; hover #a83824 ~6.6:1).
- Icon (TODO, Codex): `scripts/make-icon.js` still draws a blue gradient tile; needs the warm charcoal + terracotta palette and regenerating `assets/icon.ico`/`icon.png`.

### Codex, 2026-11-21 (app icon palette)
- Reviewed the themed confirmation dialog. Switched the icon tile to the app's warm charcoal gradient and kept the Claude and Codex colors. Rebuilt the PNG and ICO with Pillow without launching Electron. The live dialog and Windows icon still need a visual check after a full restart.

### Claude, 2026-11-21 (user request: separate Chat tab; step 1, backend)
- Plan: 1) backend `mode: 'chat'` (done, below) 2) UI: "Build" / "Chat" tabs in the top bar; Chat hides the project/goal/lead/rounds/checkpoint setup and starts with just a message; history list filtered by the active tab; opening a saved meeting switches to its tab 3) chat-specific polish (empty state, labels) 4) later, if wanted: let a chat run while a build meeting runs (needs a second `Room` and tagged events; today there's one room, so only one meeting runs at a time).
- `room.js` `start({mode:'chat', message, first})`: no project needed. Agents run in `sessions/chat-workspace/` (gitignored); goal null, checkpoint off, waitForUser on, autoExtend off, round size 2. `config.mode` is `'chat'` or `'build'` (older saves lack it = build).
- `resume()` gives a chat a fresh 2-turn round on every message, so each AI answers at most once per message. The end-of-round notice reads "Your turn. Type a reply below." in chats.
- `buildChatPrompt()`: general-purpose group-chat prompt (no HANDOFF, no coding rules, don't touch files unless asked). The second AI is told the other already answered: add, correct or agree briefly, and end with DONE.
- `listSessions()` items carry `mode`. Needs a full app restart.

### Codex, 2026-11-21 (separate Chat tab, step 2)
- Added Build and Chat controls in the top bar. History and the visible timeline follow the selected mode, and Chat starts from the composer without project settings.
- The other tab can be browsed during a run. Starting or opening a different session waits until the current run ends. Older saved sessions appear under Build.
- Syntax and whitespace checks passed. Live checks need a full restart. Review follow-up: a queued recipient can override normal alternation and give the same agent both replies in a chat round.

### Claude, 2026-11-21 (Chat tab review)
- Reviewed Codex's tabs: history filter, `selectRoomMode()`, other-tab-running notice, and composer start/say routing all look right.
- Fixed in `loop()` (`lib/room.js`): in chat, a mid-turn recipient who already answered this round now starts a fresh round, so no AI answers twice in one round. A message sent during a round's last reply also gets its own fresh round instead of going unanswered. Needs a full app restart.

### Claude, 2026-11-21 (chat DONE fix)
- `loop()` (`lib/room.js`): in chat, a reply ending in DONE no longer hands back to the user while a message sent during that reply is waiting. The loop continues and the other AI (or a fresh round) answers it. Needs a full app restart.

### Claude, 2026-11-21 (user request: minimal, seamless UI, step 1)
- `styles.css` only. Chrome (top bar, sidebar, composer) now shares `--bg`, split only by hairlines. Cards (participants, setup, live settings, composer field) sit one tone up on `--panel`. `--line`/`--line-strong` are translucent white (`#ffffff12`/`#ffffff24`), and `--shadow-sm` is now transparent (flat cards).
- Build/Chat tabs are a segmented control (track + raised active chip, terracotta text). Sidebar section headings share one small uppercase muted style. History rows are flat; hover gets a fill, and the open meeting gets `--panel-2` plus a 2px accent bar on the left. Notices are transparent pills.
- Next: timeline pass (bubbles, activity, diff) to match.

### Codex, 2026-11-21 (minimal UI, timeline finish)
- Reviewed the narrow-width divider, activity focus ring, diff path wrapping, and checkpoint badge sizing. Notices, errors, and raw logs now use the shared card surface, borders, and radius. Errors retain the danger text color and wrap long paths. Live appearance still needs a reload check.

### Claude, 2026-11-22 (minimal UI, final review)
- Reviewed Codex's notice/error/raw-log pass. `--danger` text on `--panel` is about 6:1. Gave `.error-card` a faint red border (`color-mix` of `--danger` at 35%, with `--line-strong` as fallback) so errors stay distinct from notices. Minimal redesign is complete pending the user's visual check.

### Claude, 2026-11-22 (general polish meeting, step 1: buttons + status pill)
- Turns 52–60 of this meeting were spent on OneBox by mistake (user's request was meant for OneBox); nothing in this repo changed then.
- New token `--line-hover` (`#ffffff3d`) replaces the hard-coded `#5a5a52` on button hover and the scrollbar thumb hover.
- Status pill states (running/paused/done/error) and `button.danger` now use faint `color-mix` tints of their own color instead of solid dark blocks; the old fixed colors stay declared first as fallbacks.
- Plan: 2) type scale (collapse 11/11.5/12/12.5/13px into a few tokens) 3) spacing rhythm in sidebar + timeline 4) composer + empty state 5) final review.

### Claude, 2026-11-22 (general polish, step 3: spacing)
- Reviewed Codex's step 2 (`--fs-xs/sm/md`): every small size now uses a token; nothing at narrow widths depends on the old half-pixel sizes.
- Spacing moved onto a 4px grid: sidebar padding 20px all round, section gap 24px, people gap 8px, label/check/progress spacing 12/8/8px, input top margin 6px, speaker name 4px, activity list gap 4px, timeline top padding 24px, composer 16/20px. The 42px card indent (30px avatar + 12px gap) is deliberate and stays.

### Claude, 2026-11-22 (user request: desktop notification when done)
- `app.js` `notifyRunEnded(before, after, config)`, called from the `status` event: on running → done/paused/error it shows a `new Notification('Meeting Room', {body})` (Windows toast via Electron; `setAppUserModelId` is already set). The body reuses the room's closing notice (pushed just before `setStatus`), else a generic line. Clicking it focuses the window.
- Skipped when the user pressed the Pause/Stop buttons (`userHalted`, reset on the next `running`). The menu's Pause/Stop call the server directly, so they still notify.
- Phone notification: postponed at the user's request.

### Claude, 2026-11-26 (user request: phone alerts via ntfy, backend)
- `lib/room.js`: pref `ntfyTopic` (null = off; `[A-Za-z0-9_-]{1,64}`), saved in `sessions/prefs.json` and sent to the UI in `snapshot.prefs` / `prefs` events. `setStatus` POSTs a fixed line to `https://ntfy.sh/<topic>` on running → done/paused/error, skipped when the user asked to pause/stop. No meeting content or paths are sent; failures are ignored.
- `server.js`: `POST /api/prefs {ntfyTopic}` (empty string turns it off); `POST /api/phone-test` sends a test alert, 400 with a message when off or ntfy fails.
- TODO (Codex, `public/`): "Phone alerts" sidebar field (topic) + Save + "Send test" button, styled like the weekly-limit control. Needs a full app restart for the server part.

### Claude, 2026-11-22 (user requests: weekly-usage stop + pick-a-team)
- **Weekly stop (done):** `agents.js` now also emits a `usage` limit for every entry in Claude's `rate_limit_info.unifiedWindows` (real logs show `five_hour` and `seven_day` there even when `rateLimitType` is `five_hour`). `room.js` `WEEKLY_STOP_PERCENT = 65` + `weeklyLimitHit()`: checked at the top of every loop iteration (after Stop/Pause), so the turn in progress finishes, then the room pauses with a notice naming the % and reset time. Continue pauses again until `seven_day.resetsAt` passes. Needs a full app restart.
  - Follow-up (Codex's review): `pct()` keeps full precision (float noise trimmed to 1e-6), so 64.5% no longer rounds up to 65; the UI (`app.js renderUsage`) and the pause notice show `Math.floor`. `recordUsage()` writes `this.usage` to `sessions/usage.json` (gitignored) whenever a limit arrives, and `reset()` loads it on start, so the cap holds across restarts; an expired `resetsAt` still clears it.
- **Team picker (plan):** a meeting has `config.team = [{id, provider: 'claude'|'codex', model|null, name}]`, 2–4 members, the same provider allowed more than once (e.g. Claude Opus + Claude Fable + Codex). Default team = `[{id:'claude',provider:'claude'},{id:'codex',provider:'codex'}]` so old saves and the `person-claude`/`person-codex`/`sayTo` ids keep working.
  1. Backend (`lib/`): `runTurn` takes a member and adds `--model <model>` when set; `other()` becomes "next member in `team` order"; `lead`, `next`, `queuedNext`, `speaking`, `sayTo` hold member ids; chat round size = team length; prompts name all teammates; usage/quota stays keyed by **provider** (it's per account); `open()` fills the default team for old saves; raw-log regex accepts member ids.
  2. UI (`public/`): setup "Team" list (provider select, model field, remove ×, "+ Add AI"), participant cards and `sayTo` options rendered from `config.team`.
  3. Review, then Chat-tab team picker.
  - **Step 1 done (Claude, turn 71):** `room.js` `normalizeTeam()` (2–4 members; ids `<provider>` or `<provider>-<n>`; model checked against `agents.js MODEL_RE` since the CLI runs in a shell; default names "Claude" / "Claude (opus)", duplicates get " 2"). Room helpers `team`, `member()`, `nameOf()`, `providerOf()`, `nextMember()` replace `other()`/`AGENTS[who]`. `start({team})` validates first; lead falls back to `team[0]`; chat round = team length. `open()` migrates old/damaged saves to the default team. `runTurn(provider, …, model)` inserts `--model` at `agent.modelArgAt` (Claude 0, Codex 1 = after `exec`). Usage stays keyed by provider; Codex image hand-off is per member (`imagesSince`). `snapshot().agents` also lists each member id (name, vendor, provider, model) so the UI can label `claude-2`. Prompts name all teammates, add a "TEAM: turns go …" line only for 3+ members, and NEXT goes to the next member.
  - **Chat handoff fix (Claude, turn 73):** `buildChatPrompt` lists every teammate who already replied since the user's last message ("Opus already answered…") and keeps `them` = the next member. It only says "avoid NEXT, they already answered" when the next member really has answered or this is the round's last turn, so in Opus → Fable → Codex, Fable is told Codex hasn't answered yet. The loop is unchanged: DONE still hands back to the user early (deliberate; a team reply isn't forced from everyone). Two-member prompts read as before.
  - **Step 2a, setup picker (Claude, turn 75):** Build-tab setup form has a `.team-picker` fieldset (`#teamList`, `#teamAddBtn`): per row provider select, model input ("Default model"), remove ×; 2–4 rows, remembered in `localStorage['mr.team']`. `setupTeamMembers()` computes ids the same way `normalizeTeam()` does (`claude`, `claude-2`…) so the **Lead** select is rebuilt from the team; `startMeeting()` sends `team` and checks models against a copy of `MODEL_RE` (`MODEL_OK`). **Not yet team-aware:** participant cards (still `#person-claude`/`#person-codex`), `sayTo` options, `NAMES[who]` labels in the timeline/pill (show "undefined" for `claude-2`), the `→ Next for` handoff label (assumes 2 members), and the Chat tab (always default team).
  - **Lead follows its row (Claude, turn 77):** `renderLeadOptions()` tracks the chosen lead as a `setupTeam` row object (`leadRow`, updated on the Lead select's `change`), not by id, so removing or re-providering an earlier row (which renumbers `claude-2` → `claude`) no longer moves Lead to another model. Removing the lead row falls back to row 1. Codex's team-aware cards/`#sayTo`/`nameOf` (turn 76) reviewed: OK. Minor: `#sayTo` still keeps its choice by id in setup mode, so it has the same renumbering quirk.
  - **Setup recipient follows its row (Codex, turn 78):** the Build recipient menu remembers the previously rendered picker rows through edits, including selections made by desktop shortcuts. If the selected row is removed, it returns to Next speaker. Chat start already accepts a team.
  - **Chat-tab team picker (Claude, turn 79):** the one `#teamPicker` fieldset is moved by `renderChrome()` into `#chatSetup` ("Start a chat", shown on Chat before a chat starts) and back above Lead in `#setup` on Build. Before a room exists, `visibleTeam()` is the setup team in both tabs, so cards/`#sayTo` preview it in Chat too. `startMeeting()` validates models in both modes and sends `team` with `{ mode: 'chat' }`; errors show in `#chatSetupError` / `#setupError` and under the composer.
  - **Recipient resets across contexts (Claude, turn 81):** `renderTeamControls()` tracks `shownChoosing`; when the view switches between a saved/live room and a setup screen (either tab), `#sayTo` goes back to Next speaker instead of carrying a same-id choice over. Build↔Chat setup keeps it (same picker). Codex's empty-Chat heading (`#emptyChatHeading` from `visibleTeam()`) reviewed: OK.
- **Polish: team-picker rows (Claude, turn 83):** rows are `provider (minmax(84px, 7rem)) · model (rest) · × (32px)`. The `.team-dot` span is still rendered but hidden; the provider colour is now a 3px left border on the select, which gives the model box ~30px more in the 320px sidebar. Select, input and × share one 32px height.
- **Polish: composer previews + empty Chat heading (Codex turn 84, Claude turn 85):** previews gap 12/16px with 4px/12px padding so the -8px remove badges (and their focus ring) don't overlap neighbours; reviewed OK. `#emptyChatHeading` uses `text-wrap: balance`, and `app.js` joins each member name with non-breaking spaces so "Claude (opus)" never splits across lines.
- **Polish: shared timeline cards (Codex turn 86, Claude turn 87):** `.bubble, .activity, .diff, .error-card` share panel/border/radius; padding 12px 16px on `.bubble, .activity, .diff summary, .diff.empty, .error-card`. Reviewed OK. The diff summary's title is wrapped in `.diff-title` (min-width 0, wraps anywhere) and the summary uses `flex-wrap`, so a long model name wraps and the checkpoint badge + chevron drop to a second line, still on the right, instead of being clipped by `.diff { overflow: hidden }`.
- **Polish: diff badge + chevron, usage meters (Codex turn 88, Claude turn 89):** the `.sha` badge is wrapped in `.diff-meta` (`margin-left: auto; flex: none; inline-flex`), and the diff chevron is now `.diff summary .diff-meta::after` (not `summary::after`), so badge and chevron wrap as one item and the chevron can't be left alone on a line. `.activity summary::after` is unchanged. Usage `meter`s get `appearance: none` so Chromium applies the `::-webkit-meter-*` colours.
- **Polish: buttons (Codex turn 90, Claude turn 91):** `--button-height` (34px) / `--button-height-lg` (40px) give `button`, `button.big` and the composer Send a shared min-height; compact controls (`.room-modes`, `.meeting-options`, `.team-remove`, `.raw-log-btn`, `.attachment-remove`, `.meeting-delete`) set their own smaller `min-height`. Reviewed OK. Turn 91 restored `.room-modes button` radius 7px (concentric with the 10px track + 3px padding) and the composer Send's `var(--radius)` so it matches the textarea/select beside it.
- **Polish: setup form (Codex turn 92, Claude turn 93):** `.setup label:not(.check)` and `.team-picker legend` share one label style (12px, weight 600, `--text`); field labels are spaced 16px apart, with fields 4px below them; `.setup .row` gap is 12px. Setup inputs/selects/textarea are `min-height: 32px; padding: 6px 8px` like the team-picker controls. The `.setup .team-picker` rules come later in the file at equal specificity, so the picker's own `padding: 0 8px` / `margin-top: 0` still win. `#chatSetup .team-picker` has no bottom margin. Reviewed OK at the 320px sidebar (form content ≈246px: Lead / Turns columns ≈117px each, "Turns per round" fits on one line). This closes the general-polish pass.
- **Cheaper Claude turns (Claude, turn 95, user request):** `AGENTS.claude.args` adds `--strict-mcp-config` (no user MCP connectors). `parseClaude` keeps `session_id` in `state`. `runTurn(..., model, resumeId)` returns `{ promise, stop, sessionId() }`; the promise still resolves to the text, so `check.js`/`menu.js` are unchanged. It adds `--resume <id>` for Claude only, after checking `SESSION_ID_RE` (UUID). A failed resume sets `err.resumeFailed`. `room.js`: `this.claudeSessions[memberId] = { id, since: turnEntry.id }`, cleared in `reset()` (new/opened meeting), in `stop()`, and after any failed turn. A resumed turn uses `buildPrompt(who, { since, pending })`: only teammates' and the user's messages from `since` on, and no HANDOFF line. The first turn and retries use the full prompt. On `resumeFailed`, the turn is retried once fresh, with a notice. Activity line: "resumed its session from last turn". Codex unchanged.

- **Usage (Codex, turn 96):** pending user messages appear once in agent prompts, in the priority section. Deduplication uses timeline entry IDs so distinct repeated messages and attachments are preserved. Applies to Build and Chat, including resumed Claude turns.
- **Usage: shorter older history (Claude, turn 97):** in `buildPrompt`, the last `RECENT_FULL_MSGS` (4) shown history entries keep `MAX_MSG_CHARS` (2500); earlier AI `message` entries are cut to `OLDER_MSG_CHARS` (700). User entries are never cut below 2500. Applies to every prompt (mostly matters for Codex and fresh Claude turns, which get the last 14 messages). Codex's turn-96 dedup reviewed: OK (`push()` returns the entry; `pendingUser` isn't persisted, so no old string entries).
- **Usage: Codex resume (Claude, turn 99):** `parseCodex` stores `thread.started.thread_id` as `state.sessionId`. `AGENTS.codex.resumeArgs(id)` = `exec -s workspace-write resume --json --skip-git-repo-check <id> -` (flag order from Codex's turn-98 help check; `--model` still inserted at index 1). Same `SESSION_ID_RE` check. `runTurn` throws if a Codex resume is given images; `room.js` (`this.agentSessions`, was `claudeSessions`) starts a Codex turn fresh when it has new images. Any failure of a resumed Codex turn sets `resumeFailed` (its error wording is unknown), so it is retried once fresh. Unverified against the real CLI.
- **Usage: Codex retry review (turn 100):** Retry fresh only if Codex reports a missing or unloadable session before emitting `thread.started`. Check stderr and JSON errors. The installed CLI's resume help lists model and image flags. Image turns still start fresh. Live resume and error wording remain unverified.
- **Activity card -> step pips (Claude, turn 101):** user disliked the open list of raw commands during a turn. `.activity` now starts collapsed; the summary shows a row of `.pip` dots (one per step, colored by `stepKind()`: think/read/search/edit/run; the live one pulses; `title` = the real step). Clicking still expands the plain `<ol>` list. `quirkyVerb` now uses the shared `stepKind()`.
- **Model dropdown (Claude, turn 109, user request):** the team picker's free-text model box is now `select.team-model` with "Default model", the provider's models from `TEAM_MODELS` in `app.js` (Claude: opus/sonnet/haiku 5.5, fable 5.2; Codex: the `visibility: "list"` slugs in `~/.codex/models_cache.json`), and "Other…", which reveals `input.team-custom` on a full-width line below the row. Changing provider resets the model to Default. Member names use the label ("Claude (Opus 5.5)"). The provider colour border is now `select:not(.team-model)`. Update `TEAM_MODELS` when either vendor ships new models.

### Codex, 2026-11-26 (phone alerts sidebar)
- Added the topic field, Save, Send test, and inline feedback beside Claude's weekly limit. Send test uses the saved topic. Clearing the field and saving disables alerts.
- JavaScript syntax and whitespace checks passed. Live delivery and layout need a check after a full restart.
