import { createHash } from 'node:crypto';
import { chmod, mkdir } from 'node:fs/promises';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

/** Everything Claude Eyez keeps on disk lives here (no cookies, no page content). */
export const DATA_DIR = process.env.CLAUDE_EYEZ_HOME ?? join(homedir(), '.claude-eyez');
/** Ephemeral session files of running native hosts (pipe path + one-time token). */
export const RUN_DIR = join(DATA_DIR, 'run');
/** Optional local binaries (yt-dlp, ffmpeg, whisper-cli) searched before PATH. */
export const LOCAL_BIN_DIR = join(DATA_DIR, 'bin');
/** Optional whisper.cpp models (ggml-*.bin). */
export const MODELS_DIR = join(DATA_DIR, 'models');
/** Isolated scratch area for media jobs. Every job folder is deleted in `finally`. */
export const MEDIA_TMP_ROOT = join(tmpdir(), 'claude-eyez');

function userTag(): string {
  let name = 'user';
  try {
    name = userInfo().username;
  } catch {
    /* some containers have no passwd entry */
  }
  return createHash('sha256').update(`${name}|${homedir()}`).digest('hex').slice(0, 12);
}

/**
 * Local IPC endpoint of a native host process. Never a TCP port:
 *  - Windows: a named pipe (\\.\pipe\...), local to this machine;
 *  - macOS/Linux: a unix domain socket inside ~/.claude-eyez/run (mode 0700).
 */
export function ipcPathFor(pid: number): string {
  if (process.platform === 'win32') return `\\\\.\\pipe\\claude-eyez-${userTag()}-${pid}`;
  return join(RUN_DIR, `host-${pid}.sock`);
}

export async function ensurePrivateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') await chmod(dir, 0o700);
}
