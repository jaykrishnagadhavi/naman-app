import React, { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
  Button,
} from '@abrainoconscious/ui';
import { useAuth } from '@abrainoconscious/ui';
import { getAdminPreviewToken, getVideoServiceUrl } from '../lib/video-api';
import { AlertTriangle, Loader2, Play, RefreshCw, ShieldCheck } from 'lucide-react';

interface AdminVideoPlayerModalProps {
  videoId: string | null;
  videoTitle?: string;
  posterUrl?: string;
  isOpen: boolean;
  onClose: () => void;
}

export const AdminVideoPlayerModal: React.FC<AdminVideoPlayerModalProps> = ({
  videoId,
  videoTitle = 'Video Preview',
  posterUrl,
  isOpen,
  onClose,
}) => {
  const { supabase } = useAuth();
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);

  const [attempt, setAttempt] = useState(0);
  const [diagnostics, setDiagnostics] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentLevel, setCurrentLevel] = useState<number>(-1);
  const [availableLevels, setAvailableLevels] = useState<{ height: number; bitrate: number }[]>([]);

  useEffect(() => {
    if (!isOpen || !videoId) {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      return;
    }

    if (!video) return;
    let cancelled = false;
    let hls: Hls | null = null;
    let mediaRecoveries = 0;
    let diagnostic = 'Waiting for the stream';
    let watchdog: ReturnType<typeof setTimeout>;

    const stopTimer = () => clearTimeout(watchdog);
    const fail = (message: string) => {
      if (cancelled) return;
      const ranges = Array.from({ length: video.buffered.length }, (_, i) =>
        [video.buffered.start(i), video.buffered.end(i)].map(t => t.toFixed(2)).join('?'));
      setDiagnostics(`${diagnostic}. Time ${video.currentTime.toFixed(2)}s, readyState ${video.readyState}, buffered ${ranges.join(', ') || 'none'}.`);
      stopTimer();
      video.pause();
      hls?.stopLoad();
      setLoading(false);
      setError(message);
    };
    const armTimer = () => {
      stopTimer();
      watchdog = setTimeout(() => fail('The preview stopped loading. Retry to reconnect.'), 10_000);
    };
    let lastTime = -1;
    const onProgress = () => {
      if (video.currentTime !== lastTime && !video.paused && !video.ended) armTimer();
      lastTime = video.currentTime;
    };
    const play = () => {
      setLoading(false);
      void video.play().catch(() => { if (video.paused) stopTimer(); });
    };
    video.addEventListener('play', armTimer);
    video.addEventListener('timeupdate', onProgress);
    video.addEventListener('pause', stopTimer);
    video.addEventListener('ended', stopTimer);
    setLoading(true);
    setError(null);
    setDiagnostics('');
    setCurrentLevel(-1);
    setAvailableLevels([]);
    armTimer();

    async function loadStream() {
      const { token } = await getAdminPreviewToken(supabase, videoId!);
      if (cancelled || !video) return;
      const master = `${getVideoServiceUrl()}/preview/master/${videoId}.m3u8`;
      if (Hls.isSupported()) {
        hls = new Hls({
          startLevel: 0,
          lowLatencyMode: false,
          maxBufferHole: 0.5,
          xhrSetup: xhr => xhr.setRequestHeader('Authorization', `Bearer ${token}`),
        });
        hlsRef.current = hls;
        hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
          setAvailableLevels(data.levels.map(({ height, bitrate }) => ({ height, bitrate })));
          play();
        });
        hls.on(Hls.Events.ERROR, (_event, data) => {
          diagnostic = `${data.type} / ${data.details}, fatal=${data.fatal}, HTTP ${data.response?.code ?? 'n/a'}`;
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries++ < 1) {
            hls?.recoverMediaError();
            armTimer();
          } else {
            fail('The video stream was interrupted. Retry to load the preview again.');
          }
        });
        hls.loadSource(master);
        hls.attachMedia(video);
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.addEventListener('loadedmetadata', play, { once: true });
        video.src = `${master}?token=${encodeURIComponent(token)}`;
      } else {
        fail('This browser cannot play the preview.');
      }
    }

    void loadStream().catch((err: unknown) => {
      diagnostic = err instanceof Error ? err.message.replace(/https?:\/\/\S+/g, '[URL]') : 'Preview request failed';
      fail('Could not open this preview. Retry to request a new stream.');
    });
    return () => {
      cancelled = true;
      stopTimer();
      video.removeEventListener('play', armTimer);
      video.removeEventListener('timeupdate', onProgress);
      video.removeEventListener('pause', stopTimer);
      video.removeEventListener('ended', stopTimer);
      video.removeEventListener('loadedmetadata', play);
      hls?.destroy();
      hlsRef.current = null;
      video.removeAttribute('src');
      video.load();
    };
  }, [isOpen, videoId, supabase, attempt, video]);

  const handleLevelChange = (levelIndex: number) => {
    if (hlsRef.current) {
      hlsRef.current.currentLevel = levelIndex;
      setCurrentLevel(levelIndex);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="xl" className="max-w-4xl p-0 overflow-hidden bg-[#040C0E] border-[#1A373E]">
        <DialogHeader className="p-4 border-b border-[#1A373E] bg-[#081619]">
          <div className="flex items-center justify-between w-full">
            <div>
              <DialogTitle className="text-white text-base font-serif flex items-center gap-2">
                <Play className="h-4 w-4 text-amber-500 fill-amber-500" />
                {videoTitle}
              </DialogTitle>
              <DialogDescription className="text-xs text-[#8D9FA4] flex items-center gap-1.5 mt-0.5">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                Encrypted HLS Stream (AES-128) • Admin Preview
              </DialogDescription>
            </div>
            {availableLevels.length > 0 && (
              <div className="flex items-center gap-1 text-xs">
                <span className="text-[#8D9FA4] text-[11px] mr-1 hidden sm:inline">Quality:</span>
                <button
                  type="button"
                  onClick={() => handleLevelChange(-1)}
                  className={`px-2 py-0.5 rounded text-[10px] font-semibold transition-colors ${
                    currentLevel === -1
                      ? 'bg-amber-500 text-black'
                      : 'bg-[#0E2024] text-[#8D9FA4] hover:text-white'
                  }`}
                >
                  Auto
                </button>
                {availableLevels.map((lvl, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => handleLevelChange(idx)}
                    className={`px-2 py-0.5 rounded text-[10px] font-semibold transition-colors ${
                      currentLevel === idx
                        ? 'bg-amber-500 text-black'
                        : 'bg-[#0E2024] text-[#8D9FA4] hover:text-white'
                    }`}
                  >
                    {lvl.height}p
                  </button>
                ))}
              </div>
            )}
          </div>
        </DialogHeader>

        <DialogBody className="p-0 bg-black aspect-video relative flex items-center justify-center">
          {loading && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/80 z-20 gap-3">
              <Loader2 className="h-8 w-8 animate-spin text-amber-500" />
              <p className="text-xs text-[#8D9FA4]">Fetching preview token & decrypting stream...</p>
            </div>
          )}

          {error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/90 z-30 p-6 text-center gap-3">
              <AlertTriangle className="h-10 w-10 text-rose-400" />
              <p className="text-sm font-semibold text-white">{error}</p>
              <p className="text-xs text-[#8D9FA4] max-w-md">
                Ensure the self-hosted video service is running on the configured host, and the video has completed transcoding.
              </p>
              {import.meta.env.DEV && <details className="text-xs text-slate-300">
                <summary>Playback details</summary>{diagnostics}
              </details>}
              <div className="flex gap-2 mt-2">
                <Button size="sm" variant="secondary" onClick={onClose}>
                  Close
                </Button>
                <Button size="sm" variant="primary" onClick={() => setAttempt(n => n + 1)} className="gap-1.5">
                  <RefreshCw className="h-3.5 w-3.5" /> Retry
                </Button>
              </div>
            </div>
          )}

          <video
            ref={setVideo}
            controls
            playsInline
            poster={posterUrl}
            className="w-full h-full object-contain"
          />
        </DialogBody>

        <DialogFooter className="p-3 border-t border-[#1A373E] bg-[#081619] flex justify-between items-center">
          <span className="text-[11px] text-[#8D9FA4]">
            Key decrypted dynamically in memory via session auth. Watermarking applied in Step 11 for students.
          </span>
          <Button size="sm" variant="secondary" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
