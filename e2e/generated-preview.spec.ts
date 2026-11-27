import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { transcodeToEncryptedHls } from '../services/video/src/transcoder';
import { decryptVideoKey } from '../services/video/src/crypto';

const cases = [
  { name: 'phone', width: 640, height: 360, fps: '30000/1001', seconds: 9, audio: true },
  { name: 'silent', width: 320, height: 180, fps: '24', seconds: 9, audio: false },
  { name: 'portrait', width: 1080, height: 1920, fps: '25', seconds: 9, audio: true },
  { name: 'landscape', width: 1920, height: 1080, fps: '30', seconds: 9, audio: true },
  { name: 'two minutes', width: 480, height: 270, fps: '15', seconds: 120, audio: false },
];

const adminRequire = createRequire(path.resolve('apps/admin/package.json'));
const hlsBundle = path.join(path.dirname(adminRequire.resolve('hls.js')), 'hls.min.js');

for (const clip of cases) {
  test(`encrypted preview advances across segments: ${clip.name}`, async ({ page }) => {
    test.setTimeout(180_000);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-clip-'));
    try {
      const sourcePath = path.join(dir, 'source.mp4');
      execFileSync('ffmpeg', [
        '-loglevel', 'error', '-f', 'lavfi', '-i',
        `testsrc2=size=${clip.width}x${clip.height}:rate=${clip.fps}`,
        ...(clip.audio ? ['-f', 'lavfi', '-i', 'sine=frequency=480'] : []),
        '-t', String(clip.seconds), '-c:v', 'libx264', '-preset', 'ultrafast',
        '-threads', '2', '-crf', '32', '-c:a', 'aac', sourcePath,
      ]);
      const videoId = randomUUID();
      const masterKey = randomBytes(32).toString('hex');
      const result = await transcodeToEncryptedHls({ videoId, sourcePath, outputHlsDir: dir, masterKey });
      const key = decryptVideoKey(result.keyEncrypted, result.iv, masterKey);
      const master = fs.readFileSync(path.join(dir, 'master.m3u8'), 'utf8');
      expect(master).toContain('CODECS="avc1.4d4028,mp4a.40.2"');

      for (const level of result.renditions) {
        const playlist = fs.readFileSync(path.join(dir, level.playlist), 'utf8');
        expect(playlist).toContain('#EXT-X-INDEPENDENT-SEGMENTS');
        expect(playlist).toContain('#EXT-X-ENDLIST');
        expect(playlist).toContain('METHOD=AES-128');
        const ivHex = playlist.match(/IV=0x([0-9a-f]{32})/i)?.[1];
        const segments = [...playlist.matchAll(/#EXTINF:([\d.]+),\s*([\w-]+\.ts)/g)];
        expect(segments.length).toBe(Math.ceil(clip.seconds / 4));
        for (const [index, match] of segments.entries()) {
          const iv = Buffer.alloc(16);
          iv.writeUInt32BE(index, 12);
          const aes = createDecipheriv('aes-128-cbc', key, ivHex ? Buffer.from(ivHex, 'hex') : iv);
          const plain = Buffer.concat([aes.update(fs.readFileSync(path.join(dir, match[2]))), aes.final()]);
          const probe = JSON.parse(execFileSync('ffprobe', [
            '-v', 'error', '-show_streams', '-show_packets', '-show_entries',
            'stream=index,codec_name,width,height,profile,level,pix_fmt,r_frame_rate:packet=stream_index,pts_time,duration_time,flags',
            '-of', 'json', 'pipe:0',
          ], { input: plain, encoding: 'utf8' }));
          const video = probe.streams.find((s: { codec_name: string }) => s.codec_name === 'h264');
          expect(video).toMatchObject({ width: level.width, height: level.height, profile: 'Main',
            level: 40, pix_fmt: 'yuv420p', r_frame_rate: '30/1' });
          expect(video.width).toBeLessThanOrEqual(clip.width);
          expect(video.height).toBeLessThanOrEqual(clip.height);
          expect(probe.streams.some((s: { codec_name: string }) => s.codec_name === 'aac')).toBeTruthy();
          const packets = probe.packets.filter((p: { stream_index: number }) => p.stream_index === video.index);
          expect(packets[0].flags).toContain('K');
          expect(Math.abs(Number(packets[0].pts_time) - index * 4)).toBeLessThan(0.1);
          const last = packets[packets.length - 1];
          const realDuration = Number(last.pts_time) + Number(last.duration_time) - Number(packets[0].pts_time);
          expect(Math.abs(realDuration - Number(match[1]))).toBeLessThan(0.05);
        }
      }

      // Route only this case's generated media into a real browser decoder.
      await page.route('http://preview.test/**', async route => {
        const url = new URL(route.request().url());
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html',
          body: '<video muted playsinline></video><script src="/hls.js"></script><script>const h=new Hls({startLevel:0});h.loadSource("/master.m3u8");h.attachMedia(document.querySelector("video"));</script>' });
        if (url.pathname === '/hls.js') return route.fulfill({ path: hlsBundle, contentType: 'application/javascript' });
        if (url.pathname === `/preview/key/${videoId}`) return route.fulfill({ body: key, contentType: 'application/octet-stream' });
        if (!/^\/(master\.m3u8|stream_\d+p\.m3u8|segment_\d+p_\d+\.ts)$/.test(url.pathname)) return route.fulfill({ status: 404 });
        return route.fulfill({ path: path.join(dir, url.pathname.slice(1)),
          contentType: url.pathname.endsWith('.ts') ? 'video/mp2t' : 'application/vnd.apple.mpegurl' });
      });
      await page.goto('http://preview.test/');
      const video = page.locator('video');
      await video.evaluate(v => v.play());
      await expect.poll(() => video.evaluate(v => v.currentTime), { timeout: 12_000 }).toBeGreaterThan(4.1);
      await video.evaluate(v => { v.currentTime = v.duration - 1; });
      await expect.poll(() => video.evaluate(v => v.ended)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
