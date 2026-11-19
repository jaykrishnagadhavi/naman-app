import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { encryptVideoKey } from './crypto.js';
import { VideoProbeResult, VideoRendition } from './types.js';

export function cleanFilenameToTitle(filename: string): string {
  // 1. Remove extension
  let name = filename.replace(/\.[^/.]+$/, '');

  // 2. Remove leading track / module numbers (e.g. "01.", "01 -", "01_", "1. ")
  name = name.replace(/^(\d+[\s._-]+)+/i, '');

  // 3. Replace delimiters with spaces
  name = name.replace(/[_\-+]+/g, ' ');

  // 4. Remove extra spaces
  name = name.trim().replace(/\s+/g, ' ');

  // 5. Title Case words
  if (!name) return 'Untitled Lesson';

  return name
    .split(' ')
    .map((word) => {
      if (word.length <= 1) return word.toUpperCase();
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(' ');
}

export function buildRenditionLadder(_srcWidth: number, srcHeight: number): VideoRendition[] {
  // Standard 16:9 / video ladders
  const candidateLadders: Array<{
    name: VideoRendition['name'];
    width: number;
    height: number;
    video_bitrate: string;
    audio_bitrate: string;
    bandwidth: number;
  }> = [
    {
      name: '360p',
      width: 640,
      height: 360,
      video_bitrate: '800k',
      audio_bitrate: '96k',
      bandwidth: 896000,
    },
    {
      name: '480p',
      width: 854,
      height: 480,
      video_bitrate: '1400k',
      audio_bitrate: '128k',
      bandwidth: 1528000,
    },
    {
      name: '720p',
      width: 1280,
      height: 720,
      video_bitrate: '2800k',
      audio_bitrate: '128k',
      bandwidth: 2928000,
    },
    {
      name: '1080p',
      width: 1920,
      height: 1080,
      video_bitrate: '5000k',
      audio_bitrate: '192k',
      bandwidth: 5192000,
    },
  ];

  // Rule: Never upscale! Only include renditions where target height <= srcHeight
  // (and always include 360p as minimum baseline unless source is even smaller)
  const filtered = candidateLadders.filter((ladder) => {
    if (ladder.name === '360p') return true;
    return ladder.height <= srcHeight;
  });

  return filtered.map((item) => ({
    ...item,
    playlist: `stream_${item.name}.m3u8`,
  }));
}

/**
 * Runs ffprobe to extract video metadata
 */
export async function probeVideo(filePath: string): Promise<VideoProbeResult> {
  return new Promise((resolve, reject) => {
    const args = [
      '-v',
      'error',
      '-show_entries',
      'format=duration:stream=width,height,codec_type,codec_name',
      '-of',
      'json',
      filePath,
    ];

    const proc = spawn('ffprobe', args);
    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (d) => (stdout += d.toString()));
    proc.stderr.on('data', (d) => (stderr += d.toString()));

    proc.on('error', (err) => {
      reject(new Error(`Failed to launch ffprobe: ${err.message}`));
    });

    proc.on('close', (code) => {
      if (code !== 0) {
        return reject(new Error(`ffprobe failed with code ${code}: ${stderr}`));
      }

      try {
        const data = JSON.parse(stdout);
        const duration = parseFloat(data.format?.duration || '0');
        const videoStream = data.streams?.find((s: any) => s.codec_type === 'video');
        const audioStream = data.streams?.find((s: any) => s.codec_type === 'audio');

        if (!videoStream) {
          return reject(new Error('No video stream detected in file'));
        }

        const width = parseInt(videoStream.width || '0', 10);
        const height = parseInt(videoStream.height || '0', 10);

        if (duration <= 0 || width <= 0 || height <= 0) {
          return reject(new Error('Corrupt or unreadable video dimensions or duration'));
        }

        resolve({
          duration: Math.round(duration),
          width,
          height,
          hasAudio: !!audioStream,
          codec: videoStream.codec_name || 'unknown',
        });
      } catch (err: any) {
        reject(new Error(`Failed to parse ffprobe output: ${err.message}`));
      }
    });
  });
}

/**
 * Extracts 3 thumbnail frames at 10%, 40%, and 70% as WebP
 */
export async function extractThumbnailFrames(
  videoPath: string,
  outDir: string,
  durationSeconds: number,
  videoId: string
): Promise<string[]> {
  fs.mkdirSync(outDir, { recursive: true });

  const percentages = [0.1, 0.4, 0.7];
  const generatedThumbnails: string[] = [];

  for (let i = 0; i < percentages.length; i++) {
    const timeSec = Math.max(1, Math.round(durationSeconds * percentages[i]));
    const filename = `thumb_${videoId}_${i}.webp`;
    const outputPath = path.join(outDir, filename);

    await new Promise<void>((resolve, reject) => {
      const args = [
        '-ss',
        timeSec.toString(),
        '-i',
        videoPath,
        '-vframes',
        '1',
        '-vf',
        'scale=640:-1',
        '-c:v',
        'libwebp',
        '-quality',
        '80',
        '-y',
        outputPath,
      ];

      const proc = spawn('ffmpeg', args);
      proc.on('error', (err) => reject(new Error(`Failed to extract thumbnail: ${err.message}`)));
      proc.on('close', (code) => {
        if (code === 0) {
          generatedThumbnails.push(`/thumbnails/${filename}`);
          resolve();
        } else {
          // If webp encoder not present, fallback to jpg or resolve empty
          resolve();
        }
      });
    });
  }

  return generatedThumbnails;
}

export interface TranscodeOptions {
  videoId: string;
  sourcePath: string;
  outputHlsDir: string;
  thumbnailsDir: string;
  masterKey: string;
  watermarkPath?: string;
  onProgress?: (percent: number) => Promise<void>;
}

export interface TranscodeResult {
  duration: number;
  width: number;
  height: number;
  renditions: VideoRendition[];
  thumbnailCandidates: string[];
  keyEncrypted: string;
  iv: string;
}

/**
 * Transcodes video file to encrypted adaptive HLS (AES-128)
 */
export async function transcodeToEncryptedHls(
  options: TranscodeOptions
): Promise<TranscodeResult> {
  const { videoId, sourcePath, outputHlsDir, thumbnailsDir, masterKey, onProgress } = options;

  // 1. Probe input
  const probe = await probeVideo(sourcePath);

  // 2. Extract thumbnails
  let thumbnailCandidates: string[] = [];
  try {
    thumbnailCandidates = await extractThumbnailFrames(
      sourcePath,
      thumbnailsDir,
      probe.duration,
      videoId
    );
  } catch (err) {
    console.warn(`[Transcoder] Warning: thumbnail extraction failed for ${videoId}:`, err);
  }

  // 3. Prepare Rendition ladder
  const renditions = buildRenditionLadder(probe.width, probe.height);

  // 4. Create unique 16-byte AES-128 encryption key
  const aesKey = crypto.randomBytes(16);
  const { key_encrypted, iv } = encryptVideoKey(aesKey, masterKey);

  // 5. Setup temp key info file for FFmpeg
  fs.mkdirSync(outputHlsDir, { recursive: true });

  const tempKeyPath = path.join(outputHlsDir, `.temp_key_${videoId}.bin`);
  fs.writeFileSync(tempKeyPath, aesKey);

  // Key URI embedded into the HLS segments
  const keyUri = `/preview/key/${videoId}`;
  const keyInfoPath = path.join(outputHlsDir, `.temp_key_info_${videoId}.txt`);

  // Key info file format for FFmpeg:
  // Line 1: Key URI (written into .m3u8 playlist)
  // Line 2: Path to file containing the key bytes
  // Line 3: Optional IV in hex
  fs.writeFileSync(keyInfoPath, `${keyUri}\n${tempKeyPath}\n`);

  try {
    // 6. Transcode each rendition
    let lastProgressTime = 0;
    const totalRenditions = renditions.length;

    for (let rIdx = 0; rIdx < renditions.length; rIdx++) {
      const rendition = renditions[rIdx];
      const renditionPlaylist = path.join(outputHlsDir, rendition.playlist);
      const segmentPattern = path.join(outputHlsDir, `segment_${rendition.name}_%03d.ts`);

      const ffmpegArgs = [
        '-i',
        sourcePath,
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        '-b:v',
        rendition.video_bitrate,
        '-maxrate',
        rendition.video_bitrate,
        '-bufsize',
        `${parseInt(rendition.video_bitrate) * 2}k`,
        '-vf',
        `scale=w=${rendition.width}:h=${rendition.height}:force_original_aspect_ratio=decrease,pad=${rendition.width}:${rendition.height}:(ow-iw)/2:(oh-ih)/2`,
        '-c:a',
        'aac',
        '-b:a',
        rendition.audio_bitrate,
        '-ac',
        '2',
        '-f',
        'hls',
        '-hls_time',
        '6',
        '-hls_playlist_type',
        'vod',
        '-hls_key_info_file',
        keyInfoPath,
        '-hls_segment_filename',
        segmentPattern,
        '-progress',
        'pipe:1',
        renditionPlaylist,
      ];

      await new Promise<void>((resolve, reject) => {
        const proc = spawn('ffmpeg', ffmpegArgs);
        let errorOutput = '';

        proc.stdout.on('data', async (data) => {
          const lines = data.toString().split('\n');
          for (const line of lines) {
            if (line.startsWith('out_time_us=')) {
              const us = parseInt(line.split('=')[1], 10);
              if (!isNaN(us) && probe.duration > 0) {
                const currentSec = us / 1000000;
                const renditionProgress = Math.min(1, currentSec / probe.duration);
                const overallProgress = Math.round(
                  ((rIdx + renditionProgress) / totalRenditions) * 90 + 5
                );

                const now = Date.now();
                if (now - lastProgressTime > 2000 && onProgress) {
                  lastProgressTime = now;
                  onProgress(Math.min(95, overallProgress)).catch(() => {});
                }
              }
            }
          }
        });

        proc.stderr.on('data', (d) => (errorOutput += d.toString()));

        proc.on('error', (err) => reject(new Error(`Failed to run ffmpeg: ${err.message}`)));

        proc.on('close', (code) => {
          if (code === 0) {
            resolve();
          } else {
            reject(new Error(`ffmpeg transcode failed with code ${code}: ${errorOutput.slice(-300)}`));
          }
        });
      });
    }

    // 7. Write master playlist (master.m3u8)
    const masterPlaylistContent = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      ...renditions.map(
        (r) =>
          `#EXT-X-STREAM-INF:BANDWIDTH=${r.bandwidth},RESOLUTION=${r.width}x${r.height},NAME="${r.name}"\n${r.playlist}`
      ),
    ].join('\n');

    fs.writeFileSync(path.join(outputHlsDir, 'master.m3u8'), masterPlaylistContent);

    if (onProgress) {
      await onProgress(100);
    }

    return {
      duration: probe.duration,
      width: probe.width,
      height: probe.height,
      renditions,
      thumbnailCandidates,
      keyEncrypted: key_encrypted,
      iv,
    };
  } finally {
    // 8. Always securely delete the plaintext temporary key file
    try {
      if (fs.existsSync(tempKeyPath)) fs.unlinkSync(tempKeyPath);
      if (fs.existsSync(keyInfoPath)) fs.unlinkSync(keyInfoPath);
    } catch (e) {
      console.warn('[Transcoder] Warning cleaning temp key file:', e);
    }
  }
}
