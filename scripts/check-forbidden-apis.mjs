// Security gate run by `npm run lint` and in CI. It turns the promises in
// README/SECURITY into checks that fail the build if the code ever breaks them.
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const fail = (file, msg) => failures.push(`${relative(root, file)}: ${msg}`);

async function walk(dir, exts) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full, exts)));
    else if (exts.some((e) => entry.name.endsWith(e))) out.push(full);
  }
  return out;
}

/** Strips // and /* *\/ comments so documentation can mention forbidden APIs. */
function code(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

// 1) Browser-side code: no cookies, storage, network or form values.
const browserFiles = [...(await walk(join(root, 'extension', 'src'), ['.ts'])), ...(await walk(join(root, 'shared'), ['.ts']))];
const BROWSER_FORBIDDEN = [
  [/document\s*\.\s*cookie/, 'document.cookie'],
  [/\blocalStorage\b/, 'localStorage'],
  [/\bsessionStorage\b/, 'sessionStorage'],
  [/\bindexedDB\b/, 'indexedDB'],
  [/\b(browser|chrome)\s*\.\s*(cookies|history|downloads|webRequest|storage|bookmarks|identity)\b/, 'privileged extension API'],
  [/\bfetch\s*\(/, 'fetch() (the extension must not use the network)'],
  [/\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|sendBeacon/, 'network API'],
  [/\.value\b/, '.value (form field values must never be read)'],
  [/\beval\s*\(|new\s+Function\s*\(/, 'dynamic code execution'],
  [/<all_urls>/, '<all_urls>'],
];
for (const file of browserFiles) {
  const src = code(await readFile(file, 'utf8'));
  for (const [re, label] of BROWSER_FORBIDDEN) if (re.test(src)) fail(file, `forbidden in browser code: ${label}`);
}

// 2) Extension manifest: exactly the three allowed permissions, no host access.
const buildScript = await readFile(join(root, 'extension', 'build.mjs'), 'utf8');
const perms = /export const PERMISSIONS = \[([^\]]*)\]/.exec(buildScript)?.[1]?.split(',').map((s) => s.trim().replace(/'/g, '')).filter(Boolean);
const allowed = ['activeTab', 'scripting', 'nativeMessaging'];
if (!perms || perms.length !== allowed.length || !allowed.every((p) => perms.includes(p))) {
  fail(join(root, 'extension', 'build.mjs'), `permissions must be exactly ${allowed.join(', ')} (found: ${perms?.join(', ')})`);
}
for (const word of ['host_permissions', 'optional_host_permissions', 'content_scripts', '<all_urls>', 'externally_connectable', 'web_accessible_resources']) {
  if (buildScript.includes(word)) fail(join(root, 'extension', 'build.mjs'), `manifest must not declare ${word}`);
}
for (const target of ['chrome', 'firefox']) {
  const file = join(root, 'extension', 'dist', target, 'manifest.json');
  let manifest;
  try {
    manifest = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    continue; // not built yet
  }
  const p = manifest.permissions ?? [];
  if (p.length !== 3 || !allowed.every((x) => p.includes(x))) fail(file, 'built manifest has unexpected permissions');
  if (manifest.host_permissions || manifest.content_scripts || manifest.optional_host_permissions) fail(file, 'built manifest requests host access');
}

// 3) Server: network only through net/safe-fetch.ts, no TCP listeners, no hard-coded endpoints.
const serverFiles = await walk(join(root, 'mcp-server', 'src'), ['.ts']);
const URL_ALLOWLIST = new Set(['api.github.com', 'github.com', 'www.github.com']);
for (const file of serverFiles) {
  const rel = relative(root, file).replace(/\\/g, '/');
  const src = code(await readFile(file, 'utf8'));
  if (/\bfetch\s*\(/.test(src) && rel !== 'mcp-server/src/net/safe-fetch.ts') fail(file, 'fetch() is only allowed in net/safe-fetch.ts');
  if (/\b(http|https|http2|dgram|tls)\b['"]/.test(src) || /from\s+['"]node:(http|https|http2|dgram|tls)['"]/.test(src)) fail(file, 'raw network modules are not allowed');
  if (/\.listen\(\s*(\d|\{\s*port)|\.listen\([^)]*['"](0\.0\.0\.0|::|localhost|127\.0\.0\.1)['"]|INADDR_ANY/.test(src)) {
    fail(file, 'TCP listeners are not allowed (local IPC only)');
  }
  if (/\.listen\(/.test(src) && rel !== 'mcp-server/src/native-host.ts') fail(file, 'only the native host may listen (on a local pipe/socket)');
  if (/shell\s*:\s*true/.test(src)) fail(file, 'child processes must not use a shell');
  if (/\beval\s*\(|new\s+Function\s*\(/.test(src)) fail(file, 'dynamic code execution');
  for (const m of src.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) {
    if (!URL_ALLOWLIST.has(m[1].toLowerCase())) fail(file, `hard-coded endpoint not in allowlist: ${m[1]}`);
  }
}

// 3b) Plugin launcher: may only start `npx -y --prefer-online claude-eyez-mcp@latest` or the bundled
//     server with node; no network code of its own.
{
  const file = join(root, 'claude-plugin', 'server', 'launch.mjs');
  const src = code(await readFile(file, 'utf8'));
  const spawns = Array.from(src.matchAll(/spawn\(([^,]+),\s*([^\n]*)/g)).map((m) => `${m[1]} ${m[2]}`);
  const allowedSpawn = (s) =>
    /^process\.execPath \[bundled\]/.test(s) ||
    /^isWindows \? 'npx\.cmd' : 'npx' \['-y', '--prefer-online', 'claude-eyez-mcp@latest'\]/.test(s);
  if (spawns.length !== 2 || !spawns.every(allowedSpawn)) fail(file, `unexpected process spawn: ${spawns.join(' | ')}`);
  if (/\bfetch\s*\(|node:(http|https|net|dgram|tls)|https?:\/\//.test(src)) fail(file, 'launcher must not contain network code');
}

// 4) No telemetry/analytics packages anywhere in the dependency manifests.
const TELEMETRY = /sentry|posthog|mixpanel|segment|amplitude|datadog|newrelic|bugsnag|google-analytics|applicationinsights|telemetry/i;
for (const pkgFile of ['package.json', 'mcp-server/package.json', 'extension/package.json']) {
  const pkg = JSON.parse(await readFile(join(root, pkgFile), 'utf8'));
  for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
    if (TELEMETRY.test(dep)) fail(join(root, pkgFile), `telemetry/analytics dependency: ${dep}`);
  }
}

if (failures.length) {
  console.error('Security check FAILED:\n' + failures.map((f) => `  - ${f}`).join('\n'));
  process.exit(1);
}
console.log(`Security check passed: ${browserFiles.length} browser files, ${serverFiles.length} server files, manifest permissions = ${allowed.join(', ')}.`);
