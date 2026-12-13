import { NodeType, parse, type HTMLElement, type Node, type TextNode } from 'node-html-parser';
import { pickContentRoot, toMarkdown, type DomAdapter } from '../../../shared/dom-markdown.js';
import type { ExtractedLink } from '../../../shared/protocol.js';

const adapter: DomAdapter<Node> = {
  isText: (n) => n.nodeType === NodeType.TEXT_NODE,
  isElement: (n) => n.nodeType === NodeType.ELEMENT_NODE,
  tag: (n) => ((n as HTMLElement).rawTagName ?? '').toLowerCase(),
  text: (n) => (n as TextNode).text,
  attr: (n, name) => (n as HTMLElement).getAttribute(name) ?? null,
  children: (n) => n.childNodes,
};

export interface HtmlDocument {
  title: string;
  description: string | undefined;
  siteName: string | undefined;
  lang: string | undefined;
  markdown: string;
  links: ExtractedLink[];
  headings: string[];
}

function meta(root: HTMLElement, selector: string): string | undefined {
  const value = root.querySelector(selector)?.getAttribute('content')?.trim();
  return value ? value : undefined;
}

/** Server-side equivalent of the extension extractor (used by fetch_url). */
export function htmlToDocument(html: string, baseUrl: string, maxLinks = 25): HtmlDocument {
  const root = parse(html, {
    comment: false,
    blockTextElements: { script: true, noscript: true, style: true },
  });
  const title =
    meta(root, 'meta[property="og:title"]') ?? root.querySelector('title')?.text.replace(/\s+/g, ' ').trim() ?? '';
  const body = root.querySelector('body') ?? root;
  const contentRoot = pickContentRoot<Node>(body, adapter);
  const result = toMarkdown<Node>(contentRoot, adapter, { baseUrl, maxLinks });
  return {
    title,
    description: meta(root, 'meta[name="description"]') ?? meta(root, 'meta[property="og:description"]'),
    siteName: meta(root, 'meta[property="og:site_name"]'),
    lang: root.querySelector('html')?.getAttribute('lang') ?? undefined,
    markdown: result.markdown,
    links: result.links,
    headings: result.headings,
  };
}
