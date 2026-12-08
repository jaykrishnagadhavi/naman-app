import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';
import Fastify, { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fs from 'fs';
import path from 'path';
import { evaluateAntiScraping } from './anti-scraping.js';
import { getConfig, getDataPaths } from './config.js';
import { decryptVideoKey, inspectTokenShape, TokenError, verifyPreviewToken, verifyStudentToken, verifyUploadToken } from './crypto.js';
import { checkFileMagic } from './magic.js';
import { deleteVideoCompletely, getDiskUsage, reprocessVideo } from './ops.js';
import { getRedisConnection, getTranscodeQueue } from './queue.js';

const SAFE_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveContainedPath(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Path resolves outside allowed storage root');
  }
  return resolvedTarget;
}

function timingSafeTokenMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function createServer(): FastifyInstance {
  const config = getConfig();
  const paths = getDataPaths(config.DATA_DIR);

  // Ensure directories exist
  fs.mkdirSync(paths.incoming, { recursive: true });
  fs.mkdirSync(paths.originals, { recursive: true });
  fs.mkdirSync(paths.hls, { recursive: true });

  const app = Fastify({
    logger: false,
    routerOptions: { maxParamLength: 2048 },
    bodyLimit: 10 * 1024 * 1024, // 10MB JSON body limit for hooks
  });

  const cleanRootDomain = config.ROOT_DOMAIN
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .split(':')[0];

  function isOriginOrRefererAllowed(rawValue: string | undefined): boolean {
    if (!rawValue) return true;
    try {
      const parsed = new URL(rawValue);
      const originStr = `${parsed.protocol}//${parsed.host}`.toLowerCase();
      const hostname = parsed.hostname.toLowerCase();

      if (parsed.protocol === 'https:' && [`app.${cleanRootDomain}`, `admin.${cleanRootDomain}`].includes(hostname)) return true;

      return config.ALLOWED_ORIGINS.some((allowed) => {
        try {
          const allowedUrl = new URL(allowed);
          return `${allowedUrl.protocol}//${allowedUrl.host}`.toLowerCase() === originStr;
        } catch {
          return allowed.toLowerCase() === originStr;
        }
      });
    } catch {
      return false;
    }
  }

  function sendSegment(req: FastifyRequest, reply: FastifyReply, file: string) {
    const size = fs.statSync(file).size;
    reply.type('video/mp2t').header('Accept-Ranges', 'bytes').header('Cache-Control', 'private, max-age=300');
    const range = req.headers.range;
    if (!range) return reply.header('Content-Length', size).send(fs.createReadStream(file));
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    const start = match?.[1] ? Number(match[1]) : Math.max(0, size - Number(match?.[2]));
    const end = match?.[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
    if (!match || (!match[1] && !match[2]) || !Number.isSafeInteger(start) || start > end || start >= size) {
      return reply.code(416).header('Content-Range', `bytes */${size}`).send();
    }
    return reply.code(206).header('Content-Range', `bytes ${start}-${end}/${size}`)
      .header('Content-Length', end - start + 1).send(fs.createReadStream(file, { start, end }));
  }

  // 1. CORS Setup (strict allow-list built from configured domains + localhost)
  app.register(cors, {
    origin: (origin, cb) => {
      // Allow requests with no origin (e.g. curl, unit tests, server-to-server)
      if (!origin) return cb(null, true);
      if (isOriginOrRefererAllowed(origin)) {
        return cb(null, true);
      }
      const err: any = new Error('CORS origin not allowed');
      err.statusCode = 403;
      return cb(err, false);
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'HEAD'],
    allowedHeaders: [
      'Range',
      'Content-Type',
      'Authorization',
      'Upload-Token',
      'Upload-Length',
      'Upload-Offset',
      'Tus-Resumable',
      'Upload-Metadata',
      'X-HTTP-Method-Override',
    ],
    exposedHeaders: [
      'Accept-Ranges', 'Content-Range', 'Content-Length',
      'Upload-Offset',
      'Location',
      'Upload-Length',
      'Tus-Version',
      'Tus-Resumable',
      'Tus-Max-Size',
      'Tus-Extension',
      'Upload-Metadata',
    ],
    credentials: true,
  });

  // 2. Rate Limiting
  app.register(rateLimit, {
    max: 500,
    timeWindow: '1 minute',
  });

  // Supabase service client
  const supabase = createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Helper: Extract Bearer token from header
  function extractBearerToken(req: FastifyRequest): string | null {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return null;
    }
    return authHeader.substring(7).trim();
  }

  // ---------------------------------------------------------------------------
  // Health Endpoint
  // ---------------------------------------------------------------------------
  app.get('/health', async (_req, reply) => {
    let redisConnected = false;
    try {
      const redis = getRedisConnection();
      const pingPromise = redis.ping();
      const timeoutPromise = new Promise<'TIMEOUT'>((resolve) =>
        setTimeout(() => resolve('TIMEOUT'), 500)
      );
      const res = await Promise.race([pingPromise, timeoutPromise]);
      redisConnected = res === 'PONG';
    } catch {
      redisConnected = false;
    }

    try {
      const disk = await getDiskUsage();

      return reply.send({
        status: 'ok',
        service: 'abrainoconscious-video-service',
        time: new Date().toISOString(),
        redis: redisConnected ? 'connected' : 'offline',
        disk: {
          used_percent: disk.usedPercent,
          alert: disk.alert,
        },
      });
    } catch (err: unknown) {
      console.error('[Video-API] Health check failed:', err instanceof Error ? err.message : err);
      return reply.status(503).send({
        status: 'degraded',
        error: 'Video service storage check failed',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // TUSD Hooks
  // ---------------------------------------------------------------------------
  // TUSD Hooks & Token Extraction
  // ---------------------------------------------------------------------------

  function extractHeaderValue(headers: Record<string, any> | undefined, name: string): string | null {
    if (!headers) return null;
    const target = name.toLowerCase();
    for (const [key, val] of Object.entries(headers)) {
      if (key.toLowerCase() === target) {
        if (Array.isArray(val)) {
          return val[0] != null ? String(val[0]) : null;
        }
        return val != null ? String(val) : null;
      }
    }
    return null;
  }

  function extractUploadToken(req: FastifyRequest, body: any): string | null {
    const reqHeaders = (req.headers || {}) as Record<string, any>;
    const forwardedHeaders = (body?.Event?.HTTPRequest?.Header || body?.HTTPRequest?.Header || {}) as Record<string, any>;
    const metadata = (body?.Event?.Upload?.MetaData || body?.Upload?.MetaData || {}) as Record<string, any>;

    // Priority 1: Upload-Token header (forwarded from tusd or direct)
    const uploadTokenHeader =
      extractHeaderValue(forwardedHeaders, 'Upload-Token') ||
      extractHeaderValue(reqHeaders, 'Upload-Token');

    if (uploadTokenHeader) {
      return uploadTokenHeader;
    }

    // Priority 2: Authorization header (Bearer ...)
    const authHeader =
      extractHeaderValue(forwardedHeaders, 'Authorization') ||
      extractHeaderValue(reqHeaders, 'Authorization');

    if (authHeader) {
      return authHeader;
    }

    // Priority 3: MetaData in Tus upload
    const metaToken = metadata['upload_token'] || metadata['token'];
    if (metaToken && typeof metaToken === 'string') {
      return metaToken;
    }

    return null;
  }

  interface PreCreateResponse {
    StatusCode: number;
    Headers?: Record<string, string>;
    Body?: string;
  }

  async function evaluatePreCreate(req: FastifyRequest, body: any): Promise<PreCreateResponse> {
    const rawToken = extractUploadToken(req, body);
    const shape = inspectTokenShape(rawToken);
    console.log('[Video-API] Token shape inspection:', {
      partsCount: shape.partsCount,
      length: shape.length,
      hasBearerPrefix: shape.hasBearerPrefix,
      isEmpty: shape.isEmpty,
      isLiteralUndefinedOrNull: shape.isLiteralUndefinedOrNull,
    });

    if (!rawToken || shape.isEmpty || shape.isLiteralUndefinedOrNull) {
      return {
        StatusCode: 403,
        Headers: { 'Content-Type': 'application/json' },
        Body: JSON.stringify({
          code: 'token_missing',
          error: 'Upload authorization token is missing',
        }),
      };
    }

    try {
      // Verify HMAC token (handles sanitizeToken: strips Bearer, trims, splits comma duplication)
      const payload = verifyUploadToken(rawToken, config.VIDEO_TOKEN_SECRET);

      // Check size limit against both server max and signed token allowance
      const headers = body?.Event?.HTTPRequest?.Header || body?.HTTPRequest?.Header || req.headers || {};
      const upload = body?.Event?.Upload || body?.Upload || {};
      const uploadSize = parseInt(upload.Size || extractHeaderValue(headers, 'Upload-Length') || '0', 10);
      if (!Number.isFinite(uploadSize) || uploadSize <= 0 || uploadSize > config.MAX_UPLOAD_BYTES) {
        return {
          StatusCode: 400,
          Headers: { 'Content-Type': 'application/json' },
          Body: JSON.stringify({
            code: 'file_too_large',
            error: `File size exceeds allowed maximum limit of ${Math.round(config.MAX_UPLOAD_BYTES / (1024 * 1024 * 1024))} GB`,
          }),
        };
      }
      if (uploadSize > payload.allowed_size) {
        return {
          StatusCode: 403,
          Headers: { 'Content-Type': 'application/json' },
          Body: JSON.stringify({
            code: 'size_exceeded',
            error: 'Upload size exceeds signed upload token allowance',
          }),
        };
      }

      // Verify video record exists and is in uploading status
      const { data: video, error } = await supabase
        .from('videos')
        .select('id, status')
        .eq('id', payload.video_id)
        .single();

      if (error || !video) {
        return {
          StatusCode: 404,
          Headers: { 'Content-Type': 'application/json' },
          Body: JSON.stringify({
            code: 'video_not_found',
            error: 'Video record not found',
          }),
        };
      }

      if (video.status !== 'uploading') {
        return {
          StatusCode: 409,
          Headers: { 'Content-Type': 'application/json' },
          Body: JSON.stringify({
            code: 'video_not_uploading',
            error: 'Video record is no longer accepting uploads',
          }),
        };
      }

      return {
        StatusCode: 200,
      };
    } catch (err: any) {
      const code = err instanceof TokenError ? err.code : 'token_malformed';
      const statusCode = err instanceof TokenError ? err.statusCode : 403;
      return {
        StatusCode: statusCode,
        Headers: { 'Content-Type': 'application/json' },
        Body: JSON.stringify({
          code,
          error: err.message || 'Token verification failed',
        }),
      };
    }
  }

  /**
   * Tusd v2 HTTP hook endpoint:
   * tusd sends hook events to POST /hooks/tus with a "Type" field.
   * For pre-create, tusd requires HTTP 200 response with an HttpResponse object to inspect.
   */
  app.post('/hooks/tus', async (req: FastifyRequest, reply: FastifyReply) => {
    const body = req.body as any;
    const hookType = body?.Type || body?.type;
    console.log('[Video-API] TUSD Hook received:', hookType, 'Body keys:', Object.keys(body || {}));

    if (hookType === 'pre-create') {
      const result = await evaluatePreCreate(req, body);
      return reply.status(200).send({ HttpResponse: result });
    } else if (hookType === 'post-finish') {
      return handlePostFinish(req, reply, body);
    } else {
      // Acknowledge other hook types (post-create, post-receive, etc.) with 200
      return reply.status(200).send({});
    }
  });

  // Direct sub-routes for unit and integration testing
  app.post('/hooks/tus/pre-create', async (req: FastifyRequest, reply: FastifyReply) => {
    const result = await evaluatePreCreate(req, req.body as any);
    const parsedBody = result.Body ? JSON.parse(result.Body) : {};
    return reply.status(result.StatusCode).send({ HttpResponse: result, ...parsedBody });
  });

  app.post('/hooks/tus/post-finish', async (req: FastifyRequest, reply: FastifyReply) => {
    return handlePostFinish(req, reply, req.body as any);
  });

  /**
   * Post-finish hook: moves upload to originals, checks magic bytes, queues transcode.
   */
  async function handlePostFinish(_req: FastifyRequest, reply: FastifyReply, body: any) {
    try {
      const upload = body?.Event?.Upload || body?.Upload || {};
      const uploadId = String(upload.ID || upload.Id || upload.id || body?.Event?.ID || body?.ID || '');
      const metadata = upload.MetaData || upload.Metadata || upload.metadata || {};
      const rawToken = extractUploadToken(_req, body);
      const rawFilename = typeof metadata['filename'] === 'string' ? metadata['filename'] : 'upload.mp4';
      const filename = path.basename(rawFilename) || 'upload.mp4';

      if (!rawToken) {
        return reply.status(403).send({ error: 'Upload authorization token is required' });
      }

      let videoId: string;
      try {
        const payload = verifyUploadToken(rawToken, config.VIDEO_TOKEN_SECRET);
        videoId = payload.video_id;
      } catch (tokenErr) {
        console.warn('[Video-API] Token verification failed in post-finish hook:', tokenErr);
        return reply.status(403).send({ error: 'Invalid or expired upload authorization token' });
      }

      if (!SAFE_VIDEO_ID_RE.test(videoId)) {
        return reply.status(400).send({ error: 'Invalid video_id in signed token' });
      }

      // Locate uploaded file strictly confined to paths.incoming
      const rawStoragePath = upload.Storage?.Path || body?.Upload?.Storage?.Path;
      const incomingBase = path.resolve(paths.incoming);
      const candidatePath = rawStoragePath
        ? path.resolve(String(rawStoragePath))
        : resolveContainedPath(incomingBase, path.basename(uploadId));
      if (candidatePath !== incomingBase && !candidatePath.startsWith(incomingBase + path.sep)) {
        console.error('[Video-API] Rejected post-finish path outside incoming directory');
        return reply.status(400).send({ error: 'Invalid incoming storage path' });
      }

      const storagePath = candidatePath;
      console.log(`[Video-API] Post-finish: uploadId=${uploadId}, videoId=${videoId}`);
      if (!fs.existsSync(storagePath)) {
        console.error(`[Video-API] Uploaded file not found on disk: ${storagePath}`);
        return reply.status(404).send({ error: 'Uploaded file not found on disk' });
      }

      // Move file to originals folder
      const rawExt = path.extname(filename);
      const ext = /^\.[a-zA-Z0-9]{1,8}$/.test(rawExt) ? rawExt : '.mp4';
      const destinationOriginal = resolveContainedPath(paths.originals, `${videoId}${ext}`);
      fs.copyFileSync(storagePath, destinationOriginal);

      // Clean up incoming temp file
      try {
        fs.unlinkSync(storagePath);
        const infoFile = `${storagePath}.info`;
        if (fs.existsSync(infoFile)) fs.unlinkSync(infoFile);
      } catch {}

      // Validate magic bytes
      const magic = await checkFileMagic(destinationOriginal);
      if (!magic.valid) {
        // Delete invalid file
        if (fs.existsSync(destinationOriginal)) fs.unlinkSync(destinationOriginal);

        await supabase
          .from('videos')
          .update({
            status: 'failed',
            error: magic.error || 'Invalid video container format',
          })
          .eq('id', videoId);

        return reply.status(200).send({ error: magic.error });
      }

      // Update DB to queued
      const fileSize = fs.statSync(destinationOriginal).size;
      await supabase
        .from('videos')
        .update({
          status: 'queued',
          size_bytes: fileSize,
          progress: 0,
          error: null,
        })
        .eq('id', videoId);

      // Enqueue job in BullMQ
      const queue = getTranscodeQueue();
      await queue.add('transcode', {
        videoId,
        originalPath: destinationOriginal,
        filename,
      });

      console.log(`[Video-API] Enqueued transcoding job for video ${videoId}`);
      return reply.status(200).send({ success: true, videoId, status: 'queued' });
    } catch (err: unknown) {
      console.error('[Video-API] Error in post-finish hook:', err instanceof Error ? err.message : err);
      return reply.status(500).send({ error: 'Failed to finalize uploaded video' });
    }
  }

  // ---------------------------------------------------------------------------
  // Admin-Only Preview Serving Endpoints
  // ---------------------------------------------------------------------------

  /**
   * Serves master HLS playlist for admin preview.
   *
   * Rewrites the playlist on-the-fly so that:
   *  - Rendition playlist refs (stream_*.m3u8) become absolute URLs pointing to
   *    /preview/rendition/<videoId>/<res>.m3u8?token=<tok> on the video service.
   *  - EXT-X-KEY URI is rewritten to an absolute URL on the video service so that
   *    HLS.js does not misroute the key fetch to the admin/student app origin.
   *
   * Token in query string makes this Safari-native-HLS compatible too.
   */
  app.get('/preview/master/:videoId.m3u8', async (req: FastifyRequest, reply: FastifyReply) => {
    const { videoId } = req.params as { videoId: string };
    const token = extractBearerToken(req) || (req.query as Record<string, string>).token;

    if (!token) {
      return reply.status(401).send({ error: 'Authorization preview token required' });
    }

    try {
      const payload = verifyPreviewToken(token, config.VIDEO_TOKEN_SECRET);
      if (!SAFE_VIDEO_ID_RE.test(videoId) || payload.video_id !== videoId) {
        return reply.status(403).send({ error: 'Token not valid for this video' });
      }

      const playlistPath = resolveContainedPath(paths.hls, videoId, 'master.m3u8');
      if (!fs.existsSync(playlistPath)) {
        return reply.status(404).send({ error: 'Video playlist not found or transcoding pending' });
      }

      const rawContent = fs.readFileSync(playlistPath, 'utf8');
      const base = config.VIDEO_PUBLIC_URL;
      const enc = encodeURIComponent(token);

      // Rewrite rendition playlist refs (relative stream_*.m3u8 → absolute preview URLs)
      let content = rawContent.replace(
        /^(stream_([a-zA-Z0-9]+)\.m3u8)/gm,
        `${base}/preview/rendition/${videoId}/$2.m3u8?token=${enc}`
      );

      // Rewrite EXT-X-KEY URI to absolute video-service URL with token
      content = content.replace(
        /URI="([^"]+)"/g,
        (_match: string, uri: string) => {
          const absUri = uri.startsWith('http') ? uri : `${base}${uri}`;
          const sep = absUri.includes('?') ? '&' : '?';
          return `URI="${absUri}${sep}token=${enc}"`;
        }
      );

      return reply
        .header('Content-Type', 'application/vnd.apple.mpegurl')
        .header('Cache-Control', 'no-store, no-cache, must-revalidate, private')
        .header('Pragma', 'no-cache')
        .send(content);
    } catch (err: any) {
      return reply.status(403).send({ error: err.message });
    }
  });

  /**
   * Serves rendition playlist (e.g. stream_720p.m3u8) for admin preview.
   *
   * Rewrites on-the-fly:
   *  - EXT-X-KEY URI → absolute URL with token on the video service
   *  - Segment filenames (*.ts) → absolute URLs with token on the video service
   */
  app.get('/preview/rendition/:videoId/:resolution.m3u8', async (req: FastifyRequest, reply: FastifyReply) => {
    const { videoId, resolution } = req.params as { videoId: string; resolution: string };
    const token = extractBearerToken(req) || (req.query as Record<string, string>).token;

    if (!token) {
      return reply.status(401).send({ error: 'Authorization preview token required' });
    }

    try {
      const payload = verifyPreviewToken(token, config.VIDEO_TOKEN_SECRET);
      if (!SAFE_VIDEO_ID_RE.test(videoId) || payload.video_id !== videoId) {
        return reply.status(403).send({ error: 'Token not valid for this video' });
      }

      // Validate resolution parameter (prevent path traversal)
      if (!['360p', '480p', '720p', '1080p'].includes(resolution)) {
        return reply.status(400).send({ error: 'Invalid resolution parameter' });
      }

      const playlistPath = resolveContainedPath(paths.hls, videoId, `stream_${resolution}.m3u8`);
      if (!fs.existsSync(playlistPath)) {
        return reply.status(404).send({ error: 'Rendition playlist not found' });
      }

      const rawContent = fs.readFileSync(playlistPath, 'utf8');
      const base = config.VIDEO_PUBLIC_URL;
      const enc = encodeURIComponent(token);

      // Rewrite EXT-X-KEY URI to absolute video-service URL with token
      let content = rawContent.replace(
        /URI="([^"]+)"/g,
        (_match: string, uri: string) => {
          const absUri = uri.startsWith('http') ? uri : `${base}${uri}`;
          const sep = absUri.includes('?') ? '&' : '?';
          return `URI="${absUri}${sep}token=${enc}"`;
        }
      );

      // Rewrite segment references (*.ts lines) to absolute URLs with token
      content = content.replace(
        /^([a-zA-Z0-9_-]+\.ts)$/gm,
        `${base}/preview/segment/${videoId}/$1?token=${enc}`
      );

      return reply
        .header('Content-Type', 'application/vnd.apple.mpegurl')
        .header('Cache-Control', 'no-store, no-cache, must-revalidate, private')
        .send(content);
    } catch (err: any) {
      return reply.status(403).send({ error: err.message });
    }
  });

  /**
   * Serves an individual encrypted segment (.ts)
   * Accepts token via Authorization header OR ?token= query param (since segments are
   * requested by the HLS decoder directly using the absolute URL we embed in the playlist).
   */
  app.get('/preview/segment/:videoId/:segment', async (req: FastifyRequest, reply: FastifyReply) => {
    const { videoId, segment } = req.params as { videoId: string; segment: string };
    const token = extractBearerToken(req) || (req.query as Record<string, string>).token;

    if (!token) {
      return reply.status(401).send({ error: 'Authorization preview token required' });
    }

    try {
      const payload = verifyPreviewToken(token, config.VIDEO_TOKEN_SECRET);
      if (!SAFE_VIDEO_ID_RE.test(videoId) || payload.video_id !== videoId) {
        return reply.status(403).send({ error: 'Token not valid for this video' });
      }

      // Security: Strict regex against path traversal
      if (!/^[a-zA-Z0-9_-]+\.ts$/.test(segment)) {
        return reply.status(400).send({ error: 'Invalid segment filename' });
      }

      const segmentPath = resolveContainedPath(paths.hls, videoId, segment);
      if (!fs.existsSync(segmentPath)) {
        return reply.status(404).send({ error: 'Segment not found' });
      }

      return sendSegment(req, reply, segmentPath);
    } catch (err: any) {
      return reply.status(403).send({ error: err.message });
    }
  });

  /**
   * Serves raw AES-128 key in memory (decrypted with VIDEO_MASTER_KEY).
   * Accepts token via Authorization header OR ?token= query param (since the key URI
   * is fetched by the browser/HLS decoder via the absolute URL embedded in the playlist).
   */
  app.get('/preview/key/:videoId', async (req: FastifyRequest, reply: FastifyReply) => {
    const { videoId } = req.params as { videoId: string };
    const token = extractBearerToken(req) || (req.query as Record<string, string>).token;

    if (!token) {
      return reply.status(401).send({ error: 'Authorization preview token required' });
    }

    try {
      const payload = verifyPreviewToken(token, config.VIDEO_TOKEN_SECRET);
      if (payload.video_id !== videoId) {
        return reply.status(403).send({ error: 'Token not valid for this video' });
      }

      // Fetch encrypted key from video_keys table
      const { data: keyRow, error } = await supabase
        .from('video_keys')
        .select('key_encrypted, encrypted_key, iv')
        .eq('video_id', videoId)
        .single();

      const encKey = (keyRow as any)?.encrypted_key || (keyRow as any)?.key_encrypted;
      if (error || !keyRow || !encKey || !keyRow.iv) {
        return reply.status(404).send({ error: 'Key not found' });
      }

      // Decrypt key in memory
      const plaintextKey = decryptVideoKey(encKey, keyRow.iv, config.VIDEO_MASTER_KEY);

      return reply
        .header('Content-Type', 'application/octet-stream')
        .header('Cache-Control', 'no-store, no-cache, must-revalidate, private')
        .header('Pragma', 'no-cache')
        .send(plaintextKey);
    } catch (err: any) {
      return reply.status(403).send({ error: err.message });
    }
  });

  // ---------------------------------------------------------------------------
  // Student Protected Playback Endpoints (Step 11)
  // ---------------------------------------------------------------------------

  const keyCache = new Map<string, { key: Buffer; expiresAt: number }>();
  function getCachedKey(videoId: string): Buffer | null {
    const cached = keyCache.get(videoId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.key;
    }
    if (cached) {
      keyCache.delete(videoId);
    }
    return null;
  }
  function setCachedKey(videoId: string, key: Buffer, ttlMs = 60_000) {
    keyCache.set(videoId, { key, expiresAt: Date.now() + ttlMs });
  }

  function extractToken(req: FastifyRequest): string | null {
    const authHeader = req.headers.authorization;
    if (authHeader && /^bearer\s+/i.test(authHeader)) {
      return authHeader.replace(/^bearer\s+/i, '').trim();
    }
    const ticket = (req.params as { ticket?: string }).ticket;
    if (ticket) return ticket;
    const query = (req.query as Record<string, string> | undefined) || {};
    if (query.token) {
      return query.token.trim();
    }
    return null;
  }

  const studentRateBuckets = new Map<string, number[]>();
  function checkStudentRateLimit(req: FastifyRequest, reply: FastifyReply, token: string): boolean {
    const nowMs = Date.now();
    const cutoff = nowMs - 60_000;
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);
    const ipHash = crypto.createHash('sha256').update(`${config.VIDEO_TOKEN_SECRET}:${req.ip || 'unknown'}`).digest('hex').slice(0, 16);

    const checkBucket = (key: string, max: number): boolean => {
      const entries = (studentRateBuckets.get(key) || []).filter((ts) => ts > cutoff);
      if (entries.length >= max) {
        studentRateBuckets.set(key, entries);
        return false;
      }
      entries.push(nowMs);
      studentRateBuckets.set(key, entries);
      return true;
    };

    if (!checkBucket(`t:${tokenHash}`, 240) || !checkBucket(`i:${ipHash}`, 300)) {
      reply.status(429).send({ error: 'Rate limit exceeded' });
      return false;
    }
    return true;
  }

  function verifyStudentOriginHeaders(req: FastifyRequest, reply: FastifyReply): boolean {
    const originHeader = req.headers.origin;
    const refererHeader = req.headers.referer;
    if (originHeader && !isOriginOrRefererAllowed(originHeader)) {
      reply.status(403).send({ error: 'Origin not allowed' });
      return false;
    }
    if (refererHeader && !isOriginOrRefererAllowed(refererHeader)) {
      reply.status(403).send({ error: 'Referer not allowed' });
      return false;
    }
    return true;
  }

  /**
   * Serves master HLS playlist for students (requires student token)
   */
  const segmentDurations = new Map<string, number>();
  const studentRoutes = async (student: FastifyInstance) => {
    student.get('/master/:videoId.m3u8', async (req: FastifyRequest, reply: FastifyReply) => {
      if (!verifyStudentOriginHeaders(req, reply)) return;
      const { videoId } = req.params as { videoId: string };
      const token = extractToken(req);

      if (!token) {
        return reply.status(401).send({ error: 'Authorization student token required' });
      }
      if (!checkStudentRateLimit(req, reply, token)) return;

      try {
        const payload = verifyStudentToken(token, config.VIDEO_TOKEN_SECRET);
        if (!SAFE_VIDEO_ID_RE.test(videoId) || payload.video_id !== videoId) {
          return reply.status(403).send({ error: 'Token not valid for this video' });
        }

        const playlistPath = resolveContainedPath(paths.hls, videoId, 'master.m3u8');
        if (!fs.existsSync(playlistPath)) {
          return reply.status(404).send({ error: 'Video playlist not found or transcoding pending' });
        }

        const rawContent = fs.readFileSync(playlistPath, 'utf8');
        segmentDurations.set(videoId, rawContent.includes('#EXT-X-INDEPENDENT-SEGMENTS') ? 4 : 6);
        const ticket = (req.params as { ticket?: string }).ticket;
        const base = config.VIDEO_PUBLIC_URL.replace(/\/+$/, '') + '/student' + (ticket ? `/signed/${encodeURIComponent(ticket)}` : '');
        const tokenQuery = (req.query as Record<string, string> | undefined)?.token;
        const tokenSuffix = tokenQuery ? `?token=${encodeURIComponent(tokenQuery)}` : '';

        // Always rewrite rendition playlist refs to /student/rendition/:videoId/:res.m3u8
        let content = rawContent.replace(
          /^(stream_([a-zA-Z0-9]+)\.m3u8)/gm,
          `${base}/rendition/${videoId}/$2.m3u8${tokenSuffix}`
        );

        // Rewrite any EXT-X-KEY URIs if present in master playlist
        content = content.replace(
          /URI="([^"]+)"/g,
          `URI="${base}/key/${videoId}${tokenSuffix}"`
        );

        return reply
          .header('Content-Type', 'application/vnd.apple.mpegurl')
          .header('Cache-Control', 'no-store, no-cache, must-revalidate, private')
          .header('Pragma', 'no-cache')
          .send(content);
      } catch (err: any) {
        return reply.status(403).send({ error: err.message });
      }
    });

    /**
     * Serves rendition playlist for students (e.g. stream_720p.m3u8)
     */
    student.get('/rendition/:videoId/:resolution.m3u8', async (req: FastifyRequest, reply: FastifyReply) => {
      if (!verifyStudentOriginHeaders(req, reply)) return;
      const { videoId, resolution } = req.params as { videoId: string; resolution: string };
      const token = extractToken(req);

      if (!token) {
        return reply.status(401).send({ error: 'Authorization student token required' });
      }
      if (!checkStudentRateLimit(req, reply, token)) return;

      try {
        const payload = verifyStudentToken(token, config.VIDEO_TOKEN_SECRET);
        if (!SAFE_VIDEO_ID_RE.test(videoId) || payload.video_id !== videoId) {
          return reply.status(403).send({ error: 'Token not valid for this video' });
        }

        if (!['360p', '480p', '720p', '1080p'].includes(resolution)) {
          return reply.status(400).send({ error: 'Invalid resolution parameter' });
        }

        const playlistPath = resolveContainedPath(paths.hls, videoId, `stream_${resolution}.m3u8`);
        if (!fs.existsSync(playlistPath)) {
          return reply.status(404).send({ error: 'Rendition playlist not found' });
        }

        const rawContent = fs.readFileSync(playlistPath, 'utf8');
        const ticket = (req.params as { ticket?: string }).ticket;
        const base = config.VIDEO_PUBLIC_URL.replace(/\/+$/, '') + '/student' + (ticket ? `/signed/${encodeURIComponent(ticket)}` : '');
        const tokenQuery = (req.query as Record<string, string> | undefined)?.token;
        const tokenSuffix = tokenQuery ? `?token=${encodeURIComponent(tokenQuery)}` : '';

        // Always rewrite EXT-X-KEY URI to /student/key/:videoId
        let content = rawContent.replace(
          /URI="([^"]+)"/g,
          `URI="${base}/key/${videoId}${tokenSuffix}"`
        );

        // Always rewrite segment lines to /student/segment/:videoId/:segment
        content = content.replace(
          /^([a-zA-Z0-9_-]+\.ts)$/gm,
          `${base}/segment/${videoId}/$1${tokenSuffix}`
        );

        return reply
          .header('Content-Type', 'application/vnd.apple.mpegurl')
          .header('Cache-Control', 'no-store, no-cache, must-revalidate, private')
          .send(content);
      } catch (err: any) {
        return reply.status(403).send({ error: err.message });
      }
    });

    /**
     * Serves an individual encrypted segment (.ts) for students
     */
    student.get('/segment/:videoId/:segment', async (req: FastifyRequest, reply: FastifyReply) => {
      if (!verifyStudentOriginHeaders(req, reply)) return;
      const { videoId, segment } = req.params as { videoId: string; segment: string };
      const token = extractToken(req);

      if (!token) {
        return reply.status(401).send({ error: 'Authorization student token required' });
      }
      if (!checkStudentRateLimit(req, reply, token)) return;

      try {
        const payload = verifyStudentToken(token, config.VIDEO_TOKEN_SECRET);
        if (payload.video_id !== videoId) {
          return reply.status(403).send({ error: 'Token not valid for this video' });
        }

        if (!/^[a-zA-Z0-9_-]+\.ts$/.test(segment)) {
          return reply.status(400).send({ error: 'Invalid segment filename' });
        }

        const scrapeResult = await evaluateAntiScraping({
          sessionId: payload.session_id || payload.token_session_id,
          userId: payload.user_id,
          videoId,
          segment,
          segmentDurationSeconds: segmentDurations.get(videoId),
          redis: getRedisConnection(),
          supabase,
        });

        if (!scrapeResult.allowed) {
          return reply.status(scrapeResult.statusCode || 429).send({
            error: scrapeResult.reason || 'Rate limit exceeded: excessive segment requests detected',
            rule: scrapeResult.rule,
          });
        }

        const segmentPath = resolveContainedPath(paths.hls, videoId, segment);
        if (!fs.existsSync(segmentPath)) {
          return reply.status(404).send({ error: 'Segment not found' });
        }

        return sendSegment(req, reply, segmentPath);
      } catch (err: any) {
        return reply.status(403).send({ error: err.message });
      }
    });

    /**
     * Serves WebVTT subtitle tracks for students (if stored on video service)
     */
    student.get('/subtitles/:videoId/:filename', async (req: FastifyRequest, reply: FastifyReply) => {
      if (!verifyStudentOriginHeaders(req, reply)) return;
      const { videoId, filename } = req.params as { videoId: string; filename: string };
      const token = extractToken(req);

      if (!token) {
        return reply.status(401).send({ error: 'Authorization student token required' });
      }
      if (!checkStudentRateLimit(req, reply, token)) return;

      try {
        const payload = verifyStudentToken(token, config.VIDEO_TOKEN_SECRET);
        if (!SAFE_VIDEO_ID_RE.test(videoId) || payload.video_id !== videoId) {
          return reply.status(403).send({ error: 'Token not valid for this video' });
        }

        if (!/^[a-zA-Z0-9_-]+\.vtt$/.test(filename)) {
          return reply.status(400).send({ error: 'Invalid subtitle filename' });
        }

        const subPath = resolveContainedPath(paths.hls, videoId, filename);
        if (!fs.existsSync(subPath)) {
          return reply.status(404).send({ error: 'Subtitle track not found' });
        }

        const vtt = fs.readFileSync(subPath, 'utf8');
        return reply
          .header('Content-Type', 'text/vtt; charset=utf-8')
          .header('Cache-Control', 'private, max-age=300')
          .send(vtt);
      } catch (err: any) {
        return reply.status(403).send({ error: err.message });
      }
    });

    /**
     * Serves raw AES-128 key in memory for students (decrypted with VIDEO_MASTER_KEY, short cached)
     */
    student.get('/key/:videoId', async (req: FastifyRequest, reply: FastifyReply) => {
      if (!verifyStudentOriginHeaders(req, reply)) return;
      const { videoId } = req.params as { videoId: string };
      const token = extractToken(req);

      if (!token) {
        return reply.status(401).send({ error: 'Authorization student token required' });
      }
      if (!checkStudentRateLimit(req, reply, token)) return;

      try {
        const payload = verifyStudentToken(token, config.VIDEO_TOKEN_SECRET);
        if (payload.video_id !== videoId) {
          return reply.status(403).send({ error: 'Token not valid for this video' });
        }

        let plaintextKey = getCachedKey(videoId);
        if (!plaintextKey) {
          const { data: keyRow, error } = await supabase
            .from('video_keys')
            .select('key_encrypted, encrypted_key, iv')
            .eq('video_id', videoId)
            .single();

          const encKey = (keyRow as any)?.encrypted_key || (keyRow as any)?.key_encrypted;
          if (error || !keyRow || !encKey || !keyRow.iv) {
            return reply.status(404).send({ error: 'Key not found' });
          }

          plaintextKey = decryptVideoKey(encKey, keyRow.iv, config.VIDEO_MASTER_KEY);
          setCachedKey(videoId, plaintextKey);
        }

        return reply
          .header('Content-Type', 'application/octet-stream')
          .header('Cache-Control', 'no-store, no-cache, must-revalidate, private')
          .header('Pragma', 'no-cache')
          .send(plaintextKey);
      } catch (err: any) {
        return reply.status(403).send({ error: err.message });
      }
    });

    // ---------------------------------------------------------------------------
  };
  app.register(studentRoutes, { prefix: '/student' });
  app.register(studentRoutes, { prefix: '/student/signed/:ticket' });

  // Ops Endpoints (Protected by SERVICE_ROLE_TOKEN or Admin/Staff Session JWT)
  // ---------------------------------------------------------------------------

  async function requireOpsAuth(req: FastifyRequest, reply: FastifyReply): Promise<boolean> {
    const token = extractBearerToken(req);
    if (!token) {
      reply.status(401).send({ error: 'Unauthorized: missing authorization token' });
      return false;
    }

    // 1. Constant-time match with configured SERVICE_ROLE_TOKEN (for server-to-server calls)
    if (
      config.SERVICE_ROLE_TOKEN &&
      config.SERVICE_ROLE_TOKEN.length >= 16 &&
      timingSafeTokenMatch(token, config.SERVICE_ROLE_TOKEN)
    ) {
      return true;
    }

    // 2. Validate Supabase Auth session JWT for non-blocked admin/staff studio users
    try {
      const {
        data: { user },
        error: authErr,
      } = await supabase.auth.getUser(token);

      if (authErr || !user) {
        reply.status(401).send({ error: 'Unauthorized: invalid token' });
        return false;
      }

      const { data: profile, error: profErr } = await supabase
        .from('profiles')
        .select('role, is_blocked')
        .eq('id', user.id)
        .single();

      if (profErr || !profile || profile.is_blocked || (profile.role !== 'admin' && profile.role !== 'staff')) {
        reply.status(403).send({ error: 'Forbidden: administrative privileges required' });
        return false;
      }

      return true;
    } catch {
      reply.status(401).send({ error: 'Unauthorized: authentication failed' });
      return false;
    }
  }

  app.post('/ops/delete-video', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!(await requireOpsAuth(req, reply))) return;
    const body = (req.body || {}) as { videoId?: string; video_id?: string };
    const videoId = body.videoId || body.video_id;
    if (!videoId || !UUID_RE.test(videoId)) {
      return reply.status(400).send({ error: 'Valid UUID videoId is required' });
    }

    await deleteVideoCompletely(videoId);
    return reply.send({ success: true, deleted: videoId });
  });

  app.post('/ops/reprocess', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!(await requireOpsAuth(req, reply))) return;
    const body = (req.body || {}) as { videoId?: string; video_id?: string };
    const videoId = body.videoId || body.video_id;
    if (!videoId || !UUID_RE.test(videoId)) {
      return reply.status(400).send({ error: 'Valid UUID videoId is required' });
    }

    const result = await reprocessVideo(videoId);
    return reply.send(result);
  });

  app.get('/ops/disk-usage', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!(await requireOpsAuth(req, reply))) return;
    const stats = await getDiskUsage();
    return reply.send(stats);
  });

  app.get('/ops/queue-status', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!(await requireOpsAuth(req, reply))) return;
    try {
      const queue = getTranscodeQueue();
      const [waiting, active, completed, failed] = await Promise.all([
        queue.getWaitingCount(),
        queue.getActiveCount(),
        queue.getCompletedCount(),
        queue.getFailedCount(),
      ]);

      return reply.send({
        waiting,
        active,
        completed,
        failed,
      });
    } catch (err: unknown) {
      console.error('[Video-API] Failed reading queue status:', err instanceof Error ? err.message : err);
      return reply.status(500).send({ error: 'Unable to retrieve queue status' });
    }
  });

  return app;
}
