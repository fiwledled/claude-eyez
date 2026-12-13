/**
 * DOM -> compact Markdown converter, written against a tiny adapter interface so
 * the very same code runs:
 *   - in the browser extension (live DOM, read-only), and
 *   - in the MCP server (node-html-parser tree for fetch_url).
 *
 * Privacy guarantees enforced here:
 *   - form controls (input/textarea/select/option/button/label...) are dropped BEFORE
 *     anything inside them is read; the converter never asks for the `value`
 *     attribute or property;
 *   - scripts, styles, iframes, navigation, ads and cookie banners are dropped;
 *   - links are passed through sanitizeUrl() (no tokens/credentials in URLs).
 */
import type { ExtractedLink } from './protocol.js';
import { sanitizeUrl } from './url-privacy.js';

export interface DomAdapter<N> {
  isText(node: N): boolean;
  isElement(node: N): boolean;
  /** lowercase tag name */
  tag(node: N): string;
  /** text content of a TEXT node */
  text(node: N): string;
  attr(node: N, name: string): string | null;
  children(node: N): readonly N[];
  /** optional: true when the element is not rendered (browser only) */
  isHidden?(node: N): boolean;
}

export interface MarkdownOptions {
  baseUrl: string;
  maxLinks?: number;
  maxTableRows?: number;
  inlineLinks?: boolean;
  images?: boolean;
}

export interface MarkdownResult {
  markdown: string;
  links: ExtractedLink[];
  headings: string[];
}

const DROP_TAGS = new Set([
  'script', 'style', 'noscript', 'template', 'iframe', 'frame', 'frameset', 'object', 'embed',
  'svg', 'math', 'canvas', 'video', 'audio', 'source', 'track', 'picture', 'map', 'link', 'meta',
  'base', 'head', 'title', 'input', 'textarea', 'select', 'option', 'optgroup', 'button',
  'label', 'datalist', 'output', 'dialog', 'nav', 'footer', 'aside', 'menu', 'search',
  'slot',
]);

const BLOCK_TAGS = new Set([
  'p', 'div', 'section', 'article', 'main', 'header', 'figure', 'figcaption', 'details', 'summary',
  'address', 'dl', 'dt', 'dd', 'center', 'hgroup', 'body', 'html',
]);

const JUNK_ROLES = new Set([
  'navigation', 'banner', 'contentinfo', 'complementary', 'search', 'dialog', 'alertdialog',
  'menu', 'menubar', 'toolbar', 'tablist', 'form', 'tooltip',
]);

const JUNK_CLASS =
  /(^|[\s_-])(ads?|advert\w*|sponsor\w*|promo\w*|cookies?|consent|gdpr|newsletter|subscribe|subscription|popup|modal|overlay|share|sharing|social|related|recommend\w*|outbrain|taboola|sidebar|breadcrumbs?|skip-link|site-header|site-footer|navbar|nav|menu|paywall|banner|toc)([\s_-]|$)/i;

const PROTECTED_TAGS = new Set(['h1', 'article', 'main']);
const SITE_HEADER_KEEP = new Set(['h1', 'h2']);

const CONTENT_HINT = /(^|[\s_-])(content|main|article|post|entry|story|markdown-body|prose|readme)([\s_-]|$)/i;

/** Counts visible-ish text below every element in one pass. */
function measure<N>(root: N, a: DomAdapter<N>, out: Map<N, number>): number {
  if (a.isText(root)) return a.text(root).replace(/\s+/g, ' ').trim().length;
  if (!a.isElement(root)) return 0;
  const tag = a.tag(root);
  if (DROP_TAGS.has(tag)) {
    out.set(root, 0);
    return 0;
  }
  let total = 0;
  for (const child of a.children(root)) total += measure(child, a, out);
  out.set(root, total);
  return total;
}

/**
 * Picks the element that most likely holds the main content (article/main/...)
 * or falls back to the given root (usually <body>).
 */
export function pickContentRoot<N>(body: N, a: DomAdapter<N>): N {
  const lengths = new Map<N, number>();
  const bodyLen = measure(body, a, lengths);
  if (bodyLen === 0) return body;

  let best: N | null = null;
  let bestLen = 0;
  const visit = (node: N): void => {
    if (!a.isElement(node)) return;
    const tag = a.tag(node);
    if (DROP_TAGS.has(tag)) return;
    const role = (a.attr(node, 'role') ?? '').toLowerCase();
    const hint = `${a.attr(node, 'id') ?? ''} ${a.attr(node, 'class') ?? ''}`;
    const isCandidate = tag === 'article' || tag === 'main' || role === 'main' || CONTENT_HINT.test(hint);
    if (isCandidate) {
      const len = lengths.get(node) ?? 0;
      if (len > bestLen) {
        best = node;
        bestLen = len;
      }
    }
    for (const child of a.children(node)) visit(child);
  };
  visit(body);

  if (best !== null && bestLen >= 200 && bestLen >= bodyLen * 0.25) return best;
  return body;
}

