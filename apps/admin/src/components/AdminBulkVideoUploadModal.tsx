import React, { useState, useRef, useEffect, useCallback } from 'react';
import * as tus from 'tus-js-client';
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
} from '@abrainoconscious/ui';
import { useAuth } from '@abrainoconscious/ui';
import { cleanFilenameToTitle } from '@abrainoconscious/shared';
import {
  createVideoUploadToken,
  getVideoServiceUrl,
  createRobustTusUpload,
} from '../lib/video-api';
import {
  UploadCloud,
  CheckCircle2,
  AlertTriangle,
  Play,
  Pause,
  X,
  FileVideo,
  Loader2,
  Plus,
} from 'lucide-react';

export interface UploadQueueItem {
  id: string;
  file: File;
  title: string;
  sizeBytes: number;
  progressPercent: number;
  speedMbps: number;
  status: 'queued' | 'uploading' | 'paused' | 'completed' | 'error';
  errorMessage?: string;
  errorDetails?: string;
  errorType?: string;
  canRetry?: boolean;
  videoId?: string;
  tusUpload?: tus.Upload;
  lastLoadedBytes?: number;
  lastProgressTimestamp?: number;
}

interface SectionOption {
  id: string;
  title: string;
}

interface AdminBulkVideoUploadModalProps {
  programId: string;
  sections: SectionOption[];
  isOpen: boolean;
  onClose: () => void;
  onComplete: () => void;
  onAddNewSection?: (title: string) => Promise<string | null>;
}

