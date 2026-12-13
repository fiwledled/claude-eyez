// Builds + packs twice from scratch and fails if any byte differs.
// CI additionally compares SHA256SUMS produced on different operating systems.
import { execSync } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const run = (cmd) => execSync(cmd, { cwd: root, stdio: 'inherit' });

async function buildOnce() {
  // Only generated outputs: claude-plugin/server/launch.mjs is source code and must survive.
  for (const dir of [
    'mcp-server/dist',
    'extension/dist',
    'claude-plugin/server/claude-eyez-mcp.mjs',
    'claude-plugin/server/native-host.mjs',
    'claude-plugin/server/SHA256',
    'release',
  ]) {
    await rm(join(root, dir), { recursive: true, force: true });
  }
  run('npm run build');
  run('npm run pack');
  return readFile(join(root, 'release', 'SHA256SUMS'), 'utf8');
}

const first = await buildOnce();
const second = await buildOnce();
if (first !== second) {
  console.error('NOT reproducible:\n--- first\n' + first + '--- second\n' + second);
  process.exit(1);
}
console.log('Reproducible: two clean builds produced identical artifacts.\n' + first);
