/**
 * study_media_url pipeline (YouTube / Instagram / TikTok):
 *
 *   1. yt-dlp -J               -> metadata only (no download)
 *   2. captions available?     -> download ONLY the subtitle file (KBs), parse, done
 *   3. otherwise               -> download ONLY the audio track, ffmpeg -> 16 kHz mono WAV,
 *                                 transcribe locally (whisper.cpp / faster-whisper / whisper)
 *
 * Everything lives in an isolated folder: os.tmpdir()/claude-eyez/job-XXXXXX.
 * The folder is ALWAYS deleted in `finally`, success or failure.
 * yt-dlp runs with --ignore-config (so a user config can never inject
 * --cookies-from-browser) and is never given cookies.
 */
import { rmSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { MEDIA_TMP_ROOT } from '../paths.js';
import { run } from './exec.js';
import { cuesToTranscript, parseSubtitles, type Cue } from './subtitles.js';
import { detectTranscriber, transcribe } from './transcribe.js';
import { MediaToolMissingError, findExecutable, installHelp } from './tools.js';
import { detectPlatform, type MediaPlatform } from './urls.js';

export type StudyMode = 'auto' | 'captions' | 'transcribe';

export interface StudyOptions {
  url: string;
  language?: string | undefined;
  mode: StudyMode;
  timestamps: boolean;
  onProgress?: (message: string) => void | Promise<void>;
}

export interface StudyResult {
  platform: MediaPlatform;
  url: string;
  title: string;
  uploader: string | undefined;
  durationSec: number | undefined;
  uploadDate: string | undefined;
  language: string | undefined;
  method: string;
  description: string | undefined;
  transcript: string;
}

export class MediaAuthRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaAuthRequiredError';
  }
}

interface YtInfo {
  id?: string;
  title?: string;
  uploader?: string;
  channel?: string;
  duration?: number;
  upload_date?: string;
  language?: string | null;
  description?: string;
  webpage_url?: string;
  subtitles?: Record<string, unknown>;
  automatic_captions?: Record<string, unknown>;
  is_live?: boolean;
}

const BASE_ARGS = ['--ignore-config', '--no-cache-dir', '--no-playlist', '--no-warnings', '--no-progress', '--no-mtime'];
const AUTH_PATTERN =
  /sign in to confirm|login required|log in|requires authentication|private video|video is private|members-only|age-restricted|confirm your age|use --cookies|cookies-from-browser|this content isn't available|rate-limit reached/i;

function ytError(stderr: string): Error {
  const lastLines = stderr.trim().split('\n').slice(-3).join(' ').slice(0, 600);
  if (AUTH_PATTERN.test(stderr)) {
    return new MediaAuthRequiredError(
      `The platform requires login for this content. Claude Eyez never uses cookies or credentials, so it cannot access it. (${lastLines})`,
    );
  }
  return new Error(`yt-dlp failed: ${lastLines}`);
}

function baseLang(code: string): string {
  return code.split(/[-_]/)[0]?.toLowerCase() ?? code.toLowerCase();
}

export function chooseSubtitle(info: YtInfo, wanted?: string): { key: string; auto: boolean } | null {
  const manual = Object.keys(info.subtitles ?? {}).filter((k) => k !== 'live_chat');
  const auto = Object.keys(info.automatic_captions ?? {});
  const prefs = [wanted, info.language ?? undefined, 'en', 'pt'].filter((x): x is string => Boolean(x)).map(baseLang);
  const match = (keys: string[], lang: string): string | undefined =>
    keys.find((k) => k.toLowerCase() === lang) ?? keys.find((k) => baseLang(k) === lang && !k.endsWith('-orig'));

  for (const lang of prefs) {
    const m = match(manual, lang);
    if (m) return { key: m, auto: false };
  }
  // YouTube labels the auto-captions in the spoken language "<lang>-orig";
  // every other auto key is a machine translation, so prefer the original.
  const original = auto.find((k) => k.endsWith('-orig'));
  if (original) return { key: original, auto: true };
  for (const lang of prefs) {
    const m = match(auto, lang);
    if (m) return { key: m, auto: true };
  }
  const firstManual = manual[0];
  return firstManual ? { key: firstManual, auto: false } : null;
}

async function findFile(dir: string, pattern: RegExp): Promise<string | null> {
  const name = (await readdir(dir)).find((f) => pattern.test(f));
  return name ? join(dir, name) : null;
}

