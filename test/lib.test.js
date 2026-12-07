require('./helpers');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { tempDir } = require('./helpers');
const { saveAttachments, DIRECTORY } = require('../lib/attachments');
const gitTools = require('../lib/git');
const { parseClaude, parseCodex } = require('../lib/agents');

const PNG = `data:image/png;base64,${Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64')}`;

test('attachments: valid images are saved, anything else is refused', () => {
  const project = tempDir('attach');
  const [file] = saveAttachments(project, [{ dataUrl: PNG }]);
  assert.ok(file.startsWith(`${DIRECTORY}/`) && file.endsWith('.png'));
  assert.ok(fs.statSync(path.join(project, file)).isFile());
  assert.deepStrictEqual(saveAttachments(project, []), []);
  assert.throws(() => saveAttachments(project, [{ dataUrl: 'data:image/gif;base64,R0lGOD' }]), /PNG or JPEG/);
  assert.throws(() => saveAttachments(project, [{ dataUrl: 'data:image/png;base64,aGVsbG8=' }]), /not a valid/);
  assert.throws(() => saveAttachments(project, Array(5).fill({ dataUrl: PNG })), /up to four/);
});

test('git: checkpoints commit changes, skip secrets and attachments', async () => {
  const repo = tempDir('git');
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  assert.strictEqual(await gitTools.isRepo(repo), true);
  assert.strictEqual(await gitTools.isRepo(tempDir('nogit')), false);

  fs.writeFileSync(path.join(repo, 'app.js'), 'console.log(1);\n');
  fs.writeFileSync(path.join(repo, '.env'), 'TOKEN=abc\n');
  saveAttachments(repo, [{ dataUrl: PNG }]);
  const diff = await gitTools.stageAndDiff(repo);
  assert.deepStrictEqual(diff.files, ['app.js']);
  assert.deepStrictEqual(diff.skipped, ['.env']);
  assert.match(diff.stat, /app\.js/);
  assert.match(diff.patch, /\+console\.log\(1\);/);
  const sha = await gitTools.commit(repo, 'MeetingRoom: test');
  assert.match(sha, /^[0-9a-f]{7,}$/);
  assert.strictEqual(git('ls-files').trim(), 'app.js');
  assert.deepStrictEqual((await gitTools.stageAndDiff(repo)).files, []);
});

test('Claude output: activity, final text, session id and plan usage', () => {
  const events = [];
  const state = { final: null, lastText: '', sessionId: null, errorText: '' };
  const emit = (e) => events.push(e);
  parseClaude({ type: 'system', session_id: '11111111-2222-3333-4444-555555555555' }, emit, state);
  parseClaude({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'a.js' } }, { type: 'text', text: 'Done.' }] } }, emit, state);
  parseClaude({ type: 'rate_limit_event', rate_limit_info: { rateLimitType: 'seven_day', utilization: 0.645, resetsAt: 1900000000 } }, emit, state);
  parseClaude({ type: 'result', result: 'All done.\nNEXT: review', usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2 } }, emit, state);
  assert.strictEqual(state.sessionId, '11111111-2222-3333-4444-555555555555');
  assert.strictEqual(state.final, 'All done.\nNEXT: review');
  assert.deepStrictEqual(events.filter((e) => e.type === 'activity').map((e) => e.text), ['edited a.js', '💭 Done.']);
  assert.strictEqual(events.find((e) => e.limit).limit.usedPercent, 64.5);
  assert.deepStrictEqual(events.find((e) => e.tokens).tokens, { input: 10, output: 5, cached: 2 });
});

test('Codex output: thread id, commands, file changes and final text', () => {
  const events = [];
  const state = { final: null, lastText: '', sessionId: null, errorText: '' };
  const emit = (e) => events.push(e);
  parseCodex({ type: 'thread.started', thread_id: 'abc' }, emit, state);
  parseCodex({ type: 'item.started', item: { type: 'command_execution', command: `"C:\\pwsh.exe" -Command 'git status'` } }, emit, state);
  parseCodex({ type: 'item.completed', item: { type: 'file_change', changes: [{ kind: 'add', path: 'b.js' }] } }, emit, state);
  parseCodex({ type: 'item.completed', item: { type: 'agent_message', text: 'Finished.\nDONE: ok' } }, emit, state);
  parseCodex({ type: 'turn.completed', usage: { input_tokens: 3, output_tokens: 4, cached_input_tokens: 1 } }, emit, state);
  assert.strictEqual(state.sessionId, 'abc');
  assert.strictEqual(state.final, 'Finished.\nDONE: ok');
  assert.deepStrictEqual(events.filter((e) => e.type === 'activity').map((e) => e.text).slice(0, 2), ['ran: git status', 'created b.js']);
});
