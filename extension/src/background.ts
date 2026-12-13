/**
 * Claude Eyez background (Chrome/Brave: service worker, Firefox: event page).
 *
 * Permissions: activeTab + scripting + nativeMessaging. Nothing else.
 *  - No host permissions: the extension can only read a tab after the user
 *    clicks the toolbar icon (or presses Alt+Shift+E) on it.
 *  - No network access: the only channel is Native Messaging to the local host.
 *  - No storage, cookies, history, downloads or tabs permissions.
 */
import browser, { type Runtime, type Tabs } from 'webextension-polyfill';
import {
  NATIVE_HOST_NAME,
  PROTOCOL_VERSION,
  isBridgeMethod,
  type BridgeResponse,
  type BrowserName,
  type ExtensionHello,
  type PingResult,
  type ReadTabParams,
  type TabExtraction,
} from '../../shared/protocol.js';

/** Tabs the user explicitly shared in this browser session (memory only). */
const sharedTabs = new Set<number>();
let port: Runtime.Port | null = null;
let reconnectAttempts = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
/** Resets the backoff once a connection has stayed up for a while (the host rarely sends anything). */
let stableTimer: ReturnType<typeof setTimeout> | null = null;
let lastFocusAt = 0;

function detectBrowser(): BrowserName {
  const nav = navigator as Navigator & { brave?: unknown; userAgentData?: { brands?: Array<{ brand: string }> } };
  const brands = nav.userAgentData?.brands?.map((b) => b.brand) ?? [];
  if (nav.brave !== undefined || brands.includes('Brave')) return 'brave';
  const ua = navigator.userAgent;
  if (/Firefox\//.test(ua)) return 'firefox';
  if (/Edg\//.test(ua) || brands.includes('Microsoft Edge')) return 'edge';
  if (brands.includes('Google Chrome') || /Chrome\//.test(ua)) return 'chrome';
  return 'chromium';
}

const BROWSER = detectBrowser();
const VERSION = browser.runtime.getManifest().version;

/* ------------------------------- badge / UI ------------------------------- */

async function setTabBadge(tabId: number, shared: boolean): Promise<void> {
  try {
    await browser.action.setBadgeText({ tabId, text: shared ? 'ON' : '' });
    if (shared) await browser.action.setBadgeBackgroundColor({ tabId, color: '#6d28d9' });
    await browser.action.setTitle({
      tabId,
      title: shared
        ? 'Claude Eyez: this tab is shared with Claude Code (read-only)'
        : 'Claude Eyez: click to share this tab with Claude Code',
    });
  } catch {
    /* tab closed */
  }
}

async function setConnectedState(connected: boolean, reason?: string): Promise<void> {
  await browser.action.setBadgeText({ text: connected ? '' : 'OFF' }).catch(() => undefined);
  if (!connected) await browser.action.setBadgeBackgroundColor({ color: '#6b7280' }).catch(() => undefined);
  await browser.action
    .setTitle({
      title: connected
        ? 'Claude Eyez: click to share this tab with Claude Code'
        : `Claude Eyez: not connected to the local host (${reason ?? 'unknown'}). Reconnecting automatically; run install.ps1 / install.sh if it persists.`,
    })
    .catch(() => undefined);
}

/* ---------------------------- native messaging ---------------------------- */

function post(message: unknown): void {
  try {
    port?.postMessage(message);
  } catch {
    /* port died; onDisconnect handles it */
  }
}

function scheduleReconnect(): void {
  if (reconnectTimer) return;
  const delay = Math.min(60_000, 1000 * 2 ** Math.min(reconnectAttempts, 6));
  reconnectAttempts += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delay);
}

function connect(): void {
  if (port) return;
  try {
    port = browser.runtime.connectNative(NATIVE_HOST_NAME);
  } catch {
    port = null;
    void setConnectedState(false);
    scheduleReconnect();
    return;
  }
  port.onMessage.addListener((message: unknown) => {
    reconnectAttempts = 0;
    void handleRequest(message);
  });
  stableTimer = setTimeout(() => {
    reconnectAttempts = 0;
  }, 10_000);
  port.onDisconnect.addListener((p: Runtime.Port) => {
    if (stableTimer) clearTimeout(stableTimer);
    stableTimer = null;
    // Reading the error marks it as "checked" (avoids the "Unchecked runtime.lastError"
    // entry on chrome://extensions) and lets us show the reason in the toolbar tooltip.
    const chromeApi = (globalThis as { chrome?: { runtime?: { lastError?: { message?: string } } } }).chrome;
    const reason = p.error?.message ?? chromeApi?.runtime?.lastError?.message ?? 'disconnected';
    port = null;
    void setConnectedState(false, reason);
    scheduleReconnect();
  });
  const hello: ExtensionHello = { type: 'hello', browser: BROWSER, extensionVersion: VERSION, protocol: PROTOCOL_VERSION };
  post(hello);
  void setConnectedState(true);
}

async function handleRequest(message: unknown): Promise<void> {
  if (typeof message !== 'object' || message === null) return;
  const { id, method, params } = message as { id?: unknown; method?: unknown; params?: unknown };
  if (typeof id !== 'string') return;
  const respond = (response: Omit<BridgeResponse, 'id'>): void => post({ id, ...response });

  if (!isBridgeMethod(method)) {
    respond({ ok: false, error: 'method not allowed' });
    return;
  }
  try {
    if (method === 'ping') {
      const result: PingResult = { browser: BROWSER, extensionVersion: VERSION, sharedTabs: sharedTabs.size, lastFocusAt };
      respond({ ok: true, result });
      return;
    }
    const p = (params ?? {}) as Partial<ReadTabParams>;
    const readParams: ReadTabParams = {
      includeLinks: p.includeLinks !== false,
      maxLinks: Math.min(100, Math.max(0, Number(p.maxLinks ?? 25))),
    };
    respond({ ok: true, result: await readActiveTab(readParams) });
  } catch (err) {
    respond({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
}

/* ------------------------------ tab reading ------------------------------ */

const RESTRICTED_SCHEME = /^(chrome|edge|brave|about|moz-extension|chrome-extension|view-source|devtools|resource):/i;
const RESTRICTED_HOSTS = new Set(['chromewebstore.google.com', 'addons.mozilla.org', 'microsoftedge.microsoft.com']);

/** Browser-internal pages and extension stores can never be scripted. Matches on the parsed host, not a substring. */
function isRestrictedUrl(raw: string): boolean {
  if (RESTRICTED_SCHEME.test(raw)) return true;
  try {
    const u = new URL(raw);
    return RESTRICTED_HOSTS.has(u.hostname) || (u.hostname === 'chrome.google.com' && u.pathname.startsWith('/webstore'));
  } catch {
    return false;
  }
}

/** Browser error messages that mean "this page can never be scripted". */
// ("Cannot access contents of the page" is the no-permission error, so it is NOT listed here.)
const RESTRICTED_ERROR = /cannot be scripted|extensions gallery|(chrome|edge|brave|about|moz-extension|chrome-extension|view-source|devtools|resource):/i;

async function readActiveTab(params: ReadTabParams): Promise<TabExtraction> {
  const [tab]: Tabs.Tab[] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab || tab.id === undefined) return { status: 'NO_ACTIVE_TAB' };
  const tabId = tab.id;

  // Without the user's click, tab.url is not even visible to us (no "tabs" permission).
  if (tab.url && isRestrictedUrl(tab.url)) {
    return { status: 'UNSUPPORTED_PAGE', message: 'Browser internal pages and extension stores cannot be read.' };
  }

  try {
    await browser.scripting.executeScript({ target: { tabId }, files: ['content/extract.js'] });
    const [injection] = await browser.scripting.executeScript({
      target: { tabId },
      func: (p: ReadTabParams) => {
        const api = (globalThis as unknown as { __claudeEyez?: { extract: (x: ReadTabParams) => unknown } }).__claudeEyez;
        return api ? api.extract(p) : { status: 'ERROR', message: 'extractor not loaded' };
      },
      args: [params],
    });
    const result = injection?.result as TabExtraction | undefined;
    if (!result) return { status: 'ERROR', message: 'The page returned no result.' };
    sharedTabs.add(tabId);
    void setTabBadge(tabId, true);
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    sharedTabs.delete(tabId);
    void setTabBadge(tabId, false);
    if (RESTRICTED_ERROR.test(message)) {
      return { status: 'UNSUPPORTED_PAGE', message };
    }
    return {
      status: 'PERMISSION_REQUIRED',
      message: 'This tab has not been shared yet (or it navigated to another site since). The user must click the Claude Eyez icon on it.',
    };
  }
}

/* -------------------------------- events -------------------------------- */

// The user's click is the consent: activeTab grants temporary access to THIS tab only.
browser.action.onClicked.addListener((tab: Tabs.Tab) => {
  connect();
  if (tab.id === undefined) return;
  sharedTabs.add(tab.id);
  void setTabBadge(tab.id, true);
});

browser.tabs.onRemoved.addListener((tabId: number) => {
  sharedTabs.delete(tabId);
});

browser.windows.onFocusChanged.addListener((windowId: number) => {
  if (windowId !== browser.windows.WINDOW_ID_NONE) lastFocusAt = Date.now();
});

browser.runtime.onStartup.addListener(() => connect());
browser.runtime.onInstalled.addListener(() => connect());

connect();
