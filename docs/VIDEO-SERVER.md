# Self-Hosted Video Infrastructure & HLS DRM Delivery Guide

This document provides a comprehensive operational, architectural, and deployment guide for the **Abraino Conscious Self-Hosted Video Service** (`services/video`).

The service eliminates recurring third-party DRM/hosting costs (e.g., Vimeo OTT, Cloudflare Stream, Mux, AWS Elemental MediaConvert) while ensuring end-to-end anti-piracy protection via encrypted HTTP Live Streaming (HLS AES-128) with dynamic in-memory key delivery.

---

## 1. System Architecture

The video service is built as a modular Docker Compose stack orchestrated via Fastify, BullMQ, Redis, FFmpeg, and Tus.

```mermaid
flowchart TD
    subgraph Client["Client Tier (Admin & Future Student Player)"]
        Browser["Admin Studio / Browser Client"]
    end

    subgraph Gateway["Edge Gateway & Ingress"]
        Caddy["Caddy Reverse Proxy (TLS Termination, Rate Limiting, CORS)"]
    end

    subgraph VideoStack["Self-Hosted Docker Stack (services/video)"]
        Tusd["tusd Resumable Upload Server (:1080)"]
        Fastify["Fastify Video API (:8090)"]
        Redis[("Redis 7 (BullMQ Broker & Progress Cache)")]
        Worker["Transcode Worker (Node.js + FFmpeg 6+)"]
        Storage[("Host Mounted Storage (/data)")]
    end

    subgraph SupabaseDB["Supabase Managed Cloud / Local"]
        EdgeFn["Supabase Edge Functions"]
        Postgres[("PostgreSQL Database (RLS Enforced)")]
        VideoKeys[("video_keys Table (Encrypted AES-256-GCM)")]
    end

    %% Upload Flow
    Browser -->|"1. Request Tus Token"| EdgeFn
    EdgeFn -->|"Verify Admin Role"| Postgres
    EdgeFn -.->|"2. Return Signed Tus Upload URL"| Browser
    Browser -->|"3. Resumable Upload Chunks"| Caddy
    Caddy -->|"Proxy /files/*"| Tusd
    Tusd -->|"pre-create hook"| Fastify
    Fastify -->|"Validate token, disk space & magic bytes"| Tusd
    Tusd -->|"Save chunked payload"| Storage
    Tusd -->|"post-finish hook"| Fastify
    Fastify -->|"Atomic move to /originals, insert videos row"| Postgres
    Fastify -->|"Enqueue transcode job"| Redis

    %% Worker Flow
    Worker -->|"Pull transcode job"| Redis
    Worker -->|"Read source file"| Storage
    Worker -->|"Generate 3 WebP candidate frames"| Storage
    Worker -->|"FFmpeg multi-rendition HLS (360p-1080p)"| Storage
    Worker -->|"Generate random 16B AES-128 key"| Worker
    Worker -->|"Encrypt key with VIDEO_MASTER_KEY"| VideoKeys
    Worker -->|"Update video status: ready"| Postgres

    %% Delivery Flow
    Browser -->|"4. Admin Preview Request"| Caddy
    Caddy -->|"Proxy /preview/*"| Fastify
    Fastify -->|"Verify Admin Preview Token"| Fastify
    Fastify -->|"Stream master.m3u8 & .ts segments"| Browser
    Browser -->|"5. Fetch HLS AES-128 Key"| Fastify
    Fastify -->|"Fetch encrypted key from video_keys"| VideoKeys
    Fastify -->|"Decrypt in-memory with VIDEO_MASTER_KEY"| Fastify
    Fastify -->|"Return 16-byte raw key (Cache-Control: no-store)"| Browser
```

---

## 2. Component Directory Structure

```
services/video/
├── Caddyfile                 # Development reverse proxy configuration
├── Caddyfile.prod            # Production TLS reverse proxy configuration with gzip & CORS
├── Dockerfile                # Production multi-stage Docker build (Node 20 + FFmpeg)
├── docker-compose.yml        # Development orchestration
├── docker-compose.prod.yml   # Production hardened stack
├── setup.sh                  # Ubuntu 24.04 LTS automated bare-metal VPS provisioner
├── src/
│   ├── __tests__/            # Unit & Integration test suites
│   ├── config.ts             # Zod environment variable parser & validator
│   ├── crypto.ts             # AES-256-GCM master key encryption & decryption utilities
│   ├── index.ts              # Service entrypoint
│   ├── magic.ts              # File signature / magic-byte MIME validator
│   ├── ops.ts                # Operational routes (health, disk, queue, reprocessing)
│   ├── queue.ts              # BullMQ transcode queue manager & Redis connection
│   ├── server.ts             # Fastify application setup & route registration
│   ├── transcoder.ts         # FFmpeg execution, probe, thumbnail & HLS ladder logic
│   ├── worker-runner.ts      # Dedicated transcode worker process entrypoint
│   └── worker.ts             # BullMQ transcode job processor
├── package.json
└── tsconfig.json
```

