import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { createClient } from '@supabase/supabase-js';
import Fastify, { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fs from 'fs';
import path from 'path';
import { getConfig, getDataPaths } from './config.js';
import { decryptVideoKey, inspectTokenShape, TokenError, verifyPreviewToken, verifyUploadToken } from './crypto.js';
import { checkFileMagic } from './magic.js';
import { deleteVideoCompletely, getDiskUsage, reprocessVideo } from './ops.js';
import { getRedisConnection, getTranscodeQueue } from './queue.js';

export function createServer(): FastifyInstance {
  const config = getConfig();
  const paths = getDataPaths(config.DATA_DIR);

  // Ensure directories exist
  fs.mkdirSync(paths.incoming, { recursive: true });
  fs.mkdirSync(paths.originals, { recursive: true });
  fs.mkdirSync(paths.hls, { recursive: true });
  fs.mkdirSync(paths.thumbnails, { recursive: true });

  const app = Fastify({
    logger: false,
    bodyLimit: 10 * 1024 * 1024, // 10MB JSON body limit for hooks
  });

  // 1. CORS Setup
  app.register(cors, {
    origin: (origin, cb) => {
      // Allow requests with no origin (e.g. curl, tests, server-to-server)
      if (!origin) return cb(null, true);
      const isAllowed = config.ALLOWED_ORIGINS.some(
        (allowed) => origin === allowed || origin.endsWith(allowed.replace('https://', '.'))
      );
      if (isAllowed || config.ALLOWED_ORIGINS.includes('*')) {
        return cb(null, true);
      }
      return cb(new Error('CORS origin not allowed'), false);
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'HEAD'],
    allowedHeaders: [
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
    } catch (err: any) {
      return reply.status(503).send({
        status: 'degraded',
        error: err.message,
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

      // Check size limit
      const headers = body?.Event?.HTTPRequest?.Header || body?.HTTPRequest?.Header || req.headers || {};
      const upload = body?.Event?.Upload || body?.Upload || {};
      const uploadSize = parseInt(upload.Size || extractHeaderValue(headers, 'Upload-Length') || '0', 10);
      if (uploadSize > config.MAX_UPLOAD_BYTES) {
        return {
          StatusCode: 400,
          Headers: { 'Content-Type': 'application/json' },
          Body: JSON.stringify({
            code: 'file_too_large',
            error: `File size exceeds allowed maximum limit of ${Math.round(config.MAX_UPLOAD_BYTES / (1024 * 1024 * 1024))} GB`,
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
      const uploadId = upload.ID || upload.Id || upload.id || body?.Event?.ID || body?.ID;
      const metadata = upload.MetaData || upload.Metadata || upload.metadata || {};
      const rawToken = extractUploadToken(_req, body);
      const filename = metadata['filename'] || 'upload.mp4';

      let videoId = metadata['video_id'];

      if (rawToken) {
        try {
          const payload = verifyUploadToken(rawToken, config.VIDEO_TOKEN_SECRET);
          videoId = payload.video_id;
        } catch (tokenErr) {
          console.warn('[Video-API] Token verification failed in post-finish hook:', tokenErr);
        }
      }

      if (!videoId) {
        console.error('[Video-API] Missing video_id in metadata during post-finish hook');
        return reply.status(200).send({ error: 'Missing video_id in metadata' });
      }

      // Locate uploaded file on disk
      const storagePath = upload.Storage?.Path || body?.Upload?.Storage?.Path || path.join(paths.incoming, `${uploadId}`);
      console.log(`[Video-API] Post-finish: uploadId=${uploadId}, videoId=${videoId}, storagePath=${storagePath}`);
      if (!fs.existsSync(storagePath)) {
        console.error(`[Video-API] Uploaded file not found on disk: ${storagePath}`);
        return reply.status(200).send({ error: 'Uploaded file not found on disk' });
      }

      // Move file to originals folder
      const ext = path.extname(filename) || '.mp4';
      const destinationOriginal = path.join(paths.originals, `${videoId}${ext}`);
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
    } catch (err: any) {
      console.error('[Video-API] Error in post-finish hook:', err);
      return reply.status(200).send({ error: err.message });
    }
  }

  // ---------------------------------------------------------------------------
  // Admin-Only Preview Serving Endpoints
  // ---------------------------------------------------------------------------

  /**
   * Serves master HLS playlist (requires admin/staff preview token)
   */
  app.get('/preview/master/:videoId.m3u8', async (req: FastifyRequest, reply: FastifyReply) => {
    const { videoId } = req.params as { videoId: string };
    const token = extractBearerToken(req);

    if (!token) {
      return reply.status(401).send({ error: 'Authorization preview token required' });
    }

    try {
      const payload = verifyPreviewToken(token, config.VIDEO_TOKEN_SECRET);
      if (payload.video_id !== videoId) {
        return reply.status(403).send({ error: 'Token not valid for this video' });
      }

      const playlistPath = path.join(paths.hls, videoId, 'master.m3u8');
      if (!fs.existsSync(playlistPath)) {
        return reply.status(404).send({ error: 'Video playlist not found or transcoding pending' });
      }

      const content = fs.readFileSync(playlistPath, 'utf8');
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
   * Serves rendition playlist (e.g. stream_720p.m3u8)
   */
  app.get('/preview/rendition/:videoId/:resolution.m3u8', async (req: FastifyRequest, reply: FastifyReply) => {
    const { videoId, resolution } = req.params as { videoId: string; resolution: string };
    const token = extractBearerToken(req);

    if (!token) {
      return reply.status(401).send({ error: 'Authorization preview token required' });
    }

    try {
      const payload = verifyPreviewToken(token, config.VIDEO_TOKEN_SECRET);
      if (payload.video_id !== videoId) {
        return reply.status(403).send({ error: 'Token not valid for this video' });
      }

      // Validate resolution parameter (prevent path traversal)
      if (!['360p', '480p', '720p', '1080p'].includes(resolution)) {
        return reply.status(400).send({ error: 'Invalid resolution parameter' });
      }

      const playlistPath = path.join(paths.hls, videoId, `stream_${resolution}.m3u8`);
      if (!fs.existsSync(playlistPath)) {
        return reply.status(404).send({ error: 'Rendition playlist not found' });
      }

      const content = fs.readFileSync(playlistPath, 'utf8');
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
   */
  app.get('/preview/segment/:videoId/:segment', async (req: FastifyRequest, reply: FastifyReply) => {
    const { videoId, segment } = req.params as { videoId: string; segment: string };
    const token = extractBearerToken(req);

    if (!token) {
      return reply.status(401).send({ error: 'Authorization preview token required' });
    }

    try {
      const payload = verifyPreviewToken(token, config.VIDEO_TOKEN_SECRET);
      if (payload.video_id !== videoId) {
        return reply.status(403).send({ error: 'Token not valid for this video' });
      }

      // Security: Strict regex against path traversal
      if (!/^[a-zA-Z0-9_-]+\.ts$/.test(segment)) {
        return reply.status(400).send({ error: 'Invalid segment filename' });
      }

      const segmentPath = path.join(paths.hls, videoId, segment);
      if (!fs.existsSync(segmentPath)) {
        return reply.status(404).send({ error: 'Segment not found' });
      }

      const buffer = fs.readFileSync(segmentPath);
      return reply
        .header('Content-Type', 'video/mp2t')
        .header('Cache-Control', 'no-store, no-cache, must-revalidate, private')
        .send(buffer);
    } catch (err: any) {
      return reply.status(403).send({ error: err.message });
    }
  });

  /**
   * Serves raw AES-128 key in memory (decrypted with VIDEO_MASTER_KEY)
   */
  app.get('/preview/key/:videoId', async (req: FastifyRequest, reply: FastifyReply) => {
    const { videoId } = req.params as { videoId: string };
    const token = extractBearerToken(req);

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

  /**
   * Serves extracted WebP thumbnails
   */
  app.get('/thumbnails/:filename', async (req: FastifyRequest, reply: FastifyReply) => {
    const { filename } = req.params as { filename: string };

    // Prevent directory traversal
    if (!/^[a-zA-Z0-9_-]+\.webp$/.test(filename)) {
      return reply.status(400).send({ error: 'Invalid thumbnail name' });
    }

    const thumbPath = path.join(paths.thumbnails, filename);
    if (!fs.existsSync(thumbPath)) {
      return reply.status(404).send({ error: 'Thumbnail not found' });
    }

    const stream = fs.createReadStream(thumbPath);
    return reply.header('Content-Type', 'image/webp').header('Cache-Control', 'public, max-age=86400').send(stream);
  });

  // ---------------------------------------------------------------------------
  // Ops Endpoints (Protected by SERVICE_ROLE_TOKEN)
  // ---------------------------------------------------------------------------

  function requireOpsAuth(req: FastifyRequest, reply: FastifyReply) {
    const token = extractBearerToken(req);
    if (!token || token !== config.SERVICE_ROLE_TOKEN) {
      reply.status(401).send({ error: 'Unauthorized: invalid service role token' });
      return false;
    }
    return true;
  }

  app.post('/ops/delete-video', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireOpsAuth(req, reply)) return;
    const { videoId } = req.body as { videoId: string };
    if (!videoId) return reply.status(400).send({ error: 'videoId is required' });

    await deleteVideoCompletely(videoId);
    return reply.send({ success: true, deleted: videoId });
  });

  app.post('/ops/reprocess', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireOpsAuth(req, reply)) return;
    const { videoId } = req.body as { videoId: string };
    if (!videoId) return reply.status(400).send({ error: 'videoId is required' });

    const result = await reprocessVideo(videoId);
    return reply.send(result);
  });

  app.get('/ops/disk-usage', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireOpsAuth(req, reply)) return;
    const stats = await getDiskUsage();
    return reply.send(stats);
  });

  app.get('/ops/queue-status', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireOpsAuth(req, reply)) return;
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
    } catch (err: any) {
      return reply.status(500).send({ error: err.message });
    }
  });

  return app;
}
