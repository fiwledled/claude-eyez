/**
 * `claude-eyez-mcp setup` / `uninstall` — registers the Native Messaging host for
 * Chrome, Brave, Edge, Chromium and Firefox, for the CURRENT USER only (no admin):
 *   - Windows: HKCU registry keys (via reg.exe, no shell) -> manifest files
 *   - macOS/Linux: manifest files inside each installed browser's profile folder
 *
 * The host script itself is copied to ~/.claude-eyez/bin/native-host.mjs so it no
 * longer depends on where the package/repo lives, and syncNativeHost() keeps that
 * copy up to date every time a newer MCP server starts (auto-update channel).
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHROME_EXTENSION_IDS, FIREFOX_EXTENSION_ID, NATIVE_HOST_NAME } from '../../shared/protocol.js';
import { run } from './media/exec.js';
import { DATA_DIR, LOCAL_BIN_DIR } from './paths.js';
import { VERSION, compareVersions } from './version.js';

const IS_WIN = process.platform === 'win32';
export const HOST_FILE = join(LOCAL_BIN_DIR, 'native-host.mjs');
const HOST_VERSION_FILE = join(LOCAL_BIN_DIR, 'native-host.version');
const LAUNCHER = join(LOCAL_BIN_DIR, IS_WIN ? 'claude-eyez-host.cmd' : 'claude-eyez-host');
const NM_DIR = join(DATA_DIR, 'native-messaging');

const WIN_CHROMIUM_KEYS = [
  'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts',
  'HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts',
  'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts',
  'HKCU\\Software\\Chromium\\NativeMessagingHosts',
];
const WIN_FIREFOX_KEY = 'HKCU\\Software\\Mozilla\\NativeMessagingHosts';

/** [browser profile root, NativeMessagingHosts dir] for macOS/Linux. */
function unixTargets(): { chromium: Array<[string, string]>; firefox: Array<[string, string]> } {
  const h = homedir();
  if (process.platform === 'darwin') {
    const s = join(h, 'Library', 'Application Support');
    return {
      chromium: [
        [join(s, 'Google', 'Chrome'), join(s, 'Google', 'Chrome', 'NativeMessagingHosts')],
        [join(s, 'BraveSoftware', 'Brave-Browser'), join(s, 'BraveSoftware', 'Brave-Browser', 'NativeMessagingHosts')],
        [join(s, 'Microsoft Edge'), join(s, 'Microsoft Edge', 'NativeMessagingHosts')],
        [join(s, 'Chromium'), join(s, 'Chromium', 'NativeMessagingHosts')],
      ],
      firefox: [[join(s, 'Mozilla'), join(s, 'Mozilla', 'NativeMessagingHosts')]],
    };
  }
  const c = join(h, '.config');
  return {
    chromium: [
      [join(c, 'google-chrome'), join(c, 'google-chrome', 'NativeMessagingHosts')],
      [join(c, 'BraveSoftware', 'Brave-Browser'), join(c, 'BraveSoftware', 'Brave-Browser', 'NativeMessagingHosts')],
      [join(c, 'microsoft-edge'), join(c, 'microsoft-edge', 'NativeMessagingHosts')],
      [join(c, 'chromium'), join(c, 'chromium', 'NativeMessagingHosts')],
    ],
    firefox: [[join(h, '.mozilla'), join(h, '.mozilla', 'native-messaging-hosts')]],
  };
}

function bundledHostPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), 'native-host.mjs');
}

async function sha256(file: string): Promise<string> {
  return createHash('sha256').update(await readFile(file)).digest('hex');
}

async function atomicWrite(file: string, data: string | Buffer, mode = 0o644): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, data, { mode });
  await rename(tmp, file);
}

async function installHostScript(): Promise<void> {
  const source = bundledHostPath();
  if (!existsSync(source)) throw new Error(`native-host.mjs not found next to ${fileURLToPath(import.meta.url)}`);
  const tmp = `${HOST_FILE}.${process.pid}.tmp`;
  await copyFile(source, tmp);
  await rename(tmp, HOST_FILE);
  await writeFile(HOST_VERSION_FILE, `${VERSION}\n`);
}

/**
 * Called on every MCP server start: if the host is installed and this server ships a
 * newer (or same-version, different) host, replace it. Never downgrades. Running host
 * processes keep the old code until the browser restarts it.
 */
export async function syncNativeHost(): Promise<'updated' | 'current' | 'not-installed' | 'skipped'> {
  if (!existsSync(LAUNCHER) || !existsSync(HOST_FILE)) return 'not-installed';
  const source = bundledHostPath();
  if (!existsSync(source)) return 'skipped';
  let installed = '0.0.0';
  try {
    installed = (await readFile(HOST_VERSION_FILE, 'utf8')).trim() || '0.0.0';
  } catch {
    /* unknown version */
  }
  if (compareVersions(VERSION, installed) < 0) return 'current';
  if ((await sha256(source)) === (await sha256(HOST_FILE))) return 'current';
  await installHostScript();
  return 'updated';
}

export async function installedHostVersion(): Promise<string | null> {
  try {
    return (await readFile(HOST_VERSION_FILE, 'utf8')).trim() || null;
  } catch {
    return null;
  }
}

