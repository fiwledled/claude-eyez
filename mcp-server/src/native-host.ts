/**
 * Claude Eyez — Native Messaging host.
 *
 * Started BY THE BROWSER (never by the network) when the extension calls
 * runtime.connectNative('com.claude_eyez.bridge'). It:
 *   1. talks to the extension over stdin/stdout (Native Messaging frames);
 *   2. opens a LOCAL IPC endpoint (Windows named pipe / unix socket, never TCP);
 *   3. writes an ephemeral session file with a random 256-bit token;
 *   4. relays allow-listed requests from authenticated MCP servers to the extension.
 *
 * Nothing is logged to stdout (that channel belongs to the browser). No data is
 * persisted besides the session file, which is deleted on exit.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, unlink } from 'node:fs/promises';
import { closeSync, fstatSync, ftruncateSync, openSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { createServer, type Socket } from 'node:net';
import {
  PROTOCOL_VERSION,
  isBridgeMethod,
  type BridgeResponse,
  type BrowserName,
  type IpcError,
  type IpcResponse,
  type IpcWelcome,
} from '../../shared/protocol.js';
import { LineDecoder, NativeMessageDecoder, encodeLine, encodeNativeMessage, isRecord } from './bridge/framing.js';
import { removeSessionSync, writeSession, type HostSession } from './bridge/session.js';
import { DATA_DIR, RUN_DIR, ensurePrivateDir, ipcPathFor } from './paths.js';
import { VERSION } from './version.js';

const MAX_CLIENTS = 8;
const AUTH_TIMEOUT_MS = 5_000;
const token = randomBytes(32).toString('hex');
const tokenBuffer = Buffer.from(token, 'utf8');
const pipePath = ipcPathFor(process.pid);

const session: HostSession = {
  pid: process.pid,
  pipe: pipePath,
  token,
  browser: guessBrowserFromArgs(process.argv.slice(2)),
  extensionVersion: null,
  startedAt: Date.now(),
  protocol: PROTOCOL_VERSION,
  hostVersion: VERSION,
};

/** request id -> socket of the MCP server that asked */
const pending = new Map<string, Socket>();
const clients = new Set<Socket>();

/**
 * Diagnostics only: lifecycle events and errors, never page content or tokens.
 * Goes to stderr (browser log) and to ~/.claude-eyez/host.log (kept under 64 KB).
 */
function log(message: string): void {
  const line = `${new Date().toISOString()} [pid ${process.pid}] ${message}\n`;
  process.stderr.write(`[claude-eyez-host] ${line}`);
  try {
    const file = join(DATA_DIR, 'host.log');
    const fd = openSync(file, 'a', 0o600);
    try {
      if (fstatSync(fd).size > 64 * 1024) ftruncateSync(fd, 0);
      writeSync(fd, line);
    } finally {
      closeSync(fd);
    }
  } catch {
    /* logging must never break the host */
  }
}

