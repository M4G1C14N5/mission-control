# Mission Control app image. Build context: the REPO ROOT (the agent binary needs cli/ and
# watcher/ too):  docker build -f server/Dockerfile .
# CI publishes it as ghcr.io/<owner>/mission-control (.github/workflows/image.yml).

# --- 1. the single mc binary for agent boxes (CLI + watcher + watchdog), served by the app
FROM node:22-bookworm-slim AS agent
WORKDIR /src
COPY cli/package.json cli/package-lock.json cli/
RUN npm --prefix cli ci --no-audit --no-fund
COPY cli cli
COPY watcher watcher
COPY server/src/lib server/src/lib
COPY server/config server/config
ARG MC_VERSION=dev
RUN MC_VERSION="$MC_VERSION" cli/build-binary.sh /agent && rm -f /agent/mc-linux-x64 /agent/mc-linux-arm64 /agent/mc.cjs

# --- 2. the app
FROM node:22-bookworm-slim

# Install system dependencies.
# NOTE: was node:22-bullseye-slim — Debian 11 bullseye is EOL, so
# deb.debian.org/debian-security 404s on the pinned pool packages and the
# whole image build failed. bookworm (Debian 12) is still supported.
# Only curl (healthcheck): npm install runs with --ignore-scripts, nothing is compiled.
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# 1. Copy package files
COPY server/package*.json ./

# 2. Install dependencies BUT ignore the postinstall script for now
RUN npm install --ignore-scripts --legacy-peer-deps

# 3. Copy the rest of the app (including the prisma folder)
COPY server/ .

# 4. Now that the schema exists, generate the client and build.
# NEXT_PUBLIC_* values are inlined by `next build`, so they come in as build args
# (Coolify passes build-time env vars as --build-arg).
ARG NEXT_PUBLIC_MC_TIMEZONE=""
ENV NEXT_PUBLIC_MC_TIMEZONE=$NEXT_PUBLIC_MC_TIMEZONE
RUN npx prisma generate
RUN npm run build

# 5. What the app hands to agent boxes (src/lib/agent-install.js): /install.sh, /update.sh, the
# binary at /download/mc-linux-<arch>.gz, and `docker run --rm <image> compose`.
COPY --from=agent /agent/ /app/agent/
COPY deploy/install.sh deploy/update.sh deploy/docker-compose.yaml /app/agent/
ARG MC_VERSION=dev
ENV MC_VERSION=$MC_VERSION MC_AGENT_DIR=/app/agent

EXPOSE 3000
COPY server/entrypoint.sh /app/entrypoint.sh
ENTRYPOINT ["/app/entrypoint.sh"]
