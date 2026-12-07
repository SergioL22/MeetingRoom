// Runs one turn of an AI agent through its command-line tool and reports what
// it does as simple events:
//   { type: 'activity', text }   something the agent did (edited a file, ran a command, thought aloud)
//   { type: 'final', text }      the agent's closing message for this turn
//   { type: 'error', text }
//   { type: 'usage', tokens?: {input, output, cached}, limit?: {window, status, usedPercent, resetsAt} }
//
// Both CLIs use the user's own subscription (Claude plan / ChatGPT plan).
// The prompt is sent on stdin, never on the command line, so user text can't
// be interpreted by the shell.
const { spawn, execFile } = require('child_process');
const readline = require('readline');
const fs = require('fs');
const path = require('path');

const AGENTS = {
  claude: {
    name: 'Claude',
    vendor: 'Anthropic',
    command: 'claude',
    args: [
      '-p',
      '--output-format', 'stream-json', '--verbose',
      // Edits inside the project are allowed; shell use is limited to safe read-only git and checks.
      '--permission-mode', 'acceptEdits',
      // Don't load the user's MCP connectors (Gmail, Drive, …): the room never uses them,
      // and their tool lists add tokens to every turn.
      '--strict-mcp-config',
      '--allowedTools',
      'Read,Edit,Write,Glob,Grep,Bash(git status:*),Bash(git diff:*),Bash(git log:*),Bash(node --check:*),Bash(npm test:*)',
    ],
    modelArgAt: 0, // where runTurn inserts "--model <name>"
    parse: parseClaude,
  },
  codex: {
    name: 'Codex',
    vendor: 'OpenAI',
    command: 'codex',
    // workspace-write: can edit files inside the project folder; no network.
    args: ['exec', '--json', '-s', 'workspace-write', '--skip-git-repo-check', '-'],
    // Continuing an earlier thread: "-s" is an exec option, so it stays before "resume";
    // the thread id comes last, then "-" (prompt on stdin). No images on resumed turns.
    resumeArgs: (id) => ['exec', '-s', 'workspace-write', 'resume', '--json', '--skip-git-repo-check', id, '-'],
    modelArgAt: 1, // after "exec"
    parse: parseCodex,
  },
};

// ---- output parsers ---------------------------------------------------------

