export type MediaPlatform = 'youtube' | 'instagram' | 'tiktok';

const PLATFORM_HOSTS: Record<MediaPlatform, string[]> = {
  youtube: ['youtube.com', 'youtu.be', 'youtube-nocookie.com'],
  instagram: ['instagram.com'],
  tiktok: ['tiktok.com'],
};

/** Only links from the supported platforms are handed to yt-dlp. */
export function detectPlatform(raw: string): { platform: MediaPlatform; url: string } {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(`Invalid URL: ${raw}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Only http(s) links are supported.');
  if (url.username || url.password) throw new Error('URLs with credentials are not allowed.');
  const host = url.hostname.toLowerCase();
  for (const [platform, hosts] of Object.entries(PLATFORM_HOSTS) as Array<[MediaPlatform, string[]]>) {
    if (hosts.some((h) => host === h || host.endsWith(`.${h}`))) {
      url.protocol = 'https:';
      return { platform, url: url.toString() };
    }
  }
  throw new Error('Unsupported link. study_media_url accepts YouTube, Instagram and TikTok URLs.');
}
