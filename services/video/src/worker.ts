import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { Worker } from 'bullmq';
import fs from 'fs';
import path from 'path';
import { getConfig, getDataPaths } from './config.js';
import { getRedisConnection } from './queue.js';
import { transcodeToEncryptedHls } from './transcoder.js';
import { VideoTranscodeJob } from './types.js';

let supabaseClient: SupabaseClient | null = null;

function getSupabaseClient(): SupabaseClient {
  if (!supabaseClient) {
    const config = getConfig();
    supabaseClient = createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  }
  return supabaseClient;
}

export function startWorker(): Worker<VideoTranscodeJob> {
  const config = getConfig();
  const paths = getDataPaths(config.DATA_DIR);
  const connection = getRedisConnection();
  const supabase = getSupabaseClient();

  // Extract first 6 chars of target Supabase project ref for safe logging (e.g. "qwzmon")
  const projectRef = (config.SUPABASE_URL.match(/https?:\/\/([^.]+)/)?.[1] || 'remote').slice(0, 6);

  console.log(`[Worker] Initializing video transcode worker. Target Supabase projectRef=${projectRef}, concurrency=${config.TRANSCODE_CONCURRENCY}`);

  const worker = new Worker<VideoTranscodeJob>(
    'video-transcode',
    async (job) => {
      const { videoId, originalPath, filename } = job.data;
      console.log(`[Worker] Job received: jobId=${job.id}, videoId=${videoId}, file="${filename || path.basename(originalPath)}"`);

      // 1. Update status to transcoding (5% initial progress)
      console.log(`[Worker] Updating video status to 'transcoding' on project=${projectRef}, table=videos, id=${videoId}`);
      const { data: step1Data, error: step1Error } = await supabase
        .from('videos')
        .update({
          status: 'transcoding',
          progress: 5,
          error: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', videoId)
        .select('id, status, progress')
        .maybeSingle();

      if (step1Error) {
        console.error(`[Worker] Supabase update ERROR on project=${projectRef}, table=videos, id=${videoId}:`, step1Error);
        throw new Error(`Failed to update video status to transcoding: ${step1Error.message} (${step1Error.code})`);
      }
      console.log(`[Worker] Supabase update RESULT on project=${projectRef}, table=videos, id=${videoId}: status=${step1Data?.status}, progress=${step1Data?.progress}%`);

      const outputHlsDir = path.join(paths.hls, videoId);

      try {
        // 2. Perform transcode & encryption
        console.log(`[Worker] Beginning transcode & AES-128 encryption for videoId=${videoId}`);
        const result = await transcodeToEncryptedHls({
          videoId,
          sourcePath: originalPath,
          outputHlsDir,
          masterKey: config.VIDEO_MASTER_KEY,
          onProgress: async (percent) => {
            await job.updateProgress(percent);
            const { error: progError } = await supabase
              .from('videos')
              .update({
                progress: percent,
                updated_at: new Date().toISOString(),
              })
              .eq('id', videoId);

            if (progError) {
              console.warn(`[Worker] Supabase progress update WARNING on project=${projectRef}, table=videos, id=${videoId}: ${progError.message}`);
            }
          },
        });

        // 3. Output directory listing: verify generated HLS renditions and playlists
        if (fs.existsSync(outputHlsDir)) {
          const files = fs.readdirSync(outputHlsDir);
          const playlists = files.filter((f) => f.endsWith('.m3u8'));
          const segments = files.filter((f) => f.endsWith('.ts'));
          console.log(
            `[Worker] Output folder listing on project=${projectRef}, videoId=${videoId}: totalFiles=${files.length}, playlists=[${playlists.join(', ')}], segmentsCount=${segments.length}`
          );
        } else {
          throw new Error(`Output HLS directory was not created: ${outputHlsDir}`);
        }

        // 4. Store encrypted AES key in video_keys table (service role only)
        console.log(`[Worker] Storing encrypted key in table=video_keys on project=${projectRef}, video_id=${videoId}`);
        const { error: keyError } = await supabase.from('video_keys').upsert(
          {
            video_id: videoId,
            encrypted_key: result.keyEncrypted,
            key_encrypted: result.keyEncrypted,
            iv: result.iv,
          },
          { onConflict: 'video_id' }
        );

        if (keyError) {
          console.error(`[Worker] Supabase upsert ERROR on project=${projectRef}, table=video_keys, video_id=${videoId}:`, keyError);
          throw new Error(`Failed to save encrypted key: ${keyError.message} (${keyError.code})`);
        }
        console.log(`[Worker] Supabase upsert RESULT on project=${projectRef}, table=video_keys, video_id=${videoId}: SUCCESS`);

        // 5. Update video row to ready
        console.log(`[Worker] Updating video row to 'ready' on project=${projectRef}, table=videos, id=${videoId}`);
        const { data: videoRow, error: videoError } = await supabase
          .from('videos')
          .update({
            status: 'ready',
            progress: 100,
            duration_seconds: result.duration,
            width: result.width,
            height: result.height,
            renditions: result.renditions,
            error: null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', videoId)
          .select('id, lesson_id, status, duration_seconds, width, height')
          .maybeSingle();

        if (videoError) {
          console.error(`[Worker] Supabase final update ERROR on project=${projectRef}, table=videos, id=${videoId}:`, videoError);
          throw new Error(`Failed to update video record: ${videoError.message} (${videoError.code})`);
        }

        console.log(
          `[Worker] Supabase final update RESULT on project=${projectRef}, table=videos, id=${videoId}: status=${videoRow?.status}, duration=${videoRow?.duration_seconds}s, dimensions=${videoRow?.width}x${videoRow?.height}`
        );

        // 6. If attached to a lesson, update lesson duration and lesson_media
        if (videoRow?.lesson_id) {
          console.log(`[Worker] Updating lesson duration on project=${projectRef}, table=lessons, id=${videoRow.lesson_id} to ${result.duration}s`);
          const { error: lessonError } = await supabase
            .from('lessons')
            .update({
              duration_seconds: result.duration,
              updated_at: new Date().toISOString(),
            })
            .eq('id', videoRow.lesson_id);

          if (lessonError) {
            console.error(`[Worker] Supabase update ERROR on project=${projectRef}, table=lessons, id=${videoRow.lesson_id}:`, lessonError);
          } else {
            console.log(`[Worker] Supabase update RESULT on project=${projectRef}, table=lessons, id=${videoRow.lesson_id}: SUCCESS`);
          }

          const { error: mediaError } = await supabase.from('lesson_media').upsert(
            {
              lesson_id: videoRow.lesson_id,
              video_id: videoId,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'lesson_id' }
          );

          if (mediaError) {
            console.error(`[Worker] Supabase upsert ERROR on project=${projectRef}, table=lesson_media, lesson_id=${videoRow.lesson_id}:`, mediaError);
          } else {
            console.log(`[Worker] Supabase upsert RESULT on project=${projectRef}, table=lesson_media, lesson_id=${videoRow.lesson_id}: SUCCESS`);
          }
        }

        console.log(`[Worker] Successfully transcoded video: ${videoId} (duration=${result.duration}s, status=ready)`);
        return { success: true, videoId, status: 'ready', duration: result.duration };
      } catch (err: any) {
        console.error(`[Worker] Transcode FAILURE for video ${videoId} on project=${projectRef}:`, err.message || err);

        const { error: failUpdateError } = await supabase
          .from('videos')
          .update({
            status: 'failed',
            error: err.message || 'Transcoding failed',
            updated_at: new Date().toISOString(),
          })
          .eq('id', videoId);

        if (failUpdateError) {
          console.error(`[Worker] Failed to write failure status to Supabase on project=${projectRef}, id=${videoId}:`, failUpdateError);
        } else {
          console.log(`[Worker] Marked video as 'failed' on project=${projectRef}, id=${videoId}, error="${err.message || 'Transcoding failed'}"`);
        }

        throw err;
      }
    },
    {
      connection: connection as any,
      concurrency: config.TRANSCODE_CONCURRENCY,
      lockDuration: 300000, // 5 minutes to prevent premature stall during long FFmpeg encodes
      stalledInterval: 15000, // Check for stalled jobs every 15 seconds
      maxStalledCount: 2,
    }
  );

  worker.on('active', (job) => {
    console.log(`[Worker] Job ${job.id} is now ACTIVE for videoId=${job.data.videoId}`);
  });

  worker.on('completed', (job, returnvalue) => {
    console.log(`[Worker] Job ${job.id} COMPLETED for videoId=${job.data.videoId}:`, returnvalue);
  });

  worker.on('failed', (job, err) => {
    console.error(`[Worker] Job ${job?.id} FAILED for videoId=${job?.data.videoId}:`, err.message);
  });

  worker.on('stalled', (jobId) => {
    console.warn(`[Worker] Job ${jobId} STALLED - worker lock expired or process unresponsive`);
  });

  worker.on('error', (err) => {
    console.error('[Worker] Unexpected BullMQ Worker error:', err.message);
  });

  return worker;
}