function short(s, n = 140) {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function describeClaudeTool(name, input = {}) {
  const file = input.file_path || input.path || input.notebook_path;
  switch (name) {
    case 'Read': return `read ${file}`;
    case 'Edit': case 'MultiEdit': return `edited ${file}`;
    case 'Write': return `wrote ${file}`;
    case 'Glob': return `looked for files: ${input.pattern}`;
    case 'Grep': return `searched for "${short(input.pattern, 60)}"`;
    case 'Bash': return `ran: ${short(input.command, 100)}`;
    default: return `used ${name}`;
  }
}

function parseClaude(json, emit, state) {
  // The system/init event and the result event both carry the session id (used by --resume).
  if (typeof json.session_id === 'string' && json.session_id) state.sessionId = json.session_id;
  if (json.type === 'assistant' && json.message && Array.isArray(json.message.content)) {
    for (const block of json.message.content) {
      if (block.type === 'text' && block.text.trim()) {
        state.lastText = block.text;
        emit({ type: 'activity', text: `💭 ${short(block.text, 200)}` });
      } else if (block.type === 'tool_use') {
        emit({ type: 'activity', text: describeClaudeTool(block.name, block.input) });
      }
    }
  } else if (json.type === 'rate_limit_event' && json.rate_limit_info) {
    // Plan quota for one window (e.g. five_hour, seven_day). utilization/resetsAt are optional.
    const r = json.rate_limit_info;
    // Full precision (only float noise trimmed) so the weekly cap isn't hit early by
    // rounding 64.5 up to 65; the UI rounds for display.
    const pct = (u) => (typeof u === 'number' ? Math.round((u <= 1 ? u * 100 : u) * 1e6) / 1e6 : null);
    emit({ type: 'usage', limit: {
      window: r.rateLimitType || 'current',
      status: r.status || null,
      usedPercent: pct(r.utilization),
      resetsAt: r.resetsAt || null,
    } });
    // unifiedWindows reports every window at once (five_hour, seven_day), so the
    // weekly figure stays current even when rateLimitType is five_hour.
    if (r.unifiedWindows && typeof r.unifiedWindows === 'object') {
      for (const [window, w] of Object.entries(r.unifiedWindows)) {
        if (!w || typeof w !== 'object') continue;
        emit({ type: 'usage', limit: {
          window, status: w.status || null, usedPercent: pct(w.utilization), resetsAt: w.resetsAt || null,
        } });
      }
    }
  } else if (json.type === 'result') {
    if (json.usage) emit({ type: 'usage', tokens: tokenCounts(json.usage.input_tokens, json.usage.output_tokens, json.usage.cache_read_input_tokens) });
    if (json.is_error) {
      const errors = Array.isArray(json.errors) ? json.errors.join(' ') : '';
      state.errorText = `${state.errorText} ${json.result || ''} ${errors}`;
      emit({ type: 'error', text: json.result || errors || 'Claude reported an error.' });
    }
    else state.final = json.result || state.lastText || '';
  }
}

function tokenCounts(input, output, cached) {
  const n = (v) => (typeof v === 'number' ? v : 0);
  return { input: n(input), output: n(output), cached: n(cached) };
}

function cleanCommand(cmd) {
  // Codex wraps commands as: "...powershell.exe" -Command '<the command>' (or "...")
  const s = String(cmd || '');
  const i = s.search(/\s-Command\s+/i);
  if (i < 0) return s;
  return s.slice(i).replace(/^\s-Command\s+/i, '').replace(/^(['"])([\s\S]*)\1\s*$/, '$2');
}

function parseCodex(json, emit, state) {
  const item = json.item;
  // The first event names the thread, which a later turn can continue with "resume".
  if (json.type === 'thread.started' && typeof json.thread_id === 'string' && json.thread_id) state.sessionId = json.thread_id;
  if (json.type === 'item.started' && item && item.type === 'command_execution') {
    emit({ type: 'activity', text: `ran: ${short(cleanCommand(item.command), 100)}` });
  } else if (json.type === 'item.completed' && item) {
    if (item.type === 'agent_message' && item.text.trim()) {
      state.lastText = item.text;
      emit({ type: 'activity', text: `💭 ${short(item.text, 200)}` });
    } else if (item.type === 'file_change') {
      for (const c of item.changes || []) emit({ type: 'activity', text: `${c.kind === 'add' ? 'created' : c.kind === 'delete' ? 'deleted' : 'edited'} ${c.path}` });
    } else if (item.type === 'command_execution' && item.exit_code && item.exit_code !== 0) {
      emit({ type: 'activity', text: `command failed (exit ${item.exit_code})` });
    } else if (item.type === 'error') {
      state.errorText = item.message || 'Codex reported an error.';
      emit({ type: 'error', text: state.errorText });
    }
  } else if (json.type === 'turn.completed') {
    // codex exec --json reports tokens only; plan quota isn't in this stream.
    if (json.usage) emit({ type: 'usage', tokens: tokenCounts(json.usage.input_tokens, json.usage.output_tokens, json.usage.cached_input_tokens) });
    state.final = state.lastText || '';
  } else if (json.type === 'turn.failed' || json.type === 'error') {
    state.errorText = (json.error && json.error.message) || json.message || 'Codex failed.';
    emit({ type: 'error', text: state.errorText });
  }
}

// ---- runner ------------------------------------------------------------------

// With shell: true, Node joins the arguments with plain spaces, so any
// argument containing spaces or shell characters must be quoted, or the
// shell splits it (e.g. "Bash(git status:*)").
function quoteArg(a) {
  return /[\s()*,&|<>^"%]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a;
}

// Returns { promise, stop, sessionId }. promise resolves to the final message text;
// sessionId() returns the Claude session id / Codex thread id the CLI reported (or null), for resuming.
// If rawLogFile is given, every stdout line and the stderr text are appended
// to it unparsed, so a turn's real CLI output can be inspected afterwards.
// `model` (optional) is a team member's model, e.g. "opus"; room.js validates it
// against MODEL_RE, and it is checked again here because the command runs in a shell.
const MODEL_RE = /^[\w.:[\]-]{1,64}$/;
// `resumeId` (optional) continues an earlier session: Claude "--resume <id>", Codex "exec resume <id>".
// It goes on the shell command line too, so it must be a plain UUID.
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function runTurn(agentId, prompt, cwd, emit, images = [], rawLogFile = null, model = null, resumeId = null) {
  const agent = AGENTS[agentId];
  if (model != null && !MODEL_RE.test(model)) throw new Error(`Invalid model name: ${model}`);
  if (resumeId != null && !SESSION_ID_RE.test(resumeId)) throw new Error(`Invalid session id: ${resumeId}`);
  if (resumeId && agent.resumeArgs && images.length) throw new Error('Images need a fresh Codex turn, not a resumed one.');
  // Only fixed options, a validated model name, a validated session id and
  // server-generated relative image paths go on the command line. User text goes through stdin.
  let args = resumeId && agent.resumeArgs
    ? agent.resumeArgs(resumeId)
    : images.length
      ? [...agent.args.slice(0, -1), ...images.flatMap((file) => ['--image', file]), '--', '-']
      : agent.args;
  // --model goes after the subcommand ("codex exec --model x …"); Claude has none.
  if (model) args = [...args.slice(0, agent.modelArgAt), '--model', model, ...args.slice(agent.modelArgAt)];
  if (resumeId && !agent.resumeArgs) args = [...args, '--resume', resumeId]; // Claude
  const commandLine = [agent.command, ...args.map(quoteArg)].join(' ');
  const child = spawn(commandLine, {
    cwd,
    shell: true, // npm installs the CLIs as .cmd shims on Windows
    windowsHide: true,
    env: process.env,
  });
  const state = { final: null, lastText: '', sessionId: null, errorText: '' };
  let stderr = '';
  let raw = null;
  if (rawLogFile) {
    try {
      fs.mkdirSync(path.dirname(rawLogFile), { recursive: true });
      raw = fs.createWriteStream(rawLogFile, { flags: 'a' });
      raw.on('error', () => { raw = null; }); // logging must never break a turn
      raw.write(`# ${agent.name} turn started ${new Date().toISOString()}\n# command: ${commandLine}\n`);
    } catch { raw = null; }
  }

  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    if (raw) raw.write(`${line}\n`);
    line = line.trim();
    if (!line.startsWith('{')) return;
    try { agent.parse(JSON.parse(line), emit, state); } catch { /* ignore partial/non-JSON lines */ }
  });
  child.stderr.on('data', (d) => { stderr += d.toString(); if (stderr.length > 20000) stderr = stderr.slice(-20000); });

  child.stdin.write(prompt);
  child.stdin.end();

  let stopped = false;
  const promise = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => {
      if (raw) {
        raw.end(`${stderr ? `# stderr (last 20000 chars):\n${stderr}\n` : ''}# exited with code ${code}${stopped ? ' (stopped)' : ''}\n`);
        raw = null;
      }
      if (stopped) return reject(new Error('stopped'));
      if (state.final != null && state.final !== '') return resolve(state.final);
      const resumeError = `${stderr}\n${state.errorText}`;
      const resumeFailed = Boolean(resumeId) && (agentId === 'codex'
        ? !state.sessionId && /no (?:saved )?(?:session|thread|conversation|rollout) found|\b(?:session|thread|conversation|rollout)\b[^\n]{0,100}\b(?:not found|does not exist)|(?:could not|couldn't|failed to|unable to) (?:resume|load) (?:the )?(?:session|thread|conversation|rollout)\b/i.test(resumeError)
        : /no conversation found|session\b[^\n]{0,60}\b(not found|does not exist|invalid)|(could not|couldn't|failed to|unable to) resume/i.test(resumeError));
      const hint = !resumeFailed && /not recognized|ENOENT|not found/i.test(stderr)
        ? `The "${agent.command}" command isn't installed or isn't on PATH.`
        : /auth|login|expired|unauthori[sz]ed/i.test(stderr + (state.lastText || ''))
          ? `${agent.name} isn't signed in. Run "${agent.command} ${agentId === 'claude' ? '/login' : 'login'}" in a terminal.`
          : short(stderr.split('\n').filter(Boolean).slice(-3).join(' '), 400) || `exited with code ${code}`;
      const err = new Error(`${agent.name} didn't finish its turn: ${hint}`);
      // Retry a failed resume, but never replay work after Codex starts the thread.
      err.resumeFailed = resumeFailed;
      reject(err);
    });
  });

  const stop = () => {
    stopped = true;
    if (process.platform === 'win32') execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => {});
    else child.kill('SIGTERM');
  };
  return { promise, stop, sessionId: () => state.sessionId };
}

module.exports = { AGENTS, MODEL_RE, runTurn, parseClaude, parseCodex };
