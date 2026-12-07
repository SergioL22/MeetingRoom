const { SESSIONS, tempDir } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { Room, normalizeTeam } = require('../lib/room');

const newRoom = () => { const events = []; const room = new Room((e) => events.push(e)); return { room, events }; };

// A meeting as it would be after start(), without running any AI.
function fakeMeeting(room, file, extra = {}) {
  room.config = { mode: 'build', project: tempDir('project'), lead: 'claude', team: normalizeTeam(), goal: 'Ship it', roundSize: 10, roundStart: 0, maxTurns: 10, autoExtend: true, waitForUser: false, checkpoint: false, ...extra };
  room.sessionFile = path.join(SESSIONS, file);
}

test('normalizeTeam gives the default pair unique ids and names', () => {
  assert.deepStrictEqual(normalizeTeam().map((m) => m.id), ['claude', 'codex']);
  const team = normalizeTeam([{ provider: 'claude' }, { provider: 'claude', model: 'opus' }, { provider: 'claude' }]);
  assert.deepStrictEqual(team.map((m) => m.id), ['claude', 'claude-2', 'claude-3']);
  assert.strictEqual(new Set(team.map((m) => m.name.toLowerCase())).size, 3);
  assert.throws(() => normalizeTeam([{ provider: 'claude' }]), /2 to 4/);
  assert.throws(() => normalizeTeam([{ provider: 'claude' }, { provider: 'gpt' }]), /Unknown AI/);
  assert.throws(() => normalizeTeam([{ provider: 'claude', model: 'x; rm -rf /' }, { provider: 'codex' }]), /Invalid model/);
});

test('bursts of events are saved together, and status changes save at once', async () => {
  const { room, events } = newRoom();
  fakeMeeting(room, 'burst.json');
  for (let i = 0; i < 50; i += 1) room.push({ kind: 'activity', who: 'claude', text: `step ${i}` });
  assert.strictEqual(events.filter((e) => e.type === 'entry').length, 50, 'every event is still broadcast live');
  assert.ok(!fs.existsSync(room.sessionFile), 'nothing written yet: the write is batched');
  room.setStatus('paused');
  const saved = JSON.parse(fs.readFileSync(room.sessionFile, 'utf8'));
  assert.strictEqual(saved.timeline.length, 50);
  assert.strictEqual(saved.status, 'paused');
  room.push({ kind: 'notice', text: 'later' });
  await new Promise((r) => setTimeout(r, 600));
  assert.strictEqual(JSON.parse(fs.readFileSync(room.sessionFile, 'utf8')).timeline.length, 51, 'the delayed save happens');
  assert.deepStrictEqual(fs.readdirSync(SESSIONS).filter((f) => f.endsWith('.tmp')), [], 'no temp files left behind');
});

test('close() writes a pending save', () => {
  const { room } = newRoom();
  fakeMeeting(room, 'close.json');
  room.push({ kind: 'user', who: 'user', text: 'hello' });
  room.close();
  assert.strictEqual(JSON.parse(fs.readFileSync(room.sessionFile, 'utf8')).timeline[0].text, 'hello');
});

test('listSessions summarizes, sorts newest first and notices changes', () => {
  const { room } = newRoom();
  fakeMeeting(room, 'list-a.json', { goal: 'First goal\nmore detail' });
  room.push({ kind: 'user', who: 'user', text: 'First goal' });
  room.setStatus('done');
  const a = Room.listSessions().find((s) => s.id === 'list-a.json');
  assert.strictEqual(a.title, 'First goal');
  assert.strictEqual(a.status, 'done');
  assert.strictEqual(a.mode, 'build');
  room.setStatus('paused'); // file changes → cached summary is replaced
  assert.strictEqual(Room.listSessions().find((s) => s.id === 'list-a.json').status, 'paused');
});

test('deleting the open meeting removes it and a pending save cannot bring it back', async () => {
  const { room } = newRoom();
  fakeMeeting(room, 'gone.json');
  room.setStatus('paused');
  room.push({ kind: 'notice', text: 'pending' });
  assert.strictEqual(room.deleteSession('gone.json'), true);
  await new Promise((r) => setTimeout(r, 600));
  assert.ok(!fs.existsSync(path.join(SESSIONS, 'gone.json')));
  assert.strictEqual(room.config, null);
  assert.throws(() => room.deleteSession('../x.json'), /Bad meeting id/);
});

test('readRawLog only reads turn logs inside sessions/', () => {
  fs.mkdirSync(path.join(SESSIONS, 'm1'), { recursive: true });
  fs.writeFileSync(path.join(SESSIONS, 'm1', 'turn-3-codex.jsonl'), '{"a":1}\n');
  assert.strictEqual(Room.readRawLog('m1/turn-3-codex.jsonl'), '{"a":1}\n');
  for (const bad of ['../secret.jsonl', 'm1/../../x/turn-1-claude.jsonl', 'm1/notes.txt', '']) {
    assert.throws(() => Room.readRawLog(bad), /Invalid raw output path/);
  }
});

test('buildPrompt puts new user messages first and resumed prompts carry only what is new', () => {
  const { room } = newRoom();
  fakeMeeting(room, 'prompt.json');
  room.turn = 1;
  room.push({ kind: 'user', who: 'user', text: 'Goal text', label: 'Goal' });
  room.push({ kind: 'message', who: 'claude', text: 'I planned it.\nNEXT: write the tests' });
  const since = room.timeline.length + 1;
  room.push({ kind: 'message', who: 'codex', text: 'Tests written.\nNEXT: review' });
  const pending = [room.push({ kind: 'user', who: 'user', text: 'Please also update the README' })];
  const fresh = room.buildPrompt('claude', { pending });
  assert.match(fresh, /MEETING GOAL: Ship it/);
  assert.match(fresh, /YOUR ROLE: Lead/);
  assert.match(fresh, /highest priority[\s\S]*update the README/);
  assert.match(fresh, /HANDOFF\.md/);
  const resumed = room.buildPrompt('claude', { pending, since: since - 1 });
  assert.match(resumed, /NEW SINCE YOUR LAST TURN/);
  assert.doesNotMatch(resumed, /I planned it/, 'its own earlier message is already in its session');
  assert.match(resumed, /Tests written/);
  room.close();
});

test('the weekly stop applies only above the stop point and before the reset', () => {
  const { room } = newRoom();
  room.prefs.weeklyStopPercent = 65;
  const future = Math.floor(Date.now() / 1000) + 3600;
  room.usage = { claude: { limits: { seven_day: { usedPercent: 64.5, resetsAt: future } } } };
  assert.strictEqual(room.weeklyLimitHit(), null);
  room.usage.claude.limits.seven_day.usedPercent = 65;
  assert.ok(room.weeklyLimitHit());
  room.usage.claude.limits.seven_day.resetsAt = Math.floor(Date.now() / 1000) - 1;
  assert.strictEqual(room.weeklyLimitHit(), null);
  room.prefs.weeklyStopPercent = null;
  assert.strictEqual(room.weeklyLimitHit(), null);
});
