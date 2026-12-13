/**
 * Wire protocol shared by the browser extension, the native messaging host
 * and the MCP server. Everything here is plain data: no I/O, no globals.
 *
 *   Claude Code ──stdio──> MCP server ──local IPC (named pipe / unix socket + ephemeral token)──>
 *   native host ──Native Messaging (stdio)──> browser extension
 *
 * No TCP port is ever opened by any component.
 */

/** Native messaging host name (must match the registered host manifest). */
export const NATIVE_HOST_NAME = 'com.claude_eyez.bridge';

/** Bump when a breaking change is made to any message below. */
export const PROTOCOL_VERSION = 1;

/** Stable Chrome/Brave extension ID, derived from the public key in the manifest. */
export const CHROME_EXTENSION_ID = 'hkggcimgdfoojofmnkbnggbckcaimdhl';

/**
 * Every Chrome-family extension ID the native host accepts. When the extension is
 * published on the Chrome Web Store (which assigns its own ID), add that ID here so
 * `claude-eyez-mcp setup` allows both the store build and the developer-mode build.
 */
export const CHROME_EXTENSION_IDS: readonly string[] = [CHROME_EXTENSION_ID];

/** Firefox add-on ID (browser_specific_settings.gecko.id). */
export const FIREFOX_EXTENSION_ID = 'claude-eyez@claude-eyez.local';

/** The only methods the extension will ever execute. Anything else is rejected. */
export const BRIDGE_METHODS = ['ping', 'read_active_tab'] as const;
export type BridgeMethod = (typeof BRIDGE_METHODS)[number];

export type BrowserName = 'chrome' | 'brave' | 'firefox' | 'edge' | 'chromium' | 'unknown';

export interface ReadTabParams {
  includeLinks: boolean;
  maxLinks: number;
}

export interface ExtractedLink {
  text: string;
  href: string;
}

export type TabStatus =
  | 'OK'
  | 'AUTH_REQUIRED'
  | 'PERMISSION_REQUIRED'
  | 'UNSUPPORTED_PAGE'
  | 'NO_ACTIVE_TAB'
  | 'ERROR';

export interface TabExtraction {
  status: TabStatus;
  message?: string;
  title?: string;
  url?: string;
  lang?: string;
  description?: string;
  siteName?: string;
  markdown?: string;
  links?: ExtractedLink[];
  headings?: string[];
  auth?: { score: number; reasons: string[] };
  stats?: { rawChars: number; extractedChars: number };
}

export interface PingResult {
  browser: BrowserName;
  extensionVersion: string;
  sharedTabs: number;
  /** epoch ms of the last time a window of this browser got focus (0 = unknown) */
  lastFocusAt: number;
}

/* ---------- extension <-> native host (Native Messaging frames) ---------- */

export interface BridgeRequest {
  id: string;
  method: BridgeMethod;
  params?: unknown;
}

export interface BridgeResponse {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface ExtensionHello {
  type: 'hello';
  browser: BrowserName;
  extensionVersion: string;
  protocol: number;
}

/* ---------- MCP server <-> native host (newline-delimited JSON over local IPC) ---------- */

export interface IpcHello {
  type: 'hello';
  token: string;
  protocol: number;
}

export interface IpcWelcome {
  type: 'welcome';
  browser: BrowserName;
  extensionVersion: string | null;
}

export interface IpcRequest {
  type: 'request';
  request: BridgeRequest;
}

export interface IpcResponse {
  type: 'response';
  response: BridgeResponse;
}

export interface IpcError {
  type: 'error';
  error: string;
}

export type IpcServerMessage = IpcWelcome | IpcResponse | IpcError;

export function isBridgeMethod(value: unknown): value is BridgeMethod {
  return typeof value === 'string' && (BRIDGE_METHODS as readonly string[]).includes(value);
}
