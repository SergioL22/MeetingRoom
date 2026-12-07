const TOKEN = document.querySelector('meta[name="room-token"]').content;
const $ = (s) => document.querySelector(s);

// ---- appearance: theme (system/dark/light) + accent, saved per window in localStorage ----
const THEMES = ['system', 'dark', 'light'];
const ACCENTS = ['violet', 'teal', 'rose', 'amber'];
const systemLight = window.matchMedia('(prefers-color-scheme: light)');
function readPref(key, allowed) {
  try { const v = localStorage.getItem(key); return allowed.includes(v) ? v : allowed[0]; } catch { return allowed[0]; }
}
function applyAppearance() {
  const theme = readPref('mr.theme', THEMES);
  const accent = readPref('mr.accent', ACCENTS);
  const light = theme === 'light' || (theme === 'system' && systemLight.matches);
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  if (accent === 'violet') delete document.documentElement.dataset.accent;
  else document.documentElement.dataset.accent = accent;
  return { theme, accent };
}
applyAppearance(); // before the first render, to keep the flash short
systemLight.addEventListener('change', applyAppearance);
const NAMES = { claude: 'Claude', codex: 'Codex', user: 'You' };
const LETTER = { claude: 'C', codex: 'G', user: 'You' };
const PROVIDERS = { claude: 'Anthropic', codex: 'OpenAI' };
// Original line-art glyph per provider (not vendor logos): a pen nib for Claude, a prompt for Codex.
// Unknown providers fall back to their letter, so new AIs still get an avatar.
const GLYPHS = {
  claude: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l6 7-6 11-6-11z"/><path d="M12 3v7"/><circle cx="12" cy="11.5" r="1.6"/></svg>',
  codex: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7.5l5 4.5-5 4.5"/><path d="M12.5 17h6.5"/></svg>',
};
// Avatar for a roster member; "claude-2" style ids get a small roster number so two
// members on the same provider/model stay distinguishable.
function avatarHtml({ id, provider }, extraClass = '') {
  const num = /-(\d+)$/.exec(id || '')?.[1];
  return `<div class="avatar ${provider || ''} ${extraClass}" aria-hidden="true">${GLYPHS[provider] || esc(LETTER[provider] || '?')}${num ? `<span class="avatar-num">${num}</span>` : ''}</div>`;
}
// Readable model badge text; a blank model means the CLI picked its own default.
function modelLabel(provider, model) {
  if (!model) return 'Default';
  return TEAM_MODELS[provider]?.find(([v]) => v === model)?.[1] || model;
}
const DEFAULT_TEAM = Object.keys(PROVIDERS).map((provider) => ({
  id: provider, provider, name: NAMES[provider],
}));

// Whimsical words for what an agent is up to. Shown in the "working" labels;
// the step list underneath keeps the plain facts ("read app.js", "ran: ...").
const QUIRKY = {
  think: ['Cogitating', 'Ruminating', 'Yapping', 'Pontificating', 'Sesquipedalianizing', 'Musing', 'Philosophizing'],
  read: ['Perusing', 'Scrutinizing', 'Skimming', 'Squinting', 'Devouring'],
  edit: ['Scribbling', 'Tinkering', 'Finagling', 'Wordsmithing', 'Bedazzling'],
  search: ['Spelunking', 'Rummaging', 'Sleuthing', 'Ferreting', 'Truffle-hunting'],
  run: ['Conjuring', 'Incanting', 'Wrangling', 'Abracadabra-ing'],
  any: ['Yapping', 'Sesquipedalianizing', 'Noodling', 'Percolating', 'Discombobulating', 'Flibbertigibbeting',
    'Confabulating', 'Hullaballooing', 'Shenaniganing', 'Kerfuffling', 'Galumphing', 'Moseying', 'Bamboozling'],
};
function stepKind(stepText) {
  const t = String(stepText || '');
  return t.startsWith('💭') ? 'think' : /^read\b/.test(t) ? 'read'
    : /^(edited|wrote|created|deleted)\b/.test(t) ? 'edit' : /^(searched|looked for)\b/.test(t) ? 'search'
      : /^(ran|command failed)\b/.test(t) ? 'run' : 'any';
}
function quirkyVerb(stepText) {
  const pool = QUIRKY[stepKind(stepText)];
  return pool[Math.floor(Math.random() * pool.length)];
}

let state = { status: 'idle', config: null, timeline: [], turn: 0, speaking: null, next: null, sessionId: null };
let roomMode = 'build';
let receivedSnapshot = false;
const modeOf = (record) => record?.mode === 'chat' ? 'chat' : 'build';
const isCurrentRoom = () => Boolean(state.config) && modeOf(state.config) === roomMode;

function activeTeam() {
  return state.config?.team || DEFAULT_TEAM;
}

function nameOf(id) {
  return activeTeam().find((member) => member.id === id)?.name
    || (!state.config?.team && state.agents?.[id]?.name) || NAMES[id] || id;
}

function nextMember(id) {
  const team = activeTeam();
  return team[(team.findIndex((member) => member.id === id) + 1) % team.length].id;
}
let openActivity = null; // { who, el, list, count } for the turn in progress
let turnFileSummary = null;
let meetingsRequest = 0;
let openingMeeting = false;

// ---- API -------------------------------------------------------------------

const OFFLINE = 'The Meeting Room isn\'t running anymore (its window or terminal was closed). Open it again from the "Meeting Room" shortcut on your Desktop or Start menu.';

async function api(path, body, method = 'POST') {
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Room-Token': TOKEN },
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    });
  } catch {
    setOffline(true);
    throw new Error(OFFLINE);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
  return json;
}

// A banner across the top when the room's server can't be reached.
function setOffline(off) {
  let bar = document.querySelector('#offlineBar');
  if (off && !bar) {
    bar = document.createElement('div');
    bar.id = 'offlineBar';
    bar.className = 'offline-bar';
    bar.textContent = OFFLINE;
    document.body.prepend(bar);
  } else if (!off && bar) bar.remove();
}

function showRestartBanner(files) {
  const needsRestart = files.some((file) =>
    /^(?:(?:server|desktop|menu)\.js$|lib[\\/])/i.test(file));
  if (!needsRestart || $('#restartBar')) return;

  const bar = el(`<div class="restart-bar" id="restartBar">
    <span role="status"><strong>Restart needed</strong> — fully close and reopen Meeting Room.</span>
    <button type="button">Dismiss</button>
  </div>`);
  bar.querySelector('button').addEventListener('click', () => bar.remove());
  $('.topbar').after(bar);
}

function connect() {
  const es = new EventSource(`/api/events?token=${encodeURIComponent(TOKEN)}`);
  // EventSource retries by itself; show the banner while it can't connect.
  es.onerror = () => setOffline(true);
  es.onopen = () => setOffline(false);
  es.onmessage = (e) => {
    const ev = JSON.parse(e.data);
    if (ev.type === 'snapshot') {
      state = ev.state;
      if (state.config && !receivedSnapshot) roomMode = modeOf(state.config);
      receivedSnapshot = true;
      renderAll();
    }
    else if (ev.type === 'entry') {
      const startsTimeline = ev.entry.id === 1;
      if (startsTimeline) state.timeline = [];
      state.timeline.push(ev.entry);
      if (startsTimeline) renderAll();
      else if (isCurrentRoom()) {
        renderEntry(ev.entry, true);
        if (ev.entry.kind === 'user' || ev.entry.kind === 'message') refreshTranscriptSearch();
      }
      if (ev.entry.queued || ev.entry.kind === 'turn') renderChrome();
      else if (ev.entry.kind === 'message') renderTaskStrip(isCurrentRoom());
    }
    else if (ev.type === 'status') {
      const wasCurrent = isCurrentRoom();
      notifyRunEnded(state.status, ev.status, ev.config);
      Object.assign(state, { status: ev.status, config: ev.config, turn: ev.turn, speaking: ev.speaking, next: ev.next });
      if (state.status !== 'running') closeActivity();
      if (wasCurrent !== isCurrentRoom() || !isCurrentRoom()) renderAll();
      else renderChrome();
    }
    else if (ev.type === 'usage' && Object.hasOwn(PROVIDERS, ev.who)) {
      state.usage ??= {};
      state.usage[ev.who] = ev.usage;
      renderUsage(ev.who);
      if (ev.who === 'claude') renderPrefs();
    }
    else if (ev.type === 'prefs') {
      state.prefs = ev.prefs;
      renderPrefs();
      renderUsage('claude');
    }
    if (ev.type === 'snapshot' || ev.type === 'status') {
      updateMeetingButtons();
      refreshMeetings();
    }
  };
}

// ---- desktop notification when a run ends -------------------------------------
// Electron shows these as Windows toasts. Skipped when the user pressed Pause/Stop.

let userHalted = false;

function notifyRunEnded(before, after, config) {
  if (after === 'running') { userHalted = false; return; }
  if (before !== 'running' || userHalted || typeof Notification !== 'function') return;
  // The room pushes its closing notice just before the status change, so reuse it.
  const last = state.timeline[state.timeline.length - 1];
  const body = last?.kind === 'notice' && last.text ? last.text
    : after === 'error' ? 'The meeting stopped with an error.'
    : `${modeOf(config) === 'chat' ? 'Chat' : 'Meeting'} finished. Your turn.`;
  try {
    const n = new Notification('Meeting Room', { body, silent: false });
    n.onclick = () => window.focus();
  } catch { /* notifications unavailable: ignore */ }
}

