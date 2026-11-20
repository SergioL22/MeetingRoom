// Quick health check: runs one tiny turn for each AI through the exact same
// code the room uses, in a temporary empty folder. Usage: npm run check
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AGENTS, runTurn } = require('./lib/agents');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meetingroom-check-'));
  const which = process.argv[2] ? [process.argv[2]] : Object.keys(AGENTS);
  let ok = true;
  for (const id of which) {
    process.stdout.write(`${AGENTS[id].name}: `);
    try {
      const reply = await runTurn(id, 'Health check. Do not use any tools. Reply with exactly: pong', dir, () => {}).promise;
      console.log(/pong/i.test(reply) ? 'OK' : `answered, but unexpectedly: ${reply.slice(0, 200)}`);
    } catch (err) {
      ok = false;
      console.log(`FAILED: ${err.message}`);
    }
  }
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(ok ? 0 : 1);
})();
