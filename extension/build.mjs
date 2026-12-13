// Builds two unpacked extensions from the same sources:
//   dist/chrome  -> Chrome, Brave, Edge, Chromium (MV3 service worker)
//   dist/firefox -> Firefox (MV3 background scripts + gecko id)
// Output is NOT minified so anyone can read exactly what runs in their browser.
import * as esbuild from 'esbuild';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderIconPng } from './scripts/icon.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(await readFile(join(here, 'package.json'), 'utf8'));

// Public key only (the private key is not needed to load the extension unpacked).
// It pins the Chrome/Brave extension ID to hkggcimgdfoojofmnkbnggbckcaimdhl so the
// native host manifest can allow exactly this extension and nothing else.
const CHROME_PUBLIC_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA0C+qfBDQTwWjVp4erol7Zg5RgRkt29BDCH+I6hHNvpGKvhseIESovZRG0VkanTLnXjt3YUSoor0TQlTC96QuG6CkEKd7wJ8ojCfl+acRG0NTl8F+GOrEYC+pWWmcMp5pZeMgQc/PWxknxZUej/85TDSQfo7vt7H2zhAHKNChJm2skUNjEnINyPWvoDk9pSPy7ukjO2V5AH98BQOahZ9yolBquo8Whw2RAJMl1DLcbJDwcpCRIFkKF5vYHpOgpiK20XbmGOWkqgbrQZji7G3K6grVefnsqcYMRCrbNJAt6GtGKiEra6NB/u+xQTY2M5fx2QRGIUi70dyB72d1YIcRfQIDAQAB';
const FIREFOX_ID = 'claude-eyez@claude-eyez.local';

/** The ONLY permissions this extension may ever request (verified again in CI). */
export const PERMISSIONS = ['activeTab', 'scripting', 'nativeMessaging'];

const ICON_SIZES = [16, 32, 48, 128];
const icons = Object.fromEntries(ICON_SIZES.map((s) => [String(s), `icons/icon-${s}.png`]));

function manifestFor(target) {
  const base = {
    manifest_version: 3,
    name: 'Claude Eyez',
    version: pkg.version,
    description: 'Share the current tab with Claude Code, locally and read-only. Open source, no telemetry, never reads passwords or cookies.',
    permissions: PERMISSIONS,
    action: { default_title: 'Claude Eyez: click to share this tab with Claude Code', default_icon: icons },
    icons,
    commands: {
      _execute_action: {
        suggested_key: { default: 'Alt+Shift+E' },
        description: 'Share the current tab with Claude Code',
      },
    },
  };
  if (target === 'firefox') {
    return {
      ...base,
      background: { scripts: ['background.js'] },
      browser_specific_settings: { gecko: { id: FIREFOX_ID, strict_min_version: '115.0' } },
    };
  }
  return {
    ...base,
    key: CHROME_PUBLIC_KEY,
    minimum_chrome_version: '110',
    background: { service_worker: 'background.js' },
  };
}

const distRoot = join(here, 'dist');
await rm(distRoot, { recursive: true, force: true });

for (const target of ['chrome', 'firefox']) {
  const outdir = join(distRoot, target);
  await esbuild.build({
    absWorkingDir: here,
    entryPoints: { background: 'src/background.ts', 'content/extract': 'src/content/extract.ts' },
    outdir,
    bundle: true,
    format: 'iife',
    target: target === 'firefox' ? 'firefox115' : 'chrome110',
    minify: false,
    sourcemap: false,
    legalComments: 'inline',
    logLevel: 'warning',
  });
  await writeFile(join(outdir, 'manifest.json'), `${JSON.stringify(manifestFor(target), null, 2)}\n`);
  await mkdir(join(outdir, 'icons'), { recursive: true });
  for (const size of ICON_SIZES) await writeFile(join(outdir, 'icons', `icon-${size}.png`), renderIconPng(size));
}

console.log('extension: built dist/chrome (Chrome/Brave/Edge) and dist/firefox');