---

## 3. Upload & Transcoding Pipeline

### 3.1 Tus Resumable Upload Protocol
The upload server uses the open **tus.io** standard to enable resilient chunked uploads supporting pause, resume, and cellular connection drops:
1. **Upload Initiation**: Admin UI calls the `create-video-upload` Supabase Edge Function with file metadata (`filename`, `fileSize`, `mimeType`, `programId`).
2. **Token Minting**: Edge Function verifies the user's `admin` or `staff` role via Supabase Auth and issues a signed, time-limited JWT upload token containing `user_id`, `program_id`, and `file_size_limit`.
3. **Chunking**: The admin browser communicates directly through `tus-js-client` with chunk sizes of 5 MB, tracking upload speed and progress.

### 3.2 Tus Webhooks (`/hooks`)
`tusd` triggers HTTP hooks handled by `Fastify`:
- **`pre-create` Hook**:
  - Validates the authorization token.
  - Ensures available disk space exceeds twice the declared upload size.
  - Inspects file signature against allowed video types (`video/mp4`, `video/quicktime`, `video/x-matroska`, `video/webm`).
- **`post-finish` Hook**:
  - Validates final file integrity and checks file magic bytes via `readMagicBytes()`.
  - Atomically moves completed upload from `/data/uploads/` to `/data/originals/<videoId>.<ext>`.
  - Inserts a record into the Supabase `videos` table with status `uploaded`.
  - Enqueues a `transcode` job into BullMQ with retry backoff.

### 3.3 Worker Transcoding & Encryption
The background worker executes the following sequential stages:
1. **ffprobe Metadata Extraction**: Extracts container metadata, actual duration, width, height, and audio sample rate.
2. **WebP Candidate Thumbnail Extraction**: Extracts 3 representative candidate frames at 10%, 40%, and 70% timestamps of the video duration. Formatted as lightweight WebP images (800px width). Saved to `/data/hls/<videoId>/thumbs/thumb_{1,2,3}.webp` and recorded in `videos.thumbnail_candidates`.
3. **Adaptive HLS Ladder**:
   - Generates multi-bitrate HLS streams strictly avoiding upscaling (e.g., a 720p source only outputs 360p, 540p, and 720p; a 1080p source outputs 360p, 540p, 720p, and 1080p).
   - Audio is normalized to AAC stereo at 128 kbps (48 kHz).
   - Video segments are cut into 4-second chunks (`.ts`) with keyframe intervals aligned (`-g 96 -keyint_min 96 -sc_threshold 0` for 24fps).
4. **AES-128 HLS Encryption**:
   - Generates a cryptographically secure random 16-byte key: `crypto.randomBytes(16)`.
   - Encrypts the raw key with the server's `VIDEO_MASTER_KEY` (32 bytes) using **AES-256-GCM** with an authentication tag.
   - Saves the encrypted key, IV, and auth tag to the `video_keys` table in PostgreSQL.
   - Generates the `#EXT-X-KEY:METHOD=AES-128,URI="/api/preview/key/<videoId>",IV=0x...` header inside every variant playlist.
   - Deletes the plaintext key from the filesystem immediately.
5. **Real-Time Progress Reporting**:
   - Parses FFmpeg `progress` pipe in real-time, calculating percent completion based on processed frames vs total expected frames.
   - Updates Redis hash `transcode:progress:<videoId>` and writes periodically to `videos.progress_percentage`.

---

## 4. Local Development

### Prerequisites
- Docker & Docker Compose
- Node.js 20+ & pnpm 9+
- Running Supabase local instance (`supabase start`)

### Environment Setup
Create `services/video/.env` matching `.env.example`:

