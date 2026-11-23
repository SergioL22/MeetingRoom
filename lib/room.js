// The meeting: alternates turns between Claude and Codex on one project folder,
// streams everything to the browser, and lets the user pause, stop or chime in.
const fs = require('fs');
const path = require('path');
const { AGENTS, runTurn } = require('./agents');
const { saveAttachments } = require('./attachments');
const gitTools = require('./git');

const SESSIONS_DIR = path.join(__dirname, '..', 'sessions');
// General-purpose chats have no project; the agents run in this scratch folder (gitignored).
const CHAT_DIR = path.join(SESSIONS_DIR, 'chat-workspace');
const HISTORY_FOR_PROMPT = 14;   // how many recent messages each agent sees
const MAX_MSG_CHARS = 2500;      // per message, in the prompt
const WEEKLY_STOP_PERCENT = 65;  // user's request: stop once Claude's weekly usage reaches this
// Last known plan-limit windows, kept across app restarts so the weekly cap applies
// before Claude's first turn reports fresh numbers. sessions/ is gitignored.
const USAGE_FILE = path.join(SESSIONS_DIR, 'usage.json');
const loadUsage = () => {
  try {
    const u = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8'));
    return u && typeof u === 'object' ? u : {};
  } catch { return {}; }
};

const other = (id) => (id === 'claude' ? 'codex' : 'claude');
const projectExists = (p) => {
  try { return Boolean(p) && fs.statSync(p).isDirectory(); } catch { return false; }
};
const clampRound = (n) => Math.max(1, Math.min(50, Math.round(Number(n)) || 10));
const withAttachments = (text, attachments = []) =>
  [text, ...attachments.map((file) => `Attached image: ${file}`)].filter(Boolean).join('\n');
// resetsAt may arrive as Unix seconds, milliseconds or an ISO string; the UI expects seconds.
const toEpochSeconds = (v) => {
  const ms = typeof v === 'number' ? (v > 1e12 ? v : v * 1000) : typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(ms) ? Math.round(ms / 1000) : null;
};

class Room {
  constructor(broadcast) {
    this.broadcast = broadcast;
    this.reset();
  }

  reset() {
    this.status = 'idle';      // idle | running | paused | done | error
    this.config = null;        // { project, goal, lead, maxTurns, checkpoint }
    this.timeline = [];        // everything shown in the room
    this.turn = 0;
    this.speaking = null;      // agent id currently working
    this.next = null;          // agent id who speaks next
    this.queuedNext = null;    // recipient chosen by the user mid-turn; wins over the normal alternation
    this.current = null;       // { stop }
    this.pauseRequested = false;
    this.stopRequested = false;
    this.pendingUser = [];
    this.lastCodexTurnStart = 0;
    this.sessionFile = null;
    this.usage = this.usage || loadUsage(); // survives reset and restarts: quota belongs to the account
  }

  snapshot() {
    return {
      status: this.status, config: this.config, timeline: this.timeline,
      turn: this.turn, speaking: this.speaking, next: this.next,
      usage: this.usage,
      sessionId: this.sessionFile ? path.basename(this.sessionFile) : null,
      agents: Object.fromEntries(Object.entries(AGENTS).map(([id, a]) => [id, { name: a.name, vendor: a.vendor }])),
    };
  }

  push(entry) {
    const e = { id: this.timeline.length + 1, time: new Date().toISOString(), ...entry };
    this.timeline.push(e);
    this.broadcast({ type: 'entry', entry: e });
    this.save();
    return e;
  }

