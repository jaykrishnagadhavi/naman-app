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

export function buildRenditionLadder(srcWidth: number, srcHeight: number): VideoRendition[] {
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

  const shortSide = Math.min(srcWidth, srcHeight);
  return candidateLadders
    .filter((item, index) => index === 0 || item.height <= shortSide)
    .map((item) => {
      const scale = Math.min(1, item.height / shortSide, item.width / Math.max(srcWidth, srcHeight));
      return {
        ...item,
        width: Math.max(2, 2 * Math.floor(srcWidth * scale / 2)),
        height: Math.max(2, 2 * Math.floor(srcHeight * scale / 2)),
        playlist: `stream_${item.name}.m3u8`,
      };
    });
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
      'format=duration:stream=width,height,codec_type,codec_name:stream_side_data=rotation',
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

        let width = parseInt(videoStream.width || '0', 10);
        let height = parseInt(videoStream.height || '0', 10);

        const rotation = videoStream.side_data_list?.find((entry: { rotation?: number }) => entry.rotation !== undefined)?.rotation ?? 0;
        if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width];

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

export interface TranscodeOptions {
  videoId: string;
  sourcePath: string;
  outputHlsDir: string;
  masterKey: string;
  watermarkPath?: string;
  onProgress?: (percent: number) => Promise<void>;
}

export interface TranscodeResult {
  duration: number;
  width: number;
  height: number;
  renditions: VideoRendition[];
  keyEncrypted: string;
  iv: string;
}

/**
 * Transcodes video file to encrypted adaptive HLS (AES-128)
 */
export async function transcodeToEncryptedHls(
  options: TranscodeOptions
): Promise<TranscodeResult> {
  const { videoId, sourcePath, outputHlsDir, masterKey, onProgress } = options;

  // 1. Probe input
  const probe = await probeVideo(sourcePath);
  console.log(
    `[Transcoder] ffprobe result: videoId=${videoId}, duration=${probe.duration}s, resolution=${probe.width}x${probe.height}, codec=${probe.codec}, hasAudio=${probe.hasAudio}`
  );

  // 2. Prepare Rendition ladder
  const renditions = buildRenditionLadder(probe.width, probe.height);
  console.log(
    `[Transcoder] Rendition ladder for videoId=${videoId}: ${renditions.map((r) => `${r.name} (${r.width}x${r.height})`).join(', ')}`
  );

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

      console.log(
        `[Transcoder] Starting FFmpeg stage ${rIdx + 1}/${totalRenditions}: rendition=${rendition.name} (${rendition.width}x${rendition.height}, videoBitrate=${rendition.video_bitrate})`
      );

      const ffmpegArgs = [
        '-i',
        sourcePath,
        ...(!probe.hasAudio ? ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo'] : []),
        '-map', '0:v:0',
        '-map', probe.hasAudio ? '0:a:0' : '1:a:0',
        '-shortest',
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
        `setpts=PTS-STARTPTS,fps=30,scale=${rendition.width}:${rendition.height},setsar=1,format=yuv420p`,
        '-profile:v', 'main', '-level:v', '4.0', '-bf', '0',
        '-g', '120', '-keyint_min', '120', '-sc_threshold', '0',
        '-af', 'asetpts=PTS-STARTPTS,aresample=48000:async=1:first_pts=0,apad',
        '-hls_flags', 'independent_segments',
        '-muxdelay', '0',
        '-c:a',
        'aac',
        '-b:a',
        rendition.audio_bitrate,
        '-ac',
        '2',
        '-f',
        'hls',
        '-hls_time',
        '4',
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
                  const cappedProgress = Math.min(95, overallProgress);
                  console.log(
                    `[Transcoder] Progress: videoId=${videoId}, stage=${rIdx + 1}/${totalRenditions} (${rendition.name}), progress=${cappedProgress}%`
                  );
                  onProgress(cappedProgress).catch((err) => {
                    console.warn('[Transcoder] Progress callback warning:', err);
                  });
                }
              }
            }
          }
        });

        proc.stderr.on('data', (d) => (errorOutput += d.toString()));

        proc.on('error', (err) => reject(new Error(`Failed to run ffmpeg: ${err.message}`)));

        proc.on('close', (code) => {
          if (code === 0) {
            console.log(`[Transcoder] Completed FFmpeg stage ${rIdx + 1}/${totalRenditions}: rendition=${rendition.name}`);
            resolve();
          } else {
            reject(new Error(`ffmpeg transcode failed with code ${code}: ${errorOutput.slice(-300)}`));
          }
        });
      });
    }

    // 7. Write master playlist (master.m3u8)
    console.log(`[Transcoder] Writing master playlist with ${renditions.length} renditions for videoId=${videoId}`);
    const masterPlaylistContent = [
      '#EXTM3U',
      '#EXT-X-VERSION:6',
      '#EXT-X-INDEPENDENT-SEGMENTS',
      ...renditions.map(
        (r) =>
          `#EXT-X-STREAM-INF:BANDWIDTH=${r.bandwidth},RESOLUTION=${r.width}x${r.height},CODECS="avc1.4d4028,mp4a.40.2",NAME="${r.name}"\n${r.playlist}`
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
