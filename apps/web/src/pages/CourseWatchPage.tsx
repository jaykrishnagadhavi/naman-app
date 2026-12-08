import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import Hls from 'hls.js';
import {
  useAuth,
  Button,
  ErrorDetailsAlert,
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  sanitizeHref,
} from '@abrainoconscious/ui';
import {
  fetchPlaybackAccess,
  sendVideoHeartbeat,
  endVideoPlayback,
  sendEndPlaybackBeacon,
  reportVideoPiracyFlag,
  computeLessonUnlockStatus,
  fetchProgramPublicDetail,
  sanitizeRedirectPath,
  type PlaybackSessionData,
  type SubtitleTrackData,
  type LessonUnlockStatus,
} from '@abrainoconscious/shared';
import {
  Play,
  Pause,
  Volume2,
  VolumeX,
  Maximize,
  Minimize,
  RotateCcw,
  RotateCw,
  Settings,
  CheckCircle2,
  Lock,
  FileText,
  Download,
  ChevronLeft,
  ChevronRight,
  AlertTriangle,
  RefreshCw,
  Laptop,
  Video,
  Menu,
  Subtitles,
  WifiOff,
  Loader2,
  X,
} from 'lucide-react';

interface LessonItem {
  id: string;
  title: string;
  duration_seconds: number;
  sort_order: number;
  is_free_preview: boolean;
  is_published: boolean;
  release_mode: string;
  release_at: string | null;
  release_offset_days: number;
  body?: string | null;
  description?: string | null;
  attachments?: LessonAttachment[];
  subtitles?: SubtitleTrackData[];
  completed?: boolean;
  unlock: LessonUnlockStatus;
}

interface SectionItem {
  id: string;
  title: string;
  sort_order: number;
  release_mode: string;
  release_at: string | null;
  release_offset_days: number;
  lessons: LessonItem[];
}

interface LessonAttachment {
  id?: string;
  name: string;
  url: string;
  type?: string;
  size_bytes?: number;
  size?: number;
}

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const SPEED_STORAGE_KEY = 'abraino_player_speed';
const VOLUME_STORAGE_KEY = 'abraino_player_volume';
const TEN_MINUTES_MS = 10 * 60 * 1000;

function extractCourseAssetPath(rawUrl: string): string | null {
  for (const marker of ['/storage/v1/object/public/course-assets/', '/storage/v1/object/course-assets/']) {
    if (rawUrl.includes(marker)) {
      const part = rawUrl.split(marker)[1];
      if (part) return decodeURIComponent(part.split('?')[0]);
    }
  }
  return null;
}

function nativeManifestUrl(session: PlaybackSessionData, token: string) {
  const url = new URL(session.manifest_url);
  url.pathname = url.pathname.replace('/student/master/', `/student/signed/${encodeURIComponent(token)}/master/`);
  return url.href;
}