  // Latest token counts and plan-limit windows reported by each agent's CLI.
  // Also written to sessions/usage.json when a limit arrives (see loadUsage).
  recordUsage(who, ev) {
    const u = this.usage[who] || (this.usage[who] = { tokens: null, limits: {} });
    if (ev.tokens) u.tokens = ev.tokens;
    if (ev.limit) {
      // Events may omit utilization/resetsAt; keep the earlier values unless that window has reset.
      const prev = u.limits[ev.limit.window];
      const next = { ...ev.limit, resetsAt: toEpochSeconds(ev.limit.resetsAt) };
      if (prev && !(prev.resetsAt && prev.resetsAt * 1000 <= Date.now())) {
        if (next.usedPercent == null) next.usedPercent = prev.usedPercent;
        if (next.resetsAt == null) next.resetsAt = prev.resetsAt;
      }
      u.limits[ev.limit.window] = { ...next, seenAt: new Date().toISOString() };
      try {
        fs.mkdirSync(SESSIONS_DIR, { recursive: true });
        fs.writeFileSync(USAGE_FILE, JSON.stringify(this.usage, null, 2));
      } catch { /* not critical */ }
    }
    this.broadcast({ type: 'usage', who, usage: u });
  }

  // The user's cap: no new turns once Claude's 7-day plan usage reaches this
  // percentage (checked before every turn, so the turn in progress finishes).
  weeklyLimitHit() {
    const w = this.usage.claude?.limits?.seven_day;
    if (!w || typeof w.usedPercent !== 'number' || w.usedPercent < WEEKLY_STOP_PERCENT) return null;
    if (w.resetsAt && w.resetsAt * 1000 <= Date.now()) return null; // window has reset since
    return w;
  }

  setStatus(status) {
    this.status = status;
    this.broadcast({ type: 'status', status, config: this.config, turn: this.turn, speaking: this.speaking, next: this.next });
    this.save();
  }

  save() {
    if (!this.sessionFile) return;
    try { fs.writeFileSync(this.sessionFile, JSON.stringify(this.snapshot(), null, 2)); } catch { /* not critical */ }
  }

  // ---- saved meetings -----------------------------------------------------------

  // A turn's raw CLI output (see loop()), last `maxChars` characters. `rel` is the
  // turn entry's rawLog: "<meeting>/turn-<n>-<who>.jsonl" (either slash).
  static readRawLog(rel, maxChars = 200000) {
    const m = /^([\w-][\w.-]*)[\\/](turn-\d+-(?:claude|codex)\.jsonl)$/.exec(String(rel || ''));
    if (!m) throw new Error('Invalid raw output path.');
    const file = path.join(SESSIONS_DIR, m[1], m[2]);
    if (!file.startsWith(SESSIONS_DIR + path.sep)) throw new Error('Invalid raw output path.');
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { throw new Error('No raw output was saved for this turn.'); }
    return text.length > maxChars ? `…(earlier output trimmed)\n${text.slice(-maxChars)}` : text;
  }

