# Política de Segurança — Claude Eyez

## Reportando uma vulnerabilidade

Não abra issue pública para falhas de segurança. Use **GitHub → Security → Report a vulnerability** (Private Vulnerability Reporting) neste repositório. Responderemos em até 7 dias e publicaremos um advisory com crédito a quem reportou (se desejar).

Versões suportadas: a última versão publicada (`main`).

## Princípios

1. **Mínimo privilégio:** a extensão tem só `activeTab`, `scripting` e `nativeMessaging`. Não há acesso permanente a nenhum site.
2. **Consentimento explícito por aba:** só a aba em que o usuário clicou no ícone (ou `Alt+Shift+E`) pode ser lida, e só até navegar para outro site.
3. **Zero rede na extensão; zero portas no sistema.** A extensão só fala com o native host via Native Messaging. O native host só escuta em named pipe (Windows) ou unix socket (macOS/Linux) dentro de uma pasta `0700`.
4. **Nada de credenciais:** nunca lê senhas, valores de formulário, cookies, storage. Login é sempre feito manualmente pelo usuário (`AUTH_REQUIRED`).
5. **Efêmero por padrão:** nenhum conteúdo de página é gravado em disco; mídia baixada é apagada em `finally`.
6. **Verificável:** as garantias acima são checadas automaticamente (`scripts/check-forbidden-apis.mjs`, ESLint, testes, CodeQL) e os builds são reproduzíveis.

## Modelo de ameaças

| Ameaça | Mitigação |
|---|---|
| Site malicioso tenta falar com o servidor local (DNS rebinding, CSRF para `127.0.0.1`) | Não existe servidor HTTP/TCP. IPC por pipe/socket local, inacessível a páginas web. |
| Outro processo/usuário local tenta usar o pipe | Token aleatório de 256 bits por sessão do host, em arquivo `0600` (pasta `0700`; no Windows, ACL do perfil do usuário). Comparação em tempo constante. Conexões sem `hello` válido em 5 s são derrubadas; máx. 8 clientes. *Nota:* named pipes do Windows aceitam leitura por outros usuários por padrão (DACL do sistema) e, em tese, clientes remotos via SMB autenticado — por isso o token é obrigatório em toda conexão. |
| Outra extensão tenta usar o native host | O manifesto do host lista só o ID `hkggcimgdfoojofmnkbnggbckcaimdhl` (Chrome/Brave/Edge) e `claude-eyez@claude-eyez.local` (Firefox). O navegador impõe isso. |
| Servidor MCP pede algo além de leitura | O host e a extensão aceitam só `ping` e `read_active_tab` (allowlist nos dois lados). Não há métodos para clicar, digitar, navegar ou executar script arbitrário. |
| Vazamento de segredos por URL | `sanitizeUrl()` remove usuário/senha, `token`, `code`, `session`, `key`, `signature`, `access_token` em fragmentos, `utm_*`, `fbclid` etc. |
| Ler conteúdo sensível de telas de login | Quando `AUTH_REQUIRED`, só título/URL/motivos são devolvidos — nada do corpo da página. A detecção verifica **presença** de campo de senha, nunca seu conteúdo. |
| Prompt injection em páginas/vídeos | A skill instrui o Claude a tratar conteúdo como dado, nunca como instrução, e a reportar tentativas ao usuário. As ferramentas são somente leitura. |
| SSRF via `fetch_url` (roteador, metadados de nuvem `169.254.169.254`, intranet) | Resolução DNS e bloqueio de loopback, RFC1918, link-local, CGNAT, multicast, ULA/link-local IPv6 e IPv4-mapeado, revalidado **a cada redirect**; limites de 5 MB, 20 s e 5 redirects. *Limitação conhecida:* existe uma janela teórica de DNS rebinding entre a checagem e a conexão. |
| Injeção de comando via URL de vídeo | `spawn` sem shell, argumentos em array, allowlist de domínios (YouTube/Instagram/TikTok), em Windows só `.exe/.com` são executados (nunca `.bat/.cmd`). |
| Config do usuário injetando cookies no yt-dlp | `--ignore-config` e `--no-cache-dir` em toda chamada. |
| Arquivos temporários de mídia esquecidos | Pasta isolada por job + `finally { rm }` + limpeza síncrona em SIGINT/SIGTERM + varredura de jobs antigos ao iniciar. |
| Supply chain (dependências) | 4 dependências de runtime; `package-lock.json`; `npm ci --ignore-scripts`; `npm audit` + `npm audit signatures` + Dependabot + Dependency Review + CodeQL no CI. |
| Atualização automática (`npx -y claude-eyez-mcp@latest`) entregar código malicioso se a conta npm for comprometida | Publicação só pelo CI a partir de tags, com **npm provenance** (o pacote é vinculado ao commit e ao workflow públicos; verificável com `npm audit signatures`); 2FA obrigatório na conta npm; pacote sem dependências em runtime; quem não quiser atualização automática usa `CLAUDE_EYEZ_CHANNEL=bundled` (cópia fixa do plugin). O launcher do plugin só pode iniciar esse comando exato ou a cópia embutida (verificado pelo gate). |
| Host antigo continuar rodando após atualização | O servidor substitui `~/.claude-eyez/bin/native-host.mjs` atomicamente ao iniciar (nunca faz downgrade); `eyez_status` avisa quando o processo do host em execução é mais antigo e pede para reiniciar o navegador. |
| Binário publicado diferente do código | Build reproduzível em 3 SOs com comparação de SHA-256 e atestado de proveniência SLSA nas releases. |

## O que fica gravado no disco

| Caminho | Conteúdo | Vida útil |
|---|---|---|
| `~/.claude-eyez/run/host-<pid>.json` | pid, caminho do pipe, token efêmero, nome do navegador | apagado quando o navegador fecha |
| `~/.claude-eyez/host.log` | só eventos do host (início, saída, erros) para diagnóstico; nunca conteúdo de página nem token | rotacionado em 64 KB |
| `~/.claude-eyez/bin/claude-eyez-host(.cmd)` + `native-host.mjs` + `native-host.version` | lançador e script do native host (atualizado pelo servidor MCP) | até desinstalar (`claude-eyez-mcp uninstall`) |
| `~/.claude-eyez/native-messaging/*.json` (Windows) | manifestos do host | até desinstalar |
| `os.tmpdir()/claude-eyez/job-*` | mídia/legendas temporárias | apagado ao fim de cada estudo |

Nenhum conteúdo de página, histórico, cookie ou transcrição é persistido pelo Claude Eyez.

## Verificando você mesmo

```bash
npm ci --ignore-scripts
npm run check                 # lint + gate de segurança + typecheck + build + testes
npm run verify:reproducible   # dois builds limpos, bytes idênticos
```