// ---- saved meetings ----------------------------------------------------------

const meetingDates = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

function relativeMeetingDate(updated) {
  const seconds = (Date.parse(updated) - Date.now()) / 1000;
  if (!Number.isFinite(seconds)) return '';
  const units = [['year', 31536000], ['month', 2592000], ['day', 86400], ['hour', 3600], ['minute', 60]];
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) return meetingDates.format(Math.trunc(seconds / size), unit);
  }
  return meetingDates.format(0, 'second');
}

function updateMeetingButtons() {
  for (const button of $('#meetingList').querySelectorAll('.meeting-item')) {
    const current = button.dataset.id === state.sessionId;
    button.setAttribute('aria-current', String(current));
    button.disabled = state.status === 'running' || openingMeeting || current;
  }
  // Any meeting can be deleted except the one that's running.
  for (const button of $('#meetingList').querySelectorAll('.meeting-delete')) {
    button.disabled = openingMeeting || (state.status === 'running' && button.dataset.id === state.sessionId);
  }
  for (const button of $('#meetingList').querySelectorAll('.meeting-reuse')) {
    button.disabled = openingMeeting || state.status === 'running';
  }
}

async function refreshMeetings() {
  const request = ++meetingsRequest;
  const status = $('#meetingStatus');
  try {
    const { sessions: saved, current } = await api('sessions', undefined, 'GET');
    if (request !== meetingsRequest) return;
    const sessions = saved.filter((meeting) => modeOf(meeting) === roomMode);
    // Status events omit sessionId when starting a new meeting.
    state.sessionId = current;
    const list = $('#meetingList');
    const focused = list.contains(document.activeElement) ? document.activeElement : null;
    list.replaceChildren(...sessions.map((meeting, index) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'meeting-item';
      button.dataset.id = meeting.id;
      const title = document.createElement('span');
      title.textContent = meeting.title;
      button.title = meeting.title;
      const meta = document.createElement('span');
      meta.className = 'meeting-meta';
      const project = roomMode === 'build' && meeting.project?.split(/[\\/]/).filter(Boolean).pop();
      meta.textContent = [project, `${meeting.turn} ${meeting.turn === 1 ? 'turn' : 'turns'}`, relativeMeetingDate(meeting.updated)]
        .filter(Boolean).join(' · ');
      button.append(title, meta);
      button.addEventListener('click', () => openMeeting(meeting));
      const options = document.createElement('button');
      options.type = 'button';
      options.className = 'meeting-options';
      options.dataset.id = meeting.id;
      options.textContent = '\u22ef'; // centered three dots (\u22ef), not the baseline ellipsis
      options.title = 'Meeting options';
      options.setAttribute('aria-label', `Options for ${meeting.title}`);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'meeting-delete hidden';
      remove.dataset.id = meeting.id;
      remove.id = `meeting-menu-${index}`;
      options.setAttribute('aria-controls', remove.id);
      remove.textContent = 'Delete meeting';
      remove.setAttribute('aria-label', `Delete meeting: ${meeting.title}`);
      let setExpanded = (expanded) => {
        options.setAttribute('aria-expanded', String(expanded));
        remove.classList.toggle('hidden', !expanded);
      };
      setExpanded(false);
      options.addEventListener('click', () => setExpanded(remove.classList.contains('hidden')));
      item.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || remove.classList.contains('hidden')) return;
        setExpanded(false);
        options.focus();
      });
      // Close the menu when focus or a click moves anywhere outside this row.
      item.addEventListener('focusout', (event) => {
        if (!item.contains(event.relatedTarget)) setExpanded(false);
      });
      remove.addEventListener('click', () => {
        setExpanded(false);
        options.focus();
        deleteMeeting(meeting);
      });
      // "Start again with this team": Build meetings only, and only if the server sent the setup
      // (needs a restart after the lib/room.js change).
      const reuse = document.createElement('button');
      reuse.type = 'button';
      reuse.className = 'meeting-reuse hidden';
      reuse.id = `meeting-reuse-${index}`;
      reuse.textContent = 'Start again with this team';
      reuse.setAttribute('aria-label', `Start a new meeting with the team from: ${meeting.title}`);
      const canReuse = roomMode === 'build' && Array.isArray(meeting.setup?.team);
      if (canReuse) options.setAttribute('aria-controls', `${reuse.id} ${remove.id}`);
      reuse.addEventListener('click', () => {
        setExpanded(false);
        options.focus();
        reuseMeetingSetup(meeting);
      });
      const setExpandedBase = setExpanded;
      setExpanded = (expanded) => {
        setExpandedBase(expanded);
        reuse.classList.toggle('hidden', !expanded || !canReuse);
      };
      setExpanded(false);
      item.className = 'meeting-row';
      item.append(button, options, reuse, remove);
      return item;
    }));
    status.textContent = sessions.length ? '' : 'No saved meetings yet.';
    status.classList.toggle('hidden', Boolean(sessions.length));
    updateMeetingButtons();
    if (focused) {
      const selector = focused.matches('.meeting-item') ? '.meeting-item' : '.meeting-options';
      Array.from(list.querySelectorAll(selector))
        .find((button) => button.dataset.id === focused.dataset.id)?.focus();
    }
  } catch (err) {
    if (request !== meetingsRequest) return;
    status.textContent = err.message;
    status.classList.remove('hidden');
  }
}

// Prefills the Build setup form from a past meeting: project, team + models, lead and round
// settings. The goal is left empty on purpose; a meeting that is open (but not running) is
// closed first via "new", the same as the New meeting button.
let focusReusedGoal = false;
async function reuseMeetingSetup(meeting) {
  const s = meeting.setup;
  if (!s || openingMeeting || state.status === 'running') return;
  const team = (s.team || []).filter((m) => Object.hasOwn(TEAM_PROVIDERS, m?.provider))
    .map((m) => ({ provider: m.provider, model: String(m.model || '') }));
  if (team.length < TEAM_MIN || team.length > TEAM_MAX) return;
  try {
    if (state.config) await api('new');
  } catch (err) { alert(err.message); return; }
  selectRoomMode('build');
  setupTeam = team;
  const leadIndex = setupTeamMembers().findIndex(({ id }) => id === s.lead);
  leadRow = setupTeam[Math.max(0, leadIndex)];
  const f = $('#setup');
  if (meeting.project) f.project.value = meeting.project;
  f.goal.value = '';
  if (Number.isFinite(s.roundSize)) f.maxTurns.value = s.roundSize;
  if (typeof s.autoExtend === 'boolean') f.autoExtend.checked = s.autoExtend;
  if (typeof s.waitForUser === 'boolean') f.waitForUser.checked = s.waitForUser;
  if (typeof s.checkpoint === 'boolean') f.checkpoint.checked = s.checkpoint;
  $('#setupError').textContent = '';
  focusReusedGoal = true;
  teamChanged(true);
}

async function openMeeting(meeting) {
  const { id } = meeting;
  if (state.status === 'running' || openingMeeting || id === state.sessionId) return;
  openingMeeting = true;
  updateMeetingButtons();
  try {
    await api('open', { id });
    selectRoomMode(modeOf(meeting));
  } catch (err) {
    alert(err.message);
  } finally {
    openingMeeting = false;
    updateMeetingButtons();
  }
}

// In-app confirm box (replaces the native Windows confirm() so it matches the theme).
// Resolves true for OK, false for Cancel / Escape / clicking the backdrop.
function confirmDialog({ title, message, detail = '', okLabel = 'OK', danger = false }) {
  return new Promise((resolve) => {
    const returnFocus = document.activeElement;
    const dlg = document.createElement('dialog');
    dlg.className = 'confirm-dialog';
    dlg.setAttribute('aria-labelledby', 'confirmTitle');
    dlg.setAttribute('aria-describedby', 'confirmMessage');
    dlg.innerHTML = `<form method="dialog">
      <h2 id="confirmTitle">${esc(title)}</h2>
      <p id="confirmMessage">${esc(message)}</p>
      ${detail ? `<p class="confirm-detail">${esc(detail)}</p>` : ''}
      <div class="confirm-actions">
        <button value="cancel" type="submit">Cancel</button>
        <button value="ok" type="submit" class="${danger ? 'danger-solid' : 'primary'}">${esc(okLabel)}</button>
      </div>
    </form>`;
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close('cancel'); }); // backdrop
    dlg.addEventListener('close', () => {
      const ok = dlg.returnValue === 'ok';
      dlg.remove();
      if (returnFocus && document.contains(returnFocus)) returnFocus.focus();
      resolve(ok);
    });
    document.body.append(dlg);
    dlg.showModal();
    dlg.querySelector('button[value="cancel"]').focus(); // safe default for destructive actions
  });
}

async function deleteMeeting(meeting) {
  const current = meeting.id === state.sessionId;
  const ok = await confirmDialog({
    title: 'Delete meeting?',
    message: `"${meeting.title}" will be removed from Meeting History. This can't be undone.`,
    detail: current ? 'This is the open meeting, so the room will be cleared.' : '',
    okLabel: 'Delete',
    danger: true,
  });
  if (!ok) return;
  try {
    await api('delete', { id: meeting.id });
  } catch (err) {
    alert(err.message === 'Unknown endpoint'
      ? 'Fully close and reopen Meeting Room, then try deleting the meeting again.'
      : err.message);
  }
  refreshMeetings();
}

