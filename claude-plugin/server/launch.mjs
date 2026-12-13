#!/usr/bin/env node
// Claude Eyez plugin launcher (this file is source code, not generated).
//
// Update channel, chosen with CLAUDE_EYEZ_CHANNEL:
//   "npm" (default) -> `npx -y claude-eyez-mcp@latest`: every Claude Code start runs the
//                      newest version published on npm (with npm provenance).
//   "bundled"       -> the copy shipped inside this plugin (pinned; updates only when the
//                      plugin itself is updated). Also used automatically as a fallback
//                      when npm/npx is unavailable or offline.
//
// stdout is the MCP channel: this launcher never prints anything to it.
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bundled = join(here, 'claude-eyez-mcp.mjs');
const channel = (process.env.CLAUDE_EYEZ_CHANNEL ?? 'npm').toLowerCase();
let child = null;

function forward(signal) {
  process.on(signal, () => {
    if (child && !child.killed) child.kill(signal);
    else process.exit(0);
  });
}
forward('SIGINT');
forward('SIGTERM');

function runBundled(reason) {
  if (reason) process.stderr.write(`[claude-eyez] ${reason}; starting the bundled server instead.\n`);
  child = spawn(process.execPath, [bundled], { stdio: 'inherit' });
  child.on('exit', (code) => process.exit(code ?? 0));
}

function runNpm() {
  const isWindows = process.platform === 'win32';
  // Fixed arguments only. On Windows npx is a .cmd file, which Node can only start through a shell.
  child = spawn(isWindows ? 'npx.cmd' : 'npx', ['-y', '--prefer-online', 'claude-eyez-mcp@latest'], {
    stdio: ['inherit', 'pipe', 'inherit'],
    shell: isWindows,
    windowsHide: true,
  });
  let spoke = false;
  child.stdout.on('data', (chunk) => {
    spoke = true;
    process.stdout.write(chunk);
  });
  child.on('error', (err) => {
    if (!spoke) runBundled(`npx could not start (${err.message})`);
  });
  child.on('exit', (code) => {
    // npx failed before the server said anything (offline, registry down, npm missing).
    if (!spoke && code !== 0) runBundled(`npx exited with code ${code}`);
    else process.exit(code ?? 0);
  });
}

if (channel === 'bundled') runBundled();
else runNpm();
