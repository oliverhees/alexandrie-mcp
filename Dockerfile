# syntax=docker/dockerfile:1.7

# ---- build ---------------------------------------------------------------
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --ignore-scripts

# ---- runtime -------------------------------------------------------------
FROM node:26-alpine AS runtime
LABEL org.opencontainers.image.title="alexandrie-mcp" \
      org.opencontainers.image.description="MCP server for the Alexandrie knowledge base" \
      org.opencontainers.image.source="https://github.com/oliverhees/alexandrie-mcp" \
      org.opencontainers.image.licenses="MIT"

ENV NODE_ENV=production \
    MCP_TRANSPORT=http \
    MCP_HTTP_HOST=0.0.0.0 \
    MCP_HTTP_PORT=3000

WORKDIR /app
COPY --from=build --chown=root:root /app/node_modules ./node_modules
COPY --from=build --chown=root:root /app/dist ./dist
COPY --chown=root:root package.json LICENSE THIRD_PARTY_NOTICES.md ./

# Run as the unprivileged "node" user; application files stay read-only (owned by root).
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.MCP_HTTP_PORT||3000)+'/healthz',{headers:{host:'localhost'}}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["node", "dist/index.js"]
