import { spawn, type ChildProcess } from 'node:child_process';

/** Every child process we start, so nothing survives the MCP server. */
const active = new Set<ChildProcess>();

export interface RunOptions {
  cwd?: string;
  timeoutMs?: number;
  /** cap for captured stdout (bytes); stderr keeps the last 64 KiB */
  maxStdoutBytes?: number;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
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
    });
    active.add(child);

    const stdout: Buffer[] = [];
    let stdoutBytes = 0;
    let stderr = '';
    let timedOut = false;

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes >= maxStdout) return;
      stdout.push(chunk);
      stdoutBytes += chunk.length;
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-64 * 1024);
    });

    const timer =
      options.timeoutMs !== undefined
        ? setTimeout(() => {
            timedOut = true;
            child.kill('SIGKILL');
          }, options.timeoutMs)
        : null;

    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      active.delete(child);
      reject(err);
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      active.delete(child);
      resolve({ code, stdout: Buffer.concat(stdout).toString('utf8'), stderr, timedOut });
    });
  });
}

export function killAllChildren(): void {
  for (const child of active) child.kill('SIGKILL');
  active.clear();
}

process.on('exit', killAllChildren);