function manifests(extensionIds: string[]): { chrome: string; firefox: string } {
  const base = { name: NATIVE_HOST_NAME, description: 'Claude Eyez local bridge (open source, no network)', path: LAUNCHER, type: 'stdio' };
  return {
    chrome: `${JSON.stringify({ ...base, allowed_origins: extensionIds.map((id) => `chrome-extension://${id}/`) }, null, 2)}\n`,
    firefox: `${JSON.stringify({ ...base, allowed_extensions: [FIREFOX_EXTENSION_ID] }, null, 2)}\n`,
  };
}

async function reg(args: string[]): Promise<boolean> {
  const res = await run('reg.exe', args, { timeoutMs: 15_000 });
  return res.code === 0;
}

export interface SetupOptions {
  extraExtensionIds?: string[];
}

export async function setup(options: SetupOptions = {}): Promise<string[]> {
  const report: string[] = [];
  const ids = Array.from(new Set([...CHROME_EXTENSION_IDS, ...(options.extraExtensionIds ?? [])]));
  if (ids.some((id) => !/^[a-p]{32}$/.test(id))) throw new Error('Invalid Chrome extension ID (expected 32 letters a-p).');

  await mkdir(LOCAL_BIN_DIR, { recursive: true, mode: 0o700 });
  if (!IS_WIN) await chmod(DATA_DIR, 0o700);

  await installHostScript();
  report.push(`host script   ${HOST_FILE} (v${VERSION})`);

  // The browser starts this launcher. Absolute node path: GUI apps on macOS do not see the shell PATH.
  if (IS_WIN) {
    // chcp 65001 lets cmd.exe read UTF-8 paths (accented user names); its output goes to nul
    // because stdout is the Native Messaging channel.
    await atomicWrite(LAUNCHER, `@echo off\r\nchcp 65001 >nul\r\n"${process.execPath}" "${HOST_FILE}" %*\r\n`);
  } else {
    await atomicWrite(LAUNCHER, `#!/bin/sh\nexec "${process.execPath}" "${HOST_FILE}" "$@"\n`, 0o755);
  }
  report.push(`launcher      ${LAUNCHER}`);

  const m = manifests(ids);
  if (IS_WIN) {
    await mkdir(NM_DIR, { recursive: true });
    const chromeJson = join(NM_DIR, `${NATIVE_HOST_NAME}.chrome.json`);
    const firefoxJson = join(NM_DIR, `${NATIVE_HOST_NAME}.firefox.json`);
    await atomicWrite(chromeJson, m.chrome);
    await atomicWrite(firefoxJson, m.firefox);
    for (const key of WIN_CHROMIUM_KEYS) {
      const ok = await reg(['add', `${key}\\${NATIVE_HOST_NAME}`, '/ve', '/t', 'REG_SZ', '/d', chromeJson, '/f']);
      report.push(`${ok ? 'registered' : 'FAILED    '}    ${key}\\${NATIVE_HOST_NAME}`);
    }
    const ok = await reg(['add', `${WIN_FIREFOX_KEY}\\${NATIVE_HOST_NAME}`, '/ve', '/t', 'REG_SZ', '/d', firefoxJson, '/f']);
    report.push(`${ok ? 'registered' : 'FAILED    '}    ${WIN_FIREFOX_KEY}\\${NATIVE_HOST_NAME}`);
  } else {
    const targets = unixTargets();
    for (const [kind, list] of [['chromium', targets.chromium], ['firefox', targets.firefox]] as const) {
      for (const [root, dir] of list) {
        if (!existsSync(root)) continue; // browser not installed for this user
        await mkdir(dir, { recursive: true });
        await atomicWrite(join(dir, `${NATIVE_HOST_NAME}.json`), kind === 'chromium' ? m.chrome : m.firefox);
        report.push(`registered    ${join(dir, `${NATIVE_HOST_NAME}.json`)}`);
      }
    }
    if (!report.some((l) => l.startsWith('registered'))) {
      report.push('WARNING: no Chrome/Brave/Edge/Chromium/Firefox profile found. Open your browser once, then run setup again.');
    }
  }
  report.push(`allowed Chrome extension IDs: ${ids.join(', ')}`);
  return report;
}

export async function uninstall(): Promise<string[]> {
  const report: string[] = [];
  if (IS_WIN) {
    for (const key of [...WIN_CHROMIUM_KEYS, WIN_FIREFOX_KEY]) {
      if (await reg(['delete', `${key}\\${NATIVE_HOST_NAME}`, '/f'])) report.push(`removed ${key}\\${NATIVE_HOST_NAME}`);
    }
    await rm(NM_DIR, { recursive: true, force: true });
  } else {
    const t = unixTargets();
    for (const [, dir] of [...t.chromium, ...t.firefox]) {
      const file = join(dir, `${NATIVE_HOST_NAME}.json`);
      if (existsSync(file)) {
        await rm(file, { force: true });
        report.push(`removed ${file}`);
      }
    }
  }
  for (const file of [LAUNCHER, HOST_FILE, HOST_VERSION_FILE]) {
    if (existsSync(file)) {
      await rm(file, { force: true });
      report.push(`removed ${file}`);
    }
  }
  return report;
}