```env
PORT=8090
HOST=0.0.0.0
NODE_ENV=development

# Storage Paths
DATA_DIR=./data
UPLOAD_DIR=./data/uploads
ORIGINALS_DIR=./data/originals
HLS_DIR=./data/hls

# Redis
REDIS_URL=redis://127.0.0.1:6379

# Supabase
SUPABASE_URL=http://127.0.0.1:54321
SUPABASE_SERVICE_ROLE_KEY=eyJh... # Local service role key

# Security (VIDEO_TOKEN_SECRET must be identical on services/video and supabase/functions)
VIDEO_TOKEN_SECRET=your-32-byte-hex-token-signing-secret-here-min-32-chars
VIDEO_MASTER_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
```

> [!IMPORTANT]
> **Secret Reconciliation Note**:
> - `VIDEO_TOKEN_SECRET`: Shared HMAC SHA-256 secret key. Must be **identical** on both `services/video` and `supabase/functions`. It signs and verifies upload and preview access tokens.
> - `VIDEO_MASTER_KEY`: 32-byte AES-256-GCM master key used strictly by `video-api` and `worker` to encrypt and decrypt stored HLS encryption keys in PostgreSQL (`video_keys`). Edge Functions never touch this key.
> - **No Supabase JWT Secret Required**: User authentication occurs exclusively at the Supabase Edge Function boundary (`create-video-upload`, `admin-preview-token`). Once verified, the Edge Function issues a scoped, short-lived token signed with `VIDEO_TOKEN_SECRET`. The video service verifies only this token, so `video-api` never needs or accesses Supabase's JWT secret.

### Stack Management Commands
Root `package.json` convenience commands:
```bash
# Start Docker stack (Redis, Caddy, tusd)
pnpm video:up

# Tail stack logs
pnpm video:logs

# Run full Vitest test suite (unit + integration tests)
pnpm video:test

# Stop Docker stack
pnpm video:down
```

---

## 5. Production VPS Deployment (Ubuntu 24.04 LTS)

### 5.1 Server Sizing & Hardware Recommendations
For a catalog of up to **100 hours** of HD video content and concurrent transcoding:
- **Provider**: Hetzner Cloud (CPX31 or CCX23 dedicated) / DigitalOcean / Contabo
- **CPU**: 4 to 8 vCPU (Dedicated AMD or Intel cores recommended for fast x264/x265 encoding)
- **RAM**: 8 GB to 16 GB DDR4/DDR5
- **Storage**: 250 GB to 500 GB NVMe SSD
- **Network**: 1 Gbps unmetered port

#### Storage Sizing Formula:
- **Source raw upload**: ~1.5 GB per hour (1080p high-bitrate MP4)
- **HLS Rendition Ladder (360p + 540p + 720p + 1080p)**: ~2.5 GB per hour
- **Buffer / Temporary workspace**: 2x file size during transcode
- **Total storage for 12 hours**: `12 * (1.5 + 2.5) = 48 GB` (Comfortably accommodated on a 100 GB volume).

### 5.2 Automated Provisioning (`setup.sh`)
Execute the self-contained provisioning script on a clean Ubuntu 24.04 LTS instance:

```bash
chmod +x services/video/setup.sh
sudo ./services/video/setup.sh
```

