import { createClient, SupabaseClient } from '@supabase/supabase-js';
import fs from 'fs';
import path from 'path';
import { getConfig, getDataPaths } from './config.js';
import { getTranscodeQueue } from './queue.js';

let supabaseClient: SupabaseClient | null = null;

function getSupabase(): SupabaseClient {
  if (!supabaseClient) {
    const config = getConfig();
    supabaseClient = createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return supabaseClient;
}

export interface DiskUsageStats {
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  usedPercent: number;
  alert: boolean;
  alertThresholdPercent: number;
}

/**
 * Calculates disk usage stats of the data directory.
 */
export async function getDiskUsage(): Promise<DiskUsageStats> {
  const config = getConfig();
  const paths = getDataPaths(config.DATA_DIR);

  try {
    const stats = fs.statfsSync ? fs.statfsSync(paths.base) : null;
    if (stats) {
      const total = stats.blocks * stats.bsize;
      const free = stats.bfree * stats.bsize;
      const used = total - free;
      const usedPercent = total > 0 ? Math.round((used / total) * 100) : 0;

      return {
        totalBytes: total,
        usedBytes: used,
        freeBytes: free,
        usedPercent,
        alert: usedPercent >= config.DISK_ALERT_PERCENT,
        alertThresholdPercent: config.DISK_ALERT_PERCENT,
      };
    }
  } catch {
    // If statfsSync is not available, estimate from folder size
  }

  // Fallback estimation
  let folderSize = 0;
  function getDirSize(dirPath: string) {
    if (!fs.existsSync(dirPath)) return;
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        getDirSize(fullPath);
      } else if (entry.isFile()) {
        folderSize += fs.statSync(fullPath).size;
      }
    }
  }

  getDirSize(paths.base);

  const estimatedTotal = 200 * 1024 * 1024 * 1024; // 200 GB baseline
  const usedPercent = Math.round((folderSize / estimatedTotal) * 100);

  return {
    totalBytes: estimatedTotal,
    usedBytes: folderSize,
    freeBytes: Math.max(0, estimatedTotal - folderSize),
    usedPercent,
    alert: usedPercent >= config.DISK_ALERT_PERCENT,
    alertThresholdPercent: config.DISK_ALERT_PERCENT,
  };
}

/**
 * Deletes video files (originals, HLS segments, thumbnails), key row, and DB entry.
 */
export async function deleteVideoCompletely(videoId: string): Promise<boolean> {
  const config = getConfig();
  const paths = getDataPaths(config.DATA_DIR);
  const supabase = getSupabase();

  // 1. Remove HLS directory
  const hlsDir = path.join(paths.hls, videoId);
  if (fs.existsSync(hlsDir)) {
    fs.rmSync(hlsDir, { recursive: true, force: true });
  }

  // 2. Remove matching original files
  if (fs.existsSync(paths.originals)) {
    const originalFiles = fs.readdirSync(paths.originals);
    for (const file of originalFiles) {
      if (file.startsWith(videoId)) {
        fs.unlinkSync(path.join(paths.originals, file));
      }
    }
  }

  // 3. Remove thumbnails
  if (fs.existsSync(paths.thumbnails)) {
    const thumbs = fs.readdirSync(paths.thumbnails);
    for (const thumb of thumbs) {
      if (thumb.includes(videoId)) {
        fs.unlinkSync(path.join(paths.thumbnails, thumb));
      }
    }
  }

  // 4. Delete video_keys row
  await supabase.from('video_keys').delete().eq('video_id', videoId);

  // 5. Unlink from lessons & lesson_media
  await supabase.from('lessons').update({ duration_seconds: 0 }).eq('video_id', videoId);
  await supabase.from('lesson_media').update({ video_id: null }).eq('video_id', videoId);

  // 6. Delete videos row
  await supabase.from('videos').delete().eq('id', videoId);

  return true;
}

/**
 * Re-enqueues an existing video for transcoding.
 */
export async function reprocessVideo(videoId: string): Promise<{ success: boolean; message: string }> {
  const config = getConfig();
  const paths = getDataPaths(config.DATA_DIR);
  const supabase = getSupabase();

  // Find original file
  let originalPath = '';
  if (fs.existsSync(paths.originals)) {
    const files = fs.readdirSync(paths.originals);
    const found = files.find((f) => f.startsWith(videoId));
    if (found) {
      originalPath = path.join(paths.originals, found);
    }
  }

  if (!originalPath || !fs.existsSync(originalPath)) {
    return { success: false, message: 'Original video file not found on disk' };
  }

  // Update status to queued
  await supabase
    .from('videos')
    .update({ status: 'queued', progress: 0, error: null })
    .eq('id', videoId);

  // Enqueue job
  const queue = getTranscodeQueue();
  await queue.add('transcode', {
    videoId,
    originalPath,
    filename: path.basename(originalPath),
  });

  return { success: true, message: 'Job enqueued for reprocessing' };
}

