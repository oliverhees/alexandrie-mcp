# Using alexandrie-mcp with MetaMCP

[MetaMCP](https://github.com/metatool-ai/metamcp) aggregates several MCP servers into namespaces/endpoints
for your agents. alexandrie-mcp can be added in two ways:

|                     | Option A – Streamable HTTP (recommended)             | Option B – STDIO                |
| ------------------- | ---------------------------------------------------- | ------------------------------- |
| Runs as             | its own container                                    | child process inside MetaMCP    |
| Isolation           | ✅ separate container, read-only FS, no capabilities | shares MetaMCP's container      |
| Credentials live in | the alexandrie-mcp container                         | MetaMCP's server config         |
| Updates             | `docker compose pull`                                | MetaMCP re-installs the package |

---

## Option A – Streamable HTTP (recommended)

### 1. Create a service account in Alexandrie

Create a dedicated user, e.g. `ai-agent` (see README → _Service account_). Share only the workspaces the agents should see,
or let the agents own their own workspace.

### 2. Run alexandrie-mcp in MetaMCP's Docker network

```bash
git clone https://github.com/oliverhees/alexandrie-mcp.git && cd alexandrie-mcp
cp .env.example .env
openssl rand -hex 32        # → paste into MCP_AUTH_TOKEN
nano .env                   # ALEXANDRIE_API_URL, ALEXANDRIE_USERNAME, ALEXANDRIE_PASSWORD …
docker compose -f docker-compose.example.yml up -d
```

Make the container reachable from MetaMCP – either put both into one network:

```yaml
# docker-compose.example.yml
networks:
  mcp:
    external: true
    name: metamcp_default # the network of your MetaMCP stack (docker network ls)
```

…and set the Host allow-list to the name MetaMCP uses:

```env
MCP_ALLOWED_HOSTS=alexandrie-mcp,alexandrie-mcp:3000
```

Check: `docker exec alexandrie-mcp node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>r.text()).then(console.log)"`

### 3. Add the server in MetaMCP

In the MetaMCP UI → **MCP Servers → Add**:

- **Type:** Streamable HTTP
- **URL:** `http://alexandrie-mcp:3000/mcp`
- **Bearer token / Authorization header:** the value of `MCP_AUTH_TOKEN`

Add the server to a **namespace**, enable/disable individual tools there if you want, and expose the namespace through
an **endpoint** with MetaMCP's own API-key authentication for your agents.

> Do **not** publish port 3000 to the internet. If you must, put it behind a TLS reverse proxy, keep `MCP_AUTH_TOKEN`
> and set `MCP_ALLOWED_HOSTS` to the public host name and `MCP_TRUST_PROXY=true`.

---

## Option B – STDIO inside MetaMCP

In MetaMCP → **MCP Servers → Add**:

- **Type:** STDIO
- **Command:** `npx`
- **Arguments:** `-y github:oliverhees/alexandrie-mcp` (or `-y alexandrie-mcp` once published on npm)
- **Environment variables:**

```env
ALEXANDRIE_API_URL=https://api.notes.example.com
ALEXANDRIE_USERNAME=ai-agent
ALEXANDRIE_PASSWORD=…
ALEXANDRIE_FRONTEND_URL=https://notes.example.com
```

The first start builds the package (~30 s). Logs go to stderr and are visible in MetaMCP's server logs.

---

## Several agents with different rights

Run multiple instances with different settings and add each as its own MetaMCP server:

| Instance            | Settings                                 | Typical use                         |
| ------------------- | ---------------------------------------- | ----------------------------------- |
| `alexandrie-reader` | `ALEXANDRIE_READ_ONLY=true`              | research / support agents           |
| `alexandrie-writer` | `ALEXANDRIE_ALLOW_DESTRUCTIVE=false`     | writing agents that must not delete |
| `alexandrie-admin`  | admin account, `ALEXANDRIE_TOOLSETS=all` | ops agent (stats, backups)          |

Use **different Alexandrie service accounts** per instance for a clean audit trail and least privilege.

## Troubleshooting

**First step for every problem:** set `LOG_LEVEL=debug` on alexandrie-mcp, redeploy, reproduce, and read the logs.
Every rejected request is logged as `HTTP request rejected` with status, reason and the `host` the client used.
With `debug` you also see every MCP call (`initialize`, `tools/list`, …) – if you see `MCP session started` but no
`tools/list`, MetaMCP has not asked for tools yet (open the namespace's _Tools_ tab / refresh the server).

| Symptom                                  | Fix                                                                                                                                                                                         |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connected, but **0 tools**               | Check the logs (see above). Usually a `403` for the host (fix `MCP_ALLOWED_HOSTS`) or `401` (token), or the server was not added to the namespace / the namespace tools were not refreshed. |
| `401 Unauthorized` from the MCP endpoint | Bearer token in MetaMCP ≠ `MCP_AUTH_TOKEN`.                                                                                                                                                 |
| `403 Host header not allowed`            | Add the host MetaMCP connects to (e.g. `alexandrie-mcp:3000`) to `MCP_ALLOWED_HOSTS`.                                                                                                       |
| `404 Session not found`                  | Session expired (`MCP_SESSION_TTL_SECONDS`) – MetaMCP reconnects automatically; or use `MCP_STATELESS=true`.                                                                                |
| `Authentication with Alexandrie failed`  | Wrong credentials, 2FA without `ALEXANDRIE_TOTP_SECRET`, or `CONFIG_DISABLE_NATIVE_LOGIN=true` on the backend.                                                                              |
| `response was not valid JSON`            | `ALEXANDRIE_API_URL` points to the frontend instead of the backend API.                                                                                                                     |
| Uploads fail with 500                    | S3/MinIO is not configured in Alexandrie.                                                                                                                                                   |