export const CourseWatchPage: React.FC = () => {
  const { slug, lessonId } = useParams<{ slug: string; lessonId: string }>();
  const navigate = useNavigate();
  const { user, loading: authLoading, supabase } = useAuth();

  // Curriculum & enrollment state
  const [loadingCurriculum, setLoadingCurriculum] = useState(true);
  const [courseTitle, setCourseTitle] = useState('');
  const [coursePosterUrl, setCoursePosterUrl] = useState<string | undefined>(undefined);
  const [sections, setSections] = useState<SectionItem[]>([]);
  const [currentLesson, setCurrentLesson] = useState<LessonItem | null>(null);
  const [attachments, setAttachments] = useState<LessonAttachment[]>([]);
  const [isEnrolled, setIsEnrolled] = useState(false);
  const [curriculumError, setCurriculumError] = useState<unknown>(null);
  const [activeTab, setActiveTab] = useState<'overview' | 'resources'>('overview');
  const [mobileCurriculumOpen, setMobileCurriculumOpen] = useState(false);

  // Playback session state
  const [sessionLoading, setSessionLoading] = useState(true);
  const [sessionData, setSessionData] = useState<PlaybackSessionData | null>(null);
  const [sessionError, setSessionError] = useState<{
    code: string;
    message: string;
    unlocksAt?: string | null;
    raw?: unknown;
  } | null>(null);
  const [stopReason, setStopReason] = useState<string | null>(null);
  const [tamperDetected, setTamperDetected] = useState(false);
  const [streamErrorBanner, setStreamErrorBanner] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [isBuffering, setIsBuffering] = useState(false);
  const [downloadingAttKey, setDownloadingAttKey] = useState<string | null>(null);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);

  // Player refs & volatile refs for async handlers
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [videoElement, setVideoElement] = useState<HTMLVideoElement | null>(null);
  const attachVideo = useCallback((element: HTMLVideoElement | null) => {
    videoRef.current = element;
    setVideoElement(element);
  }, []);
  const playerContainerRef = useRef<HTMLDivElement | null>(null);
  const watermarkRef = useRef<HTMLDivElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const tokenRef = useRef<string>('');
  const sessionDataRef = useRef<PlaybackSessionData | null>(null);
  const accessTokenRef = useRef<string>('');
  const watchedAccumulatorRef = useRef<number>(0);
  const lastProgressSaveMsRef = useRef<number>(0);
  const lastHeartbeatMsRef = useRef<number>(Date.now());
  const pausedSinceMsRef = useRef<number | null>(null);
  const tamperReportedRef = useRef<boolean>(false);
  const initInFlightKeyRef = useRef<string | null>(null);
  const initInFlightPromiseRef = useRef<Promise<void> | null>(null);

  // Player controls & UI state
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState<number>(() => {
    try {
      const saved = parseFloat(localStorage.getItem(VOLUME_STORAGE_KEY) || '1');
      return Number.isFinite(saved) && saved >= 0 && saved <= 1 ? saved : 1;
    } catch {
      return 1;
    }
  });
  const [isMuted, setIsMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<number>(() => {
    try {
      const saved = parseFloat(localStorage.getItem(SPEED_STORAGE_KEY) || '1');
      return SPEED_OPTIONS.includes(saved) ? saved : 1;
    } catch {
      return 1;
    }
  });
  const [showSettingsMenu, setShowSettingsMenu] = useState(false);
  const [qualities, setQualities] = useState<{ id: number; label: string }[]>([]);
  const [currentQuality, setCurrentQuality] = useState<number>(-1);
  const [subtitlesList, setSubtitlesList] = useState<SubtitleTrackData[]>([]);
  const [activeSubtitle, setActiveSubtitle] = useState<number>(-1);
  const [isLessonCompleted, setIsLessonCompleted] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const controlsTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Autoplay-next countdown state
  const [autoplayCountdown, setAutoplayCountdown] = useState<number | null>(null);
  const [autoplayCancelled, setAutoplayCancelled] = useState(false);

  // Moving watermark coordinates (clamped top 12%..66% so bottom control bar stays unobstructed)
  const [watermarkPos, setWatermarkPos] = useState({ top: '20%', left: '18%' });

  // Track auth access token for sendBeacon on unload
  useEffect(() => {
    let active = true;
    supabase.auth.getSession().then(({ data }) => {
      if (active && data.session?.access_token) {
        accessTokenRef.current = data.session.access_token;
      }
    });
    return () => {
      active = false;
    };
  }, [supabase, user]);

  // ---------------------------------------------------------------------------
  // 1. Fetch Course Curriculum, Enrollment Drip Metadata, and Lesson Progress
  // ---------------------------------------------------------------------------
  const loadCurriculum = useCallback(async () => {
    if (!slug) return;
    try {
      setLoadingCurriculum(true);
      setCurriculumError(null);

      const { data: program, error: progErr } = await supabase
        .from('programs')
        .select('id, title, thumbnail_url, poster_image_url')
        .eq('slug', slug)
        .is('deleted_at', null)
        .single();

      if (progErr || !program) {
        throw progErr || new Error('Course not found');
      }

      setCourseTitle(program.title);
      setCoursePosterUrl(program.thumbnail_url || program.poster_image_url || undefined);

      // Fetch student active enrollment (NEVER pass empty string for UUID)
      let enrolledAt: string | null = null;
      let enrolledActive = false;
      if (user?.id) {
        const { data: enr } = await supabase
          .from('enrollments')
          .select('status, enrolled_at, access_until')
          .eq('program_id', program.id)
          .eq('user_id', user.id)
          .maybeSingle();

        if (enr && enr.status === 'active') {
          const expired = Boolean(enr.access_until && new Date(enr.access_until) <= new Date());
          if (!expired) {
            enrolledActive = true;
            enrolledAt = enr.enrolled_at;
          }
        }
      }
      setIsEnrolled(enrolledActive);

      const [publicDetail, { data: sectionsData, error: secErr }] = await Promise.all([
        fetchProgramPublicDetail(supabase, slug),
        supabase
          .from('course_sections')
          .select(`
            id,
            title,
            sort_order,
            release_mode,
            release_at,
            release_offset_days,
            lessons (
              id,
              title,
              duration_seconds,
              sort_order,
              is_free_preview,
              is_published,
              release_mode,
              release_at,
              release_offset_days,
              body,
              description,
              attachments,
              subtitles
            )
          `)
          .eq('program_id', program.id)
          .order('sort_order', { ascending: true }),
      ]);

      if (secErr && (!publicDetail || !publicDetail.modules)) throw secErr;

      let progressMap = new Map<string, boolean>();
      if (user?.id) {
        const allIds = (publicDetail?.modules || sectionsData || []).flatMap((s: any) =>
          (s.lessons || []).map((l: any) => l.id)
        );
        if (allIds.length > 0) {
          const { data: progressData } = await supabase
            .from('lesson_progress')
            .select('lesson_id, completed')
            .eq('user_id', user.id)
            .in('lesson_id', allIds);
          progressMap = new Map((progressData || []).map((p) => [p.lesson_id, Boolean(p.completed)]));
        }
      }

      const unlockedLessonsById = new Map<string, any>();
      for (const sec of sectionsData || []) {
        for (const l of (sec.lessons || []) as any[]) {
          unlockedLessonsById.set(l.id, l);
        }
      }

      const outlineSections = (publicDetail?.modules && publicDetail.modules.length > 0)
        ? publicDetail.modules
        : (sectionsData || []);

      const mappedSections: SectionItem[] = outlineSections.map((sec: any) => {
        const lessons: LessonItem[] = ((sec.lessons || []) as any[])
          .filter((l) => l.is_published !== false)
          .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
          .map((l) => {
            const full = unlockedLessonsById.get(l.id) || l;
            return {
              id: l.id,
              title: l.title,
              duration_seconds: l.duration_seconds || 0,
              sort_order: l.sort_order || 0,
              is_free_preview: Boolean(l.is_free_preview),
              is_published: l.is_published !== false,
              release_mode: full.release_mode || l.release_mode || 'immediate',
              release_at: full.release_at || l.release_at || null,
              release_offset_days: full.release_offset_days ?? l.release_offset_days ?? 0,
              body: full.body || null,
              description: l.description || full.description || null,
              attachments: Array.isArray(full.attachments) ? full.attachments : [],
              subtitles: Array.isArray(full.subtitles) ? full.subtitles : [],
              completed: progressMap.get(l.id) || false,
              unlock: computeLessonUnlockStatus(sec, l, enrolledAt),
            };
          });

        return {
          id: sec.id,
          title: sec.title,
          sort_order: sec.sort_order,
          release_mode: sec.release_mode || 'immediate',
          release_at: sec.release_at || null,
          release_offset_days: sec.release_offset_days || 0,
          lessons,
        };
      });

      setSections(mappedSections);
      const found = mappedSections.flatMap((s) => s.lessons).find((l) => l.id === lessonId) || null;
      setCurrentLesson(found);
      if (found) {
        setIsLessonCompleted(Boolean(found.completed));
      }
    } catch (err: unknown) {
      setCurriculumError(err);
    } finally {
      setLoadingCurriculum(false);
    }
  }, [slug, lessonId, user?.id, supabase]);

  useEffect(() => {
    if (!authLoading) {
      loadCurriculum();
    }
  }, [authLoading, loadCurriculum]);

  // ---------------------------------------------------------------------------
  // 2. Request Playback Token & Initialize Protected Session
  // ---------------------------------------------------------------------------
  const initPlaybackSession = useCallback(async () => {
    if (authLoading) return;
    if (!lessonId || !user) {
      setSessionLoading(false);
      return;
    }

    const reqKey = `${user.id}:${lessonId}`;
    if (initInFlightKeyRef.current === reqKey && initInFlightPromiseRef.current) {
      return initInFlightPromiseRef.current;
    }

    const runInit = async () => {
      try {
        setSessionLoading(true);
        setSessionError(null);
        setStopReason(null);
        setTamperDetected(false);
        setStreamErrorBanner(null);
        setAutoplayCountdown(null);
        setAutoplayCancelled(false);
        tamperReportedRef.current = false;

        // Refresh access token ref cleanly
        const { data: sessInfo } = await supabase.auth.getSession();
        if (sessInfo.session?.access_token) {
          accessTokenRef.current = sessInfo.session.access_token;
        }

        const data = await fetchPlaybackAccess(supabase, lessonId);
        if (!data.ok) {
          setSessionError({
            code: data.error || 'access_denied',
            message: data.message || 'Unable to unlock lesson video.',
            unlocksAt: data.unlocks_at,
            raw: data,
          });
          setSessionData(null);
          sessionDataRef.current = null;
          return;
        }

        tokenRef.current = data.token;
        lastHeartbeatMsRef.current = Date.now();
        pausedSinceMsRef.current = null;
        setIsLessonCompleted(Boolean(data.completed));

        // Merge attachments (prefer lesson_media if non-empty, fallback to lessons.attachments)
        const [{ data: mediaRow }, { data: lessonRow }] = await Promise.all([
          supabase
            .from('lesson_media')
            .select('attachments, subtitles')
            .eq('lesson_id', lessonId)
            .maybeSingle(),
          supabase
            .from('lessons')
            .select('attachments, subtitles')
            .eq('id', lessonId)
            .maybeSingle(),
        ]);

        const rawAtt =
          Array.isArray(mediaRow?.attachments) && mediaRow.attachments.length > 0
            ? mediaRow.attachments
            : Array.isArray(lessonRow?.attachments)
            ? lessonRow.attachments
            : [];
        setAttachments(rawAtt as unknown as LessonAttachment[]);

        // Prefer signed/resolved subtitles from get-playback, else lesson_media/lessons
        if (data.subtitles && data.subtitles.length > 0) {
          setSubtitlesList(data.subtitles);
        } else {
          const fallbackSubs =
            Array.isArray(mediaRow?.subtitles) && mediaRow.subtitles.length > 0
              ? mediaRow.subtitles
              : Array.isArray(lessonRow?.subtitles)
              ? lessonRow.subtitles
              : [];
          setSubtitlesList(
            (fallbackSubs as any[]).map((s, idx) => ({
              id: `sub-${idx}`,
              label: s.label || `Track ${idx + 1}`,
              language: s.language || 'en',
              url: s.url || s.src || '',
              src: s.url || s.src || '',
            }))
          );
        }

        // Commit sessionData together with sessionLoading=false in finally so <video> is mounted
        sessionDataRef.current = data;
        setSessionData(data);
      } catch (err: unknown) {
        setSessionError({
          code: 'network_error',
          message: err instanceof Error ? err.message : 'Unable to reach video authorization server.',
          raw: err,
        });
      } finally {
        setSessionLoading(false);
        if (initInFlightKeyRef.current === reqKey) {
          initInFlightKeyRef.current = null;
          initInFlightPromiseRef.current = null;
        }
      }
    };

    initInFlightKeyRef.current = reqKey;
    const p = runInit();
    initInFlightPromiseRef.current = p;
    return p;
  }, [authLoading, lessonId, user, supabase]);

  useEffect(() => {
    initPlaybackSession();
  }, [initPlaybackSession]);

  // ---------------------------------------------------------------------------
  // 3. Initialize HLS.js Player (Low/Mid initial quality + Auto ABR + Header Token)
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (sessionLoading || !sessionData?.manifest_url || !videoRef.current) return;
    const video = videoRef.current;
    let hls: Hls | null = null;
    let recoveryAttempts = 0;

    video.volume = volume;
    video.muted = isMuted;
    video.playbackRate = playbackRate;

    if (Hls.isSupported()) {
      hls = new Hls({
        autoStartLoad: true,
        startLevel: 0, // Fast low/mid start before ABR ramps cleanly
        abrEwmaDefaultEstimate: 600_000,
        startPosition: sessionData.resume_position || 0,
        maxBufferLength: 30,
        xhrSetup: (xhr) => {
          xhr.setRequestHeader('Authorization', `Bearer ${tokenRef.current}`);
        },
      });

      hls.loadSource(sessionData.manifest_url);
      hls.attachMedia(video);
      hlsRef.current = hls;

      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        const levels = data.levels.map((lvl, idx) => ({
          id: idx,
          label: lvl.height ? `${lvl.height}p` : `Level ${idx + 1}`,
        }));
        setQualities(levels);
        setStreamErrorBanner(null);

        video.playbackRate = playbackRate;
        video.volume = volume;
        video.muted = isMuted;
        if (sessionData.resume_position > 0) {
          video.currentTime = sessionData.resume_position;
        }
        video.play().catch(() => {});
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;

        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          const status = data.response?.code;
          if (status === 429) {
            setStreamErrorBanner('Playback temporarily throttled. Wait a few seconds and retry.');
            video.pause();
            return;
          }
          if ((status === 401 || status === 403) && recoveryAttempts < 1) {
            recoveryAttempts += 1;
            void runHeartbeatNow().then(() => {
              if (hls && hlsRef.current === hls) hls.startLoad();
            });
            return;
          }
          if (recoveryAttempts < 2) {
            recoveryAttempts += 1;
            setStreamErrorBanner('Connection hiccup detected. Reconnecting...');
            hls?.startLoad();
            return;
          }
          setStreamErrorBanner('Network trouble interrupted streaming. Check your connection and retry.');
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && recoveryAttempts < 2) {
          recoveryAttempts += 1;
          hls?.recoverMediaError();
        } else {
          setStreamErrorBanner('Video playback ran into an error. Press Retry to reload.');
          hls?.destroy();
        }
      });
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      // Safari / native HLS uses query token
      video.src = nativeManifestUrl(sessionData, sessionData.token);
      video.addEventListener(
        'loadedmetadata',
        () => {
          if (sessionData.resume_position > 0) {
            video.currentTime = sessionData.resume_position;
          }
          video.play().catch(() => {});
        },
        { once: true }
      );
    }

    return () => {
      if (hls) {
        hls.destroy();
        hlsRef.current = null;
      }
    };
  }, [sessionData, sessionLoading, videoElement]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------------------
  // 4. Moving Watermark + MutationObserver + Periodic DOM Integrity Check
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (!sessionData?.watermark?.enabled) return;
    const intervalSec = Math.max(3, sessionData.watermark.interval_seconds || 5);

    const timer = setInterval(() => {
      // Restricted vertically to 12%..66% so it never covers bottom control bar
      const top = Math.floor(Math.random() * 54) + 12;
      const left = Math.floor(Math.random() * 62) + 8;
      setWatermarkPos({ top: `${top}%`, left: `${left}%` });
    }, intervalSec * 1000);

    return () => clearInterval(timer);
  }, [sessionData]);

  const handleTamperViolation = useCallback(
    (reason: string) => {
      videoRef.current?.pause();
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      setTamperDetected(true);
      if (sessionData?.session_id && !tamperReportedRef.current) {
        tamperReportedRef.current = true;
        reportVideoPiracyFlag(
          supabase,
          'watermark_tampering',
          'high',
          { tamper_count: 1, check: reason },
          sessionData.video_id || undefined,
          sessionData.session_id
        );
      }
    },
    [sessionData, supabase]
  );

  useEffect(() => {
    if (!sessionData?.watermark?.enabled || tamperDetected) return;

    const verifyWatermarkIntegrity = (): boolean => {
      const container = playerContainerRef.current;
      const wm = watermarkRef.current;
      if (!container || !wm || !wm.isConnected || wm.parentElement !== container) {
        handleTamperViolation('detached');
        return false;
      }

      const style = window.getComputedStyle(wm);
      const rect = wm.getBoundingClientRect();
      const expectedText = (sessionData.watermark.text || '').trim();
      const actualText = (wm.textContent || '').trim();

      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        parseFloat(style.opacity) < 0.05 ||
        rect.width < 10 ||
        rect.height < 8 ||
        (expectedText && actualText !== expectedText)
      ) {
        handleTamperViolation('hidden_or_altered');
        return false;
      }

      // Check whether an opaque attacker overlay covers watermark center
      if (typeof document.elementsFromPoint === 'function') {
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const stack = document.elementsFromPoint(cx, cy);
        const wmIndex = stack.indexOf(wm);
        if (wmIndex > 0) {
          for (let i = 0; i < wmIndex; i++) {
            const above = stack[i] as HTMLElement;
            if (!above || wm.contains(above)) continue;
            const aboveStyle = window.getComputedStyle(above);
            if (aboveStyle.backgroundColor !== 'rgba(0, 0, 0, 0)' && parseFloat(aboveStyle.opacity) > 0.4) {
              handleTamperViolation('occluded');
              return false;
            }
          }
        }
      }

      return true;
    };

    const observer = new MutationObserver(() => {
      verifyWatermarkIntegrity();
    });

    if (playerContainerRef.current) {
      observer.observe(playerContainerRef.current, {
        attributes: true,
        childList: true,
        characterData: true,
        subtree: true,
      });
    }

    const periodicTimer = setInterval(verifyWatermarkIntegrity, 3000);

    return () => {
      observer.disconnect();
      clearInterval(periodicTimer);
    };
  }, [sessionData, tamperDetected, handleTamperViolation]);

  // ---------------------------------------------------------------------------
  // 5. Heartbeat Loop (60-120s), 10s Progress Save, & 10-Min Pause Timeout
  // ---------------------------------------------------------------------------
  const runHeartbeatNow = useCallback(async () => {
    const sData = sessionDataRef.current;
    if (!sData?.session_id || tamperDetected || stopReason) return;

    const currentPos = videoRef.current ? Math.floor(videoRef.current.currentTime) : sData.resume_position;
    const watchedDelta = watchedAccumulatorRef.current;
    watchedAccumulatorRef.current = 0;
    lastHeartbeatMsRef.current = Date.now();

    const hb = await sendVideoHeartbeat(supabase, sData.session_id, currentPos, watchedDelta);
    if (sData !== sessionDataRef.current) return;
    if (hb.error) {
      watchedAccumulatorRef.current += watchedDelta;
      setStreamErrorBanner('Could not verify this playback session. Retry to reconnect.');
      videoRef.current?.pause();
      return;
    }
    if (!hb.active) {
      videoRef.current?.pause();
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      setStopReason(hb.stop_reason || 'revoked_access');
      return;
    }

    if (hb.token) {
      tokenRef.current = hb.token;
      const video = videoRef.current;
      if (!hlsRef.current && video && sData.expires_at <= Date.now() / 1000 + 125) {
        const position = video.currentTime;
        const resume = !video.paused;
        video.addEventListener('loadedmetadata', () => {
          video.currentTime = position;
          if (resume) void video.play().catch(() => {});
        }, { once: true });
        video.src = nativeManifestUrl(sData, hb.token);
        sData.expires_at = hb.expires_at ?? Math.floor(Date.now() / 1000) + 300;
      }
    }
    if (hb.completed) {
      setIsLessonCompleted(true);
    }
  }, [supabase, tamperDetected, stopReason]);

  useEffect(() => {
    if (!sessionData?.session_id || stopReason || tamperDetected) return;

    const intervalMs = Math.max(60, Math.min(120, sessionData.heartbeat_interval_seconds || 60)) * 1000;

    // 1-second local tracker for watched time, 10s progress DB save, and 10m pause check
    const tracker = setInterval(() => {
      const video = videoRef.current;
      if (!video) return;

      if (!video.paused && !video.ended) {
        pausedSinceMsRef.current = null;
        watchedAccumulatorRef.current += 1;

        const nowMs = Date.now();
        if (nowMs - lastProgressSaveMsRef.current >= 10_000 && user?.id && lessonId) {
          lastProgressSaveMsRef.current = nowMs;
          const pos = Math.floor(video.currentTime);
          const dur = Math.floor(video.duration || duration || sessionData.duration_seconds || 0);
          const reached90 = dur > 0 && pos >= Math.floor(dur * 0.9);
          if (reached90) setIsLessonCompleted(true);

          supabase
            .from('lesson_progress')
            .upsert(
              {
                user_id: user.id,
                lesson_id: lessonId,
                last_position_seconds: pos,
                position_seconds: pos,
                ...(reached90 ? { completed: true, completed_at: new Date().toISOString() } : {}),
                updated_at: new Date().toISOString(),
              },
              { onConflict: 'user_id,lesson_id' }
            )
            .then(({ error }) => {
              if (error) setStreamErrorBanner(`Could not save your place. ${import.meta.env.DEV ? error.message : 'Please retry.'}`);
            });
        }
      } else {
        if (pausedSinceMsRef.current === null) {
          pausedSinceMsRef.current = Date.now();
        } else if (Date.now() - pausedSinceMsRef.current >= TEN_MINUTES_MS) {
          // Stop stream after 10 minutes idle pause
          pausedSinceMsRef.current = null;
          endVideoPlayback(
            supabase,
            sessionData.session_id,
            Math.floor(video.currentTime),
            'timeout'
          );
          if (hlsRef.current) {
            hlsRef.current.destroy();
            hlsRef.current = null;
          }
          setStopReason('timeout');
        }
      }
    }, 1000);

    const hbTimer = setInterval(runHeartbeatNow, intervalMs);

    return () => {
      clearInterval(tracker);
      clearInterval(hbTimer);
    };
  }, [sessionData, stopReason, tamperDetected, user?.id, lessonId, duration, supabase, runHeartbeatNow]);

  // ---------------------------------------------------------------------------
  // 6. Tab Sleep / Visibility Change, Offline/Online Recovery, & Unload Beacon
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && sessionDataRef.current?.session_id && !stopReason) {
        const elapsed = Date.now() - lastHeartbeatMsRef.current;
        if (elapsed > 60_000) {
          runHeartbeatNow();
        }
      }
    };

    const handleOnline = () => {
      setIsOffline(false);
      if (streamErrorBanner) {
        setStreamErrorBanner(null);
      }
      if (hlsRef.current && videoRef.current) {
        hlsRef.current.startLoad();
      }
      runHeartbeatNow();
    };

    const handleOffline = () => {
      setIsOffline(true);
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [runHeartbeatNow, stopReason, streamErrorBanner]);

  useEffect(() => {
    const sendUnloadBeacon = () => {
      const sData = sessionDataRef.current;
      if (!sData?.session_id) return;
      const pos = videoRef.current ? Math.floor(videoRef.current.currentTime) : undefined;
      sendEndPlaybackBeacon(sData.session_id, pos, accessTokenRef.current, 'pagehide');
    };

    window.addEventListener('pagehide', sendUnloadBeacon);
    window.addEventListener('beforeunload', sendUnloadBeacon);

    return () => {
      window.removeEventListener('pagehide', sendUnloadBeacon);
      window.removeEventListener('beforeunload', sendUnloadBeacon);
      if (sessionDataRef.current?.session_id) {
        const pos = videoRef.current ? Math.floor(videoRef.current.currentTime) : undefined;
        endVideoPlayback(supabase, sessionDataRef.current.session_id, pos, 'user_closed');
      }
    };
  }, [supabase]);

  // ---------------------------------------------------------------------------
  // 7. Curriculum Order, Adjacent Lessons & Autoplay-Next Countdown
  // ---------------------------------------------------------------------------
  const allLessons = useMemo(() => sections.flatMap((s) => s.lessons), [sections]);
  const totalCourseLessons = allLessons.length;
  const completedCourseLessons = useMemo(
    () =>
      allLessons.filter((l) => (l.id === lessonId ? isLessonCompleted || l.completed : l.completed))
        .length,
    [allLessons, lessonId, isLessonCompleted]
  );
  const courseProgressPct =
    totalCourseLessons > 0 ? Math.round((completedCourseLessons / totalCourseLessons) * 100) : 0;

  const currentIndex = allLessons.findIndex((l) => l.id === lessonId);
  const prevLesson = currentIndex > 0 ? allLessons[currentIndex - 1] : null;
  const nextLessonRaw =
    currentIndex >= 0 && currentIndex < allLessons.length - 1 ? allLessons[currentIndex + 1] : null;
  const nextLesson = nextLessonRaw && !nextLessonRaw.unlock.locked ? nextLessonRaw : null;

  useEffect(() => {
    if (autoplayCountdown === null || autoplayCancelled) return;
    if (autoplayCountdown <= 0 && nextLesson) {
      setAutoplayCountdown(null);
      navigate(`/courses/${slug}/watch/${nextLesson.id}`);
      return;
    }
    const timer = setTimeout(() => {
      setAutoplayCountdown((prev) => (prev !== null ? prev - 1 : null));
    }, 1000);
    return () => clearTimeout(timer);
  }, [autoplayCountdown, autoplayCancelled, nextLesson, navigate, slug]);

  // ---------------------------------------------------------------------------
  // 8. Player Actions & Keyboard Shortcuts
  // ---------------------------------------------------------------------------
  const togglePlay = useCallback(() => {
    if (!videoRef.current || tamperDetected || stopReason) return;
    if (videoRef.current.paused) {
      videoRef.current.play().catch(() => {});
      setIsPlaying(true);
      pausedSinceMsRef.current = null;
    } else {
      videoRef.current.pause();
      setIsPlaying(false);
    }
  }, [tamperDetected, stopReason]);

  const seekRelative = useCallback(
    (seconds: number) => {
      if (!videoRef.current) return;
      const target = Math.max(0, Math.min(duration || 0, videoRef.current.currentTime + seconds));
      videoRef.current.currentTime = target;
      setCurrentTime(target);
    },
    [duration]
  );

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const time = parseFloat(e.target.value);
    setCurrentTime(time);
    if (videoRef.current) {
      videoRef.current.currentTime = time;
    }
  };

  const toggleMute = useCallback(() => {
    if (!videoRef.current) return;
    const nextMuted = !isMuted;
    videoRef.current.muted = nextMuted;
    setIsMuted(nextMuted);
  }, [isMuted]);

  const handleVolumeChange = useCallback((nextVol: number) => {
    const clamped = Math.max(0, Math.min(1, nextVol));
    if (videoRef.current) {
      videoRef.current.volume = clamped;
      videoRef.current.muted = clamped === 0;
    }
    setVolume(clamped);
    setIsMuted(clamped === 0);
    try {
      localStorage.setItem(VOLUME_STORAGE_KEY, String(clamped));
    } catch {}
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (!playerContainerRef.current) return;
    if (!document.fullscreenElement) {
      playerContainerRef.current.requestFullscreen().catch(() => {});
      setIsFullscreen(true);
    } else {
      document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
    }
  }, []);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const changePlaybackRate = (rate: number) => {
    if (videoRef.current) {
      videoRef.current.playbackRate = rate;
    }
    setPlaybackRate(rate);
    try {
      localStorage.setItem(SPEED_STORAGE_KEY, String(rate));
    } catch {}
    setShowSettingsMenu(false);
  };

  const changeQuality = (levelIndex: number) => {
    setCurrentQuality(levelIndex);
    if (hlsRef.current) {
      hlsRef.current.currentLevel = levelIndex;
    }
    setShowSettingsMenu(false);
  };

  const changeSubtitle = useCallback((index: number) => {
    setActiveSubtitle(index);
    if (videoRef.current) {
      const tracks = videoRef.current.textTracks;
      for (let i = 0; i < tracks.length; i++) {
        tracks[i].mode = i === index ? 'showing' : 'hidden';
      }
    }
    setShowSettingsMenu(false);
  }, []);

  const toggleCaptionsShortcut = useCallback(() => {
    if (subtitlesList.length === 0) return;
    changeSubtitle(activeSubtitle >= 0 ? -1 : 0);
  }, [subtitlesList.length, activeSubtitle, changeSubtitle]);

  // Auto-hide player controls bar cleanly
  const handleMouseMove = () => {
    setShowControls(true);
    if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
    controlsTimeoutRef.current = setTimeout(() => {
      if (isPlaying) setShowControls(false);
    }, 3000);
  };

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;

      switch (e.key.toLowerCase()) {
        case ' ':
        case 'k':
          e.preventDefault();
          togglePlay();
          break;
        case 'arrowleft':
        case 'j':
          e.preventDefault();
          seekRelative(-10);
          break;
        case 'arrowright':
        case 'l':
          e.preventDefault();
          seekRelative(10);
          break;
        case 'arrowup':
          e.preventDefault();
          handleVolumeChange(volume + 0.1);
          break;
        case 'arrowdown':
          e.preventDefault();
          handleVolumeChange(volume - 0.1);
          break;
        case 'm':
          e.preventDefault();
          toggleMute();
          break;
        case 'f':
          e.preventDefault();
          toggleFullscreen();
          break;
        case 'c':
          e.preventDefault();
          toggleCaptionsShortcut();
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [togglePlay, seekRelative, handleVolumeChange, toggleMute, toggleFullscreen, toggleCaptionsShortcut, volume]);

  // Secure attachment download via signed Storage URL after enrolment verification
  const handleDownloadAttachment = async (att: LessonAttachment, idx: number) => {
    if (!isEnrolled && !currentLesson?.is_free_preview) {
      setAttachmentError('Only enrolled students can download lesson resources.');
      return;
    }
    setAttachmentError(null);
    const key = att.id || `${idx}`;
    setDownloadingAttKey(key);
    try {
      let targetUrl = att.url;
      const storagePath = extractCourseAssetPath(att.url);
      if (storagePath) {
        const { data, error } = await supabase.storage
          .from('course-assets')
          .createSignedUrl(storagePath, 300, { download: att.name });
        if (!error && data?.signedUrl) {
          targetUrl = data.signedUrl;
        }
      }
      const safeTargetUrl = sanitizeHref(targetUrl);
      if (safeTargetUrl === '#') {
        setAttachmentError('Invalid attachment download URL.');
        return;
      }
      if (/^https?:\/\//i.test(safeTargetUrl)) {
        window.open(safeTargetUrl, '_blank', 'noopener,noreferrer');
      } else {
        navigate(sanitizeRedirectPath(safeTargetUrl, '/'));
      }
    } catch (err: unknown) {
      setAttachmentError(err instanceof Error ? err.message : 'Unable to download attachment.');
    } finally {
      setDownloadingAttKey(null);
    }
  };

  const formatTime = (secs: number) => {
    const totalSecs = Math.max(0, Math.floor(secs));
    const h = Math.floor(totalSecs / 3600);
    const m = Math.floor((totalSecs % 3600) / 60);
    const s = totalSecs % 60;
    if (h > 0) {
      return `${h}:${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
    }
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  // Shared Curriculum Sidebar Content (rendered in desktop rail & mobile Drawer)
  const renderCurriculumSidebar = (onSelectClose?: () => void) => (
    <div className="flex flex-col h-full">
      <div className="p-4 border-b border-[#1A373E] space-y-2.5">
        <div className="flex items-center justify-between text-xs">
          <span className="font-serif font-bold text-white">Course Curriculum</span>
          <span className="font-mono text-amber-400 font-semibold">{courseProgressPct}%</span>
        </div>
        <div className="h-1.5 w-full rounded-full bg-[#040C0E] overflow-hidden">
          <div
            className="h-full rounded-full bg-amber-500 transition-all duration-300"
            style={{ width: `${courseProgressPct}%` }}
          />
        </div>
        <p className="text-[11px] text-[#8D9FA4]">
          {completedCourseLessons} of {totalCourseLessons} lessons completed
        </p>
      </div>

      <div className="divide-y divide-[#1A373E]/60 flex-1 overflow-y-auto">
        {sections.map((sec, sIdx) => (
          <div key={sec.id} className="p-4 space-y-2">
            <h4 className="font-mono text-[11px] font-bold text-amber-400 uppercase tracking-wider">
              {/^module\s+\d+/i.test(sec.title) ? sec.title : `Module ${sIdx + 1}: ${sec.title}`}
            </h4>
            <div className="space-y-1">
              {sec.lessons.map((les) => {
                const isActive = les.id === lessonId;
                const isDone = isActive ? isLessonCompleted || les.completed : les.completed;
                const isLocked = les.unlock.locked;

                return (
                  <button
                    key={les.id}
                    type="button"
                    disabled={isLocked}
                    onClick={() => {
                      if (isLocked) return;
                      onSelectClose?.();
                      if (!isActive) navigate(`/courses/${slug}/watch/${les.id}`);
                    }}
                    className={`w-full text-left flex items-start gap-2.5 p-2.5 rounded-xl text-xs transition-colors ${
                      isLocked
                        ? 'opacity-65 cursor-not-allowed bg-[#040C0E]/30 text-[#8D9FA4]'
                        : isActive
                        ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30 font-semibold'
                        : 'text-[#A0B1B5] hover:bg-[#0E2024] hover:text-white'
                    }`}
                  >
                    <div className="mt-0.5 shrink-0">
                      {isLocked ? (
                        <Lock className="h-3.5 w-3.5 text-[#8D9FA4]" />
                      ) : isDone ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Video className={`h-3.5 w-3.5 ${isActive ? 'text-amber-400' : 'text-[#8D9FA4]'}`} />
                      )}
                    </div>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <span className="block truncate">{les.title}</span>
                      <div className="flex items-center gap-2 text-[10px] text-[#8D9FA4]">
                        <span>{formatTime(les.duration_seconds)}</span>
                        {les.is_free_preview && (
                          <span className="rounded bg-amber-500/15 px-1.5 py-0.2 text-[9px] text-amber-300 border border-amber-500/20">
                            Free Preview
                          </span>
                        )}
                        {isLocked && les.unlock.unlocksAt && (
                          <span className="text-amber-400/90">
                            Unlocks in {les.unlock.daysRemaining}d
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );

  // ---------------------------------------------------------------------------
  // 9. Loading, Guest Prompt, and Refusal Screens
  // ---------------------------------------------------------------------------
  if (authLoading || loadingCurriculum) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center space-y-3 text-center">
        <Loader2 className="h-8 w-8 animate-spin text-amber-500" />
        <p className="text-xs text-[#8D9FA4]">Preparing your lesson workspace...</p>
      </div>
    );
  }

  if (curriculumError) {
    return (
      <div className="max-w-2xl mx-auto py-10 px-4 space-y-4">
        <ErrorDetailsAlert error={curriculumError} title="Unable to load course" />
        <Button variant="outline" size="sm" onClick={loadCurriculum}>
          <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Try Again
        </Button>
      </div>
    );
  }

  // Logged-out visitor: show calm signup/login prompt (especially for Free Preview links)
  if (!user) {
    const nextUrl = `/courses/${slug}/watch/${lessonId || ''}`;
    return (
      <div className="max-w-xl mx-auto py-14 px-4 text-center space-y-6">
        <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-amber-500/10 text-amber-400 mx-auto border border-amber-500/30">
          <Play className="h-8 w-8" />
        </div>
        <div className="space-y-2">
          <h2 className="font-serif text-2xl font-bold text-white">
            Sign in to watch {currentLesson?.title || 'this lesson'}
          </h2>
          <p className="text-xs text-[#A0B1B5] leading-relaxed">
            {currentLesson?.is_free_preview
              ? 'Free preview lessons are available at no cost to signed-in learners. Create a quick free account or sign in to start watching.'
              : 'Please sign in with your enrolled account to watch lessons from this course.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Button
            variant="primary"
            onClick={() => navigate(`/signup?next=${encodeURIComponent(nextUrl)}`)}
          >
            Create Free Account
          </Button>
          <Button
            variant="outline"
            onClick={() => navigate(`/login?next=${encodeURIComponent(nextUrl)}`)}
          >
            Sign In
          </Button>
          <Button variant="secondary" onClick={() => navigate(`/programs/${slug}`)}>
            Back to Course
          </Button>
        </div>
      </div>
    );
  }

  if (sessionLoading) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center space-y-3 text-center">
        <Loader2 className="h-8 w-8 animate-spin text-amber-500" />
        <p className="text-xs text-[#8D9FA4]">Starting protected video stream...</p>
      </div>
    );
  }

  if (sessionError) {
    const isTooManyDevices =
      sessionError.code === 'too_many_devices' || sessionError.code === 'device_limit_reached';
    const isNotReleased = sessionError.code === 'not_released';
    const isVideoPending = sessionError.code === 'video_not_ready';
    const isExpired = sessionError.code === 'access_expired';

    return (
      <div className="max-w-2xl mx-auto py-10 px-4 space-y-5">
        <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-8 text-center space-y-5">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/10 text-amber-400 mx-auto border border-amber-500/30">
            {isTooManyDevices ? (
              <Laptop className="h-7 w-7" />
            ) : isVideoPending ? (
              <RefreshCw className="h-7 w-7" />
            ) : (
              <Lock className="h-7 w-7" />
            )}
          </div>

          <div className="space-y-2">
            <h2 className="font-serif text-xl font-bold text-white">
              {isTooManyDevices
                ? 'Device Limit Reached'
                : isNotReleased
                ? 'Lesson Not Released Yet'
                : isVideoPending
                ? 'Video Still Preparing'
                : isExpired
                ? 'Course Access Ended'
                : sessionError.code === 'blocked'
                ? 'Account Restricted'
                : 'Course Enrolment Required'}
            </h2>
            <p className="text-sm text-[#A0B1B5] max-w-md mx-auto leading-relaxed">
              {sessionError.message}
            </p>
            {isNotReleased && sessionError.unlocksAt && (
              <p className="text-xs text-amber-400">
                Unlocks on{' '}
                {new Date(sessionError.unlocksAt).toLocaleDateString('en-IN', {
                  day: 'numeric',
                  month: 'short',
                  year: 'numeric',
                })}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3">
            {isTooManyDevices ? (
              <Link to="/profile#devices">
                <Button variant="primary">Manage Devices in Profile &rarr;</Button>
              </Link>
            ) : (
              <Button variant="primary" onClick={() => navigate(`/programs/${slug}`)}>
                Back to Course Page
              </Button>
            )}
            <Button variant="outline" onClick={initPlaybackSession}>
              <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Retry
            </Button>
          </div>
        </div>

        <ErrorDetailsAlert
          error={{ code: sessionError.code, message: sessionError.message }}
          title="Playback Authorization Details"
        />
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto py-4 space-y-5">
      {/* Top Bar */}
      <div className="flex items-center justify-between gap-3 border-b border-[#1A373E] pb-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => navigate(`/programs/${slug}`)}
            className="text-xs text-amber-400 hover:underline flex items-center gap-1 shrink-0"
          >
            <ChevronLeft className="h-4 w-4" /> Back to Course
          </button>
          <span className="text-[#1A373E] hidden sm:inline">|</span>
          <h1 className="font-serif text-sm sm:text-base font-bold text-white truncate hidden sm:block">
            {courseTitle}
          </h1>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="hidden md:flex items-center gap-2 text-xs text-[#8D9FA4]">
            <span>{courseProgressPct}% complete</span>
          </div>

          <Button
            variant="outline"
            size="sm"
            type="button"
            onClick={() => prevLesson && navigate(`/courses/${slug}/watch/${prevLesson.id}`)}
            disabled={!prevLesson}
            className="text-xs gap-1"
          >
            <ChevronLeft className="h-3.5 w-3.5" /> <span className="hidden sm:inline">Previous</span>
          </Button>
          <Button
            variant="outline"
            size="sm"
            type="button"
            onClick={() => nextLesson && navigate(`/courses/${slug}/watch/${nextLesson.id}`)}
            disabled={!nextLesson}
            className="text-xs gap-1"
          >
            <span className="hidden sm:inline">Next</span> <ChevronRight className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="secondary"
            size="sm"
            type="button"
            onClick={() => setMobileCurriculumOpen(true)}
            className="lg:hidden text-xs gap-1"
            aria-label="Open curriculum"
          >
            <Menu className="h-3.5 w-3.5" /> Curriculum
          </Button>
        </div>
      </div>

      {/* Main Watch Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Player & Lesson Notes (8 cols) */}
        <div className="lg:col-span-8 space-y-5">
          {isOffline && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200 flex items-center gap-2">
              <WifiOff className="h-4 w-4 shrink-0" />
              <span>You appear offline. Playback will resume automatically once your connection returns.</span>
            </div>
          )}

          {streamErrorBanner && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-950/30 p-3 text-xs text-rose-200 flex items-center justify-between gap-3">
              <span>{streamErrorBanner}</span>
              <Button variant="outline" size="sm" onClick={initPlaybackSession} className="shrink-0">
                <RefreshCw className="h-3.5 w-3.5 mr-1" /> Retry Stream
              </Button>
            </div>
          )}

          {/* Video Container */}
          <div
            ref={playerContainerRef}
            onMouseMove={handleMouseMove}
            onContextMenu={(e) => e.preventDefault()}
            className="relative aspect-video w-full rounded-2xl bg-black border border-[#1A373E] overflow-hidden shadow-2xl group select-none"
          >
            <video
              ref={attachVideo}
              playsInline
              crossOrigin="anonymous"
              poster={coursePosterUrl}
              controlsList="nodownload noplaybackrate"
              disablePictureInPicture
              disableRemotePlayback
              x-webkit-airplay="deny"
              onContextMenu={(e) => e.preventDefault()}
              onWaiting={() => setIsBuffering(true)}
              onCanPlay={() => setIsBuffering(false)}
              onPlaying={() => {
                setIsBuffering(false);
                setIsPlaying(true);
              }}
              onTimeUpdate={() => {
                if (!videoRef.current) return;
                setCurrentTime(videoRef.current.currentTime);
                const buf = videoRef.current.buffered;
                if (buf && buf.length > 0) {
                  setBufferedEnd(buf.end(buf.length - 1));
                }
              }}
              onDurationChange={() => {
                if (videoRef.current && Number.isFinite(videoRef.current.duration)) {
                  setDuration(videoRef.current.duration);
                }
              }}
              onPlay={() => {
                setIsPlaying(true);
                pausedSinceMsRef.current = null;
              }}
              onPause={() => setIsPlaying(false)}
              onEnded={() => {
                setIsPlaying(false);
                void runHeartbeatNow();
                if (nextLesson && !autoplayCancelled) {
                  setAutoplayCountdown(5);
                }
              }}
              onClick={togglePlay}
              className="h-full w-full object-contain cursor-pointer"
            >
              {subtitlesList.map((sub, idx) => (
                <track
                  key={sub.id || idx}
                  kind="subtitles"
                  label={sub.label}
                  srcLang={sub.language}
                  src={sub.url || sub.src}
                />
              ))}
            </video>

            {/* Buffering Spinner */}
            {isBuffering && !stopReason && !tamperDetected && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/30 z-10">
                <Loader2 className="h-10 w-10 animate-spin text-amber-400" />
              </div>
            )}

            {/* Moving DOM-Protected Student Watermark (inside fullscreen container) */}
            {sessionData?.watermark?.enabled && (
              <div
                ref={watermarkRef}
                data-testid="player-watermark"
                style={{
                  top: watermarkPos.top,
                  left: watermarkPos.left,
                  opacity: sessionData.watermark.opacity || 0.35,
                  transition: 'top 1.4s ease-in-out, left 1.4s ease-in-out',
                }}
                className="absolute pointer-events-none select-none font-mono text-[11px] sm:text-xs text-white/95 drop-shadow-md tracking-wide bg-black/30 px-2.5 py-1 rounded border border-white/15 z-20"
              >
                {sessionData.watermark.text}
              </div>
            )}

            {/* Autoplay Next Lesson Countdown Overlay */}
            {autoplayCountdown !== null && nextLesson && !stopReason && !tamperDetected && (
              <div className="absolute inset-0 bg-black/80 backdrop-blur-sm z-30 flex flex-col items-center justify-center p-6 text-center space-y-4">
                <span className="text-[11px] uppercase tracking-wider font-bold text-amber-400">
                  Up Next in {autoplayCountdown}s
                </span>
                <h3 className="font-serif text-lg sm:text-xl font-bold text-white max-w-md">
                  {nextLesson.title}
                </h3>
                <div className="flex items-center gap-3">
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      setAutoplayCountdown(null);
                      navigate(`/courses/${slug}/watch/${nextLesson.id}`);
                    }}
                  >
                    Play Next Now
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setAutoplayCancelled(true);
                      setAutoplayCountdown(null);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {/* Concurrent Stream / Access Ended / Timeout Stop Overlay */}
            {stopReason && (
              <div className="absolute inset-0 bg-black/90 backdrop-blur-md z-30 flex flex-col items-center justify-center p-6 text-center space-y-4">
                <AlertTriangle className="h-11 w-11 text-amber-500" />
                <div className="space-y-1.5 max-w-md">
                  <h3 className="font-serif text-lg font-bold text-white">
                    {stopReason === 'ended_by_new_stream'
                      ? 'Playback Started Elsewhere'
                      : stopReason === 'timeout'
                      ? 'Playback Timed Out'
                      : 'Access Ended'}
                  </h3>
                  <p className="text-xs text-[#A0B1B5] leading-relaxed">
                    {stopReason === 'ended_by_new_stream'
                      ? 'You started this course on another device. Press Play here to continue.'
                      : stopReason === 'timeout'
                      ? 'Playback paused after inactivity. Press Play to continue.'
                      : 'Your access to this course has ended.'}
                  </p>
                </div>
                {(stopReason === 'ended_by_new_stream' || stopReason === 'timeout') && (
                  <Button variant="primary" size="sm" onClick={initPlaybackSession}>
                    <Play className="h-3.5 w-3.5 mr-1.5 fill-black" /> Play
                  </Button>
                )}
              </div>
            )}

            {/* Watermark Tamper Pause Overlay */}
            {tamperDetected && (
              <div className="absolute inset-0 bg-red-950/90 backdrop-blur-md z-40 flex flex-col items-center justify-center p-6 text-center space-y-4">
                <AlertTriangle className="h-11 w-11 text-red-400" />
                <div className="space-y-1 max-w-md">
                  <h3 className="font-serif text-lg font-bold text-white">
                    Playback Paused
                  </h3>
                  <p className="text-xs text-red-200 leading-relaxed">
                    Playback paused. Please keep the watermark visible.
                  </p>
                </div>
                <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
                  Reload Player
                </Button>
              </div>
            )}

            {/* Custom Controls Bar */}
            <div
              className={`absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/90 via-black/65 to-transparent p-3 sm:p-4 space-y-2 z-20 transition-opacity duration-200 ${
                showControls || !isPlaying ? 'opacity-100' : 'opacity-0 pointer-events-none'
              }`}
            >
              {/* Seek Bar with Buffered Progress */}
              <div className="relative h-4 flex items-center">
                <div className="absolute inset-x-0 h-1 rounded-lg bg-white/20 overflow-hidden pointer-events-none">
                  <div
                    className="h-full bg-white/35 transition-all"
                    style={{ width: duration > 0 ? `${Math.min(100, (bufferedEnd / duration) * 100)}%` : '0%' }}
                  />
                  <div
                    className="h-full bg-amber-500 -mt-1"
                    style={{ width: duration > 0 ? `${Math.min(100, (currentTime / duration) * 100)}%` : '0%' }}
                  />
                </div>
                <input
                  type="range"
                  aria-label="Seek video position"
                  min="0"
                  max={duration || 0}
                  value={currentTime}
                  onChange={handleSeek}
                  className="relative w-full h-1.5 appearance-none bg-transparent accent-amber-500 cursor-pointer"
                />
              </div>

              <div className="flex items-center justify-between gap-2 text-white">
                {/* Left transport controls */}
                <div className="flex items-center gap-1.5 sm:gap-2.5">
                  <button
                    type="button"
                    onClick={togglePlay}
                    aria-label={isPlaying ? 'Pause' : 'Play'}
                    className="p-1.5 hover:text-amber-400 transition-colors"
                  >
                    {isPlaying ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5 fill-white" />}
                  </button>

                  <button
                    type="button"
                    onClick={() => seekRelative(-10)}
                    aria-label="Skip back 10 seconds"
                    className="p-1 hover:text-amber-400 text-xs flex items-center gap-0.5"
                    title="Rewind 10s (J / Left)"
                  >
                    <RotateCcw className="h-4 w-4" />
                    <span className="hidden sm:inline text-[10px]">10</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => seekRelative(10)}
                    aria-label="Skip forward 10 seconds"
                    className="p-1 hover:text-amber-400 text-xs flex items-center gap-0.5"
                    title="Forward 10s (L / Right)"
                  >
                    <RotateCw className="h-4 w-4" />
                    <span className="hidden sm:inline text-[10px]">10</span>
                  </button>

                  {/* Volume + Slider */}
                  <div className="flex items-center gap-1.5 ml-1">
                    <button
                      type="button"
                      onClick={toggleMute}
                      aria-label={isMuted ? 'Unmute' : 'Mute'}
                      className="p-1 hover:text-amber-400"
                    >
                      {isMuted || volume === 0 ? (
                        <VolumeX className="h-4 w-4" />
                      ) : (
                        <Volume2 className="h-4 w-4" />
                      )}
                    </button>
                    <input
                      type="range"
                      aria-label="Volume"
                      min="0"
                      max="1"
                      step="0.05"
                      value={isMuted ? 0 : volume}
                      onChange={(e) => handleVolumeChange(parseFloat(e.target.value))}
                      className="hidden sm:block w-16 h-1 accent-amber-500 cursor-pointer"
                    />
                  </div>

                  <span className="text-[11px] font-mono text-[#E1E8EA] ml-1.5">
                    {formatTime(currentTime)} / {formatTime(duration)}
                  </span>
                </div>

                {/* Right settings & fullscreen */}
                <div className="flex items-center gap-1.5 relative">
                  {subtitlesList.length > 0 && (
                    <button
                      type="button"
                      onClick={toggleCaptionsShortcut}
                      aria-label="Toggle captions"
                      title="Toggle Subtitles (c)"
                      className={`p-1.5 rounded hover:bg-white/10 transition-colors ${
                        activeSubtitle >= 0 ? 'text-amber-400' : 'text-white/80'
                      }`}
                    >
                      <Subtitles className="h-4 w-4" />
                    </button>
                  )}

                  <span className="text-[11px] font-mono text-[#A0B1B5] hidden sm:inline px-1">
                    {playbackRate}x
                  </span>

                  <button
                    type="button"
                    onClick={() => setShowSettingsMenu(!showSettingsMenu)}
                    aria-label="Player settings"
                    className="p-1.5 hover:text-amber-400 transition-colors"
                  >
                    <Settings className="h-4 w-4" />
                  </button>

                  {showSettingsMenu && (
                    <div className="absolute bottom-11 right-0 w-52 max-h-[145px] sm:max-h-72 overflow-y-auto rounded-xl border border-[#1A373E] bg-[#081619]/95 backdrop-blur-md p-2.5 sm:p-3 shadow-2xl space-y-3 z-40">
                      {/* Speed */}
                      <div className="space-y-1">
                        <span className="text-[10px] uppercase font-bold text-[#8D9FA4] tracking-wider block">
                          Speed
                        </span>
                        <div className="grid grid-cols-4 gap-1">
                          {SPEED_OPTIONS.map((rate) => (
                            <button
                              key={rate}
                              type="button"
                              onClick={() => changePlaybackRate(rate)}
                              className={`px-1.5 py-1 rounded text-[11px] font-mono ${
                                playbackRate === rate
                                  ? 'bg-amber-500 text-black font-bold'
                                  : 'bg-[#040C0E] text-[#8D9FA4] hover:text-white'
                              }`}
                            >
                              {rate}x
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Quality */}
                      {qualities.length > 0 && (
                        <div className="space-y-1 border-t border-[#1A373E] pt-2">
                          <span className="text-[10px] uppercase font-bold text-[#8D9FA4] tracking-wider block">
                            Quality
                          </span>
                          <div className="space-y-1 max-h-32 overflow-y-auto">
                            <button
                              type="button"
                              onClick={() => changeQuality(-1)}
                              className={`w-full text-left px-2 py-1 rounded text-[11px] ${
                                currentQuality === -1
                                  ? 'bg-amber-500/20 text-amber-300 font-semibold'
                                  : 'text-[#8D9FA4] hover:bg-[#1A373E]'
                              }`}
                            >
                              Auto
                            </button>
                            {qualities.map((q) => (
                              <button
                                key={q.id}
                                type="button"
                                onClick={() => changeQuality(q.id)}
                                className={`w-full text-left px-2 py-1 rounded text-[11px] ${
                                  currentQuality === q.id
                                    ? 'bg-amber-500/20 text-amber-300 font-semibold'
                                    : 'text-[#8D9FA4] hover:bg-[#1A373E]'
                                }`}
                              >
                                {q.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Captions */}
                      {subtitlesList.length > 0 && (
                        <div className="space-y-1 border-t border-[#1A373E] pt-2">
                          <span className="text-[10px] uppercase font-bold text-[#8D9FA4] tracking-wider block">
                            Captions (c)
                          </span>
                          <div className="space-y-1">
                            <button
                              type="button"
                              onClick={() => changeSubtitle(-1)}
                              className={`w-full text-left px-2 py-1 rounded text-[11px] ${
                                activeSubtitle === -1
                                  ? 'bg-amber-500/20 text-amber-300 font-semibold'
                                  : 'text-[#8D9FA4] hover:bg-[#1A373E]'
                              }`}
                            >
                              Off
                            </button>
                            {subtitlesList.map((sub, idx) => (
                              <button
                                key={sub.id || idx}
                                type="button"
                                onClick={() => changeSubtitle(idx)}
                                className={`w-full text-left px-2 py-1 rounded text-[11px] ${
                                  activeSubtitle === idx
                                    ? 'bg-amber-500/20 text-amber-300 font-semibold'
                                    : 'text-[#8D9FA4] hover:bg-[#1A373E]'
                                }`}
                              >
                                {sub.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={toggleFullscreen}
                    aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                    className="p-1.5 hover:text-amber-400 transition-colors"
                  >
                    {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Lesson Header & Completion Status */}
          <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono text-xs text-amber-400 font-bold">
                    {currentLesson?.is_free_preview ? 'FREE PREVIEW' : 'LESSON'}
                  </span>
                  {isLessonCompleted && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 px-2.5 py-0.5 text-[10px] font-bold text-emerald-400">
                      <CheckCircle2 className="h-3 w-3" /> Completed
                    </span>
                  )}
                </div>
                <h2 className="font-serif text-xl sm:text-2xl font-bold text-white">
                  {currentLesson?.title || 'Lesson'}
                </h2>
              </div>
            </div>

            {/* Notes & Resources Tabs */}
            <div className="flex border-b border-[#1A373E] gap-4 pt-1">
              <button
                type="button"
                onClick={() => setActiveTab('overview')}
                className={`pb-2.5 text-xs font-semibold flex items-center gap-1.5 border-b-2 transition-colors ${
                  activeTab === 'overview'
                    ? 'border-amber-500 text-amber-400'
                    : 'border-transparent text-[#8D9FA4] hover:text-white'
                }`}
              >
                <FileText className="h-4 w-4" />
                <span>Notes &amp; Overview</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('resources')}
                className={`pb-2.5 text-xs font-semibold flex items-center gap-1.5 border-b-2 transition-colors ${
                  activeTab === 'resources'
                    ? 'border-amber-500 text-amber-400'
                    : 'border-transparent text-[#8D9FA4] hover:text-white'
                }`}
              >
                <Download className="h-4 w-4" />
                <span>Attachments ({attachments.length})</span>
              </button>
            </div>

            {activeTab === 'overview' && (
              <div className="text-xs text-[#A0B1B5] leading-relaxed whitespace-pre-wrap">
                {currentLesson?.body || currentLesson?.description ? (
                  <p>{currentLesson.body || currentLesson.description}</p>
                ) : (
                  <p className="italic text-[#556B71]">No lesson notes provided.</p>
                )}
              </div>
            )}

            {activeTab === 'resources' && (
              <div className="space-y-2">
                {attachmentError && (
                  <div className="rounded-lg border border-rose-500/30 bg-rose-950/20 p-2.5 text-xs text-rose-300">
                    {attachmentError}
                  </div>
                )}
                {attachments.length === 0 ? (
                  <p className="text-xs text-[#556B71] italic">No downloadable attachments for this lesson.</p>
                ) : (
                  attachments.map((att, idx) => {
                    const byteSize = att.size_bytes ?? att.size ?? 0;
                    const attKey = att.id || `${idx}`;
                    return (
                      <div
                        key={attKey}
                        className="flex items-center justify-between rounded-xl border border-[#1A373E] bg-[#040C0E] p-3 text-xs"
                      >
                        <div className="space-y-0.5 min-w-0">
                          <span className="font-semibold text-white block truncate">{att.name}</span>
                          {byteSize > 0 && (
                            <span className="text-[10px] text-[#8D9FA4]">
                              {(byteSize / 1024 / 1024).toFixed(2)} MB
                            </span>
                          )}
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={downloadingAttKey === attKey}
                          onClick={() => handleDownloadAttachment(att, idx)}
                          className="shrink-0"
                        >
                          <Download className="h-3.5 w-3.5 mr-1.5" />
                          {downloadingAttKey === attKey ? 'Preparing...' : 'Download'}
                        </Button>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </div>

        {/* Desktop Curriculum Sidebar (4 cols) */}
        <aside className="hidden lg:block lg:col-span-4 rounded-2xl border border-[#1A373E] bg-[#081619] overflow-hidden max-h-[760px]">
          {renderCurriculumSidebar()}
        </aside>
      </div>

      {/* Mobile Curriculum Slide-Over Drawer (< lg) */}
      <Drawer open={mobileCurriculumOpen} onOpenChange={setMobileCurriculumOpen}>
        <DrawerContent className="bg-[#081619] border-l border-[#1A373E] text-white p-0 max-w-sm">
          <DrawerHeader className="sr-only">
            <DrawerTitle>Course Curriculum</DrawerTitle>
          </DrawerHeader>
          <div className="flex items-center justify-end p-2 border-b border-[#1A373E]">
            <button
              type="button"
              onClick={() => setMobileCurriculumOpen(false)}
              className="p-1.5 text-[#8D9FA4] hover:text-white"
              aria-label="Close curriculum drawer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {renderCurriculumSidebar(() => setMobileCurriculumOpen(false))}
        </DrawerContent>
      </Drawer>
    </div>
  );
};

export default CourseWatchPage;
