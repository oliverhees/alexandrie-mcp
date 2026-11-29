# Contributing

Thanks for helping! Bug reports, new tools and docs improvements are welcome.

## Setup

```bash
git clone https://github.com/oliverhees/alexandrie-mcp.git
cd alexandrie-mcp
npm ci
npm test
```

Requirements: Node.js ≥ 20.11.

## Before opening a pull request

```bash
npm run lint && npm run format:check && npm run typecheck && npm test
```

If you changed how the server talks to Alexandrie, also run the live test against a local instance
(`docker compose up` in the Alexandrie repo, then see `test/integration/live.test.ts`).

## Adding a tool

1. Put it into the matching file in `src/tools/` using `defineTool({ … })`.
2. Choose the right `toolset` and `kind` (`read` | `write` | `destructive`) – this drives read-only mode and annotations.
3. Validate every input with zod; ids use `idSchema`.
4. Return results with `ok(...)` / `okText(...)`; throw `ToolInputError` for actionable input problems.
5. Never return secrets; never let an agent supply arbitrary URLs or file paths.
6. Add tests (`test/tools.test.ts` uses an in-memory fake backend) and document it in `docs/TOOLS.md`.

## Commit style

Conventional commits are appreciated (`feat:`, `fix:`, `docs:`, `chore:` …).

## Code of conduct

Be kind and constructive. We follow the [Contributor Covenant](https://www.contributor-covenant.org/version/2/1/code_of_conduct/).