The script performs:
1. `apt update && apt upgrade -y`
2. Installs Docker CE, Docker Compose plugin, FFmpeg, fail2ban, UFW, curl, and jq.
3. Configures UFW firewall:
   - Allow Port 22 (SSH)
   - Allow Port 80 (HTTP for Let's Encrypt ACME)
   - Allow Port 443 (HTTPS)
   - **Denies all external traffic to ports 6379 (Redis), 8090 (Fastify), and 1080 (Tusd)**.
4. Prepares dedicated data mount points: `/opt/abraino-video/data/{uploads,originals,hls}` with `chown -R 1000:1000`.
5. Enables Docker service on boot.

### 5.3 Production Deployment Steps
1. Clone repo or copy `services/video` to `/opt/abraino-video`.
2. Populate `/opt/abraino-video/.env` with production secrets (`VIDEO_MASTER_KEY` generated via `openssl rand -hex 32`).
3. Set your production domain in `Caddyfile.prod` (e.g. `video.abrainoconscious.com`).
4. Start the production stack:
   ```bash
   docker compose -f docker-compose.prod.yml up -d --build
   ```
5. Verify health:
   ```bash
   curl -f https://video.abrainoconscious.com/health
   ```

---

## 6. Security & In-Memory Key Delivery

### 6.1 AES-128 Encryption Mechanics
Every transcoded video has its own distinct 128-bit key generated at transcode time. The plaintext key is NEVER stored on disk or exposed via static file directories.

```
+---------------------------------------------------------+
|                  worker (transcoder)                    |
| 1. Generate 16 bytes random key                         |
| 2. Encrypt HLS segments (.ts) with AES-128-CBC          |
| 3. AES-256-GCM Encrypt key using VIDEO_MASTER_KEY       |
| 4. INSERT INTO video_keys (video_id, key_encrypted, iv) |
| 5. Delete raw key from memory & disk                    |
+---------------------------------------------------------+
                           |
                           v
+---------------------------------------------------------+
|                   Fastify Video API                     |
| Request: GET /api/preview/key/:videoId                  |
| Headers: Authorization: Bearer <AdminPreviewToken>      |
|                                                         |
| 1. Validate token signature & expiry (15 min)           |
| 2. Check user role is admin or staff                    |
| 3. SELECT key_encrypted, iv FROM video_keys             |
| 4. In-Memory AES-256-GCM Decrypt with VIDEO_MASTER_KEY  |
| 5. Stream raw 16 bytes with headers:                    |
|    - Content-Type: application/octet-stream             |
|    - Cache-Control: no-store, no-cache, must-revalidate |
|    - Pragma: no-cache                                   |
+---------------------------------------------------------+
```

### 6.2 Key RLS Protection
The `video_keys` PostgreSQL table has `ROW LEVEL SECURITY` enabled with `video_keys_deny_all`:
- **Anonymous access**: Denied.
- **Authenticated users**: Denied.
- **Staff/Admin direct queries**: Denied.
- **Service Role**: Only the backend API using `SUPABASE_SERVICE_ROLE_KEY` can read or write to `video_keys`.

---

## 7. Operations, Monitoring & Backups

### 7.1 Operational Endpoints
| Endpoint | Method | Role | Purpose |
| :--- | :---: | :---: | :--- |
| `/health` | GET | Public | Uptime check, Redis ping, disk status |
| `/ops/disk-usage` | GET | Admin | Used, free, and total GB on storage volume |
| `/ops/queue-status` | GET | Admin | BullMQ waiting, active, completed, failed counts |
| `/ops/reprocess/:videoId` | POST | Admin | Re-runs transcode from original file |
| `/ops/delete-video/:videoId`| DELETE| Admin | Purges original file, HLS segments, and DB row |

### 7.2 Backup & Disaster Recovery
1. **Master Key Backup**: Store `VIDEO_MASTER_KEY` in 1Password / Vault. Without this key, HLS segments cannot be decrypted by any player.
2. **Database Keys Backup**: Included in automated daily Supabase database backups.
3. **Video Asset Synchronization**:
   Install `rclone` or AWS CLI on the VPS to mirror `/data/hls/` and `/data/originals/` nightly to an S3-compatible cold storage (Backblaze B2 / Cloudflare R2 / Hetzner Storage Box):
   ```bash
   # Daily cron at 03:00 AM UTC
   0 3 * * * rclone sync /opt/abraino-video/data/ b2-remote:abraino-video-backup/ --transfers 4
   ```

---

## 8. Student Streaming Architecture (Step 11)

### 8.1 Student Streaming Endpoints
| Endpoint | Method | Role | Purpose |
| :--- | :---: | :---: | :--- |
| `/student/master/:videoId.m3u8` | GET | Student | Serves master playlist with rolling token rewriting |
| `/student/rendition/:videoId/:resolution.m3u8` | GET | Student | Serves variant playlist rewritten with token on segment URIs |
| `/student/segment/:videoId/:segment` | GET | Student | Serves AES-128 encrypted .ts segment with burst protection |
| `/student/key/:videoId` | GET | Student | Delivers raw 16-byte AES-128 decryption key from memory cache |

### 8.2 Security Mechanisms
1. **Role Separation**: Preview tokens (`role: 'preview'`) are rejected on `/student/*`. Student tokens (`role: 'student'`) are rejected on `/preview/*`.
2. **60-Second In-Memory Key Cache**: Key requests check an in-memory cache before hitting the database, maintaining high throughput for video playback.
3. **Burst Scraping Rate Limiting**: Redis tracks segment requests per session (`ratelimit:student:burst:<sessionId>`). If a client downloads > 20 segments in 10 seconds, it is flagged in `piracy_flags` for investigation and throttled.
4. **No-Store Caching**: All playlists and keys are served with `Cache-Control: no-store, no-cache, must-revalidate, private` to prevent intermediary proxy caching of rolling credentials.


