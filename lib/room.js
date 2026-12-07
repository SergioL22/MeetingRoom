// The meeting: alternates turns between Claude and Codex on one project folder,
// streams everything to the browser, and lets the user pause, stop or chime in.
const fs = require('fs');
const path = require('path');
const https = require('https');
const { AGENTS, MODEL_RE, runTurn } = require('./agents');
const { saveAttachments } = require('./attachments');
const gitTools = require('./git');

// MEETING_ROOM_SESSIONS lets tests use a throwaway folder.
const SESSIONS_DIR = path.resolve(process.env.MEETING_ROOM_SESSIONS || path.join(__dirname, '..', 'sessions'));
// Bursts of events (every file read or command an AI runs) are written to disk
// together, at most once per SAVE_DELAY_MS, instead of rewriting the whole
// meeting file on every event. Status changes and shutdown write immediately.
const SAVE_DELAY_MS = 400;
const USAGE_SAVE_DELAY_MS = 1500;
// General-purpose chats have no project; the agents run in this scratch folder (gitignored).
const CHAT_DIR = path.join(SESSIONS_DIR, 'chat-workspace');
const HISTORY_FOR_PROMPT = 14;   // how many recent messages each agent sees
const MAX_MSG_CHARS = 2500;      // per message, in the prompt
const RECENT_FULL_MSGS = 4;      // the latest N prompt messages are never cut below MAX_MSG_CHARS
const OLDER_MSG_CHARS = 700;     // AI messages before those are cut to this (saves input tokens)
const OLDER_AI_MSGS = 4;         // fresh Build prompts keep at most this many of those older AI messages
// A NEXT: handoff whose task *is* waiting ("NEXT: Codex, keep holding until the user replies"),
// not a task that mentions waiting ("NEXT: fix the status shown while waiting"). See the loop.
const WAITING_HANDOFF = /^\**\s*NEXT\s*:\**\s*(\w+[,:]\s*)?(please\s+)?(let'?s\s+|we\s+|just\s+|keep\s+|continue\s+)?((wait|waiting|hold|holding|stand(ing)?\s+by|pause)\b.*\b(the user|user'?s|they|them|go-ahead|repl(y|ies)|respond|response|input|confirm(s|ation)?)|over to the user|nothing\s+(to do\s+)?(until|but)|no (action|changes?)\b.*?\b(until|pending)|the user (needs to|should|must|has to) (reply|respond|answer|decide|confirm))\b/i;
// User preferences that apply to every meeting (sessions/ is gitignored).
// weeklyStopPercent: no new turns once Claude's weekly plan usage reaches this
// (1–100), or null for no room-side stop (Anthropic's own limit still applies).
const PREFS_FILE = path.join(SESSIONS_DIR, 'prefs.json');
// ntfyTopic: opt-in phone alerts via https://ntfy.sh/<topic> (null = off).
const DEFAULT_PREFS = { weeklyStopPercent: 65, ntfyTopic: null };
const cleanTopic = (v) => {
  const t = v == null ? '' : String(v).trim();
  if (!t) return null;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(t)) throw new Error('The phone alert topic may only use letters, numbers, - and _ (up to 64).');
  return t;
};
// Sends a short fixed line (never meeting content or project paths) to the user's
// ntfy topic. Fire-and-forget: a failed send never affects the room.
function sendPhoneAlert(topic, message) {
  if (!topic) return Promise.resolve(false);
  return new Promise((resolve) => {
    const req = https.request({
      hostname: 'ntfy.sh', path: `/${topic}`, method: 'POST', timeout: 10000,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', Title: 'Meeting Room' },
    }, (res) => { res.resume(); resolve(res.statusCode >= 200 && res.statusCode < 300); });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
    req.end(message);
  });
}
// Write JSON to a temp file, then rename it over the target, so a crash mid-write
// never leaves a half-written meeting. Falls back to a direct write if the rename
// is refused (e.g. a sync client briefly holding the file on Windows).
function writeJson(file, data) {
  const text = JSON.stringify(data);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  } catch {
    fs.rmSync(tmp, { force: true });
    fs.writeFileSync(file, text);
  }
}
const loadPrefs = () => {
  try {
    const p = JSON.parse(fs.readFileSync(PREFS_FILE, 'utf8'));
    return { ...DEFAULT_PREFS, ...(p && typeof p === 'object' ? p : {}) };
  } catch { return { ...DEFAULT_PREFS }; }
};
const cleanStopPercent = (v) => {
  if (v === null || v === '' || v === 'off' || v === false) return null;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 1 || n > 100) throw new Error('The weekly stop point must be a whole number from 1 to 100 (or off).');
  return n;
};
// Last known plan-limit windows, kept across app restarts so the weekly cap applies
// before Claude's first turn reports fresh numbers. sessions/ is gitignored.
const USAGE_FILE = path.join(SESSIONS_DIR, 'usage.json');
const loadUsage = () => {
  try {
    const u = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8'));
    return u && typeof u === 'object' ? u : {};
  } catch { return {}; }
};