  // Newest first. Summaries only; the full timeline is loaded by open().
  static listSessions(limit = 50) {
    let files;
    try { files = fs.readdirSync(SESSIONS_DIR).filter((f) => f.endsWith('.json')); } catch { return []; }
    return files
      .map((f) => {
        try { return { f, mtime: fs.statSync(path.join(SESSIONS_DIR, f)).mtimeMs }; }
        catch { return null; } // deleted between readdir and stat: skip it
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, limit)
      .map(({ f, mtime }) => {
        try {
          const s = JSON.parse(fs.readFileSync(path.join(SESSIONS_DIR, f), 'utf8'));
          if (!s.config) return null;
          const firstUser = (s.timeline || []).find((e) => e.kind === 'user' && e.text);
          return {
            id: f,
            title: String(s.config.goal || firstUser?.text || 'Untitled meeting').split('\n')[0].slice(0, 120),
            kind: s.config.goal ? 'goal' : 'chat',
            mode: s.config.mode === 'chat' ? 'chat' : 'build', // which tab it belongs to

            project: s.config.project,
            turn: s.turn || 0,
            status: s.status,
            updated: new Date(mtime).toISOString(),
          };
        } catch { return null; } // unreadable file: skip it
      })
      .filter(Boolean);
  }

  // Load a saved meeting so it can be read or continued (status becomes paused/done).
  open(id) {
    if (this.status === 'running' || this.looping) throw new Error('Stop the current meeting first.');
    if (!/^[\w.-]+\.json$/.test(String(id || ''))) throw new Error('Bad meeting id.');
    const file = path.join(SESSIONS_DIR, id);
    if (!fs.existsSync(file)) throw new Error('That saved meeting no longer exists.');
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!s.config || !Array.isArray(s.timeline)) throw new Error('That file isn\'t a saved meeting.');
    this.reset();
    this.timeline = s.timeline;
    this.turn = s.turn || 0;
    // Older saves may lack the round fields; without them Continue would compute NaN limits.
    const roundSize = clampRound(s.config.roundSize ?? s.config.maxTurns);
    this.config = {
      ...s.config,
      roundSize,
      roundStart: Number.isFinite(s.config.roundStart) ? s.config.roundStart : this.turn,
      maxTurns: Number.isFinite(s.config.maxTurns) ? s.config.maxTurns : this.turn + roundSize,
    };
    this.next = AGENTS[s.next] ? s.next : s.config.lead;
    // A meeting saved mid-turn (app closed) can't still be running.
    this.status = ['done', 'error', 'paused'].includes(s.status) ? s.status : 'paused';
    this.lastCodexTurnStart = this.timeline.length; // don't re-send old images to Codex
    this.sessionFile = file;
    if (this.config.mode === 'chat') fs.mkdirSync(CHAT_DIR, { recursive: true });
    else if (!projectExists(this.config.project)) {
      const text = `This meeting's project folder is missing (${this.config.project}). You can read it, but it can't be continued.`;
      const last = this.timeline[this.timeline.length - 1];
      if (!(last?.kind === 'notice' && last.text === text)) this.push({ kind: 'notice', text }); // don't repeat on every reopen
    }
  }

  // Delete a saved meeting and its raw-output folder. Deleting the open meeting clears the room.
  // Returns true when the open meeting was deleted.
  deleteSession(id) {
    // First character can't be a dot, so the folder name is never "." or "..".
    if (!/^[\w-][\w.-]*\.json$/.test(String(id || ''))) throw new Error('Bad meeting id.');
    // Use the stored filename: Windows matches names case-insensitively, so a
    // differently cased id would otherwise slip past the running-meeting check.
    let stored = [];
    try { stored = fs.readdirSync(SESSIONS_DIR); } catch {}
    id = stored.find(n => n === id) || stored.find(n => n.toLowerCase() === id.toLowerCase());
    if (!id) return false; // already gone
    const current = Boolean(this.sessionFile) && path.basename(this.sessionFile).toLowerCase() === id.toLowerCase();
    if (current && (this.status === 'running' || this.looping)) throw new Error('Stop this meeting before deleting it.');
    fs.rmSync(path.join(SESSIONS_DIR, id), { force: true });
    fs.rmSync(path.join(SESSIONS_DIR, path.basename(id, '.json')), { recursive: true, force: true });
    if (current) this.reset();
    return current;
  }

  // Refuse to add to an opened meeting whose project folder was moved or deleted.
  assertProject() {
    if (this.config && !projectExists(this.config.project)) {
      throw new Error(`This meeting's project folder is missing (${this.config.project}), so it can't be continued. Start a new meeting instead.`);
    }
  }

  // ---- controls ---------------------------------------------------------------

