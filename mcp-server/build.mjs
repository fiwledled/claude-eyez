// Bundles the MCP server and the native messaging host into two single, readable
// (non-minified) ESM files. Deterministic: same lockfile + same sources => same bytes.
import * as esbuild from 'esbuild';
import { readFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const outdir = join(here, 'dist');
// Single source of truth for the version (kept in sync by scripts/bump-version.mjs).
const { version } = JSON.parse(await readFile(join(here, 'package.json'), 'utf8'));
await rm(outdir, { recursive: true, force: true });

await esbuild.build({
  absWorkingDir: here,
  entryPoints: {
    'claude-eyez-mcp': 'src/index.ts',
    'native-host': 'src/native-host.ts',
  },
  outdir,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  minify: false,
  sourcemap: false,
  legalComments: 'inline',
  logLevel: 'warning',
  define: { __CLAUDE_EYEZ_VERSION__: JSON.stringify(version) },
  // Shebang for `npx claude-eyez-mcp`; some CommonJS dependencies call require() on Node built-ins.
  banner: {
    js: "#!/usr/bin/env node\nimport { createRequire as __claudeEyezCreateRequire } from 'node:module';\nconst require = __claudeEyezCreateRequire(import.meta.url);",
  },
});

console.log(`mcp-server: built v${version} dist/claude-eyez-mcp.mjs and dist/native-host.mjs`);
