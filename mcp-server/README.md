# claude-eyez-mcp

MCP server + Native Messaging host of **[Claude Eyez](https://github.com/fiwledled/claude-eyez)**: local, read-only, open-source eyes for Claude Code. Read the browser tab you share, public pages, GitHub repos, and study YouTube/Instagram/TikTok videos with local transcription. No telemetry, no cookies, no open ports.

```bash
# register the browser bridge (current user only, no admin)
npx -y claude-eyez-mcp@latest setup

# use it in Claude Code (always the latest version)
claude mcp add --scope user claude-eyez -- npx -y claude-eyez-mcp@latest
```

The recommended way is the Claude Code plugin (skill + this server). Full guide, security model and update instructions: see the main README.

Zero runtime dependencies: everything is bundled into two readable (non-minified) files, published with npm provenance from a reproducible GitHub Actions build.
