import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { Worker } from 'bullmq';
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

  const worker = new Worker<VideoTranscodeJob>(
    'video-transcode',
    async (job) => {
      const { videoId, originalPath } = job.data;
      console.log(`[Worker] Starting transcoding job for video: ${videoId}`);

      // 1. Update status to transcoding
      await supabase
        .from('videos')
        .update({ status: 'transcoding', progress: 5, error: null })
        .eq('id', videoId);

      const outputHlsDir = path.join(paths.hls, videoId);

      try {
        // 2. Perform transcode & encryption
        const result = await transcodeToEncryptedHls({
          videoId,
          sourcePath: originalPath,
          outputHlsDir,
          thumbnailsDir: paths.thumbnails,
          masterKey: config.VIDEO_MASTER_KEY,
          onProgress: async (percent) => {
            await supabase
              .from('videos')
              .update({ progress: percent })
              .eq('id', videoId);
          },
        });

        // 3. Store encrypted AES key in video_keys table (service role only)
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
          throw new Error(`Failed to save encrypted key: ${keyError.message}`);
        }

        // 4. Update video row to ready
        const defaultThumb = result.thumbnailCandidates[0] || null;

        const { data: videoRow, error: videoError } = await supabase
          .from('videos')
          .update({
            status: 'ready',
            progress: 100,
            duration_seconds: result.duration,
            width: result.width,
            height: result.height,
            renditions: result.renditions,
            thumbnail_candidates: result.thumbnailCandidates,
            thumbnail_path: defaultThumb,
            error: null,
          })
          .eq('id', videoId)
          .select('lesson_id')
          .single();

        if (videoError) {
          throw new Error(`Failed to update video record: ${videoError.message}`);
        }

        // 5. If attached to a lesson, update lesson duration & thumbnail if missing
        if (videoRow?.lesson_id) {
          await supabase
            .from('lessons')
            .update({
              duration_seconds: result.duration,
              ...(defaultThumb ? { thumbnail_url: defaultThumb } : {}),
            })
            .eq('id', videoRow.lesson_id);

          await supabase.from('lesson_media').upsert(
            {
              lesson_id: videoRow.lesson_id,
              video_id: videoId,
            },
            { onConflict: 'lesson_id' }
          );
        }

        console.log(`[Worker] Successfully transcoded video: ${videoId}`);
        return { success: true, videoId };
      } catch (err: any) {
        console.error(`[Worker] Error transcoding video ${videoId}:`, err);

        await supabase
          .from('videos')
          .update({
            status: 'failed',
            error: err.message || 'Transcoding failed',
          })
          .eq('id', videoId);

        throw err;
      }
    },
    {
      connection: connection as any,
      concurrency: config.TRANSCODE_CONCURRENCY,
    }
  );

  worker.on('failed', (job, err) => {
    console.error(`[Worker] Job ${job?.id} failed:`, err.message);
  });

  return worker;
}