// ---- tiny, safe markdown ----------------------------------------------------

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function inline(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'); // drop link targets (often local file paths)
}
function markdown(text) {
  const out = [];
  const parts = String(text).split(/```[\w-]*\n?/);
  parts.forEach((part, i) => {
    if (i % 2 === 1) { out.push(`<pre><code>${esc(part.replace(/\n$/, ''))}</code></pre>`); return; }
    for (const block of part.split(/\n{2,}/)) {
      const lines = block.split('\n').filter((l) => l.trim());
      if (!lines.length) continue;
      if (lines.every((l) => /^\s*([-*]|\d+\.)\s+/.test(l))) {
        out.push(`<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*([-*]|\d+\.)\s+/, ''))}</li>`).join('')}</ul>`);
      } else {
        out.push(`<p>${lines.map(inline).join('<br>')}</p>`);
      }
    }
  });
  return out.join('');
}

// Split the agent's closing "NEXT:" / "DONE:" line out so it stands out.
function splitHandoff(text) {
  const lines = String(text).trimEnd().split('\n');
  const last = lines[lines.length - 1] || '';
  const m = last.match(/^\**\s*(NEXT|DONE)\s*:\**\s*(.*)$/i);
  if (!m) return { body: text, handoff: null };
  return { body: lines.slice(0, -1).join('\n'), handoff: { kind: m[1].toUpperCase(), text: m[2] } };
}

// ---- rendering --------------------------------------------------------------

function timeOf(iso) { return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }

function nearBottom() {
  const t = $('#timeline');
  return t.scrollHeight - t.scrollTop - t.clientHeight < 120;
}
function scrollDown(force) {
  const t = $('#timeline');
  if (force) {
    t.scrollTop = t.scrollHeight;
    $('#newMessagesBtn').classList.add('hidden');
    jumpHasNew = false;
  }
}
// The jump button shows whenever you've scrolled well away from the bottom.
// It reads "New messages" if something arrived since, otherwise "Latest message".
let jumpHasNew = false;
function showJump(hasNew) {
  if (hasNew) jumpHasNew = true;
  const btn = $('#newMessagesBtn');
  const label = jumpHasNew ? '↓ New messages' : '↓ Latest message';
  // Only touch the text when it changes: the button sits in a live region.
  if (btn.textContent !== label) btn.textContent = label;
  btn.classList.remove('hidden');
}

// ---- pinned decisions: per meeting, saved in localStorage by timeline entry id ----
// Keyed by the meeting's first entry time (stable from turn 1, unlike sessionId which can
// arrive later), so pins survive reloads and reopening the meeting from the list.
function pinStoreKey() {
  const first = state.timeline[0]?.time;
  return first && isCurrentRoom() ? `mr.pins.${first}` : null;
}
function loadPins() {
  const key = pinStoreKey();
  if (!key) return [];
  try { const ids = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(ids) ? ids : []; } catch { return []; }
}
function showPinState(entry, pinned) {
  entry.classList.toggle('pinned', pinned);
  const btn = entry.querySelector('.pin-turn');
  btn.setAttribute('aria-pressed', String(pinned));
  btn.textContent = pinned ? 'Pinned' : 'Pin';
}
function togglePin(id) {
  const key = pinStoreKey();
  if (!key) return;
  const pins = loadPins();
  const next = pins.includes(id) ? pins.filter((p) => p !== id) : [...pins, id];
  try { localStorage.setItem(key, JSON.stringify(next)); } catch { return; }
  const entry = $(`#timeline .entry[data-entry-id="${id}"]`);
  if (entry) showPinState(entry, next.includes(id));
  renderPins();
  renderRecap(isCurrentRoom());
}
function pinSnippet(text) {
  const { body, handoff } = splitHandoff(text);
  const plain = (body.trim() || handoff?.text || text).replace(/[`*_#>]|\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim();
  return plain.length > 110 ? `${plain.slice(0, 110)}…` : plain;
}
function renderPins() {
  const section = $('#pinsSection');
  const pins = loadPins();
  const items = state.timeline.filter((e) => e.kind === 'message' && pins.includes(e.id));
  section.classList.toggle('hidden', !items.length);
  fillPinList($('#pinList'), items);
}
function fillPinList(list, items) {
  list.replaceChildren(...items.map((e) => {
    const li = document.createElement('li');
    const btn = el(`<button type="button" class="pin-item"><span class="pin-who">${esc(nameOf(e.who))} · ${timeOf(e.time)}</span><span class="pin-text">${esc(pinSnippet(e.text))}</span></button>`);
    btn.addEventListener('click', () => {
      const target = $(`#timeline .entry[data-entry-id="${e.id}"]`);
      if (!target) return;
      target.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      target.classList.remove('pin-flash');
      void target.offsetWidth; // restart the flash animation
      target.classList.add('pin-flash');
    });
    li.append(btn);
    return li;
  }));
}

// Copies the message's original markdown (including the NEXT/DONE line) so it can be quoted exactly.
async function copyTurn(btn, text) {
  clearTimeout(btn.resetTimer);
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Copied';
  } catch {
    btn.textContent = 'Copy failed';
  }
  // The button's aria-label hides its text from screen readers, so announce the result too.
  const status = $('#copyStatus');
  if (status) status.textContent = btn.textContent;
  btn.resetTimer = setTimeout(() => { btn.textContent = 'Copy'; if (status) status.textContent = ''; }, 1500);
}

function el(html) {
  const d = document.createElement('div');
  d.innerHTML = html.trim();
  return d.firstElementChild;
}

function closeActivity() {
  if (!openActivity) return;
  const { el: box, count } = openActivity;
  box.querySelector('.spinner')?.remove();
  box.querySelector('.label').textContent = `${nameOf(openActivity.who)}'s actions`;
  box.querySelector('.count').textContent = `${count} step${count === 1 ? '' : 's'}`;
  box.open = false;
  box.querySelectorAll('.live').forEach((node) => node.classList.remove('live'));
  $(`#person-${openActivity.who} .presence`)?.classList.add('hidden');
  openActivity.typing?.remove();
  openActivity = null;
}

// Messenger-style "typing…" bubble for the AI whose turn is live. The reply (or an error) replaces it.
function typingBubble(who) {
  const member = activeTeam().find(({ id }) => id === who) || { id: who };
  const name = esc(nameOf(who));
  return el(`<div class="entry typing ${member.provider || ''}" role="status" aria-label="${name} is typing">${avatarHtml(member, 'small')}<div class="body">
    <div class="bubble" aria-hidden="true"><span class="typing-dots"><i></i><i></i><i></i></span></div></div></div>`);
}
// Timeline children, not counting the typing bubble (so swapping it for the reply still counts as new).
function timelineCount(t) { return t.childElementCount - (t.querySelector(':scope > .typing') ? 1 : 0); }