class Converter<N> {
  private readonly links = new Map<string, ExtractedLink>();
  private readonly headings: string[] = [];
  private readonly maxLinks: number;
  private readonly maxTableRows: number;

  constructor(
    private readonly a: DomAdapter<N>,
    private readonly root: N,
    private readonly opts: MarkdownOptions,
  ) {
    this.maxLinks = opts.maxLinks ?? 40;
    this.maxTableRows = opts.maxTableRows ?? 40;
  }

  run(): MarkdownResult {
    const raw = this.render(this.root);
    return {
      markdown: normalizeMarkdown(raw),
      links: Array.from(this.links.values()),
      headings: this.headings,
    };
  }

  private containsTag(node: N, tags: Set<string>): boolean {
    for (const child of this.a.children(node)) {
      if (!this.a.isElement(child)) continue;
      if (tags.has(this.a.tag(child))) return true;
      if (this.containsTag(child, tags)) return true;
    }
    return false;
  }

  private isJunk(node: N, tag: string): boolean {
    if (node === this.root) return false;
    const a = this.a;
    if (a.attr(node, 'hidden') !== null) return true;
    if ((a.attr(node, 'aria-hidden') ?? '').toLowerCase() === 'true') return true;
    const style = a.attr(node, 'style');
    if (style && /display\s*:\s*none|visibility\s*:\s*hidden/i.test(style)) return true;
    if (a.isHidden?.(node)) return true;

    const role = (a.attr(node, 'role') ?? '').toLowerCase();
    if (role && JUNK_ROLES.has(role)) return !this.containsTag(node, PROTECTED_TAGS);

    if (tag === 'header' && !this.containsTag(node, SITE_HEADER_KEEP)) return true;

    const hint = `${a.attr(node, 'class') ?? ''} ${a.attr(node, 'id') ?? ''}`;
    if (hint.trim() && JUNK_CLASS.test(hint)) return !this.containsTag(node, PROTECTED_TAGS);
    return false;
  }

  private renderChildren(node: N, listDepth = 0): string {
    let out = '';
    for (const child of this.a.children(node)) out += this.render(child, listDepth);
    return out;
  }

  private inline(node: N): string {
    return this.renderChildren(node).replace(/\s+/g, ' ').trim();
  }

  private rawText(node: N): string {
    const a = this.a;
    if (a.isText(node)) return a.text(node);
    if (!a.isElement(node)) return '';
    const tag = a.tag(node);
    if (tag === 'br') return '\n';
    if (DROP_TAGS.has(tag)) return '';
    let out = '';
    for (const child of a.children(node)) out += this.rawText(child);
    return out;
  }

