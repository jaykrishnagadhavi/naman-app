import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  useAuth,
  Button,
  Badge,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
  ImageUploader,
  CATEGORY_LABELS,
  PillarCategory,
} from '@abrainoconscious/ui';
import {
  ProgramRow,
  ImageSrcSetMap,
} from '@abrainoconscious/shared';
import {
  Video,
  Plus,
  Search,
  Grid,
  List,
  AlertTriangle,
  CheckCircle2,
  Clock,
  BookOpen,
  ArrowRight,
  Edit,
  Loader2,
  Film,
  Sparkles,
  RefreshCw,
} from 'lucide-react';
import { AdminCoursePublishChecklistModal } from '../components/AdminCoursePublishChecklistModal';

interface CourseWithCurriculum extends ProgramRow {
  course_sections?: {
    id: string;
    title: string;
    release_mode?: string;
    release_at?: string | null;
    lessons: {
      id: string;
      title: string;
      duration_seconds: number;
      is_published: boolean;
      type: string;
      release_mode?: string;
      release_at?: string | null;
      videos?:
        | {
            id: string;
            status: string;
            duration_seconds: number;
            error?: string | null;
          }
        | {
            id: string;
            status: string;
            duration_seconds: number;
            error?: string | null;
          }[]
        | null;
    }[];
  }[];
}

async function findNextFreeSlug(supabaseClient: any, baseSlug: string): Promise<string> {
  const cleanBase =
    baseSlug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)+/g, '') || 'course';

  const { data, error } = await supabaseClient
    .from('programs')
    .select('slug')
    .ilike('slug', `${cleanBase}%`);

  if (error || !data) {
    return `${cleanBase}-${Date.now().toString().slice(-4)}`;
  }

  const existingSlugs = new Set(data.map((d: any) => String(d.slug).toLowerCase()));
  if (!existingSlugs.has(cleanBase)) {
    return cleanBase;
  }

  let counter = 2;
  while (existingSlugs.has(`${cleanBase}-${counter}`)) {
    counter++;
  }
  return `${cleanBase}-${counter}`;
}