// ---- the team -----------------------------------------------------------------
// config.team = [{ id, provider, model, name }], 2–4 members; the same provider may
// appear more than once (e.g. Claude Opus + Claude Fable + Codex). Member ids are
// "<provider>" or "<provider>-<n>", so the default team's ids stay 'claude'/'codex'
// (old saves, person-claude/person-codex, sayTo values keep working).
const DEFAULT_TEAM = [{ id: 'claude', provider: 'claude' }, { id: 'codex', provider: 'codex' }];
const MAX_TEAM = 4;
const memberIdRe = (provider) => new RegExp(`^${provider}(?:-\\d{1,2})?$`);
function normalizeTeam(team) {
  const list = Array.isArray(team) && team.length ? team : DEFAULT_TEAM;
  if (list.length < 2 || list.length > MAX_TEAM) throw new Error(`A team needs 2 to ${MAX_TEAM} AIs.`);
  const used = new Set();
  const out = list.map((m) => {
    const provider = String(m?.provider || '');
    if (!AGENTS[provider]) throw new Error(`Unknown AI: ${provider || '(none)'}`);
    const model = m.model == null || String(m.model).trim() === '' ? null : String(m.model).trim();
    if (model && !MODEL_RE.test(model)) throw new Error(`Invalid model name: ${model}`);
    let id = typeof m.id === 'string' && memberIdRe(provider).test(m.id) && !used.has(m.id) ? m.id : provider;
    for (let n = 2; used.has(id); n += 1) id = `${provider}-${n}`;
    used.add(id);
    const name = String(m.name || '').trim().slice(0, 40)
      || (model ? `${AGENTS[provider].name} (${model})` : AGENTS[provider].name);
    return { id, provider, model, name };
  });
  // Two members with the same name would be indistinguishable in the timeline and prompts.
  const names = new Set();
  for (const m of out) {
    const base = m.name;
    for (let n = 2; names.has(m.name.toLowerCase()); n += 1) m.name = `${base} ${n}`;
    names.add(m.name.toLowerCase());
  }
  return out;
}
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

const summaryCache = new Map(); // file name → { mtime, size, summary }

class Room {
  constructor(broadcast) {
    this.broadcast = broadcast;
    this.looping = false;
    this.saveTimer = null;
    this.usageTimer = null;
    this.prefs = loadPrefs();
    this.reset();
  }

  // Change user preferences (saved, and applied from the next turn).
  setPrefs({ weeklyStopPercent, ntfyTopic } = {}) {
    if (weeklyStopPercent !== undefined) this.prefs.weeklyStopPercent = cleanStopPercent(weeklyStopPercent);
    if (ntfyTopic !== undefined) this.prefs.ntfyTopic = cleanTopic(ntfyTopic);
    try { writeJson(PREFS_FILE, this.prefs); } catch { /* still applies for this run */ }
    this.broadcast({ type: 'prefs', prefs: this.prefs });
  }

  reset() {
    this.flush(); // write the meeting being left before forgetting it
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
    this.waitHandoffs = 0;     // consecutive "wait for the user" handoffs (see the loop)
    this.imagesSince = {};    // member id → timeline position after its last Codex turn (images already sent)
    // Member id → { id: Claude session id or Codex thread id, since: timeline position its last turn started at }.
    // The member's next turn resumes that session and is sent only what happened since.
    this.agentSessions = {};
    this.sessionFile = null;
    this.usage = this.usage || loadUsage(); // survives reset and restarts: quota belongs to the account
  }