  private render(node: N, listDepth = 0): string {
    const a = this.a;
    if (a.isText(node)) return a.text(node).replace(/[\s\u00a0]+/g, ' ');
    if (!a.isElement(node)) return '';

    const tag = a.tag(node);
    if (DROP_TAGS.has(tag) || this.isJunk(node, tag)) return '';

    switch (tag) {
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6': {
        const text = this.inline(node);
        if (!text) return '';
        const line = `${'#'.repeat(Number(tag[1]))} ${text}`;
        this.headings.push(line);
        return `\n\n${line}\n\n`;
      }
      case 'br':
        return '\n';
      case 'hr':
        return '\n\n---\n\n';
      case 'pre': {
        const code = this.rawText(node).replace(/^\n+|\s+$/g, '');
        return code ? `\n\n\`\`\`\n${code}\n\`\`\`\n\n` : '';
      }
      case 'code':
      case 'kbd':
      case 'samp': {
        const code = this.rawText(node).replace(/\s+/g, ' ').trim();
        if (!code) return '';
        return code.includes('`') ? `\`\` ${code} \`\`` : `\`${code}\``;
      }
      case 'ul':
      case 'ol':
        return this.list(node, tag === 'ol', listDepth);
      case 'table':
        return this.table(node);
      case 'blockquote': {
        const inner = normalizeMarkdown(this.renderChildren(node, listDepth));
        if (!inner) return '';
        return `\n\n${inner.split('\n').map((l) => `> ${l}`).join('\n')}\n\n`;
      }
      case 'sup': {
        // Footnote/citation markers such as [1] or [citation needed] (Wikipedia & co.) only cost tokens.
        const t = this.inline(node);
        return /^\[(\d{1,3}|[a-z]|note \d+|citation needed|carece de fontes\?)\]$/i.test(t) ? '' : t;
      }
      case 'a':
        return this.anchor(node);
      case 'img': {
        if (!this.opts.images) return '';
        const alt = (a.attr(node, 'alt') ?? '').replace(/\s+/g, ' ').trim();
        return alt.length >= 4 ? ` [img: ${alt}] ` : '';
      }
      case 'li':
        return `\n${this.renderChildren(node, listDepth)}\n`;
      default: {
        const inner = this.renderChildren(node, listDepth);
        return BLOCK_TAGS.has(tag) ? `\n\n${inner}\n\n` : inner;
      }
    }
  }

  private anchor(node: N): string {
    const inner = this.renderChildren(node);
    const text = inner.replace(/\s+/g, ' ').trim();
    const href = this.a.attr(node, 'href');
    if (!href || href.startsWith('#') || /^\s*javascript:/i.test(href)) return inner;
    const url = sanitizeUrl(href, this.opts.baseUrl);
    if (!url) return inner;
    if (text && this.links.size < this.maxLinks && !this.links.has(url)) {
      this.links.set(url, { text: text.slice(0, 100), href: url });
    }
    if (this.opts.inlineLinks && text) return `[${text}](${url})`;
    return inner;
  }

  private list(node: N, ordered: boolean, depth: number): string {
    const a = this.a;
    const indent = '  '.repeat(depth);
    const lines: string[] = [];
    let index = 0;
    for (const child of a.children(node)) {
      if (!a.isElement(child) || a.tag(child) !== 'li') continue;
      if (this.isJunk(child, 'li')) continue;
      index += 1;
      const body = normalizeMarkdown(this.renderChildren(child, depth + 1));
      if (!body) continue;
      const [first = '', ...rest] = body.split('\n');
      lines.push(`${indent}${ordered ? `${index}.` : '-'} ${first}`);
      for (const line of rest) {
        if (!line.trim()) continue;
        lines.push(/^\s/.test(line) ? line : `${indent}  ${line}`);
      }
    }
    return lines.length ? `\n\n${lines.join('\n')}\n\n` : '';
  }

  private collectRows(node: N, rows: N[]): void {
    for (const child of this.a.children(node)) {
      if (!this.a.isElement(child)) continue;
      const tag = this.a.tag(child);
      if (tag === 'tr') rows.push(child);
      else if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') this.collectRows(child, rows);
    }
  }

  private table(node: N): string {
    const rows: N[] = [];
    this.collectRows(node, rows);
    const matrix: string[][] = [];
    for (const row of rows) {
      const cells: string[] = [];
      for (const cell of this.a.children(row)) {
        if (!this.a.isElement(cell)) continue;
        const tag = this.a.tag(cell);
        if (tag !== 'td' && tag !== 'th') continue;
        cells.push(this.inline(cell).replace(/\\/g, '\\\\').replace(/\|/g, '\\|'));
      }
      if (cells.some((c) => c)) matrix.push(cells);
    }
    if (matrix.length === 0) return '';
    const width = Math.max(...matrix.map((r) => r.length));
    if (width <= 1) return `\n\n${matrix.map((r) => r.join(' ')).join('\n\n')}\n\n`;

    const shown = matrix.slice(0, this.maxTableRows);
    const pad = (r: string[]): string[] => [...r, ...Array<string>(width - r.length).fill('')];
    const out = [`| ${pad(shown[0] ?? []).join(' | ')} |`, `|${' --- |'.repeat(width)}`];
    for (const r of shown.slice(1)) out.push(`| ${pad(r).join(' | ')} |`);
    if (matrix.length > shown.length) out.push(`| … (+${matrix.length - shown.length} rows) |`);
    return `\n\n${out.join('\n')}\n\n`;
  }
}

/** Collapses whitespace while keeping code fences and list indentation intact. */
export function normalizeMarkdown(md: string): string {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let inFence = false;
  for (const original of lines) {
    if (/^\s*```/.test(original)) {
      inFence = !inFence;
      out.push(original.trim());
      continue;
    }
    if (inFence) {
      out.push(original.replace(/\s+$/, ''));
      continue;
    }
    let line = original.replace(/[ \t\u00a0]+$/, '');
    const keepIndent = /^\s+([-*]|\d+\.)\s/.test(line);
    line = keepIndent
      ? line.replace(/^(\s*)(.*)$/, (_m, lead: string, rest: string) => lead + rest.replace(/[ \t\u00a0]{2,}/g, ' '))
      : line.trim().replace(/[ \t\u00a0]{2,}/g, ' ');
    out.push(line);
  }
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function toMarkdown<N>(root: N, adapter: DomAdapter<N>, opts: MarkdownOptions): MarkdownResult {
  return new Converter(adapter, root, opts).run();
}
