declare const __CLAUDE_EYEZ_VERSION__: string;

/** Injected at build time from mcp-server/package.json ("0.0.0-dev" when running from source/tests). */
export const VERSION: string = typeof __CLAUDE_EYEZ_VERSION__ === 'string' ? __CLAUDE_EYEZ_VERSION__ : '0.0.0-dev';

/** Numeric comparison of x.y.z versions (pre-release suffixes are ignored). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): number[] => v.split('-')[0]!.split('.').map((n) => Number(n) || 0);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}
