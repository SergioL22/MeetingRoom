// Git helpers: after each AI turn, stage the changes, show the diff in the
// room, and save a checkpoint commit so every turn can be undone.
const { execFile } = require('child_process');
const { DIRECTORY } = require('./attachments');

function git(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, maxBuffer: 20 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim()));
      else resolve(stdout);
    });
  });
}

async function isRepo(cwd) {
  try { return (await git(cwd, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true'; } catch { return false; }
}

// Files that should never be committed even if a .gitignore forgets them.
const MAX_PATCH_CHARS = 150000;
const SENSITIVE = /(^|\/)(\.env(\..*)?|.*secret.*|.*\.pem|.*\.key|oauth\.config\.json|credentials.*\.json)$/i;

// Stage everything, drop sensitive files, return { stat, patch, files, skipped }.
async function stageAndDiff(cwd) {
  await git(cwd, ['add', '-A', '--', `:(glob,exclude)**/${DIRECTORY}/**`]);
  const names = (await git(cwd, ['diff', '--cached', '--name-only'])).split('\n').filter(Boolean);
  const skipped = names.filter((n) => SENSITIVE.test(n));
  if (skipped.length) await git(cwd, ['reset', '-q', '--', ...skipped]);
  const files = names.filter((n) => !SENSITIVE.test(n));
  if (!files.length) return { stat: '', patch: '', files, skipped };
  // Independent reads of the same index: run them together.
  let [stat, patch] = await Promise.all([git(cwd, ['diff', '--cached', '--stat']), git(cwd, ['diff', '--cached'])]);
  if (patch.length > MAX_PATCH_CHARS) patch = `${patch.slice(0, MAX_PATCH_CHARS)}\n… (diff truncated)`;
  return { stat, patch, files, skipped };
}

async function commit(cwd, message) {
  await git(cwd, ['commit', '-q', '-m', message]);
  return (await git(cwd, ['rev-parse', '--short', 'HEAD'])).trim();
}

module.exports = { isRepo, stageAndDiff, commit, SENSITIVE };
