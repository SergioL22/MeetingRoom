// Health check shared by `npm run check` and the Meeting menu: runs one tiny
// turn for each AI through the same code the room uses, in an empty temp folder.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AGENTS, runTurn } = require('./agents');

const PROMPT = 'Health check. Do not use any tools. Reply with exactly: pong';

// Resolves to [{ id, name, ok, text }] (text = what went wrong, if anything).
// The AIs run one after another so their output stays readable in a terminal.
async function healthCheck(ids = Object.keys(AGENTS), onResult = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meetingroom-check-'));
  const results = [];
  try {
    for (const id of ids) {
      if (!AGENTS[id]) throw new Error(`Unknown AI: ${id} (use ${Object.keys(AGENTS).join(' or ')})`);
      let result;
      try {
        const reply = await runTurn(id, PROMPT, dir, () => {}).promise;
        result = /pong/i.test(reply)
          ? { ok: true, text: 'working' }
          : { ok: false, text: `answered, but unexpectedly: ${reply.slice(0, 200)}` };
      } catch (err) {
        result = { ok: false, text: err.message };
      }
      const entry = { id, name: AGENTS[id].name, ...result };
      results.push(entry);
      onResult(entry);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return results;
}

module.exports = { healthCheck };
