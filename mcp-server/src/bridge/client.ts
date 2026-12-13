import { randomUUID } from 'node:crypto';
import { connect } from 'node:net';
import {
  PROTOCOL_VERSION,
  type BridgeMethod,
  type BridgeResponse,
  type BrowserName,
  type IpcHello,
  type IpcRequest,
  type IpcWelcome,
  type PingResult,
} from '../../../shared/protocol.js';
import { LineDecoder, encodeLine, isRecord } from './framing.js';
import { listSessions, type HostSession } from './session.js';

export class BridgeUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BridgeUnavailableError';
  }
}

interface CallResult {
  welcome: IpcWelcome | null;
  response: BridgeResponse;
}

/** One short-lived local connection per request: connect, authenticate, ask, close. */
function callHost(session: HostSession, method: BridgeMethod, params: unknown, timeoutMs: number): Promise<CallResult> {
  return new Promise<CallResult>((resolve, reject) => {
    const id = randomUUID();
    const decoder = new LineDecoder();
    const socket = connect(session.pipe);
    let welcome: IpcWelcome | null = null;
    let settled = false;

    const finish = (err: Error | null, value?: CallResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else if (value) resolve(value);
    };

    const timer = setTimeout(
      () => finish(new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s waiting for the browser extension`)),
      timeoutMs,
    );

    socket.on('connect', () => {
      const hello: IpcHello = { type: 'hello', token: session.token, protocol: PROTOCOL_VERSION };
      socket.write(encodeLine(hello));
    });

    socket.on('data', (chunk: Buffer) => {
      let messages: unknown[];
      try {
        messages = decoder.push(chunk);
      } catch (err) {
        finish(err as Error);
        return;
      }
      for (const message of messages) {
        if (!isRecord(message)) continue;
        if (message.type === 'welcome') {
          welcome = message as unknown as IpcWelcome;
          const request: IpcRequest = { type: 'request', request: { id, method, params } };
          socket.write(encodeLine(request));
        } else if (message.type === 'response' && isRecord(message.response) && message.response.id === id) {
          finish(null, { welcome, response: message.response as unknown as BridgeResponse });
          return;
        } else if (message.type === 'error') {
          finish(new Error(String(message.error)));
          return;
        }
      }
    });

    socket.on('error', (err) => finish(err));
    socket.on('close', () => finish(new Error('The native host closed the connection')));
  });
}

export interface BrowserInfo {
  session: HostSession;
  ping: PingResult | null;
  error: string | null;
}

export async function listBrowsers(timeoutMs = 3000): Promise<BrowserInfo[]> {
  const sessions = await listSessions();
  return Promise.all(
    sessions.map(async (session): Promise<BrowserInfo> => {
      try {
        const { response } = await callHost(session, 'ping', {}, timeoutMs);
        if (!response.ok) return { session, ping: null, error: response.error ?? 'unknown error' };
        return { session, ping: response.result as PingResult, error: null };
      } catch (err) {
        return { session, ping: null, error: (err as Error).message };
      }
    }),
  );
}

export interface BrowserCallOptions {
  browser?: BrowserName | undefined;
  timeoutMs?: number;
}

/**
 * Sends a request to the browser the user most recently focused (or the one
 * explicitly requested). Throws BridgeUnavailableError when no browser with the
 * extension is connected.
 */
export async function requestBrowser(
  method: BridgeMethod,
  params: unknown,
  options: BrowserCallOptions = {},
): Promise<{ browser: BrowserName; result: unknown }> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const browsers = (await listBrowsers()).filter((b) => b.ping !== null);
  const candidates = options.browser
    ? browsers.filter((b) => (b.ping?.browser ?? b.session.browser) === options.browser)
    : browsers;

  if (candidates.length === 0) {
    throw new BridgeUnavailableError(
      options.browser
        ? `No ${options.browser} window with the Claude Eyez extension is connected.`
        : 'No browser with the Claude Eyez extension is connected.',
    );
  }

  candidates.sort((a, b) => (b.ping?.lastFocusAt ?? 0) - (a.ping?.lastFocusAt ?? 0));
  const chosen = candidates[0];
  if (!chosen) throw new BridgeUnavailableError('No browser available.');

  const { response } = await callHost(chosen.session, method, params, timeoutMs);
  if (!response.ok) throw new Error(response.error ?? 'The extension returned an error');
  return { browser: chosen.ping?.browser ?? chosen.session.browser, result: response.result };
}
