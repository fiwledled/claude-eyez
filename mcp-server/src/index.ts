/**
 * Claude Eyez — MCP server (stdio). Started by Claude Code, talks ONLY to:
 *   - Claude Code (stdin/stdout),
 *   - local native hosts (named pipe / unix socket, token-authenticated),
 *   - local binaries (yt-dlp, ffmpeg, whisper) without a shell,
 *   - public URLs the user/Claude explicitly asks for (fetch_url, read_github_repo).
 * No telemetry, no analytics, no update checks.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import type { BrowserName, ReadTabParams, TabExtraction } from '../../shared/protocol.js';
import { BridgeUnavailableError, listBrowsers, requestBrowser } from './bridge/client.js';
import { readGithubRepo } from './github.js';
import { killAllChildren } from './media/exec.js';
import { MediaAuthRequiredError, cleanupActiveJobsSync, studyMedia, sweepStaleJobs } from './media/study.js';
import { detectTranscriber } from './media/transcribe.js';
import { MediaToolMissingError, findExecutable, installHelp, versionOf } from './media/tools.js';
import { safeFetch } from './net/safe-fetch.js';
import { DATA_DIR, MEDIA_TMP_ROOT } from './paths.js';
import { buildDocument } from './text/compress.js';
import { htmlToDocument } from './text/html.js';
import { installedHostVersion, setup, syncNativeHost, uninstall } from './setup.js';
import { VERSION, compareVersions } from './version.js';

const UPDATE_HELP = 'See "Updating" in the Claude Eyez README (developer-mode extensions: download the new zip from GitHub Releases, replace the folder, click Reload in chrome://extensions).';

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };

const text = (value: string, isError = false): ToolResult => ({
  content: [{ type: 'text', text: value }],
  ...(isError ? { isError: true } : {}),
});

interface ProgressExtra {
  _meta?: { progressToken?: string | number } | undefined;
  sendNotification: (notification: {
    method: 'notifications/progress';
    params: { progressToken: string | number; progress: number; message?: string };
  }) => Promise<void>;
}

function progressReporter(extra: unknown): (message: string) => Promise<void> {
  const e = extra as ProgressExtra;
  const token = e._meta?.progressToken;
  let step = 0;
  return async (message: string) => {
    if (token === undefined) return;
    step += 1;
    await e.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: step, message } }).catch(() => undefined);
  };
}

const BRIDGE_HELP = [
  'Claude Eyez could not reach a browser. Ask the user to check, in order:',
  '1. Chrome / Brave / Firefox is open and the "Claude Eyez" extension is installed and enabled.',
  '2. The native host is registered: run `npx -y claude-eyez-mcp@latest setup` in a terminal (or install.ps1 / install.sh from a cloned repo), then restart the browser.',
  '3. Click the Claude Eyez icon once (this also reconnects the extension), then retry.',
  'Do not try to work around this by other means: just report it to the user.',
].join('\n');

const BROWSERS = ['chrome', 'brave', 'firefox', 'edge', 'chromium'] as const;
const pageSchema = z.number().int().min(1).max(500).default(1).describe('Page of the (cleaned) content to return, starting at 1.');
const maxCharsSchema = (def: number) =>
  z.number().int().min(2000).max(60000).default(def).describe('Max characters per page (~4 chars per token). Smaller = cheaper.');

const server = new McpServer(
  { name: 'claude-eyez', version: VERSION },
  {
    instructions:
      'Claude Eyez gives read-only, privacy-preserving access to the browser tab the user shares, to public URLs/GitHub repos, and to local transcription of YouTube/Instagram/TikTok links. ' +
      'Content is pre-cleaned and paginated: read page 1 first and only fetch more pages when needed. ' +
      'If a result says STATUS: AUTH_REQUIRED, stop and ask the user to log in manually in their own browser; never ask for credentials.',
  },
);

/* ------------------------------ eyez_status ------------------------------ */
server.registerTool(
  'eyez_status',
  {
    title: 'Claude Eyez status',
    description:
      'Shows which browsers are connected, which local media tools (yt-dlp, ffmpeg, whisper) are available, and how to install missing pieces. Call this first when something does not work.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async () => {
    const [browsers, ytDlp, ffmpeg, transcriber] = await Promise.all([
      listBrowsers(),
      findExecutable(['yt-dlp']),
      findExecutable(['ffmpeg']),
      detectTranscriber(true),
    ]);
    const [ytVersion, ffVersion] = await Promise.all([
      ytDlp ? versionOf(ytDlp) : Promise.resolve(null),
      ffmpeg ? versionOf(ffmpeg, ['-version']) : Promise.resolve(null),
    ]);
    const hostVersion = await installedHostVersion();
    const lines = [
      `# Claude Eyez v${VERSION}`,
      '',
      `- MCP server: v${VERSION} (${process.argv[1] ?? '?'})`,
      `- native host installed: ${hostVersion ? `v${hostVersion}` : 'unknown (run `npx -y claude-eyez-mcp@latest setup`)'}`,
      '',
      '## Browsers',
    ];
    const warnings: string[] = [];
    if (browsers.length === 0) lines.push('- none connected', '', BRIDGE_HELP);
    for (const b of browsers) {
      lines.push(
        b.ping
          ? `- ${b.ping.browser} (extension v${b.ping.extensionVersion}) — shared tabs: ${b.ping.sharedTabs}, host pid ${b.session.pid}`
          : `- ${b.session.browser}: host running (pid ${b.session.pid}) but not responding: ${b.error ?? '?'}`,
      );
      if (b.ping && compareVersions(b.ping.extensionVersion, VERSION) < 0) {
        warnings.push(`The ${b.ping.browser} extension is v${b.ping.extensionVersion} but the server is v${VERSION}: ask the user to update the extension. ${UPDATE_HELP}`);
      }
      if (compareVersions(b.session.hostVersion ?? '0.0.0', VERSION) < 0) {
        warnings.push(`The ${b.session.browser} native host process is running an older version (v${b.session.hostVersion ?? '<0.2.0'}): it was already updated on disk; ask the user to restart the browser (or click Reload on the extension) to load it.`);
      }
    }
    if (warnings.length) lines.push('', '## Updates needed', ...warnings.map((w) => `- ${w}`));
    lines.push(
      '',
      '## Local media tools',
      `- yt-dlp: ${ytDlp ? `${ytDlp} (${ytVersion ?? '?'})` : 'MISSING'}`,
      `- ffmpeg: ${ffmpeg ? `${ffmpeg} (${ffVersion ?? '?'})` : 'MISSING (only needed when a video has no captions)'}`,
      `- transcriber: ${transcriber ? `${transcriber.kind} (${transcriber.command}, model ${transcriber.model})` : 'none (only needed when a video has no captions)'}`,
    );
    if (!ytDlp || !ffmpeg || !transcriber) lines.push('', installHelp());
    lines.push(
      '',
      '## Privacy',
      `- data dir: ${DATA_DIR} (only ephemeral session files, no page content)`,
      `- media scratch dir: ${MEDIA_TMP_ROOT} (each job deleted right after extraction)`,
      '- no telemetry, no cookies, no TCP ports; the extension only sees tabs the user shares.',
    );
    return text(lines.join('\n'));
  },
);

