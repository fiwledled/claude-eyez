#!/usr/bin/env node
import { createRequire as __claudeEyezCreateRequire } from 'node:module';
const require = __claudeEyezCreateRequire(import.meta.url);

// src/native-host.ts
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmod as chmod2, unlink as unlink2 } from "node:fs/promises";
import { closeSync, fstatSync, ftruncateSync, openSync, unlinkSync as unlinkSync2, writeSync } from "node:fs";
import { join as join3 } from "node:path";
import { createServer } from "node:net";

// ../shared/protocol.ts
var PROTOCOL_VERSION = 1;
var BRIDGE_METHODS = ["ping", "read_active_tab"];
function isBridgeMethod(value) {
  return typeof value === "string" && BRIDGE_METHODS.includes(value);
}

// src/bridge/framing.ts
import { endianness } from "node:os";
import { StringDecoder } from "node:string_decoder";
var LITTLE_ENDIAN = endianness() === "LE";
var MAX_NATIVE_MESSAGE_BYTES = 64 * 1024 * 1024;
var MAX_IPC_LINE_CHARS = 32 * 1024 * 1024;
function encodeNativeMessage(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.alloc(4);
  if (LITTLE_ENDIAN) header.writeUInt32LE(body.length, 0);
  else header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}
var NativeMessageDecoder = class {
  buffer = Buffer.alloc(0);
  push(chunk) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const messages = [];
    while (this.buffer.length >= 4) {
      const length = LITTLE_ENDIAN ? this.buffer.readUInt32LE(0) : this.buffer.readUInt32BE(0);
      if (length > MAX_NATIVE_MESSAGE_BYTES) throw new Error(`Native message too large (${length} bytes)`);
      if (this.buffer.length < 4 + length) break;
      const body = this.buffer.subarray(4, 4 + length);
      this.buffer = this.buffer.subarray(4 + length);
      messages.push(JSON.parse(body.toString("utf8")));
    }
    return messages;
  }
};
function encodeLine(message) {
  return `${JSON.stringify(message)}
`;
}
var LineDecoder = class {
  constructor(maxChars = MAX_IPC_LINE_CHARS) {
    this.maxChars = maxChars;
  }
  maxChars;
  decoder = new StringDecoder("utf8");
  pending = "";
  push(chunk) {
    this.pending += typeof chunk === "string" ? chunk : this.decoder.write(chunk);
    if (this.pending.length > this.maxChars) throw new Error("IPC message too large");
    const parts = this.pending.split("\n");
    this.pending = parts.pop() ?? "";
    return parts.filter((p) => p.trim().length > 0).map((p) => JSON.parse(p));
  }
};
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// src/bridge/session.ts
import { readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { unlinkSync } from "node:fs";
import { join as join2 } from "node:path";

// src/paths.ts
import { createHash } from "node:crypto";
import { chmod, mkdir } from "node:fs/promises";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
var DATA_DIR = process.env.CLAUDE_EYEZ_HOME ?? join(homedir(), ".claude-eyez");
var RUN_DIR = join(DATA_DIR, "run");
var LOCAL_BIN_DIR = join(DATA_DIR, "bin");
var MODELS_DIR = join(DATA_DIR, "models");
var MEDIA_TMP_ROOT = join(tmpdir(), "claude-eyez");
function userTag() {
  let name = "user";
  try {
    name = userInfo().username;
  } catch {
  }
  return createHash("sha256").update(`${name}|${homedir()}`).digest("hex").slice(0, 12);
}
function ipcPathFor(pid) {
  if (process.platform === "win32") return `\\\\.\\pipe\\claude-eyez-${userTag()}-${pid}`;
  return join(RUN_DIR, `host-${pid}.sock`);
}
async function ensurePrivateDir(dir) {
  await mkdir(dir, { recursive: true, mode: 448 });
  if (process.platform !== "win32") await chmod(dir, 448);
}

// src/bridge/session.ts
function sessionFilePath(pid) {
  return join2(RUN_DIR, `host-${pid}.json`);
}
async function writeSession(session2) {
  await ensurePrivateDir(RUN_DIR);
  const file = sessionFilePath(session2.pid);
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(session2), { mode: 384 });
  await rename(tmp, file);
}
function removeSessionSync(pid) {
  try {
    unlinkSync(sessionFilePath(pid));
  } catch {
  }
}

// src/version.ts
var VERSION = true ? "0.1.1" : "0.0.0-dev";

