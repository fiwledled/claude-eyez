# 👁️ Claude Eyez

**Local, transparent, 100% open-source eyes for Claude Code.**
**Olhos locais, transparentes e 100% open-source para o Claude Code.**

🇺🇸 [English](#-english) · 🇧🇷 [Português](#-português)

```
┌──────────────┐ stdio (MCP) ┌─────────────────┐ named pipe / unix socket ┌─────────────────┐ Native Messaging ┌──────────────────────┐
│  Claude Code │ ───────────▶│  MCP server      │ ── + ephemeral token ──▶ │  Native host     │ ◀── stdin/stdout ─▶│ Browser extension MV3 │
│ plugin+skill │             │ claude-eyez-mcp  │   (no TCP, no network)   │ (started by the  │                    │ activeTab · scripting │
└──────────────┘             └───────┬─────────┘                           │  browser)        │                    │ · nativeMessaging     │
                                     │ spawn, no shell                     └─────────────────┘                    └──────────────────────┘
                                     ▼
                     yt-dlp · ffmpeg · whisper (local)  →  os.tmpdir()/claude-eyez/job-*  (deleted in `finally`)
```

---

# 🇺🇸 English

- [What it does](#what-it-does)
- [Install](#install)
- [How to use](#how-to-use)
- [Updating](#updating)
- [MCP tools](#mcp-tools)
- [Privacy: what never happens](#privacy-what-never-happens)
- [How to audit the code](#how-to-audit-the-code)
- [Proof of no telemetry](#proof-of-no-telemetry)
- [Reproducible builds](#reproducible-builds)
- [Configuration](#configuration)
- [Troubleshooting](#troubleshooting)
- [Development & releasing](#development--releasing)

## What it does

| You ask Claude… | What happens |
|---|---|
| "Read the tab I'm looking at" | The extension extracts only the main content (title, text, headings, relevant links) of the tab you shared with one click. Scripts, CSS, ads, menus and **every form field** are dropped. |
| "This page needs a login" | The extension returns `AUTH_REQUIRED`; Claude **pauses** and asks you to log in yourself. It never asks for or types passwords. |
| "Study this YouTube video" | Uses existing captions (a few KB, seconds). No captions: downloads **only the audio**, converts to 16 kHz mono and transcribes **on your machine** (whisper.cpp / faster-whisper). Everything is deleted afterwards. |
| "Summarize this repository" | Metadata, relevant file tree and README (without badges) through GitHub's public API. |
| "Read this link" | Fetches the public page anonymously (no cookies) and returns clean Markdown. |

Everything goes through a **token compressor** (duplicate whitespace, boilerplate, repeated menus, citation markers and badges removed) and is **paginated** with a metadata header, so Claude only reads what it needs.

## Install

Requirements: **Node.js 20+** ([nodejs.org](https://nodejs.org)), **Claude Code**, and Chrome, Brave, Edge or Firefox. Three pieces, about 3 minutes:

### 1. Claude Code plugin (skill + MCP server)

In a terminal:

```bash
claude plugin marketplace add fiwledled/claude-eyez
claude plugin install claude-eyez@claude-eyez
```

(or inside Claude Code: `/plugin marketplace add fiwledled/claude-eyez`, then `/plugin install claude-eyez@claude-eyez`)

### 2. Browser bridge (Native Messaging host)

```bash
npx -y claude-eyez-mcp@latest setup
```

Registers the host for Chrome, Brave, Edge, Chromium and Firefox **for your user only** (no admin, HKCU on Windows, your home folder on macOS/Linux).

### 3. Browser extension

1. Download `claude-eyez-chrome-X.Y.Z.zip` (or `-firefox-`) from **[Releases](https://github.com/fiwledled/claude-eyez/releases/latest)** and unzip it into a folder you will keep, e.g. `Documents/claude-eyez-extension`.
2. **Chrome / Brave / Edge:** open `chrome://extensions` (`brave://extensions`, `edge://extensions`), enable **Developer mode**, click **Load unpacked** and pick that folder. The ID must be `hkggcimgdfoojofmnkbnggbckcaimdhl`.
3. **Firefox:** `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → pick `manifest.json` in the folder (temporary add-ons are removed when Firefox closes).

### 4. Optional: video tools

| | Windows | macOS | Linux |
|---|---|---|---|
| yt-dlp | `winget install yt-dlp.yt-dlp` or `python -m pip install -U yt-dlp` | `brew install yt-dlp` | `pipx install yt-dlp` |
| ffmpeg (only for videos without captions) | `winget install Gyan.FFmpeg` | `brew install ffmpeg` | `sudo apt install ffmpeg` |
| transcriber (only for videos without captions) | `python -m pip install faster-whisper` | same | same |

Restart Claude Code and ask: *"run eyez_status from Claude Eyez"*.

## How to use

1. Open the page and click the 👁️ **Claude Eyez** icon (or `Alt+Shift+E`). The **ON** badge means that tab is shared (read-only).
2. In Claude Code: *"Use Claude Eyez to read my current tab and summarize it"*.
3. Videos: *"Study this video with Claude Eyez: https://youtu.be/…"*.
4. If it says a login is required, log in in your browser and reply *"done"*.

## Updating

Each piece updates differently. In short: **the MCP server updates itself, the native host updates itself, the skill updates with the plugin, and a developer-mode extension is updated by hand.** Ask Claude *"run eyez_status"* at any time: it tells you if something is outdated.

### A. MCP server — automatic (default)

The plugin starts the server with `npx -y claude-eyez-mcp@latest`, so **every time Claude Code starts it runs the newest published version**. Nothing to do: just restart Claude Code after a release. If npm is unreachable (offline), the plugin falls back to the copy bundled inside it.

If you added the server manually instead of using the plugin, use the same auto-updating command:

```bash
# macOS / Linux
claude mcp add --scope user claude-eyez -- npx -y claude-eyez-mcp@latest
# Windows
claude mcp add --scope user claude-eyez -- cmd /c npx -y claude-eyez-mcp@latest
```

Prefer not to run new code automatically? Set `CLAUDE_EYEZ_CHANNEL=bundled` (the plugin then uses only its own pinned copy and updates only when you update the plugin).

### B. Plugin + skill installed from GitHub

```bash
claude plugin marketplace update claude-eyez
claude plugin update claude-eyez@claude-eyez
```

Then restart Claude Code. Inside Claude Code you can also open `/plugin`, go to **Marketplaces → claude-eyez** and update there (and, if your Claude Code version offers it, enable auto-update for this marketplace).

### C. Installed from a cloned repository (`git clone`)

```bash
cd claude-eyez
git pull
./install.sh                # macOS/Linux: rebuilds + re-registers the host
# Windows (PowerShell):  .\install.ps1
claude plugin marketplace update claude-eyez
claude plugin update claude-eyez@claude-eyez
```

Then reload the extension from the folder (`extension/dist/chrome`) as in E.

### D. Native host — automatic

Every time a newer MCP server starts it refreshes `~/.claude-eyez/bin/native-host.mjs`. The new host is used the next time the browser starts it: **restart the browser** or click **Reload** on the extension. To force it manually:

```bash
npx -y claude-eyez-mcp@latest setup
```

### E. Extension in developer mode (manual)

Unpacked extensions never update by themselves:

1. Download the new `claude-eyez-chrome-X.Y.Z.zip` from [Releases](https://github.com/fiwledled/claude-eyez/releases/latest).
2. Delete the **contents** of your extension folder and unzip the new version **into the same folder** (keeping the folder means Chrome keeps the extension, its ID and the keyboard shortcut).
3. Open `chrome://extensions` (or `brave://extensions`) and click **↻ Reload** on Claude Eyez.
4. Firefox: `about:debugging#/runtime/this-firefox` → **Reload** (or load the new `manifest.json` again).

The ID never changes between versions (it is pinned by the key in the manifest), so the host keeps trusting it.

### F. Video tools

YouTube changes often; keep yt-dlp current:

```bash
python -m pip install -U yt-dlp faster-whisper   # pip installs
winget upgrade yt-dlp.yt-dlp Gyan.FFmpeg          # winget installs
brew upgrade yt-dlp ffmpeg                         # Homebrew
```

## MCP tools

| Tool | Description | Network |
|---|---|---|
| `eyez_status` | Connected browsers, versions, update warnings, available yt-dlp/ffmpeg/whisper | no |
| `read_active_tab` | Clean content of the shared tab (`page`, `maxChars`, `includeLinks`, `browser`) | no (local IPC only) |
| `fetch_url` | Anonymous public page → clean Markdown. Blocks private/loopback/cloud-metadata IPs (anti-SSRF) | only the requested URL |
| `read_github_repo` | Public repo: metadata, relevant tree, README, or one file/folder (`path`) | `api.github.com` |
| `study_media_url` | YouTube/Instagram/TikTok: captions or local transcription, `[mm:ss]` timestamps | only via yt-dlp, for that URL |

## Privacy: what never happens

- ❌ Reading `input[type=password]`, form values (`.value`), `document.cookie`, `localStorage`, `sessionStorage`, IndexedDB, history.
- ❌ Reading any tab you did not share (no permanent host permission exists).
- ❌ Opening a TCP port or accepting connections without the session token.
- ❌ Telemetry, analytics, crash reports.
- ❌ Cookies in yt-dlp (`--ignore-config` even blocks a user config that would add `--cookies-from-browser`).
- ❌ Keeping downloaded media: each job lives in `os.tmpdir()/claude-eyez/job-*` and is deleted in `finally`.
- ✅ URLs returned to Claude have tokens, credentials and tracking parameters stripped.
- ✅ Login pages: only title, URL and the reason for `AUTH_REQUIRED` are returned, never their content.
- ℹ️ **Only network contact you did not explicitly ask for:** with the default update channel, `npx` asks `registry.npmjs.org` for the latest `claude-eyez-mcp` when Claude Code starts (a standard package download; nothing about you or your pages is sent). Turn it off with `CLAUDE_EYEZ_CHANNEL=bundled`.

Threat model: [SECURITY.md](SECURITY.md).

## How to audit the code

| File | What to check |
|---|---|
| `extension/build.mjs` | `PERMISSIONS` = exactly 3; generated manifest has no host permissions |
| `extension/src/background.ts` | only `ping` and `read_active_tab` are accepted; no network calls |
| `extension/src/content/extract.ts` + `shared/dom-markdown.ts` | form fields dropped **before** anything is read; `.value` is never read |
| `mcp-server/src/native-host.ts` | listens on a local pipe/socket only; 256-bit token; method allowlist |
| `mcp-server/src/net/safe-fetch.ts` | the **only** `fetch()`; SSRF guard on every redirect |
| `mcp-server/src/media/study.ts` | `try { … } finally { rm(workDir) }`; no shell; `--ignore-config` |
| `mcp-server/src/setup.ts` | what `setup` writes (registry keys / manifest files) and the host auto-update |
| `claude-plugin/server/launch.mjs` | the only two things the plugin can start: `npx … claude-eyez-mcp@latest` or the bundled copy |
| `scripts/check-forbidden-apis.mjs` | turns all of the above into checks that fail the build |

All shipped bundles are **not minified**. Run everything yourself: `npm ci && npm run check`.

## Proof of no telemetry

1. **Static:** `scripts/check-forbidden-apis.mjs` fails on `fetch()` outside `safe-fetch.ts`, `http/https/dgram/tls` modules, TCP `listen()`, hard-coded endpoints outside an allowlist, telemetry packages, or any process the plugin launcher could start besides the two allowed ones. The extension cannot use `fetch`, `XMLHttpRequest`, `WebSocket` or `sendBeacon` (ESLint + gate).
2. **Zero runtime dependencies** in the npm package: everything is bundled into two readable files. `.npmrc` disables install scripts.
3. **Dynamic:** watch the process. Without calling `fetch_url`/`read_github_repo`/`study_media_url` the server opens no connections (Windows: `Get-NetTCPConnection -OwningProcess <pid>`; macOS/Linux: `lsof -i -a -p <pid>`).
4. **Public CI:** `npm audit`, `npm audit signatures`, CodeQL and the gate run on every push and weekly.

## Reproducible builds

`.github/workflows/reproducible-build.yml` builds the same commit on **Linux, macOS and Windows** (pinned Node), packs deterministic ZIPs and **compares SHA-256** across the three; it also builds twice from scratch and requires identical bytes. Tags `v*` publish the ZIPs with `SHA256SUMS`, a GitHub **SLSA provenance attestation**, and the npm package **with npm provenance**:

```bash
gh attestation verify claude-eyez-chrome-0.1.0.zip --repo fiwledled/claude-eyez
npm audit signatures   # in a project that installed claude-eyez-mcp
```

CI also fails if the server bundle committed in `claude-plugin/server/` differs from a fresh build of the source.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `CLAUDE_EYEZ_CHANNEL` | `npm` | `npm` = always latest from npm; `bundled` = pinned copy inside the plugin |
| `CLAUDE_EYEZ_HOME` | `~/.claude-eyez` | sessions, binaries, models. Must be set **system-wide** (also seen by the browser), otherwise the browser's native host and the MCP server look in different folders |
| `CLAUDE_EYEZ_TRANSCRIBER` | auto | `whisper-cpp`, `whisper-ctranslate2`, `faster-whisper-python`, `openai-whisper` |
| `CLAUDE_EYEZ_WHISPER_SIZE` | `small` | `tiny`, `base`, `small`, `medium`… |
| `CLAUDE_EYEZ_WHISPER_MODEL` | — | path to a ggml model for whisper.cpp |
| `CLAUDE_EYEZ_MAX_MEDIA_MINUTES` | `180` | max duration for local transcription |
| `CLAUDE_EYEZ_TRANSCRIBE_TIMEOUT_MIN` | `60` | transcription timeout |
| `CLAUDE_EYEZ_GITHUB_TOKEN` | — | optional, only raises the GitHub API rate limit |
| `CLAUDE_EYEZ_ALLOW_PRIVATE_FETCH` | — | `1` disables the SSRF guard (not recommended) |

Binaries in `~/.claude-eyez/bin` (yt-dlp, ffmpeg, whisper-cli) take precedence over `PATH`.

## Troubleshooting

| Symptom | Fix |
|---|---|
| "No browser with the Claude Eyez extension is connected" | Browser open? Extension enabled? Run `npx -y claude-eyez-mcp@latest setup`, restart the browser, click the icon once. |
| **OFF** badge on the icon | Hover the icon to see the reason. Usually the host is not registered: run `setup` again. |
| "Unchecked runtime.lastError: Native host has exited" in `chrome://extensions` | Harmless if the badge is not OFF (the extension reconnects). Details in `~/.claude-eyez/host.log`. |
| `PERMISSION_REQUIRED` | Click the icon on the tab you want to share (valid until the tab navigates to another site). |
| `UNSUPPORTED_PAGE` | Browser pages (`chrome://`, extension stores, PDF viewer) cannot be read. |
| Video without captions and no transcriber | `python -m pip install faster-whisper`. |
| Instagram/TikTok asks for login | No cookies are used, by design. Use a public link or paste the caption. |
| Firefox Snap/Flatpak on Linux | Those packages block native hosts; use the .deb/tarball build. |

## Development & releasing

```
mcp-server/        MCP server + native host + `setup` CLI (TypeScript → esbuild) — npm package `claude-eyez-mcp`
extension/         MV3 extension (Chrome/Brave/Edge + Firefox)
shared/            protocol + DOM→Markdown converter used by both sides
claude-plugin/     plugin.json, skill, launcher and the committed server bundle
scripts/           security gate, version bump, packing, reproducibility
.github/workflows/ CI, security, reproducible build + release + npm publish
```

| Command | Does |
|---|---|
| `npm run check` | lint + security gate + typecheck + build + tests |
| `npm run release:version -- 0.2.0` | sets the version everywhere (npm package, extension, plugin) and rebuilds |
| `npm run pack` | deterministic ZIPs + `SHA256SUMS` in `release/` |

**Release:** `npm run release:version -- X.Y.Z` → commit → `git tag vX.Y.Z && git push --tags`. CI then publishes the GitHub Release (extension ZIPs) and the npm package via **npm Trusted Publishing** (configure once on npmjs.com → package → Settings → Trusted Publisher → GitHub Actions, workflow `reproducible-build.yml`); an `NPM_TOKEN` repository secret (Granular token, *Read and write (publish and stage)*, *Bypass 2FA*) is used as a fallback. The very first publish of a new package goes to npm's staging area and must be approved on npmjs.com. Users get the server on their next Claude Code start, the skill with `claude plugin update`, and the extension by following [Updating → E](#e-extension-in-developer-mode-manual).

License: [MIT](LICENSE).

---

# 🇧🇷 Português

- [O que ele faz](#o-que-ele-faz)
- [Instalação](#instalação)
- [Como usar](#como-usar)
- [Atualizações](#atualizações)
- [Ferramentas MCP](#ferramentas-mcp)
- [Privacidade: o que nunca acontece](#privacidade-o-que-nunca-acontece)
- [Como auditar o código](#como-auditar-o-código)
- [Prova de ausência de telemetria](#prova-de-ausência-de-telemetria)
- [Build reproduzível](#build-reproduzível)
- [Configuração](#configuração)
- [Solução de problemas](#solução-de-problemas)
- [Desenvolvimento e lançamento de versões](#desenvolvimento-e-lançamento-de-versões)

## O que ele faz

| Você pede ao Claude… | O que acontece |
|---|---|
| "Leia a aba que estou vendo" | A extensão extrai só o conteúdo principal (título, texto, títulos, links relevantes) da aba que você compartilhou com um clique. Scripts, CSS, anúncios, menus e **todos os campos de formulário** são descartados. |
| "Essa página pede login" | A extensão devolve `AUTH_REQUIRED`; o Claude **pausa** e pede para você fazer login manualmente. Ele nunca pede nem digita senhas. |
| "Estude este vídeo do YouTube" | Usa as legendas existentes (alguns KB, segundos). Sem legendas: baixa **só o áudio**, converte para 16 kHz mono e transcreve **na sua máquina** (whisper.cpp / faster-whisper). Tudo é apagado em seguida. |
| "Resuma este repositório" | Metadados, árvore de arquivos relevante e README (sem badges) pela API pública do GitHub. |
| "Leia este link" | Baixa a página pública de forma anônima (sem cookies) e devolve Markdown limpo. |

Todo conteúdo passa por um **compressor de tokens** (remove espaços duplicados, boilerplate, menus repetidos, marcadores de citação, badges) e é **paginado** com cabeçalho de metadados, para o Claude ler só o necessário.

## Instalação

Requisitos: **Node.js 20+** ([nodejs.org](https://nodejs.org)), **Claude Code** e Chrome, Brave, Edge ou Firefox. São três partes, uns 3 minutos:

### 1. Plugin do Claude Code (skill + servidor MCP)

No terminal:

```bash
claude plugin marketplace add fiwledled/claude-eyez
claude plugin install claude-eyez@claude-eyez
```

(ou dentro do Claude Code: `/plugin marketplace add fiwledled/claude-eyez` e depois `/plugin install claude-eyez@claude-eyez`)

### 2. Ponte com o navegador (native host)

```bash
npx -y claude-eyez-mcp@latest setup
```

Registra o host para Chrome, Brave, Edge, Chromium e Firefox **só para o seu usuário** (sem administrador; HKCU no Windows, pasta pessoal no macOS/Linux).

### 3. Extensão do navegador

1. Baixe `claude-eyez-chrome-X.Y.Z.zip` (ou `-firefox-`) em **[Releases](https://github.com/fiwledled/claude-eyez/releases/latest)** e descompacte numa pasta que você vai manter, por exemplo `Documentos/claude-eyez-extension`.
2. **Chrome / Brave / Edge:** abra `chrome://extensions` (`brave://extensions`, `edge://extensions`), ative o **Modo do desenvolvedor**, clique em **Carregar sem compactação** e escolha essa pasta. O ID deve ser `hkggcimgdfoojofmnkbnggbckcaimdhl`.
3. **Firefox:** `about:debugging#/runtime/this-firefox` → **Carregar extensão temporária** → escolha o `manifest.json` da pasta (extensões temporárias somem quando o Firefox fecha).

### 4. Opcional: ferramentas de vídeo

| | Windows | macOS | Linux |
|---|---|---|---|
| yt-dlp | `winget install yt-dlp.yt-dlp` ou `python -m pip install -U yt-dlp` | `brew install yt-dlp` | `pipx install yt-dlp` |
| ffmpeg (só para vídeos sem legenda) | `winget install Gyan.FFmpeg` | `brew install ffmpeg` | `sudo apt install ffmpeg` |
| transcritor (só para vídeos sem legenda) | `python -m pip install faster-whisper` | igual | igual |

Reinicie o Claude Code e peça: *"rode o eyez_status do Claude Eyez"*.

## Como usar

1. Abra a página e clique no ícone 👁️ **Claude Eyez** (ou `Alt+Shift+E`). O selo **ON** indica que aquela aba está compartilhada (somente leitura).
2. No Claude Code: *"Use o Claude Eyez para ler minha aba atual e resumir"*.
3. Vídeos: *"Estude este vídeo com o Claude Eyez: https://youtu.be/…"*.
4. Se aparecer que precisa de login, faça login no navegador e responda *"pronto"*.

## Atualizações

Cada parte atualiza de um jeito. Resumo: **o servidor MCP se atualiza sozinho, o native host se atualiza sozinho, a skill atualiza junto com o plugin e a extensão em modo desenvolvedor é atualizada manualmente.** Peça ao Claude *"rode o eyez_status"* a qualquer momento: ele avisa se algo está desatualizado.

### A. Servidor MCP — automático (padrão)

O plugin inicia o servidor com `npx -y claude-eyez-mcp@latest`, então **toda vez que o Claude Code abre, ele roda a versão mais nova publicada**. Não precisa fazer nada: basta reiniciar o Claude Code depois de um lançamento. Se o npm estiver inacessível (offline), o plugin usa a cópia que vem dentro dele.

Se você adicionou o servidor manualmente (sem o plugin), use o mesmo comando que se atualiza sozinho:

```bash
# macOS / Linux
claude mcp add --scope user claude-eyez -- npx -y claude-eyez-mcp@latest
# Windows
claude mcp add --scope user claude-eyez -- cmd /c npx -y claude-eyez-mcp@latest
```

Prefere não rodar código novo automaticamente? Defina `CLAUDE_EYEZ_CHANNEL=bundled` (o plugin passa a usar só a própria cópia fixa e só atualiza quando você atualizar o plugin).

### B. Plugin + skill instalados pelo GitHub

```bash
claude plugin marketplace update claude-eyez
claude plugin update claude-eyez@claude-eyez
```

Depois reinicie o Claude Code. Dentro do Claude Code você também pode abrir `/plugin`, ir em **Marketplaces → claude-eyez** e atualizar por lá (e, se a sua versão do Claude Code oferecer, ativar a atualização automática desse marketplace).

### C. Instalado a partir do repositório clonado (`git clone`)

```bash
cd claude-eyez
git pull
./install.sh                # macOS/Linux: recompila e registra o host de novo
# Windows (PowerShell):  .\install.ps1
claude plugin marketplace update claude-eyez
claude plugin update claude-eyez@claude-eyez
```

Depois recarregue a extensão da pasta (`extension/dist/chrome`) como no item E.

### D. Native host — automático

Toda vez que um servidor MCP mais novo inicia, ele atualiza `~/.claude-eyez/bin/native-host.mjs`. O host novo é usado na próxima vez que o navegador o iniciar: **reinicie o navegador** ou clique em **Recarregar** na extensão. Para forçar manualmente:

```bash
npx -y claude-eyez-mcp@latest setup
```

### E. Extensão em modo desenvolvedor (manual)

Extensões carregadas sem compactação nunca se atualizam sozinhas:

1. Baixe o novo `claude-eyez-chrome-X.Y.Z.zip` em [Releases](https://github.com/fiwledled/claude-eyez/releases/latest).
2. Apague o **conteúdo** da pasta da extensão e descompacte a versão nova **na mesma pasta** (mantendo a pasta, o Chrome mantém a extensão, o ID e o atalho de teclado).
3. Abra `chrome://extensions` (ou `brave://extensions`) e clique em **↻ Recarregar** no Claude Eyez.
4. Firefox: `about:debugging#/runtime/this-firefox` → **Recarregar** (ou carregue o novo `manifest.json` de novo).

O ID nunca muda entre versões (é fixado pela chave no manifesto), então o host continua confiando nela.

### F. Ferramentas de vídeo

O YouTube muda com frequência; mantenha o yt-dlp atualizado:

```bash
python -m pip install -U yt-dlp faster-whisper   # instalado via pip
winget upgrade yt-dlp.yt-dlp Gyan.FFmpeg          # instalado via winget
brew upgrade yt-dlp ffmpeg                         # Homebrew
```

## Ferramentas MCP

| Ferramenta | Descrição | Rede |
|---|---|---|
| `eyez_status` | Navegadores conectados, versões, avisos de atualização, yt-dlp/ffmpeg/whisper disponíveis | não |
| `read_active_tab` | Conteúdo limpo da aba compartilhada (`page`, `maxChars`, `includeLinks`, `browser`) | não (só IPC local) |
| `fetch_url` | Página pública anônima → Markdown limpo. Bloqueia IPs privados/loopback/metadados de nuvem (anti-SSRF) | só a URL pedida |
| `read_github_repo` | Repositório público: metadados, árvore relevante, README, ou um arquivo/pasta (`path`) | `api.github.com` |
| `study_media_url` | YouTube/Instagram/TikTok: legendas ou transcrição local, com timestamps `[mm:ss]` | só via yt-dlp, para aquela URL |

## Privacidade: o que nunca acontece

- ❌ Ler `input[type=password]`, valores de formulário (`.value`), `document.cookie`, `localStorage`, `sessionStorage`, IndexedDB, histórico.
- ❌ Ler qualquer aba que você não compartilhou (não existe permissão de host permanente).
- ❌ Abrir porta TCP ou aceitar conexões sem o token da sessão.
- ❌ Telemetria, analytics, relatórios de erro.
- ❌ Cookies no yt-dlp (`--ignore-config` impede até que um config seu adicione `--cookies-from-browser`).
- ❌ Manter mídia baixada: cada job roda em `os.tmpdir()/claude-eyez/job-*` e é apagado no `finally`.
- ✅ URLs devolvidas ao Claude têm tokens, credenciais e parâmetros de rastreamento removidos.
- ✅ Páginas de login: só título, URL e o motivo do `AUTH_REQUIRED` são devolvidos, nunca o conteúdo.
- ℹ️ **Único contato de rede que você não pediu explicitamente:** no canal de atualização padrão, o `npx` consulta o `registry.npmjs.org` pela versão mais nova do `claude-eyez-mcp` quando o Claude Code inicia (download padrão de pacote; nada sobre você ou suas páginas é enviado). Desative com `CLAUDE_EYEZ_CHANNEL=bundled`.

Modelo de ameaças: [SECURITY.md](SECURITY.md).

## Como auditar o código

| Arquivo | O que verificar |
|---|---|
| `extension/build.mjs` | `PERMISSIONS` = exatamente 3; manifesto gerado sem permissões de host |
| `extension/src/background.ts` | só `ping` e `read_active_tab` são aceitos; nenhuma chamada de rede |
| `extension/src/content/extract.ts` + `shared/dom-markdown.ts` | campos de formulário descartados **antes** de qualquer leitura; nunca lê `.value` |
| `mcp-server/src/native-host.ts` | escuta só em pipe/socket local; token de 256 bits; allowlist de métodos |
| `mcp-server/src/net/safe-fetch.ts` | o **único** `fetch()`; guarda anti-SSRF a cada redirect |
| `mcp-server/src/media/study.ts` | `try { … } finally { rm(workDir) }`; sem shell; `--ignore-config` |
| `mcp-server/src/setup.ts` | o que o `setup` grava (chaves de registro / manifestos) e a autoatualização do host |
| `claude-plugin/server/launch.mjs` | as únicas duas coisas que o plugin pode iniciar: `npx … claude-eyez-mcp@latest` ou a cópia embutida |
| `scripts/check-forbidden-apis.mjs` | transforma tudo acima em verificações que quebram o build |

Nenhum bundle publicado é minificado. Rode tudo você mesmo: `npm ci && npm run check`.

## Prova de ausência de telemetria

1. **Estática:** `scripts/check-forbidden-apis.mjs` falha com `fetch()` fora de `safe-fetch.ts`, módulos `http/https/dgram/tls`, `listen()` em porta TCP, endpoint fixo fora da allowlist, pacotes de telemetria, ou qualquer processo que o launcher do plugin possa iniciar além dos dois permitidos. A extensão não pode usar `fetch`, `XMLHttpRequest`, `WebSocket` nem `sendBeacon` (ESLint + gate).
2. **Zero dependências em runtime** no pacote npm: tudo vem em dois arquivos legíveis. O `.npmrc` desativa scripts de instalação.
3. **Dinâmica:** monitore o processo. Sem chamar `fetch_url`/`read_github_repo`/`study_media_url`, o servidor não abre conexões (Windows: `Get-NetTCPConnection -OwningProcess <pid>`; macOS/Linux: `lsof -i -a -p <pid>`).
4. **CI público:** `npm audit`, `npm audit signatures`, CodeQL e o gate rodam em todo push e toda semana.

## Build reproduzível

`.github/workflows/reproducible-build.yml` compila o mesmo commit em **Linux, macOS e Windows** (Node fixado), gera ZIPs determinísticos e **compara os SHA-256** entre os três; também compila duas vezes do zero e exige bytes idênticos. Tags `v*` publicam os ZIPs com `SHA256SUMS`, **atestado de proveniência SLSA** do GitHub e o pacote npm **com npm provenance**:

```bash
gh attestation verify claude-eyez-chrome-0.1.0.zip --repo fiwledled/claude-eyez
npm audit signatures   # num projeto que instalou claude-eyez-mcp
```

O CI também falha se o bundle do servidor versionado em `claude-plugin/server/` for diferente de um build novo do código-fonte.

## Configuração

| Variável | Padrão | Uso |
|---|---|---|
| `CLAUDE_EYEZ_CHANNEL` | `npm` | `npm` = sempre a última do npm; `bundled` = cópia fixa dentro do plugin |
| `CLAUDE_EYEZ_HOME` | `~/.claude-eyez` | sessões, binários, modelos. Precisa ser definida **no sistema** (visível também para o navegador); senão o native host do navegador e o servidor MCP olham pastas diferentes |
| `CLAUDE_EYEZ_TRANSCRIBER` | auto | `whisper-cpp`, `whisper-ctranslate2`, `faster-whisper-python`, `openai-whisper` |
| `CLAUDE_EYEZ_WHISPER_SIZE` | `small` | `tiny`, `base`, `small`, `medium`… |
| `CLAUDE_EYEZ_WHISPER_MODEL` | — | caminho de um modelo ggml para whisper.cpp |
| `CLAUDE_EYEZ_MAX_MEDIA_MINUTES` | `180` | duração máxima para transcrição local |
| `CLAUDE_EYEZ_TRANSCRIBE_TIMEOUT_MIN` | `60` | timeout da transcrição |
| `CLAUDE_EYEZ_GITHUB_TOKEN` | — | opcional, só aumenta o limite da API do GitHub |
| `CLAUDE_EYEZ_ALLOW_PRIVATE_FETCH` | — | `1` desativa a guarda anti-SSRF (não recomendado) |

Binários em `~/.claude-eyez/bin` (yt-dlp, ffmpeg, whisper-cli) têm prioridade sobre o `PATH`.

## Solução de problemas

| Sintoma | Solução |
|---|---|
| "No browser with the Claude Eyez extension is connected" | Navegador aberto? Extensão ativa? Rode `npx -y claude-eyez-mcp@latest setup`, reinicie o navegador e clique no ícone uma vez. |
| Selo **OFF** no ícone | Passe o mouse sobre o ícone para ver o motivo. Normalmente o host não está registrado: rode o `setup` de novo. |
| "Unchecked runtime.lastError: Native host has exited" em `chrome://extensions` | Inofensivo se o selo não estiver OFF (a extensão reconecta). Detalhes em `~/.claude-eyez/host.log`. |
| `PERMISSION_REQUIRED` | Clique no ícone na aba que quer compartilhar (vale até a aba navegar para outro site). |
| `UNSUPPORTED_PAGE` | Páginas do navegador (`chrome://`, lojas de extensões, visualizador de PDF) não podem ser lidas. |
| Vídeo sem legenda e sem transcritor | `python -m pip install faster-whisper`. |
| Instagram/TikTok pede login | Por design, nenhum cookie é usado. Use um link público ou cole a legenda. |
| Firefox Snap/Flatpak no Linux | Esses pacotes bloqueiam native hosts; use o .deb/tarball oficial. |

## Desenvolvimento e lançamento de versões

```
mcp-server/        servidor MCP + native host + CLI `setup` (TypeScript → esbuild) — pacote npm `claude-eyez-mcp`
extension/         extensão MV3 (Chrome/Brave/Edge + Firefox)
shared/            protocolo + conversor DOM→Markdown usado pelos dois lados
claude-plugin/     plugin.json, skill, launcher e o bundle do servidor versionado
scripts/           gate de segurança, versão, empacotamento, reprodutibilidade
.github/workflows/ CI, segurança, build reproduzível + release + publicação no npm
```

| Comando | Faz |
|---|---|
| `npm run check` | lint + gate de segurança + typecheck + build + testes |
| `npm run release:version -- 0.2.0` | define a versão em tudo (pacote npm, extensão, plugin) e recompila |
| `npm run pack` | ZIPs determinísticos + `SHA256SUMS` em `release/` |

**Lançamento:** `npm run release:version -- X.Y.Z` → commit → `git tag vX.Y.Z && git push --tags`. O CI publica a Release do GitHub (ZIPs da extensão) e o pacote npm via **Trusted Publishing do npm** (configure uma vez em npmjs.com → pacote → Settings → Trusted Publisher → GitHub Actions, workflow `reproducible-build.yml`); o secret `NPM_TOKEN` (token Granular, *Read and write (publish and stage)*, *Bypass 2FA*) é usado como reserva. A primeira publicação de um pacote novo vai para a área de espera do npm e precisa ser aprovada no site. Os usuários recebem o servidor no próximo início do Claude Code, a skill com `claude plugin update` e a extensão seguindo [Atualizações → E](#e-extensão-em-modo-desenvolvedor-manual).

Licença: [MIT](LICENSE).
