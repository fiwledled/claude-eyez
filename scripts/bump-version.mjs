// Usage: npm run release:version -- 0.2.0
// Sets the same version everywhere users can receive an update from:
//   npm package (mcp-server), extension manifest (extension/package.json),
//   Claude Code plugin (plugin.json — Claude Code only offers an update when this changes),
//   and the root package. Then rebuilds so the committed plugin bundle matches.
import { execSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error('Usage: npm run release:version -- <x.y.z>');
  process.exit(1);
}

const files = [
  'package.json',
  'mcp-server/package.json',
  'extension/package.json',
  'claude-plugin/.claude-plugin/plugin.json',
];
for (const rel of files) {
  const file = join(root, rel);
  const json = JSON.parse(await readFile(file, 'utf8'));
  const old = json.version;
  json.version = version;
  await writeFile(file, `${JSON.stringify(json, null, 2)}\n`);
  console.log(`${rel}: ${old} -> ${version}`);
}

execSync('npm install --package-lock-only --ignore-scripts --no-audit', { cwd: root, stdio: 'inherit' });
execSync('npm run build', { cwd: root, stdio: 'inherit' });
console.log(`\nNext: commit, then tag and push:\n  git commit -am "release v${version}"\n  git tag v${version}\n  git push && git push --tags`);