function renderEntry(e, live) {
  const t = $('#timeline');
  const stick = nearBottom();
  $('#emptyState')?.remove();
  const previousCount = timelineCount(t);

  switch (e.kind) {
    case 'user': {
      const recipient = nameOf(e.queuedFor);
      const queuedNote = e.queued
        ? `<span class="queued-note">${recipient ? `Queued for ${esc(recipient)}` : 'Queued for the next turn'}</span>`
        : '';
      const entry = el(`<div class="entry user" data-sender="user"><div class="avatar small you">You</div><div class="body">
        <div class="who">${e.text ? '<button type="button" class="copy-turn" aria-label="Copy your message">Copy</button>' : ''}You<time>${timeOf(e.time)}</time></div><div class="bubble">${queuedNote}${e.label ? `<span class="goal-tag">${esc(e.label)}</span>` : ''}${markdown(e.text)}${e.attachments?.length ? `<span class="attachment-count">${e.attachments.length} image${e.attachments.length === 1 ? '' : 's'} attached</span>` : ''}</div></div></div>`);
      entry.querySelector('.copy-turn')?.addEventListener('click', (ev) => copyTurn(ev.currentTarget, e.text));
      t.append(entry);
      break;
    }

    case 'turn': {
      closeActivity();
      const divider = el(`<div class="turn-divider"><span>${esc(nameOf(e.who))} · ${esc(e.text)}<span class="turn-file-summary"></span></span></div>`);
      t.append(divider);
      turnFileSummary = divider.querySelector('.turn-file-summary');
      if (e.rawLog) {
        const rawBtn = el(`<button type="button" class="raw-log-btn" title="Show this turn's raw command-line output">raw output</button>`);
        rawBtn.addEventListener('click', () => toggleRawLog(divider, rawBtn, e.rawLog));
        divider.firstElementChild.append(rawBtn);
      }
      {
        // Collapsed by default: a row of colored pips (one per step) instead of raw commands.
        // Clicking still reveals the plain step list.
        const box = el(`<details class="activity"><summary><span class="spinner"></span>
          <span class="label">${esc(nameOf(e.who))} is ${quirkyVerb().toLowerCase()}…</span><span class="pips" aria-hidden="true"></span><span class="count"></span></summary><ol></ol></details>`);
        t.append(box);
        openActivity = { who: e.who, el: box, list: box.querySelector('ol'), pips: box.querySelector('.pips'), count: 0, started: Date.parse(e.time) };
        if (live) {
          setPresence(e.who, 'Starting the turn', 0);
          openActivity.typing = typingBubble(e.who);
          t.append(openActivity.typing);
        }
        if (!live) { /* replay: closed when its message arrives */ }
      }
      break;
    }

    case 'activity':
      if (!openActivity || openActivity.who !== e.who) break;
      openActivity.list.querySelectorAll('.live').forEach((li) => li.classList.remove('live'));
      openActivity.list.append(el(`<li class="live">${esc(e.text)}</li>`));
      openActivity.pips.querySelectorAll('.live').forEach((p) => p.classList.remove('live'));
      openActivity.pips.append(el(`<i class="pip ${stepKind(e.text)} live" title="${esc(e.text)}"></i>`));
      openActivity.count += 1;
      openActivity.el.querySelector('.count').textContent = `${openActivity.count} step${openActivity.count === 1 ? '' : 's'}`;
      if (live) {
        const verb = quirkyVerb(e.text);
        openActivity.el.querySelector('.label').textContent = `${nameOf(e.who)} is ${verb.toLowerCase()}…`;
        setPersonState(e.who, `${verb}…`, true, e.text); // hover shows the real step
        setPresence(e.who, e.text, openActivity.count);
      }
      break;

    case 'message': {
      closeActivity();
      const { body, handoff } = splitHandoff(e.text);
      const member = activeTeam().find(({ id }) => id === e.who) || { id: e.who };
      const entry = el(`<div class="entry ${member.provider || ''}">${avatarHtml(member, 'small')}<div class="body">
        <div class="who">${esc(nameOf(e.who))}<time>${timeOf(e.time)}</time><button type="button" class="pin-turn" aria-pressed="false" aria-label="Pin ${esc(nameOf(e.who))}'s message">Pin</button><button type="button" class="copy-turn" aria-label="Copy ${esc(nameOf(e.who))}'s message">Copy</button></div>
        <div class="bubble">${markdown(body)}${handoff ? `<div class="handoff"><b>${handoff.kind === 'DONE' ? '✓ Done' : `→ Next for ${esc(nameOf(nextMember(e.who)))}`}:</b> ${inline(handoff.text)}</div>` : ''}</div>
        </div></div>`);
      entry.querySelector('.copy-turn').addEventListener('click', (ev) => copyTurn(ev.currentTarget, e.text));
      entry.dataset.sender = e.who;
      entry.dataset.entryId = e.id;
      showPinState(entry, loadPins().includes(e.id));
      entry.querySelector('.pin-turn').addEventListener('click', () => togglePin(e.id));
      t.append(entry);
      break;
    }

    case 'diff':
      if (live && !e.empty) showRestartBanner(e.files);
      if (turnFileSummary) {
        const count = e.empty ? 0 : e.files.length;
        turnFileSummary.textContent = ` · ${count} file${count === 1 ? '' : 's'} changed`;
      }
      if (e.empty) { t.append(el(`<div class="diff empty">No file changes this turn.</div>`)); break; }
      t.append(el(`<details class="diff"><summary><span class="diff-title">📝 <strong>${e.files.length} file${e.files.length === 1 ? '' : 's'} changed</strong> by ${esc(nameOf(e.who))}</span>
        <span class="diff-meta"><span class="sha" title="Git checkpoint. Undo with: git revert ${esc(e.sha)}">checkpoint ${esc(e.sha)}</span></span></summary>
        <div class="files">${e.files.map(esc).join(' · ')}</div><pre>${renderPatch(e.patch)}</pre></details>`));
      break;

    case 'notice':
      t.append(el(`<div class="notice">${esc(e.text)}</div>`));
      break;

    case 'error':
      closeActivity();
      t.append(el(`<div class="error-card">⚠ ${esc(e.text)}</div>`));
      break;
  }
  // Keep the typing bubble last, below anything else that arrives mid-turn (e.g. a diff card).
  if (openActivity?.typing && t.lastElementChild !== openActivity.typing) t.append(openActivity.typing);
  if (stick || live === 'force') scrollDown(true);
  else if (live && timelineCount(t) > previousCount) {
    showJump(true);
  }
}

function renderPatch(patch) {
  return String(patch).split('\n').map((l) => {
    const cls = l.startsWith('+++') || l.startsWith('---') || l.startsWith('diff ') || l.startsWith('index ') ? 'meta'
      : l.startsWith('@@') ? 'hunk' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : '';
    return `<span class="${cls}">${esc(l) || ' '}</span>`;
  }).join('');
}

function setPersonState(who, text, working, title = text) {
  const s = $(`#state-${who}`);
  if (!s) return;
  s.textContent = text;
  s.title = title;
  s.classList.toggle('working', working);
}

// Live presence on the speaking member's card: the real current step, a step count and
// a turn timer. Visual only (aria-hidden): the .state line already speaks for screen readers.
function setPresence(who, step, count) {
  const box = $(`#person-${who} .presence`);
  if (!box) return;
  box.querySelector('.presence-step').textContent = step;
  box.classList.remove('hidden');
  box.dataset.count = count;
  tickPresence();
}
function tickPresence() {
  if (!openActivity || !Number.isFinite(openActivity.started)) return;
  const box = $(`#person-${openActivity.who}.speaking .presence`);
  if (!box) return;
  const secs = Math.max(0, Math.floor((Date.now() - openActivity.started) / 1000));
  const time = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  const count = Number(box.dataset.count || openActivity.count);
  box.querySelector('.presence-meta').textContent = `${count} step${count === 1 ? '' : 's'} · ${time}`;
}
setInterval(tickPresence, 1000);

let shownTeamKey;
let shownSetupRows;
let shownChoosing;
const teamNameList = new Intl.ListFormat('en', { type: 'conjunction' });

function visibleTeam() {
  if (isCurrentRoom()) return activeTeam();
  return setupTeamMembers();
}

function selectedRecipient() {
  const id = $('#sayTo').value;
  return visibleTeam().some((member) => member.id === id) ? id : undefined;
}

function renderTeamControls(team) {
  const choosingTeam = !isCurrentRoom();
  const key = JSON.stringify([choosingTeam, team]);
  if (key === shownTeamKey) return;
  shownTeamKey = key;

  // Keep the fixed provider hooks for the desktop menu and older markup.
  const absent = DEFAULT_TEAM.filter(({ id }) => !team.some((member) => member.id === id));
  const people = $('.people');
  const user = people.lastElementChild;
  people.querySelectorAll('.person[id]').forEach((card) => card.remove());
  for (const member of [...team, ...absent]) {
    const { id, provider, model } = member;
    const num = /-(\d+)$/.exec(id)?.[1];
    const title = `${TEAM_PROVIDERS[provider] || NAMES[provider] || provider}${num ? ` #${num}` : ''}`;
    const card = el(`<div class="person ${provider}-glow" id="person-${id}" data-provider="${provider}" title="${esc(`${member.name} · ${PROVIDERS[provider] || ''}`)}">
      ${avatarHtml(member)}
      <div class="info">
        <div class="name">${esc(title)} <span class="model-badge" title="${esc(model || 'CLI default model')}">${esc(modelLabel(provider, model))}</span> <span class="vendor">${esc(PROVIDERS[provider] || '')}</span></div>
        <div class="role" id="role-${id}"></div>
        <div class="state" id="state-${id}">Waiting</div>
        <div class="presence hidden" aria-hidden="true"><span class="eq"><i></i><i></i><i></i></span><span class="presence-step"></span><span class="presence-meta"></span></div>
        <div class="person-usage" id="usage-${id}"></div>
      </div>
    </div>`);
    card.classList.toggle('hidden', absent.some((member) => member.id === id));
    user.before(card);
  }

  const select = $('#sayTo');
  const selected = select.value;
  // Read the previous option's row so desktop shortcuts that set .value also work.
  const selectedRow = shownSetupRows?.[select.selectedIndex - 1];
  shownSetupRows = choosingTeam ? [...setupTeam] : undefined;
  select.length = 1;
  for (const { id, name } of [...team, ...absent]) {
    const option = new Option(name, id);
    option.hidden = option.disabled = absent.some((member) => member.id === id);
    select.add(option);
  }
  // A recipient picked in a saved meeting shouldn't steer a new setup's first message, or vice versa.
  const switchedContext = shownChoosing !== undefined && shownChoosing !== choosingTeam;
  shownChoosing = choosingTeam;
  select.value = switchedContext ? ''
    : selectedRow && choosingTeam
    ? team[setupTeam.indexOf(selectedRow)]?.id ?? ''
    : team.some(({ id }) => id === selected) ? selected : '';
  for (const provider of Object.keys(PROVIDERS)) renderUsage(provider);
}

// Pins the latest AI message's NEXT/DONE line above the composer so the current task
// stays visible after it scrolls out of the timeline. Click to show the full text.
let shownTaskKey;
function renderTaskStrip(has) {
  const strip = $('#taskStrip');
  let latest = null;
  if (has && roomMode !== 'chat') { // Chat replies have no NEXT/DONE protocol
    for (let i = state.timeline.length - 1; i >= 0; i--) {
      const item = state.timeline[i];
      if (item.kind !== 'message') continue;
      const { handoff } = splitHandoff(item.text);
      if (handoff) latest = { ...handoff, who: item.who };
      break; // only the newest AI message counts; a reply without a handoff clears the strip
    }
  }
  // A finished meeting's DONE line is already in the recap card: don't repeat it in the strip.
  if (latest?.kind === 'DONE' && state.status === 'done') latest = null;
  const key = latest ? JSON.stringify([latest, nameOf(nextMember(latest.who))]) : '';
  if (key === shownTaskKey) return;
  shownTaskKey = key;
  strip.classList.toggle('hidden', !latest);
  strip.classList.remove('expanded');
  strip.setAttribute('aria-expanded', 'false');
  if (!latest) return;
  const done = latest.kind === 'DONE';
  strip.classList.toggle('done', done);
  strip.querySelector('.task-strip-label').textContent = done ? '✓ Done' : `→ Next for ${nameOf(nextMember(latest.who))}`;
  strip.querySelector('.task-strip-text').innerHTML = inline(latest.text);
  strip.title = 'Show or hide the full task';
}

