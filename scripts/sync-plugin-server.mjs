// Copies the bundled MCP server + native host into the Claude Code plugin folder.
// They are COMMITTED to git so a plugin installed straight from GitHub works without
// a build step and has an offline fallback (see claude-plugin/server/launch.mjs).
// CI rebuilds them and fails if the committed copies differ from the source.
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const destDir = join(root, 'claude-plugin', 'server');
await mkdir(destDir, { recursive: true });

const lines = [];
for (const name of ['claude-eyez-mcp.mjs', 'native-host.mjs']) {
  const dest = join(destDir, name);
  await copyFile(join(root, 'mcp-server', 'dist', name), dest);
  lines.push(`${createHash('sha256').update(await readFile(dest)).digest('hex')}  ${name}`);
}
await writeFile(join(destDir, 'SHA256'), `${lines.join('\n')}\n`);
console.log(`plugin: server bundle synced\n${lines.map((l) => `  ${l}`).join('\n')}`);
