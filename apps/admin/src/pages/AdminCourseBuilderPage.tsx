import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  useAuth,
  Button,
  Badge,
} from '@abrainoconscious/ui';
import {
  ProgramRow,
  convertSrtToVtt,
  validateAttachmentFile,
} from '@abrainoconscious/shared';
import {
  createVideoUploadToken,
  getVideoServiceUrl,
  reprocessVideo,
  createRobustTusUpload,
} from '../lib/video-api';
import { AdminVideoPlayerModal } from '../components/AdminVideoPlayerModal';
import { AdminBulkVideoUploadModal } from '../components/AdminBulkVideoUploadModal';
import { AdminCoursePublishChecklistModal } from '../components/AdminCoursePublishChecklistModal';
import { AdminCourseImagesModal } from '../components/AdminCourseImagesModal';
import {
  ArrowLeft,
  Plus,
  GripVertical,
  ChevronDown,
  ChevronRight,
  Video,
  FileText,
  Volume2,
  HelpCircle,
  FileCheck,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Trash2,
  Play,
  Upload,
  RefreshCw,
  Sparkles,
  Paperclip,
  Subtitles,
  Clock,
  Layers,
  Save,
  Check,
  Image as ImageIcon,
} from 'lucide-react';

export interface VideoData {
  id: string;
  status: 'uploading' | 'queued' | 'transcoding' | 'ready' | 'failed' | 'processing';
  progress?: number;
  duration_seconds: number;
  width?: number;
  height?: number;
  renditions?: any[];
  error?: string | null;
  updated_at?: string;
}

export interface AttachmentItem {
  id: string;
  name: string;
  size: number;
  url: string;
  type: string;
}

export interface SubtitleItem {
  label: string;
  language: string;
  url: string;
}

export interface LessonData {
  id: string;
  program_id?: string;
  section_id: string;
  title: string;
  type: 'video' | 'text' | 'audio' | 'quiz' | 'assignment';
  sort_order: number;
  duration_seconds: number;
  is_free_preview: boolean;
  is_published: boolean;
  release_mode: 'immediate' | 'fixed_date' | 'days_after_enrolment';
  release_at?: string | null;
  release_offset_days?: number | null;
  body?: string | null;
  external_url?: string | null;
  video_id?: string | null;
  video?: VideoData | null;
  subtitles?: SubtitleItem[] | null;
  attachments?: AttachmentItem[] | null;
}

export interface SectionData {
  id: string;
  program_id: string;
  title: string;
  description?: string | null;
  sort_order: number;
  release_mode: 'immediate' | 'fixed_date' | 'days_after_enrolment';
  release_at?: string | null;
  release_offset_days?: number | null;
  lessons: LessonData[];
}

// Sortable Lesson Item Component for Dnd-Kit
const SortableLessonTreeItem: React.FC<{
  lesson: LessonData;
  isSelected: boolean;
  onSelect: () => void;
  onDelete: () => void;
}> = ({ lesson, isSelected, onSelect, onDelete }) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: lesson.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 40 : 1,
    opacity: isDragging ? 0.5 : 1,
  };

  const getIcon = () => {
    switch (lesson.type) {
      case 'video':
        return <Video className="h-3.5 w-3.5 text-amber-400 shrink-0" />;
      case 'audio':
        return <Volume2 className="h-3.5 w-3.5 text-cyan-400 shrink-0" />;
      case 'text':
        return <FileText className="h-3.5 w-3.5 text-emerald-400 shrink-0" />;
      case 'quiz':
        return <HelpCircle className="h-3.5 w-3.5 text-purple-400 shrink-0" />;
      case 'assignment':
        return <FileCheck className="h-3.5 w-3.5 text-blue-400 shrink-0" />;
      default:
        return <FileText className="h-3.5 w-3.5 text-[#8D9FA4] shrink-0" />;
    }
  };

  const effDuration = lesson.video?.duration_seconds || lesson.duration_seconds || 0;
  const minutes = Math.floor(effDuration / 60);
  const seconds = effDuration % 60;
  const durationText = effDuration > 0 ? `${minutes}:${seconds < 10 ? '0' : ''}${seconds}` : null;

  return (
    <div
      ref={setNodeRef}
      style={style}
      onClick={onSelect}
      className={`group flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-xs cursor-pointer border transition-all ${
        isSelected
          ? 'border-amber-500 bg-[#0E2024] text-white shadow'
          : 'border-transparent bg-[#040C0E]/40 text-[#8D9FA4] hover:border-[#1A373E] hover:bg-[#081619] hover:text-white'
      }`}
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label="Drag lesson to reorder"
          className="cursor-grab touch-none p-0.5 text-[#8D9FA4]/60 hover:text-white opacity-0 group-hover:opacity-100 transition-opacity"
          onClick={(e) => e.stopPropagation()}
        >
          <GripVertical className="h-3.5 w-3.5" />
        </button>

        {getIcon()}

        <span className="truncate font-medium">{lesson.title}</span>

        {durationText && (
          <span className="text-[10px] text-[#8D9FA4]/70 shrink-0">{durationText}</span>
        )}
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {lesson.is_free_preview && (
          <span className="rounded bg-amber-500/20 px-1 py-0.2 text-[9px] font-bold text-amber-400">
            Free
          </span>
        )}

        {!lesson.is_published && (
          <span className="rounded bg-black/60 px-1 py-0.2 text-[9px] text-[#8D9FA4]">
            Draft
          </span>
        )}

        {/* Video status indicator */}
        {lesson.type === 'video' && lesson.video && (
          <>
            {lesson.video.status === 'ready' && (
              <span title="Video ready for encrypted streaming">
                <CheckCircle2 className="h-3 w-3 text-emerald-400" />
              </span>
            )}
            {(lesson.video.status === 'processing' ||
              lesson.video.status === 'queued' ||
              lesson.video.status === 'transcoding') && (
              <span title="Video encoding in progress">
                <Loader2 className="h-3 w-3 animate-spin text-amber-400" />
              </span>
            )}
            {lesson.video.status === 'failed' && (
              <span title="Video encoding failed">
                <AlertTriangle className="h-3 w-3 text-rose-400" />
              </span>
            )}
          </>
        )}

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          className="p-1 text-[#8D9FA4]/40 hover:text-rose-400 opacity-0 group-hover:opacity-100 transition-opacity"
          title="Delete lesson"
        >
          <Trash2 className="h-3 w-3" />
        </button>
      </div>
    </div>
  );
};