// End-of-meeting recap: when a Build meeting has stopped and its newest AI message says
// DONE, append a summary card (time, turns and steps per AI, files changed, the DONE line).
function formatDuration(ms) {
  const min = Math.round(ms / 60000);
  if (min < 1) return 'under a minute';
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}
function renderRecap(has) {
  const t = $('#timeline');
  const old = $('#recapCard');
  const items = state.timeline;
  let done = null;
  if (has && roomMode !== 'chat' && state.status === 'done') {
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].kind !== 'message') continue;
      const { handoff } = splitHandoff(items[i].text);
      if (handoff?.kind === 'DONE') done = { ...handoff, entry: items[i] };
      break;
    }
  }
  const pins = done ? loadPins() : [];
  const key = done ? JSON.stringify([items.length, done.entry.time, pins]) : '';
  if (old?.dataset.key === key && old === t.lastElementChild) return;
  const stick = nearBottom();
  const filesExpanded = old?.querySelector('.recap-files')?.open;
  old?.remove();
  if (!done) return;
  const pinnedItems = items.filter((item) => item.kind === 'message' && pins.includes(item.id));

  const perAI = new Map();
  const files = new Set();
  let hasCheckpoint = false;
  for (const item of items) {
    if (item.kind === 'diff') {
      hasCheckpoint = true;
      if (!item.empty) item.files?.forEach((file) => files.add(file));
    }
    if (!item.who || item.who === 'user') continue;
    const row = perAI.get(item.who) || { turns: 0, steps: 0 };
    if (item.kind === 'turn') row.turns += 1;
    else if (item.kind === 'activity') row.steps += 1;
    perAI.set(item.who, row);
  }
  const totalTurns = [...perAI.values()].reduce((n, r) => n + r.turns, 0);
  const started = Date.parse(items[0]?.time);
  const elapsed = Date.parse(done.entry.time) - started;
  const duration = Number.isFinite(elapsed) && elapsed >= 0 ? formatDuration(elapsed) : '';
  const team = activeTeam();
  const rows = [...perAI].filter(([, r]) => r.turns).map(([who, r]) => {
    const member = team.find(({ id }) => id === who) || { id: who };
    const share = totalTurns ? Math.round((r.turns / totalTurns) * 100) : 0;
    return `<li class="${esc(member.provider || '')}-glow">${avatarHtml(member, 'small')}
      <span class="recap-name">${esc(nameOf(who))}</span>
      <span class="recap-bar" aria-hidden="true"><span style="width:${share}%"></span></span>
      <span class="recap-num">${r.turns} turn${r.turns === 1 ? '' : 's'} · ${r.steps} step${r.steps === 1 ? '' : 's'}</span></li>`;
  }).join('');
  const stats = [
    duration && `<div><b>${esc(duration)}</b><span>duration</span></div>`,
    `<div><b>${totalTurns}</b><span>turn${totalTurns === 1 ? '' : 's'}</span></div>`,
    hasCheckpoint && `<div><b>${files.size}</b><span>file${files.size === 1 ? '' : 's'} in checkpoints</span></div>`,
  ].filter(Boolean).join('');
  const card = el(`<section class="recap-card" id="recapCard" aria-label="Meeting recap">
    <h2>Meeting recap</h2>
    <div class="recap-stats">${stats}</div>
    ${rows ? `<ul class="recap-team">${rows}</ul>` : ''}
    <p class="recap-done"><b>✓ Done:</b> ${inline(done.text)}</p>
    ${pinnedItems.length ? '<h3>Pinned decisions</h3><ul class="recap-pins"></ul>' : ''}
    ${files.size ? `<details class="recap-files"><summary>Files in checkpoints</summary><div>${[...files].map(esc).join(' · ')}</div></details>` : ''}
  </section>`);
  card.dataset.key = key;
  if (pinnedItems.length) fillPinList(card.querySelector('.recap-pins'), pinnedItems);
  if (filesExpanded && files.size) card.querySelector('.recap-files').open = true;
  t.append(card);
  if (stick) scrollDown(true);
}

function renderChrome() {
  const { status, config, turn, speaking } = state;
  const has = isCurrentRoom();
  const chat = roomMode === 'chat';
  const blocked = status === 'running' && !has;
  const visibleStatus = has ? status : 'idle';
  const team = visibleTeam();
  renderTeamControls(team);
  const chatHeading = $('#emptyChatHeading');
  if (chatHeading) chatHeading.textContent = `Chat with ${teamNameList.format(team.map(({ name }) => name.replace(/ /g, ' ')))}`; // keep "Claude (opus)" on one line
  let queuedFor = null;
  if (status === 'running') {
    for (let i = state.timeline.length - 1; i >= 0; i--) {
      const entry = state.timeline[i];
      if (entry.kind === 'turn') break;
      if (entry.queued && team.some(({ id }) => id === entry.queuedFor)) {
        queuedFor = entry.queuedFor;
        break;
      }
    }
  }
  const next = queuedFor || state.next;
  const pill = $('#statusPill');
  pill.textContent = has && status === 'running' && speaking ? `${nameOf(speaking)} is working` : visibleStatus;
  pill.className = `pill ${visibleStatus}`;
  for (const button of document.querySelectorAll('[data-room-mode]')) {
    button.setAttribute('aria-pressed', String(button.dataset.roomMode === roomMode));
  }
  const setup = $('#setup');
  setup.classList.toggle('hidden', has || chat || blocked);
  if (focusReusedGoal && !setup.classList.contains('hidden')) {
    focusReusedGoal = false;
    setup.goal.focus();
  }
  $('#chatSetup').classList.toggle('hidden', has || !chat || blocked);
  // One shared team picker: in the Chat setup on the Chat tab, above Lead in Build.
  const picker = $('#teamPicker');
  if (chat && picker.parentElement !== $('#chatSetup')) $('#chatSetupError').before(picker);
  if (!chat && picker.parentElement !== $('#setup')) $('#setup').lead.closest('.row').before(picker);
  $('#composer').classList.toggle('hidden', blocked);
  $('#progress').classList.toggle('hidden', !has || chat);
  $('#pauseBtn').classList.toggle('hidden', !has || status !== 'running');
  $('#stopBtn').classList.toggle('hidden', !has || status !== 'running');
  $('#continueBtn').classList.toggle('hidden', !has || chat || status === 'running');
  $('#newBtn').classList.toggle('hidden', !has || status === 'running');
  $('#newBtn').textContent = chat ? 'New chat' : 'New meeting';
  renderTaskStrip(has);
  renderRecap(has);
  const projectTrigger = $('#projectTrigger');
  const projectPath = has && !chat ? config.project || '' : '';
  const projectGoal = projectPath ? config.goal || 'Open conversation' : '';
  const details = $('#meetingDetails');
  const path = $('#meetingPath');
  const goal = $('#meetingGoal');
  if (path.textContent !== projectPath || goal.textContent !== projectGoal) {
    if (details.matches(':popover-open')) details.hidePopover();
    path.textContent = projectPath;
    goal.textContent = projectGoal;
  }
  const projectName = projectPath.split(/[\\/]/).filter(Boolean).pop() || projectPath;
  projectTrigger.textContent = projectName;
  projectTrigger.setAttribute('aria-label', `Meeting details for ${projectName}`);
  projectTrigger.classList.toggle('hidden', !projectPath);

  $('#liveSettings').classList.toggle('hidden', !has || chat);
  if (has && !chat) {
    const roundTurn = turn - (config.roundStart || 0);
    const roundLen = config.maxTurns - (config.roundStart || 0);
    $('#turnLabel').textContent = `Turn ${turn}`;
    $('#turnMax').textContent = `round ends at ${config.maxTurns}`;
    $('#turnFill').style.width = `${Math.min(100, Math.max(0, (roundTurn / Math.max(1, roundLen)) * 100))}%`;

    // Keep the live settings in sync (but don't fight the user while typing).
    if (document.activeElement !== $('#liveRound')) $('#liveRound').value = config.roundSize;
    $('#liveAuto').checked = config.autoExtend;
    $('#liveWait').checked = config.waitForUser;
    $('#liveHint').textContent = config.autoExtend
      ? `They keep going in rounds of ${config.roundSize} until you press Pause or Stop${config.goal ? ', or the goal is done' : ''}.`
      : `They stop after turn ${config.maxTurns}. Press Continue for ${config.roundSize} more.`;
  }
  for (const { id: who } of team) {
    const role = has && !chat ? (config.lead === who ? 'Lead' : 'Collaborator') : '';
    $(`#role-${who}`).textContent = has && queuedFor === who && speaking === who ? [role, 'Up next'].filter(Boolean).join(' · ') : role;
    const card = $(`#person-${who}`);
    const isSpeaking = has && status === 'running' && speaking === who;
    card.classList.toggle('speaking', isSpeaking);
    if (isSpeaking && openActivity?.who === who) {
      // After a full re-render (renderTeamControls rebuilds cards) refill from the open turn.
      setPresence(who, openActivity.list.lastElementChild?.textContent || 'Starting the turn', openActivity.count);
    } else {
      card.querySelector('.presence').classList.add('hidden');
    }
    if (isSpeaking) {
      const st = $(`#state-${who}`);
      if (!st.classList.contains('working')) { st.innerHTML = `<span class="dots">${quirkyVerb()}</span>`; st.classList.add('working'); }
    } else {
      setPersonState(who, has && next === who && status !== 'idle' ? 'Up next' : 'Waiting', false);
    }
  }
}