// src/native-host.ts
var MAX_CLIENTS = 8;
var AUTH_TIMEOUT_MS = 5e3;
var token = randomBytes(32).toString("hex");
var tokenBuffer = Buffer.from(token, "utf8");
var pipePath = ipcPathFor(process.pid);
var session = {
  pid: process.pid,
  pipe: pipePath,
  token,
  browser: guessBrowserFromArgs(process.argv.slice(2)),
  extensionVersion: null,
  startedAt: Date.now(),
  protocol: PROTOCOL_VERSION,
  hostVersion: VERSION
};
var pending = /* @__PURE__ */ new Map();
var clients = /* @__PURE__ */ new Set();
function log(message) {
  const line = `${(/* @__PURE__ */ new Date()).toISOString()} [pid ${process.pid}] ${message}
`;
  process.stderr.write(`[claude-eyez-host] ${line}`);
  try {
    const file = join3(DATA_DIR, "host.log");
    const fd = openSync(file, "a", 384);
    try {
      if (fstatSync(fd).size > 64 * 1024) ftruncateSync(fd, 0);
      writeSync(fd, line);
    } finally {
      closeSync(fd);
    }
  } catch {
  }
}
function guessBrowserFromArgs(args) {
  const joined = args.join(" ");
  if (/chrome-extension:\/\//.test(joined)) return "chromium";
  if (/@|moz-extension|\.json/.test(joined)) return "firefox";
  return "unknown";
}
function sendToExtension(message) {
  process.stdout.write(encodeNativeMessage(message));
}
function tokenMatches(candidate) {
  if (typeof candidate !== "string") return false;
  const buf = Buffer.from(candidate, "utf8");
  return buf.length === tokenBuffer.length && timingSafeEqual(buf, tokenBuffer);
}
var nativeDecoder = new NativeMessageDecoder();
process.stdin.on("data", (chunk) => {
  let messages;
  try {
    messages = nativeDecoder.push(chunk);
  } catch (err) {
    log(`invalid frame from extension: ${err.message}`);
    shutdown(1);
    return;
  }
  for (const message of messages) handleExtensionMessage(message);
});
process.stdin.on("end", () => {
  log("browser closed the connection (stdin end)");
  shutdown(0);
});
process.stdin.on("error", () => shutdown(0));
function handleExtensionMessage(message) {
  if (!isRecord(message)) return;
  if (message.type === "hello") {
    if (typeof message.browser === "string") session.browser = message.browser;
    if (typeof message.extensionVersion === "string") session.extensionVersion = message.extensionVersion;
    void writeSession(session).catch((err) => log(`cannot update session: ${err.message}`));
    return;
  }
  if (typeof message.id !== "string") return;
  const socket = pending.get(message.id);
  if (!socket) return;
  pending.delete(message.id);
  const response = { type: "response", response: message };
  if (!socket.destroyed) socket.write(encodeLine(response));
}
function reject(socket, error) {
  const msg = { type: "error", error };
  socket.end(encodeLine(msg));
}
var server = createServer((socket) => {
  if (clients.size >= MAX_CLIENTS) {
    reject(socket, "too many clients");
    return;
  }
  clients.add(socket);
  const decoder = new LineDecoder(8 * 1024 * 1024);
  let authenticated = false;
  const authTimer = setTimeout(() => {
    if (!authenticated) socket.destroy();
  }, AUTH_TIMEOUT_MS);
  socket.on("data", (chunk) => {
    let messages;
    try {
      messages = decoder.push(chunk);
    } catch {
      socket.destroy();
      return;
    }
    for (const message of messages) {
      if (!isRecord(message)) continue;
      if (!authenticated) {
        if (message.type !== "hello" || !tokenMatches(message.token)) {
          reject(socket, "unauthorized");
          return;
        }
        if (message.protocol !== PROTOCOL_VERSION) {
          reject(socket, `protocol mismatch (host ${PROTOCOL_VERSION}, client ${String(message.protocol)})`);
          return;
        }
        authenticated = true;
        clearTimeout(authTimer);
        const welcome = {
          type: "welcome",
          browser: session.browser,
          extensionVersion: session.extensionVersion
        };
        socket.write(encodeLine(welcome));
        continue;
      }
      if (message.type !== "request" || !isRecord(message.request)) continue;
      const { id, method, params } = message.request;
      if (typeof id !== "string" || id.length > 100) continue;
      if (!isBridgeMethod(method)) {
        const res = { type: "response", response: { id, ok: false, error: `method not allowed: ${String(method)}` } };
        socket.write(encodeLine(res));
        continue;
      }
      pending.set(id, socket);
      sendToExtension({ id, method, params });
    }
  });
  const cleanup = () => {
    clearTimeout(authTimer);
    clients.delete(socket);
    for (const [id, s] of pending) if (s === socket) pending.delete(id);
  };
  socket.on("close", cleanup);
  socket.on("error", cleanup);
});
var shuttingDown = false;
function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  removeSessionSync(process.pid);
  if (process.platform !== "win32") {
    try {
      unlinkSync2(pipePath);
    } catch {
    }
  }
  server.close();
  for (const socket of clients) socket.destroy();
  process.exit(code);
}
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
process.on("uncaughtException", (err) => {
  log(`fatal: ${err.message}`);
  shutdown(1);
});
async function main() {
  await ensurePrivateDir(RUN_DIR);
  if (process.platform !== "win32") await unlink2(pipePath).catch(() => void 0);
  await new Promise((resolve, reject2) => {
    server.once("error", reject2);
    server.listen(pipePath, () => resolve());
  });
  if (process.platform !== "win32") await chmod2(pipePath, 384);
  await writeSession(session);
  log(`v${VERSION} started for ${session.browser} (args: ${process.argv.slice(2).join(" ")})`);
}
main().catch((err) => {
  log(`startup failed: ${err.message}`);
  shutdown(1);
});
