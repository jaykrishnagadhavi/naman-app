import React, { useState } from 'react';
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
import { CheckCircle2, XCircle, AlertTriangle, ShieldCheck, Loader2 } from 'lucide-react';
import { ProgramRow } from '@abrainoconscious/shared';

export interface CoursePublishSection {
  id: string;
  title: string;
  release_mode?: string;
  release_at?: string | null;
  lessons: {
    id: string;
    title: string;
    is_published: boolean;
    type: string;
    video_id?: string | null;
    video?: {
      id: string;
      status: string;
      progress?: number;
      error?: string | null;
    } | null;
    release_mode?: string;
    release_at?: string | null;
  }[];
}

interface AdminCoursePublishChecklistModalProps {
  program: ProgramRow;
  sections: CoursePublishSection[];
  isOpen: boolean;
  onClose: () => void;
  onPublishToggle: (targetStatus: 'published' | 'draft') => Promise<void>;
  onConfigureImages?: () => void;
}

export const AdminCoursePublishChecklistModal: React.FC<AdminCoursePublishChecklistModalProps> = ({
  program,
  sections,
  isOpen,
  onClose,
  onPublishToggle,
  onConfigureImages,
}) => {
  const [submitting, setSubmitting] = useState(false);

  // Check 1: At least 1 section
  const hasSections = sections.length > 0;

  // Check 2: At least 1 published lesson
  const allLessons = sections.flatMap((s) => s.lessons);
  const publishedLessons = allLessons.filter((l) => l.is_published);
  const hasPublishedLessons = publishedLessons.length > 0;

  // Check 3: All attached videos are ready
  const attachedVideos = allLessons.filter((l) => l.video_id != null);
  const pendingOrFailedVideos = attachedVideos.filter(
    (l) => !l.video || l.video.status !== 'ready'
  );
  const allVideosReady = pendingOrFailedVideos.length === 0;

  // Check 4: Course Thumbnail (16:9) and Streaming Poster (2:3) are required to publish
  const hasThumbnail = Boolean(program.thumbnail_url?.trim());
  const hasPoster = Boolean(program.poster_image_url?.trim());
  const hasRequiredMedia = hasThumbnail && hasPoster;

  // Check 5: Price is configured
  const hasValidPrice = typeof program.price_paise === 'number' && program.price_paise >= 0;

  // Check 6: Future drip dates
  const now = new Date();
  const pastFixedDates = [
    ...sections
      .filter((s) => s.release_mode === 'fixed_date' && s.release_at)
      .map((s) => ({ title: `Section: ${s.title}`, date: new Date(s.release_at!) })),
    ...allLessons
      .filter((l) => l.release_mode === 'fixed_date' && l.release_at)
      .map((l) => ({ title: `Lesson: ${l.title}`, date: new Date(l.release_at!) })),
  ].filter((item) => item.date < now);
  const allDripDatesValid = pastFixedDates.length === 0;

  const canPublish =
    hasSections &&
    hasPublishedLessons &&
    allVideosReady &&
    hasRequiredMedia &&
    hasValidPrice &&
    allDripDatesValid;

  const isCurrentlyPublished = program.status === 'published';

  const handleAction = async () => {
    setSubmitting(true);
    try {
      await onPublishToggle(isCurrentlyPublished ? 'draft' : 'published');
      onClose();
    } catch (err) {
      console.error('Error toggling course publish state:', err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="lg" className="max-w-xl bg-[#081619] border-[#1A373E]">
        <DialogHeader className="border-b border-[#1A373E] pb-3">
          <DialogTitle className="text-white text-lg font-serif flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-amber-500" />
            Course Launch & Publish Checklist
          </DialogTitle>
          <DialogDescription className="text-xs text-[#8D9FA4]">
            Review all curriculum, video encoding, and pricing requirements before making this course visible to students.
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-4 py-4">
          <div className="space-y-3">
            {/* Condition 1 */}
            <div className="flex items-start gap-3 rounded-xl border border-[#1A373E] bg-[#040C0E] p-3 text-xs">
              {hasSections ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
              )}
              <div className="flex-1">
                <span className="font-semibold text-white">Curriculum Sections</span>
                <p className="text-[11px] text-[#8D9FA4]">
                  {hasSections
                    ? `${sections.length} module(s) configured.`
                    : 'The course requires at least one module or section.'}
                </p>
              </div>
            </div>

            {/* Condition 2 */}
            <div className="flex items-start gap-3 rounded-xl border border-[#1A373E] bg-[#040C0E] p-3 text-xs">
              {hasPublishedLessons ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
              )}
              <div className="flex-1">
                <span className="font-semibold text-white">Published Lessons</span>
                <p className="text-[11px] text-[#8D9FA4]">
                  {hasPublishedLessons
                    ? `${publishedLessons.length} of ${allLessons.length} lesson(s) marked published.`
                    : 'At least one lesson must be marked "Published" for enrolled students to view.'}
                </p>
              </div>
            </div>

            {/* Condition 3 */}
            <div className="flex items-start gap-3 rounded-xl border border-[#1A373E] bg-[#040C0E] p-3 text-xs">
              {allVideosReady ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
              )}
              <div className="flex-1 space-y-1">
                <span className="font-semibold text-white">Video Encoding Status</span>
                <p className="text-[11px] text-[#8D9FA4]">
                  {attachedVideos.length === 0
                    ? 'No videos attached (text/audio curriculum).'
                    : allVideosReady
                    ? `All ${attachedVideos.length} uploaded video(s) are encrypted and ready for streaming.`
                    : `${pendingOrFailedVideos.length} video lesson(s) are not ready. All attached videos must be encrypted and ready before this course can be published.`}
                </p>
                {!allVideosReady && (
                  <ul className="mt-2 space-y-1 rounded-lg bg-[#081619] p-2 border border-[#1A373E]">
                    {pendingOrFailedVideos.map((l) => {
                      const videoStatus = l.video?.status || 'missing';
                      const errorMessage = l.video?.error;
                      return (
                        <li key={l.id} className="flex items-center justify-between text-[11px] gap-2">
                          <span className="text-white font-medium truncate max-w-[260px]">
                            {l.title}
                          </span>
                          <span className="text-amber-400 capitalize font-mono text-[10px] shrink-0">
                            {videoStatus === 'failed' ? (
                              <span className="text-rose-400">Failed: {errorMessage || 'Encoding error'}</span>
                            ) : videoStatus === 'transcoding' ? (
                              `Processing ${l.video?.progress || 0}%`
                            ) : videoStatus === 'queued' ? (
                              'Queued for encoding'
                            ) : (
                              'No video uploaded'
                            )}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>

            {/* Condition 4: Required Course Imagery */}
            <div className="flex items-start gap-3 rounded-xl border border-[#1A373E] bg-[#040C0E] p-3 text-xs">
              {hasRequiredMedia ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
              )}
              <div className="flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-white">Course Thumbnail & Poster Images</span>
                  {!hasRequiredMedia && onConfigureImages && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onConfigureImages();
                      }}
                      className="text-[11px] font-semibold text-amber-400 hover:text-amber-300 underline underline-offset-2 shrink-0"
                    >
                      Configure Images &rarr;
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-[#8D9FA4] mt-0.5">
                  {hasRequiredMedia
                    ? 'Both 16:9 Catalog Thumbnail and 2:3 Streaming Poster are configured.'
                    : !hasThumbnail && !hasPoster
                    ? 'Missing both Course Thumbnail (16:9) and Streaming Poster (2:3). Both are required to publish.'
                    : !hasThumbnail
                    ? 'Missing Course Thumbnail (16:9). Required to publish.'
                    : 'Missing Streaming Poster (2:3). Required to publish.'}
                </p>
              </div>
            </div>

            {/* Condition 5 */}
            <div className="flex items-start gap-3 rounded-xl border border-[#1A373E] bg-[#040C0E] p-3 text-xs">
              {hasValidPrice ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
              )}
              <div className="flex-1">
                <span className="font-semibold text-white">Pricing Configuration</span>
                <p className="text-[11px] text-[#8D9FA4]">
                  Price set to ₹{(program.price_paise / 100).toLocaleString('en-IN')}.
                </p>
              </div>
            </div>

            {/* Condition 6 */}
            <div className="flex items-start gap-3 rounded-xl border border-[#1A373E] bg-[#040C0E] p-3 text-xs">
              {allDripDatesValid ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
              )}
              <div className="flex-1">
                <span className="font-semibold text-white">Drip Schedule Integrity</span>
                <p className="text-[11px] text-[#8D9FA4]">
                  {allDripDatesValid
                    ? 'All fixed release schedule dates are in the future.'
                    : `${pastFixedDates.length} item(s) have fixed release dates in the past. Update to future dates or switch to immediate release.`}
                </p>
              </div>
            </div>
          </div>
        </DialogBody>

        <DialogFooter className="border-t border-[#1A373E] pt-3 flex justify-between items-center">
          <Button size="sm" variant="secondary" onClick={onClose}>
            Close
          </Button>
          {isCurrentlyPublished ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={handleAction}
              disabled={submitting}
              className="text-amber-400 border-amber-500/40 hover:bg-amber-500/10"
            >
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Unpublish Course (Set to Draft)'}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              onClick={handleAction}
              disabled={!canPublish || submitting}
            >
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Publish Course Now'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