const limitNames = { five_hour: '5-hour', seven_day: 'Weekly', seven_day_sonnet: 'Weekly Sonnet', seven_day_opus: 'Weekly Opus', current: 'Plan limit' };

const compactNumber = new Intl.NumberFormat([], { notation: 'compact', maximumFractionDigits: 1 });
// Each plan window is one compact row: name and % on one line, a meter below; the
// reset time and the user's stop point are in the row's tooltip (and its label).
function renderUsage(who) {
  const usage = state.usage?.[who];
  const limits = Object.values(usage?.limits ?? {}).map(({ window, status, usedPercent, resetsAt }) => {
    const name = Object.hasOwn(limitNames, window) ? limitNames[window] : window.replaceAll('_', ' ');
    const used = Number.isFinite(usedPercent) ? `${Math.floor(usedPercent)}%` : status?.replaceAll('_', ' ') || 'unavailable';
    const reset = new Date(resetsAt * 1000);
    const resetLabel = resetsAt && Number.isFinite(reset.getTime())
      ? `resets ${reset.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`
      : '';
    // Show the user's own stop point on Claude's weekly meter.
    const stopAt = who === 'claude' && window === 'seven_day' ? state.prefs?.weeklyStopPercent : null;
    const detail = [resetLabel, stopAt != null ? `pauses at ${stopAt}%` : ''].filter(Boolean).join(' · ');
    return { name, used, detail, usedPercent, stopAt };
  });
  for (const line of document.querySelectorAll(`.person[data-provider="${who}"] .person-usage`)) {
    line.replaceChildren();
    for (const { name, used, detail, usedPercent, stopAt } of limits) {
      const row = el('<div class="usage-limit"><span class="usage-name"></span><span class="usage-pct"></span></div>');
      row.querySelector('.usage-name').textContent = name;
      row.querySelector('.usage-pct').textContent = used;
      row.title = `${name}: ${used} used${detail ? ` · ${detail}` : ''}`;
      if (Number.isFinite(usedPercent)) {
        const meter = document.createElement('meter');
        meter.max = 100;
        meter.value = Math.max(0, Math.min(100, usedPercent));
        meter.setAttribute('aria-label', row.title);
        row.append(meter);
        if (stopAt != null) {
          const mark = el('<i class="usage-stop" aria-hidden="true"></i>');
          mark.style.left = `${Math.max(0, Math.min(100, stopAt))}%`;
          row.append(mark);
        }
      }
      if (detail) row.append(Object.assign(document.createElement('span'), { className: 'usage-detail', textContent: detail }));
      line.append(row);
    }
    if (!limits.length) line.append(el('<div>Plan limit not reported</div>'));
    if (usage?.tokens) {
      const { input, output } = usage.tokens;
      const lastTurn = document.createElement('div');
      lastTurn.className = 'usage-tokens';
      lastTurn.textContent = `Last turn · ${compactNumber.format(input)} in · ${compactNumber.format(output)} out`;
      lastTurn.title = `Last turn: ${input.toLocaleString()} input / ${output.toLocaleString()} output tokens`;
      line.append(lastTurn);
    }
  }
}

// "Claude weekly limit" section: the user's stop point (applies to every meeting).
function renderPrefs() {
  renderPhoneAlerts();
  const stopAt = state.prefs?.weeklyStopPercent ?? null;
  const on = stopAt != null;
  const box = $('#weeklyStopPct');
  $('#weeklyStopOn').checked = on;
  box.disabled = !on;
  if (document.activeElement !== box) box.value = on ? stopAt : (box.value || 65);
  const week = state.usage?.claude?.limits?.seven_day;
  const usedNow = Number.isFinite(week?.usedPercent) ? Math.floor(week.usedPercent) : null;
  $('#weeklyStopHint').textContent = !on
    ? 'Off: meetings keep going until Anthropic\'s own weekly limit stops Claude.'
    : usedNow == null
      ? `Claude's weekly usage shows up after its next turn. Meetings pause once it reaches ${stopAt}%.`
      : usedNow >= stopAt
        ? `Claude is at ${usedNow}% this week, at or past your ${stopAt}% stop point, so meetings are paused. Raise the number to keep going.`
        : `Claude is at ${usedNow}% this week. Meetings pause at ${stopAt}%.`;
}

const savePrefs = (body) => api('prefs', body).catch((e) => { alert(e.message); renderPrefs(); });
$('#weeklyStopOn').addEventListener('change', (e) => {
  savePrefs({ weeklyStopPercent: e.target.checked ? Number($('#weeklyStopPct').value) || 65 : null });
});
$('#weeklyStopPct').addEventListener('change', (e) => {
  const n = Math.round(Number(e.target.value));
  if (!Number.isFinite(n) || n < 1 || n > 100) { alert('Pick a whole number from 1 to 100.'); renderPrefs(); return; }
  savePrefs({ weeklyStopPercent: n });
});

const phoneTopic = $('#phoneTopic');
const phoneSave = $('#phoneSave');
const phoneTest = $('#phoneTest');
const phoneAlertStatus = $('#phoneAlertStatus');
let phoneBusy = false;

function renderPhoneAlerts() {
  const ready = Object.hasOwn(state.prefs ?? {}, 'ntfyTopic');
  const saved = state.prefs?.ntfyTopic ?? '';
  if (phoneTopic.value === phoneTopic.defaultValue) phoneTopic.value = saved;
  phoneTopic.defaultValue = saved;
  const edited = phoneTopic.value.trim() !== saved;
  phoneTopic.disabled = !ready || phoneBusy;
  phoneSave.disabled = phoneTopic.disabled || !edited;
  phoneTest.disabled = phoneTopic.disabled || edited || !saved;
  if (state.prefs && !ready) phoneAlertStatus.textContent = 'Restart Meeting Room to enable phone alerts.';
}

async function updatePhoneAlerts(test) {
  if ((test ? phoneTest : phoneSave).disabled) return;
  const topic = phoneTopic.value.trim();
  phoneBusy = true;
  phoneAlertStatus.textContent = test ? 'Sending test…' : 'Saving…';
  renderPhoneAlerts();
  try {
    if (test) {
      await api('phone-test');
      phoneAlertStatus.textContent = 'Test sent. Check the ntfy app on your phone.';
    } else {
      await api('prefs', { ntfyTopic: topic });
      phoneTopic.value = topic;
      phoneAlertStatus.textContent = topic ? 'Topic saved. You can now send a test.' : 'Phone alerts are off.';
    }
  } catch (error) {
    phoneAlertStatus.textContent = error.message;
  } finally {
    phoneBusy = false;
    renderPhoneAlerts();
  }
}

phoneTopic.addEventListener('input', () => {
  phoneAlertStatus.textContent = '';
  renderPhoneAlerts();
});
$('#phoneAlerts').addEventListener('submit', (event) => {
  event.preventDefault();
  updatePhoneAlerts(false);
});
phoneTest.addEventListener('click', () => updatePhoneAlerts(true));

// Show/hide a turn's raw CLI output in a panel right under its divider.
async function toggleRawLog(divider, btn, rawLog) {
  const open = divider.nextElementSibling;
  if (open?.classList.contains('raw-log')) { open.remove(); btn.classList.remove('active'); return; }
  const pre = el(`<pre class="raw-log">Loading…</pre>`);
  divider.after(pre);
  btn.classList.add('active');
  try {
    const { text } = await api(`rawlog?path=${encodeURIComponent(rawLog)}`, null, 'GET');
    pre.textContent = text || '(empty)';
  } catch (err) {
    pre.textContent = err.message;
  }
}

function renderAll() {
  openActivity = null;
  turnFileSummary = null;
  const t = $('#timeline');
  t.innerHTML = '';
  const entries = isCurrentRoom() ? state.timeline : [];
  if (state.status === 'running' && state.config && !isCurrentRoom()) {
    const otherRoom = roomMode === 'chat' ? 'Build' : 'Chat';
    t.append(el(`<div class="empty" id="emptyState"><h1>${otherRoom} is running</h1>
      <p>Switch to ${otherRoom} to follow the conversation or wait for the current run to finish.</p></div>`));
  } else if (!entries.length && roomMode === 'chat') {
    t.append(el('<div class="empty" id="emptyState"><h1 id="emptyChatHeading"></h1><p>Send a message to start a conversation.</p></div>'));
  } else if (!entries.length) {
    t.append(el(`<div class="empty" id="emptyState"><div class="empty-icon">◎</div><h1>Your AI team, working together</h1>
      <p>Say hello in the box below to start chatting, or give them a goal on the left. You'll see every message, action and code change here as it happens.</p></div>`));
  }
  for (const e of entries) renderEntry(e, false);
  if (state.status !== 'running') closeActivity();
  renderChrome();
  for (const provider of Object.keys(PROVIDERS)) renderUsage(provider);
  renderPrefs();
  renderPins();
  scrollDown(true);
  if (!$('#transcriptSearch').classList.contains('hidden')) {
    refreshTranscriptSenders();
    refreshTranscriptSearch({ select: true });
  }
}