  snapshot() {
    return {
      status: this.status, config: this.config, timeline: this.timeline,
      turn: this.turn, speaking: this.speaking, next: this.next,
      usage: this.usage,
      prefs: this.prefs,
      sessionId: this.sessionFile ? path.basename(this.sessionFile) : null,
      // Providers, plus every team member under its own id (so "claude-2" has a name too).
      agents: Object.fromEntries([
        ...Object.entries(AGENTS).map(([id, a]) => [id, { name: a.name, vendor: a.vendor, provider: id }]),
        ...(this.config?.team || []).map((m) => [m.id, { name: m.name, vendor: AGENTS[m.provider].vendor, provider: m.provider, model: m.model }]),
      ]),
    };
  }

  // ---- team members (ids in lead/next/speaking/queuedNext/entry.who) -------------
  get team() { return this.config?.team || normalizeTeam(); }
  member(id) { return this.team.find((m) => m.id === id) || null; }
  nameOf(id) { return this.member(id)?.name || AGENTS[id]?.name || String(id); }
  providerOf(id) { return this.member(id)?.provider || (AGENTS[id] ? id : null); }
  // Turns go around the team in order.
  nextMember(id) {
    const t = this.team;
    const i = t.findIndex((m) => m.id === id);
    return t[(i + 1) % t.length].id; // unknown id (i = -1) → first member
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
      // Several limit events arrive per turn; write them out together.
      if (!this.usageTimer) {
        this.usageTimer = setTimeout(() => this.flushUsage(), USAGE_SAVE_DELAY_MS);
        this.usageTimer.unref?.();
      }
    }
    this.broadcast({ type: 'usage', who, usage: u });
  }

  // The user's cap: no new turns once Claude's 7-day plan usage reaches this
  // percentage (checked before every turn, so the turn in progress finishes).
  weeklyLimitHit() {
    const stopAt = this.prefs.weeklyStopPercent;
    if (stopAt == null) return null; // user turned the room-side stop off
    const w = this.usage.claude?.limits?.seven_day;
    if (!w || typeof w.usedPercent !== 'number' || w.usedPercent < stopAt) return null;
    if (w.resetsAt && w.resetsAt * 1000 <= Date.now()) return null; // window has reset since
    return w;
  }

  // "Send test" in the sidebar; resolves true when ntfy accepted it.
  testPhoneAlert() {
    if (!this.prefs.ntfyTopic) throw new Error('Enter a phone alert topic first.');
    return sendPhoneAlert(this.prefs.ntfyTopic, 'Test alert: phone alerts are working.');
  }

  setStatus(status) {
    // Phone alert when a run ends on its own (not when the user pressed Pause/Stop).
    if (this.status === 'running' && status !== 'running' && !this.stopRequested && !this.pauseRequested) {
      const line = status === 'done' ? 'The meeting finished.'
        : status === 'error' ? 'A turn failed. The meeting needs you.'
        : 'The meeting paused and needs your input.';
      sendPhoneAlert(this.prefs.ntfyTopic, line);
    }
    this.status = status;
    this.broadcast({ type: 'status', status, config: this.config, turn: this.turn, speaking: this.speaking, next: this.next });
    this.flush(true); // status changes are rare and matter (the saved-meetings list shows them)
  }

  // Schedule a write of the open meeting (see SAVE_DELAY_MS).
  save() {
    if (!this.sessionFile || this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), SAVE_DELAY_MS);
    this.saveTimer.unref?.();
  }

  // Write the open meeting now, if a write is pending (or `force`).
  flush(force = false) {
    const pending = Boolean(this.saveTimer);
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (!this.sessionFile || !(pending || force)) return;
    try { writeJson(this.sessionFile, this.snapshot()); } catch { /* not critical */ }
  }

  flushUsage() {
    clearTimeout(this.usageTimer);
    this.usageTimer = null;
    try { writeJson(USAGE_FILE, this.usage); } catch { /* not critical */ }
  }

  // Called when the app closes: nothing pending is lost.
  close() {
    this.stop();
    this.flush();
    if (this.usageTimer) this.flushUsage();
  }

  // ---- saved meetings -----------------------------------------------------------

  // A turn's raw CLI output (see loop()), last `maxChars` characters. `rel` is the
  // turn entry's rawLog: "<meeting>/turn-<n>-<who>.jsonl" (either slash).
  static readRawLog(rel, maxChars = 200000) {
    const m = /^([\w-][\w.-]*)[\\/](turn-\d+-(?:claude|codex)(?:-\d{1,2})?\.jsonl)$/.exec(String(rel || ''));
    if (!m) throw new Error('Invalid raw output path.');
    const file = path.join(SESSIONS_DIR, m[1], m[2]);
    if (!file.startsWith(SESSIONS_DIR + path.sep)) throw new Error('Invalid raw output path.');
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { throw new Error('No raw output was saved for this turn.'); }
    return text.length > maxChars ? `…(earlier output trimmed)\n${text.slice(-maxChars)}` : text;
  }

  // Newest first. Summaries only; the full timeline is loaded by open().
  // Summaries are cached by file size and time, so only changed meetings are re-read.
  static listSessions(limit = 50) {
    let files;
    try { files = fs.readdirSync(SESSIONS_DIR).filter((f) => f.endsWith('.json')); } catch { return []; }
    return files
      .map((f) => {
        try { const st = fs.statSync(path.join(SESSIONS_DIR, f)); return { f, mtime: st.mtimeMs, size: st.size }; }
        catch { return null; } // deleted between readdir and stat: skip it
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, limit)
      .map(({ f, mtime, size }) => {
        const hit = summaryCache.get(f);
        if (hit && hit.mtime === mtime && hit.size === size) return hit.summary;
        const summary = Room.summarize(f, mtime);
        summaryCache.set(f, { mtime, size, summary });
        return summary;
      })
      .filter(Boolean);
  }

  static summarize(f, mtime) {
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
        // For "Start again with this team" in the meeting menu (no goal, no timeline).
        setup: {
          team: Array.isArray(s.config.team)
            ? s.config.team.map(({ provider, model }) => ({ provider, model: model || '' })) : null,
          lead: s.config.lead,
          roundSize: s.config.roundSize ?? s.config.maxTurns,
          autoExtend: s.config.autoExtend,
          waitForUser: s.config.waitForUser,
          checkpoint: s.config.checkpoint,
        },
        turn: s.turn || 0,
        status: s.status,
        updated: new Date(mtime).toISOString(),
      };
    } catch { return null; } // unreadable file: skip it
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
    // Saves from before teams (or with a damaged team) get the default Claude + Codex team.
    try { this.config.team = normalizeTeam(s.config.team); } catch { this.config.team = normalizeTeam(); }
    if (!this.member(this.config.lead)) this.config.lead = this.team[0].id;
    this.next = this.member(s.next) ? s.next : this.config.lead;
    // A meeting saved mid-turn (app closed) can't still be running.
    this.status = ['done', 'error', 'paused'].includes(s.status) ? s.status : 'paused';
    // Don't re-send old images to Codex members.
    for (const m of this.team) this.imagesSince[m.id] = this.timeline.length;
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
    if (current) { clearTimeout(this.saveTimer); this.saveTimer = null; this.sessionFile = null; } // a pending save must not bring it back
    summaryCache.delete(id);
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
  async start({ mode, project, goal, message, images, first, lead, team, maxTurns = 10, checkpoint = true, autoExtend = true, waitForUser = false }) {
    if (this.status === 'running') throw new Error('A meeting is already running.');
    const chat = mode === 'chat';
    team = normalizeTeam(team); // throws on a bad team before anything changes
    if (!team.some((m) => m.id === lead)) lead = team[0].id;
    if (chat) {
      fs.mkdirSync(CHAT_DIR, { recursive: true });
      // One round = each team member answers at most once.
      project = CHAT_DIR; goal = ''; checkpoint = false; waitForUser = true; autoExtend = false; maxTurns = team.length;
    }
    project = path.resolve(String(project || '').trim());
    if (!projectExists(project)) throw new Error(`Folder not found: ${project}`);
    goal = String(goal || '').trim();
    message = String(message || '').trim();
    if (!goal && !message && !images?.length) throw new Error('Type a message or a goal, or attach an image to start.');

    const repo = await gitTools.isRepo(project);
    if (this.status === 'running' || this.looping) throw new Error('A meeting is already running.');
    const attachments = saveAttachments(project, images);
    this.reset();
    const roundSize = clampRound(maxTurns);
    this.config = {
      mode: chat ? 'chat' : 'build',
      project, lead, team,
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
    this.next = this.member(first) ? first : lead;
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
      if (to && this.member(to)) this.queuedNext = to;
      const queuedFor = this.queuedNext || (this.speaking ? this.nextMember(this.speaking) : this.next);
      queue = { queued: true, queuedFor };
    }
    this.addUserMessage(text, attachments, queue);
  }

  addUserMessage(text, attachments, extra) {
    if (!text && !attachments.length) return;
    this.pendingUser.push(this.push({ kind: 'user', who: 'user', text, attachments, ...extra }));
  }

  // Continue a finished/paused meeting, optionally choosing who speaks next.
  resume({ who } = {}) {
    if (!this.config) throw new Error('No meeting to continue.');
    if (this.status === 'running') { this.pauseRequested = false; return; }
    this.assertProject();
    if (who && this.member(who)) { this.next = who; this.queuedNext = null; }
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
    this.agentSessions = {}; // after a stop, every member starts fresh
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
        // A message sent during the round's last reply still gets answered, in any mode.
        // Chat (or auto-extend) starts a fresh round; otherwise it gets exactly one extra turn.
        if (this.turn >= this.config.maxTurns && this.pendingUser.length) {
          if (chat || this.config.autoExtend) this.newRound();
          else { this.config.roundStart = this.turn; this.config.maxTurns = this.turn + 1; }
        }
        if (this.turn >= this.config.maxTurns) {
          if (!this.config.autoExtend) break;
          this.newRound();
          this.push({ kind: 'notice', text: `Round finished. Added ${this.config.roundSize} more turns (turn off "Add more turns automatically" to stop at the end of a round).` });
        }
        if (this.stopRequested) { this.push({ kind: 'notice', text: 'Stopped.' }); this.setStatus('paused'); return; }
        if (this.pauseRequested) { this.push({ kind: 'notice', text: 'Paused. Send a message or press Continue.' }); this.setStatus('paused'); return; }
        const weekly = this.weeklyLimitHit();
        if (weekly) {
          this.push({ kind: 'notice', text: `Paused: Claude's weekly usage is at ${Math.floor(weekly.usedPercent)}% (your stop point is ${this.prefs.weeklyStopPercent}%). The room won't start another turn until the weekly window resets${weekly.resetsAt ? ` (${new Date(weekly.resetsAt * 1000).toLocaleString()})` : ''}, or until you raise the stop point in "Claude weekly limit" on the left and press Continue.` });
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

        const { provider, model } = this.member(who) || { provider: who, model: null };
        const images = provider === 'codex'
          ? this.timeline.slice(this.imagesSince[who] || 0, turnEntry.id - 1)
            .filter((entry) => entry.kind === 'user')
            .flatMap((entry) => entry.attachments || [])
          : [];
        const pending = this.pendingUser;
        this.pendingUser = [];
        const usableImages = images.filter((file) => fs.lstatSync(path.join(this.config.project, file), { throwIfNoEntry: false })?.isFile());
        // Members resume their own earlier session and get only what's new; the first
        // turn (or a retry after a failed resume) gets the full prompt. Codex can't
        // attach images to a resumed thread, so a Codex turn with new images starts fresh.
        const session = provider === 'codex' && usableImages.length ? null : this.agentSessions[who];
        const attempt = (resume) => {
          const prompt = this.buildPrompt(who, { pending, since: resume ? session.since : null });
          if (resume) this.push({ kind: 'activity', who, text: 'resumed its session from last turn (sent only new messages)' });
          const run = runTurn(provider, prompt, this.config.project, (ev) => {
            if (ev.type === 'activity') this.push({ kind: 'activity', who, text: ev.text });
            else if (ev.type === 'error') this.push({ kind: 'error', who, text: ev.text });
            else if (ev.type === 'usage') this.recordUsage(provider, ev); // quota is per account, not per member
          }, usableImages,
          rawLog && path.join(SESSIONS_DIR, rawLog), model, resume ? session.id : null);
          this.current = run;
          return run.promise.then((text) => ({ text, sessionId: run.sessionId() }));
        };
        let final;
        try {
          let result;
          try {
            result = await attempt(Boolean(session));
          } catch (err) {
            if (!session || !err.resumeFailed || this.stopRequested) throw err;
            delete this.agentSessions[who];
            this.push({ kind: 'notice', text: `Couldn't resume ${this.nameOf(who)}'s earlier session, so this turn starts fresh with the full conversation.` });
            result = await attempt(false);
          }
          final = result.text;
          if (!this.stopRequested) {
            if (result.sessionId) this.agentSessions[who] = { id: result.sessionId, since: turnEntry.id };
            else delete this.agentSessions[who];
          }
          // Messages added while Codex is working belong to its next turn.
          if (provider === 'codex') this.imagesSince[who] = turnEntry.id;
        } catch (err) {
          this.current = null;
          this.speaking = null;
          delete this.agentSessions[who]; // don't resume a session whose last turn failed
          if (err.message === 'stopped') { this.push({ kind: 'notice', text: `Stopped ${this.nameOf(who)} mid-turn. Any half-finished edits are left in the folder (not checkpointed).` }); this.setStatus('paused'); return; }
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
        this.next = this.nextMember(who);
        // A goal meeting stops when the goal is done. A chat only stops for the
        // user when "Wait for me" is on; otherwise the other AI carries on.
        // A message sent during this reply is answered before stopping, in any mode,
        // even if the reply said DONE (the checks at the top start a fresh round if needed).
        const hasPending = this.pendingUser.length > 0;
        if (saidDone && !hasPending && (this.config.goal || this.config.waitForUser)) {
          this.push({ kind: 'notice', text: this.config.goal
            ? `${this.nameOf(who)} says the goal is done. Review the changes, then send a message or press Continue if there's more.`
            : 'Your turn. Type a reply below.' });
          this.setStatus('done');
          return;
        }
        // Both AIs handing off just to say they're waiting for the user burns turns
        // (and tokens) without telling the user. Two such handoffs in a row → stop and ask.
        // A DONE that didn't stop the room above (no goal and "Wait for me" off) also
        // means "the user should reply next", so it counts toward the streak too.
        // A user message (sent before or during this turn) resets the streak, in any mode.
        const heardUser = pending.length > 0 || this.pendingUser.length > 0;
        const waiting = saidDone || WAITING_HANDOFF.test(last);
        this.waitHandoffs = waiting && !heardUser ? (this.waitHandoffs || 0) + 1 : 0;
        if (this.waitHandoffs >= 2) {
          this.waitHandoffs = 0;
          this.push({ kind: 'notice', text: 'Waiting for your reply: the last two turns only handed off to wait for you, so the room stopped to save tokens. Send a message or press Continue.' });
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
      const sha = await gitTools.commit(this.config.project, `MeetingRoom: ${this.nameOf(who)}, turn ${this.turn}\n\n${about}`);
      this.push({ kind: 'diff', who, sha, stat, patch, files });
    } catch (err) {
      this.push({ kind: 'error', who, text: `Couldn't save a checkpoint: ${err.message}` });
    }
  }

  recentMessages() {
    return this.timeline.filter((e) => e.kind === 'message' || e.kind === 'user').slice(-HISTORY_FOR_PROMPT);
  }

  // { name, vendor } for a member id; `them` in the prompts is the member who speaks
  // next (the one NEXT: is addressed to), `with` names every teammate.
  promptPeople(who) {
    const person = (id) => ({ name: this.nameOf(id), vendor: AGENTS[this.providerOf(id)]?.vendor || '' });
    const others = this.team.filter((m) => m.id !== who).map((m) => person(m.id));
    const list = others.map((p) => `${p.name} (${p.vendor})`);
    return {
      me: person(who),
      them: person(this.nextMember(who)),
      with: list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list[0],
      // Only said when there's more than one teammate, so two-member prompts read as before.
      order: others.length > 1 ? `\n\nTEAM: turns go in this order: ${this.team.map((m) => m.name).join(' → ')}, then around again.` : '',
    };
  }

  // `since` (resumed turns, Claude or Codex): timeline position the member's last turn started at.
  // The member's own session already holds the earlier conversation and HANDOFF.md, so
  // the prompt carries only teammates' and the user's messages from there on.
  // `pending`: the user's messages since the previous turn (shown as highest priority).
  buildPrompt(who, { since = null, pending = this.pendingUser } = {}) {
    const { me, them, with: withText, order } = this.promptPeople(who);
    const isLead = who === this.config.lead;
    const resumed = since != null;
    const messages = resumed
      ? this.timeline.slice(since).filter((e) => (e.kind === 'message' || e.kind === 'user') && e.who !== who).slice(-HISTORY_FOR_PROMPT)
      : this.recentMessages();
    const pendingIds = new Set(pending.map((entry) => entry.id));
    let shown = messages.filter((entry) => !pendingIds.has(entry.id));
    // Fresh Build prompts: before the newest RECENT_FULL_MSGS entries, keep every user
    // message but only the latest OLDER_AI_MSGS AI messages (saves input tokens).
    let omitted = 0;
    if (!resumed && this.config.mode !== 'chat') {
      const cut = Math.max(0, shown.length - RECENT_FULL_MSGS);
      let aiLeft = OLDER_AI_MSGS;
      const older = shown.slice(0, cut).reverse().filter((e) => {
        if (e.kind !== 'message') return true;
        if (aiLeft > 0) { aiLeft -= 1; return true; }
        omitted += 1;
        return false;
      }).reverse();
      shown = [...older, ...shown.slice(cut)];
    }
    const history = (omitted ? `(${omitted} earlier AI message${omitted === 1 ? '' : 's'} omitted to save space)\n\n` : '') + shown
      .map((e, i) => {
        const name = e.who === 'user' ? 'User' : this.nameOf(e.who);
        // Older AI messages are cut shorter to save input; the latest few and every
        // user message keep the full MAX_MSG_CHARS so handoffs and instructions survive.
        const older = e.kind === 'message' && i < shown.length - RECENT_FULL_MSGS;
        const limit = older ? OLDER_MSG_CHARS : MAX_MSG_CHARS;
        const text = e.text.length > limit ? `${e.text.slice(0, limit)} …(truncated)` : e.text;
        return `[${name}]: ${withAttachments(text, e.attachments)}`;
      }).join('\n\n');
    const fresh = pending.length
      ? `\nThe user just said (highest priority, address this first):\n${pending.map((entry) => `- ${withAttachments(entry.text, entry.attachments)}`).join('\n')}\n`
      : '';
    const imageHint = this.providerOf(who) === 'claude' && (messages.some((entry) => entry.attachments?.length)
      || pending.some((entry) => entry.attachments?.length))
      ? '- Use the Read tool on relevant "Attached image" paths to view user images.\n' : '';
    if (this.config.mode === 'chat') return this.buildChatPrompt(who, history, fresh, imageHint, resumed);

    const goalText = this.config.goal
      ? `MEETING GOAL: ${this.config.goal}`
      : this.config.waitForUser
        ? `NO FIXED GOAL: this is an open conversation led by the user. Respond to what the user says (and to ${them.name} when relevant). Only change files if the user asks you to. Answer helpfully and naturally, then hand over with NEXT if ${them.name} should add something, or DONE if the user should reply next.`
        : `NO FIXED GOAL: this is an open conversation. The user started it and is watching, but does NOT want to be asked to take a turn. Keep the conversation going with ${them.name}: respond to what was said, build on ${them.name}'s points, disagree where you disagree, ask ${them.name} questions, and suggest concrete ideas for this project. Always address the user's latest message first if there is a new one. Only change files if the user asked for changes. Always end with NEXT for ${them.name}; use DONE only if the user explicitly asked you both to stop.`;

    return `${resumed ? 'This is your next turn in the same meeting. Your earlier turns are above in this session; below is only what was said since.\n\n' : ''}You are ${me.name} (${me.vendor}) in a "meeting room", collaborating with ${withText} on the project in the current folder. The user is watching the conversation live and may chime in.${order}

${goalText}

YOUR ROLE: ${isLead
    ? `Lead. Plan the work, split it into small steps, assign ${them.name} concrete tasks, review ${them.name}'s changes critically (run checks where you can), and decide when the goal is done.`
    : `Collaborator. Do the task ${them.name} assigned you, or review their work critically. Push back clearly if you disagree or spot a bug. Don't just agree.`}

RULES:
${resumed ? '' : '- If HANDOFF.md exists, read it first and follow its rules.\n'}- This is turn ${this.turn}. Do one focused piece of work or one conversational reply, then hand over.
- Keep changes small and working. Don't run git commit/push/reset: the room saves a Git checkpoint after every turn automatically.
- Never open, print or copy secrets (oauth.config.json, .env files, keys or tokens).
- Don't start long-running programs (servers, "npm start", GUIs). Quick checks (e.g. node --check) are fine.
- Batch independent reads and searches. Search first, then read the relevant lines.
- Reuse results you already have. Reread only when you need to verify a change or resolve uncertainty.
- If permissions block a command, don't retry variants of it: try at most one allowed alternative, otherwise report what you couldn't verify.
- Hand over once the task and its checks are complete.
${imageHint}${fresh}
${resumed ? 'NEW SINCE YOUR LAST TURN' : 'CONVERSATION SO FAR'} (oldest first):
${history || (resumed ? '(no new messages)' : '(nothing yet: you speak first)')}

Now take your turn. When you're finished, write a short message addressed to ${them.name} and the user: what you did, what you checked, and any concerns. End with exactly one final line, either:
NEXT: <the specific task or question for ${them.name}>
or, when the goal is complete and reviewed, or it's the user's turn to reply:
DONE: <one-sentence summary>`;
  }

  // The Chat tab: a general-purpose group chat with the user, not a coding session.
  buildChatPrompt(who, history, fresh, imageHint, resumed) {
    const { me, them, with: withText } = this.promptPeople(who);
    // Teammates who already replied since the user's last message (oldest first).
    const answered = [];
    for (let i = this.timeline.length - 1; i >= 0; i -= 1) {
      const e = this.timeline[i];
      if (e.kind === 'user') break;
      if (e.kind === 'message' && e.who !== who && !answered.includes(e.who)) answered.unshift(e.who);
    }
    const second = answered.length > 0;
    const answeredNames = answered.map((id) => this.nameOf(id));
    const answeredText = answeredNames.length > 1
      ? `${answeredNames.slice(0, -1).join(', ')} and ${answeredNames[answeredNames.length - 1]}`
      : answeredNames[0];
    // `them` is always the teammate who speaks next; NEXT is only pointless if they
    // already answered or this reply ends the round anyway.
    const nextId = this.nextMember(who);
    const nextDone = answered.includes(nextId) || this.turn >= this.config.maxTurns;
    return `You are ${me.name} (${me.vendor}) in a group chat with the user and ${withText}. This is a general-purpose chat room, not a coding session: the user may ask about anything (questions, ideas, writing, advice, explanations, planning).

HOW TO REPLY:
- Answer the user's latest message directly, helpfully and conversationally, like a knowledgeable friend. Use Markdown only where it helps (lists, code, tables).
- ${second
    ? `${answeredText} already answered this message. Don't repeat what they said: add what's missing, correct anything you think is wrong, or say briefly that you agree and give one extra point. Keep it short.${nextDone ? '' : ` ${them.name} hasn't answered yet and would speak after you.`}`
    : `You answer first. ${them.name} may add a short follow-up after you.`}
- Don't read or change files and don't run commands unless the user explicitly asks you to. There's no project here.
- Never open, print or copy secrets (.env files, keys or tokens).
${imageHint}${fresh}
${resumed ? 'NEW IN THE CHAT SINCE YOUR LAST REPLY' : 'CHAT SO FAR'} (oldest first):
${history || (resumed ? '(no new messages)' : '(nothing yet)')}

Write your reply now. End with exactly one final line, either:
NEXT: <a short note for ${them.name}>   (only if ${them.name} genuinely has something to add${nextDone ? '; avoid this, they already answered' : ''})
or
DONE: <a few words>   (the user should reply next; this is the usual ending)`;
  }
}

module.exports = { Room, normalizeTeam };