/** Removes job folders left behind by a crash (normal runs clean up in `finally`). */
export async function sweepStaleJobs(maxAgeMs = 6 * 3600_000): Promise<void> {
  let names: string[];
  try {
    names = await readdir(MEDIA_TMP_ROOT);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith('job-')) continue;
    const dir = join(MEDIA_TMP_ROOT, name);
    try {
      const info = await stat(dir);
      if (Date.now() - info.mtimeMs > maxAgeMs) await rm(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

export async function studyMedia(options: StudyOptions): Promise<StudyResult> {
  const { platform, url } = detectPlatform(options.url);
  const progress = async (msg: string): Promise<void> => {
    await options.onProgress?.(msg);
  };

  const ytDlp = await findExecutable(['yt-dlp']);
  if (!ytDlp) throw new MediaToolMissingError('yt-dlp');

  await mkdir(MEDIA_TMP_ROOT, { recursive: true, mode: 0o700 });
  const workDir = await mkdtemp(join(MEDIA_TMP_ROOT, 'job-'));
  activeJobs.add(workDir);

  try {
    await progress('Reading metadata (no download)…');
    const meta = await run(ytDlp, [...BASE_ARGS, '--skip-download', '-J', url], { cwd: workDir, timeoutMs: 120_000 });
    if (meta.code !== 0) throw ytError(meta.stderr);
    const info = JSON.parse(meta.stdout) as YtInfo;
    if (info.is_live) throw new Error('Live streams are not supported.');

    const result: StudyResult = {
      platform,
      url: info.webpage_url ?? url,
      title: info.title ?? '(untitled)',
      uploader: info.uploader ?? info.channel,
      durationSec: info.duration,
      uploadDate: info.upload_date?.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'),
      language: info.language ?? undefined,
      method: '',
      description: info.description?.trim() || undefined,
      transcript: '',
    };

    let cues: Cue[] | null = null;

    // ---- 1) captions: a few KB instead of the whole media file ----
    if (options.mode !== 'transcribe') {
      const choice = chooseSubtitle(info, options.language);
      if (choice) {
        await progress(`Downloading ${choice.auto ? 'auto-generated' : 'manual'} captions (${choice.key})…`);
        const subs = await run(
          ytDlp,
          [
            ...BASE_ARGS,
            '--skip-download',
            choice.auto ? '--write-auto-subs' : '--write-subs',
            '--sub-langs',
            choice.key,
            '--sub-format',
            'vtt/srt/best',
            '-o',
            join(workDir, 'subs.%(ext)s'),
            url,
          ],
          { cwd: workDir, timeoutMs: 120_000 },
        );
        const file = subs.code === 0 ? await findFile(workDir, /\.(vtt|srt)$/i) : null;
        if (file) {
          cues = parseSubtitles(await readFile(file, 'utf8'));
          result.method = `captions (${choice.auto ? 'auto-generated' : 'manual'}, ${choice.key})`;
          result.language = choice.key.replace(/-orig$/, '');
        }
      }
      if (!cues?.length && options.mode === 'captions') {
        throw new Error('No captions available for this video. Retry with mode="auto" or mode="transcribe" to transcribe the audio locally.');
      }
    }

    // ---- 2) local transcription of the audio track only ----
    if (!cues?.length) {
      const ffmpeg = await findExecutable(['ffmpeg']);
      if (!ffmpeg) throw new MediaToolMissingError('ffmpeg');
      const transcriber = await detectTranscriber();
      if (!transcriber) throw new MediaToolMissingError('a local transcriber (whisper-cli / faster-whisper / whisper)');

      const maxMinutes = Number(process.env.CLAUDE_EYEZ_MAX_MEDIA_MINUTES ?? 180);
      if (info.duration && info.duration > maxMinutes * 60) {
        throw new Error(`Media is ${Math.round(info.duration / 60)} min long; the local transcription limit is ${maxMinutes} min (CLAUDE_EYEZ_MAX_MEDIA_MINUTES).`);
      }

      await progress('Downloading the audio track only (low bitrate)…');
      const audio = await run(
        ytDlp,
        [
          ...BASE_ARGS,
          '-f',
          'bestaudio[abr<=96]/bestaudio/worstaudio/worst',
          '--max-filesize',
          '600M',
          '--ffmpeg-location',
          ffmpeg,
          '-o',
          join(workDir, 'audio.%(ext)s'),
          url,
        ],
        { cwd: workDir, timeoutMs: 30 * 60_000 },
      );
      if (audio.code !== 0) throw ytError(audio.stderr);
      const audioFile = await findFile(workDir, /^audio\./);
      if (!audioFile) throw new Error('yt-dlp did not produce an audio file.');

      await progress('Converting to 16 kHz mono WAV…');
      const wav = join(workDir, 'audio16k.wav');
      const conv = await run(
        ffmpeg,
        ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', audioFile, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav],
        { cwd: workDir, timeoutMs: 20 * 60_000 },
      );
      if (conv.code !== 0) throw new Error(`ffmpeg failed: ${conv.stderr.slice(-400)}`);
      await rm(audioFile, { force: true }); // the original audio is no longer needed

      await progress(`Transcribing locally with ${transcriber.kind} (${transcriber.model})… this can take a while.`);
      cues = await transcribe(transcriber, wav, workDir, options.language ?? info.language ?? undefined);
      result.method = `local transcription (${transcriber.kind}, model ${transcriber.model.split(/[\\/]/).pop() ?? ''})`;
    }

    result.transcript = cuesToTranscript(cues, { timestamps: options.timestamps });
    if (!result.transcript) throw new Error('No speech/text could be extracted from this media.');
    return result;
  } finally {
    // Mandatory cleanup: media, audio, WAV, subtitles and helper scripts are erased.
    // A cleanup failure must not hide the real result/error; leftovers are removed by
    // sweepStaleJobs() on the next start.
    try {
      await rm(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (err) {
      process.stderr.write(`[claude-eyez] could not delete ${workDir} yet: ${(err as Error).message}\n`);
    } finally {
      activeJobs.delete(workDir);
    }
  }
}

/** Job folders currently in use; erased synchronously if the server is killed mid-job. */
const activeJobs = new Set<string>();

export function cleanupActiveJobsSync(): void {
  for (const dir of activeJobs) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* best effort; sweepStaleJobs() catches leftovers on next start */
    }
  }
  activeJobs.clear();
}

export { installHelp };
