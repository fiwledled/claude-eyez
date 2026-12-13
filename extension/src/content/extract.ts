/**
 * Injected ON DEMAND (scripting.executeScript) into the tab the user shared via
 * activeTab. Never declared as a permanent content script.
 *
 * What it reads: visible text nodes, headings, link hrefs, image alt text, a few
 * <meta> tags, document.title and location.href (sanitised).
 * What it NEVER reads: input/textarea/select values, password fields' contents,
 * document.cookie, localStorage, sessionStorage, IndexedDB. (ESLint rules and
 * scripts/check-forbidden-apis.mjs enforce this in CI.)
 */
import { pickContentRoot, toMarkdown, type DomAdapter } from '../../../shared/dom-markdown.js';
import type { ReadTabParams, TabExtraction } from '../../../shared/protocol.js';
import { sanitizeUrl } from '../../../shared/url-privacy.js';

const domAdapter: DomAdapter<Node> = {
  isText: (n) => n.nodeType === Node.TEXT_NODE,
  isElement: (n) => n.nodeType === Node.ELEMENT_NODE,
  tag: (n) => (n as Element).localName,
  text: (n) => n.nodeValue ?? '',
  attr: (n, name) => (n as Element).getAttribute(name),
  children: (n) => Array.from(n.childNodes),
  isHidden: (n) => {
    const el = n as Element;
    if (typeof el.checkVisibility !== 'function') return false;
    // content of closed <details> (FAQ answers) is still useful text
    if (el.closest('details')) return false;
    return !el.checkVisibility({ visibilityProperty: true });
  },
};

const LOGIN_PATH =
  /(^|[/._-])(login|log-in|logon|signin|sign-in|sign_in|auth|authenticate|authorize|sso|oauth2?|session\/new|entrar|acessar|iniciar-sesion|connexion|anmelden|checkpoint)([/._?-]|$)/i;
const LOGIN_HOSTS =
  /^(accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|appleid\.apple\.com|id\.atlassian\.com|auth0\.com|login\.yahoo\.com|www\.facebook\.com\/login)/i;
const LOGIN_TITLE =
  /\b(sign in|signin|log in|login|entrar|fazer login|acesse sua conta|iniciar sesi[oó]n|connexion|anmelden|se connecter)\b/i;
const LOGIN_PHRASES =
  /(you (must|need to) (be )?(log|sign)(ged)? ?in|please (log|sign) ?in|(sign|log) ?in to (continue|view|see|access|read)|session (has )?expired|login required|authentication required|fa[çc]a (o )?login para|entre para (continuar|ver|acessar)|inicie sess[aã]o|sess[aã]o expir(ou|ada)|voc[eê] precisa (estar logado|entrar)|continue with google|continuar com o google)/i;

/** Login heuristics. Detects the PRESENCE of a password field, never its contents. */
function detectAuth(mainText: string): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  let score = 0;

  const passwordFields = document.querySelectorAll('input[type="password" i]');
  const visiblePassword = Array.from(passwordFields).some((el) =>
    typeof el.checkVisibility === 'function' ? el.checkVisibility() : true,
  );
  if (visiblePassword) {
    score += 3;
    reasons.push('visible password field');
  }
  const hostAndPath = `${location.hostname}${location.pathname}`;
  if (LOGIN_HOSTS.test(hostAndPath)) {
    score += 3;
    reasons.push('identity provider domain');
  } else if (LOGIN_PATH.test(location.pathname)) {
    score += 2;
    reasons.push('login-like URL');
  }
  const heading = document.querySelector('h1')?.textContent ?? '';
  if (LOGIN_TITLE.test(`${document.title} ${heading}`)) {
    score += 2;
    reasons.push('login-like title');
  }
  if (LOGIN_PHRASES.test(mainText.slice(0, 20000))) {
    score += 3;
    reasons.push('"please log in" message');
  }
  if (mainText.length < 1500) {
    score += 1;
    reasons.push('very little content');
  }
  return { score, reasons };
}

function metaContent(selector: string): string | undefined {
  const value = document.querySelector<HTMLMetaElement>(selector)?.content.trim();
  return value ? value : undefined;
}

function extract(params: ReadTabParams): TabExtraction {
  const body = document.body;
  if (!body) return { status: 'ERROR', message: 'The page has no <body>.' };

  const root = pickContentRoot<Node>(body, domAdapter);
  const result = toMarkdown<Node>(root, domAdapter, { baseUrl: location.href, maxLinks: params.maxLinks });
  const auth = detectAuth(result.markdown);
  const url = sanitizeUrl(location.href) ?? location.origin;
  const title = document.title.trim();

  if (auth.score >= 4) {
    // Do not ship the page content of a login screen; only what Claude needs to pause.
    return { status: 'AUTH_REQUIRED', title, url, auth };
  }

  return {
    status: 'OK',
    title,
    url,
    lang: document.documentElement.lang || undefined,
    description: metaContent('meta[name="description"]') ?? metaContent('meta[property="og:description"]'),
    siteName: metaContent('meta[property="og:site_name"]'),
    markdown: result.markdown,
    links: params.includeLinks ? result.links : [],
    headings: result.headings.slice(0, 60),
    auth,
    stats: { rawChars: body.textContent?.length ?? 0, extractedChars: result.markdown.length },
  };
}

(globalThis as unknown as { __claudeEyez?: { extract: typeof extract } }).__claudeEyez = { extract };
