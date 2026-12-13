/**
 * Token saver. Every piece of content returned to Claude Code goes through here:
 *   1. normalise whitespace / invisible characters;
 *   2. drop boilerplate lines (cookie banners, "skip to content", share buttons...);
 *   3. drop lines repeated across the page (menus, footers, rolling captions);
 *   4. optional: strip Markdown images/badges and raw HTML tags;
 *   5. paginate deterministically so large content is read in pages, not truncated.
 */
import type { ExtractedLink } from '../../../shared/protocol.js';

export interface CleanOptions {
  /** remove ![alt](src) images and [![badge](...)](...) badges */
  stripImages?: boolean;
  /** remove raw HTML tags left inside Markdown (READMEs) */
  stripHtml?: boolean;
  /** a short line seen this many times is kept only once */
  repeatThreshold?: number;
}

export interface CleanResult {
  text: string;
  removedLines: number;
}

const BOILERPLATE: RegExp[] = [
  /^(accept|allow|reject|decline|manage)( all)? (cookies|cookie settings|preferences)\b/i,
  /\bwe use cookies\b|\b(usamos|utilizamos) cookies\b|\bcookie (policy|settings)\b/i,
  /^(skip|jump) to (main )?(content|navigation)$/i,
  /^(pular|ir) para o conte[uú]do( principal)?$/i,
  /^(share|compartilh(e|ar))( (on|no|na|via) [\w ]{1,20}| (this|isso|esta)( \w+)?)?$/i,
  /^(subscribe|sign up)( now)?( to| for)?( our)? newsletter\b/i,
  /^(assine|inscreva-se)( (a|na|em) nossa)? newsletter\b/i,
  /\ball rights reserved\b|\btodos os direitos reservados\b/i,
  /^(advertisement|publicidade|an[uú]ncio|sponsored|patrocinado|ad)$/i,
  /^(back to top|voltar ao topo|scroll to top)$/i,
  /^(loading|carregando)(\.{3}|…)?$/i,
  /^(menu|search|buscar|pesquisar|close|fechar|toggle navigation|open menu|abrir menu)$/i,
  /^(previous|next|anterior|pr[oó]ximo)( (post|article|artigo|page|p[aá]gina))?$/i,
  /^\[?(music|m[uú]sica|applause|aplausos|laughter|risos)\]?$/i,
];


/** Zero-width / bidi / soft-hyphen characters, built from code points to keep this file ASCII-only. */
const INVISIBLE = new RegExp(
  `[${[
    [0x200b, 0x200f],
    [0x2028, 0x202e],
    [0x2060, 0x2064],
    [0xfeff, 0xfeff],
    [0x00ad, 0x00ad],
  ]
    .map(([from, to]) => `${String.fromCharCode(from ?? 0)}-${String.fromCharCode(to ?? 0)}`)
    .join('')}]`,
  'g',
);

function isStructural(line: string): boolean {
  return /^(```|---|\|[\s:|-]+\||#{1,6}\s*$|>\s*$)/.test(line);
}

/**
 * Removes HTML tags and comments from one line. Repeats until the string stops
 * changing so nested/obfuscated input (`<scr<script>ipt>`, `<!<!--- -->`) cannot
 * leave a tag behind. Comments end at `-->`, `--!>` or, if unterminated, end of line.
 */
function stripHtmlTags(line: string): string {
  let prev: string;
  let cur = line;
  do {
    prev = cur;
    cur = cur.replace(/<!--[\s\S]*?(?:--!?>|$)/g, '').replace(/<\/?[a-zA-Z][^>]*>/g, '');
  } while (cur !== prev);
  return cur;
}

export function cleanText(input: string, options: CleanOptions = {}): CleanResult {
  const repeatThreshold = options.repeatThreshold ?? 3;
  let text = input.replace(/\r\n?/g, '\n').replace(INVISIBLE, '').replace(/\u00a0/g, ' ');

  if (options.stripImages) {
    text = text
      .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, '') // [![badge](img)](link)
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '') // ![alt](img)
      .replace(/^\s*\[!\[[^\n]*$/gm, '');
  }

  const lines = text.split('\n');
  const counts = new Map<string, number>();
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const key = line.trim().toLowerCase();
    if (key.length >= 2 && key.length <= 120 && !isStructural(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const out: string[] = [];
  const seenRepeated = new Set<string>();
  let removed = 0;
  inFence = false;
  for (const rawLine of lines) {
    if (/^\s*```/.test(rawLine)) {
      inFence = !inFence;
      out.push(rawLine.trimEnd());
      continue;
    }
    if (inFence) {
      out.push(rawLine.trimEnd());
      continue;
    }
    let line = rawLine.replace(/[ \t]+$/, '');
    if (options.stripHtml) line = stripHtmlTags(line);
    // collapse inner whitespace but keep list indentation
    line = line.replace(/^(\s*)(.*)$/, (_m, lead: string, rest: string) =>
      (/^([-*+]|\d+\.)\s/.test(rest) ? lead : '') + rest.replace(/[ \t]{2,}/g, ' '),
    );
    const key = line.trim().toLowerCase();

    if (key && key.length < 160 && BOILERPLATE.some((re) => re.test(key))) {
      removed++;
      continue;
    }
    if ((counts.get(key) ?? 0) >= repeatThreshold) {
      if (seenRepeated.has(key)) {
        removed++;
        continue;
      }
      seenRepeated.add(key);
    }
    // consecutive duplicate lines
    const prev = out[out.length - 1];
    if (key && prev !== undefined && prev.trim().toLowerCase() === key) {
      removed++;
      continue;
    }
    out.push(line);
  }

  const cleaned = out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { text: cleaned, removedLines: removed };
}

