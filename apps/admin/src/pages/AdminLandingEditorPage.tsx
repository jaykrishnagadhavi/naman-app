import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  useAuth,
  Button,
  Badge,
  ErrorDetailsAlert,
  RichTextEditor,
  sanitizeRichText,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
} from '@abrainoconscious/ui';
import {
  fetchAdminLandingEditorData,
  saveLandingDraftSection,
  publishLandingDrafts,
  revertLandingDraftSection,
  createLandingPreviewToken,
  upsertAdminTestimonial,
  deleteAdminTestimonial,
  reorderAdminTestimonials,
  upsertAdminFaq,
  deleteAdminFaq,
  reorderAdminFaqs,
  updateSiteSettings,
  extractYouTubeVideoId,
  processAndUploadSiteAssetImage,
  getLandingUrl,
  DEFAULT_LANDING_SECTIONS,
  DEFAULT_PUBLIC_SITE_SETTINGS,
  HeroSectionSchema,
  StatsConfigSchema,
  PillarsSectionSchema,
  StoryPanelsSectionSchema,
  EmpathySectionSchema,
  HowItWorksSectionSchema,
  WhatsIncludedSectionSchema,
  ChannelSectionSchema,
  CreatorBioSectionSchema,
  PlansCopySectionSchema,
  FooterSectionSchema,
  TestimonialUpsertSchema,
  FaqUpsertSchema,
  type LandingSectionsMap,
  type LandingSectionKey,
  type LandingTestimonialItem,
  type LandingFaqItem,
  type LandingHelplineItem,
  type LandingEditorPayload,
} from '@abrainoconscious/shared';
import {
  Save,
  Eye,
  Upload,
  Rocket,
  RotateCcw,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  CheckCircle2,
  AlertTriangle,
  Lock,
  Sparkles,
  Youtube,
  MessageSquareQuote,
  HelpCircle,
  Scale,
  BookOpen,
  LayoutTemplate,
  Edit3,
  ExternalLink,
  RefreshCw,
} from 'lucide-react';

type EditorTab =
  | 'hero_stats'
  | 'story_empathy'
  | 'pillars_process'
  | 'channel_creator'
  | 'testimonials'
  | 'faqs'
  | 'plans_footer'
  | 'legal_support';

function mergeSectionsFromRows(rows: LandingEditorPayload['sections']): {
  draftMap: LandingSectionsMap;
  dirtyMap: Record<LandingSectionKey, boolean>;
} {
  const rawDraft: Record<string, unknown> = {};
  const dirtyMap: Record<LandingSectionKey, boolean> = {
    hero: false,
    stats_config: false,
    pillars: false,
    story_panels: false,
    empathy_questions: false,
    how_it_works: false,
    whats_included: false,
    channel: false,
    creator_bio: false,
    plans_copy: false,
    footer: false,
  };

  for (const row of rows) {
    const hasDraft = row.draft && Object.keys(row.draft).length > 0;
    rawDraft[row.key] = hasDraft ? row.draft : row.published;
    if (row.key in dirtyMap) {
      dirtyMap[row.key as LandingSectionKey] = Boolean(row.has_unpublished_changes);
    }
  }

  const safeParse = <T,>(schema: { safeParse: (v: unknown) => { success: boolean; data?: T } }, key: keyof LandingSectionsMap): T => {
    const candidate = rawDraft[key];
    if (candidate && typeof candidate === 'object') {
      const res = schema.safeParse(candidate);
      if (res.success && res.data !== undefined) return res.data;
    }
    return DEFAULT_LANDING_SECTIONS[key] as unknown as T;
  };

  return {
    draftMap: {
      hero: safeParse(HeroSectionSchema, 'hero'),
      stats_config: safeParse(StatsConfigSchema, 'stats_config'),
      pillars: safeParse(PillarsSectionSchema, 'pillars'),
      story_panels: safeParse(StoryPanelsSectionSchema, 'story_panels'),
      empathy_questions: safeParse(EmpathySectionSchema, 'empathy_questions'),
      how_it_works: safeParse(HowItWorksSectionSchema, 'how_it_works'),
      whats_included: safeParse(WhatsIncludedSectionSchema, 'whats_included'),
      channel: safeParse(ChannelSectionSchema, 'channel'),
      creator_bio: safeParse(CreatorBioSectionSchema, 'creator_bio'),
      plans_copy: safeParse(PlansCopySectionSchema, 'plans_copy'),
      footer: safeParse(FooterSectionSchema, 'footer'),
    },
    dirtyMap,
  };
}