// ---- wiring -----------------------------------------------------------------

const transcriptSearch = $('#transcriptSearch');
const transcriptQuery = $('#transcriptQuery');
const transcriptSender = $('#transcriptSender');
const transcriptSearchBtn = $('#transcriptSearchBtn');
let transcriptMatches = [];
let transcriptIndex = -1;

function refreshTranscriptSenders() {
  const selected = transcriptSender.value;
  const team = isCurrentRoom() ? activeTeam() : [];
  transcriptSender.replaceChildren(new Option('All participants', ''),
    ...team.map(({ name, id }) => new Option(name, id)), new Option('You', 'user'));
  if ([...transcriptSender.options].some(({ value }) => value === selected)) transcriptSender.value = selected;
}

function showTranscriptMatch(scroll) {
  const current = transcriptMatches[transcriptIndex];
  for (const entry of transcriptMatches) entry.classList.toggle('transcript-current', entry === current);
  $('#transcriptCount').textContent = current ? `${transcriptIndex + 1} of ${transcriptMatches.length}` : '0 of 0';
  $('#transcriptPrev').disabled = $('#transcriptNext').disabled = !current;
  if (scroll) current?.scrollIntoView({ block: 'nearest' });
}

function refreshTranscriptSearch({ select = false } = {}) {
  if (transcriptSearch.classList.contains('hidden')) return;
  const previous = transcriptMatches[transcriptIndex];
  const query = transcriptQuery.value.trim().toLocaleLowerCase();
  const sender = transcriptSender.value;
  transcriptMatches = [];
  for (const entry of document.querySelectorAll('#timeline .entry[data-sender]')) {
    const match = Boolean(query || sender) && (!sender || entry.dataset.sender === sender)
      && entry.querySelector('.bubble').textContent.toLocaleLowerCase().includes(query);
    entry.classList.toggle('transcript-match', match);
    if (match) transcriptMatches.push(entry);
    else entry.classList.remove('transcript-current');
  }
  transcriptIndex = transcriptMatches.length ? (select ? 0 : Math.max(0, transcriptMatches.indexOf(previous))) : -1;
  showTranscriptMatch(select || (!previous && Boolean(transcriptMatches.length)));
}

function stepTranscriptSearch(step) {
  if (!transcriptMatches.length) return;
  transcriptIndex = (transcriptIndex + step + transcriptMatches.length) % transcriptMatches.length;
  showTranscriptMatch(true);
}

function openTranscriptSearch() {
  refreshTranscriptSenders();
  transcriptSearch.classList.remove('hidden');
  transcriptSearchBtn.setAttribute('aria-expanded', 'true');
  refreshTranscriptSearch();
  transcriptQuery.focus();
  transcriptQuery.select();
}

function closeTranscriptSearch() {
  transcriptQuery.value = transcriptSender.value = '';
  refreshTranscriptSearch();
  transcriptSearch.classList.add('hidden');
  transcriptSearchBtn.setAttribute('aria-expanded', 'false');
  transcriptSearchBtn.focus();
}

transcriptSearchBtn.addEventListener('click', openTranscriptSearch);
$('#transcriptClose').addEventListener('click', closeTranscriptSearch);
$('#transcriptPrev').addEventListener('click', () => stepTranscriptSearch(-1));
$('#transcriptNext').addEventListener('click', () => stepTranscriptSearch(1));
transcriptQuery.addEventListener('input', () => refreshTranscriptSearch({ select: true }));
transcriptSender.addEventListener('change', () => refreshTranscriptSearch({ select: true }));
document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || event.isComposing) return;
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    openTranscriptSearch();
  } else if (event.key === 'Escape' && !transcriptSearch.classList.contains('hidden') && !document.querySelector(':popover-open, dialog[open]')) {
    event.preventDefault();
    closeTranscriptSearch();
  } else if (event.key === 'Enter' && event.target === transcriptQuery) {
    event.preventDefault();
    stepTranscriptSearch(event.shiftKey ? -1 : 1);
  }
});

$('#timeline').addEventListener('scroll', () => {
  const t = $('#timeline');
  if (!nearBottom()) {
    showJump(false);
    return;
  }
  if (document.activeElement === $('#newMessagesBtn')) t.focus({ preventScroll: true });
  $('#newMessagesBtn').classList.add('hidden');
  jumpHasNew = false;
});
$('#taskStrip').addEventListener('click', (ev) => {
  const strip = ev.currentTarget;
  const open = strip.classList.toggle('expanded');
  strip.setAttribute('aria-expanded', String(open));
});
$('#newMessagesBtn').addEventListener('click', () => {
  $('#timeline').focus({ preventScroll: true });
  scrollDown(true);
});

function selectRoomMode(mode) {
  if (mode === roomMode) return;
  roomMode = mode;
  renderAll();
  refreshMeetings();
}

for (const button of document.querySelectorAll('[data-room-mode]')) {
  button.addEventListener('click', () => selectRoomMode(button.dataset.roomMode));
}

// ---- shared setup team picker ------------------------------------------------
// Rows of { provider, model }. Ids mirror lib/room.js normalizeTeam(): the first of a
// provider is "<provider>", later ones "<provider>-2", "-3"…, so the default team
// stays claude/codex and the Lead select can reference members before the start.
const TEAM_MIN = 2, TEAM_MAX = 4;
const TEAM_PROVIDERS = { claude: 'Claude', codex: 'Codex' };
const MODEL_OK = /^[\w.:[\]-]{1,64}$/; // same rule as lib/agents.js MODEL_RE
// Model menu per provider: [CLI model id, label]. "" = the CLI's own default; CUSTOM
// reveals a text box for any other id. Codex ids come from the Codex CLI's model list
// (~/.codex/models_cache.json, visible models), Claude ids from the current Claude family.
const CUSTOM_MODEL = '__custom__';
const TEAM_MODELS = {
  claude: [
    ['claude-opus-5-5', 'Opus 5.5'],
    ['claude-sonnet-5-5', 'Sonnet 5.5'],
    ['claude-haiku-5-5', 'Haiku 5.5'],
    ['claude-fable-5-2', 'Fable 5.2'],
  ],
  codex: [
    ['gpt-6.2-sol', 'GPT-6.2 Sol'],
    ['gpt-6.2-astra', 'GPT-6.2 Astra'],
    ['gpt-6.1-sol', 'GPT-6.1 Sol'],
    ['gpt-6.1-terra', 'GPT-6.1 Terra'],
    ['gpt-6-sol', 'GPT-6 Sol'],
    ['gpt-6-astra', 'GPT-6 Astra'],
    ['gpt-6-luna', 'GPT-6 Luna'],
    ['gpt-5.6-sol', 'GPT-5.6 Sol'],
    ['gpt-5.6-terra', 'GPT-5.6 Terra'],
    ['gpt-5.6-luna', 'GPT-5.6 Luna'],
  ],
};
let setupTeam = [{ provider: 'claude', model: '' }, { provider: 'codex', model: '' }];
try {
  const saved = JSON.parse(localStorage.getItem('mr.team') || 'null');
  if (Array.isArray(saved) && saved.length >= TEAM_MIN && saved.length <= TEAM_MAX
    && saved.every((m) => Object.hasOwn(TEAM_PROVIDERS, m?.provider))) {
    setupTeam = saved.map((m) => ({ provider: m.provider, model: String(m.model || '') }));
  }
} catch { /* optional */ }

function setupTeamMembers() {
  const counts = {};
  return setupTeam.map(({ provider, model }) => {
    counts[provider] = (counts[provider] || 0) + 1;
    const id = counts[provider] === 1 ? provider : `${provider}-${counts[provider]}`;
    const m = model.trim();
    const label = TEAM_MODELS[provider]?.find(([v]) => v === m)?.[1] || m;
    return { id, provider, model: m || null, name: m ? `${TEAM_PROVIDERS[provider]} (${label})` : TEAM_PROVIDERS[provider] };
  });
}

function modelOptions(provider) {
  return [['', 'Default model'], ...(TEAM_MODELS[provider] || []), [CUSTOM_MODEL, 'Other…']]
    .map(([v, n]) => `<option value="${v}">${esc(n)}</option>`).join('');
}

function renderTeamPicker() {
  const list = $('#teamList');
  list.replaceChildren(...setupTeam.map((m, i) => {
    const li = el(`<li data-provider="${m.provider}"><span class="team-dot" aria-hidden="true"></span>
      <select aria-label="AI ${i + 1}">${Object.entries(TEAM_PROVIDERS).map(([v, n]) => `<option value="${v}">${n}</option>`).join('')}</select>
      <select class="team-model" aria-label="Model for AI ${i + 1}">${modelOptions(m.provider)}</select>
      <button type="button" class="team-remove" aria-label="Remove AI ${i + 1}" title="Remove">×</button>
      <input class="team-custom hidden" aria-label="Custom model for AI ${i + 1}" placeholder="Model id, e.g. claude-opus-5-5" spellcheck="false" maxlength="64" /></li>`);
    const [select, modelSelect] = li.querySelectorAll('select');
    const remove = li.querySelector('.team-remove');
    const input = li.querySelector('.team-custom');
    const known = (TEAM_MODELS[m.provider] || []).some(([v]) => v === m.model.trim());
    const custom = m.custom || (m.model.trim() !== '' && !known);
    select.value = m.provider;
    modelSelect.value = custom ? CUSTOM_MODEL : m.model.trim();
    input.value = custom ? m.model : '';
    input.classList.toggle('hidden', !custom);
    remove.disabled = setupTeam.length <= TEAM_MIN;
    select.addEventListener('change', () => {
      m.provider = select.value;
      m.model = ''; m.custom = false; // another provider's model id wouldn't work
      teamChanged(true);
    });
    modelSelect.addEventListener('change', () => {
      m.custom = modelSelect.value === CUSTOM_MODEL;
      m.model = m.custom ? '' : modelSelect.value;
      input.value = '';
      input.classList.toggle('hidden', !m.custom);
      if (m.custom) input.focus();
      teamChanged(false);
    });
    input.addEventListener('input', () => { m.model = input.value; teamChanged(false); });
    remove.addEventListener('click', () => { setupTeam.splice(i, 1); teamChanged(true); });
    return li;
  }));
  $('#teamAddBtn').disabled = setupTeam.length >= TEAM_MAX;
  renderLeadOptions();
}