// Sortable Section Wrapper Component
const SortableSectionTreeItem: React.FC<{
  section: SectionData;
  isSelected: boolean;
  isExpanded: boolean;
  selectedLessonId: string | null;
  onSelectSection: () => void;
  onToggleExpand: () => void;
  onAddLesson: () => void;
  onDeleteSection: () => void;
  onSelectLesson: (lessonId: string) => void;
  onDeleteLesson: (lessonId: string) => void;
}> = ({
  section,
  isSelected,
  isExpanded,
  selectedLessonId,
  onSelectSection,
  onToggleExpand,
  onAddLesson,
  onDeleteSection,
  onSelectLesson,
  onDeleteLesson,
}) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: section.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 50 : 1,
    opacity: isDragging ? 0.6 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`rounded-2xl border transition-all ${
        isSelected
          ? 'border-amber-500/80 bg-[#081619] shadow-md'
          : 'border-[#1A373E] bg-[#081619]/60'
      }`}
    >
      {/* Section Header */}
      <div
        onClick={onSelectSection}
        className="group flex items-center justify-between gap-2 p-3 text-xs cursor-pointer select-none"
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <button
            type="button"
            {...attributes}
            {...listeners}
            aria-label="Drag section to reorder"
            className="cursor-grab touch-none p-0.5 text-[#8D9FA4]/60 hover:text-white"
            onClick={(e) => e.stopPropagation()}
          >
            <GripVertical className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleExpand();
            }}
            className="p-0.5 text-[#8D9FA4] hover:text-white"
          >
            {isExpanded ? (
              <ChevronDown className="h-4 w-4" />
            ) : (
              <ChevronRight className="h-4 w-4" />
            )}
          </button>

          <span className="font-serif font-bold text-white truncate text-sm">
            {section.title}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span className="text-[10px] text-[#8D9FA4] bg-[#040C0E] px-1.5 py-0.5 rounded">
            {section.lessons.length}
          </span>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onAddLesson();
            }}
            className="rounded p-1 text-[#8D9FA4] hover:bg-[#0E2024] hover:text-amber-400"
            title="Add lesson to section"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDeleteSection();
            }}
            className="rounded p-1 text-[#8D9FA4]/40 hover:text-rose-400"
            title="Delete section"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Nested Lessons (Expanded) */}
      {isExpanded && (
        <div className="px-3 pb-3 pt-1 space-y-1 border-t border-[#1A373E]/40">
          <SortableContext
            items={section.lessons.map((l) => l.id)}
            strategy={verticalListSortingStrategy}
          >
            {section.lessons.map((lesson) => (
              <SortableLessonTreeItem
                key={lesson.id}
                lesson={lesson}
                isSelected={selectedLessonId === lesson.id}
                onSelect={() => onSelectLesson(lesson.id)}
                onDelete={() => onDeleteLesson(lesson.id)}
              />
            ))}
          </SortableContext>

          {section.lessons.length === 0 && (
            <div className="py-2 text-center text-[11px] text-[#8D9FA4]">
              No lessons in this module.{' '}
              <button
                type="button"
                onClick={onAddLesson}
                className="text-amber-400 underline hover:text-amber-300"
              >
                + Add first lesson
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const AdminCourseBuilderPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { supabase } = useAuth();

  const [course, setCourse] = useState<ProgramRow | null>(null);
  const [sections, setSections] = useState<SectionData[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingItem, setSavingItem] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Tree Selection State
  const [selectedType, setSelectedType] = useState<'section' | 'lesson' | null>(null);
  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(null);
  const [selectedLessonId, setSelectedLessonId] = useState<string | null>(null);
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({});

  // Active Lesson Form State
  const [lessonForm, setLessonForm] = useState<LessonData | null>(null);
  // Active Section Form State
  const [sectionForm, setSectionForm] = useState<SectionData | null>(null);

  // Modals
  const [bulkUploadOpen, setBulkUploadOpen] = useState(false);
  const [previewVideoId, setPreviewVideoId] = useState<string | null>(null);
  const [previewVideoTitle, setPreviewVideoTitle] = useState<string>('');
  const [publishChecklistOpen, setPublishChecklistOpen] = useState(false);
  const [imagesModalOpen, setImagesModalOpen] = useState(false);
  const [singleUploading, setSingleUploading] = useState(false);
  const [singleUploadProgress, setSingleUploadProgress] = useState(0);

  // Single video replacement ref
  const replaceFileInputRef = useRef<HTMLInputElement>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const subtitleInputRef = useRef<HTMLInputElement>(null);

  // DnD Sensors
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  // Fetch full course curriculum
  const fetchCurriculum = useCallback(async () => {
    if (!id) return;
    try {
      // 1. Fetch course details
      const { data: progData, error: progErr } = await supabase
        .from('programs')
        .select('*')
        .eq('id', id)
        .single();

      if (progErr) throw progErr;
      setCourse(progData as ProgramRow);

      // 2. Fetch sections and lessons with video data
      const { data: secData, error: secErr } = await supabase
        .from('course_sections')
        .select(`
          id,
          program_id,
          title,
          description,
          sort_order,
          release_mode,
          release_at,
          release_offset_days,
          lessons (
            id,
            program_id,
            section_id,
            title,
            type,
            sort_order,
            duration_seconds,
            is_free_preview,
            is_published,
            release_mode,
            release_at,
            release_offset_days,
            body,
            external_url,
            subtitles,
            attachments,
            videos (
              id,
              status,
              progress,
              duration_seconds,
              width,
              height,
              renditions,
              error,
              updated_at
            )
          )
        `)
        .eq('program_id', id)
        .order('sort_order', { ascending: true });

      if (secErr) throw secErr;

      const formattedSections: SectionData[] = (secData || []).map((sec: any) => ({
        id: sec.id,
        program_id: sec.program_id,
        title: sec.title,
        description: sec.description,
        sort_order: sec.sort_order,
        release_mode: sec.release_mode || 'immediate',
        release_at: sec.release_at,
        release_offset_days: sec.release_offset_days,
        lessons: (sec.lessons || [])
          .sort((a: any, b: any) => a.sort_order - b.sort_order)
          .map((l: any) => {
            const videoObj = Array.isArray(l.videos) ? (l.videos[0] || null) : (l.videos || null);
            return {
              id: l.id,
              program_id: l.program_id,
              section_id: l.section_id,
              title: l.title,
              type: l.type || 'video',
              sort_order: l.sort_order,
              duration_seconds: l.duration_seconds || (videoObj?.duration_seconds || 0),
              is_free_preview: Boolean(l.is_free_preview),
              is_published: Boolean(l.is_published),
              release_mode: l.release_mode || 'immediate',
              release_at: l.release_at,
              release_offset_days: l.release_offset_days,
              body: l.body,
              external_url: l.external_url,
              video_id: videoObj?.id || null,
              video: videoObj,
              subtitles: l.subtitles || [],
              attachments: l.attachments || [],
            };
          }),
      }));

      setSections(formattedSections);

      // Auto-expand all sections by default
      const defaultExpanded: Record<string, boolean> = {};
      formattedSections.forEach((s) => {
        defaultExpanded[s.id] = true;
      });
      setExpandedSections((prev) => (Object.keys(prev).length === 0 ? defaultExpanded : prev));

      // Keep active lessonForm in sync if a lesson is currently selected
      if (selectedLessonId) {
        for (const s of formattedSections) {
          const match = s.lessons.find((l) => l.id === selectedLessonId);
          if (match) {
            setLessonForm(match);
            break;
          }
        }
      } else if (!selectedType && formattedSections.length > 0) {
        if (formattedSections[0].lessons.length > 0) {
          const firstLesson = formattedSections[0].lessons[0];
          setSelectedType('lesson');
          setSelectedLessonId(firstLesson.id);
          setSelectedSectionId(formattedSections[0].id);
          setLessonForm(firstLesson);
        } else {
          setSelectedType('section');
          setSelectedSectionId(formattedSections[0].id);
          setSectionForm(formattedSections[0]);
        }
      }
    } catch (err) {
      console.error('Failed to load course curriculum:', err);
    } finally {
      setLoading(false);
    }
  }, [id, supabase, selectedType, selectedLessonId]);

  useEffect(() => {
    fetchCurriculum();
  }, [fetchCurriculum]);

  // Realtime subscription on `videos` table with 15-second polling fallback
  useEffect(() => {
    if (!id) return;

    // Realtime channel
    const channel = supabase
      .channel(`course-videos-realtime-${id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'videos' },
        (payload) => {
          const updatedVid = payload.new as any;
          if (!updatedVid || !updatedVid.id) return;

          setSections((prevSections) =>
            prevSections.map((sec) => ({
              ...sec,
              lessons: sec.lessons.map((les) => {
                if (les.video_id === updatedVid.id) {
                  return {
                    ...les,
                    video: {
                      id: updatedVid.id,
                      status: updatedVid.status,
                      duration_seconds: updatedVid.duration_seconds || les.duration_seconds,
                      width: updatedVid.width,
                      height: updatedVid.height,
                      renditions: updatedVid.renditions,
                      error: updatedVid.error,
                    },
                    duration_seconds: updatedVid.duration_seconds || les.duration_seconds,
                  };
                }
                return les;
              }),
            }))
          );

          // Update active lessonForm if currently selected
          setLessonForm((prev) => {
            if (prev && prev.video_id === updatedVid.id) {
              return {
                ...prev,
                video: {
                  id: updatedVid.id,
                  status: updatedVid.status,
                  duration_seconds: updatedVid.duration_seconds || prev.duration_seconds,
                  width: updatedVid.width,
                  height: updatedVid.height,
                  renditions: updatedVid.renditions,
                  error: updatedVid.error,
                },
                duration_seconds: updatedVid.duration_seconds || prev.duration_seconds,
              };
            }
            return prev;
          });
        }
      )
      .subscribe();

    // 15-second polling fallback
    const interval = setInterval(() => {
      fetchCurriculum();
    }, 15000);

    return () => {
      supabase.removeChannel(channel);
      clearInterval(interval);
    };
  }, [id, supabase, fetchCurriculum]);

  // Handle Drag & Drop reorder
  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    // Check if reordering sections
    const activeSectionIndex = sections.findIndex((s) => s.id === active.id);
    const overSectionIndex = sections.findIndex((s) => s.id === over.id);

    if (activeSectionIndex !== -1 && overSectionIndex !== -1) {
      // Reordering Sections
      const reordered = arrayMove(sections, activeSectionIndex, overSectionIndex).map(
        (s, idx) => ({ ...s, sort_order: idx })
      );
      setSections(reordered);

      try {
        const { error } = await supabase.rpc('admin_reorder_sections', {
          p_program_id: id!,
          p_section_ids: reordered.map((s) => s.id),
        });
        if (error) throw error;
      } catch (err) {
        console.error('Failed to save section order:', err);
        fetchCurriculum(); // Rollback
      }
      return;
    }

    // Check if reordering lessons inside a section
    for (const section of sections) {
      const activeLessonIdx = section.lessons.findIndex((l) => l.id === active.id);
      const overLessonIdx = section.lessons.findIndex((l) => l.id === over.id);

      if (activeLessonIdx !== -1 && overLessonIdx !== -1) {
        const reorderedLessons = arrayMove(section.lessons, activeLessonIdx, overLessonIdx).map(
          (l, idx) => ({ ...l, sort_order: idx })
        );

        setSections((prev) =>
          prev.map((s) => (s.id === section.id ? { ...s, lessons: reorderedLessons } : s))
        );

        try {
          const { error } = await supabase.rpc('admin_reorder_lessons', {
            p_section_id: section.id,
            p_lesson_ids: reorderedLessons.map((l) => l.id),
          });
          if (error) throw error;
        } catch (err) {
          console.error('Failed to save lesson order:', err);
          fetchCurriculum(); // Rollback
        }
        return;
      }
    }
  };

  // Add new Section
  const handleAddSection = async (title?: string) => {
    const secTitle = title || `Module ${sections.length + 1}: New Section`;
    try {
      const { data, error } = await supabase
        .from('course_sections')
        .insert({
          program_id: id!,
          title: secTitle,
          sort_order: sections.length,
          release_mode: 'immediate',
        })
        .select()
        .single();

      if (error) throw error;

      const newSec: SectionData = {
        id: data.id,
        program_id: data.program_id,
        title: data.title,
        description: data.description,
        sort_order: data.sort_order,
        release_mode: data.release_mode,
        release_at: data.release_at,
        release_offset_days: data.release_offset_days,
        lessons: [],
      };

      setSections((prev) => [...prev, newSec]);
      setExpandedSections((prev) => ({ ...prev, [data.id]: true }));
      setSelectedType('section');
      setSelectedSectionId(data.id);
      setSelectedLessonId(null);
      setSectionForm(newSec);

      return data.id;
    } catch (err) {
      console.error('Failed to add section:', err);
      return null;
    }
  };

  // Delete Section
  const handleDeleteSection = async (sectionId: string) => {
    if (!window.confirm('Are you sure you want to delete this section and all its lessons?')) {
      return;
    }
    try {
      const { error } = await supabase.from('course_sections').delete().eq('id', sectionId);
      if (error) throw error;

      setSections((prev) => prev.filter((s) => s.id !== sectionId));
      if (selectedSectionId === sectionId) {
        setSelectedType(null);
        setSelectedSectionId(null);
      }
    } catch (err) {
      console.error('Failed to delete section:', err);
    }
  };

  // Add new Lesson in a Section
  const handleAddLesson = async (sectionId: string) => {
    const targetSec = sections.find((s) => s.id === sectionId);
    if (!targetSec) return;

    const lessonCount = targetSec.lessons.length + 1;
    const lessonTitle = `Lesson ${lessonCount}`;
    const slug = `${targetSec.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-lesson-${lessonCount}`;

    try {
      const { data, error } = await supabase.rpc('admin_save_lesson', {
        p_lesson: {
          section_id: sectionId,
          title: lessonTitle,
          slug,
          type: 'video',
          is_published: true,
          is_free_preview: false,
          release_mode: 'immediate',
        },
      });

      if (error) throw error;

      const newLessonId = (data as any)?.id || (data as string);
      await fetchCurriculum();

      setSelectedType('lesson');
      setSelectedLessonId(newLessonId);
      setSelectedSectionId(sectionId);
    } catch (err) {
      console.error('Failed to add lesson:', err);
    }
  };

  // Delete Lesson
  const handleDeleteLesson = async (lessonId: string) => {
    if (!window.confirm('Are you sure you want to delete this lesson?')) {
      return;
    }
    try {
      const { error } = await supabase.from('lessons').delete().eq('id', lessonId);
      if (error) throw error;

      setSections((prev) =>
        prev.map((s) => ({
          ...s,
          lessons: s.lessons.filter((l) => l.id !== lessonId),
        }))
      );

      if (selectedLessonId === lessonId) {
        setSelectedType(null);
        setSelectedLessonId(null);
      }
    } catch (err) {
      console.error('Failed to delete lesson:', err);
    }
  };

  // Select section
  const handleSelectSection = (sectionId: string) => {
    const sec = sections.find((s) => s.id === sectionId);
    if (!sec) return;
    setSelectedType('section');
    setSelectedSectionId(sectionId);
    setSelectedLessonId(null);
    setSectionForm({ ...sec });
  };

  // Select lesson
  const handleSelectLesson = (lessonId: string) => {
    for (const sec of sections) {
      const les = sec.lessons.find((l) => l.id === lessonId);
      if (les) {
        setSelectedType('lesson');
        setSelectedLessonId(lessonId);
        setSelectedSectionId(sec.id);
        setLessonForm({ ...les });
        return;
      }
    }
  };

  // Save Section changes
  const handleSaveSection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sectionForm) return;

    setSavingItem(true);
    try {
      const { error } = await supabase
        .from('course_sections')
        .update({
          title: sectionForm.title,
          description: sectionForm.description || null,
          release_mode: sectionForm.release_mode,
          release_at:
            sectionForm.release_mode === 'fixed_date' && sectionForm.release_at
              ? new Date(sectionForm.release_at).toISOString()
              : null,
          release_offset_days:
            sectionForm.release_mode === 'days_after_enrolment'
              ? Number(sectionForm.release_offset_days) || 0
              : 0,
        })
        .eq('id', sectionForm.id);

      if (error) throw error;

      setSections((prev) =>
        prev.map((s) => (s.id === sectionForm.id ? { ...sectionForm } : s))
      );

      setToastMessage('Section updated successfully.');
      setTimeout(() => setToastMessage(null), 3000);
    } catch (err: unknown) {
      console.error('Failed to update section:', err);
      alert(err instanceof Error ? err.message : 'Failed to update section');
    } finally {
      setSavingItem(false);
    }
  };

  // Save Lesson changes
  const handleSaveLesson = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!lessonForm) return;

    setSavingItem(true);
    try {
      const finalDuration = lessonForm.video?.duration_seconds || lessonForm.duration_seconds || 0;
      const { error } = await supabase.rpc('admin_save_lesson', {
        p_lesson: {
          id: lessonForm.id,
          section_id: lessonForm.section_id,
          title: lessonForm.title,
          type: lessonForm.type,
          duration_seconds: finalDuration,
          is_free_preview: lessonForm.is_free_preview,
          is_published: lessonForm.is_published,
          release_mode: lessonForm.release_mode,
          release_at:
            lessonForm.release_mode === 'fixed_date' && lessonForm.release_at
              ? new Date(lessonForm.release_at).toISOString()
              : null,
          release_offset_days:
            lessonForm.release_mode === 'days_after_enrolment'
              ? Number(lessonForm.release_offset_days) || 0
              : null,
          body: lessonForm.body || null,
          external_url: lessonForm.external_url || null,
          video_id: lessonForm.video_id || null,
          subtitles: lessonForm.subtitles as any,
          attachments: lessonForm.attachments as any,
        } as any,
      });

      if (error) throw error;

      // Update in state
      setSections((prev) =>
        prev.map((sec) =>
          sec.id === lessonForm.section_id
            ? {
                ...sec,
                lessons: sec.lessons.map((l) => (l.id === lessonForm.id ? { ...lessonForm } : l)),
              }
            : sec
        )
      );

      setToastMessage('Lesson saved successfully.');
      setTimeout(() => setToastMessage(null), 3000);
    } catch (err: unknown) {
      console.error('Failed to save lesson:', err);
      alert(err instanceof Error ? err.message : 'Failed to save lesson');
    } finally {
      setSavingItem(false);
    }
  };

  // Direct video upload for single lesson
  const handleSingleVideoUpload = async (file: File) => {
    if (!lessonForm) return;

    setSingleUploading(true);
    setSingleUploadProgress(0);

    try {
      const videoBase = getVideoServiceUrl();

      // Derive MIME from extension for formats browsers misreport (e.g. .mov, .mkv)
      const deriveMime = (f: File): string => {
        const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
        const map: Record<string, string> = {
          mp4: 'video/mp4',
          mov: 'video/quicktime',
          mkv: 'video/x-matroska',
          webm: 'video/webm',
          m4v: 'video/x-m4v',
          avi: 'video/x-msvideo',
        };
        return f.type || map[ext] || 'video/mp4';
      };
      const fileMime = deriveMime(file);

      // lesson_id: only send if the lesson is already saved (has a real UUID)
      const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const lessonId = lessonForm.id && UUID_RE.test(lessonForm.id) ? lessonForm.id : undefined;

      let token: string;
      let videoId: string;
      let tusEndpoint: string;

      // Token MUST succeed — no fallback
      const authRes = await createVideoUploadToken(supabase, {
        filename: file.name,
        size: file.size,
        mime: fileMime,
        lesson_id: lessonId,
        title: lessonForm.title,
      });
      token = authRes.token;
      videoId = authRes.video_id;
      tusEndpoint = authRes.tus_endpoint || `${videoBase}/files/`;

      const upload = createRobustTusUpload({
        file,
        endpoint: tusEndpoint,
        token,
        refreshToken: async () => {
          const fresh = await createVideoUploadToken(supabase, {
            filename: file.name,
            size: file.size,
            mime: fileMime,
            video_id: videoId,
            lesson_id: lessonId,
            title: lessonForm.title,
          });
          return fresh.token;
        },
        metadata: {
          filename: file.name,
          filetype: fileMime,
          video_id: videoId,
          upload_token: token,
          ...(lessonId ? { lesson_id: lessonId } : {}),
          title: lessonForm.title,
        },
        onError: (formattedErr, rawErr) => {
          console.error('Upload failed:', rawErr);
          alert(`${formattedErr.title}: ${formattedErr.message}`);
          setSingleUploading(false);
        },
        onProgress: (bytesUploaded, bytesTotal) => {
          const percent = Math.round((bytesUploaded / bytesTotal) * 100);
          setSingleUploadProgress(percent);
        },
        onSuccess: async () => {
          setSingleUploading(false);
          // Link video to lesson
          const updatedLesson: LessonData = {
            ...lessonForm,
            video_id: videoId,
            video: {
              id: videoId,
              status: 'queued',
              duration_seconds: 0,
            },
          };
          setLessonForm(updatedLesson);

          await supabase.rpc('admin_save_lesson', {
            p_lesson: {
              id: lessonForm.id,
              section_id: lessonForm.section_id,
              title: lessonForm.title,
              type: 'video',
              video_id: videoId,
              is_published: lessonForm.is_published,
              release_mode: lessonForm.release_mode,
            },
          });

          await fetchCurriculum();
        },
      });

      upload.start();
    } catch (err: unknown) {
      setSingleUploading(false);
      alert(err instanceof Error ? err.message : 'Failed to initialize upload');
    }
  };

  // Re-process video
  const handleReprocessVideo = async (vidId: string) => {
    try {
      const ok = await reprocessVideo(supabase, vidId);
      if (ok) {
        setToastMessage('Re-processing job queued in transcode worker.');
        setTimeout(() => setToastMessage(null), 3000);
        await fetchCurriculum();
      } else {
        alert('Failed to submit re-process job to video server.');
      }
    } catch (err) {
      setToastMessage(err instanceof Error ? err.message : 'Failed to re-process video.');
    }
  };

  // Subtitle upload handler
  const handleSubtitleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !lessonForm) return;

    try {
      let vttContent = '';
      if (file.name.endsWith('.srt')) {
        const text = await file.text();
        vttContent = convertSrtToVtt(text);
      } else {
        vttContent = await file.text();
      }

      // Upload VTT to Supabase Storage or create blob URL
      const path = `subtitles/${id}/${lessonForm.id}-${Date.now()}.vtt`;
      const { data, error } = await supabase.storage
        .from('course-assets')
        .upload(path, new Blob([vttContent], { type: 'text/vtt' }), { upsert: true });

      let publicUrl = '';
      if (!error && data) {
        publicUrl = supabase.storage.from('course-assets').getPublicUrl(data.path).data.publicUrl;
      } else {
        // Fallback: data URL
        publicUrl = `data:text/vtt;base64,${btoa(unescape(encodeURIComponent(vttContent)))}`;
      }

      const newSubtitle: SubtitleItem = {
        label: 'English',
        language: 'en',
        url: publicUrl,
      };

      const updatedSubtitles = [...(lessonForm.subtitles || []), newSubtitle];
      setLessonForm({ ...lessonForm, subtitles: updatedSubtitles });
      setToastMessage('Subtitle track added. Remember to click Save Lesson.');
    } catch (err) {
      console.error('Subtitle upload error:', err);
      alert('Failed to parse or upload subtitle file.');
    }
  };

  // Attachment upload handler
  const handleAttachmentUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !lessonForm) return;

    const validation = validateAttachmentFile({ name: file.name, size: file.size, type: file.type });
    if (!validation.valid) {
      alert(validation.error);
      return;
    }

    try {
      const path = `attachments/${id}/${lessonForm.id}-${Date.now()}-${file.name}`;
      const { data, error } = await supabase.storage
        .from('course-assets')
        .upload(path, file, { upsert: true });

      let fileUrl = '';
      if (!error && data) {
        fileUrl = supabase.storage.from('course-assets').getPublicUrl(data.path).data.publicUrl;
      } else {
        fileUrl = URL.createObjectURL(file);
      }

      const newAttach: AttachmentItem = {
        id: crypto.randomUUID(),
        name: file.name,
        size: file.size,
        url: fileUrl,
        type: file.type || 'application/octet-stream',
      };

      const updated = [...(lessonForm.attachments || []), newAttach];
      setLessonForm({ ...lessonForm, attachments: updated });
      setToastMessage('Attachment added. Remember to click Save Lesson.');
    } catch (err) {
      console.error('Attachment upload error:', err);
      alert('Failed to upload attachment.');
    }
  };

  // Drip preview text generator
  const getDripExplanation = (mode: string, releaseAt?: string | null, offsetDays?: number | null) => {
    if (mode === 'immediate') {
      return 'Available immediately upon course enrolment.';
    }
    if (mode === 'fixed_date') {
      if (!releaseAt) return 'Select a release date & time (IST).';
      const d = new Date(releaseAt);
      return `Unlocks for all enrolled students on ${d.toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })} at ${d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })} IST.`;
    }
    if (mode === 'days_after_enrolment') {
      const days = offsetDays || 0;
      return `Unlocks individually ${days} day(s) after each student enrols.`;
    }
    return '';
  };

  // Calculate summary metrics
  const totalLessons = sections.reduce((acc, s) => acc + s.lessons.length, 0);
  const totalPublished = sections.reduce(
    (acc, s) => acc + s.lessons.filter((l) => l.is_published).length,
    0
  );
  const totalSecs = sections.reduce(
    (acc, s) =>
      acc +
      s.lessons.reduce((sub, l) => sub + (l.duration_seconds || l.video?.duration_seconds || 0), 0),
    0
  );
  const totalHours = Math.floor(totalSecs / 3600);
  const totalMins = Math.floor((totalSecs % 3600) / 60);
  const formattedRuntime = totalHours > 0 ? `${totalHours}h ${totalMins}m` : `${totalMins}m`;

  if (loading) {
    return (
      <div className="flex min-h-[500px] flex-col items-center justify-center gap-3">
        <Loader2 className="h-8 w-8 animate-spin text-amber-500" />
        <p className="text-xs text-[#8D9FA4]">Loading course curriculum & video assets...</p>
      </div>
    );
  }

  if (!course) {
    return (
      <div className="p-8 text-center">
        <AlertTriangle className="h-10 w-10 text-rose-400 mx-auto mb-2" />
        <h3 className="text-base font-bold text-white">Course Not Found</h3>
        <Button size="sm" variant="secondary" onClick={() => navigate('/courses')} className="mt-4">
          Back to Courses
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Top Banner Navigation & Actions */}
      <div className="flex flex-col gap-3 rounded-2xl border border-[#1A373E] bg-[#081619] p-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-center gap-3 min-w-0">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => navigate('/courses')}
            className="p-2 shrink-0"
            title="Back to Courses"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="font-serif text-lg font-bold text-white truncate">{course.title}</h1>
              <Badge variant={course.status === 'published' ? 'amber' : 'neutral'} size="sm">
                {course.status}
              </Badge>
            </div>
            <div className="flex items-center gap-2 text-xs text-[#8D9FA4] mt-0.5">
              <span>{sections.length} modules</span>
              <span>•</span>
              <span>{totalLessons} lessons ({totalPublished} published)</span>
              <span>•</span>
              <span className="flex items-center gap-1">
                <Clock className="h-3 w-3 text-amber-500" /> {formattedRuntime} total runtime
              </span>
            </div>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Course Visuals Preview & Trigger */}
          <div
            onClick={() => setImagesModalOpen(true)}
            className="flex items-center gap-1.5 rounded-lg border border-[#1A373E] bg-[#040C0E] px-2 py-1 cursor-pointer hover:border-amber-500/50 transition-colors"
            title="Click to manage course visuals"
          >
            <div className="h-6 w-10 rounded overflow-hidden bg-[#081619] border border-[#1A373E] shrink-0">
              {course?.thumbnail_url ? (
                <img src={course.thumbnail_url} alt="16:9 Thumbnail" className="h-full w-full object-cover" />
              ) : (
                <div className="h-full w-full flex items-center justify-center text-[8px] text-[#8D9FA4]">16:9</div>
              )}
            </div>
            <div className="h-6 w-4 rounded overflow-hidden bg-[#081619] border border-[#1A373E] shrink-0">
              {course?.poster_image_url ? (
                <img src={course.poster_image_url} alt="2:3 Poster" className="h-full w-full object-cover" />
              ) : (
                <div className="h-full w-full flex items-center justify-center text-[7px] text-[#8D9FA4]">2:3</div>
              )}
            </div>
            {(!course?.thumbnail_url || !course?.poster_image_url) && (
              <span className="text-[10px] text-amber-400 font-semibold px-1">Needs Visuals</span>
            )}
          </div>

          <Button
            size="sm"
            variant="secondary"
            onClick={() => setImagesModalOpen(true)}
            className="gap-1.5 text-xs text-white border-[#1A373E] hover:border-amber-500/40"
          >
            <ImageIcon className="h-3.5 w-3.5 text-amber-500" /> Course Images
          </Button>

          <Button
            size="sm"
            variant="secondary"
            onClick={() => setPublishChecklistOpen(true)}
            className="gap-1.5 text-xs text-amber-400 border-amber-500/30 hover:bg-amber-500/10"
          >
            <Sparkles className="h-3.5 w-3.5" /> Publish Checklist
          </Button>

          <Button
            size="sm"
            variant="secondary"
            onClick={() => handleAddSection()}
            className="gap-1.5 text-xs"
          >
            <Plus className="h-3.5 w-3.5" /> Add Section
          </Button>

          <Button
            size="sm"
            variant="primary"
            onClick={() => setBulkUploadOpen(true)}
            className="gap-1.5 text-xs"
          >
            <Upload className="h-3.5 w-3.5" /> Bulk Video Upload
          </Button>
        </div>
      </div>

      {toastMessage && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-300">
          <Check className="h-4 w-4 text-emerald-400" />
          {toastMessage}
        </div>
      )}

      {/* Main Two-Column Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Column: Curriculum Tree with DnD */}
        <div className="lg:col-span-5 space-y-3">
          <div className="flex items-center justify-between px-1">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#8D9FA4]">
              Curriculum Outline
            </span>
            <span className="text-[11px] text-[#8D9FA4]/70">
              Drag handles to reorder
            </span>
          </div>

          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
          >
            <SortableContext
              items={sections.map((s) => s.id)}
              strategy={verticalListSortingStrategy}
            >
              <div className="space-y-3">
                {sections.map((sec) => (
                  <SortableSectionTreeItem
                    key={sec.id}
                    section={sec}
                    isSelected={selectedType === 'section' && selectedSectionId === sec.id}
                    isExpanded={Boolean(expandedSections[sec.id])}
                    selectedLessonId={selectedLessonId}
                    onSelectSection={() => handleSelectSection(sec.id)}
                    onToggleExpand={() =>
                      setExpandedSections((prev) => ({
                        ...prev,
                        [sec.id]: !prev[sec.id],
                      }))
                    }
                    onAddLesson={() => handleAddLesson(sec.id)}
                    onDeleteSection={() => handleDeleteSection(sec.id)}
                    onSelectLesson={handleSelectLesson}
                    onDeleteLesson={handleDeleteLesson}
                  />
                ))}

                {sections.length === 0 && (
                  <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#1A373E] p-8 text-center">
                    <Layers className="h-8 w-8 text-[#8D9FA4] mb-2" />
                    <p className="text-xs font-semibold text-white">No Curriculum Modules Yet</p>
                    <p className="text-[11px] text-[#8D9FA4] max-w-xs mt-1 mb-3">
                      Start building by adding your first module or bulk uploading video files.
                    </p>
                    <Button size="sm" variant="primary" onClick={() => handleAddSection()}>
                      + Add First Module
                    </Button>
                  </div>
                )}
              </div>
            </SortableContext>
          </DndContext>
        </div>

        {/* Right Column: Editor Panel */}
        <div className="lg:col-span-7">
          {selectedType === 'section' && sectionForm ? (
            /* Section Editor */
            <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-[#1A373E] pb-3">
                <div>
                  <h3 className="font-serif text-base font-bold text-white flex items-center gap-2">
                    <Layers className="h-4 w-4 text-amber-500" /> Edit Module
                  </h3>
                  <p className="text-xs text-[#8D9FA4]">
                    Configure section title, overview description, and cascaded drip release settings.
                  </p>
                </div>
                <Badge variant="neutral" size="sm">
                  {sectionForm.lessons.length} Lessons
                </Badge>
              </div>

              <form onSubmit={handleSaveSection} className="space-y-4 text-xs">
                <div>
                  <label className="font-semibold text-white block mb-1">Module Title *</label>
                  <input
                    type="text"
                    required
                    value={sectionForm.title}
                    onChange={(e) => setSectionForm({ ...sectionForm, title: e.target.value })}
                    className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="font-semibold text-white block mb-1">Module Overview / Description</label>
                  <textarea
                    rows={3}
                    placeholder="Brief description of skills or transformations covered in this module..."
                    value={sectionForm.description || ''}
                    onChange={(e) => setSectionForm({ ...sectionForm, description: e.target.value })}
                    className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                  />
                </div>

                {/* Drip Release Settings */}
                <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-4 space-y-3">
                  <div className="flex items-center gap-2">
                    <Clock className="h-4 w-4 text-amber-500" />
                    <span className="font-semibold text-white">Module Drip Schedule</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => setSectionForm({ ...sectionForm, release_mode: 'immediate' })}
                      className={`p-2.5 rounded-lg border text-left transition-colors ${
                        sectionForm.release_mode === 'immediate'
                          ? 'border-amber-500 bg-amber-500/10 text-white font-semibold'
                          : 'border-[#1A373E] text-[#8D9FA4] hover:text-white'
                      }`}
                    >
                      <div className="text-xs">Immediate</div>
                      <div className="text-[10px] text-[#8D9FA4] mt-0.5">Open upon enrolment</div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setSectionForm({ ...sectionForm, release_mode: 'fixed_date' })}
                      className={`p-2.5 rounded-lg border text-left transition-colors ${
                        sectionForm.release_mode === 'fixed_date'
                          ? 'border-amber-500 bg-amber-500/10 text-white font-semibold'
                          : 'border-[#1A373E] text-[#8D9FA4] hover:text-white'
                      }`}
                    >
                      <div className="text-xs">Fixed Date</div>
                      <div className="text-[10px] text-[#8D9FA4] mt-0.5">Calendar date (IST)</div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setSectionForm({ ...sectionForm, release_mode: 'days_after_enrolment' })}
                      className={`p-2.5 rounded-lg border text-left transition-colors ${
                        sectionForm.release_mode === 'days_after_enrolment'
                          ? 'border-amber-500 bg-amber-500/10 text-white font-semibold'
                          : 'border-[#1A373E] text-[#8D9FA4] hover:text-white'
                      }`}
                    >
                      <div className="text-xs">Days Offset</div>
                      <div className="text-[10px] text-[#8D9FA4] mt-0.5">N days after join</div>
                    </button>
                  </div>

                  {sectionForm.release_mode === 'fixed_date' && (
                    <div>
                      <label className="font-semibold text-white block mb-1">Unlock Date & Time (IST) *</label>
                      <input
                        type="datetime-local"
                        value={sectionForm.release_at ? sectionForm.release_at.substring(0, 16) : ''}
                        onChange={(e) => setSectionForm({ ...sectionForm, release_at: e.target.value })}
                        className="w-full rounded-lg border border-[#1A373E] bg-[#081619] px-3 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                      />
                    </div>
                  )}

                  {sectionForm.release_mode === 'days_after_enrolment' && (
                    <div>
                      <label className="font-semibold text-white block mb-1">Release Offset (Days after enrolment) *</label>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={sectionForm.release_offset_days ?? 0}
                        onChange={(e) =>
                          setSectionForm({
                            ...sectionForm,
                            release_offset_days: parseInt(e.target.value, 10) || 0,
                          })
                        }
                        className="w-full rounded-lg border border-[#1A373E] bg-[#081619] px-3 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                      />
                    </div>
                  )}

                  <div className="rounded-lg bg-[#081619] p-2.5 text-[11px] text-[#8D9FA4]">
                    <span className="font-medium text-amber-400">Rule summary: </span>
                    {getDripExplanation(
                      sectionForm.release_mode,
                      sectionForm.release_at,
                      sectionForm.release_offset_days
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    type="button"
                    onClick={() => handleDeleteSection(sectionForm.id)}
                    className="text-rose-400 hover:bg-rose-500/10"
                  >
                    Delete Module
                  </Button>
                  <Button size="sm" variant="primary" type="submit" disabled={savingItem}>
                    {savingItem ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Save Module Changes'}
                  </Button>
                </div>
              </form>
            </div>
          ) : selectedType === 'lesson' && lessonForm ? (
            /* Lesson Editor */
            <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-[#1A373E] pb-3">
                <div>
                  <h3 className="font-serif text-base font-bold text-white flex items-center gap-2">
                    <FileText className="h-4 w-4 text-amber-500" /> Edit Lesson
                  </h3>
                  <p className="text-xs text-[#8D9FA4]">
                    Curriculum lesson properties, video streaming assets, subtitles, and resources.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => handleSaveLesson()}
                    disabled={savingItem}
                    className="gap-1 text-xs"
                  >
                    {savingItem ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                    Save Lesson
                  </Button>
                </div>
              </div>

              <form onSubmit={handleSaveLesson} className="space-y-4 text-xs">
                {/* Title */}
                <div>
                  <label className="font-semibold text-white block mb-1">Lesson Title *</label>
                  <input
                    type="text"
                    required
                    value={lessonForm.title}
                    onChange={(e) => setLessonForm({ ...lessonForm, title: e.target.value })}
                    className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                  />
                </div>

                {/* Lesson Type & Flags */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="font-semibold text-white block mb-1">Lesson Type</label>
                    <select
                      value={lessonForm.type}
                      onChange={(e) =>
                        setLessonForm({ ...lessonForm, type: e.target.value as any })
                      }
                      className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                    >
                      <option value="video">Video (Self-Hosted HLS)</option>
                      <option value="text">Text / Article</option>
                      <option value="audio">Audio Guided</option>
                      <option value="quiz">Quiz / Assessment</option>
                      <option value="assignment">Assignment</option>
                    </select>
                  </div>

                  {/* Free Preview Toggle */}
                  <div className="flex items-center gap-2 pt-5">
                    <input
                      type="checkbox"
                      id="freePreviewCheckbox"
                      checked={lessonForm.is_free_preview}
                      onChange={(e) =>
                        setLessonForm({ ...lessonForm, is_free_preview: e.target.checked })
                      }
                      className="h-4 w-4 rounded border-[#1A373E] bg-[#040C0E] text-amber-500 focus:ring-amber-500"
                    />
                    <label htmlFor="freePreviewCheckbox" className="font-medium text-white cursor-pointer select-none">
                      Free Preview (Public)
                    </label>
                  </div>

                  {/* Published Toggle */}
                  <div className="flex items-center gap-2 pt-5">
                    <input
                      type="checkbox"
                      id="publishedCheckbox"
                      checked={lessonForm.is_published}
                      onChange={(e) =>
                        setLessonForm({ ...lessonForm, is_published: e.target.checked })
                      }
                      className="h-4 w-4 rounded border-[#1A373E] bg-[#040C0E] text-amber-500 focus:ring-amber-500"
                    />
                    <label htmlFor="publishedCheckbox" className="font-medium text-white cursor-pointer select-none">
                      Published to Students
                    </label>
                  </div>
                </div>

                {/* VIDEO LESSON ASSET CONTROLS */}
                {lessonForm.type === 'video' && (
                  <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Video className="h-4 w-4 text-amber-500" />
                        <span className="font-semibold text-white">Encrypted Video Asset</span>
                      </div>

                      {lessonForm.video && (
                        <Badge
                          variant={
                            lessonForm.video.status === 'ready'
                              ? 'teal'
                              : lessonForm.video.status === 'failed'
                              ? 'outline'
                              : 'amber'
                          }
                          size="sm"
                          className={lessonForm.video.status === 'failed' ? 'text-rose-400 border-rose-500/30' : ''}
                        >
                          {lessonForm.video.status === 'transcoding'
                            ? `ENCODING (${lessonForm.video.progress || 0}%)`
                            : lessonForm.video.status.toUpperCase()}
                        </Badge>
                      )}
                    </div>

                    {/* Single Upload Progress Bar */}
                    {singleUploading && (
                      <div className="space-y-1.5 p-3 rounded-xl border border-amber-500/30 bg-amber-500/10">
                        <div className="flex items-center justify-between text-xs text-amber-300">
                          <span className="flex items-center gap-1.5">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Uploading video...
                          </span>
                          <span>{singleUploadProgress}%</span>
                        </div>
                        <div className="w-full bg-black/40 rounded-full h-1.5 overflow-hidden">
                          <div
                            className="bg-amber-500 h-full transition-all duration-200"
                            style={{ width: `${singleUploadProgress}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {/* If Video Attached */}
                    {lessonForm.video ? (
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl border border-[#1A373E] bg-[#081619]">
                          <div className="space-y-1">
                            <div className="font-medium text-white flex items-center gap-2">
                              <span>Video ID: {lessonForm.video.id.substring(0, 18)}...</span>
                              {lessonForm.video.height && (
                                <span className="rounded bg-[#040C0E] px-1.5 py-0.5 text-[10px] text-amber-400 font-bold">
                                  {lessonForm.video.height}p HD
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-[#8D9FA4]">
                              Duration:{' '}
                              {Math.floor(((lessonForm.video.duration_seconds || lessonForm.duration_seconds) || 0) / 60)}m{' '}
                              {((lessonForm.video.duration_seconds || lessonForm.duration_seconds) || 0) % 60}s • Renditions:{' '}
                              {(() => {
                                if (lessonForm.video.status !== 'ready') return 'Processing...';
                                const renditionLabels = Array.isArray(lessonForm.video.renditions)
                                  ? lessonForm.video.renditions
                                      .map((r: any) => (typeof r === 'string' ? r : r?.name))
                                      .filter(Boolean)
                                  : [];
                                return renditionLabels.length > 0 ? renditionLabels.join(', ') : 'Ready (HLS)';
                              })()}
                            </div>

                            {/* Live Transcoding / Queue Status Notice */}
                            {lessonForm.video.status === 'transcoding' && (
                              <div className="flex items-center gap-1.5 text-xs text-amber-300 font-medium pt-1">
                                <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                                <span>Encoding Renditions ({lessonForm.video.progress || 0}%)</span>
                              </div>
                            )}

                            {lessonForm.video.status === 'queued' && (() => {
                              const isStuck = lessonForm.video.updated_at
                                ? Date.now() - new Date(lessonForm.video.updated_at).getTime() > 120000
                                : false;
                              return isStuck ? (
                                <div className="space-y-1 pt-1">
                                  <div className="flex items-center gap-1.5 text-xs text-amber-400 font-medium">
                                    <AlertTriangle className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                                    <span>Stalled in transcode queue (&gt;2m). Video worker may need a restart.</span>
                                  </div>
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    type="button"
                                    onClick={() => handleReprocessVideo(lessonForm.video!.id)}
                                    className="gap-1.5 text-xs text-amber-400 border-amber-500/40"
                                  >
                                    <RefreshCw className="h-3 w-3" /> Re-enqueue Job
                                  </Button>
                                </div>
                              ) : (
                                <div className="flex items-center gap-1.5 text-xs text-amber-300 font-medium pt-1">
                                  <Clock className="h-3.5 w-3.5 text-amber-400" />
                                  <span>Queued for encoding...</span>
                                </div>
                              );
                            })()}

                            {lessonForm.video.status === 'failed' && (
                              <div className="space-y-1 pt-1">
                                <div className="flex items-center gap-1.5 text-xs text-rose-400 font-medium">
                                  <AlertTriangle className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                                  <span>Encoding failed: {lessonForm.video.error || 'Unknown transcode error'}</span>
                                </div>
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  type="button"
                                  onClick={() => handleReprocessVideo(lessonForm.video!.id)}
                                  className="gap-1.5 text-xs text-rose-400 border-rose-500/40"
                                >
                                  <RefreshCw className="h-3.5 w-3.5" /> Retry Processing
                                </Button>
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-2">
                            {lessonForm.video.status === 'ready' && (
                              <>
                                <Button
                                  size="sm"
                                  variant="primary"
                                  type="button"
                                  onClick={() => {
                                    setPreviewVideoId(lessonForm.video!.id);
                                    setPreviewVideoTitle(lessonForm.title);
                                  }}
                                  className="gap-1.5 text-xs"
                                >
                                  <Play className="h-3.5 w-3.5 fill-black" /> Watch Admin Preview
                                </Button>
                              </>
                            )}

                            {lessonForm.video.status === 'ready' && (
                              <Button
                                size="sm"
                                variant="secondary"
                                type="button"
                                onClick={() => handleReprocessVideo(lessonForm.video!.id)}
                                className="gap-1.5 text-xs text-rose-400 border-rose-500/40"
                              >
                                <RefreshCw className="h-3.5 w-3.5" /> Re-process Video
                              </Button>
                            )}

                            {/* Replace Video Button */}
                            <input
                              ref={replaceFileInputRef}
                              type="file"
                              accept="video/mp4,video/quicktime,video/x-matroska,video/webm"
                              className="hidden"
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                if (f) handleSingleVideoUpload(f);
                              }}
                            />
                            <Button
                              size="sm"
                              variant="secondary"
                              type="button"
                              onClick={() => replaceFileInputRef.current?.click()}
                              className="text-xs"
                            >
                              Replace Video
                            </Button>
                          </div>
                        </div>

                        {lessonForm.video.error && (
                          <div className="p-3 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-300 text-xs">
                            <strong>Transcode Error:</strong> {lessonForm.video.error}
                          </div>
                        )}
                      </div>
                    ) : (
                      /* No video attached yet: Dropzone */
                      <div
                        onClick={() => replaceFileInputRef.current?.click()}
                        className="rounded-xl border-2 border-dashed border-[#1A373E] bg-[#081619] p-6 text-center cursor-pointer hover:border-amber-500/50 hover:bg-[#081619]/80 transition-colors"
                      >
                        <input
                          ref={replaceFileInputRef}
                          type="file"
                          accept="video/mp4,video/quicktime,video/x-matroska,video/webm"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) handleSingleVideoUpload(f);
                          }}
                        />
                        <Video className="h-8 w-8 text-amber-500 mx-auto mb-2" />
                        <p className="font-semibold text-white text-xs">Click to upload video for this lesson</p>
                        <p className="text-[11px] text-[#8D9FA4] mt-0.5">
                          Chunked upload via tus.io with automatic AES-128 HLS transcode.
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {/* Subtitles & Attachments */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Subtitles */}
                  <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5 font-semibold text-white">
                        <Subtitles className="h-4 w-4 text-amber-500" />
                        <span>Closed Captions (.vtt / .srt)</span>
                      </div>
                      <input
                        ref={subtitleInputRef}
                        type="file"
                        accept=".vtt,.srt"
                        className="hidden"
                        onChange={handleSubtitleUpload}
                      />
                      <Button
                        size="sm"
                        variant="secondary"
                        type="button"
                        onClick={() => subtitleInputRef.current?.click()}
                        className="text-[11px] h-7 px-2"
                      >
                        + Add
                      </Button>
                    </div>

                    <div className="space-y-1">
                      {lessonForm.subtitles && lessonForm.subtitles.length > 0 ? (
                        lessonForm.subtitles.map((sub, idx) => (
                          <div
                            key={idx}
                            className="flex items-center justify-between rounded-lg bg-[#081619] p-2 text-[11px] text-[#8D9FA4]"
                          >
                            <span>{sub.label} ({sub.language})</span>
                            <button
                              type="button"
                              onClick={() => {
                                const updated = lessonForm.subtitles!.filter((_, i) => i !== idx);
                                setLessonForm({ ...lessonForm, subtitles: updated });
                              }}
                              className="text-[#8D9FA4] hover:text-rose-400"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        ))
                      ) : (
                        <p className="text-[11px] text-[#8D9FA4]/70">No subtitle files added.</p>
                      )}
                    </div>
                  </div>

                  {/* Attachments */}
                  <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5 font-semibold text-white">
                        <Paperclip className="h-4 w-4 text-amber-500" />
                        <span>Attachments (PDF, Zip, Slides)</span>
                      </div>
                      <input
                        ref={attachmentInputRef}
                        type="file"
                        className="hidden"
                        onChange={handleAttachmentUpload}
                      />
                      <Button
                        size="sm"
                        variant="secondary"
                        type="button"
                        onClick={() => attachmentInputRef.current?.click()}
                        className="text-[11px] h-7 px-2"
                      >
                        + Add
                      </Button>
                    </div>

                    <div className="space-y-1">
                      {lessonForm.attachments && lessonForm.attachments.length > 0 ? (
                        lessonForm.attachments.map((att, idx) => (
                          <div
                            key={att.id || idx}
                            className="flex items-center justify-between rounded-lg bg-[#081619] p-2 text-[11px] text-[#8D9FA4]"
                          >
                            <span className="truncate max-w-[180px]">{att.name}</span>
                            <button
                              type="button"
                              onClick={() => {
                                const updated = lessonForm.attachments!.filter((_, i) => i !== idx);
                                setLessonForm({ ...lessonForm, attachments: updated });
                              }}
                              className="text-[#8D9FA4] hover:text-rose-400"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        ))
                      ) : (
                        <p className="text-[11px] text-[#8D9FA4]/70">No attachments uploaded (max 50 MB).</p>
                      )}
                    </div>
                  </div>
                </div>

                {/* Lesson Drip Schedule */}
                <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-4 space-y-3">
                  <div className="flex items-center gap-2">
                    <Clock className="h-4 w-4 text-amber-500" />
                    <span className="font-semibold text-white">Lesson Drip Schedule</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => setLessonForm({ ...lessonForm, release_mode: 'immediate' })}
                      className={`p-2.5 rounded-lg border text-left transition-colors ${
                        lessonForm.release_mode === 'immediate'
                          ? 'border-amber-500 bg-amber-500/10 text-white font-semibold'
                          : 'border-[#1A373E] text-[#8D9FA4] hover:text-white'
                      }`}
                    >
                      <div className="text-xs">Immediate</div>
                      <div className="text-[10px] text-[#8D9FA4] mt-0.5">Open when module opens</div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setLessonForm({ ...lessonForm, release_mode: 'fixed_date' })}
                      className={`p-2.5 rounded-lg border text-left transition-colors ${
                        lessonForm.release_mode === 'fixed_date'
                          ? 'border-amber-500 bg-amber-500/10 text-white font-semibold'
                          : 'border-[#1A373E] text-[#8D9FA4] hover:text-white'
                      }`}
                    >
                      <div className="text-xs">Fixed Date</div>
                      <div className="text-[10px] text-[#8D9FA4] mt-0.5">Specific date/time (IST)</div>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setLessonForm({ ...lessonForm, release_mode: 'days_after_enrolment' })
                      }
                      className={`p-2.5 rounded-lg border text-left transition-colors ${
                        lessonForm.release_mode === 'days_after_enrolment'
                          ? 'border-amber-500 bg-amber-500/10 text-white font-semibold'
                          : 'border-[#1A373E] text-[#8D9FA4] hover:text-white'
                      }`}
                    >
                      <div className="text-xs">Days Offset</div>
                      <div className="text-[10px] text-[#8D9FA4] mt-0.5">N days after join</div>
                    </button>
                  </div>

                  {lessonForm.release_mode === 'fixed_date' && (
                    <div>
                      <label className="font-semibold text-white block mb-1">Unlock Date & Time (IST) *</label>
                      <input
                        type="datetime-local"
                        value={lessonForm.release_at ? lessonForm.release_at.substring(0, 16) : ''}
                        onChange={(e) => setLessonForm({ ...lessonForm, release_at: e.target.value })}
                        className="w-full rounded-lg border border-[#1A373E] bg-[#081619] px-3 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                      />
                    </div>
                  )}

                  {lessonForm.release_mode === 'days_after_enrolment' && (
                    <div>
                      <label className="font-semibold text-white block mb-1">Release Offset (Days after enrolment) *</label>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={lessonForm.release_offset_days ?? 0}
                        onChange={(e) =>
                          setLessonForm({
                            ...lessonForm,
                            release_offset_days: parseInt(e.target.value, 10) || 0,
                          })
                        }
                        className="w-full rounded-lg border border-[#1A373E] bg-[#081619] px-3 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                      />
                    </div>
                  )}

                  <div className="rounded-lg bg-[#081619] p-2.5 text-[11px] text-[#8D9FA4]">
                    <span className="font-medium text-amber-400">Rule summary: </span>
                    {getDripExplanation(
                      lessonForm.release_mode,
                      lessonForm.release_at,
                      lessonForm.release_offset_days
                    )}
                  </div>
                </div>

                {/* Rich Text Body / Notes */}
                <div>
                  <label className="font-semibold text-white block mb-1">
                    Lesson Body / Notes (Markdown supported)
                  </label>
                  <textarea
                    rows={5}
                    placeholder="Enter lesson notes, reflection prompts, code blocks, or reading material..."
                    value={lessonForm.body || ''}
                    onChange={(e) => setLessonForm({ ...lessonForm, body: e.target.value })}
                    className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] p-3 text-xs text-white font-mono focus:border-amber-500 focus:outline-none"
                  />
                </div>

                {/* External Resource URL */}
                <div>
                  <label className="font-semibold text-white block mb-1">External Resource URL (Optional)</label>
                  <input
                    type="url"
                    placeholder="https://github.com/... or https://figma.com/..."
                    value={lessonForm.external_url || ''}
                    onChange={(e) => setLessonForm({ ...lessonForm, external_url: e.target.value })}
                    className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                  />
                </div>

                <div className="flex items-center justify-between pt-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    type="button"
                    onClick={() => handleDeleteLesson(lessonForm.id)}
                    className="text-rose-400 hover:bg-rose-500/10"
                  >
                    Delete Lesson
                  </Button>
                  <Button size="sm" variant="primary" type="submit" disabled={savingItem}>
                    {savingItem ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Save Lesson Changes'}
                  </Button>
                </div>
              </form>
            </div>
          ) : (
            /* Empty State */
            <div className="flex min-h-[400px] flex-col items-center justify-center rounded-2xl border border-dashed border-[#1A373E] bg-[#081619]/40 p-8 text-center">
              <Layers className="h-10 w-10 text-[#8D9FA4] mb-3" />
              <h3 className="font-serif text-base font-semibold text-white">Select an Item to Edit</h3>
              <p className="text-xs text-[#8D9FA4] max-w-sm mt-1">
                Choose a module or lesson from the curriculum outline on the left to edit its content, upload video assets, set drip schedules, or attach resources.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Bulk Video Upload Modal */}
      <AdminBulkVideoUploadModal
        programId={id || ''}
        sections={sections.map((s) => ({ id: s.id, title: s.title }))}
        isOpen={bulkUploadOpen}
        onClose={() => setBulkUploadOpen(false)}
        onComplete={() => fetchCurriculum()}
        onAddNewSection={handleAddSection}
      />

      {/* Admin Video HLS Player Modal */}
      <AdminVideoPlayerModal
        videoId={previewVideoId}
        videoTitle={previewVideoTitle}
        posterUrl={course?.thumbnail_url || undefined}
        isOpen={Boolean(previewVideoId)}
        onClose={() => setPreviewVideoId(null)}
      />

      {/* Course Publish Checklist Modal */}
      <AdminCoursePublishChecklistModal
        program={course}
        sections={sections}
        isOpen={publishChecklistOpen}
        onClose={() => setPublishChecklistOpen(false)}
        onConfigureImages={() => setImagesModalOpen(true)}
        onPublishToggle={async (targetStatus) => {
          const { error } = await supabase
            .from('programs')
            .update({ status: targetStatus, updated_at: new Date().toISOString() })
            .eq('id', id || '');
          if (error) throw error;
          await fetchCurriculum();
        }}
      />

      {/* Course Visuals & Media Modal */}
      {course && (
        <AdminCourseImagesModal
          program={course}
          isOpen={imagesModalOpen}
          onClose={() => setImagesModalOpen(false)}
          onSaved={(updated) => {
            setCourse((prev) => (prev ? { ...prev, ...updated } : prev));
            fetchCurriculum();
          }}
        />
      )}
    </div>
  );
};
