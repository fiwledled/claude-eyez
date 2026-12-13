/** WebVTT / SRT parsing tuned for YouTube auto-captions (which repeat every line twice). */

export interface Cue {
  start: number;
  text: string;
}

export function parseTimestamp(value: string): number {
  const parts = value.trim().replace(',', '.').split(':').map(Number);
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + (Number.isFinite(part) ? part : 0);
  return seconds;
}

export function formatTimestamp(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(sec).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
};

/** Removes markup tags (<00:00:01.000>, <c>, <i>, <v Speaker>) until none are left. */
function stripCueTags(text: string): string {
  let prev: string;
  let cur = text;
  do {
    prev = cur;
    cur = cur.replace(/<[^>]*>/g, '');
  } while (cur !== prev);
  // drop a dangling unterminated tag opener such as "<script" at the end
  return cur.replace(/<[a-zA-Z/!][^>]*$/, '');
}

function cleanCueText(text: string): string {
  return stripCueTags(text)
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (m) => ENTITIES[m] ?? m)
    .replace(/\{\\[^}]*\}/g, '') // SSA override tags
    .replace(/[ \t]+/g, ' ')
    .trim();
}

export function parseSubtitles(content: string): Cue[] {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const cues: Cue[] = [];
  const timing = /^\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s+-->\s+/;
  for (let i = 0; i < lines.length; i++) {
    const match = timing.exec(lines[i] ?? '');
    if (!match?.[1]) continue;
    const start = parseTimestamp(match[1]);
    const textLines: string[] = [];
    i++;
    while (i < lines.length && (lines[i] ?? '').trim() !== '') {
      textLines.push(lines[i] ?? '');
      i++;
    }
    const text = textLines.map(cleanCueText).filter(Boolean).join('\n');
    if (text) cues.push({ start, text });
  }
  return cues;
}

export interface TranscriptOptions {
  timestamps: boolean;
  /** seconds between [mm:ss] markers / paragraphs */
  intervalSec?: number;
}

/** Turns cues into compact paragraphs, dropping the rolling duplicates of auto-captions. */
export function cuesToTranscript(cues: Cue[], options: TranscriptOptions): string {
  const interval = options.intervalSec ?? 30;
  const recent: string[] = [];
  const paragraphs: string[] = [];
  let current = '';
  let paragraphStart = Number.NEGATIVE_INFINITY;

  for (const cue of cues) {
    for (const rawLine of cue.text.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      const key = line.toLowerCase();
      if (recent.includes(key)) continue;
      recent.push(key);
      if (recent.length > 4) recent.shift();

      if (cue.start - paragraphStart >= interval) {
        if (current) paragraphs.push(current);
        current = options.timestamps ? `[${formatTimestamp(cue.start)}] ` : '';
        paragraphStart = cue.start;
      }
      current += (current && !current.endsWith(' ') ? ' ' : '') + line;
    }
  }
  if (current) paragraphs.push(current);
  return paragraphs.join('\n\n');
}
