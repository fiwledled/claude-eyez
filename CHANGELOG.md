# Changelog

## 0.1.1 — 2026-12-13 (bug fixes)

### Security
- **SSRF guard bypass via IPv6 fixed.** `fetch_url` could reach `localhost` or cloud metadata (`169.254.169.254`) through IPv6 forms that hide an IPv4 address (`[::ffff:127.0.0.1]`, `[::127.0.0.1]`, 6to4 `[2002:…]`). IPv6 is now fully expanded and every embedded IPv4 is checked. New tests use the exact hostnames Node's URL parser produces.
- **The optional GitHub token is never forwarded across redirects.** `Authorization`/`Cookie` headers are dropped when a redirect leaves the original origin.

### Fixes
- **Local transcription on Windows:** accented characters (ã, é, ç) were corrupted and some scripts crashed the `faster-whisper` engine. Output is now ASCII-safe JSON with UTF-8 forced.
- **Timeouts on Windows:** when yt-dlp started ffmpeg, a timeout killed only yt-dlp, so the job could hang and its temp folder was not deleted. The whole process tree is now killed, and jobs never wait forever on open pipes.
- **Temp-folder cleanup can no longer hide the real error** of a video job.
- **Text cleanup no longer damages content:**
  - `arr[0]`, `a[i]`, `- [x]` and `[link](url)` were being cut. Citation markers like `[1]` are now removed only where they really are citations (`<sup>` in HTML).
  - Normal sentences starting with "Share…" / "Compartilhe…" are no longer deleted.
- **Pages wrapped in a `<form>`** (ASP.NET WebForms, portals) returned almost nothing. Form **fields** are still dropped before anything is read; only the container is kept.
- **Extension reconnect:** the retry delay now resets after a stable connection, instead of staying at 60 s after a few host restarts.
- **Release workflow:** an empty `NPM_TOKEN` no longer blocks npm Trusted Publishing.
- `npm test` now also works on Node 20.

### Docs
- README (EN/PT): Trusted Publishing and npm's staged first publish; `CLAUDE_EYEZ_HOME` must be set system-wide.

### Known limitation
- `fetch_url` checks DNS before connecting. A DNS-rebinding race between that check and the connection is still theoretically possible (documented in SECURITY.md).

## 0.1.0 — 2026-12-13
- First public release.
