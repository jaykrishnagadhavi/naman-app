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
  Badge,
  ImageUploader,
  useAuth,
} from '@abrainoconscious/ui';
import { Image as ImageIcon, Eye, Check, AlertTriangle, Loader2 } from 'lucide-react';
import { ProgramRow, ImageSrcSetMap } from '@abrainoconscious/shared';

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
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Active preview sub-view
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

  const hasThumbnail = Boolean(thumbnailUrl.trim());
  const hasPoster = Boolean(posterUrl.trim());

  const handleSave = async () => {
    setSaving(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    const updatePayload: Partial<ProgramRow> = {
      thumbnail_url: thumbnailUrl.trim() || null,
      thumbnail_alt: thumbnailAlt.trim() || null,
      thumbnail_srcset: thumbnailSrcset || null,
      poster_image_url: posterUrl.trim() || null,
      poster_image_alt: posterAlt.trim() || null,
      poster_srcset: posterSrcset || null,
      cover_image_url: coverUrl.trim() || null,
      cover_image_alt: coverAlt.trim() || null,
      cover_srcset: coverSrcset || null,
      updated_at: new Date().toISOString(),
    };

    try {
      const { error } = await supabase
        .from('programs')
        .update(updatePayload)
        .eq('id', program.id);

      if (error) throw error;

      setSuccessMessage('Course visuals saved successfully.');
      if (onSaved) onSaved(updatePayload);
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
      <DialogContent size="lg" className="max-w-4xl bg-[#081619] border-[#1A373E]">
        <DialogHeader className="border-b border-[#1A373E] pb-3">
          <div className="flex items-center justify-between">
            <DialogTitle className="text-white text-base font-serif flex items-center gap-2">
              <ImageIcon className="h-5 w-5 text-amber-500" />
              Course Visuals & Media Management
            </DialogTitle>
            <div className="flex items-center gap-2">
              {hasThumbnail && hasPoster ? (
                <span className="flex items-center gap-1 text-[11px] font-semibold text-emerald-400 bg-emerald-500/10 px-2.5 py-0.5 rounded-full border border-emerald-500/30">
                  <Check className="h-3 w-3 stroke-[3]" /> Publishing Images Ready
                </span>
              ) : (
                <span className="flex items-center gap-1 text-[11px] font-semibold text-amber-400 bg-amber-500/10 px-2.5 py-0.5 rounded-full border border-amber-500/30">
                  <AlertTriangle className="h-3 w-3" /> Thumbnail & Poster Required
                </span>
              )}
            </div>
          </div>
          <DialogDescription className="text-xs text-[#8D9FA4]">
            Upload high-resolution images for <strong>{program.title}</strong>. Images are automatically validated (magic-byte check), cropped, EXIF-stripped, and converted to multi-density responsive WebP.
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-6 py-4 max-h-[70vh] overflow-y-auto">
          {errorMessage && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
              {errorMessage}
            </div>
          )}

          {successMessage && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-300">
              {successMessage}
            </div>
          )}

          {/* Grid: 3 Uploaders */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* 1. Catalog Thumbnail (16:9, Required) */}
            <div className="rounded-2xl border border-[#1A373E] bg-[#040C0E] p-4 flex flex-col justify-between space-y-3">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <h4 className="font-serif text-xs font-bold text-white flex items-center gap-1">
                    1. Thumbnail (16:9) <span className="text-amber-400">*</span>
                  </h4>
                  <Badge variant={hasThumbnail ? 'teal' : 'neutral'} size="sm">
                    {hasThumbnail ? 'Configured' : 'Required'}
                  </Badge>
                </div>
                <p className="text-[11px] text-[#8D9FA4] mb-3">
                  Catalog card & player poster frame. Recommended: 1280 × 720
                </p>
              </div>

              <ImageUploader
                programId={program.id}
                kind="thumbnail"
                initialRatio="16:9"
                initialAlt={thumbnailAlt}
                currentImageUrl={thumbnailUrl}
                currentSrcset={thumbnailSrcset}
                supabase={supabase}
                onUploadSuccess={({ primaryUrl, srcset }) => {
                  setThumbnailUrl(primaryUrl);
                  setThumbnailSrcset(srcset);
                }}
                onAltChange={setThumbnailAlt}
                onRemove={() => {
                  setThumbnailUrl('');
                  setThumbnailSrcset(null);
                }}
              />
            </div>

            {/* 2. Streaming Poster (2:3, Required) */}
            <div className="rounded-2xl border border-[#1A373E] bg-[#040C0E] p-4 flex flex-col justify-between space-y-3">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <h4 className="font-serif text-xs font-bold text-white flex items-center gap-1">
                    2. Poster (2:3) <span className="text-amber-400">*</span>
                  </h4>
                  <Badge variant={hasPoster ? 'teal' : 'neutral'} size="sm">
                    {hasPoster ? 'Configured' : 'Required'}
                  </Badge>
                </div>
                <p className="text-[11px] text-[#8D9FA4] mb-3">
                  Netflix-style vertical streaming poster. Recommended: 600 × 900
                </p>
              </div>

              <ImageUploader
                programId={program.id}
                kind="poster"
                initialRatio="2:3"
                initialAlt={posterAlt}
                currentImageUrl={posterUrl}
                currentSrcset={posterSrcset}
                supabase={supabase}
                onUploadSuccess={({ primaryUrl, srcset }) => {
                  setPosterUrl(primaryUrl);
                  setPosterSrcset(srcset);
                }}
                onAltChange={setPosterAlt}
                onRemove={() => {
                  setPosterUrl('');
                  setPosterSrcset(null);
                }}
              />
            </div>

            {/* 3. Wide Hero Banner (Wide, Optional) */}
            <div className="rounded-2xl border border-[#1A373E] bg-[#040C0E] p-4 flex flex-col justify-between space-y-3">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <h4 className="font-serif text-xs font-bold text-white">
                    3. Hero Banner (Wide)
                  </h4>
                  <Badge variant="outline" size="sm">
                    Optional
                  </Badge>
                </div>
                <p className="text-[11px] text-[#8D9FA4] mb-3">
                  Landing page hero background. Recommended: 1920 × 1080
                </p>
              </div>

              <ImageUploader
                programId={program.id}
                kind="cover"
                initialRatio="16:9"
                initialAlt={coverAlt}
                currentImageUrl={coverUrl}
                currentSrcset={coverSrcset}
                supabase={supabase}
                onUploadSuccess={({ primaryUrl, srcset }) => {
                  setCoverUrl(primaryUrl);
                  setCoverSrcset(srcset);
                }}
                onAltChange={setCoverAlt}
                onRemove={() => {
                  setCoverUrl('');
                  setCoverSrcset(null);
                }}
              />
            </div>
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
                  className={`px-3 py-1 rounded transition-colors ${
                    previewSubTab === 'card'
                      ? 'bg-amber-500 text-black font-semibold'
                      : 'text-[#8D9FA4] hover:text-white'
                  }`}
                >
                  Catalog Card (16:9)
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewSubTab('trending')}
                  className={`px-3 py-1 rounded transition-colors ${
                    previewSubTab === 'trending'
                      ? 'bg-amber-500 text-black font-semibold'
                      : 'text-[#8D9FA4] hover:text-white'
                  }`}
                >
                  Trending Poster (2:3)
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewSubTab('hero')}
                  className={`px-3 py-1 rounded transition-colors ${
                    previewSubTab === 'hero'
                      ? 'bg-amber-500 text-black font-semibold'
                      : 'text-[#8D9FA4] hover:text-white'
                  }`}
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

        <DialogFooter className="border-t border-[#1A373E] pt-3 flex justify-between">
          <Button size="sm" variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="primary"
            onClick={handleSave}
            disabled={saving}
            className="gap-1.5"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Save Course Images'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
