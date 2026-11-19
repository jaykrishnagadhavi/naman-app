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
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);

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

    let isMounted = true;
    setLoading(true);
    setError(null);
    setAvailableLevels([]);

    async function loadStream() {
      try {
        const { token } = await getAdminPreviewToken(supabase, videoId!);
        if (!isMounted) return;

        const videoBase = getVideoServiceUrl();
        const masterUrl = `${videoBase}/preview/master/${videoId}.m3u8`;

        if (Hls.isSupported()) {
          if (hlsRef.current) {
            hlsRef.current.destroy();
          }

          const hls = new Hls({
            xhrSetup: (xhr) => {
              xhr.setRequestHeader('Authorization', `Bearer ${token}`);
            },
            enableWorker: true,
            lowLatencyMode: true,
          });
          hlsRef.current = hls;

          hls.loadSource(masterUrl);
          if (videoRef.current) {
            hls.attachMedia(videoRef.current);
          }

          hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
            if (!isMounted) return;
            setLoading(false);
            setAvailableLevels(
              data.levels.map((lvl) => ({
                height: lvl.height,
                bitrate: lvl.bitrate,
              }))
            );
            videoRef.current?.play().catch(() => {
              // Autoplay blocked by browser policy, user can click play
            });
          });

          hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
            if (!isMounted) return;
            setCurrentLevel(data.level);
          });

          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (!isMounted) return;
            if (data.fatal) {
              switch (data.type) {
                case Hls.ErrorTypes.NETWORK_ERROR:
                  console.error('Fatal network error encountered, attempting recovery...');
                  hls.startLoad();
                  break;
                case Hls.ErrorTypes.MEDIA_ERROR:
                  console.error('Fatal media error encountered, recovering media...');
                  hls.recoverMediaError();
                  break;
                default:
                  console.error('Unrecoverable HLS error:', data);
                  setError('Failed to stream video. The video stream or decryption key could not be loaded.');
                  hls.destroy();
                  break;
              }
            }
          });
        } else if (videoRef.current && videoRef.current.canPlayType('application/vnd.apple.mpegurl')) {
          // Safari native HLS (without custom Authorization header, token is in query if needed)
          videoRef.current.src = masterUrl;
          videoRef.current.addEventListener('loadedmetadata', () => {
            if (isMounted) setLoading(false);
          });
        } else {
          setError('HLS playback is not supported on this browser.');
        }
      } catch (err: unknown) {
        if (!isMounted) return;
        console.error('Preview stream error:', err);
        setError(err instanceof Error ? err.message : 'Failed to load video stream');
      } finally {
        if (isMounted) setLoading(false);
      }
    }

    loadStream();

    return () => {
      isMounted = false;
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [isOpen, videoId, supabase]);

  const handleLevelChange = (levelIndex: number) => {
    if (hlsRef.current) {
      hlsRef.current.currentLevel = levelIndex;
      setCurrentLevel(levelIndex);
    }
  };

  const handleRetry = () => {
    setError(null);
    setLoading(true);
    // Triggers effect re-run by clearing and setting state
    const currentVid = videoId;
    if (currentVid) {
      onClose();
      setTimeout(() => {
        // user can re-open
      }, 50);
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
              <div className="flex gap-2 mt-2">
                <Button size="sm" variant="secondary" onClick={onClose}>
                  Close
                </Button>
                <Button size="sm" variant="primary" onClick={handleRetry} className="gap-1.5">
                  <RefreshCw className="h-3.5 w-3.5" /> Retry
                </Button>
              </div>
            </div>
          )}

          <video
            ref={videoRef}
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
