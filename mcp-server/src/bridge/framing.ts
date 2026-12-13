import { endianness } from 'node:os';
import { StringDecoder } from 'node:string_decoder';

const LITTLE_ENDIAN = endianness() === 'LE';

/** Chrome/Firefox accept up to 64 MiB from the extension; 1 MiB the other way. */
export const MAX_NATIVE_MESSAGE_BYTES = 64 * 1024 * 1024;
export const MAX_IPC_LINE_CHARS = 32 * 1024 * 1024;

/** Native Messaging frame: 32-bit length (native byte order) + UTF-8 JSON. */
export function encodeNativeMessage(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.alloc(4);
  if (LITTLE_ENDIAN) header.writeUInt32LE(body.length, 0);
  else header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}

export class NativeMessageDecoder {
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): unknown[] {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const messages: unknown[] = [];
    while (this.buffer.length >= 4) {
      const length = LITTLE_ENDIAN ? this.buffer.readUInt32LE(0) : this.buffer.readUInt32BE(0);
      if (length > MAX_NATIVE_MESSAGE_BYTES) throw new Error(`Native message too large (${length} bytes)`);
      if (this.buffer.length < 4 + length) break;
      const body = this.buffer.subarray(4, 4 + length);
      this.buffer = this.buffer.subarray(4 + length);
      messages.push(JSON.parse(body.toString('utf8')));
    }
    return messages;
  }
}

/** Newline-delimited JSON (JSON.stringify never emits raw newlines). */
export function encodeLine(message: unknown): string {
  return `${JSON.stringify(message)}\n`;
}

export class LineDecoder {
  private readonly decoder = new StringDecoder('utf8');
  private pending = '';

  constructor(private readonly maxChars = MAX_IPC_LINE_CHARS) {}

  push(chunk: Buffer | string): unknown[] {
    this.pending += typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    if (this.pending.length > this.maxChars) throw new Error('IPC message too large');
    const parts = this.pending.split('\n');
    this.pending = parts.pop() ?? '';
    return parts.filter((p) => p.trim().length > 0).map((p) => JSON.parse(p) as unknown);
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
