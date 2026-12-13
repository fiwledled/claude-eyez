import { readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserName } from '../../../shared/protocol.js';
import { RUN_DIR, ensurePrivateDir } from '../paths.js';
import { isRecord } from './framing.js';

/**
 * Written by a native host while it runs; deleted when it exits.
 * The token is random per host process (32 bytes) and only readable by the
 * current OS user (file mode 0600 inside a 0700 directory on macOS/Linux,
 * user-profile ACLs on Windows).
 */
export interface HostSession {
  pid: number;
  pipe: string;
  token: string;
  browser: BrowserName;
  extensionVersion: string | null;
  startedAt: number;
  protocol: number;
  /** version of the native host script (absent in hosts older than 0.2.0) */
  hostVersion?: string | undefined;
}

export function sessionFilePath(pid: number): string {
  return join(RUN_DIR, `host-${pid}.json`);
}

export async function writeSession(session: HostSession): Promise<void> {
  await ensurePrivateDir(RUN_DIR);
  const file = sessionFilePath(session.pid);
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(session), { mode: 0o600 });
  await rename(tmp, file);
}

export function removeSessionSync(pid: number): void {
  try {
    unlinkSync(sessionFilePath(pid));
  } catch {
    /* already gone */
  }
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function parseSession(value: unknown): HostSession | null {
  if (!isRecord(value)) return null;
  const { pid, pipe, token, browser, extensionVersion, startedAt, protocol, hostVersion } = value;
  if (typeof pid !== 'number' || typeof pipe !== 'string' || typeof token !== 'string') return null;
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  return {
    pid,
    pipe,
    token,
    browser: (typeof browser === 'string' ? browser : 'unknown') as BrowserName,
    extensionVersion: typeof extensionVersion === 'string' ? extensionVersion : null,
    startedAt: typeof startedAt === 'number' ? startedAt : 0,
    protocol: typeof protocol === 'number' ? protocol : 0,
    hostVersion: typeof hostVersion === 'string' ? hostVersion : undefined,
  };
}

/** Lists live native hosts (one per running browser with the extension), newest first. */
export async function listSessions(): Promise<HostSession[]> {
  let names: string[];
  try {
    names = await readdir(RUN_DIR);
  } catch {
    return [];
  }
  const sessions: HostSession[] = [];
  for (const name of names) {
    if (!/^host-\d+\.json$/.test(name)) continue;
    const file = join(RUN_DIR, name);
    let session: HostSession | null;
    try {
      session = parseSession(JSON.parse(await readFile(file, 'utf8')));
    } catch {
      session = null;
    }
    if (!session || !isProcessAlive(session.pid)) {
      await unlink(file).catch(() => undefined);
      if (session && process.platform !== 'win32') await unlink(session.pipe).catch(() => undefined);
      continue;
    }
    sessions.push(session);
  }
  return sessions.sort((a, b) => b.startedAt - a.startedAt);
}
