/**
 * Reads PUBLIC GitHub repositories through the public REST API (no login, no
 * cookies). Optional: CLAUDE_EYEZ_GITHUB_TOKEN raises the anonymous rate limit;
 * it is sent only to api.github.com and never logged.
 */
import { safeFetch } from './net/safe-fetch.js';

const API = 'https://api.github.com';

export interface RepoRef {
  owner: string;
  repo: string;
  ref?: string | undefined;
  path?: string | undefined;
}

export function parseRepo(input: string): RepoRef {
  const trimmed = input.trim().replace(/\.git$/, '');
  const short = /^([\w.-]+)\/([\w.-]+)$/.exec(trimmed);
  if (short?.[1] && short[2]) return { owner: short[1], repo: short[2] };

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`Not a GitHub repository: "${input}". Use "owner/repo" or a github.com URL.`);
  }
  if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') {
    throw new Error('Only github.com repositories are supported.');
  }
  const [owner, repo, kind, ref, ...rest] = url.pathname.split('/').filter(Boolean);
  if (!owner || !repo) throw new Error('Repository URL must look like https://github.com/owner/repo');
  if ((kind === 'tree' || kind === 'blob') && ref) {
    return { owner, repo: repo.replace(/\.git$/, ''), ref, path: rest.length ? rest.join('/') : undefined };
  }
  return { owner, repo: repo.replace(/\.git$/, '') };
}

function headers(accept: string): Record<string, string> {
  const h: Record<string, string> = { accept, 'x-github-api-version': '2022-11-28' };
  const token = process.env.CLAUDE_EYEZ_GITHUB_TOKEN;
  if (token) h.authorization = `Bearer ${token}`;
  return h;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await safeFetch(url, { headers: headers('application/vnd.github+json'), maxBytes: 8 * 1024 * 1024 });
  if (res.status === 404) throw new Error('Not found (private repositories are not supported, by design).');
  if (res.status === 403 || res.status === 429) throw new Error('GitHub API rate limit reached. Try again later or set CLAUDE_EYEZ_GITHUB_TOKEN.');
  if (res.status >= 400) throw new Error(`GitHub API error HTTP ${res.status}`);
  return JSON.parse(res.text) as T;
}

async function getRaw(url: string, maxBytes = 1024 * 1024): Promise<{ text: string; truncated: boolean } | null> {
  const res = await safeFetch(url, { headers: headers('application/vnd.github.raw'), maxBytes });
  if (res.status === 404) return null;
  if (res.status >= 400) throw new Error(`GitHub API error HTTP ${res.status}`);
  return { text: res.text, truncated: res.truncated };
}

interface RepoInfo {
  full_name: string;
  description: string | null;
  html_url: string;
  default_branch: string;
  stargazers_count: number;
  forks_count: number;
  open_issues_count: number;
  language: string | null;
  topics?: string[];
  license?: { spdx_id?: string } | null;
  pushed_at: string;
  archived: boolean;
}

interface TreeEntry {
  path: string;
  type: 'blob' | 'tree' | 'commit';
  size?: number;
}

interface ContentEntry {
  name: string;
  path: string;
  type: string;
  size: number;
}

const NOISE_PATH =
  /(^|\/)(node_modules|vendor|dist|build|out|coverage|\.git|\.next|\.cache|__pycache__|target)(\/|$)|\.(png|jpe?g|gif|webp|ico|svg|woff2?|ttf|eot|mp4|mp3|zip|gz|lock|min\.js|map)$|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock)$/i;

function summarizeTree(entries: TreeEntry[], limit = 150): string {
  const files = entries.filter((e) => e.type === 'blob');
  const interesting = files.filter((e) => !NOISE_PATH.test(e.path));
  const byTop = new Map<string, number>();
  for (const f of files) {
    const top = f.path.includes('/') ? `${f.path.split('/')[0]}/` : '(root)';
    byTop.set(top, (byTop.get(top) ?? 0) + 1);
  }
  const overview = Array.from(byTop.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 30)
    .map(([dir, n]) => `${dir} ${n}`)
    .join(' · ');
  const shown = interesting
    .sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path))
    .slice(0, limit)
    .map((e) => e.path)
    .sort();
  return [
    `Files: ${files.length} (showing ${shown.length} relevant paths)`,
    `By folder: ${overview}`,
    '```',
    ...shown,
    '```',
  ].join('\n');
}

export interface RepoDocument {
  title: string;
  url: string;
  meta: Record<string, string | number | boolean | undefined>;
  body: string;
}

export async function readGithubRepo(input: string, overrides: { path?: string | undefined; ref?: string | undefined }): Promise<RepoDocument> {
  const parsed = parseRepo(input);
  const ref = overrides.ref ?? parsed.ref;
  const path = (overrides.path ?? parsed.path)?.replace(/^\/+/, '');
  const base = `${API}/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`;
  const info = await getJson<RepoInfo>(base);
  const branch = ref ?? info.default_branch;

  const meta = {
    repo: info.full_name,
    description: info.description ?? undefined,
    language: info.language ?? undefined,
    stars: info.stargazers_count,
    forks: info.forks_count,
    open_issues: info.open_issues_count,
    license: info.license?.spdx_id ?? undefined,
    topics: info.topics?.length ? info.topics.join(', ') : undefined,
    last_push: info.pushed_at,
    archived: info.archived || undefined,
    ref: branch,
  };

  const encodedPath = path ? path.split('/').map(encodeURIComponent).join('/') : '';
  const refQuery = `?ref=${encodeURIComponent(branch)}`;

  if (path) {
    // Either a directory listing or a single file.
    const res = await safeFetch(`${base}/contents/${encodedPath}${refQuery}`, {
      headers: headers('application/vnd.github+json'),
      maxBytes: 4 * 1024 * 1024,
    });
    if (res.status === 404) throw new Error(`Path not found: ${path}`);
    const parsedJson = JSON.parse(res.text) as ContentEntry[] | ContentEntry;
    if (Array.isArray(parsedJson)) {
      const listing = parsedJson
        .map((e) => `- ${e.type === 'dir' ? `${e.name}/` : `${e.name} (${e.size} B)`}`)
        .join('\n');
      return { title: `${info.full_name}/${path}`, url: `${info.html_url}/tree/${branch}/${path}`, meta, body: `## ${path}/\n\n${listing}` };
    }
    const file = await getRaw(`${base}/contents/${encodedPath}${refQuery}`);
    if (!file) throw new Error(`File not found: ${path}`);
    const ext = path.split('.').pop() ?? '';
    const isMarkdown = /^(md|mdx|markdown|txt|rst)$/i.test(ext);
    const body = isMarkdown ? file.text : `\`\`\`${ext}\n${file.text}\n\`\`\``;
    return {
      title: `${info.full_name}/${path}`,
      url: `${info.html_url}/blob/${branch}/${path}`,
      meta: { ...meta, truncated: file.truncated || undefined },
      body,
    };
  }

  const [readme, tree] = await Promise.all([
    getRaw(`${base}/readme${refQuery}`).catch(() => null),
    getJson<{ tree: TreeEntry[]; truncated: boolean }>(`${base}/git/trees/${encodeURIComponent(branch)}?recursive=1`).catch(() => null),
  ]);

  const sections: string[] = [];
  if (tree) sections.push(`## Repository structure\n\n${summarizeTree(tree.tree)}${tree.truncated ? '\n\n(tree truncated by GitHub)' : ''}`);
  sections.push(`## README\n\n${readme?.text ?? '_(no README)_'}`);
  return { title: info.full_name, url: info.html_url, meta, body: sections.join('\n\n') };
}
