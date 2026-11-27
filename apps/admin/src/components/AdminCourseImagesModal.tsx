import React, { useState, useEffect, useRef } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
  Button,
  Badge,
  ImageUploader,
  useAuth,
} from '@abrainoconscious/ui';
import { Image as ImageIcon, Eye, Check, AlertTriangle, Loader2, CheckCircle2 } from 'lucide-react';
import { ProgramRow, ImageSrcSetMap, cn } from '@abrainoconscious/shared';

interface AdminCourseImagesModalProps {
  program: ProgramRow;
  isOpen: boolean;
  onClose: () => void;
  onSaved?: (updatedFields: Partial<ProgramRow>) => void;
}

export const AdminCourseImagesModal: React.FC<AdminCourseImagesModalProps> = ({
  program,
  isOpen,
  onClose,
  onSaved,
}) => {
  const { supabase } = useAuth();

  const [saving, setSaving] = useState(false);
  const [isAssetUploading, setIsAssetUploading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Active artwork tab: 'thumbnail' (16:9) | 'poster' (2:3) | 'cover' (wide-hero)
  const [activeTab, setActiveTab] = useState<'thumbnail' | 'poster' | 'cover'>('thumbnail');

  // Multi-surface preview sub-view
  const [previewSubTab, setPreviewSubTab] = useState<'card' | 'trending' | 'hero'>('card');

  // Working state for images
  const [thumbnailUrl, setThumbnailUrl] = useState<string>(program.thumbnail_url || '');
  const [thumbnailAlt, setThumbnailAlt] = useState<string>(program.thumbnail_alt || '');
  const [thumbnailSrcset, setThumbnailSrcset] = useState<ImageSrcSetMap | null>(
    (program.thumbnail_srcset as ImageSrcSetMap | null) || null
  );

  const [posterUrl, setPosterUrl] = useState<string>(program.poster_image_url || '');
  const [posterAlt, setPosterAlt] = useState<string>(program.poster_image_alt || '');
  const [posterSrcset, setPosterSrcset] = useState<ImageSrcSetMap | null>(
    (program.poster_srcset as ImageSrcSetMap | null) || null
  );

  const [coverUrl, setCoverUrl] = useState<string>(program.cover_image_url || '');
  const [coverAlt, setCoverAlt] = useState<string>(program.cover_image_alt || '');
  const [coverSrcset, setCoverSrcset] = useState<ImageSrcSetMap | null>(
    (program.cover_srcset as ImageSrcSetMap | null) || null
  );

  // Keep state in sync with external program prop only on modal open or program change
  const prevIsOpenRef = useRef(false);
  const prevProgramIdRef = useRef<string | null>(null);

  useEffect(() => {
    const isOpening = isOpen && !prevIsOpenRef.current;
    const isProgramSwitch = program.id !== prevProgramIdRef.current;

    if (isOpen && (isOpening || isProgramSwitch)) {
      setThumbnailUrl(program.thumbnail_url || '');
      setThumbnailAlt(program.thumbnail_alt || '');
      setThumbnailSrcset((program.thumbnail_srcset as ImageSrcSetMap | null) || null);

      setPosterUrl(program.poster_image_url || '');
      setPosterAlt(program.poster_image_alt || '');
      setPosterSrcset((program.poster_srcset as ImageSrcSetMap | null) || null);

      setCoverUrl(program.cover_image_url || '');
      setCoverAlt(program.cover_image_alt || '');
      setCoverSrcset((program.cover_srcset as ImageSrcSetMap | null) || null);

      setErrorMessage(null);
      setSuccessMessage(null);
    }
    prevIsOpenRef.current = isOpen;
    prevProgramIdRef.current = program.id;
  }, [isOpen, program]);

  const hasThumbnail = Boolean((thumbnailUrl || program.thumbnail_url || '').trim());
  const hasPoster = Boolean((posterUrl || program.poster_image_url || '').trim());
  const hasCover = Boolean((coverUrl || program.cover_image_url || '').trim());
  const isPublishReady = hasThumbnail && hasPoster;

  // Handle successful upload of any image type: update state and immediately persist to DB
  const handleUploadSuccess = async (
    kind: 'thumbnail' | 'poster' | 'cover',
    data: { primaryUrl: string; srcset: Record<string, string>; alt: string }
  ) => {
    if (kind === 'thumbnail') {
      setThumbnailUrl(data.primaryUrl);
      setThumbnailSrcset(data.srcset);
      if (data.alt) setThumbnailAlt(data.alt);
    } else if (kind === 'poster') {
      setPosterUrl(data.primaryUrl);
      setPosterSrcset(data.srcset);
      if (data.alt) setPosterAlt(data.alt);
    } else {
      setCoverUrl(data.primaryUrl);
      setCoverSrcset(data.srcset);
      if (data.alt) setCoverAlt(data.alt);
    }

    const effThumbnailUrl = kind === 'thumbnail' ? data.primaryUrl : (thumbnailUrl.trim() || program.thumbnail_url || null);
    const effThumbnailSrcset = kind === 'thumbnail' ? data.srcset : (thumbnailSrcset || (program.thumbnail_srcset as ImageSrcSetMap | null) || null);
    const effThumbnailAlt = kind === 'thumbnail' ? (data.alt || thumbnailAlt.trim() || null) : (thumbnailAlt.trim() || program.thumbnail_alt || null);

    const effPosterUrl = kind === 'poster' ? data.primaryUrl : (posterUrl.trim() || program.poster_image_url || null);
    const effPosterSrcset = kind === 'poster' ? data.srcset : (posterSrcset || (program.poster_srcset as ImageSrcSetMap | null) || null);
    const effPosterAlt = kind === 'poster' ? (data.alt || posterAlt.trim() || null) : (posterAlt.trim() || program.poster_image_alt || null);

    const effCoverUrl = kind === 'cover' ? data.primaryUrl : (coverUrl.trim() || program.cover_image_url || null);
    const effCoverSrcset = kind === 'cover' ? data.srcset : (coverSrcset || (program.cover_srcset as ImageSrcSetMap | null) || null);
    const effCoverAlt = kind === 'cover' ? (data.alt || coverAlt.trim() || null) : (coverAlt.trim() || program.cover_image_alt || null);

    const updatePayload: Partial<ProgramRow> = {
      thumbnail_url: effThumbnailUrl,
      thumbnail_alt: effThumbnailAlt,
      thumbnail_srcset: effThumbnailSrcset,
      poster_image_url: effPosterUrl,
      poster_image_alt: effPosterAlt,
      poster_srcset: effPosterSrcset,
      cover_image_url: effCoverUrl,
      cover_image_alt: effCoverAlt,
      cover_srcset: effCoverSrcset,
      updated_at: new Date().toISOString(),
    };

    try {
      const { error } = await supabase
        .from('programs')
        .update(updatePayload)
        .eq('id', program.id);

      if (error) throw error;

      const label = kind === 'thumbnail' ? '16:9 Thumbnail' : kind === 'poster' ? '2:3 Poster' : 'Wide Hero banner';
      setSuccessMessage(`${label} uploaded, processed to WebP, and saved to course.`);
      onSaved?.(updatePayload);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to save uploaded image.');
    }
  };

  // Handle remove of any image type
  const handleRemove = async (kind: 'thumbnail' | 'poster' | 'cover') => {
    if (kind === 'thumbnail') {
      setThumbnailUrl('');
      setThumbnailSrcset(null);
    } else if (kind === 'poster') {
      setPosterUrl('');
      setPosterSrcset(null);
    } else {
      setCoverUrl('');
      setCoverSrcset(null);
    }

    const effThumbnailUrl = kind === 'thumbnail' ? null : (thumbnailUrl.trim() || program.thumbnail_url || null);
    const effThumbnailSrcset = kind === 'thumbnail' ? null : (thumbnailSrcset || (program.thumbnail_srcset as ImageSrcSetMap | null) || null);
    const effThumbnailAlt = kind === 'thumbnail' ? null : (thumbnailAlt.trim() || program.thumbnail_alt || null);

    const effPosterUrl = kind === 'poster' ? null : (posterUrl.trim() || program.poster_image_url || null);
    const effPosterSrcset = kind === 'poster' ? null : (posterSrcset || (program.poster_srcset as ImageSrcSetMap | null) || null);
    const effPosterAlt = kind === 'poster' ? null : (posterAlt.trim() || program.poster_image_alt || null);

    const effCoverUrl = kind === 'cover' ? null : (coverUrl.trim() || program.cover_image_url || null);
    const effCoverSrcset = kind === 'cover' ? null : (coverSrcset || (program.cover_srcset as ImageSrcSetMap | null) || null);
    const effCoverAlt = kind === 'cover' ? null : (coverAlt.trim() || program.cover_image_alt || null);

    const updatePayload: Partial<ProgramRow> = {
      thumbnail_url: effThumbnailUrl,
      thumbnail_alt: effThumbnailAlt,
      thumbnail_srcset: effThumbnailSrcset,
      poster_image_url: effPosterUrl,
      poster_image_alt: effPosterAlt,
      poster_srcset: effPosterSrcset,
      cover_image_url: effCoverUrl,
      cover_image_alt: effCoverAlt,
      cover_srcset: effCoverSrcset,
      updated_at: new Date().toISOString(),
    };

    try {
      const { error } = await supabase
        .from('programs')
        .update(updatePayload)
        .eq('id', program.id);

      if (error) throw error;

      const label = kind === 'thumbnail' ? '16:9 Thumbnail' : kind === 'poster' ? '2:3 Poster' : 'Hero banner';
      setSuccessMessage(`${label} removed.`);
      onSaved?.(updatePayload);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to remove image.');
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    const effThumbnailUrl = thumbnailUrl.trim() || program.thumbnail_url || null;
    const effThumbnailSrcset = thumbnailSrcset || (program.thumbnail_srcset as ImageSrcSetMap | null) || null;
    const effThumbnailAlt = thumbnailAlt.trim() || program.thumbnail_alt || null;

    const effPosterUrl = posterUrl.trim() || program.poster_image_url || null;
    const effPosterSrcset = posterSrcset || (program.poster_srcset as ImageSrcSetMap | null) || null;
    const effPosterAlt = posterAlt.trim() || program.poster_image_alt || null;

    const effCoverUrl = coverUrl.trim() || program.cover_image_url || null;
    const effCoverSrcset = coverSrcset || (program.cover_srcset as ImageSrcSetMap | null) || null;
    const effCoverAlt = coverAlt.trim() || program.cover_image_alt || null;

    // Validate that at least one required image exists
    if (!effThumbnailUrl && !effPosterUrl) {
      setErrorMessage('Neither 16:9 Thumbnail nor 2:3 Poster has been uploaded. Please upload both images to prepare this course for publishing.');
      setSaving(false);
      return;
    }

    const updatePayload: Partial<ProgramRow> = {
      thumbnail_url: effThumbnailUrl,
      thumbnail_alt: effThumbnailAlt,
      thumbnail_srcset: effThumbnailSrcset,
      poster_image_url: effPosterUrl,
      poster_image_alt: effPosterAlt,
      poster_srcset: effPosterSrcset,
      cover_image_url: effCoverUrl,
      cover_image_alt: effCoverAlt,
      cover_srcset: effCoverSrcset,
      updated_at: new Date().toISOString(),
    };

    try {
      const { error } = await supabase
        .from('programs')
        .update(updatePayload)
        .eq('id', program.id);

      if (error) throw error;

      const hasBoth = Boolean(effThumbnailUrl) && Boolean(effPosterUrl);
      if (hasBoth) {
        setSuccessMessage('Course visuals saved successfully. Ready for publishing!');
      } else {
        const missing = !effThumbnailUrl ? '16:9 Thumbnail' : '2:3 Poster';
        setSuccessMessage(`Course visuals saved. Note: ${missing} is still required before this course can be published.`);
      }
      onSaved?.(updatePayload);
      setTimeout(() => {
        onClose();
      }, 700);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to save course images.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="4xl" className="max-w-4xl bg-[#081619] border-[#1A373E] overflow-x-hidden">
        <DialogHeader className="border-b border-[#1A373E] pb-3">
          <div className="flex items-center justify-between">
            <DialogTitle className="text-white text-base font-serif flex items-center gap-2">
              <ImageIcon className="h-5 w-5 text-amber-500" />
              Course Visuals & Media Management
            </DialogTitle>
            <div className="flex items-center gap-2">
              {isPublishReady ? (
                <span className="flex items-center gap-1.5 text-xs font-semibold text-emerald-400 bg-emerald-500/10 px-3 py-1 rounded-full border border-emerald-500/30">
                  <Check className="h-3.5 w-3.5 stroke-[3]" /> Publishing Ready
                </span>
              ) : !hasThumbnail && !hasPoster ? (
                <span className="flex items-center gap-1.5 text-xs font-semibold text-amber-400 bg-amber-500/10 px-3 py-1 rounded-full border border-amber-500/30">
                  <AlertTriangle className="h-3.5 w-3.5" /> Thumbnail & Poster Required
                </span>
              ) : !hasThumbnail ? (
                <span className="flex items-center gap-1.5 text-xs font-semibold text-amber-400 bg-amber-500/10 px-3 py-1 rounded-full border border-amber-500/30">
                  <AlertTriangle className="h-3.5 w-3.5" /> Thumbnail (16:9) Required
                </span>
              ) : (
                <span className="flex items-center gap-1.5 text-xs font-semibold text-amber-400 bg-amber-500/10 px-3 py-1 rounded-full border border-amber-500/30">
                  <AlertTriangle className="h-3.5 w-3.5" /> Poster (2:3) Required
                </span>
              )}
            </div>
          </div>
          <DialogDescription className="text-xs text-[#8D9FA4]">
            Configure artwork for <strong>{program.title}</strong>. Images are automatically magic-byte verified, cropped, converted to multi-density responsive WebP, and EXIF-stripped.
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-6 py-4 max-h-[75vh] overflow-y-auto overflow-x-hidden">
          {errorMessage && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
              {errorMessage}
            </div>
          )}

          {successMessage && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
              <span>{successMessage}</span>
            </div>
          )}

          {/* 3-Way Artwork Tab Selector */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 p-1.5 rounded-xl bg-[#040C0E] border border-[#1A373E]">
            {/* Tab 1: 16:9 Thumbnail */}
            <button
              type="button"
              onClick={() => setActiveTab('thumbnail')}
              className={cn(
                'flex items-center justify-between p-3 rounded-lg border text-left transition-all',
                activeTab === 'thumbnail'
                  ? 'bg-[#0E2024] border-amber-500 shadow-md ring-1 ring-amber-500/40'
                  : 'border-transparent hover:bg-[#081619] text-[#8D9FA4]'
              )}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="h-8 w-12 rounded bg-[#081619] border border-[#1A373E] overflow-hidden flex items-center justify-center shrink-0">
                  {thumbnailUrl ? (
                    <img src={thumbnailUrl} alt="Thumbnail" className="h-full w-full object-cover" />
                  ) : (
                    <ImageIcon className="h-4 w-4 text-[#8D9FA4]" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-bold text-white truncate">16:9 Thumbnail</span>
                    <span className="text-[10px] text-amber-400 font-semibold shrink-0">*Required</span>
                  </div>
                  <span className="text-[11px] text-[#8D9FA4] block truncate">Catalog & Player</span>
                </div>
              </div>
              <div className="shrink-0 ml-2">
                {hasThumbnail ? (
                  <span className="flex items-center gap-1 text-[11px] font-semibold text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/30">
                    <Check className="h-3 w-3 stroke-[3]" /> Ready
                  </span>
                ) : (
                  <span className="flex items-center gap-1 text-[11px] font-semibold text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded-full border border-amber-500/30">
                    <AlertTriangle className="h-3 w-3" /> Missing
                  </span>
                )}
              </div>
            </button>

            {/* Tab 2: 2:3 Poster */}
            <button
              type="button"
              onClick={() => setActiveTab('poster')}
              className={cn(
                'flex items-center justify-between p-3 rounded-lg border text-left transition-all',
                activeTab === 'poster'
                  ? 'bg-[#0E2024] border-amber-500 shadow-md ring-1 ring-amber-500/40'
                  : 'border-transparent hover:bg-[#081619] text-[#8D9FA4]'
              )}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="h-8 w-6 rounded bg-[#081619] border border-[#1A373E] overflow-hidden flex items-center justify-center shrink-0">
                  {posterUrl ? (
                    <img src={posterUrl} alt="Poster" className="h-full w-full object-cover" />
                  ) : (
                    <ImageIcon className="h-4 w-4 text-[#8D9FA4]" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-bold text-white truncate">2:3 Poster</span>
                    <span className="text-amber-400 text-[10px] font-semibold shrink-0">*Required</span>
                  </div>
                  <span className="text-[11px] text-[#8D9FA4] block truncate">Trending Poster</span>
                </div>
              </div>
              <div className="shrink-0 ml-2">
                {hasPoster ? (
                  <span className="flex items-center gap-1 text-[11px] font-semibold text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/30">
                    <Check className="h-3 w-3 stroke-[3]" /> Ready
                  </span>
                ) : (
                  <span className="flex items-center gap-1 text-[11px] font-semibold text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded-full border border-amber-500/30">
                    <AlertTriangle className="h-3 w-3" /> Missing
                  </span>
                )}
              </div>
            </button>

            {/* Tab 3: Wide Hero */}
            <button
              type="button"
              onClick={() => setActiveTab('cover')}
              className={cn(
                'flex items-center justify-between p-3 rounded-lg border text-left transition-all',
                activeTab === 'cover'
                  ? 'bg-[#0E2024] border-amber-500 shadow-md ring-1 ring-amber-500/40'
                  : 'border-transparent hover:bg-[#081619] text-[#8D9FA4]'
              )}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="h-8 w-12 rounded bg-[#081619] border border-[#1A373E] overflow-hidden flex items-center justify-center shrink-0">
                  {coverUrl ? (
                    <img src={coverUrl} alt="Cover" className="h-full w-full object-cover" />
                  ) : (
                    <ImageIcon className="h-4 w-4 text-[#8D9FA4]" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-bold text-white truncate">Wide Hero</span>
                    <span className="text-[#8D9FA4] text-[10px] shrink-0">Optional</span>
                  </div>
                  <span className="text-[11px] text-[#8D9FA4] block truncate">Landing Banner</span>
                </div>
              </div>
              <div className="shrink-0 ml-2">
                {hasCover ? (
                  <span className="flex items-center gap-1 text-[11px] font-semibold text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/30">
                    <Check className="h-3 w-3 stroke-[3]" /> Ready
                  </span>
                ) : (
                  <span className="text-[11px] text-[#8D9FA4] px-2 py-0.5">Optional</span>
                )}
              </div>
            </button>
          </div>

          {/* Active Asset Editor Container - Full Width, No Squeeze */}
          <div className="space-y-4">
            {activeTab === 'thumbnail' && (
              <ImageUploader
                key="tab-thumbnail"
                programId={program.id}
                kind="thumbnail"
                initialRatio="16:9"
                ratioLocked={true}
                hideHeader={true}
                hideRatioSelector={true}
                hidePreview={true}
                autoUploadOnSelect={true}
                title="16:9 Catalog Thumbnail"
                description="Primary artwork used on course cards, browse grids, search listings, and video player poster frame. Recommended: 1280 × 720 (or 1920 × 1080)."
                initialAlt={thumbnailAlt}
                currentImageUrl={thumbnailUrl}
                currentSrcset={thumbnailSrcset}
                supabase={supabase}
                onUploadingChange={setIsAssetUploading}
                onUploadSuccess={(data) => handleUploadSuccess('thumbnail', data)}
                onAltChange={setThumbnailAlt}
                onRemove={() => handleRemove('thumbnail')}
              />
            )}

            {activeTab === 'poster' && (
              <ImageUploader
                key="tab-poster"
                programId={program.id}
                kind="poster"
                initialRatio="2:3"
                ratioLocked={true}
                hideHeader={true}
                hideRatioSelector={true}
                hidePreview={true}
                autoUploadOnSelect={true}
                title="2:3 Streaming Poster"
                description="Vertical streaming-style poster used in trending cohort shelves, portrait carousels, and mobile featured hero. Recommended: 600 × 900 (or 1200 × 1800)."
                initialAlt={posterAlt}
                currentImageUrl={posterUrl}
                currentSrcset={posterSrcset}
                supabase={supabase}
                onUploadingChange={setIsAssetUploading}
                onUploadSuccess={(data) => handleUploadSuccess('poster', data)}
                onAltChange={setPosterAlt}
                onRemove={() => handleRemove('poster')}
              />
            )}

            {activeTab === 'cover' && (
              <ImageUploader
                key="tab-cover"
                programId={program.id}
                kind="cover"
                initialRatio="wide-hero"
                ratioLocked={true}
                hideHeader={true}
                hideRatioSelector={true}
                hidePreview={true}
                autoUploadOnSelect={true}
                title="Wide Hero Banner"
                description="High-resolution panoramic banner used for the hero background on the course landing page. Recommended: 1920 × 1080."
                initialAlt={coverAlt}
                currentImageUrl={coverUrl}
                currentSrcset={coverSrcset}
                supabase={supabase}
                onUploadingChange={setIsAssetUploading}
                onUploadSuccess={(data) => handleUploadSuccess('cover', data)}
                onAltChange={setCoverAlt}
                onRemove={() => handleRemove('cover')}
              />
            )}
          </div>

          {/* Live Multi-Surface Surface Preview */}
          <div className="rounded-2xl border border-[#1A373E] bg-[#040C0E] p-4 space-y-3">
            <div className="flex items-center justify-between border-b border-[#1A373E]/70 pb-3">
              <span className="text-xs font-bold text-white flex items-center gap-1.5">
                <Eye className="h-4 w-4 text-amber-500" />
                Live Multi-Surface Previews
              </span>
              <div className="flex items-center gap-1 rounded-lg bg-[#081619] p-0.5 border border-[#1A373E] text-xs">
                <button
                  type="button"
                  onClick={() => setPreviewSubTab('card')}
                  className={cn(
                    'px-3 py-1 rounded transition-colors',
                    previewSubTab === 'card'
                      ? 'bg-amber-500 text-black font-semibold'
                      : 'text-[#8D9FA4] hover:text-white'
                  )}
                >
                  Catalog Card (16:9)
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewSubTab('trending')}
                  className={cn(
                    'px-3 py-1 rounded transition-colors',
                    previewSubTab === 'trending'
                      ? 'bg-amber-500 text-black font-semibold'
                      : 'text-[#8D9FA4] hover:text-white'
                  )}
                >
                  Trending Poster (2:3)
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewSubTab('hero')}
                  className={cn(
                    'px-3 py-1 rounded transition-colors',
                    previewSubTab === 'hero'
                      ? 'bg-amber-500 text-black font-semibold'
                      : 'text-[#8D9FA4] hover:text-white'
                  )}
                >
                  Course Hero (Wide)
                </button>
              </div>
            </div>

            {/* Preview 1: Catalog Card (16:9 Thumbnail) */}
            {previewSubTab === 'card' && (
              <div className="flex justify-center p-6 bg-[#081619] rounded-xl border border-[#1A373E]/50">
                <div className="w-80 rounded-2xl border border-[#1A373E] bg-[#040C0E] overflow-hidden shadow-2xl">
                  <div className="relative aspect-video w-full overflow-hidden bg-gradient-to-br from-[#0E2024] to-[#040C0E]">
                    {thumbnailUrl ? (
                      <img
                        src={thumbnailUrl}
                        alt={thumbnailAlt || program.title}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full flex-col items-center justify-center text-[#8D9FA4] gap-1 bg-gradient-to-br from-[#102428] via-[#0A1A1D] to-[#040C0E]">
                        <ImageIcon className="h-8 w-8 text-[#1A373E]" />
                        <span className="text-[10px]">16:9 Thumbnail Fallback Gradient</span>
                      </div>
                    )}
                    <div className="absolute top-2 left-2 flex gap-1">
                      <Badge variant="amber" size="sm">
                        Course
                      </Badge>
                    </div>
                  </div>
                  <div className="p-3.5 space-y-1.5">
                    <h4 className="font-serif text-sm font-bold text-white line-clamp-1">
                      {program.title}
                    </h4>
                    <p className="text-[11px] text-[#8D9FA4] line-clamp-2">
                      {program.short_description || 'Master deep psychology and cognitive frameworks.'}
                    </p>
                    <div className="pt-2 flex items-center justify-between border-t border-[#1A373E]/60 text-xs">
                      <span className="font-bold text-white font-serif">
                        ₹{(program.price_paise / 100).toLocaleString('en-IN')}
                      </span>
                      <span className="text-[10px] text-amber-400 font-semibold">Start Learning &rarr;</span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Preview 2: Trending Poster (2:3) */}
            {previewSubTab === 'trending' && (
              <div className="flex justify-center p-6 bg-[#081619] rounded-xl border border-[#1A373E]/50">
                <div className="relative flex items-end">
                  <span className="font-serif text-8xl font-black text-amber-500 -mr-6 z-10 drop-shadow-2xl select-none">
                    1
                  </span>
                  <div className="w-52 overflow-hidden rounded-2xl border border-[#1A373E] bg-[#040C0E] shadow-2xl">
                    <div className="aspect-[2/3] w-full overflow-hidden bg-gradient-to-br from-[#0E2024] to-[#040C0E]">
                      {posterUrl ? (
                        <img
                          src={posterUrl}
                          alt={posterAlt || program.title}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full flex-col items-center justify-center p-4 text-center text-[#8D9FA4] gap-1 bg-gradient-to-b from-[#142B30] via-[#0E2024] to-[#040C0E]">
                          <ImageIcon className="h-8 w-8 text-[#1A373E]" />
                          <span className="text-[10px]">2:3 Poster Fallback Gradient</span>
                        </div>
                      )}
                    </div>
                    <div className="p-3 space-y-1">
                      <h4 className="font-serif text-xs font-bold text-white line-clamp-1">
                        {program.title}
                      </h4>
                      <span className="text-[10px] text-amber-400 font-semibold block">
                        Trending Cohort
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Preview 3: Course Hero Banner (Wide) */}
            {previewSubTab === 'hero' && (
              <div className="flex justify-center p-6 bg-[#081619] rounded-xl border border-[#1A373E]/50">
                <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-[#1A373E] bg-[#040C0E] shadow-2xl">
                  <div className="relative aspect-[21/9] w-full overflow-hidden bg-gradient-to-r from-[#040C0E] via-[#0E2024] to-[#040C0E]">
                    {coverUrl || thumbnailUrl ? (
                      <img
                        src={coverUrl || thumbnailUrl}
                        alt={coverAlt || program.title}
                        className="h-full w-full object-cover opacity-80"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-[#8D9FA4] text-xs bg-gradient-to-r from-[#0E2024] via-[#1A373E] to-[#0E2024]">
                        Hero Fallback Gradient
                      </div>
                    )}
                    <div className="absolute inset-0 bg-gradient-to-t from-[#040C0E] via-[#040C0E]/60 to-transparent flex flex-col justify-end p-4">
                      <span className="text-[10px] font-bold text-amber-400 uppercase tracking-wider">
                        Mastery Curriculum
                      </span>
                      <h3 className="font-serif text-base font-bold text-white line-clamp-1">
                        {program.title}
                      </h3>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </DialogBody>

        <DialogFooter className="border-t border-[#1A373E] pt-3 flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="text-xs">
            {isPublishReady ? (
              <span className="flex items-center gap-1.5 text-emerald-400 font-medium">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                Thumbnail &amp; Poster configured. Ready for publishing!
              </span>
            ) : (
              <span className="flex items-center gap-1.5 text-amber-400 font-medium">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                Thumbnail (16:9) and Poster (2:3) are required to publish.
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 self-end sm:self-auto">
            <Button size="sm" variant="secondary" onClick={onClose} disabled={saving}>
              Close
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={handleSave}
              disabled={saving || isAssetUploading}
              className="gap-1.5"
            >
              {saving ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Saving...
                </>
              ) : isAssetUploading ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Processing Asset...
                </>
              ) : (
                'Save Course Images'
              )}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