/* ---------------------------- read_active_tab ---------------------------- */
function renderTab(tab: TabExtraction, browser: BrowserName, page: number, maxChars: number): ToolResult {
  switch (tab.status) {
    case 'OK': {
      const doc = buildDocument({
        source: `browser-tab (${browser})`,
        title: tab.title,
        url: tab.url,
        meta: { site: tab.siteName, lang: tab.lang, description: tab.description },
        body: tab.markdown ?? '',
        links: tab.links,
        maxChars,
        page,
        continueHint: 'Call read_active_tab again',
      });
      return text(doc.markdown);
    }
    case 'AUTH_REQUIRED':
      return text(
        [
          'STATUS: AUTH_REQUIRED',
          `title: ${tab.title ?? ''}`,
          `url: ${tab.url ?? ''}`,
          `signals: ${tab.auth?.reasons.join('; ') ?? ''}`,
          '',
          'ACTION REQUIRED — pause the task now:',
          '1. Tell the user this page requires them to be logged in.',
          '2. Ask them to log in MANUALLY in their own browser tab (Claude Eyez never types, reads or stores credentials).',
          '3. Wait for the user to confirm they are logged in, then call read_active_tab again.',
          'Do not ask for passwords, do not try alternative URLs to bypass the login.',
        ].join('\n'),
      );
    case 'PERMISSION_REQUIRED':
      return text(
        [
          'STATUS: PERMISSION_REQUIRED',
          tab.message ?? '',
          '',
          'Ask the user to click the Claude Eyez icon in the browser toolbar (or press Alt+Shift+E) on the tab they want to share, then call read_active_tab again.',
          'This one-click consent is intentional: the extension has no permanent access to any website.',
        ].join('\n'),
      );
    case 'UNSUPPORTED_PAGE':
      return text(`STATUS: UNSUPPORTED_PAGE\n${tab.message ?? 'Browser internal pages and extension stores cannot be read.'}`);
    case 'NO_ACTIVE_TAB':
      return text('STATUS: NO_ACTIVE_TAB\nNo active tab found. Ask the user to focus the browser window with the page.');
    default:
      return text(`STATUS: ERROR\n${tab.message ?? 'unknown error'}`, true);
  }
}