  // Start a meeting with a goal, a chat message, or both.
  // `first` picks who answers first (defaults to the lead).
  // mode 'chat' = the Chat tab: no project, goal or checkpoints, and the room
  // always hands back to the user (each AI answers at most once per message).
  async start({ mode, project, goal, message, images, first, lead = 'claude', maxTurns = 10, checkpoint = true, autoExtend = true, waitForUser = false }) {
    if (this.status === 'running') throw new Error('A meeting is already running.');
    const chat = mode === 'chat';
    if (chat) {
      fs.mkdirSync(CHAT_DIR, { recursive: true });
      project = CHAT_DIR; goal = ''; checkpoint = false; waitForUser = true; autoExtend = false; maxTurns = 2;
    }
    project = path.resolve(String(project || '').trim());
    if (!fs.existsSync(project) || !fs.statSync(project).isDirectory()) throw new Error(`Folder not found: ${project}`);
    goal = String(goal || '').trim();
    message = String(message || '').trim();
    if (!goal && !message && !images?.length) throw new Error('Type a message or a goal, or attach an image to start.');
    if (!AGENTS[lead]) throw new Error('Unknown lead.');

    const repo = await gitTools.isRepo(project);
    if (this.status === 'running' || this.looping) throw new Error('A meeting is already running.');
    const attachments = saveAttachments(project, images);
    this.reset();
    const roundSize = clampRound(maxTurns);
    this.config = {
      mode: chat ? 'chat' : 'build',
      project, lead,
      goal: goal || null, // null = open conversation, led by the user's messages
      roundSize,              // turns per round
      roundStart: 0,          // turn number the current round started at
      maxTurns: roundSize,    // the current round ends after this turn
      autoExtend: Boolean(autoExtend),   // start another round automatically when one runs out
      waitForUser: Boolean(waitForUser), // in chat, hand the turn back to the user
      checkpoint: Boolean(checkpoint) && repo,
    };
    fs.mkdirSync(SESSIONS_DIR, { recursive: true });
    this.sessionFile = path.join(SESSIONS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}.json`);

    if (goal) this.push({ kind: 'user', who: 'user', text: goal, label: 'Goal' });
    this.addUserMessage(message, attachments);
    if (checkpoint && !repo) {
      this.push({ kind: 'notice', text: 'This folder isn\'t a Git repository, so turns won\'t be checkpointed and changes can\'t be shown or undone. Run "git init" in it to enable that.' });
    }
    this.next = AGENTS[first] ? first : lead;
    this.loop();
  }

  say(text, images, to) {
    this.assertProject();
    text = String(text || '').trim();
    const attachments = saveAttachments(this.config?.project, images);
    if (!text && !attachments.length) return;
    let queue = null;
    if (this.status === 'running') {
      // Mid-turn: the message waits for the next turn. A chosen recipient
      // overrides who would normally speak after the current turn.
      if (to && AGENTS[to]) this.queuedNext = to;
      const queuedFor = this.queuedNext || (this.speaking ? other(this.speaking) : this.next);
      queue = { queued: true, queuedFor };
    }
    this.addUserMessage(text, attachments, queue);
  }

  addUserMessage(text, attachments, extra) {
    if (!text && !attachments.length) return;
    this.push({ kind: 'user', who: 'user', text, attachments, ...extra });
    this.pendingUser.push(withAttachments(text, attachments));
  }

  // Continue a finished/paused meeting, optionally choosing who speaks next.
  resume({ who } = {}) {
    if (!this.config) throw new Error('No meeting to continue.');
    if (this.status === 'running') { this.pauseRequested = false; return; }
    this.assertProject();
    if (who && AGENTS[who]) { this.next = who; this.queuedNext = null; }
    // A chat gives every new message a fresh two-reply round (one answer from each AI at most).
    if (this.config.mode === 'chat' || this.turn >= this.config.maxTurns) this.newRound();
    this.loop();
  }

  newRound() {
    this.config.roundStart = this.turn;
    this.config.maxTurns = this.turn + this.config.roundSize;
  }

  // Change settings while a meeting is open (takes effect from the next turn).
  updateSettings({ roundSize, autoExtend, waitForUser } = {}) {
    if (!this.config) throw new Error('No meeting yet.');
    const c = this.config;
    if (roundSize !== undefined) {
      c.roundSize = clampRound(roundSize);
      // Resize the current round, but never below the turn already reached.
      c.maxTurns = Math.max(this.turn + (this.status === 'running' ? 1 : 0), c.roundStart + c.roundSize);
    }
    if (autoExtend !== undefined) c.autoExtend = Boolean(autoExtend);
    if (waitForUser !== undefined) c.waitForUser = Boolean(waitForUser);
    this.broadcast({ type: 'status', status: this.status, config: c, turn: this.turn, speaking: this.speaking, next: this.next });
    this.save();
  }

  pause() {
    if (this.status === 'running') {
      this.pauseRequested = true;
      this.push({ kind: 'notice', text: 'Pausing after the current turn finishes…' });
    }
  }

  stop() {
    this.stopRequested = true;
    if (this.current) this.current.stop();
  }

  // ---- the loop ---------------------------------------------------------------

  async loop() {
    if (this.looping) return;
    this.looping = true;
    this.stopRequested = false;
    this.pauseRequested = false;
    this.setStatus('running');
    try {
      for (;;) {
        const chat = this.config.mode === 'chat';
        // Chat: a message sent during the round's last reply still gets answered (a fresh round).
        if (chat && this.turn >= this.config.maxTurns && this.pendingUser.length) this.newRound();
        if (this.turn >= this.config.maxTurns) {
          if (!this.config.autoExtend) break;
          this.newRound();
          this.push({ kind: 'notice', text: `Round finished. Added ${this.config.roundSize} more turns (turn off "Add more turns automatically" to stop at the end of a round).` });
        }
        if (this.stopRequested) { this.push({ kind: 'notice', text: 'Stopped.' }); this.setStatus('paused'); return; }
        if (this.pauseRequested) { this.push({ kind: 'notice', text: 'Paused. Send a message or press Continue.' }); this.setStatus('paused'); return; }
        const weekly = this.weeklyLimitHit();
        if (weekly) {
          this.push({ kind: 'notice', text: `Paused: Claude's weekly usage is at ${Math.floor(weekly.usedPercent)}% (the stop point is ${WEEKLY_STOP_PERCENT}%). The room won't start another turn until the weekly window resets${weekly.resetsAt ? ` (${new Date(weekly.resetsAt * 1000).toLocaleString()})` : ''}.` });
          this.setStatus('paused');
          return;
        }

        // A recipient queued during the previous turn (or before a stop) goes first.
        if (this.queuedNext) {
          // Chat: picking the AI that already answered this round starts a fresh
          // round for the new message, so no AI answers twice in one round.
          if (chat && this.turn > this.config.roundStart && this.queuedNext !== this.next) this.newRound();
          this.next = this.queuedNext; this.queuedNext = null;
        }
        const who = this.next;
        this.turn += 1;
        this.speaking = who;
        this.setStatus('running');
        // Raw CLI output for this turn: sessions/<meeting>/turn-<n>-<who>.jsonl (relative to sessions/).
        const rawLog = this.sessionFile
          ? path.join(path.basename(this.sessionFile, '.json'), `turn-${this.turn}-${who}.jsonl`)
          : null;
        const turnEntry = this.push({ kind: 'turn', who, text: `Turn ${this.turn} of ${this.config.maxTurns}`, rawLog });

        const prompt = this.buildPrompt(who);
        const images = who === 'codex'
          ? this.timeline.slice(this.lastCodexTurnStart, turnEntry.id - 1)
            .filter((entry) => entry.kind === 'user')
            .flatMap((entry) => entry.attachments || [])
          : [];
        this.pendingUser = [];
        let final;
        try {
          const run = runTurn(who, prompt, this.config.project, (ev) => {
            if (ev.type === 'activity') this.push({ kind: 'activity', who, text: ev.text });
            else if (ev.type === 'error') this.push({ kind: 'error', who, text: ev.text });
            else if (ev.type === 'usage') this.recordUsage(who, ev);
          }, images.filter((file) => fs.lstatSync(path.join(this.config.project, file), { throwIfNoEntry: false })?.isFile()),
          rawLog && path.join(SESSIONS_DIR, rawLog));
          this.current = run;
          final = await run.promise;
          // Messages added while Codex is working belong to its next turn.
          if (who === 'codex') this.lastCodexTurnStart = turnEntry.id;
        } catch (err) {
          this.current = null;
          this.speaking = null;
          if (err.message === 'stopped') { this.push({ kind: 'notice', text: `Stopped ${AGENTS[who].name} mid-turn. Any half-finished edits are left in the folder (not checkpointed).` }); this.setStatus('paused'); return; }
          this.push({ kind: 'error', who, text: err.message });
          this.setStatus('error');
          return;
        }
        this.current = null;
        this.push({ kind: 'message', who, text: final });
        await this.checkpoint(who);
        this.speaking = null;

        const last = final.trim().split('\n').filter(Boolean).pop() || '';
        const saidDone = /^\**\s*DONE\b/i.test(last);
        this.next = other(who);
        // A goal meeting stops when the goal is done. A chat only stops for the
        // user when "Wait for me" is on; otherwise the other AI carries on.
        // Chat: a message sent during this reply is answered before handing back,
        // even if the reply said DONE (the checks at the top start a fresh round if needed).
        const chatHasPending = chat && this.pendingUser.length > 0;
        if (saidDone && !chatHasPending && (this.config.goal || this.config.waitForUser)) {
          this.push({ kind: 'notice', text: this.config.goal
            ? `${AGENTS[who].name} says the goal is done. Review the changes, then send a message or press Continue if there's more.`
            : 'Your turn. Type a reply below.' });
          this.setStatus('done');
          return;
        }
      }
      this.push({ kind: 'notice', text: this.config.mode === 'chat'
        ? 'Your turn. Type a reply below.'
        : `Reached the end of the round (turn ${this.config.maxTurns}). Press Continue for ${this.config.roundSize} more.` });
      this.setStatus('done');
    } finally {
      this.looping = false;
    }
  }

  async checkpoint(who) {
    if (!this.config.checkpoint) return;
    try {
      const { stat, patch, files, skipped } = await gitTools.stageAndDiff(this.config.project);
      if (skipped.length) this.push({ kind: 'notice', text: `Left out of the checkpoint (looks sensitive): ${skipped.join(', ')}` });
      if (!files.length) { this.push({ kind: 'diff', who, empty: true, text: 'No file changes this turn.' }); return; }
      const about = this.config.goal ? `Goal: ${this.config.goal.slice(0, 200)}` : 'Open conversation (no fixed goal)';
      const sha = await gitTools.commit(this.config.project, `MeetingRoom: ${AGENTS[who].name}, turn ${this.turn}\n\n${about}`);
      this.push({ kind: 'diff', who, sha, stat, patch, files });
    } catch (err) {
      this.push({ kind: 'error', who, text: `Couldn't save a checkpoint: ${err.message}` });
    }
  }

  recentMessages() {
    return this.timeline.filter((e) => e.kind === 'message' || e.kind === 'user').slice(-HISTORY_FOR_PROMPT);
  }

  buildPrompt(who) {
    const me = AGENTS[who];
    const them = AGENTS[other(who)];
    const isLead = who === this.config.lead;
    const history = this.recentMessages()
      .map((e) => {
        const name = e.who === 'user' ? 'User' : AGENTS[e.who].name;
        const text = e.text.length > MAX_MSG_CHARS ? `${e.text.slice(0, MAX_MSG_CHARS)} …(truncated)` : e.text;
        return `[${name}]: ${withAttachments(text, e.attachments)}`;
      }).join('\n\n');
    const fresh = this.pendingUser.length
      ? `\nThe user just said (highest priority, address this first):\n${this.pendingUser.map((t) => `- ${t}`).join('\n')}\n`
      : '';
    if (this.config.mode === 'chat') return this.buildChatPrompt(who, history, fresh);

    const goalText = this.config.goal
      ? `MEETING GOAL: ${this.config.goal}`
      : this.config.waitForUser
        ? `NO FIXED GOAL: this is an open conversation led by the user. Respond to what the user says (and to ${them.name} when relevant). Only change files if the user asks you to. Answer helpfully and naturally, then hand over with NEXT if ${them.name} should add something, or DONE if the user should reply next.`
        : `NO FIXED GOAL: this is an open conversation. The user started it and is watching, but does NOT want to be asked to take a turn. Keep the conversation going with ${them.name}: respond to what was said, build on ${them.name}'s points, disagree where you disagree, ask ${them.name} questions, and suggest concrete ideas for this project. Always address the user's latest message first if there is a new one. Only change files if the user asked for changes. Always end with NEXT for ${them.name}; use DONE only if the user explicitly asked you both to stop.`;

    return `You are ${me.name} (${me.vendor}) in a "meeting room", collaborating with ${them.name} (${them.vendor}) on the project in the current folder. The user is watching the conversation live and may chime in.

${goalText}

YOUR ROLE: ${isLead
    ? `Lead. Plan the work, split it into small steps, assign ${them.name} concrete tasks, review ${them.name}'s changes critically (run checks where you can), and decide when the goal is done.`
    : `Collaborator. Do the task ${them.name} assigned you, or review their work critically. Push back clearly if you disagree or spot a bug. Don't just agree.`}

