/**
 * Local speech-to-text. Nothing is uploaded anywhere: every engine below runs
 * on this machine. Supported engines (first one found wins, or force one with
 * CLAUDE_EYEZ_TRANSCRIBER=<kind>):
 *   - whisper-cpp            : `whisper-cli` + ggml model (CLAUDE_EYEZ_WHISPER_MODEL or ~/.claude-eyez/models/ggml-*.bin)
 *   - whisper-ctranslate2    : faster-whisper CLI
 *   - faster-whisper-python  : `python -c "import faster_whisper"` works
 *   - openai-whisper         : `whisper` CLI
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { MODELS_DIR } from '../paths.js';
import { run } from './exec.js';
import { parseSubtitles, type Cue } from './subtitles.js';
import { findExecutable } from './tools.js';

export type TranscriberKind = 'whisper-cpp' | 'whisper-ctranslate2' | 'faster-whisper-python' | 'openai-whisper';

export interface Transcriber {
  kind: TranscriberKind;
  command: string;
  model: string;
}

const ORDER: TranscriberKind[] = ['whisper-cpp', 'whisper-ctranslate2', 'faster-whisper-python', 'openai-whisper'];
const MODEL_SIZE = process.env.CLAUDE_EYEZ_WHISPER_SIZE ?? 'small';

let cached: Transcriber | null | undefined;

async function findGgmlModel(): Promise<string | null> {
  if (process.env.CLAUDE_EYEZ_WHISPER_MODEL) return process.env.CLAUDE_EYEZ_WHISPER_MODEL;
  try {
    const files = (await readdir(MODELS_DIR)).filter((f) => /^ggml-.*\.bin$/.test(f)).sort();
    const preferred = files.find((f) => f.includes(MODEL_SIZE)) ?? files[0];
    return preferred ? join(MODELS_DIR, preferred) : null;
  } catch {
    return null;
  }
}

async function detect(kind: TranscriberKind): Promise<Transcriber | null> {
  switch (kind) {
    case 'whisper-cpp': {
      const command = await findExecutable(['whisper-cli', 'whisper-cpp']);
      const model = command ? await findGgmlModel() : null;
      return command && model ? { kind, command, model } : null;
    }
    case 'whisper-ctranslate2': {
      const command = await findExecutable(['whisper-ctranslate2']);
      return command ? { kind, command, model: MODEL_SIZE } : null;
    }
    case 'faster-whisper-python': {
      // Try every interpreter: on Windows "python3.exe" is often a Microsoft Store stub
      // (WindowsApps) that cannot import anything, while "python"/"py" are real.
      for (const name of ['python', 'py', 'python3']) {
        const command = await findExecutable([name]);
        if (!command || /[\\/]WindowsApps[\\/]/i.test(command)) continue;
        try {
          const res = await run(command, ['-c', 'import faster_whisper'], { timeoutMs: 60_000 });
          if (res.code === 0) return { kind, command, model: MODEL_SIZE };
        } catch {
          /* try the next interpreter */
        }
      }
      return null;
    }
    case 'openai-whisper': {
      const command = await findExecutable(['whisper']);
      return command ? { kind, command, model: MODEL_SIZE } : null;
    }
  }
}

export async function detectTranscriber(force = false): Promise<Transcriber | null> {
  if (cached !== undefined && !force) return cached;
  const preferred = process.env.CLAUDE_EYEZ_TRANSCRIBER as TranscriberKind | undefined;
  const order = preferred && ORDER.includes(preferred) ? [preferred, ...ORDER.filter((k) => k !== preferred)] : ORDER;
  for (const kind of order) {
    const found = await detect(kind);
    if (found) {
      cached = found;
      return found;
    }
  }
  cached = null;
  return null;
}

/** Self-contained helper written into the (temporary) job folder at runtime. */
const FASTER_WHISPER_SCRIPT = `
import json, sys, wave
import numpy as np
from faster_whisper import WhisperModel
wav, size, lang = sys.argv[1], sys.argv[2], (sys.argv[3] or None)
# The WAV is already 16 kHz mono PCM (ffmpeg): read it directly so we do not depend
# on PyAV, whose API changes have broken faster_whisper.decode_audio before.
with wave.open(wav, "rb") as w:
    audio = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
model = WhisperModel(size, device="cpu", compute_type="int8")
segments, _info = model.transcribe(audio, language=lang, vad_filter=True, beam_size=1)
for s in segments:
    sys.stdout.write(json.dumps({"start": s.start, "text": s.text.strip()}) + "\\n")
    sys.stdout.flush()
`;

async function readFirstVtt(dir: string): Promise<Cue[]> {
  const vtt = (await readdir(dir)).find((f) => f.endsWith('.vtt'));
  if (!vtt) throw new Error('The transcriber produced no output.');
  return parseSubtitles(await readFile(join(dir, vtt), 'utf8'));
}

export async function transcribe(t: Transcriber, wavPath: string, workDir: string, language?: string): Promise<Cue[]> {
  const lang = language?.split(/[-_]/)[0]?.toLowerCase();
  const timeoutMs = Number(process.env.CLAUDE_EYEZ_TRANSCRIBE_TIMEOUT_MIN ?? 60) * 60_000;
  const threads = String(Math.max(1, Math.min(8, availableParallelism() - 1)));
  const outDir = join(workDir, 'out');
  await mkdir(outDir, { recursive: true });

  let res;
  switch (t.kind) {
    case 'whisper-cpp':
      res = await run(t.command, ['-m', t.model, '-f', wavPath, '-l', lang ?? 'auto', '-t', threads, '-np', '-ovtt', '-of', join(outDir, 'transcript')], { timeoutMs });
      if (res.code !== 0) throw new Error(`whisper-cli failed: ${res.stderr.slice(-500)}`);
      return readFirstVtt(outDir);
    case 'whisper-ctranslate2':
      res = await run(t.command, [wavPath, '--model', t.model, '--compute_type', 'int8', '--output_dir', outDir, '--output_format', 'vtt', '--threads', threads, ...(lang ? ['--language', lang] : [])], { timeoutMs });
      if (res.code !== 0) throw new Error(`whisper-ctranslate2 failed: ${res.stderr.slice(-500)}`);
      return readFirstVtt(outDir);
    case 'openai-whisper':
      res = await run(t.command, [wavPath, '--model', t.model, '--fp16', 'False', '--output_dir', outDir, '--output_format', 'vtt', ...(lang ? ['--language', lang] : [])], { timeoutMs });
      if (res.code !== 0) throw new Error(`whisper failed: ${res.stderr.slice(-500)}`);
      return readFirstVtt(outDir);
    case 'faster-whisper-python': {
      const script = join(workDir, 'faster_whisper_transcribe.py');
      await writeFile(script, FASTER_WHISPER_SCRIPT, 'utf8');
      res = await run(t.command, [script, wavPath, t.model, lang ?? ''], { timeoutMs, env: { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' } });
      if (res.code !== 0) throw new Error(`faster-whisper failed: ${res.stderr.slice(-500)}`);
      const cues: Cue[] = [];
      for (const line of res.stdout.split('\n')) {
        if (!line.trim()) continue;
        try {
          const seg = JSON.parse(line) as { start: number; text: string };
          if (seg.text) cues.push({ start: seg.start, text: seg.text });
        } catch {
          /* ignore stray output */
        }
      }
      return cues;
    }
  }
}
