import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { LOCAL_BIN_DIR } from '../paths.js';
import { run } from './exec.js';

/**
 * Looks for an executable in ~/.claude-eyez/bin first, then in PATH.
 * On Windows only .exe/.com are accepted: .bat/.cmd would require a shell.
 */
export async function findExecutable(names: string[]): Promise<string | null> {
  const dirs = [LOCAL_BIN_DIR, ...(process.env.PATH ?? '').split(delimiter).filter(Boolean)];
  const exts = process.platform === 'win32' ? ['.exe', '.com'] : [''];
  for (const name of names) {
    for (const dir of dirs) {
      for (const ext of exts) {
        const candidate = join(dir, name + ext);
        try {
          await access(candidate, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
          return candidate;
        } catch {
          /* keep looking */
        }
      }
    }
  }
  return null;
}

export async function versionOf(command: string, args: string[] = ['--version']): Promise<string | null> {
  try {
    const res = await run(command, args, { timeoutMs: 15_000, maxStdoutBytes: 64 * 1024 });
    const first = `${res.stdout}\n${res.stderr}`.split('\n').find((l) => l.trim());
    return first?.trim().slice(0, 120) ?? null;
  } catch {
    return null;
  }
}

export class MediaToolMissingError extends Error {
  constructor(public readonly tool: string) {
    super(`${tool} was not found in ${LOCAL_BIN_DIR} or in PATH.`);
    this.name = 'MediaToolMissingError';
  }
}

export function installHelp(): string {
  const local = `Or drop the binaries into ${LOCAL_BIN_DIR} (searched before PATH).`;
  if (process.platform === 'win32') {
    return [
      'Install the local media tools (Windows):',
      '  winget install --id yt-dlp.yt-dlp -e',
      '  winget install --id Gyan.FFmpeg -e',
      '  (or run: .\\install.ps1 -WithMediaTools)',
      'Optional local transcription (when a video has no captions), pick ONE:',
      '  pip install faster-whisper            (recommended, CPU friendly)',
      '  pip install whisper-ctranslate2',
      '  whisper.cpp: put whisper-cli.exe in the bin folder and a ggml model in ~/.claude-eyez/models',
      local,
    ].join('\n');
  }
  if (process.platform === 'darwin') {
    return [
      'Install the local media tools (macOS):',
      '  brew install yt-dlp ffmpeg',
      'Optional local transcription, pick ONE:',
      '  brew install whisper-cpp   (+ a ggml model in ~/.claude-eyez/models)',
      '  pipx install whisper-ctranslate2   or   pip install faster-whisper',
      local,
    ].join('\n');
  }
  return [
    'Install the local media tools (Linux):',
    '  pipx install yt-dlp        (or your distro package)',
    '  sudo apt install ffmpeg    (or dnf/pacman equivalent)',
    'Optional local transcription, pick ONE:',
    '  pipx install whisper-ctranslate2   or   pip install faster-whisper',
    '  whisper.cpp: build whisper-cli and put a ggml model in ~/.claude-eyez/models',
    local,
  ].join('\n');
}
