# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the project uses [Semantic Versioning](https://semver.org/).

## [1.0.0] – 2026-11-29

### Added

- 32 tools in 7 toolsets: nodes, search, kanban, sharing, resources, backup, admin.
- stdio and hardened Streamable HTTP transports (bearer auth, Host/Origin checks, rate limit, body limit, session TTL, stateless mode).
- Cookie-session client with automatic refresh, re-login, single-flight and optional TOTP 2FA.
- Alexandrie's Markdown compiler (vendored) to generate `content_compiled` exactly like the editor.
- Read-merge-write updates, optimistic concurrency, surgical content edits, dry-run deletes.
- MCP resources (`alexandrie://tree`, `alexandrie://node/{id}`) and prompts.
- Docker image (non-root), docker-compose example, MetaMCP guide, CI, CodeQL, Dependabot.