export const AdminBulkVideoUploadModal: React.FC<AdminBulkVideoUploadModalProps> = ({
  programId,
  sections,
  isOpen,
  onClose,
  onComplete,
  onAddNewSection,
}) => {
  const { supabase } = useAuth();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [targetSectionId, setTargetSectionId] = useState<string>(sections[0]?.id || '');
  const [newSectionTitle, setNewSectionTitle] = useState('');
  const [isCreatingNewSection, setIsCreatingNewSection] = useState(false);
  const [creatingSectionLoading, setCreatingSectionLoading] = useState(false);

  const [queue, setQueue] = useState<UploadQueueItem[]>([]);
  const [isDragOver, setIsDragOver] = useState(false);

  // Sync default target section if sections change
  useEffect(() => {
    if (!targetSectionId && sections.length > 0) {
      setTargetSectionId(sections[0].id);
    }
  }, [sections, targetSectionId]);

  const activeUploadsCount = queue.filter((item) => item.status === 'uploading').length;

  const handleFilesSelected = (files: FileList | null) => {
    if (!files || files.length === 0) return;

    const newItems: UploadQueueItem[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      // Only accept video extensions/types
      if (!file.name.match(/\.(mp4|mov|mkv|webm|m4v)$/i) && !file.type.startsWith('video/')) {
        continue;
      }

      newItems.push({
        id: `upload-${Date.now()}-${i}-${Math.random().toString(36).substring(2, 7)}`,
        file,
        title: cleanFilenameToTitle(file.name),
        sizeBytes: file.size,
        progressPercent: 0,
        speedMbps: 0,
        status: 'queued',
      });
    }

    setQueue((prev) => [...prev, ...newItems]);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(true);
  };

  const handleDragLeave = () => {
    setIsDragOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    handleFilesSelected(e.dataTransfer.files);
  };

  const handleTitleChange = (id: string, newTitle: string) => {
    setQueue((prev) =>
      prev.map((item) => (item.id === id ? { ...item, title: newTitle } : item))
    );
  };

  const handleRemoveItem = (id: string) => {
    setQueue((prev) => {
      const item = prev.find((it) => it.id === id);
      if (item?.tusUpload) {
        item.tusUpload.abort();
      }
      return prev.filter((it) => it.id !== id);
    });
  };

  const handleTogglePause = (id: string) => {
    setQueue((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        if (item.status === 'uploading' && item.tusUpload) {
          item.tusUpload.abort();
          return { ...item, status: 'paused', speedMbps: 0 };
        } else if (item.status === 'paused' && item.tusUpload) {
          item.tusUpload.start();
          return { ...item, status: 'uploading' };
        }
        return item;
      })
    );
  };

  const handleRetryItem = (id: string) => {
    setQueue((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        if (item.tusUpload) {
          try {
            item.tusUpload.abort();
          } catch {
            // ignore
          }
        }
        return {
          ...item,
          status: 'queued',
          errorMessage: undefined,
          errorDetails: undefined,
          errorType: undefined,
          canRetry: undefined,
          progressPercent: 0,
          speedMbps: 0,
          tusUpload: undefined,
        };
      })
    );
  };

  // Process the queue with max 2 concurrent uploads
  const processNextUploads = useCallback(async () => {
    if (!isOpen) return;

    const currentUploading = queue.filter((it) => it.status === 'uploading').length;
    if (currentUploading >= 2) return; // Max 2 concurrent

    const nextItem = queue.find((it) => it.status === 'queued');
    if (!nextItem) return;

    if (!targetSectionId) {
      alert('Please select or create a section before uploading videos.');
      return;
    }

    // Mark as uploading
    setQueue((prev) =>
      prev.map((it) => (it.id === nextItem.id ? { ...it, status: 'uploading' } : it))
    );

    try {
      const videoBase = getVideoServiceUrl();

      // Derive MIME from extension for formats browsers misreport (e.g. .mov, .mkv)
      const deriveMime = (f: File): string => {
        const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
        const mimeMap: Record<string, string> = {
          mp4: 'video/mp4',
          mov: 'video/quicktime',
          mkv: 'video/x-matroska',
          webm: 'video/webm',
          m4v: 'video/x-m4v',
          avi: 'video/x-msvideo',
        };
        return f.type || mimeMap[ext] || 'video/mp4';
      };
      const fileMime = deriveMime(nextItem.file);

      // Token MUST succeed — no fallback; propagate error to queue item
      let uploadAuth: { token: string; video_id: string; tus_endpoint?: string };
      try {
        uploadAuth = await createVideoUploadToken(supabase, {
          filename: nextItem.file.name,
          size: nextItem.file.size,
          mime: fileMime,
          title: nextItem.title,
        });
      } catch (tokenErr: unknown) {
        const msg = tokenErr instanceof Error ? tokenErr.message : 'Failed to get upload token';
        setQueue((prev) =>
          prev.map((it) =>
            it.id === nextItem.id
              ? { ...it, status: 'error', errorMessage: `Token error: ${msg}`, speedMbps: 0 }
              : it
          )
        );
        return;
      }

      const token = uploadAuth.token;
      const videoId = uploadAuth.video_id;
      const tusEndpoint = uploadAuth.tus_endpoint || `${videoBase}/files/`;

      // Create Tus Upload using robust wrapper
      const upload = createRobustTusUpload({
        file: nextItem.file,
        endpoint: tusEndpoint,
        token: token,
        refreshToken: async () => {
          const fresh = await createVideoUploadToken(supabase, {
            filename: nextItem.file.name,
            size: nextItem.file.size,
            mime: fileMime,
            video_id: videoId,
            title: nextItem.title,
          });
          return fresh.token;
        },
        metadata: {
          filename: nextItem.file.name,
          filetype: fileMime,
          video_id: videoId,
          upload_token: token,
          title: nextItem.title,
          program_id: programId,
          section_id: targetSectionId,
        },
        onError: (formattedErr, rawErr) => {
          console.error('Tus upload failed:', rawErr);
          setQueue((prev) =>
            prev.map((it) =>
              it.id === nextItem.id
                ? {
                    ...it,
                    status: 'error',
                    errorMessage: formattedErr.message,
                    errorDetails: formattedErr.details,
                    errorType: formattedErr.type,
                    canRetry: formattedErr.canRetry,
                    speedMbps: 0,
                  }
                : it
            )
          );
        },
        onProgress: (bytesUploaded, bytesTotal) => {
          const now = Date.now();
          const percent = Math.round((bytesUploaded / bytesTotal) * 100);

          setQueue((prev) =>
            prev.map((it) => {
              if (it.id !== nextItem.id) return it;

              const lastLoaded = it.lastLoadedBytes || 0;
              const lastTime = it.lastProgressTimestamp || now;
              const timeDiffSec = (now - lastTime) / 1000;
              const bytesDiff = bytesUploaded - lastLoaded;

              let speed = it.speedMbps;
              if (timeDiffSec >= 0.5) {
                // Calculate MB/s
                speed = Number(((bytesDiff / (1024 * 1024)) / timeDiffSec).toFixed(2));
              }

              return {
                ...it,
                progressPercent: percent,
                speedMbps: speed > 0 ? speed : it.speedMbps,
                lastLoadedBytes: bytesUploaded,
                lastProgressTimestamp: timeDiffSec >= 0.5 ? now : lastTime,
              };
            })
          );
        },
        onSuccess: async () => {
          // Upload complete! Create or save the lesson in DB
          try {
            await supabase.rpc('admin_save_lesson', {
              p_lesson: {
                section_id: targetSectionId,
                title: nextItem.title,
                type: 'video',
                video_id: videoId || null,
                is_published: true,
                release_mode: 'immediate',
              },
            });
          } catch (dbErr) {
            console.warn('Could not auto-create lesson via RPC, continuing:', dbErr);
          }

          setQueue((prev) =>
            prev.map((it) =>
              it.id === nextItem.id
                ? {
                    ...it,
                    status: 'completed',
                    progressPercent: 100,
                    speedMbps: 0,
                    videoId,
                  }
                : it
            )
          );
          onComplete();
        },
      });

      // Save upload reference
      setQueue((prev) =>
        prev.map((it) =>
          it.id === nextItem.id ? { ...it, tusUpload: upload, videoId } : it
        )
      );

      upload.start();
    } catch (err: unknown) {
      setQueue((prev) =>
        prev.map((it) =>
          it.id === nextItem.id
            ? {
                ...it,
                status: 'error',
                errorMessage: err instanceof Error ? err.message : 'Upload initialization failed',
              }
            : it
        )
      );
    }
  }, [isOpen, queue, targetSectionId, programId, supabase, onComplete]);

  // Trigger processing when queue changes
  useEffect(() => {
    if (activeUploadsCount < 2) {
      processNextUploads();
    }
  }, [queue, activeUploadsCount, processNextUploads]);

  const handleCreateSection = async () => {
    if (!newSectionTitle.trim() || !onAddNewSection) return;
    setCreatingSectionLoading(true);
    try {
      const newId = await onAddNewSection(newSectionTitle.trim());
      if (newId) {
        setTargetSectionId(newId);
        setIsCreatingNewSection(false);
        setNewSectionTitle('');
      }
    } catch (err) {
      console.error('Failed to create section:', err);
    } finally {
      setCreatingSectionLoading(false);
    }
  };

  const totalBytes = queue.reduce((acc, it) => acc + it.sizeBytes, 0);
  const completedCount = queue.filter((it) => it.status === 'completed').length;

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="xl" className="max-w-3xl bg-[#081619] border-[#1A373E]">
        <DialogHeader className="border-b border-[#1A373E] pb-3">
          <DialogTitle className="text-white text-lg font-serif flex items-center gap-2">
            <UploadCloud className="h-5 w-5 text-amber-500" />
            Bulk Video Uploader
          </DialogTitle>
          <DialogDescription className="text-xs text-[#8D9FA4]">
            Upload multiple video lessons with chunked resumable upload (tus.io). Up to 2 concurrent uploads, max 5 GB per video. Clean lesson titles generated automatically.
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-4 py-4 max-h-[65dvh] overflow-y-auto">
          {/* Target Section Picker */}
          <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-3 space-y-2">
            <label className="text-xs font-semibold text-white block">
              Destination Section for New Lessons:
            </label>
            {isCreatingNewSection ? (
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  placeholder="e.g. Module 2: Deep Focus Protocols"
                  value={newSectionTitle}
                  onChange={(e) => setNewSectionTitle(e.target.value)}
                  className="flex-1 rounded-lg border border-[#1A373E] bg-[#081619] px-3 py-1.5 text-xs text-white placeholder-[#8D9FA4]/50 focus:border-amber-500 focus:outline-none"
                />
                <Button
                  size="sm"
                  variant="primary"
                  onClick={handleCreateSection}
                  disabled={creatingSectionLoading || !newSectionTitle.trim()}
                >
                  {creatingSectionLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Create'}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setIsCreatingNewSection(false)}
                >
                  Cancel
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <select
                  value={targetSectionId}
                  onChange={(e) => setTargetSectionId(e.target.value)}
                  className="flex-1 rounded-lg border border-[#1A373E] bg-[#081619] px-3 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                >
                  {sections.length === 0 ? (
                    <option value="">No sections available (create one below)</option>
                  ) : (
                    sections.map((sec) => (
                      <option key={sec.id} value={sec.id}>
                        {sec.title}
                      </option>
                    ))
                  )}
                </select>
                {onAddNewSection && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => setIsCreatingNewSection(true)}
                    className="gap-1"
                  >
                    <Plus className="h-3.5 w-3.5" /> New Section
                  </Button>
                )}
              </div>
            )}
          </div>

          {/* Drag and Drop Zone */}
          <div
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            className={`cursor-pointer rounded-2xl border-2 border-dashed p-6 text-center transition-colors ${
              isDragOver
                ? 'border-amber-500 bg-amber-500/10'
                : 'border-[#1A373E] bg-[#040C0E]/50 hover:border-amber-500/40 hover:bg-[#040C0E]'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="video/mp4,video/quicktime,video/x-matroska,video/webm"
              className="hidden"
              onChange={(e) => handleFilesSelected(e.target.files)}
            />
            <div className="flex flex-col items-center justify-center gap-2">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#0E2024] text-amber-500">
                <UploadCloud className="h-6 w-6" />
              </div>
              <p className="text-xs font-semibold text-white">
                Drag & drop video files here, or <span className="text-amber-500 underline">browse</span>
              </p>
              <p className="text-[11px] text-[#8D9FA4]">
                Supported: MP4, MOV, MKV, WebM. Filenames like <code className="text-amber-400/80">01-mindset-fundamentals.mp4</code> will be auto-cleaned to <code className="text-amber-400/80">Mindset Fundamentals</code>.
              </p>
            </div>
          </div>

          {/* Queue List */}
          {queue.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-[#8D9FA4] px-1">
                <span>
                  Queue ({completedCount}/{queue.length} completed • {(totalBytes / (1024 * 1024)).toFixed(1)} MB total)
                </span>
                <span className="text-[11px]">Concurrent limit: 2</span>
              </div>

              <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                {queue.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-col gap-2 rounded-xl border border-[#1A373E] bg-[#040C0E] p-3 text-xs"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2 flex-1 min-w-0">
                        <FileVideo className="h-4 w-4 text-amber-500 shrink-0" />
                        <input
                          type="text"
                          value={item.title}
                          onChange={(e) => handleTitleChange(item.id, e.target.value)}
                          disabled={item.status === 'completed' || item.status === 'uploading'}
                          className="flex-1 rounded border border-transparent bg-transparent px-1 py-0.5 text-xs text-white font-medium hover:border-[#1A373E] focus:border-amber-500 focus:bg-[#081619] focus:outline-none truncate"
                        />
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-[11px] text-[#8D9FA4]">
                          {(item.sizeBytes / (1024 * 1024)).toFixed(1)} MB
                        </span>

                        {item.status === 'queued' && (
                          <Badge variant="neutral" size="sm">
                            Queued
                          </Badge>
                        )}
                        {item.status === 'uploading' && (
                          <Badge variant="amber" size="sm" className="gap-1 animate-pulse">
                            <Loader2 className="h-3 w-3 animate-spin" />
                            {item.progressPercent}% ({item.speedMbps} MB/s)
                          </Badge>
                        )}
                        {item.status === 'paused' && (
                          <Badge variant="neutral" size="sm">
                            Paused
                          </Badge>
                        )}
                        {item.status === 'completed' && (
                          <Badge variant="teal" size="sm" className="gap-1 text-emerald-400">
                            <CheckCircle2 className="h-3 w-3" /> Ready for Transcode
                          </Badge>
                        )}
                        {item.status === 'error' && (
                          <Badge variant="neutral" size="sm" className="gap-1 text-rose-400 border-rose-500/30">
                            <AlertTriangle className="h-3 w-3" /> Error
                          </Badge>
                        )}

                        {/* Controls */}
                        {item.status === 'uploading' && (
                          <button
                            type="button"
                            onClick={() => handleTogglePause(item.id)}
                            className="p-1 text-[#8D9FA4] hover:text-white"
                            title="Pause"
                          >
                            <Pause className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {item.status === 'paused' && (
                          <button
                            type="button"
                            onClick={() => handleTogglePause(item.id)}
                            className="p-1 text-amber-500 hover:text-white"
                            title="Resume"
                          >
                            <Play className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {item.status !== 'completed' && (
                          <button
                            type="button"
                            onClick={() => handleRemoveItem(item.id)}
                            className="p-1 text-[#8D9FA4] hover:text-rose-400"
                            title="Remove"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Progress Bar */}
                    {(item.status === 'uploading' || item.status === 'paused') && (
                      <div className="w-full bg-[#1A373E]/50 rounded-full h-1.5 overflow-hidden">
                        <div
                          className="bg-amber-500 h-full transition-all duration-200"
                          style={{ width: `${item.progressPercent}%` }}
                        />
                      </div>
                    )}

                    {item.errorMessage && (
                      <div className="space-y-1.5 p-2 rounded-lg bg-rose-500/10 border border-rose-500/20 text-xs">
                        <div className="flex items-center justify-between text-[11px] text-rose-300">
                          <span className="font-medium">{item.errorMessage}</span>
                          {item.status === 'error' && (
                            <button
                              type="button"
                              onClick={() => handleRetryItem(item.id)}
                              className="text-[11px] text-amber-400 hover:text-amber-300 font-semibold underline underline-offset-2 ml-2 flex-shrink-0"
                            >
                              Retry Upload
                            </button>
                          )}
                        </div>
                        {item.errorDetails && (
                          <details className="text-[10px] text-[#8D9FA4]">
                            <summary className="cursor-pointer hover:text-white transition-colors select-none font-medium">
                              Technical Details
                            </summary>
                            <pre className="mt-1 p-2 rounded bg-black/50 border border-rose-500/20 text-rose-300 font-mono text-[10px] whitespace-pre-wrap overflow-x-auto max-h-32">
                              {item.errorDetails}
                            </pre>
                          </details>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </DialogBody>

        <DialogFooter className="border-t border-[#1A373E] pt-3 flex justify-between items-center">
          <span className="text-[11px] text-[#8D9FA4]">
            {activeUploadsCount > 0 ? `${activeUploadsCount} active uploads running...` : 'Idle'}
          </span>
          <Button size="sm" variant="secondary" onClick={onClose}>
            {completedCount > 0 ? 'Close & View Lessons' : 'Cancel'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