// Lead options follow the team. The lead is tracked by picker row (object), not by id,
// because removing or re-providering an earlier row renumbers ids (claude-2 → claude).
let leadRow = setupTeam[0];
function renderLeadOptions() {
  const select = $('#setup').lead;
  const members = setupTeamMembers();
  select.replaceChildren(...members.map((m) => {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.name;
    return opt;
  }));
  if (!setupTeam.includes(leadRow)) leadRow = setupTeam[0];
  select.selectedIndex = setupTeam.indexOf(leadRow);
}
$('#setup').lead.addEventListener('change', (e) => { leadRow = setupTeam[e.target.selectedIndex] || setupTeam[0]; });

function teamChanged(rerender) {
  try { localStorage.setItem('mr.team', JSON.stringify(setupTeam)); } catch { /* optional */ }
  if (rerender) renderTeamPicker(); else renderLeadOptions();
  renderChrome();
}

$('#teamAddBtn').addEventListener('click', () => {
  if (setupTeam.length >= TEAM_MAX) return;
  setupTeam.push({ provider: 'claude', model: '' });
  teamChanged(true);
});
{
  const { theme, accent } = applyAppearance();
  const themeSelect = $('#themeSelect');
  themeSelect.value = theme;
  themeSelect.addEventListener('change', () => {
    try { localStorage.setItem('mr.theme', themeSelect.value); } catch { /* optional */ }
    applyAppearance();
  });
  for (const radio of document.querySelectorAll('#accentSwatches input[name="accent"]')) {
    radio.checked = radio.value === accent;
    radio.addEventListener('change', () => {
      try { localStorage.setItem('mr.accent', radio.value); } catch { /* optional */ }
      applyAppearance();
    });
  }
}
renderTeamPicker();
renderTeamControls(visibleTeam());

// Start a meeting from the setup panel's settings, with a goal and/or a chat message.
async function startMeeting({ message, images } = {}) {
  const first = selectedRecipient();
  const errorBox = $(roomMode === 'chat' ? '#chatSetupError' : '#setupError');
  errorBox.textContent = '';
  const team = setupTeamMembers();
  const bad = team.find((m) => m.model && !MODEL_OK.test(m.model));
  if (bad) {
    const message = `Model names can only use letters, digits and . : - _ [ ] (check "${bad.model}").`;
    errorBox.textContent = message;
    throw new Error(message);
  }
  if (roomMode === 'chat') {
    await api('start', { mode: 'chat', message, images, first, team });
    return;
  }
  const f = $('#setup');
  await api('start', {
    project: f.project.value, goal: f.goal.value, message, images, team,
    first, lead: f.lead.value,
    maxTurns: Number(f.maxTurns.value), checkpoint: f.checkpoint.checked,
    autoExtend: f.autoExtend.checked, waitForUser: f.waitForUser.checked,
  });
  try { localStorage.setItem('mr.project', f.project.value); } catch { /* optional */ }
}

$('#setup').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!e.target.goal.value.trim()) { $('#setupError').textContent = 'Type a goal, or just send a message in the box at the bottom.'; return; }
  try { await startMeeting(); } catch (err) { $('#setupError').textContent = err.message; }
});

let pastedImages = [];
let readingImages = false;
let sendingMessage = false;
const sendButton = $('#composer button[type="submit"]');

function showAttachmentError(message = '') {
  const error = $('#attachmentError');
  error.textContent = message;
  error.classList.toggle('hidden', !message);
}

function updateAttachmentPreviews() {
  const strip = $('#attachmentPreviews');
  strip.replaceChildren();
  strip.classList.toggle('hidden', !pastedImages.length);
  sendButton.disabled = sendingMessage || readingImages;
  for (const image of pastedImages) {
    const preview = el('<div class="attachment-preview"><img><button type="button" class="attachment-remove">×</button></div>');
    const thumbnail = preview.querySelector('img');
    thumbnail.src = image.dataUrl;
    thumbnail.alt = image.name;
    const remove = preview.querySelector('button');
    remove.setAttribute('aria-label', `Remove ${image.name}`);
    remove.disabled = sendingMessage || readingImages;
    remove.onclick = () => {
      pastedImages = pastedImages.filter((other) => other !== image);
      showAttachmentError();
      updateAttachmentPreviews();
      $('#say').focus();
    };
    strip.append(preview);
  }
}

$('#say').addEventListener('paste', async (e) => {
  const clipboard = e.clipboardData;
  if (!clipboard) return;
  const files = [...clipboard.files].filter((file) => file.type.startsWith('image/'));
  if (!files.length) {
    for (const item of clipboard.items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
  }
  if (!files.length) return;
  if (!clipboard.getData('text/plain')) e.preventDefault();
  if (readingImages || sendingMessage || (state.status === 'running' && !isCurrentRoom())) return;
  if (files.some((file) => !['image/png', 'image/jpeg'].includes(file.type))) {
    showAttachmentError('Paste a PNG or JPEG image.');
    return;
  }
  if (pastedImages.length + files.length > 4) {
    showAttachmentError('Attach up to four images.');
    return;
  }
  const total = pastedImages.reduce((sum, image) => sum + image.size, 0) + files.reduce((sum, file) => sum + file.size, 0);
  if (total > 10 * 1024 * 1024) {
    showAttachmentError('Attachments must total 10 MB or less.');
    return;
  }
  readingImages = true;
  showAttachmentError();
  updateAttachmentPreviews();
  try {
    const images = await Promise.all(files.map((file) => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ name: file.name || 'Pasted image', dataUrl: reader.result, size: file.size });
      reader.onerror = reject;
      reader.readAsDataURL(file);
    })));
    pastedImages.push(...images);
  } catch {
    showAttachmentError('Could not read a pasted image. Try copying it again.');
  } finally {
    readingImages = false;
    updateAttachmentPreviews();
  }
});

$('#composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (readingImages || sendingMessage) return;
  const input = $('#say');
  const text = input.value.trim();
  const images = pastedImages.map(({ name, dataUrl }) => ({ name, dataUrl }));
  if (!text && !images.length) return;
  sendingMessage = true;
  input.readOnly = true;
  showAttachmentError();
  updateAttachmentPreviews();
  try {
    if (!isCurrentRoom()) await startMeeting({ message: text, images });
    else await api('say', { text, images, to: selectedRecipient() });
    input.value = '';
    pastedImages = [];
    autosize();
  } catch (err) {
    showAttachmentError(err.message);
  } finally {
    sendingMessage = false;
    input.readOnly = false;
    updateAttachmentPreviews();
  }
});
$('#say').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#composer').requestSubmit(); }
});
function autosize() { const s = $('#say'); s.style.height = 'auto'; s.style.height = `${Math.min(160, s.scrollHeight)}px`; }
$('#say').addEventListener('input', autosize);

// Live meeting settings: saved the moment you change them.
const saveSetting = (body) => api('settings', body).catch((e) => alert(e.message));
$('#liveRound').addEventListener('change', (e) => saveSetting({ roundSize: Number(e.target.value) }));
$('#liveAuto').addEventListener('change', (e) => saveSetting({ autoExtend: e.target.checked }));
$('#liveWait').addEventListener('change', (e) => saveSetting({ waitForUser: e.target.checked }));

$('#pauseBtn').addEventListener('click', () => {
  userHalted = true;
  api('pause').catch((e) => alert(e.message));
});
$('#stopBtn').addEventListener('click', async () => {
  const ok = await confirmDialog({
    title: 'Stop this turn?',
    message: 'The current turn stops right now. Half-finished edits stay in the folder.',
    okLabel: 'Stop',
    danger: true,
  });
  if (!ok) return;
  userHalted = true;
  api('stop').catch((e) => alert(e.message));
});
$('#continueBtn').addEventListener('click', () => api('continue', { to: selectedRecipient() }).catch((e) => alert(e.message)));
$('#newBtn').addEventListener('click', () => api('new').catch((e) => alert(e.message)));

(async function init() {
  try { const p = localStorage.getItem('mr.project'); if (p) $('#setup').project.value = p; } catch { /* optional */ }
  connect();
  try {
    const t = await api('check');
    $('#tools').innerHTML = ['claude', 'codex', 'git'].map((k) =>
      t[k].ok ? `<span>✓ ${k}: ${esc(t[k].version)}</span>` : `<span class="bad">✗ ${k} not found. Install it first (see README).</span>`).join('');
  } catch { $('#tools').textContent = ''; }
})();