const FENCE_LINE = /^\s*```(\S*)/gm;

/** Splits one oversized block; code fences cut in half are closed and reopened. */
function hardSplit(block: string, maxChars: number): string[] {
  const budget = maxChars - 8; // room for a closing fence
  const out: string[] = [];
  let rest = block;
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf('\n', budget);
    if (cut < budget * 0.5) cut = rest.lastIndexOf('. ', budget) + 1;
    if (cut < budget * 0.5) cut = rest.lastIndexOf(' ', budget);
    if (cut <= 0) cut = budget;
    let chunk = rest.slice(0, cut).replace(/\s+$/, '');
    rest = rest.slice(cut).replace(/^\n/, '');
    const fences = Array.from(chunk.matchAll(FENCE_LINE));
    if (fences.length % 2 === 1) {
      const lang = fences[fences.length - 1]?.[1] ?? '';
      chunk += '\n```';
      rest = `\`\`\`${lang}\n${rest}`;
    }
    if (chunk.trim()) out.push(chunk);
  }
  if (rest.trim()) out.push(rest);
  return out;
}

/** Splits on paragraph boundaries into pages of at most `maxChars` characters. */
export function paginate(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text];

  // Keep short headings glued to the block that follows them.
  const blocks: string[] = [];
  let heading = '';
  for (const block of text.split(/\n{2,}/)) {
    if (/^#{1,6} /.test(block) && block.length < 200 && !block.includes('\n')) {
      heading = heading ? `${heading}\n\n${block}` : block;
      continue;
    }
    blocks.push(heading ? `${heading}\n\n${block}` : block);
    heading = '';
  }
  if (heading) blocks.push(heading);

  const pieces = blocks.flatMap((b) => (b.length > maxChars ? hardSplit(b, maxChars) : [b]));
  const pages: string[] = [];
  let current = '';
  for (const piece of pieces) {
    if (current && current.length + 2 + piece.length > maxChars) {
      pages.push(current);
      current = piece;
    } else {
      current = current ? `${current}\n\n${piece}` : piece;
    }
  }
  if (current.trim()) pages.push(current);
  return pages.length ? pages : [''];
}

export interface DocumentInput {
  source: string;
  title?: string | undefined;
  url?: string | undefined;
  meta?: Record<string, string | number | boolean | undefined | null>;
  body: string;
  links?: ExtractedLink[] | undefined;
  maxChars: number;
  page: number;
  clean?: CleanOptions;
  /** tool call hint shown when more pages exist */
  continueHint?: string;
}

export interface DocumentOutput {
  markdown: string;
  page: number;
  totalPages: number;
  originalChars: number;
  cleanedChars: number;
}

function yamlValue(value: string | number | boolean): string {
  if (typeof value !== 'string') return String(value);
  return /^[\w ./:@+-]*$/.test(value) && !/^\s|\s$|: /.test(value) ? value : JSON.stringify(value);
}

/** Builds the final, compact Markdown document handed to Claude Code. */
export function buildDocument(input: DocumentInput): DocumentOutput {
  const { text } = cleanText(input.body, input.clean);
  const pages = paginate(text, Math.max(1000, input.maxChars));
  const totalPages = pages.length;
  const page = Math.min(Math.max(1, Math.floor(input.page)), totalPages);
  const content = pages[page - 1] ?? '';

  const header: string[] = ['---', `source: ${input.source}`];
  if (input.title) header.push(`title: ${yamlValue(input.title.slice(0, 300))}`);
  if (input.url) header.push(`url: ${yamlValue(input.url)}`);
  for (const [key, value] of Object.entries(input.meta ?? {})) {
    if (value === undefined || value === null || value === '') continue;
    header.push(`${key}: ${yamlValue(typeof value === 'string' ? value.slice(0, 500) : value)}`);
  }
  const saved = input.body.length > 0 ? Math.round((1 - text.length / input.body.length) * 100) : 0;
  header.push(`chars: ${input.body.length} -> ${text.length} (${saved}% removed as noise)`);
  header.push(`page: ${page}/${totalPages}`);
  header.push(`approx_tokens: ${Math.ceil(content.length / 4)}`);
  header.push('---');

  const parts: string[] = [header.join('\n')];
  if (input.title && !content.startsWith('# ')) parts.push(`# ${input.title.trim()}`);
  parts.push(content || '_(no readable text found)_');

  if (page === 1 && input.links && input.links.length > 0) {
    parts.push(`## Links (${input.links.length})\n${input.links.map((l) => `- [${l.text.replace(/[[\]]/g, '')}](${l.href})`).join('\n')}`);
  }
  if (page < totalPages) {
    parts.push(`> More content: ${totalPages - page} page(s) left. ${input.continueHint ?? 'Call the same tool again'} with page=${page + 1}.`);
  }

  return {
    markdown: parts.join('\n\n'),
    page,
    totalPages,
    originalChars: input.body.length,
    cleanedChars: text.length,
  };
}
