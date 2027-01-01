@AGENTS.md

# Claude Code in agentswarm

Everything any coding agent needs is in `AGENTS.md`, imported above. This file holds only what is specific to Claude
Code.

## What loads when you open this repository

- **Hooks** (`.claude/settings.json`): `PreToolUse` on Bash runs `.claude/hooks/block-dangerous-commands.cjs`, and on
  Read, Edit, Write, Bash, Grep and NotebookEdit runs `.claude/hooks/protect-secrets.cjs`, which keeps `.env` files and keys out of the
  session; `PostToolUse` on Write, Edit and Bash runs `.claude/hooks/audit-log.sh`, which appends one line per call
  to `.claude/audit.jsonl` (gitignored).
- **Sub-agents** (`.claude/agents/`): `swarm-designer` and `swarm-doctor` are agentswarm's own; `performance-analyzer` and
  `security-reviewer` are general read-only reviewers for work on this codebase.
- **Skills** (`.claude/skills/`): general ones for work on this codebase. The product's own three are in `skills/`.
- **MCP** (`.mcp.json`): only agentswarm's own server, `agentswarm-mcp`. The inherited development servers (GitHub,
  Context7 and an Obsidian vault over `brain/`) are only for work on this repository, so they live in
  `.mcp.dev.json`. Load them with `claude --mcp-config .mcp.dev.json`.
- **Rules** (`.claude/rules/`): what loads when is under Harness in `AGENTS.md`. Claude Code scopes a rule only by
  `paths:`, never by `globs:`. `steps/` is switched off by `claudeMdExcludes` in `.claude/settings.json`.

## The plugin

`.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json` make this repository a Claude Code plugin: the
skills in `skills/`, the two sub-agents, the MCP server and the `swarm-guard` hook in `hooks/hooks.json`. Check it with
`claude plugin validate .` after you change any of those files.

## Shipping

Push a branch and open a pull request into `main`. A person reviews and merges it.