export const AdminLandingEditorPage: React.FC = () => {
  const { supabase, profile } = useAuth();
  const isAdmin = profile?.role === 'admin';

  const [activeTab, setActiveTab] = useState<EditorTab>('hero_stats');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const [sections, setSections] = useState<LandingSectionsMap>(DEFAULT_LANDING_SECTIONS);
  const [serverDraftSnapshot, setServerDraftSnapshot] = useState<LandingSectionsMap>(DEFAULT_LANDING_SECTIONS);
  const [unpublishedMap, setUnpublishedMap] = useState<Record<LandingSectionKey, boolean>>({
    hero: false,
    stats_config: false,
    pillars: false,
    story_panels: false,
    empathy_questions: false,
    how_it_works: false,
    whats_included: false,
    channel: false,
    creator_bio: false,
    plans_copy: false,
    footer: false,
  });

  const [statsSummary, setStatsSummary] = useState({ students: 0, programs: 0, lessons: 0, hours: 0 });
  const [testimonials, setTestimonials] = useState<LandingTestimonialItem[]>([]);
  const [faqs, setFaqs] = useState<LandingFaqItem[]>([]);

  // Site settings legal + helplines + subscriber count
  const [legalForm, setLegalForm] = useState({
    terms_html: DEFAULT_PUBLIC_SITE_SETTINGS.terms_html,
    privacy_html: DEFAULT_PUBLIC_SITE_SETTINGS.privacy_html,
    refund_policy_html: DEFAULT_PUBLIC_SITE_SETTINGS.refund_policy_html,
    medical_disclaimer_html: DEFAULT_PUBLIC_SITE_SETTINGS.medical_disclaimer_html,
    channel_subscriber_count: 0,
    support_helplines: DEFAULT_PUBLIC_SITE_SETTINGS.support_helplines,
  });

  // Busy states & modals
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [showPublishModal, setShowPublishModal] = useState(false);
  const [revertTargetKey, setRevertTargetKey] = useState<LandingSectionKey | 'all' | null>(null);
  const [reverting, setReverting] = useState(false);
  const [openingPreview, setOpeningPreview] = useState(false);
  const [uploadingPortrait, setUploadingPortrait] = useState(false);

  // Testimonial modal state
  const [testimonialModalOpen, setTestimonialModalOpen] = useState(false);
  const [editingTestimonial, setEditingTestimonial] = useState<Partial<LandingTestimonialItem>>({
    name: '',
    role_or_city: '',
    quote: '',
    image_path: null,
    is_sample: false,
    is_published: false,
    sort_order: 0,
  });
  const [uploadingTestimonialPhoto, setUploadingTestimonialPhoto] = useState(false);
  const [savingTestimonial, setSavingTestimonial] = useState(false);

  // FAQ modal state
  const [faqModalOpen, setFaqModalOpen] = useState(false);
  const [editingFaq, setEditingFaq] = useState<Partial<LandingFaqItem>>({
    question: '',
    answer: '',
    category: 'general',
    is_published: true,
    sort_order: 0,
  });
  const [savingFaq, setSavingFaq] = useState(false);

  // Channel add video inputs
  const [newVideoUrl, setNewVideoUrl] = useState('');
  const [newVideoTitle, setNewVideoTitle] = useState('');
  const [newVideoDuration, setNewVideoDuration] = useState('');

  const portraitInputRef = useRef<HTMLInputElement>(null);
  const testimonialPhotoInputRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const showToast = (type: 'success' | 'error', message: string) => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    setToast({ type, message });
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 5000);
  };

  const loadEditor = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const payload = await fetchAdminLandingEditorData(supabase);
      const { draftMap, dirtyMap } = mergeSectionsFromRows(payload.sections);
      setSections(draftMap);
      setServerDraftSnapshot(draftMap);
      setUnpublishedMap(dirtyMap);
      setStatsSummary(payload.stats);
      setTestimonials(payload.testimonials);
      setFaqs(payload.faqs);
      setLegalForm({
        terms_html: payload.site_settings.terms_html,
        privacy_html: payload.site_settings.privacy_html,
        refund_policy_html: payload.site_settings.refund_policy_html,
        medical_disclaimer_html: payload.site_settings.medical_disclaimer_html,
        channel_subscriber_count: payload.site_settings.channel_subscriber_count || 0,
        support_helplines: payload.site_settings.support_helplines || [],
      });
    } catch (err) {
      setLoadError(err);
    } finally {
      setLoading(false);
    }
  }, [supabase]);

  useEffect(() => {
    loadEditor();
  }, [loadEditor]);

  // Track unsaved local edits vs last saved DB draft
  const localDirtyKeys = useMemo(() => {
    const keys: LandingSectionKey[] = [];
    (Object.keys(sections) as LandingSectionKey[]).forEach((k) => {
      if (JSON.stringify(sections[k]) !== JSON.stringify(serverDraftSnapshot[k])) {
        keys.push(k);
      }
    });
    return keys;
  }, [sections, serverDraftSnapshot]);

  const hasLocalUnsavedChanges = localDirtyKeys.length > 0;
  const unpublishedKeys = useMemo(
    () => (Object.keys(unpublishedMap) as LandingSectionKey[]).filter((k) => unpublishedMap[k]),
    [unpublishedMap]
  );

  // Warn before closing tab with unsaved edits
  useEffect(() => {
    if (!hasLocalUnsavedChanges) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [hasLocalUnsavedChanges]);

  const handleSaveSection = async (key: LandingSectionKey) => {
    setSavingKey(key);
    setActionError(null);
    try {
      const res = await saveLandingDraftSection(supabase, key, sections[key] as unknown as Record<string, unknown>);
      setServerDraftSnapshot((prev) => ({ ...prev, [key]: sections[key] }));
      setUnpublishedMap((prev) => ({
        ...prev,
        [key]: res.has_unpublished_changes !== undefined ? Boolean(res.has_unpublished_changes) : true,
      }));
      showToast('success', `Saved draft for "${key.replace('_', ' ')}".`);
    } catch (err) {
      setActionError(err);
    } finally {
      setSavingKey(null);
    }
  };

  const handleOpenPreview = async () => {
    setOpeningPreview(true);
    setActionError(null);
    try {
      const { token } = await createLandingPreviewToken(supabase);
      const previewUrl = getLandingUrl(`/preview?token=${encodeURIComponent(token)}`);
      window.open(previewUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setActionError(err);
    } finally {
      setOpeningPreview(false);
    }
  };

  const handleConfirmPublish = async () => {
    setPublishing(true);
    setActionError(null);
    try {
      // Save any local unsaved sections first so Publish matches what admin sees on screen
      for (const k of localDirtyKeys) {
        await saveLandingDraftSection(supabase, k, sections[k] as unknown as Record<string, unknown>);
      }
      const res = await publishLandingDrafts(supabase);
      setShowPublishModal(false);
      await loadEditor();
      showToast('success', `Published ${res.published_count} updated section(s) live.`);
    } catch (err) {
      setActionError(err);
    } finally {
      setPublishing(false);
    }
  };

  const handleConfirmRevert = async () => {
    if (!revertTargetKey) return;
    setReverting(true);
    setActionError(null);
    try {
      await revertLandingDraftSection(supabase, revertTargetKey === 'all' ? null : revertTargetKey);
      setRevertTargetKey(null);
      await loadEditor();
      showToast('success', 'Reverted draft back to published version.');
    } catch (err) {
      setActionError(err);
    } finally {
      setReverting(false);
    }
  };

  const handleUploadCreatorPortrait = async (file: File) => {
    setUploadingPortrait(true);
    setActionError(null);
    try {
      const uploaded = await processAndUploadSiteAssetImage({
        supabase,
        folder: 'creator',
        aspectRatio: 4 / 5,
        file,
      });
      setSections((prev) => ({
        ...prev,
        creator_bio: { ...prev.creator_bio, portrait_url: uploaded.primaryUrl },
      }));
      showToast('success', 'Creator portrait uploaded safely to site-assets. Click Save Draft to persist.');
    } catch (err) {
      setActionError(err);
    } finally {
      setUploadingPortrait(false);
    }
  };

  const handleUploadTestimonialPhoto = async (file: File) => {
    setUploadingTestimonialPhoto(true);
    setActionError(null);
    try {
      const uploaded = await processAndUploadSiteAssetImage({
        supabase,
        folder: 'testimonials',
        aspectRatio: 1,
        file,
      });
      setEditingTestimonial((prev) => ({ ...prev, image_path: uploaded.primaryUrl }));
    } catch (err) {
      setActionError(err);
    } finally {
      setUploadingTestimonialPhoto(false);
    }
  };

  const handleSaveTestimonial = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionError(null);
    const parsed = TestimonialUpsertSchema.safeParse({
      id: editingTestimonial.id || null,
      name: editingTestimonial.name || '',
      role_or_city: editingTestimonial.role_or_city || '',
      quote: editingTestimonial.quote || '',
      image_path: editingTestimonial.image_path || null,
      is_sample: Boolean(editingTestimonial.is_sample),
      is_published: Boolean(editingTestimonial.is_published),
      sort_order: Number(editingTestimonial.sort_order ?? testimonials.length),
    });

    if (!parsed.success) {
      setActionError({ message: parsed.error.issues[0]?.message || 'Check testimonial fields.' });
      return;
    }

    setSavingTestimonial(true);
    try {
      await upsertAdminTestimonial(supabase, parsed.data);
      setTestimonialModalOpen(false);
      await loadEditor();
      showToast('success', 'Testimonial saved.');
    } catch (err) {
      setActionError(err);
    } finally {
      setSavingTestimonial(false);
    }
  };

  const handleMoveTestimonial = async (index: number, dir: -1 | 1) => {
    const targetIdx = index + dir;
    if (targetIdx < 0 || targetIdx >= testimonials.length) return;
    const next = [...testimonials];
    const [moved] = next.splice(index, 1);
    next.splice(targetIdx, 0, moved);
    setTestimonials(next);
    try {
      await reorderAdminTestimonials(
        supabase,
        next.map((t) => t.id)
      );
      showToast('success', 'Updated testimonial display order.');
    } catch (err) {
      setActionError(err);
      await loadEditor();
    }
  };

  const handleDeleteTestimonial = async (id: string) => {
    if (!window.confirm('Delete this testimonial permanently?')) return;
    setActionError(null);
    try {
      await deleteAdminTestimonial(supabase, id);
      await loadEditor();
      showToast('success', 'Testimonial deleted.');
    } catch (err) {
      setActionError(err);
    }
  };

  const handleSaveFaq = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionError(null);
    const parsed = FaqUpsertSchema.safeParse({
      id: editingFaq.id || null,
      question: editingFaq.question || '',
      answer: editingFaq.answer || '',
      category: editingFaq.category || 'general',
      is_published: editingFaq.is_published !== false,
      sort_order: Number(editingFaq.sort_order ?? faqs.length),
    });
    if (!parsed.success) {
      setActionError({ message: parsed.error.issues[0]?.message || 'Check FAQ fields.' });
      return;
    }

    setSavingFaq(true);
    try {
      await upsertAdminFaq(supabase, parsed.data);
      setFaqModalOpen(false);
      await loadEditor();
      showToast('success', 'FAQ saved.');
    } catch (err) {
      setActionError(err);
    } finally {
      setSavingFaq(false);
    }
  };

  const handleMoveFaq = async (index: number, dir: -1 | 1) => {
    const targetIdx = index + dir;
    if (targetIdx < 0 || targetIdx >= faqs.length) return;
    const next = [...faqs];
    const [moved] = next.splice(index, 1);
    next.splice(targetIdx, 0, moved);
    setFaqs(next);
    try {
      await reorderAdminFaqs(
        supabase,
        next.map((f) => f.id)
      );
      showToast('success', 'Updated FAQ order.');
    } catch (err) {
      setActionError(err);
      await loadEditor();
    }
  };

  const handleDeleteFaq = async (id: string) => {
    if (!window.confirm('Delete this FAQ entry?')) return;
    setActionError(null);
    try {
      await deleteAdminFaq(supabase, id);
      await loadEditor();
      showToast('success', 'FAQ deleted.');
    } catch (err) {
      setActionError(err);
    }
  };

  const handleSaveLegalAndHelplines = async () => {
    if (!isAdmin) return;
    setSavingKey('legal');
    setActionError(null);
    try {
      await updateSiteSettings(supabase, {
        terms_html: sanitizeRichText(legalForm.terms_html),
        privacy_html: sanitizeRichText(legalForm.privacy_html),
        refund_policy_html: sanitizeRichText(legalForm.refund_policy_html),
        medical_disclaimer_html: sanitizeRichText(legalForm.medical_disclaimer_html),
        channel_subscriber_count: Math.max(0, Number(legalForm.channel_subscriber_count) || 0),
        support_helplines: legalForm.support_helplines,
      });
      await loadEditor();
      showToast('success', 'Saved legal policies and crisis helplines to site_settings.');
    } catch (err) {
      setActionError(err);
    } finally {
      setSavingKey(null);
    }
  };

  const handleAddChannelVideo = () => {
    const videoId = extractYouTubeVideoId(newVideoUrl);
    if (!videoId) {
      setActionError({ message: 'Please enter a valid YouTube video URL or 11-character video ID.' });
      return;
    }
    if (!newVideoTitle.trim()) {
      setActionError({ message: 'Please provide a title for the video.' });
      return;
    }
    setActionError(null);
    setSections((prev) => ({
      ...prev,
      channel: {
        ...prev.channel,
        videos: [
          ...prev.channel.videos,
          {
            url: `https://www.youtube.com/watch?v=${videoId}`,
            videoId,
            title: newVideoTitle.trim(),
            duration: newVideoDuration.trim(),
          },
        ],
      },
    }));
    setNewVideoUrl('');
    setNewVideoTitle('');
    setNewVideoDuration('');
  };

  const tabs: Array<{ id: EditorTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'hero_stats', label: 'Hero & Stats', icon: Sparkles },
    { id: 'story_empathy', label: 'Story & Empathy', icon: BookOpen },
    { id: 'pillars_process', label: 'Pillars & How It Works', icon: LayoutTemplate },
    { id: 'channel_creator', label: 'Channel & Creator', icon: Youtube },
    { id: 'testimonials', label: 'Testimonials', icon: MessageSquareQuote },
    { id: 'faqs', label: 'FAQs', icon: HelpCircle },
    { id: 'plans_footer', label: 'Plans & Footer', icon: Edit3 },
    { id: 'legal_support', label: 'Legal & Helplines', icon: Scale },
  ];

  const renderSectionSaveBar = (key: LandingSectionKey, label: string) => {
    const isLocallyChanged = localDirtyKeys.includes(key);
    const isUnpublished = unpublishedMap[key];
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-[#1A373E]">
        <div className="flex items-center gap-2 text-xs">
          {isLocallyChanged && (
            <Badge variant="amber" size="sm">
              Unsaved local edits
            </Badge>
          )}
          {!isLocallyChanged && isUnpublished && (
            <Badge variant="outline" size="sm" className="text-amber-300 border-amber-500/40">
              Draft differs from live site
            </Badge>
          )}
          {!isLocallyChanged && !isUnpublished && (
            <Badge variant="teal" size="sm">
              In sync with live site
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-2">
          {(isLocallyChanged || isUnpublished) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setRevertTargetKey(key)}
            >
              <RotateCcw className="h-3.5 w-3.5 mr-1.5" />
              Revert to Published
            </Button>
          )}
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={savingKey === key}
            onClick={() => handleSaveSection(key)}
          >
            <Save className="h-3.5 w-3.5 mr-1.5" />
            {savingKey === key ? 'Saving...' : `Save ${label} Draft`}
          </Button>
        </div>
      </div>
    );
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-10 w-64 rounded-xl bg-[#081619] animate-pulse" />
        <div className="h-96 rounded-2xl border border-[#1A373E] bg-[#081619] animate-pulse" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="space-y-4">
        <ErrorDetailsAlert error={loadError} title="Unable to load Landing Page CMS" />
        <Button variant="primary" onClick={loadEditor}>
          <RefreshCw className="h-4 w-4 mr-2" /> Retry Loading
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Top Action Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 border-b border-[#1A373E] pb-5">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="font-serif text-2xl sm:text-3xl font-bold text-white">
              Landing Page Editor
            </h1>
            {unpublishedKeys.length > 0 && (
              <Badge variant="amber" size="sm">
                {unpublishedKeys.length} unpublished section{unpublishedKeys.length > 1 ? 's' : ''}
              </Badge>
            )}
            {hasLocalUnsavedChanges && (
              <Badge variant="outline" size="sm" className="text-rose-300 border-rose-500/40">
                Unsaved changes in form
              </Badge>
            )}
          </div>
          <p className="text-xs text-[#8D9FA4] mt-1">
            Edit homepage drafts safely, inspect via private preview, and publish live to {getLandingUrl()}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <a
            href={getLandingUrl('/')}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#1A373E] bg-[#081619] px-3.5 py-2 text-xs font-medium text-[#E1E8EA] hover:text-white"
          >
            Live Site <ExternalLink className="h-3.5 w-3.5" />
          </a>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={openingPreview}
            onClick={handleOpenPreview}
          >
            <Eye className="h-3.5 w-3.5 mr-1.5" />
            {openingPreview ? 'Generating Token...' : 'Private Preview'}
          </Button>
          {unpublishedKeys.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setRevertTargetKey('all')}
            >
              <RotateCcw className="h-3.5 w-3.5 mr-1.5" />
              Revert All Drafts
            </Button>
          )}
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => setShowPublishModal(true)}
          >
            <Rocket className="h-3.5 w-3.5 mr-1.5" />
            Publish Changes
          </Button>
        </div>
      </div>

      {toast && (
        <div
          role="status"
          className={`rounded-xl border px-4 py-3 text-xs flex items-center gap-2 ${
            toast.type === 'success'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0" />
          )}
          <span>{toast.message}</span>
        </div>
      )}

      {actionError ? <ErrorDetailsAlert error={actionError} onDismiss={() => setActionError(null)} /> : null}

      {/* Tabs Navigation */}
      <div className="flex flex-wrap gap-2 border-b border-[#1A373E] pb-3">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors ${
                active
                  ? 'bg-amber-500 text-black'
                  : 'border border-[#1A373E] bg-[#081619] text-[#8D9FA4] hover:text-white'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: HERO & STATS */}
      {activeTab === 'hero_stats' && (
        <div className="space-y-6">
          <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-6 space-y-5">
            <h2 className="font-serif text-lg font-bold text-white">Hero Section</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="space-y-1">
                <label className="font-semibold text-white">Eyebrow Label</label>
                <input
                  type="text"
                  value={sections.hero.eyebrow}
                  onChange={(e) =>
                    setSections((p) => ({ ...p, hero: { ...p.hero, eyebrow: e.target.value } }))
                  }
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="font-semibold text-white">Default CTA Program Slug (optional)</label>
                <input
                  type="text"
                  placeholder="Leave blank to auto-pick featured cohort"
                  value={sections.hero.default_program_slug}
                  onChange={(e) =>
                    setSections((p) => ({ ...p, hero: { ...p.hero, default_program_slug: e.target.value } }))
                  }
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white font-mono"
                />
              </div>
              <div className="md:col-span-2 space-y-1">
                <label htmlFor="hero-headline-input" className="font-semibold text-white">Hero Headline (H1)</label>
                <input
                  id="hero-headline-input"
                  type="text"
                  value={sections.hero.headline}
                  onChange={(e) =>
                    setSections((p) => ({ ...p, hero: { ...p.hero, headline: e.target.value } }))
                  }
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white font-serif text-base"
                />
              </div>
              <div className="md:col-span-2 space-y-1">
                <label className="font-semibold text-white">Subheadline</label>
                <textarea
                  rows={3}
                  value={sections.hero.subhead}
                  onChange={(e) =>
                    setSections((p) => ({ ...p, hero: { ...p.hero, subhead: e.target.value } }))
                  }
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="font-semibold text-white">Primary CTA Label</label>
                <input
                  type="text"
                  value={sections.hero.primary_cta}
                  onChange={(e) =>
                    setSections((p) => ({ ...p, hero: { ...p.hero, primary_cta: e.target.value } }))
                  }
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="font-semibold text-white">Secondary CTA Label</label>
                <input
                  type="text"
                  value={sections.hero.secondary_cta}
                  onChange={(e) =>
                    setSections((p) => ({ ...p, hero: { ...p.hero, secondary_cta: e.target.value } }))
                  }
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                />
              </div>
              <div className="md:col-span-2 space-y-1">
                <label className="font-semibold text-white">Trust Line</label>
                <input
                  type="text"
                  value={sections.hero.trust_line}
                  onChange={(e) =>
                    setSections((p) => ({ ...p, hero: { ...p.hero, trust_line: e.target.value } }))
                  }
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                />
              </div>
            </div>
            {renderSectionSaveBar('hero', 'Hero')}
          </div>

          <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-6 space-y-5">
            <div>
              <h2 className="font-serif text-lg font-bold text-white">Live Stats Strip Visibility</h2>
              <p className="text-xs text-[#8D9FA4]">
                Counts come directly from the database. Zero metrics auto-hide publicly; toggle off early metrics below if desired.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
              {(
                [
                  { k: 'show_students', labelKey: 'students', val: statsSummary.students, name: 'Learners' },
                  { k: 'show_programs', labelKey: 'programs', val: statsSummary.programs, name: 'Programs' },
                  { k: 'show_lessons', labelKey: 'lessons', val: statsSummary.lessons, name: 'Lessons' },
                  { k: 'show_hours', labelKey: 'hours', val: statsSummary.hours, name: 'Hours' },
                ] as const
              ).map((item) => (
                <div key={item.k} className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-white">{item.name}</span>
                    <span className="font-mono text-amber-400 font-bold">Live: {item.val}</span>
                  </div>
                  <label className="flex items-center gap-2 cursor-pointer text-[#8D9FA4]">
                    <input
                      type="checkbox"
                      checked={sections.stats_config[item.k]}
                      onChange={(e) =>
                        setSections((p) => ({
                          ...p,
                          stats_config: { ...p.stats_config, [item.k]: e.target.checked },
                        }))
                      }
                    />
                    <span>Show if &gt; 0</span>
                  </label>
                  <input
                    type="text"
                    aria-label={`${item.name} stat label`}
                    value={sections.stats_config.labels[item.labelKey]}
                    onChange={(e) =>
                      setSections((p) => ({
                        ...p,
                        stats_config: {
                          ...p.stats_config,
                          labels: { ...p.stats_config.labels, [item.labelKey]: e.target.value },
                        },
                      }))
                    }
                    className="w-full rounded-lg border border-[#1A373E] bg-[#081619] px-2.5 py-1.5 text-white"
                  />
                </div>
              ))}
            </div>
            {renderSectionSaveBar('stats_config', 'Stats Config')}
          </div>
        </div>
      )}

      {/* TAB 2: STORY PANELS & EMPATHY QUESTIONS */}
      {activeTab === 'story_empathy' && (
        <div className="space-y-6">
          <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-6 space-y-5">
            <h2 className="font-serif text-lg font-bold text-white">6 Story Panels (Cream Paper Band)</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="space-y-1">
                <label className="font-semibold text-white">Band Headline</label>
                <input
                  type="text"
                  value={sections.story_panels.headline}
                  onChange={(e) =>
                    setSections((p) => ({ ...p, story_panels: { ...p.story_panels, headline: e.target.value } }))
                  }
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="font-semibold text-white">Band Subheading</label>
                <input
                  type="text"
                  value={sections.story_panels.subheading}
                  onChange={(e) =>
                    setSections((p) => ({ ...p, story_panels: { ...p.story_panels, subheading: e.target.value } }))
                  }
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              {sections.story_panels.panels.map((panel, idx) => (
                <div key={idx} className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-4 space-y-2.5">
                  <div className="flex items-center gap-2">
                    <span className="font-serif font-bold text-amber-400">#{panel.num}</span>
                    <input
                      type="text"
                      value={panel.title}
                      onChange={(e) =>
                        setSections((p) => {
                          const panels = [...p.story_panels.panels];
                          panels[idx] = { ...panels[idx], title: e.target.value };
                          return { ...p, story_panels: { ...p.story_panels, panels } };
                        })
                      }
                      className="flex-1 rounded-lg border border-[#1A373E] bg-[#081619] px-2.5 py-1.5 text-white font-semibold"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={panel.pillar}
                      onChange={(e) =>
                        setSections((p) => {
                          const panels = [...p.story_panels.panels];
                          panels[idx] = { ...panels[idx], pillar: e.target.value };
                          return { ...p, story_panels: { ...p.story_panels, panels } };
                        })
                      }
                      placeholder="Pillar"
                      className="rounded-lg border border-[#1A373E] bg-[#081619] px-2.5 py-1.5 text-white"
                    />
                    <select
                      value={panel.illustration}
                      onChange={(e) =>
                        setSections((p) => {
                          const panels = [...p.story_panels.panels];
                          panels[idx] = { ...panels[idx], illustration: e.target.value };
                          return { ...p, story_panels: { ...p.story_panels, panels } };
                        })
                      }
                      className="rounded-lg border border-[#1A373E] bg-[#081619] px-2.5 py-1.5 text-white"
                    >
                      <option value="desk-focus">SVG: Desk Focus</option>
                      <option value="mind-untangle">SVG: Mind Untangle</option>
                      <option value="phone-friction">SVG: Phone Friction</option>
                      <option value="grounded-calm">SVG: Grounded Calm</option>
                      <option value="memory-map">SVG: Memory Map</option>
                      <option value="steady-compass">SVG: Steady Compass</option>
                    </select>
                  </div>
                  <textarea
                    rows={2}
                    value={panel.beforeText}
                    onChange={(e) =>
                      setSections((p) => {
                        const panels = [...p.story_panels.panels];
                        panels[idx] = { ...panels[idx], beforeText: e.target.value };
                        return { ...p, story_panels: { ...p.story_panels, panels } };
                      })
                    }
                    placeholder="Before state..."
                    className="w-full rounded-lg border border-[#1A373E] bg-[#081619] p-2 text-rose-200"
                  />
                  <textarea
                    rows={2}
                    value={panel.afterText}
                    onChange={(e) =>
                      setSections((p) => {
                        const panels = [...p.story_panels.panels];
                        panels[idx] = { ...panels[idx], afterText: e.target.value };
                        return { ...p, story_panels: { ...p.story_panels, panels } };
                      })
                    }
                    placeholder="After shift..."
                    className="w-full rounded-lg border border-[#1A373E] bg-[#081619] p-2 text-emerald-200"
                  />
                </div>
              ))}
            </div>
            {renderSectionSaveBar('story_panels', 'Story Panels')}
          </div>

          <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-6 space-y-5">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div>
                <h2 className="font-serif text-lg font-bold text-white">“Let&apos;s Talk About YOU” Empathy List</h2>
                <p className="text-xs text-[#8D9FA4]">Add, remove, or reorder resonance prompts.</p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setSections((p) => ({
                    ...p,
                    empathy_questions: {
                      ...p.empathy_questions,
                      items: [
                        ...p.empathy_questions.items,
                        { id: `emp-${Date.now()}`, question: 'New resonance question', subtext: 'Calm supporting insight.' },
                      ],
                    },
                  }))
                }
              >
                <Plus className="h-3.5 w-3.5 mr-1.5" /> Add Question
              </Button>
            </div>

            <div className="space-y-3 text-xs">
              {sections.empathy_questions.items.map((item, idx) => (
                <div key={item.id} className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-amber-400 font-bold">#{idx + 1}</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        aria-label="Move question up"
                        onClick={() => {
                          if (idx === 0) return;
                          setSections((p) => {
                            const items = [...p.empathy_questions.items];
                            const [moved] = items.splice(idx, 1);
                            items.splice(idx - 1, 0, moved);
                            return { ...p, empathy_questions: { ...p.empathy_questions, items } };
                          });
                        }}
                        className="p-1 text-[#8D9FA4] hover:text-white"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label="Move question down"
                        onClick={() => {
                          if (idx === sections.empathy_questions.items.length - 1) return;
                          setSections((p) => {
                            const items = [...p.empathy_questions.items];
                            const [moved] = items.splice(idx, 1);
                            items.splice(idx + 1, 0, moved);
                            return { ...p, empathy_questions: { ...p.empathy_questions, items } };
                          });
                        }}
                        className="p-1 text-[#8D9FA4] hover:text-white"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label="Delete question"
                        onClick={() =>
                          setSections((p) => ({
                            ...p,
                            empathy_questions: {
                              ...p.empathy_questions,
                              items: p.empathy_questions.items.filter((_, i) => i !== idx),
                            },
                          }))
                        }
                        className="p-1 text-rose-400 hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <input
                    type="text"
                    value={item.question}
                    onChange={(e) =>
                      setSections((p) => {
                        const items = [...p.empathy_questions.items];
                        items[idx] = { ...items[idx], question: e.target.value };
                        return { ...p, empathy_questions: { ...p.empathy_questions, items } };
                      })
                    }
                    className="w-full rounded-lg border border-[#1A373E] bg-[#081619] px-3 py-1.5 text-white font-semibold"
                  />
                  <input
                    type="text"
                    value={item.subtext}
                    onChange={(e) =>
                      setSections((p) => {
                        const items = [...p.empathy_questions.items];
                        items[idx] = { ...items[idx], subtext: e.target.value };
                        return { ...p, empathy_questions: { ...p.empathy_questions, items } };
                      })
                    }
                    className="w-full rounded-lg border border-[#1A373E] bg-[#081619] px-3 py-1.5 text-[#8D9FA4]"
                  />
                </div>
              ))}
            </div>
            {renderSectionSaveBar('empathy_questions', 'Empathy Questions')}
          </div>
        </div>
      )}

      {/* TAB 3: PILLARS, HOW IT WORKS & WHAT'S INCLUDED */}
      {activeTab === 'pillars_process' && (
        <div className="space-y-6">
          <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-6 space-y-4">
            <h2 className="font-serif text-lg font-bold text-white">Four Pillars Copy</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              {sections.pillars.items.map((pillar, idx) => (
                <div key={pillar.id} className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-4 space-y-2">
                  <span className="text-[10px] font-mono uppercase text-amber-400">{pillar.id}</span>
                  <input
                    type="text"
                    value={pillar.title}
                    onChange={(e) =>
                      setSections((p) => {
                        const items = [...p.pillars.items];
                        items[idx] = { ...items[idx], title: e.target.value };
                        return { ...p, pillars: { ...p.pillars, items } };
                      })
                    }
                    className="w-full rounded-lg border border-[#1A373E] bg-[#081619] px-2.5 py-1.5 text-white font-bold"
                  />
                  <input
                    type="text"
                    value={pillar.tagline}
                    onChange={(e) =>
                      setSections((p) => {
                        const items = [...p.pillars.items];
                        items[idx] = { ...items[idx], tagline: e.target.value };
                        return { ...p, pillars: { ...p.pillars, items } };
                      })
                    }
                    className="w-full rounded-lg border border-[#1A373E] bg-[#081619] px-2.5 py-1.5 text-amber-300"
                  />
                  <textarea
                    rows={2}
                    value={pillar.description}
                    onChange={(e) =>
                      setSections((p) => {
                        const items = [...p.pillars.items];
                        items[idx] = { ...items[idx], description: e.target.value };
                        return { ...p, pillars: { ...p.pillars, items } };
                      })
                    }
                    className="w-full rounded-lg border border-[#1A373E] bg-[#081619] p-2 text-[#E1E8EA]"
                  />
                </div>
              ))}
            </div>
            {renderSectionSaveBar('pillars', 'Pillars')}
          </div>

          <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-6 space-y-4">
            <h2 className="font-serif text-lg font-bold text-white">How It Works (4 Steps)</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              {sections.how_it_works.steps.map((step, idx) => (
                <div key={idx} className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-4 space-y-2">
                  <span className="font-serif text-amber-400 font-bold">Step {step.number}</span>
                  <input
                    type="text"
                    value={step.title}
                    onChange={(e) =>
                      setSections((p) => {
                        const steps = [...p.how_it_works.steps];
                        steps[idx] = { ...steps[idx], title: e.target.value };
                        return { ...p, how_it_works: { ...p.how_it_works, steps } };
                      })
                    }
                    className="w-full rounded-lg border border-[#1A373E] bg-[#081619] px-2.5 py-1.5 text-white font-semibold"
                  />
                  <textarea
                    rows={2}
                    value={step.description}
                    onChange={(e) =>
                      setSections((p) => {
                        const steps = [...p.how_it_works.steps];
                        steps[idx] = { ...steps[idx], description: e.target.value };
                        return { ...p, how_it_works: { ...p.how_it_works, steps } };
                      })
                    }
                    className="w-full rounded-lg border border-[#1A373E] bg-[#081619] p-2 text-[#E1E8EA]"
                  />
                </div>
              ))}
            </div>
            {renderSectionSaveBar('how_it_works', 'How It Works')}
          </div>

          <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-6 space-y-4 text-xs">
            <h2 className="font-serif text-lg font-bold text-white">What&apos;s Included</h2>
            <input
              type="text"
              value={sections.whats_included.headline}
              onChange={(e) =>
                setSections((p) => ({ ...p, whats_included: { ...p.whats_included, headline: e.target.value } }))
              }
              className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white font-serif"
            />
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {sections.whats_included.highlights.map((hl, idx) => (
                <div key={idx} className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-3 space-y-2">
                  <input
                    type="text"
                    value={hl.title}
                    onChange={(e) =>
                      setSections((p) => {
                        const highlights = [...p.whats_included.highlights];
                        highlights[idx] = { ...highlights[idx], title: e.target.value };
                        return { ...p, whats_included: { ...p.whats_included, highlights } };
                      })
                    }
                    className="w-full rounded-lg border border-[#1A373E] bg-[#081619] px-2.5 py-1.5 text-white font-semibold"
                  />
                  <textarea
                    rows={2}
                    value={hl.description}
                    onChange={(e) =>
                      setSections((p) => {
                        const highlights = [...p.whats_included.highlights];
                        highlights[idx] = { ...highlights[idx], description: e.target.value };
                        return { ...p, whats_included: { ...p.whats_included, highlights } };
                      })
                    }
                    className="w-full rounded-lg border border-[#1A373E] bg-[#081619] p-2 text-[#8D9FA4]"
                  />
                </div>
              ))}
            </div>
            {renderSectionSaveBar('whats_included', "What's Included")}
          </div>
        </div>
      )}

      {/* TAB 4: CHANNEL & CREATOR BIO */}
      {activeTab === 'channel_creator' && (
        <div className="space-y-6">
          <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-6 space-y-5 text-xs">
            <div>
              <h2 className="font-serif text-lg font-bold text-white">From the YouTube Channel</h2>
              <p className="text-[#8D9FA4]">
                Add real YouTube video URLs or IDs. When zero videos are listed, the public landing page cleanly hides this section.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 rounded-xl border border-[#1A373E] bg-[#040C0E] p-4">
              <input
                type="text"
                placeholder="YouTube URL or 11-char ID"
                value={newVideoUrl}
                onChange={(e) => setNewVideoUrl(e.target.value)}
                className="rounded-lg border border-[#1A373E] bg-[#081619] px-3 py-2 text-white"
              />
              <input
                type="text"
                placeholder="Video title"
                value={newVideoTitle}
                onChange={(e) => setNewVideoTitle(e.target.value)}
                className="rounded-lg border border-[#1A373E] bg-[#081619] px-3 py-2 text-white"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="Duration (e.g. 14:20)"
                  value={newVideoDuration}
                  onChange={(e) => setNewVideoDuration(e.target.value)}
                  className="flex-1 rounded-lg border border-[#1A373E] bg-[#081619] px-3 py-2 text-white"
                />
                <Button type="button" variant="outline" size="sm" onClick={handleAddChannelVideo}>
                  <Plus className="h-3.5 w-3.5 mr-1" /> Add
                </Button>
              </div>
            </div>

            {sections.channel.videos.length === 0 ? (
              <p className="text-[#8D9FA4] italic">No YouTube videos configured (section hidden publicly).</p>
            ) : (
              <div className="space-y-2">
                {sections.channel.videos.map((v, idx) => (
                  <div
                    key={`${v.videoId}-${idx}`}
                    className="flex items-center justify-between gap-3 rounded-xl border border-[#1A373E] bg-[#040C0E] p-3"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-white truncate">{v.title}</p>
                      <p className="text-[11px] font-mono text-amber-400">
                        ID: {v.videoId} {v.duration ? `• ${v.duration}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setSections((p) => ({
                          ...p,
                          channel: {
                            ...p.channel,
                            videos: p.channel.videos.filter((_, i) => i !== idx),
                          },
                        }))
                      }
                      className="text-rose-400 hover:text-rose-300 p-1.5"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {renderSectionSaveBar('channel', 'Channel')}
          </div>

          <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-6 space-y-5 text-xs">
            <h2 className="font-serif text-lg font-bold text-white">Creator Bio & Portrait</h2>
            <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
              <div className="md:col-span-4 space-y-3">
                <div className="aspect-[4/5] w-full overflow-hidden rounded-2xl border border-[#1A373E] bg-[#040C0E]">
                  <img
                    src={sections.creator_bio.portrait_url || '/img/naman/naman-header-960.webp'}
                    alt={sections.creator_bio.portrait_alt}
                    className="h-full w-full object-cover"
                  />
                </div>
                <input
                  ref={portraitInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleUploadCreatorPortrait(f);
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={uploadingPortrait}
                  className="w-full"
                  onClick={() => portraitInputRef.current?.click()}
                >
                  <Upload className="h-3.5 w-3.5 mr-1.5" />
                  {uploadingPortrait ? 'Uploading WebP...' : 'Upload Portrait (site-assets)'}
                </Button>
              </div>

              <div className="md:col-span-8 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-semibold text-white">Name</label>
                    <input
                      type="text"
                      value={sections.creator_bio.name}
                      onChange={(e) =>
                        setSections((p) => ({ ...p, creator_bio: { ...p.creator_bio, name: e.target.value } }))
                      }
                      className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-white">Role Title</label>
                    <input
                      type="text"
                      value={sections.creator_bio.title}
                      onChange={(e) =>
                        setSections((p) => ({ ...p, creator_bio: { ...p.creator_bio, title: e.target.value } }))
                      }
                      className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="font-semibold text-white">Bio Statement</label>
                  <textarea
                    rows={4}
                    value={sections.creator_bio.bio}
                    onChange={(e) =>
                      setSections((p) => ({ ...p, creator_bio: { ...p.creator_bio, bio: e.target.value } }))
                    }
                    className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-semibold text-white">YouTube Link</label>
                    <input
                      type="url"
                      value={sections.creator_bio.youtube_url}
                      onChange={(e) =>
                        setSections((p) => ({ ...p, creator_bio: { ...p.creator_bio, youtube_url: e.target.value } }))
                      }
                      className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-white">Instagram Link</label>
                    <input
                      type="url"
                      value={sections.creator_bio.instagram_url}
                      onChange={(e) =>
                        setSections((p) => ({ ...p, creator_bio: { ...p.creator_bio, instagram_url: e.target.value } }))
                      }
                      className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                    />
                  </div>
                </div>
              </div>
            </div>
            {renderSectionSaveBar('creator_bio', 'Creator Bio')}
          </div>
        </div>
      )}

      {/* TAB 5: TESTIMONIALS */}
      {activeTab === 'testimonials' && (
        <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-serif text-lg font-bold text-white">Testimonials Manager</h2>
              <p className="text-xs text-[#8D9FA4]">
                Only <strong>Published + Non-Sample</strong> entries show publicly. Sample entries remain hidden.
              </p>
            </div>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => {
                setEditingTestimonial({
                  name: '',
                  role_or_city: '',
                  quote: '',
                  image_path: null,
                  is_sample: false,
                  is_published: false,
                  sort_order: testimonials.length + 1,
                });
                setTestimonialModalOpen(true);
              }}
            >
              <Plus className="h-3.5 w-3.5 mr-1.5" /> Add Testimonial
            </Button>
          </div>

          <div className="space-y-3 text-xs">
            {testimonials.length === 0 ? (
              <p className="text-[#8D9FA4] italic py-4">No testimonials found.</p>
            ) : (
              testimonials.map((t, idx) => (
                <div
                  key={t.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-xl border border-[#1A373E] bg-[#040C0E] p-4"
                >
                  <div className="space-y-1 flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-white">{t.name}</span>
                      {t.role_or_city && <span className="text-[#8D9FA4]">({t.role_or_city})</span>}
                      {t.is_sample ? (
                        <Badge variant="outline" size="sm" className="text-amber-300 border-amber-500/40">
                          Sample (Hidden Publicly)
                        </Badge>
                      ) : t.is_published ? (
                        <Badge variant="teal" size="sm">
                          Published Live
                        </Badge>
                      ) : (
                        <Badge variant="neutral" size="sm">
                          Draft
                        </Badge>
                      )}
                    </div>
                    <p className="text-[#E1E8EA] italic line-clamp-2">&ldquo;{t.quote}&rdquo;</p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={idx === 0}
                      onClick={() => handleMoveTestimonial(idx, -1)}
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={idx === testimonials.length - 1}
                      onClick={() => handleMoveTestimonial(idx, 1)}
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setEditingTestimonial(t);
                        setTestimonialModalOpen(true);
                      }}
                    >
                      Edit
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={`Delete testimonial ${t.name}`}
                      onClick={() => handleDeleteTestimonial(t.id)}
                      className="text-rose-400 border-rose-500/30"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 6: FAQS */}
      {activeTab === 'faqs' && (
        <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-serif text-lg font-bold text-white">FAQs Manager</h2>
              <p className="text-xs text-[#8D9FA4]">Manage and reorder public Frequently Asked Questions.</p>
            </div>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => {
                setEditingFaq({
                  question: '',
                  answer: '',
                  category: 'general',
                  is_published: true,
                  sort_order: faqs.length + 1,
                });
                setFaqModalOpen(true);
              }}
            >
              <Plus className="h-3.5 w-3.5 mr-1.5" /> Add FAQ
            </Button>
          </div>

          <div className="space-y-3 text-xs">
            {faqs.map((faq, idx) => (
              <div
                key={faq.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-xl border border-[#1A373E] bg-[#040C0E] p-4"
              >
                <div className="space-y-1 flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-white">{faq.question}</span>
                    {faq.is_published ? (
                      <Badge variant="teal" size="sm">Published</Badge>
                    ) : (
                      <Badge variant="neutral" size="sm">Hidden</Badge>
                    )}
                  </div>
                  <p className="text-[#8D9FA4] line-clamp-2">{faq.answer}</p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <Button type="button" variant="outline" size="sm" disabled={idx === 0} onClick={() => handleMoveFaq(idx, -1)}>
                    <ArrowUp className="h-3.5 w-3.5" />
                  </Button>
                  <Button type="button" variant="outline" size="sm" disabled={idx === faqs.length - 1} onClick={() => handleMoveFaq(idx, 1)}>
                    <ArrowDown className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setEditingFaq(faq);
                      setFaqModalOpen(true);
                    }}
                  >
                    Edit
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleDeleteFaq(faq.id)}
                    className="text-rose-400 border-rose-500/30"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 7: PLANS & FOOTER */}
      {activeTab === 'plans_footer' && (
        <div className="space-y-6 text-xs">
          <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-6 space-y-4">
            <h2 className="font-serif text-lg font-bold text-white">Plans & Waitlist Copy</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="font-semibold text-white">Headline</label>
                <input
                  type="text"
                  value={sections.plans_copy.headline}
                  onChange={(e) =>
                    setSections((p) => ({ ...p, plans_copy: { ...p.plans_copy, headline: e.target.value } }))
                  }
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="font-semibold text-white">Paid CTA (Payments On Hold)</label>
                <input
                  type="text"
                  value={sections.plans_copy.paid_cta_label}
                  onChange={(e) =>
                    setSections((p) => ({ ...p, plans_copy: { ...p.plans_copy, paid_cta_label: e.target.value } }))
                  }
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                />
              </div>
              <div className="md:col-span-2 space-y-1">
                <label className="font-semibold text-white">Enrolment Notice Body</label>
                <textarea
                  rows={2}
                  value={sections.plans_copy.guarantee_body}
                  onChange={(e) =>
                    setSections((p) => ({ ...p, plans_copy: { ...p.plans_copy, guarantee_body: e.target.value } }))
                  }
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                />
              </div>
            </div>
            {renderSectionSaveBar('plans_copy', 'Plans Copy')}
          </div>

          <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-6 space-y-4">
            <h2 className="font-serif text-lg font-bold text-white">Footer & Final CTA</h2>
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="font-semibold text-white">Closing CTA Headline</label>
                <input
                  type="text"
                  value={sections.footer.final_cta_headline}
                  onChange={(e) =>
                    setSections((p) => ({ ...p, footer: { ...p.footer, final_cta_headline: e.target.value } }))
                  }
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="font-semibold text-white">Educational Disclaimer Body</label>
                <textarea
                  rows={3}
                  value={sections.footer.disclaimer_body}
                  onChange={(e) =>
                    setSections((p) => ({ ...p, footer: { ...p.footer, disclaimer_body: e.target.value } }))
                  }
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="font-semibold text-white">Copyright Line</label>
                <input
                  type="text"
                  value={sections.footer.copyright}
                  onChange={(e) =>
                    setSections((p) => ({ ...p, footer: { ...p.footer, copyright: e.target.value } }))
                  }
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                />
              </div>
            </div>
            {renderSectionSaveBar('footer', 'Footer')}
          </div>
        </div>
      )}

      {/* TAB 8: LEGAL PAGES & CRISIS HELPLINES (Admin Only via site_settings) */}
      {activeTab === 'legal_support' && (
        <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-6 space-y-6 text-xs">
          {!isAdmin && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-amber-200 flex items-center gap-2.5">
              <Lock className="h-4 w-4 text-amber-400 shrink-0" />
              <span>
                Legal pages, subscriber counts, and crisis helplines live in protected platform settings (<strong>Super Admin only</strong>).
              </span>
            </div>
          )}

          <div className="space-y-2">
            <label className="font-semibold text-white block">Terms of Service (/terms)</label>
            <RichTextEditor
              value={legalForm.terms_html}
              onChange={(html) => setLegalForm((p) => ({ ...p, terms_html: html }))}
              disabled={!isAdmin}
            />
          </div>

          <div className="space-y-2">
            <label className="font-semibold text-white block">Privacy Policy (/privacy)</label>
            <RichTextEditor
              value={legalForm.privacy_html}
              onChange={(html) => setLegalForm((p) => ({ ...p, privacy_html: html }))}
              disabled={!isAdmin}
            />
          </div>

          <div className="space-y-2">
            <label className="font-semibold text-white block">Refund Policy (/refund-policy)</label>
            <RichTextEditor
              value={legalForm.refund_policy_html}
              onChange={(html) => setLegalForm((p) => ({ ...p, refund_policy_html: html }))}
              disabled={!isAdmin}
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="font-semibold text-white">Crisis Helplines (/support)</label>
              <div className="space-y-1 max-w-xs">
            <label htmlFor="landing-editor-subscriber-count" className="font-semibold text-white">YouTube Subscriber Count (shown only if &gt; 0)</label>
            <input
              id="landing-editor-subscriber-count"
              type="number"
              min={0}
              disabled={!isAdmin}
              value={legalForm.channel_subscriber_count}
              onChange={(e) =>
                setLegalForm((p) => ({ ...p, channel_subscriber_count: Number(e.target.value || 0) }))
              }
              className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
            />
          </div>

          {isAdmin && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setLegalForm((p) => ({
                      ...p,
                      support_helplines: [
                        ...p.support_helplines,
                        { name: 'Helpline', number: '', hours: '24x7 (verify before launch)', region: 'India', verified: false },
                      ],
                    }))
                  }
                >
                  <Plus className="h-3.5 w-3.5 mr-1" /> Add Helpline
                </Button>
              )}
            </div>
            <div className="space-y-2">
              {legalForm.support_helplines.map((hl: LandingHelplineItem, idx: number) => (
                <div key={idx} className="grid grid-cols-1 sm:grid-cols-5 gap-2 rounded-xl border border-[#1A373E] bg-[#040C0E] p-3">
                  <input
                    type="text"
                    disabled={!isAdmin}
                    value={hl.name}
                    onChange={(e) => {
                      const next = [...legalForm.support_helplines];
                      next[idx] = { ...next[idx], name: e.target.value };
                      setLegalForm((p) => ({ ...p, support_helplines: next }));
                    }}
                    className="rounded-lg border border-[#1A373E] bg-[#081619] px-2 py-1 text-white"
                  />
                  <input
                    type="text"
                    disabled={!isAdmin}
                    value={hl.number}
                    onChange={(e) => {
                      const next = [...legalForm.support_helplines];
                      next[idx] = { ...next[idx], number: e.target.value };
                      setLegalForm((p) => ({ ...p, support_helplines: next }));
                    }}
                    className="rounded-lg border border-[#1A373E] bg-[#081619] px-2 py-1 text-white font-mono"
                  />
                  <input
                    type="text"
                    disabled={!isAdmin}
                    value={hl.hours}
                    onChange={(e) => {
                      const next = [...legalForm.support_helplines];
                      next[idx] = { ...next[idx], hours: e.target.value };
                      setLegalForm((p) => ({ ...p, support_helplines: next }));
                    }}
                    className="rounded-lg border border-[#1A373E] bg-[#081619] px-2 py-1 text-white"
                  />
                  <label className="flex items-center gap-1.5 text-white">
                    <input
                      type="checkbox"
                      disabled={!isAdmin}
                      checked={hl.verified}
                      onChange={(e) => {
                        const next = [...legalForm.support_helplines];
                        next[idx] = { ...next[idx], verified: e.target.checked };
                        setLegalForm((p) => ({ ...p, support_helplines: next }));
                      }}
                    />
                    <span>Verified</span>
                  </label>
                  <div className="space-y-1 max-w-xs">
            <label htmlFor="landing-editor-subscriber-count" className="font-semibold text-white">YouTube Subscriber Count (shown only if &gt; 0)</label>
            <input
              id="landing-editor-subscriber-count"
              type="number"
              min={0}
              disabled={!isAdmin}
              value={legalForm.channel_subscriber_count}
              onChange={(e) =>
                setLegalForm((p) => ({ ...p, channel_subscriber_count: Number(e.target.value || 0) }))
              }
              className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
            />
          </div>

          {isAdmin && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        setLegalForm((p) => ({
                          ...p,
                          support_helplines: p.support_helplines.filter((_, i) => i !== idx),
                        }))
                      }
                      className="text-rose-400 border-rose-500/30"
                    >
                      Remove
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-1 max-w-xs">
            <label htmlFor="landing-editor-subscriber-count" className="font-semibold text-white">YouTube Subscriber Count (shown only if &gt; 0)</label>
            <input
              id="landing-editor-subscriber-count"
              type="number"
              min={0}
              disabled={!isAdmin}
              value={legalForm.channel_subscriber_count}
              onChange={(e) =>
                setLegalForm((p) => ({ ...p, channel_subscriber_count: Number(e.target.value || 0) }))
              }
              className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
            />
          </div>

          {isAdmin && (
            <div className="pt-2 flex justify-end">
              <Button
                type="button"
                variant="primary"
                disabled={savingKey === 'legal'}
                onClick={handleSaveLegalAndHelplines}
              >
                <Save className="h-3.5 w-3.5 mr-1.5" />
                {savingKey === 'legal' ? 'Saving Legal Settings...' : 'Save Legal & Helpline Settings'}
              </Button>
            </div>
          )}
        </div>
      )}

      {/* PUBLISH CONFIRMATION DIALOG (Shared 90dvh layout) */}
      <Dialog open={showPublishModal} onOpenChange={setShowPublishModal}>
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>Publish Landing Page Changes</DialogTitle>
            <DialogDescription>
              Make all saved draft edits visible immediately on {getLandingUrl('/')}.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3 text-xs text-[#E1E8EA]">
            {unpublishedKeys.length === 0 && localDirtyKeys.length === 0 ? (
              <p className="text-[#8D9FA4]">All landing sections are already published and up to date.</p>
            ) : (
              <>
                <p>The following sections will go live immediately:</p>
                <ul className="list-disc pl-5 space-y-1 text-amber-300 font-mono">
                  {Array.from(new Set([...unpublishedKeys, ...localDirtyKeys])).map((k) => (
                    <li key={k}>{k}</li>
                  ))}
                </ul>
              </>
            )}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setShowPublishModal(false)}>
              Cancel
            </Button>
            <Button type="button" variant="primary" disabled={publishing} onClick={handleConfirmPublish}>
              <Rocket className="h-3.5 w-3.5 mr-1.5" />
              {publishing ? 'Publishing...' : 'Confirm & Publish Live'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* REVERT CONFIRMATION DIALOG (Shared 90dvh layout) */}
      <Dialog open={Boolean(revertTargetKey)} onOpenChange={(o) => !o && setRevertTargetKey(null)}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>Revert Draft Changes?</DialogTitle>
            <DialogDescription>
              This discards unpublished draft edits for{' '}
              <strong className="text-white">{revertTargetKey === 'all' ? 'all sections' : revertTargetKey}</strong> and restores the currently live content.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setRevertTargetKey(null)}>
              Cancel
            </Button>
            <Button type="button" variant="primary" disabled={reverting} onClick={handleConfirmRevert}>
              {reverting ? 'Reverting...' : 'Confirm Revert'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* TESTIMONIAL EDITOR DIALOG (Shared 90dvh layout) */}
      <Dialog open={testimonialModalOpen} onOpenChange={setTestimonialModalOpen}>
        <DialogContent size="lg">
          <form onSubmit={handleSaveTestimonial}>
            <DialogHeader>
              <DialogTitle>{editingTestimonial.id ? 'Edit Testimonial' : 'Add Testimonial'}</DialogTitle>
              <DialogDescription>
                Real published testimonials appear on the homepage only when marked Published and NOT marked Sample.
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-semibold text-white">Student Name</label>
                  <input
                    type="text"
                    required
                    value={editingTestimonial.name || ''}
                    onChange={(e) => setEditingTestimonial((p) => ({ ...p, name: e.target.value }))}
                    className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="font-semibold text-white">Role or City</label>
                  <input
                    type="text"
                    value={editingTestimonial.role_or_city || ''}
                    onChange={(e) => setEditingTestimonial((p) => ({ ...p, role_or_city: e.target.value }))}
                    placeholder="e.g. CA Finalist, Delhi"
                    className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label className="font-semibold text-white">Quote</label>
                <textarea
                  rows={3}
                  required
                  value={editingTestimonial.quote || ''}
                  onChange={(e) => setEditingTestimonial((p) => ({ ...p, quote: e.target.value }))}
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                />
              </div>
              <div className="flex flex-wrap items-center gap-4">
                <input
                  ref={testimonialPhotoInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleUploadTestimonialPhoto(f);
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={uploadingTestimonialPhoto}
                  onClick={() => testimonialPhotoInputRef.current?.click()}
                >
                  <Upload className="h-3.5 w-3.5 mr-1.5" />
                  {uploadingTestimonialPhoto ? 'Uploading...' : 'Upload Student Photo (Optional)'}
                </Button>
                {editingTestimonial.image_path && (
                  <span className="text-emerald-400">Photo uploaded to site-assets</span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-6 pt-2">
                <label className="flex items-center gap-2 text-white cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(editingTestimonial.is_published)}
                    onChange={(e) => setEditingTestimonial((p) => ({ ...p, is_published: e.target.checked }))}
                  />
                  <span>Published</span>
                </label>
                <label className="flex items-center gap-2 text-amber-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(editingTestimonial.is_sample)}
                    onChange={(e) => setEditingTestimonial((p) => ({ ...p, is_sample: e.target.checked }))}
                  />
                  <span>Mark as Sample (always hidden publicly)</span>
                </label>
              </div>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setTestimonialModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={savingTestimonial}>
                {savingTestimonial ? 'Saving...' : 'Save Testimonial'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* FAQ EDITOR DIALOG (Shared 90dvh layout) */}
      <Dialog open={faqModalOpen} onOpenChange={setFaqModalOpen}>
        <DialogContent size="lg">
          <form onSubmit={handleSaveFaq}>
            <DialogHeader>
              <DialogTitle>{editingFaq.id ? 'Edit FAQ' : 'Add FAQ'}</DialogTitle>
              <DialogDescription>Configure public homepage FAQ entry.</DialogDescription>
            </DialogHeader>
            <DialogBody className="space-y-4 text-xs">
              <div className="space-y-1">
                <label className="font-semibold text-white">Question</label>
                <input
                  type="text"
                  required
                  value={editingFaq.question || ''}
                  onChange={(e) => setEditingFaq((p) => ({ ...p, question: e.target.value }))}
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="font-semibold text-white">Answer</label>
                <textarea
                  rows={4}
                  required
                  value={editingFaq.answer || ''}
                  onChange={(e) => setEditingFaq((p) => ({ ...p, answer: e.target.value }))}
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-white"
                />
              </div>
              <label className="flex items-center gap-2 text-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={editingFaq.is_published !== false}
                  onChange={(e) => setEditingFaq((p) => ({ ...p, is_published: e.target.checked }))}
                />
                <span>Published on landing page</span>
              </label>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setFaqModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={savingFaq}>
                {savingFaq ? 'Saving...' : 'Save FAQ'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
};