function guessBrowserFromArgs(args: string[]): BrowserName {
  const joined = args.join(' ');
  if (/chrome-extension:\/\//.test(joined)) return 'chromium';
  if (/@|moz-extension|\.json/.test(joined)) return 'firefox';
  return 'unknown';
}

function sendToExtension(message: unknown): void {
  process.stdout.write(encodeNativeMessage(message));
}

function tokenMatches(candidate: unknown): boolean {
  if (typeof candidate !== 'string') return false;
  const buf = Buffer.from(candidate, 'utf8');
  return buf.length === tokenBuffer.length && timingSafeEqual(buf, tokenBuffer);
}

/* ---------------- extension side ---------------- */

const nativeDecoder = new NativeMessageDecoder();

process.stdin.on('data', (chunk: Buffer) => {
  let messages: unknown[];
  try {
    messages = nativeDecoder.push(chunk);
  } catch (err) {
    log(`invalid frame from extension: ${(err as Error).message}`);
    shutdown(1);
    return;
  }
  for (const message of messages) handleExtensionMessage(message);
});

process.stdin.on('end', () => {
  log('browser closed the connection (stdin end)');
  shutdown(0);
});
process.stdin.on('error', () => shutdown(0));

function handleExtensionMessage(message: unknown): void {
  if (!isRecord(message)) return;
  if (message.type === 'hello') {
    if (typeof message.browser === 'string') session.browser = message.browser as BrowserName;
    if (typeof message.extensionVersion === 'string') session.extensionVersion = message.extensionVersion;
    void writeSession(session).catch((err: Error) => log(`cannot update session: ${err.message}`));
    return;
  }
  if (typeof message.id !== 'string') return;
  const socket = pending.get(message.id);
  if (!socket) return;
  pending.delete(message.id);
  const response: IpcResponse = { type: 'response', response: message as unknown as BridgeResponse };
  if (!socket.destroyed) socket.write(encodeLine(response));
}

/* ---------------- MCP server side (local IPC) ---------------- */

function reject(socket: Socket, error: string): void {
  const msg: IpcError = { type: 'error', error };
  socket.end(encodeLine(msg));
}

const server = createServer((socket) => {
  if (clients.size >= MAX_CLIENTS) {
    reject(socket, 'too many clients');
    return;
  }
  clients.add(socket);
  const decoder = new LineDecoder(8 * 1024 * 1024);
  let authenticated = false;
  const authTimer = setTimeout(() => {
    if (!authenticated) socket.destroy();
  }, AUTH_TIMEOUT_MS);

  socket.on('data', (chunk: Buffer) => {
    let messages: unknown[];
    try {
      messages = decoder.push(chunk);
    } catch {
      socket.destroy();
      return;
    }
    for (const message of messages) {
      if (!isRecord(message)) continue;
      if (!authenticated) {
        if (message.type !== 'hello' || !tokenMatches(message.token)) {
          reject(socket, 'unauthorized');
          return;
        }
        if (message.protocol !== PROTOCOL_VERSION) {
          reject(socket, `protocol mismatch (host ${PROTOCOL_VERSION}, client ${String(message.protocol)})`);
          return;
        }
        authenticated = true;
        clearTimeout(authTimer);
        const welcome: IpcWelcome = {
          type: 'welcome',
          browser: session.browser,
          extensionVersion: session.extensionVersion,
        };
        socket.write(encodeLine(welcome));
        continue;
      }
      if (message.type !== 'request' || !isRecord(message.request)) continue;
      const { id, method, params } = message.request;
      if (typeof id !== 'string' || id.length > 100) continue;
      if (!isBridgeMethod(method)) {
        const res: IpcResponse = { type: 'response', response: { id, ok: false, error: `method not allowed: ${String(method)}` } };
        socket.write(encodeLine(res));
        continue;
      }
      pending.set(id, socket);
      sendToExtension({ id, method, params });
    }
  });

  const cleanup = (): void => {
    clearTimeout(authTimer);
    clients.delete(socket);
    for (const [id, s] of pending) if (s === socket) pending.delete(id);
  };
  socket.on('close', cleanup);
  socket.on('error', cleanup);
});

let shuttingDown = false;
function shutdown(code: number): void {
  if (shuttingDown) return;
  shuttingDown = true;
  removeSessionSync(process.pid);
  if (process.platform !== 'win32') {
    try {
      unlinkSync(pipePath);
    } catch {
      /* ignore */
    }
  }
  server.close();
  for (const socket of clients) socket.destroy();
  process.exit(code);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('uncaughtException', (err) => {
  log(`fatal: ${err.message}`);
  shutdown(1);
});

async function main(): Promise<void> {
  await ensurePrivateDir(RUN_DIR);
  if (process.platform !== 'win32') await unlink(pipePath).catch(() => undefined);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(pipePath, () => resolve());
  });
  if (process.platform !== 'win32') await chmod(pipePath, 0o600);
  await writeSession(session);
  log(`v${VERSION} started for ${session.browser} (args: ${process.argv.slice(2).join(' ')})`);
}

main().catch((err: Error) => {
  log(`startup failed: ${err.message}`);
  shutdown(1);
});
