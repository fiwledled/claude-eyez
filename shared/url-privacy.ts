/**
 * Removes credentials, session tokens and tracking parameters from URLs before
 * they leave the browser / server. Returns null for non-http(s) URLs.
 */

const SENSITIVE_PARAM =
  /^(token|access_token|id_token|refresh_token|auth|authorization|code|state|nonce|session|sessionid|session_id|sid|key|apikey|api_key|signature|sig|password|pass|pwd|secret|otp|jwt|ticket|saml\w*|x-amz-[\w-]+|x-goog-[\w-]+)$/i;

const TRACKING_PARAM = /^(utm_[\w]+|fbclid|gclid|dclid|msclkid|mc_eid|mc_cid|igshid|_ga|_gl|yclid|ref_src)$/i;

export function sanitizeUrl(raw: string, base?: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim(), base);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

  url.username = '';
  url.password = '';

  const keys = Array.from(new Set(Array.from(url.searchParams.keys())));
  for (const key of keys) {
    if (SENSITIVE_PARAM.test(key) || TRACKING_PARAM.test(key)) url.searchParams.delete(key);
  }

  // OAuth implicit-flow fragments and similar secrets.
  if (/(access_token|id_token|token|code)=/i.test(url.hash)) url.hash = '';

  return url.toString();
}
