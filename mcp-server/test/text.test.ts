import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildDocument, cleanText, paginate } from '../src/text/compress.js';
import { htmlToDocument } from '../src/text/html.js';
import { sanitizeUrl } from '../../shared/url-privacy.js';

test('cleanText removes boilerplate, repeated menu lines and extra whitespace', () => {
  const input = [
    'Skip to content',
    'Home',
    'Real   paragraph   with    spaces.',
    'Home',
    'We use cookies to improve your experience',
    'Home',
    '',
    '',
    '',
    'Another paragraph.',
  ].join('\n');
  const { text } = cleanText(input);
  assert.equal(text, 'Home\nReal paragraph with spaces.\n\nAnother paragraph.');
});

test('cleanText keeps code fences untouched', () => {
  const input = '```\n  indented   code\n  indented   code\n  indented   code\n```';
  assert.equal(cleanText(input).text, input);
});

test('cleanText strips README badges and html when asked', () => {
  const input = '[![CI](https://x/badge.svg)](https://x)\n<p align="center">Hello</p>\n![logo](logo.png)';
  assert.equal(cleanText(input, { stripImages: true, stripHtml: true }).text, 'Hello');
});

test('paginate splits on paragraph boundaries and never loses text', () => {
  const paragraphs = Array.from({ length: 50 }, (_, i) => `Paragraph ${i} `.repeat(20).trim());
  const text = paragraphs.join('\n\n');
  const pages = paginate(text, 2000);
  assert.ok(pages.length > 1);
  for (const p of pages) assert.ok(p.length <= 2000);
  assert.equal(pages.join(' ').replace(/\s+/g, ''), text.replace(/\s+/g, ''));
});