server.registerTool(
  'read_active_tab',
  {
    title: 'Read the shared browser tab',
    description:
      'Returns the clean main content (title, text as Markdown, headings, relevant links) of the active tab the user shared with Claude Eyez. ' +
      'Scripts, styles, ads, menus and ALL form fields are stripped; passwords, cookies and storage are never read. ' +
      'May return STATUS: AUTH_REQUIRED (ask the user to log in manually) or PERMISSION_REQUIRED (ask the user to click the extension icon).',
    inputSchema: {
      browser: z.enum(BROWSERS).optional().describe('Force a specific browser. Default: the one the user focused last.'),
      page: pageSchema,
      maxChars: maxCharsSchema(12000),
      includeLinks: z.boolean().default(true).describe('Append the list of relevant links found in the main content.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async ({ browser, page, maxChars, includeLinks }) => {
    try {
      const params: ReadTabParams = { includeLinks, maxLinks: 25 };
      const res = await requestBrowser('read_active_tab', params, { browser, timeoutMs: 30_000 });
      return renderTab(res.result as TabExtraction, res.browser, page, maxChars);
    } catch (err) {
      if (err instanceof BridgeUnavailableError) return text(`${err.message}\n\n${BRIDGE_HELP}`, true);
      return text(`read_active_tab failed: ${(err as Error).message}`, true);
    }
  },
);

/* -------------------------------- fetch_url ------------------------------- */
server.registerTool(
  'fetch_url',
  {
    title: 'Fetch a public URL (clean)',
    description:
      'Downloads a PUBLIC web page anonymously (no cookies, no login, public IPs only) and returns its main content as compact Markdown with metadata and links. ' +
      'Use read_active_tab for pages that need the user\'s session, read_github_repo for GitHub repos and study_media_url for videos.',
    inputSchema: {
      url: z.string().min(8).max(4000).describe('http(s) URL'),
      page: pageSchema,
      maxChars: maxCharsSchema(12000),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ url, page, maxChars }) => {
    try {
      const res = await safeFetch(url);
      if (res.status === 401 || res.status === 403) {
        return text(`STATUS: AUTH_REQUIRED\nHTTP ${res.status} for ${res.url}. The page is not public. If the user is logged in on their browser, ask them to open it and share the tab, then use read_active_tab.`);
      }
      if (res.status >= 400) return text(`HTTP ${res.status} for ${res.url}`, true);
      const type = res.contentType.toLowerCase();
      let doc;
      if (type.includes('html') || /^\s*<(!doctype|html)/i.test(res.text)) {
        const html = htmlToDocument(res.text, res.url);
        doc = buildDocument({
          source: 'fetch_url',
          title: html.title,
          url: res.url,
          meta: { site: html.siteName, lang: html.lang, description: html.description, truncated: res.truncated || undefined },
          body: html.markdown,
          links: html.links,
          maxChars,
          page,
          continueHint: 'Call fetch_url again',
        });
      } else if (type.includes('json')) {
        let pretty = res.text;
        try {
          pretty = JSON.stringify(JSON.parse(res.text), null, 1);
        } catch {
          /* keep raw */
        }
        doc = buildDocument({ source: 'fetch_url', url: res.url, body: `\`\`\`json\n${pretty}\n\`\`\``, maxChars, page });
      } else if (type.startsWith('text/') || type === '') {
        doc = buildDocument({ source: 'fetch_url', url: res.url, body: res.text, maxChars, page, clean: { stripHtml: true } });
      } else {
        return text(`Unsupported content-type "${res.contentType}" (only HTML, text and JSON are read).`, true);
      }
      return text(doc.markdown);
    } catch (err) {
      return text(`fetch_url failed: ${(err as Error).message}`, true);
    }
  },
);

/* ---------------------------- read_github_repo ---------------------------- */
server.registerTool(
  'read_github_repo',
  {
    title: 'Read a public GitHub repository',
    description:
      'Summarises a public GitHub repo (metadata, relevant file tree, README without badges) or reads one file/folder via `path`. Token-efficient alternative to crawling github.com pages.',
    inputSchema: {
      repo: z.string().min(3).max(300).describe('"owner/repo" or a github.com URL (tree/blob URLs are understood)'),
      path: z.string().max(500).optional().describe('File or folder inside the repo'),
      ref: z.string().max(200).optional().describe('Branch, tag or commit (default branch if omitted)'),
      page: pageSchema,
      maxChars: maxCharsSchema(15000),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ repo, path, ref, page, maxChars }) => {
    try {
      const doc = await readGithubRepo(repo, { path, ref });
      const out = buildDocument({
        source: 'github',
        title: doc.title,
        url: doc.url,
        meta: doc.meta,
        body: doc.body,
        maxChars,
        page,
        clean: { stripImages: true, stripHtml: true },
        continueHint: 'Call read_github_repo again',
      });
      return text(out.markdown);
    } catch (err) {
      return text(`read_github_repo failed: ${(err as Error).message}`, true);
    }
  },
);

/* ----------------------------- study_media_url ---------------------------- */
server.registerTool(
  'study_media_url',
  {
    title: 'Study a YouTube / Instagram / TikTok link',
    description:
      'Extracts the transcript of a video locally. Uses existing captions when available (seconds, a few KB); otherwise downloads ONLY the audio (16 kHz mono) and transcribes it on this machine with whisper.cpp / faster-whisper. ' +
      'All downloaded and temporary files are deleted right after extraction. Returns metadata + timestamped transcript as compact Markdown.',
    inputSchema: {
      url: z.string().min(10).max(2000).describe('YouTube, Instagram or TikTok URL'),
      language: z.string().regex(/^[a-zA-Z]{2,3}([-_][a-zA-Z0-9]{2,8})?$/).optional().describe('Preferred language code, e.g. "pt", "en". Default: the video\'s original language.'),
      mode: z.enum(['auto', 'captions', 'transcribe']).default('auto').describe('auto = captions first, local transcription as fallback'),
      timestamps: z.boolean().default(true).describe('Prefix paragraphs with [mm:ss] markers'),
      page: pageSchema,
      maxChars: maxCharsSchema(15000),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ url, language, mode, timestamps, page, maxChars }, extra) => {
    try {
      const result = await studyMedia({ url, language, mode, timestamps, onProgress: progressReporter(extra) });
      const description = result.description ? result.description.slice(0, 800) + (result.description.length > 800 ? '…' : '') : '';
      const body = [description ? `## Description\n\n${description}` : '', `## Transcript\n\n${result.transcript}`].filter(Boolean).join('\n\n');
      const doc = buildDocument({
        source: `media (${result.platform})`,
        title: result.title,
        url: result.url,
        meta: {
          uploader: result.uploader,
          duration: result.durationSec !== undefined ? `${Math.floor(result.durationSec / 60)}m${String(Math.round(result.durationSec % 60)).padStart(2, '0')}s` : undefined,
          upload_date: result.uploadDate,
          language: result.language,
          method: result.method,
          temp_files: 'deleted',
        },
        body,
        maxChars,
        page,
        continueHint: 'Call study_media_url again with the same url',
      });
      return text(doc.markdown);
    } catch (err) {
      if (err instanceof MediaToolMissingError) return text(`${err.message}\n\n${installHelp()}\n\nTell the user what to install; do not install anything yourself without their OK.`, true);
      if (err instanceof MediaAuthRequiredError) return text(`STATUS: AUTH_REQUIRED\n${err.message}\nAsk the user for a public link, or to paste the transcript/captions themselves.`);
      return text(`study_media_url failed: ${(err as Error).message}`, true);
    }
  },
);

/* --------------------------------- start --------------------------------- */
async function main(): Promise<void> {
  void sweepStaleJobs();
  // Auto-update channel for the native host: a newer server refreshes ~/.claude-eyez/bin/native-host.mjs.
  // Awaited (max 2 s) so a short-lived server still finishes the copy.
  await Promise.race([syncNativeHost().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 2000).unref())]);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  const stop = (): void => {
    killAllChildren();
    cleanupActiveJobsSync();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.stdin.on('close', stop);
}

const CLI_HELP = `claude-eyez-mcp v${VERSION}

Usage:
  claude-eyez-mcp                      start the MCP server (stdio) — this is what Claude Code runs
  claude-eyez-mcp setup [--extension-id <id>]...
                                       register the Native Messaging host for Chrome, Brave, Edge,
                                       Chromium and Firefox (current user only, no admin)
  claude-eyez-mcp uninstall            remove the native host registration
  claude-eyez-mcp --version`;

async function cli(args: string[]): Promise<void> {
  const [command, ...rest] = args;
  if (command === '--version' || command === '-v') {
    console.log(VERSION);
    return;
  }
  if (command === '--help' || command === '-h' || command === 'help') {
    console.log(CLI_HELP);
    return;
  }
  if (command === 'setup' || command === 'install') {
    const extraExtensionIds: string[] = [];
    for (let i = 0; i < rest.length; i++) if (rest[i] === '--extension-id' && rest[i + 1]) extraExtensionIds.push(rest[++i] as string);
    console.log(`Claude Eyez v${VERSION} — registering the native host\n`);
    for (const line of await setup({ extraExtensionIds })) console.log(`  ${line}`);
    console.log('\nDone. Restart your browser (or click Reload on the extension in chrome://extensions).');
    return;
  }
  if (command === 'uninstall') {
    for (const line of await uninstall()) console.log(`  ${line}`);
    console.log('Native host removed. Remove the extension from your browser and the plugin from Claude Code manually.');
    return;
  }
  if (command !== undefined) {
    console.error(`Unknown command: ${command}\n\n${CLI_HELP}`);
    process.exit(1);
  }
  await main();
}

cli(process.argv.slice(2)).catch((err: Error) => {
  process.stderr.write(`[claude-eyez] fatal: ${err.message}\n`);
  process.exit(1);
});
