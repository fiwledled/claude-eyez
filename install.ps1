<#
.SYNOPSIS
  Claude Eyez installer for Windows, from a cloned repository (no admin rights needed).
  Users who did not clone the repo should use:  npx -y claude-eyez-mcp@latest setup

.DESCRIPTION
  1. Checks Node.js >= 20, installs dependencies and builds (unless -SkipBuild).
  2. Registers the Native Messaging host for Chrome, Brave, Edge, Chromium and Firefox
     (HKCU only) by running the same `setup` command the npm package ships.
  3. Optionally installs the Claude Code plugin (skill + MCP server) and yt-dlp/ffmpeg.

.EXAMPLE
  .\install.ps1
  .\install.ps1 -InstallPlugin -WithMediaTools
  .\install.ps1 -Uninstall
#>
[CmdletBinding()]
param(
  [string]$ExtensionId = '',
  [switch]$SkipBuild,
  [switch]$InstallPlugin,
  [switch]$RegisterMcp,
  [switch]$WithMediaTools,
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
$ServerScript = Join-Path $Root 'mcp-server\dist\claude-eyez-mcp.mjs'
$BinDir = Join-Path $env:USERPROFILE '.claude-eyez\bin'

function Write-Step([string]$Text) { Write-Host "==> $Text" -ForegroundColor Cyan }

function Get-ClaudeCli {
  # Prefer the .cmd/.exe shim: calling the .ps1 shim from PowerShell would swallow the "--" argument.
  $cmd = Get-Command claude -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd) { return $cmd.Source }
  return $null
}

Write-Step 'Checking Node.js'
$node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $node) { throw 'Node.js >= 20 is required: https://nodejs.org' }
$nodeVersion = (& $node.Source -p 'process.versions.node').Trim()
if ([int]($nodeVersion.Split('.')[0]) -lt 20) { throw "Node.js >= 20 is required (found $nodeVersion)" }
Write-Host "    node $nodeVersion" -ForegroundColor Green

if ($Uninstall) {
  if (Test-Path $ServerScript) { & $node.Source $ServerScript uninstall }
  else { & npx -y claude-eyez-mcp@latest uninstall }
  $claude = Get-ClaudeCli
  if ($claude) {
    & $claude plugin uninstall 'claude-eyez@claude-eyez' 2>$null | Out-Null
    & $claude mcp remove claude-eyez --scope user 2>$null | Out-Null
  }
  Write-Host "`nUninstalled. Remove the extension from your browser(s) manually." -ForegroundColor Yellow
  exit 0
}

if (-not $SkipBuild) {
  Write-Step 'Installing dependencies and building'
  Push-Location $Root
  try {
    if (Test-Path (Join-Path $Root 'package-lock.json')) { & npm ci } else { & npm install }
    if ($LASTEXITCODE -ne 0) { throw 'npm install failed' }
    & npm run build
    if ($LASTEXITCODE -ne 0) { throw 'npm run build failed' }
  } finally { Pop-Location }
}
if (-not (Test-Path $ServerScript)) { throw "Build output not found: $ServerScript (run without -SkipBuild)" }

Write-Step 'Registering the Native Messaging host (current user only)'
$setupArgs = @('setup')
if ($ExtensionId) { $setupArgs += @('--extension-id', $ExtensionId) }
& $node.Source $ServerScript @setupArgs
if ($LASTEXITCODE -ne 0) { throw 'setup failed' }

$claude = Get-ClaudeCli
if ($InstallPlugin) {
  Write-Step 'Installing the Claude Code plugin (skill + MCP server)'
  if (-not $claude) { Write-Warning 'claude CLI not found; install the plugin from Claude Code with /plugin (see README).' }
  else {
    & $claude plugin marketplace add $Root
    & $claude plugin install 'claude-eyez@claude-eyez'
  }
} elseif ($RegisterMcp) {
  Write-Step 'Registering the MCP server in Claude Code (user scope, without the skill)'
  if (-not $claude) { Write-Warning 'claude CLI not found.' }
  else { & $claude mcp add --scope user claude-eyez -- $node.Source $ServerScript }
}

if ($WithMediaTools) {
  Write-Step 'Installing yt-dlp and ffmpeg'
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if ($winget) {
    & winget install --id yt-dlp.yt-dlp -e
    & winget install --id Gyan.FFmpeg -e
  } else {
    $py = Get-Command python -CommandType Application -ErrorAction SilentlyContinue | Where-Object { $_.Source -notmatch 'WindowsApps' } | Select-Object -First 1
    if ($py) { & $py.Source -m pip install --upgrade yt-dlp }
    else { Write-Warning 'Neither winget nor Python found: install yt-dlp manually (https://github.com/yt-dlp/yt-dlp).' }
    Write-Warning "winget not available: download ffmpeg from https://ffmpeg.org/download.html and put ffmpeg.exe in $BinDir"
  }
  Write-Host '    Optional (videos without captions): python -m pip install faster-whisper' -ForegroundColor DarkGray
}

Write-Host @"

Done. Next steps:
  1. Chrome/Brave/Edge: chrome://extensions -> Developer mode -> "Load unpacked" ->
     $(Join-Path $Root 'extension\dist\chrome')
  2. Firefox: about:debugging#/runtime/this-firefox -> "Load Temporary Add-on" ->
     $(Join-Path $Root 'extension\dist\firefox\manifest.json')
  3. Restart Claude Code, click the Claude Eyez icon (Alt+Shift+E) on a tab and ask:
     "use Claude Eyez to read my current tab".
"@ -ForegroundColor Green
