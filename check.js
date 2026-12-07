// Quick health check: one tiny turn for each AI. Usage: npm run check [claude|codex]
const { healthCheck } = require('./lib/health');

healthCheck(process.argv[2] ? [process.argv[2]] : undefined, (r) => {
  console.log(`${r.name}: ${r.ok ? 'OK' : `FAILED: ${r.text}`}`);
}).then(
  (results) => process.exit(results.every((r) => r.ok) ? 0 : 1),
  (err) => { console.error(err.message); process.exit(1); },
);
