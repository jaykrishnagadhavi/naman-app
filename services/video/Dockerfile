# ==============================================================================
# Stage 1: Build stage (Installs dependencies, compiles TypeScript, deploys)
# ==============================================================================
FROM node:20-bookworm-slim AS builder

WORKDIR /app

# Enable pnpm 12.16.1 matching project version
RUN corepack enable && corepack prepare pnpm@12.16.1 --activate

# Copy monorepo workspace configuration and package manifests
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/admin/package.json ./apps/admin/
COPY apps/landing/package.json ./apps/landing/
COPY apps/web/package.json ./apps/web/
COPY packages/shared/package.json ./packages/shared/
COPY packages/ui/package.json ./packages/ui/
COPY services/video/package.json ./services/video/

# Install dependencies for services/video (including devDependencies like typescript)
RUN pnpm --filter @abrainoconscious/video install --frozen-lockfile

# Copy root tsconfig and video service source code
COPY tsconfig.base.json ./
COPY services/video/src ./services/video/src
COPY services/video/tsconfig.json ./services/video/

# Compile TypeScript
WORKDIR /app/services/video
RUN pnpm build

# Deploy standalone production bundle to /app/deployed (production dependencies only)
WORKDIR /app
RUN pnpm --filter @abrainoconscious/video deploy --prod /app/deployed && \
    cp -r /app/services/video/dist /app/deployed/dist

# ==============================================================================
# Stage 2: Slim Production Runtime (Node 20, FFmpeg, Non-Root User)
# ==============================================================================
FROM node:20-bookworm-slim AS runner

# Install FFmpeg, ffprobe, ca-certificates, and curl for health checks
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    ca-certificates \
    curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Ensure application and data storage directories exist with node user ownership
RUN mkdir -p /app /data/incoming /data/originals /data/hls /data/thumbnails \
    && chown -R node:node /app /data

# Copy production bundle from builder stage
COPY --from=builder --chown=node:node /app/deployed /app

# Switch to non-root user
USER node

# Environment defaults
ENV NODE_ENV=production \
    NODE_OPTIONS="--experimental-websocket" \
    PORT=3000 \
    DATA_DIR=/data

EXPOSE 3000

# Default command for video-api service (overridden in compose for worker)
CMD ["node", "dist/index.js"]