export const AdminCoursesPage: React.FC = () => {
  const navigate = useNavigate();
  const { supabase } = useAuth();

  const [courses, setCourses] = useState<CourseWithCurriculum[]>([]);
  const [loading, setLoading] = useState(true);
  const [queryError, setQueryError] = useState<{
    message: string;
    code?: string;
    details?: string;
    hint?: string;
  } | null>(null);
  const [showQueryErrorDetails, setShowQueryErrorDetails] = useState(false);

  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [needsAttentionOnly, setNeedsAttentionOnly] = useState(false);
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');

  // Create Course Modal State
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createProgramId, setCreateProgramId] = useState<string>(() => crypto.randomUUID());
  const [newTitle, setNewTitle] = useState('');
  const [newSlug, setNewSlug] = useState('');
  const [newCategory, setNewCategory] = useState<PillarCategory>('emotional');
  const [newShortDesc, setNewShortDesc] = useState('');
  const [newPriceINR, setNewPriceINR] = useState('1999');
  interface CreateCourseErrorDetails {
    message: string;
    code?: string;
    details?: string;
    hint?: string;
    suggestedSlug?: string;
  }
  const [createError, setCreateError] = useState<CreateCourseErrorDetails | null>(null);
  const [showErrorDetails, setShowErrorDetails] = useState(false);

  // Optional course visuals for creation
  const [createThumbnailUrl, setCreateThumbnailUrl] = useState('');
  const [createThumbnailAlt, setCreateThumbnailAlt] = useState('');
  const [createThumbnailSrcset, setCreateThumbnailSrcset] = useState<ImageSrcSetMap | null>(null);

  const [createPosterUrl, setCreatePosterUrl] = useState('');
  const [createPosterAlt, setCreatePosterAlt] = useState('');
  const [createPosterSrcset, setCreatePosterSrcset] = useState<ImageSrcSetMap | null>(null);

  const [createCoverUrl, setCreateCoverUrl] = useState('');
  const [createCoverAlt, setCreateCoverAlt] = useState('');
  const [createCoverSrcset, setCreateCoverSrcset] = useState<ImageSrcSetMap | null>(null);

  // Checklist modal state
  const [checklistCourse, setChecklistCourse] = useState<CourseWithCurriculum | null>(null);

  const fetchCourses = useCallback(async () => {
    setLoading(true);
    setQueryError(null);
    try {
      const { data, error } = await supabase
        .from('programs')
        .select(`
          *,
          course_sections (
            id,
            title,
            release_mode,
            release_at,
            lessons (
              id,
              title,
              duration_seconds,
              is_published,
              type,
              release_mode,
              release_at,
              videos (
                id,
                status,
                duration_seconds,
                error
              )
            )
          )
        `)
        .eq('type', 'course')
        .is('deleted_at', null)
        .order('created_at', { ascending: false });

      if (error) {
        setQueryError({
          code: error.code,
          message: error.message,
          details: error.details,
          hint: error.hint,
        });
        setCourses([]);
      } else {
        setCourses((data as unknown as CourseWithCurriculum[]) || []);
      }
    } catch (err: unknown) {
      console.error('Failed to fetch courses:', err);
      const postgrestErr = err as { message?: string; code?: string; details?: string; hint?: string };
      setQueryError({
        message: postgrestErr?.message || (err instanceof Error ? err.message : 'Failed to fetch courses'),
        code: postgrestErr?.code,
        details: postgrestErr?.details,
        hint: postgrestErr?.hint,
      });
      setCourses([]);
    } finally {
      setLoading(false);
    }
  }, [supabase]);

  useEffect(() => {
    fetchCourses();
  }, [fetchCourses]);

  // Compute stats helper
  const getCourseMetrics = (course: CourseWithCurriculum) => {
    const sections = course.course_sections || [];
    const allLessons = sections.flatMap((s) => s.lessons || []);
    const publishedLessons = allLessons.filter((l) => l.is_published);

    const lessonsWithVideos = allLessons.filter((l) => {
      const vid = Array.isArray(l.videos) ? l.videos[0] : l.videos;
      return Boolean(vid);
    });

    const totalDurationSeconds = allLessons.reduce((acc, l) => {
      const vid = Array.isArray(l.videos) ? l.videos[0] : l.videos;
      const dur = l.duration_seconds || vid?.duration_seconds || 0;
      return acc + dur;
    }, 0);

    const hours = Math.floor(totalDurationSeconds / 3600);
    const minutes = Math.floor((totalDurationSeconds % 3600) / 60);
    const durationFormatted = hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;

    const failedVideos = lessonsWithVideos.filter((l) => {
      const vid = Array.isArray(l.videos) ? l.videos[0] : l.videos;
      return vid?.status === 'failed';
    });
    const processingVideos = lessonsWithVideos.filter((l) => {
      const vid = Array.isArray(l.videos) ? l.videos[0] : l.videos;
      return vid?.status === 'processing' || vid?.status === 'queued' || vid?.status === 'transcoding';
    });
    const readyVideos = lessonsWithVideos.filter((l) => {
      const vid = Array.isArray(l.videos) ? l.videos[0] : l.videos;
      return vid?.status === 'ready';
    });

    const issues: string[] = [];
    if (failedVideos.length > 0) {
      issues.push(`${failedVideos.length} video(s) failed transcode`);
    }
    if (course.status === 'published' && publishedLessons.length === 0) {
      issues.push('Published but has 0 published lessons');
    }
    if (!course.thumbnail_url || !course.poster_image_url) {
      if (!course.thumbnail_url && !course.poster_image_url) {
        issues.push('Missing course thumbnail (16:9) and poster (2:3)');
      } else if (!course.thumbnail_url) {
        issues.push('Missing course thumbnail (16:9)');
      } else {
        issues.push('Missing streaming poster (2:3)');
      }
    }

    const needsAttention = issues.length > 0;

    return {
      sectionCount: sections.length,
      lessonCount: allLessons.length,
      publishedCount: publishedLessons.length,
      videoCount: lessonsWithVideos.length,
      readyVideoCount: readyVideos.length,
      processingVideoCount: processingVideos.length,
      failedVideoCount: failedVideos.length,
      durationFormatted,
      issues,
      needsAttention,
    };
  };

  // Filtered courses
  const filteredCourses = useMemo(() => {
    return courses.filter((c) => {
      if (search.trim() && !c.title.toLowerCase().includes(search.toLowerCase().trim())) {
        return false;
      }
      if (categoryFilter !== 'all' && c.category !== categoryFilter) {
        return false;
      }
      if (statusFilter !== 'all' && c.status !== statusFilter) {
        return false;
      }
      if (needsAttentionOnly) {
        const { needsAttention } = getCourseMetrics(c);
        if (!needsAttention) return false;
      }
      return true;
    });
  }, [courses, search, categoryFilter, statusFilter, needsAttentionOnly]);

  const handleCreateCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;

    setCreating(true);
    setCreateError(null);
    setShowErrorDetails(false);
    const slugVal =
      newSlug.trim() ||
      newTitle
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)+/g, '');

    try {
      const pricePaise = Math.round((parseFloat(newPriceINR) || 0) * 100);

      // Robust payload: draft courses omit unset image fields or send clean nulls
      const insertPayload: Record<string, any> = {
        id: createProgramId,
        title: newTitle.trim(),
        slug: slugVal,
        type: 'course',
        category: newCategory,
        description: newShortDesc.trim() || newTitle.trim(),
        short_description: newShortDesc.trim() || newTitle.trim(),
        price_paise: pricePaise,
        status: 'draft',
        sort_order: courses.length,
      };

      if (createThumbnailUrl.trim()) {
        insertPayload.thumbnail_url = createThumbnailUrl.trim();
        insertPayload.thumbnail_alt = createThumbnailAlt.trim() || null;
        if (createThumbnailSrcset && Object.keys(createThumbnailSrcset).length > 0) {
          insertPayload.thumbnail_srcset = createThumbnailSrcset;
        }
      }

      if (createPosterUrl.trim()) {
        insertPayload.poster_image_url = createPosterUrl.trim();
        insertPayload.poster_image_alt = createPosterAlt.trim() || null;
        if (createPosterSrcset && Object.keys(createPosterSrcset).length > 0) {
          insertPayload.poster_srcset = createPosterSrcset;
        }
      }

      if (createCoverUrl.trim()) {
        insertPayload.cover_image_url = createCoverUrl.trim();
        insertPayload.cover_image_alt = createCoverAlt.trim() || null;
        if (createCoverSrcset && Object.keys(createCoverSrcset).length > 0) {
          insertPayload.cover_srcset = createCoverSrcset;
        }
      }

      const { data, error } = await supabase
        .from('programs')
        .insert(insertPayload)
        .select()
        .single();

      if (error) throw error;

      // Close modal and navigate immediately to course builder!
      setCreateModalOpen(false);
      navigate(`/courses/${data.id}/content`);
    } catch (err: unknown) {
      console.error('Failed to create course:', err);
      const postgrestErr = err as { message?: string; code?: string; details?: string; hint?: string; status?: number };
      const isUniqueSlug =
        postgrestErr?.code === '23505' ||
        postgrestErr?.status === 409 ||
        (postgrestErr?.message &&
          (postgrestErr.message.includes('programs_slug_key') ||
            postgrestErr.message.includes('unique constraint') ||
            postgrestErr.message.includes('slug')));

      let suggestedSlug: string | undefined;
      let friendlyMessage = postgrestErr?.message || (err instanceof Error ? err.message : 'Failed to create course');

      if (isUniqueSlug) {
        suggestedSlug = await findNextFreeSlug(supabase, slugVal);
        friendlyMessage = `The URL slug "${slugVal}" is already in use by another course.`;
      }

      // Cleanup any pre-uploaded images to maintain atomicity (leave nothing behind)
      if (createThumbnailUrl || createPosterUrl || createCoverUrl) {
        try {
          const { data: files } = await supabase.storage.from('program-images').list(`programs/${createProgramId}`);
          if (files && files.length > 0) {
            const paths = files.map((f: any) => `programs/${createProgramId}/${f.name}`);
            await supabase.storage.from('program-images').remove(paths);
          }
        } catch {
          // ignore cleanup errors
        }
      }

      // Refresh creation ID so the next attempt starts cleanly
      setCreateProgramId(crypto.randomUUID());

      setCreateError({
        message: friendlyMessage,
        code: postgrestErr?.code,
        details: postgrestErr?.details,
        hint: postgrestErr?.hint,
        suggestedSlug,
      });
      setShowErrorDetails(false);
    } finally {
      setCreating(false);
    }
  };

  const handleTogglePublish = async (targetStatus: 'published' | 'draft') => {
    if (!checklistCourse) return;
    const { error } = await supabase
      .from('programs')
      .update({ status: targetStatus, updated_at: new Date().toISOString() })
      .eq('id', checklistCourse.id);

    if (error) throw error;
    await fetchCourses();
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="font-serif text-2xl font-bold text-white">Video Courses</h1>
            <Badge variant="amber">Step 10</Badge>
          </div>
          <p className="text-xs text-[#8D9FA4]">
            Pre-recorded video curriculum builder, self-hosted encrypted HLS delivery, and drip scheduling.
          </p>
        </div>

        <Button
          size="sm"
          variant="primary"
          onClick={() => {
            setCreateProgramId(crypto.randomUUID());
            setNewTitle('');
            setNewSlug('');
            setNewShortDesc('');
            setNewPriceINR('1999');
            setCreateThumbnailUrl('');
            setCreateThumbnailAlt('');
            setCreateThumbnailSrcset(null);
            setCreatePosterUrl('');
            setCreatePosterAlt('');
            setCreatePosterSrcset(null);
            setCreateCoverUrl('');
            setCreateCoverAlt('');
            setCreateCoverSrcset(null);
            setCreateError(null);
            setShowErrorDetails(false);
            setCreateModalOpen(true);
          }}
          className="gap-1.5 shrink-0"
        >
          <Plus className="h-4 w-4" /> Create Course
        </Button>
      </div>

      {/* Filter and Search Bar */}
      <div className="flex flex-col gap-3 rounded-2xl border border-[#1A373E] bg-[#081619] p-4 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-1 flex-wrap items-center gap-2.5">
          {/* Search */}
          <div className="relative min-w-[220px] flex-1">
            <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-[#8D9FA4]" />
            <input
              type="text"
              placeholder="Search courses..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] pl-9 pr-3 py-1.5 text-xs text-white placeholder-[#8D9FA4]/50 focus:border-amber-500 focus:outline-none"
            />
          </div>

          {/* Category Filter */}
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
          >
            <option value="all">All Categories</option>
            <option value="emotional">Emotional Resilience</option>
            <option value="mental">Mental Clarity</option>
            <option value="academic">Academic Mastery</option>
            <option value="personal">Personal Momentum</option>
          </select>

          {/* Status Filter */}
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
          >
            <option value="all">All Statuses</option>
            <option value="draft">Draft</option>
            <option value="published">Published</option>
            <option value="archived">Archived</option>
          </select>

          {/* Needs Attention Toggle */}
          <button
            type="button"
            onClick={() => setNeedsAttentionOnly(!needsAttentionOnly)}
            className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs transition-colors ${
              needsAttentionOnly
                ? 'border-amber-500 bg-amber-500/10 text-amber-400 font-semibold'
                : 'border-[#1A373E] bg-[#040C0E] text-[#8D9FA4] hover:text-white'
            }`}
          >
            <AlertTriangle className="h-3.5 w-3.5" />
            Needs Attention
          </button>
        </div>

        {/* View Mode Toggle */}
        <div className="flex items-center gap-1 self-end md:self-auto border border-[#1A373E] rounded-xl p-0.5 bg-[#040C0E]">
          <button
            type="button"
            onClick={() => setViewMode('grid')}
            className={`p-1.5 rounded-lg text-xs ${
              viewMode === 'grid' ? 'bg-[#081619] text-amber-500 font-semibold' : 'text-[#8D9FA4]'
            }`}
            title="Grid view"
          >
            <Grid className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setViewMode('table')}
            className={`p-1.5 rounded-lg text-xs ${
              viewMode === 'table' ? 'bg-[#081619] text-amber-500 font-semibold' : 'text-[#8D9FA4]'
            }`}
            title="Table view"
          >
            <List className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Main Content Area */}
      {queryError ? (
        <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex items-center gap-2 text-rose-300 font-serif font-bold text-base">
              <AlertTriangle className="h-5 w-5 text-rose-400 shrink-0" />
              <span>Failed to fetch courses (PostgREST {queryError.code || 'Error'})</span>
            </div>
            <Button size="sm" variant="secondary" onClick={fetchCourses} className="gap-1.5 text-xs self-start sm:self-auto">
              <RefreshCw className="h-3.5 w-3.5" /> Retry Query
            </Button>
          </div>
          <p className="text-xs text-rose-200">{queryError.message}</p>
          {(queryError.details || queryError.hint || queryError.code) && (
            <div className="pt-2 border-t border-rose-500/20">
              <button
                type="button"
                onClick={() => setShowQueryErrorDetails((prev) => !prev)}
                className="text-xs text-rose-300 hover:text-white underline font-mono"
              >
                {showQueryErrorDetails ? 'Hide technical details' : 'Show technical details'}
              </button>
              {showQueryErrorDetails && (
                <div className="mt-2 rounded-lg bg-[#040C0E] border border-rose-500/30 p-3 font-mono text-[11px] text-rose-300 space-y-1">
                  {queryError.code && <div>Error Code: {queryError.code}</div>}
                  {queryError.details && <div>Details: {queryError.details}</div>}
                  {queryError.hint && <div>Hint: {queryError.hint}</div>}
                </div>
              )}
            </div>
          )}
        </div>
      ) : loading ? (
        <div className="flex min-h-[300px] flex-col items-center justify-center gap-2 text-center">
          <Loader2 className="h-8 w-8 animate-spin text-amber-500" />
          <p className="text-xs text-[#8D9FA4]">Loading course library & encoding metrics...</p>
        </div>
      ) : filteredCourses.length === 0 ? (
        <div className="flex min-h-[300px] flex-col items-center justify-center rounded-2xl border border-dashed border-[#1A373E] bg-[#081619]/50 p-8 text-center">
          <Video className="h-10 w-10 text-[#8D9FA4] mb-3" />
          <h3 className="font-serif text-base font-semibold text-white">No Video Courses Found</h3>
          <p className="text-xs text-[#8D9FA4] max-w-sm mt-1 mb-4">
            {search || categoryFilter !== 'all' || statusFilter !== 'all' || needsAttentionOnly
              ? 'No courses match the active filters. Try clearing filters.'
              : 'Create your first pre-recorded video course with encrypted streaming curriculum.'}
          </p>
          <Button
            size="sm"
            variant="primary"
            onClick={() => {
              setCreateProgramId(crypto.randomUUID());
              setNewTitle('');
              setNewSlug('');
              setNewShortDesc('');
              setNewPriceINR('1999');
              setCreateThumbnailUrl('');
              setCreateThumbnailAlt('');
              setCreateThumbnailSrcset(null);
              setCreatePosterUrl('');
              setCreatePosterAlt('');
              setCreatePosterSrcset(null);
              setCreateCoverUrl('');
              setCreateCoverAlt('');
              setCreateCoverSrcset(null);
              setCreateError(null);
              setShowErrorDetails(false);
              setCreateModalOpen(true);
            }}
            className="gap-1.5"
          >
            <Plus className="h-4 w-4" /> Create Course
          </Button>
        </div>
      ) : viewMode === 'grid' ? (
        /* Grid View */
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredCourses.map((course) => {
            const metrics = getCourseMetrics(course);
            return (
              <div
                key={course.id}
                className="group flex flex-col justify-between rounded-2xl border border-[#1A373E] bg-[#081619] overflow-hidden hover:border-[#2C525A] transition-all shadow-lg"
              >
                <div>
                  {/* Image / Banner */}
                  <div className="relative aspect-video w-full bg-[#040C0E] overflow-hidden border-b border-[#1A373E]">
                    {course.thumbnail_url || course.cover_image_url ? (
                      <img
                        src={course.thumbnail_url || course.cover_image_url || ''}
                        alt={course.title}
                        className="h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                      />
                    ) : (
                      <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-[#8D9FA4]">
                        <Film className="h-8 w-8 text-[#1A373E]" />
                        <span className="text-[10px]">No Thumbnail</span>
                      </div>
                    )}

                    <div className="absolute top-2 left-2 flex gap-1">
                      <Badge
                        variant={
                          course.status === 'published'
                            ? 'amber'
                            : course.status === 'archived'
                            ? 'neutral'
                            : 'neutral'
                        }
                        size="sm"
                      >
                        {course.status}
                      </Badge>
                      <Badge variant="neutral" size="sm">
                        {CATEGORY_LABELS[course.category as PillarCategory] || course.category}
                      </Badge>
                    </div>

                    {metrics.needsAttention && (
                      <div className="absolute top-2 right-2">
                        <span
                          className="flex items-center gap-1 rounded-full bg-rose-500/90 text-white text-[10px] font-bold px-2 py-0.5 shadow backdrop-blur-sm"
                          title={metrics.issues.join(' • ')}
                        >
                          <AlertTriangle className="h-3 w-3" />
                          Needs Attention
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Body Content */}
                  <div className="p-4 space-y-3">
                    <div>
                      <h3 className="font-serif text-base font-bold text-white group-hover:text-amber-400 transition-colors line-clamp-1">
                        {course.title}
                      </h3>
                      <p className="text-xs text-[#8D9FA4] line-clamp-2 mt-1">
                        {course.short_description || 'No description provided.'}
                      </p>
                    </div>

                    {/* Stats Grid */}
                    <div className="grid grid-cols-2 gap-2 text-xs py-2 border-y border-[#1A373E]/60 text-[#8D9FA4]">
                      <div className="flex items-center gap-1.5">
                        <BookOpen className="h-3.5 w-3.5 text-amber-500" />
                        <span>
                          {metrics.sectionCount} mod • {metrics.lessonCount} lessons
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Clock className="h-3.5 w-3.5 text-amber-500" />
                        <span>{metrics.durationFormatted} runtime</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Video className="h-3.5 w-3.5 text-amber-500" />
                        <span>{metrics.videoCount} video lessons</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {metrics.failedVideoCount > 0 ? (
                          <span className="text-rose-400 font-semibold flex items-center gap-1">
                            <AlertTriangle className="h-3 w-3" /> {metrics.failedVideoCount} failed
                          </span>
                        ) : metrics.processingVideoCount > 0 ? (
                          <span className="text-amber-400 font-semibold flex items-center gap-1 animate-pulse">
                            <Loader2 className="h-3 w-3 animate-spin" /> {metrics.processingVideoCount} transcoding
                          </span>
                        ) : (
                          <span className="text-emerald-400 flex items-center gap-1">
                            <CheckCircle2 className="h-3 w-3" /> {metrics.readyVideoCount}/{metrics.videoCount} Ready
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-white">
                        ₹{(course.price_paise / 100).toLocaleString('en-IN')}
                      </span>
                      <button
                        type="button"
                        onClick={() => setChecklistCourse(course)}
                        className="text-[11px] text-amber-400 hover:underline flex items-center gap-1"
                      >
                        <Sparkles className="h-3 w-3" /> Checklist
                      </button>
                    </div>
                  </div>
                </div>

                {/* Footer Buttons */}
                <div className="p-4 pt-0 flex gap-2">
                  <Button
                    size="sm"
                    variant="primary"
                    className="flex-1 gap-1 text-xs"
                    onClick={() => navigate(`/courses/${course.id}/content`)}
                  >
                    Build Curriculum <ArrowRight className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    className="px-2.5 text-xs"
                    onClick={() => navigate(`/programs/${course.id}`)}
                    title="Edit program details"
                  >
                    <Edit className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* Table View */
        <div className="rounded-2xl border border-[#1A373E] bg-[#081619] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#1A373E] bg-[#040C0E] text-[#8D9FA4]">
                <tr>
                  <th className="px-4 py-3 font-semibold">Course</th>
                  <th className="px-4 py-3 font-semibold">Category</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3 font-semibold">Curriculum</th>
                  <th className="px-4 py-3 font-semibold">Video Encoding</th>
                  <th className="px-4 py-3 font-semibold">Price</th>
                  <th className="px-4 py-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1A373E]/50">
                {filteredCourses.map((course) => {
                  const metrics = getCourseMetrics(course);
                  return (
                    <tr key={course.id} className="hover:bg-[#0E2024]/40 transition-colors">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <div className="h-10 w-14 rounded-lg bg-[#040C0E] overflow-hidden shrink-0 border border-[#1A373E]">
                            {course.thumbnail_url || course.cover_image_url ? (
                              <img
                                src={course.thumbnail_url || course.cover_image_url || ''}
                                alt={course.title}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <div className="h-full w-full flex items-center justify-center text-[#8D9FA4]">
                                <Film className="h-4 w-4" />
                              </div>
                            )}
                          </div>
                          <div>
                            <span className="font-semibold text-white hover:text-amber-400 cursor-pointer" onClick={() => navigate(`/courses/${course.id}/content`)}>
                              {course.title}
                            </span>
                            {metrics.needsAttention && (
                              <p className="text-[10px] text-rose-400 flex items-center gap-1 mt-0.5">
                                <AlertTriangle className="h-2.5 w-2.5" />
                                {metrics.issues[0]}
                              </p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-[#8D9FA4]">
                        {CATEGORY_LABELS[course.category as PillarCategory] || course.category}
                      </td>
                      <td className="px-4 py-3">
                        <Badge
                          variant={
                            course.status === 'published'
                              ? 'amber'
                              : course.status === 'archived'
                              ? 'neutral'
                              : 'neutral'
                          }
                          size="sm"
                        >
                          {course.status}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-[#8D9FA4]">
                        {metrics.sectionCount} mod • {metrics.lessonCount} lessons ({metrics.durationFormatted})
                      </td>
                      <td className="px-4 py-3">
                        {metrics.failedVideoCount > 0 ? (
                          <span className="text-rose-400 font-semibold flex items-center gap-1">
                            <AlertTriangle className="h-3 w-3" /> {metrics.failedVideoCount} failed
                          </span>
                        ) : metrics.processingVideoCount > 0 ? (
                          <span className="text-amber-400 font-semibold flex items-center gap-1 animate-pulse">
                            <Loader2 className="h-3 w-3 animate-spin" /> {metrics.processingVideoCount} processing
                          </span>
                        ) : (
                          <span className="text-emerald-400 flex items-center gap-1">
                            <CheckCircle2 className="h-3 w-3" /> {metrics.readyVideoCount}/{metrics.videoCount} Ready
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-white font-medium">
                        ₹{(course.price_paise / 100).toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex items-center justify-end gap-2">
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => setChecklistCourse(course)}
                            className="text-[11px]"
                          >
                            Checklist
                          </Button>
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => navigate(`/courses/${course.id}/content`)}
                            className="text-[11px]"
                          >
                            Curriculum
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Create Course Modal */}
      <Dialog open={createModalOpen} onOpenChange={setCreateModalOpen}>
        <DialogContent size="lg" className="max-w-3xl bg-[#081619] border-[#1A373E]">
          <form onSubmit={handleCreateCourse}>
            <DialogHeader className="border-b border-[#1A373E] pb-3">
              <DialogTitle className="text-white text-base font-serif flex items-center gap-2">
                <Plus className="h-4 w-4 text-amber-500" /> Create Video Course
              </DialogTitle>
              <DialogDescription className="text-xs text-[#8D9FA4]">
                Create a new modular video curriculum. You can optionally upload course visuals now or set them later in the curriculum builder.
              </DialogDescription>
            </DialogHeader>

            <DialogBody className="space-y-4 py-4 text-xs max-h-[65vh] overflow-y-auto">
              {createError && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-medium">
                      <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0" />
                      <span>{createError.message}</span>
                    </div>
                    {(createError.code || createError.details || createError.hint) && (
                      <button
                        type="button"
                        onClick={() => setShowErrorDetails((prev) => !prev)}
                        className="text-[11px] font-mono text-rose-400 hover:text-rose-200 underline shrink-0 transition-colors"
                      >
                        {showErrorDetails ? 'Hide details' : 'Show details'}
                      </button>
                    )}
                  </div>
                  {createError.suggestedSlug && (
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-rose-500/20">
                      <span className="text-[#8D9FA4]">Suggested available slug:</span>
                      <button
                        type="button"
                        onClick={() => {
                          setNewSlug(createError.suggestedSlug!);
                          setCreateError(null);
                        }}
                        className="rounded bg-amber-500 px-2 py-0.5 font-mono text-[11px] font-bold text-black hover:bg-amber-400 transition-colors"
                      >
                        Use "{createError.suggestedSlug}"
                      </button>
                    </div>
                  )}
                  {showErrorDetails && (createError.code || createError.details || createError.hint) && (
                    <div className="rounded bg-[#040C0E] border border-[#1A373E] p-2 text-[11px] font-mono text-[#8D9FA4] space-y-1 mt-1">
                      {createError.code && (
                        <div>
                          <span className="text-white font-semibold">Postgres Error Code:</span> {createError.code}
                        </div>
                      )}
                      {createError.details && (
                        <div>
                          <span className="text-white font-semibold">Details:</span> {createError.details}
                        </div>
                      )}
                      {createError.hint && (
                        <div>
                          <span className="text-white font-semibold">Hint:</span> {createError.hint}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
              <div>
                <label className="font-semibold text-white block mb-1">Course Title *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Master Your Mindset in 30 Days"
                  value={newTitle}
                  onChange={(e) => {
                    setNewTitle(e.target.value);
                    if (!newSlug) {
                      setNewSlug(
                        e.target.value
                           .toLowerCase()
                          .replace(/[^a-z0-9]+/g, '-')
                          .replace(/(^-|-$)+/g, '')
                      );
                    }
                  }}
                  className="w-full rounded-lg border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="font-semibold text-white block mb-1">Slug *</label>
                  <input
                    type="text"
                    required
                    value={newSlug}
                    onChange={(e) => setNewSlug(e.target.value)}
                    className="w-full rounded-lg border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="font-semibold text-white block mb-1">Pillar Category</label>
                  <select
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value as PillarCategory)}
                    className="w-full rounded-lg border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                  >
                    <option value="emotional">Emotional Resilience</option>
                    <option value="mental">Mental Clarity</option>
                    <option value="academic">Academic Mastery</option>
                    <option value="personal">Personal Momentum</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="font-semibold text-white block mb-1">Price (₹ INR)</label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={newPriceINR}
                  onChange={(e) => setNewPriceINR(e.target.value)}
                  className="w-full rounded-lg border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="font-semibold text-white block mb-1">Short Description</label>
                <textarea
                  rows={2}
                  placeholder="One or two sentences describing what students will achieve..."
                  value={newShortDesc}
                  onChange={(e) => setNewShortDesc(e.target.value)}
                  className="w-full rounded-lg border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                />
              </div>

              {/* Optional Course Visuals in Creation Dialog */}
              <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-4 space-y-4 pt-3">
                <div className="flex items-center justify-between border-b border-[#1A373E]/70 pb-2">
                  <div>
                    <h4 className="font-serif text-xs font-bold text-white flex items-center gap-1.5">
                      <Film className="h-4 w-4 text-amber-500" /> Course Visuals (Optional)
                    </h4>
                    <span className="text-[11px] text-[#8D9FA4]">
                      You can upload now or configure anytime in the Course Builder.
                    </span>
                  </div>
                  <Badge variant="outline" size="sm">Optional</Badge>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Thumbnail */}
                  <div className="space-y-1.5">
                    <span className="font-semibold text-white block text-[11px]">
                      1. Catalog Thumbnail (16:9)
                    </span>
                    <ImageUploader
                      programId={createProgramId}
                      kind="thumbnail"
                      initialRatio="16:9"
                      ratioLocked={true}
                      hideHeader={true}
                      hidePreview={true}
                      autoUploadOnSelect={true}
                      initialAlt={createThumbnailAlt}
                      currentImageUrl={createThumbnailUrl}
                      currentSrcset={createThumbnailSrcset}
                      supabase={supabase}
                      onUploadSuccess={({ primaryUrl, srcset }) => {
                        setCreateThumbnailUrl(primaryUrl);
                        setCreateThumbnailSrcset(srcset);
                      }}
                      onAltChange={setCreateThumbnailAlt}
                      onRemove={() => {
                        setCreateThumbnailUrl('');
                        setCreateThumbnailSrcset(null);
                      }}
                    />
                  </div>

                  {/* Poster */}
                  <div className="space-y-1.5">
                    <span className="font-semibold text-white block text-[11px]">
                      2. Streaming Poster (2:3)
                    </span>
                    <ImageUploader
                      programId={createProgramId}
                      kind="poster"
                      initialRatio="2:3"
                      ratioLocked={true}
                      hideHeader={true}
                      hidePreview={true}
                      autoUploadOnSelect={true}
                      initialAlt={createPosterAlt}
                      currentImageUrl={createPosterUrl}
                      currentSrcset={createPosterSrcset}
                      supabase={supabase}
                      onUploadSuccess={({ primaryUrl, srcset }) => {
                        setCreatePosterUrl(primaryUrl);
                        setCreatePosterSrcset(srcset);
                      }}
                      onAltChange={setCreatePosterAlt}
                      onRemove={() => {
                        setCreatePosterUrl('');
                        setCreatePosterSrcset(null);
                      }}
                    />
                  </div>
                </div>
              </div>
            </DialogBody>

            <DialogFooter className="border-t border-[#1A373E] pt-3 flex justify-between">
              <Button size="sm" variant="secondary" type="button" onClick={() => setCreateModalOpen(false)}>
                Cancel
              </Button>
              <Button size="sm" variant="primary" type="submit" disabled={creating || !newTitle.trim()}>
                {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Create & Open Curriculum'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Publish Checklist Modal */}
      {checklistCourse && (
        <AdminCoursePublishChecklistModal
          program={checklistCourse}
          sections={checklistCourse.course_sections || []}
          isOpen={Boolean(checklistCourse)}
          onClose={() => setChecklistCourse(null)}
          onPublishToggle={handleTogglePublish}
        />
      )}
    </div>
  );
};