test('paginate keeps headings with their content and re-balances split code fences', () => {
  const tree = ['```', ...Array.from({ length: 300 }, (_, i) => `src/folder/file-${i}.ts`), '```'].join('\n');
  const pages = paginate(`## Repository structure\n\n${tree}\n\n## README\n\nHello`, 2000);
  assert.ok(pages.length > 2);
  assert.match(pages[0] ?? '', /^## Repository structure\n\n```\nsrc\/folder\/file-0\.ts/);
  for (const p of pages) {
    assert.ok(p.length <= 2000, `page too long: ${p.length}`);
    assert.equal((p.match(/^```/gm) ?? []).length % 2, 0, 'unbalanced code fence');
  }
});

test('buildDocument adds metadata header and continuation hint', () => {
  const doc = buildDocument({
    source: 'test',
    title: 'T',
    url: 'https://example.com',
    body: Array.from({ length: 40 }, (_, i) => `Line ${i} `.repeat(30)).join('\n\n'),
    maxChars: 2000,
    page: 1,
  });
  assert.match(doc.markdown, /^---\nsource: test\ntitle: T\nurl: https:\/\/example.com/);
  assert.ok(doc.totalPages > 1);
  assert.match(doc.markdown, /page=2/);
});

test('htmlToDocument extracts main content and drops scripts, nav, ads and form fields', () => {
  const html = `<!doctype html><html lang="en"><head><title>My Post</title>
    <meta name="description" content="desc"><script>var secret = 1</script><style>.a{}</style></head>
    <body>
      <nav><a href="/">Home</a><a href="/about">About</a></nav>
      <div class="ad-banner">BUY NOW</div>
      <article>
        <h1>Hello World</h1>
        <p>This is the <b>main</b> text of the article, long enough to be selected as the content root of this page.
           It talks about many things and keeps going for a while so the heuristic picks it.</p>
        <ul><li>First</li><li>Second<ul><li>Nested</li></ul></li></ul>
        <pre><code>const x = 1;\nconsole.log(x);</code></pre>
        <p>Read <a href="https://example.com/doc?utm_source=x&token=abc&id=7">the docs</a>.</p>
        <form><input type="password" value="hunter2"><input type="text" value="me@example.com"></form>
        <table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>
      </article>
      <footer>© 2026 All rights reserved</footer>
    </body></html>`;
  const doc = htmlToDocument(html, 'https://blog.example.com/post');
  assert.equal(doc.title, 'My Post');
  assert.equal(doc.description, 'desc');
  assert.equal(doc.lang, 'en');
  assert.match(doc.markdown, /^# Hello World/);
  assert.match(doc.markdown, /- First\n- Second\n {2}- Nested/);
  assert.match(doc.markdown, /```\nconst x = 1;\nconsole.log\(x\);\n```/);
  assert.match(doc.markdown, /\| A \| B \|\n\| --- \| --- \|\n\| 1 \| 2 \|/);
  for (const forbidden of ['secret', 'BUY NOW', 'About', 'hunter2', 'me@example.com', 'rights reserved']) {
    assert.ok(!doc.markdown.includes(forbidden), `should not contain ${forbidden}`);
  }
  assert.deepEqual(doc.links, [{ text: 'the docs', href: 'https://example.com/doc?id=7' }]);
});

test('sanitizeUrl strips credentials, tokens and trackers', () => {
  assert.equal(
    sanitizeUrl('https://user:pass@site.com/p?session=1&q=ok&utm_campaign=z#access_token=abc'),
    'https://site.com/p?q=ok',
  );
  assert.equal(sanitizeUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeUrl('/rel?x=1', 'https://a.com/b/'), 'https://a.com/rel?x=1');
});

test('regressions: form-wrapped pages, citations, code indexes and "Share ..." sentences', () => {
  const html = `<html><body><form action="/x"><div id="content">
    <h1>Portal</h1>
    <p>Main text inside a page-wide form, long enough to be the content root of this document for sure.[1]</p>
    <p>Browsers are popular.<sup class="reference"><a href="#cite_note-2">[2]</a></sup> See H<sub>2</sub>O and x<sup>2</sup>.</p>
    <input type="password" value="hunter2"><label>Password</label><button>Sign in</button>
  </div></form></body></html>`;
  const doc = htmlToDocument(html, 'https://portal.example.com/');
  assert.match(doc.markdown, /Main text inside a page-wide form/);
  assert.match(doc.markdown, /Browsers are popular\. See H2O and x2\./);
  for (const forbidden of ['hunter2', 'Password', 'Sign in', '[2]']) assert.ok(!doc.markdown.includes(forbidden), forbidden);

  const md = 'Use `arr[0]` and a[i] here.\n- [x] done\nShare price rose 5% today\nShare on Facebook\nCompartilhe';
  assert.equal(cleanText(md).text, 'Use `arr[0]` and a[i] here.\n- [x] done\nShare price rose 5% today');
});

test('cleanText stripHtml removes nested/obfuscated tags and comments', () => {
  const strip = (s: string) => cleanText(s, { stripHtml: true }).text;
  assert.equal(strip('Hello <b>bold</b> world'), 'Hello bold world');
  assert.equal(strip('a <!-- note --> b'), 'a b');
  assert.equal(strip('a <!-- x --!> b'), 'a b');
  for (const evil of ['x <scr<script>ipt>alert(1)</script> y', 'x <<script>script> y', 'x <!<!--- --> y', 'x <!-- open']) {
    const out = strip(evil);
    assert.ok(!/<[a-zA-Z/]/.test(out) && !/<script/i.test(out) && !out.includes('<!--'), `${evil} -> ${out}`);
  }
  assert.equal(strip('if a < b and c > d'), 'if a < b and c > d');
});

test('table cells escape backslashes before pipes', () => {
  const html = `<html><body><article>
    <p>Enough text here so this article gets picked as the main content root of the page, really.</p>
    <table><tr><th>H1</th><th>H2</th></tr><tr><td>a\\|b</td><td>x|y</td></tr></table>
  </article></body></html>`;
  const { markdown } = htmlToDocument(html, 'https://example.com/');
  const row = markdown.split('\n').find((l) => l.includes('a\\'));
  assert.ok(row, markdown);
  assert.ok(row.includes('a\\\\\\|b'), row);
  assert.ok(row.includes('x\\|y'), row);
});
