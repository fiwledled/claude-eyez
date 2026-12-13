import { spawn, spawnSync, type ChildProcess } from 'node:child_process';

/** Every child process we start, so nothing survives the MCP server. */
const active = new Set<ChildProcess>();

export interface RunOptions {
  cwd?: string;
  timeoutMs?: number;
  /** cap for captured stdout (bytes); stderr keeps the last 64 KiB */
  maxStdoutBytes?: number;
  /** extra environment variables (merged over process.env) */
  env?: Record<string, string>;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/**
 * Kills the process AND its children. On Windows, child.kill() only ends the direct
 * process, so e.g. an ffmpeg started by yt-dlp would survive and keep the pipes open.
 */
function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.pid === undefined) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else {
    child.kill('SIGKILL');
  }
}

/**
 * Runs a binary WITHOUT a shell (arguments are passed as an array, so URLs and
 * paths can never be interpreted as shell syntax).
 */
export function run(command: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
  const maxStdout = options.maxStdoutBytes ?? 64 * 1024 * 1024;
  return new Promise<RunResult>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: options.env ? { ...process.env, ...options.env } : process.env,
    });
    active.add(child);

    const stdout: Buffer[] = [];
    let stdoutBytes = 0;
    let stderr = '';
    let timedOut = false;
    let settled = false;

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes >= maxStdout) return;
      stdout.push(chunk);
      stdoutBytes += chunk.length;
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-64 * 1024);
    });

    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (exitGrace) clearTimeout(exitGrace);
      active.delete(child);
      resolve({ code, stdout: Buffer.concat(stdout).toString('utf8'), stderr, timedOut });
    };

    let exitGrace: ReturnType<typeof setTimeout> | null = null;
    const timer =
      options.timeoutMs !== undefined
        ? setTimeout(() => {
            timedOut = true;
            killTree(child);
          }, options.timeoutMs)
        : null;

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      active.delete(child);
      reject(err);
    });
    // 'close' waits for the pipes; if a grandchild still holds them, do not hang forever.
    child.on('exit', (code) => {
      exitGrace = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(code);
      }, 3000);
    });
    child.on('close', (code) => finish(code));
  });
}

export function killAllChildren(): void {
  for (const child of active) killTree(child);
  active.clear();
}

process.on('exit', killAllChildren);
