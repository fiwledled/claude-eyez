import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LineDecoder, NativeMessageDecoder, encodeLine, encodeNativeMessage } from '../src/bridge/framing.js';
import { assertPublicHost, isPrivateAddress } from '../src/net/net-guard.js';
import { parseRepo } from '../src/github.js';

test('isPrivateAddress blocks loopback, LAN, link-local, CGNAT and IPv6 locals', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '224.0.0.1']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111', '140.82.112.3']) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test('isPrivateAddress sees IPv4 hidden in IPv6 forms produced by the URL parser', () => {
  for (const url of [
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:169.254.169.254]/',
    'http://[::127.0.0.1]/',
    'http://[::ffff:0:10.0.0.1]/',
    'http://[2002:a9fe:a9fe::]/',
    'http://[2002:7f00:1::1]/',
    'http://[64:ff9b::7f00:1]/',
    'http://[0:0:0:0:0:0:0:1]/',
    'http://[fe80::1]/',
  ]) {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
    assert.equal(isPrivateAddress(host), true, `${url} -> ${host}`);
  }
  for (const url of ['http://[2606:4700:4700::1111]/', 'http://[2002:808:808::]/', 'http://[::ffff:8.8.8.8]/']) {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
    assert.equal(isPrivateAddress(host), false, `${url} -> ${host}`);
  }
});

test('assertPublicHost refuses localhost and private literals', async () => {
  await assert.rejects(assertPublicHost('localhost'));
  await assert.rejects(assertPublicHost('printer.local'));
  await assert.rejects(assertPublicHost('127.0.0.1'));
  await assert.rejects(assertPublicHost('[::1]'));
});

test('native messaging frames round-trip, even when split across chunks', () => {
  const frame = Buffer.concat([encodeNativeMessage({ id: '1', text: 'olá 👀' }), encodeNativeMessage({ id: '2' })]);
  const decoder = new NativeMessageDecoder();
  const out = [...decoder.push(frame.subarray(0, 3)), ...decoder.push(frame.subarray(3, 20)), ...decoder.push(frame.subarray(20))];
  assert.deepEqual(out, [{ id: '1', text: 'olá 👀' }, { id: '2' }]);
});

test('native messaging decoder rejects oversized frames', () => {
  const header = Buffer.alloc(4);
  header.writeUInt32LE(0xffffffff, 0);
  assert.throws(() => new NativeMessageDecoder().push(header));
});

test('line decoder handles multi-byte characters split across chunks', () => {
  const bytes = Buffer.from(encodeLine({ t: 'ação' }) + encodeLine({ t: 2 }));
  const decoder = new LineDecoder();
  const out = [...decoder.push(bytes.subarray(0, 9)), ...decoder.push(bytes.subarray(9))];
  assert.deepEqual(out, [{ t: 'ação' }, { t: 2 }]);
});

test('parseRepo understands short names and tree/blob URLs, rejects other hosts', () => {
  assert.deepEqual(parseRepo('vercel/next.js'), { owner: 'vercel', repo: 'next.js' });
  assert.deepEqual(parseRepo('https://github.com/a/b/blob/main/src/x.ts'), { owner: 'a', repo: 'b', ref: 'main', path: 'src/x.ts' });
  assert.deepEqual(parseRepo('https://github.com/a/b.git'), { owner: 'a', repo: 'b' });
  assert.throws(() => parseRepo('https://gitlab.com/a/b'));
});

test('compareVersions orders semver numerically', async () => {
  const { compareVersions } = await import('../src/version.js');
  assert.ok(compareVersions('0.10.0', '0.9.9') > 0);
  assert.ok(compareVersions('0.1.0', '0.2.0') < 0);
  assert.equal(compareVersions('1.2.3', '1.2.3-beta.1'), 0);
});