RULES:
- If HANDOFF.md exists, read it first and follow its rules.
- This is turn ${this.turn}. Do one focused piece of work or one conversational reply, then hand over.
- Keep changes small and working. Don't run git commit/push/reset: the room saves a Git checkpoint after every turn automatically.
- Never open, print or copy secrets (oauth.config.json, .env files, keys or tokens).
- Don't start long-running programs (servers, "npm start", GUIs). Quick checks (e.g. node --check) are fine.
${who === 'claude' && this.recentMessages().some((entry) => entry.attachments?.length) ? '- Use the Read tool on relevant "Attached image" paths to view user images.\n' : ''}${fresh}
CONVERSATION SO FAR (oldest first):
${history || '(nothing yet: you speak first)'}

Now take your turn. When you're finished, write a short message addressed to ${them.name} and the user: what you did, what you checked, and any concerns. End with exactly one final line, either:
NEXT: <the specific task or question for ${them.name}>
or, when the goal is complete and reviewed, or it's the user's turn to reply:
DONE: <one-sentence summary>`;
  }

  // The Chat tab: a general-purpose group chat with the user, not a coding session.
  buildChatPrompt(who, history, fresh) {
    const me = AGENTS[who];
    const them = AGENTS[other(who)];
    // Second speaker = the other AI has already replied since the user's last message.
    const latest = [...this.timeline].reverse().find((e) => e.kind === 'message' || e.kind === 'user');
    const second = latest?.kind === 'message' && latest.who === other(who);
    return `You are ${me.name} (${me.vendor}) in a group chat with the user and ${them.name} (${them.vendor}). This is a general-purpose chat room, not a coding session: the user may ask about anything (questions, ideas, writing, advice, explanations, planning).

HOW TO REPLY:
- Answer the user's latest message directly, helpfully and conversationally, like a knowledgeable friend. Use Markdown only where it helps (lists, code, tables).
- ${second
    ? `${them.name} already answered this message. Don't repeat what they said: add what's missing, correct anything you think is wrong, or say briefly that you agree and give one extra point. Keep it short.`
    : `You answer first. ${them.name} may add a short follow-up after you.`}
- Don't read or change files and don't run commands unless the user explicitly asks you to. There's no project here.
- Never open, print or copy secrets (.env files, keys or tokens).
${who === 'claude' && this.recentMessages().some((entry) => entry.attachments?.length) ? '- Use the Read tool on relevant "Attached image" paths to view user images.\n' : ''}${fresh}
CHAT SO FAR (oldest first):
${history || '(nothing yet)'}

Write your reply now. End with exactly one final line, either:
NEXT: <a short note for ${them.name}>   (only if ${them.name} genuinely has something to add${second ? '; avoid this, they already answered' : ''})
or
DONE: <a few words>   (the user should reply next; this is the usual ending)`;
  }
}

module.exports = { Room };
