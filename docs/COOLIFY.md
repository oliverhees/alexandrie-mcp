# Deploying alexandrie-mcp with Coolify

[Coolify](https://coolify.io) can build and run alexandrie-mcp straight from this repository using the included `Dockerfile`.

## 1. Create the resource

1. **Projects → (your project) → + New → Public Repository** (or _Private Repository (with GitHub App)_ for a fork).
2. Repository: `https://github.com/oliverhees/alexandrie-mcp`, branch `main`.
3. **Build Pack:** `Dockerfile` (base directory `/`, Dockerfile location `/Dockerfile`).
4. **Ports Exposes:** `3000`.

## 2. Environment variables

Add these under **Environment Variables** (mark passwords/tokens as _secret_):

```env
ALEXANDRIE_API_URL=https://api.notes.example.com
ALEXANDRIE_USERNAME=ai-agent
ALEXANDRIE_PASSWORD=…
ALEXANDRIE_FRONTEND_URL=https://notes.example.com
MCP_AUTH_TOKEN=…            # openssl rand -hex 32
MCP_ALLOWED_HOSTS=mcp.example.com
MCP_TRUST_PROXY=true        # Coolify's proxy (Traefik/Caddy) sits in front
```

`MCP_TRANSPORT=http`, `MCP_HTTP_HOST=0.0.0.0` and `MCP_HTTP_PORT=3000` are already set in the image.

If Alexandrie runs in the same Coolify instance, you can use its internal URL (e.g. `http://<backend-container>:8201`)
together with `ALEXANDRIE_ALLOW_INSECURE_HTTP=true` – traffic then never leaves the Docker network.

## 3. Domain or private?

**Option A – private (recommended when MetaMCP also runs in Coolify)**
Do not assign a domain. Enable _Connect to Predefined Network_ on both resources (or put them into the same network)
and add the container name to the allow-list, e.g. `MCP_ALLOWED_HOSTS=<container-name>,<container-name>:3000`.
MetaMCP then connects to `http://<container-name>:3000/mcp`.

**Option B – public domain**
Set **Domains** to `https://mcp.example.com`. Coolify issues the TLS certificate. Use
`https://mcp.example.com/mcp` with header `Authorization: Bearer <MCP_AUTH_TOKEN>` in MetaMCP or other clients.
Keep `MCP_AUTH_TOKEN` long and secret – the endpoint is reachable from the internet.

## 4. Health check

**Health Checks → Path:** `/healthz`, port `3000`. (The image also contains a Docker `HEALTHCHECK`.)
`/readyz` additionally verifies the login to Alexandrie – useful for debugging, but don't use it as liveness check,
otherwise a short Alexandrie outage restarts the MCP server.

## 5. Hardening (optional)

Under **Advanced → Custom Docker Options** you can add:

```
--read-only --tmpfs /tmp --cap-drop=ALL --security-opt=no-new-privileges
```

## 6. Updates

Enable **Auto Deploy** (webhook / GitHub App) so every push to `main` redeploys – or deploy a pinned tag
from GHCR instead: **+ New → Docker Image** → `ghcr.io/oliverhees/alexandrie-mcp:1.0.0` (available after the first release tag).

## Troubleshooting

| Symptom                                         | Fix                                                                                         |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `403 Host header not allowed`                   | `MCP_ALLOWED_HOSTS` must contain the domain (or container name) clients use.                |
| All agents hit `429` together                   | Set `MCP_TRUST_PROXY=true` so rate limiting uses the real client IP instead of the proxy's. |
| Deployment unhealthy                            | Check _Ports Exposes_ = `3000` and the health check path `/healthz`.                        |
| `Authentication with Alexandrie failed` in logs | Credentials / 2FA (`ALEXANDRIE_TOTP_SECRET`) / native login disabled on the backend.        |
