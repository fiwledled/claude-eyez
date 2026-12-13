// Packs the build outputs into deterministic ZIP files + SHA256SUMS.
// Deterministic = sorted entries, fixed timestamps (1980-01-01), no extra
// metadata, "stored" (uncompressed) entries. Two builds of the same commit on
// different machines must produce byte-identical archives (checked in CI).
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'release');
const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

async function listFiles(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(full)));
    else out.push(full);
  }
  return out;
}

function zip(entries) {
  const DOS_TIME = 0;
  const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}

async function packDir(dir, zipName) {
  const files = (await listFiles(dir)).map((f) => relative(dir, f).replace(/\\/g, '/')).sort();
  const entries = [];
  for (const name of files) entries.push({ name, data: await readFile(join(dir, name)) });
  const buf = zip(entries);
  await writeFile(join(outDir, zipName), buf);
  return buf;
}

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

const artifacts = {
  [`claude-eyez-chrome-${version}.zip`]: await packDir(join(root, 'extension', 'dist', 'chrome'), `claude-eyez-chrome-${version}.zip`),
  [`claude-eyez-firefox-${version}.zip`]: await packDir(join(root, 'extension', 'dist', 'firefox'), `claude-eyez-firefox-${version}.zip`),
  [`claude-eyez-mcp-server-${version}.zip`]: await packDir(join(root, 'mcp-server', 'dist'), `claude-eyez-mcp-server-${version}.zip`),
  [`claude-eyez-plugin-${version}.zip`]: await packDir(join(root, 'claude-plugin'), `claude-eyez-plugin-${version}.zip`),
};

const sums = Object.entries(artifacts)
  .map(([name, buf]) => `${createHash('sha256').update(buf).digest('hex')}  ${name}`)
  .join('\n');
await writeFile(join(outDir, 'SHA256SUMS'), `${sums}\n`);
console.log(sums);
