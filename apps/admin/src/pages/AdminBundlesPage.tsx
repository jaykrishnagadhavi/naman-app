import React, { useState, useEffect, useCallback, useMemo } from 'react';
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
} from '@abrainoconscious/ui';
import {
  Layers,
  Plus,
  Search,
  BookOpen,
  Edit,
  Trash2,
  Users,
  Loader2,
  UserPlus,
  Package,
  Check,
} from 'lucide-react';
import { adminEnrollStudent } from '@abrainoconscious/shared';

export interface BundleItemProgram {
  id: string;
  title: string;
  type: string;
  category: string;
  price_paise?: number;
}

export interface BundleRecord {
  id: string;
  title: string;
  slug: string;
  description?: string | null;
  price_inr: number;
  compare_at_price_inr?: number | null;
  poster_image_url?: string | null;
  cover_image_url?: string | null;
  status: 'draft' | 'published' | 'archived';
  created_at: string;
  updated_at: string;
  programs?: BundleItemProgram[];
  enrollments_count?: number;
}

interface AvailableProgram {
  id: string;
  title: string;
  type: string;
  category: string;
  price_paise: number;
}

export const AdminBundlesPage: React.FC = () => {
  const { supabase } = useAuth();

  const [bundles, setBundles] = useState<BundleRecord[]>([]);
  const [availablePrograms, setAvailablePrograms] = useState<AvailableProgram[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Bundle Editor Modal State
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingBundleId, setEditingBundleId] = useState<string | null>(null);
  const [savingBundle, setSavingBundle] = useState(false);
  const [bundleForm, setBundleForm] = useState({
    title: '',
    slug: '',
    description: '',
    price_inr: '3999',
    compare_at_price_inr: '7999',
    cover_image_url: '',
    poster_image_url: '',
    status: 'draft' as 'draft' | 'published' | 'archived',
    program_ids: [] as string[],
  });

  // Enrol in Bundle Modal State
  const [enrolModalOpen, setEnrolModalOpen] = useState(false);
  const [enrolBundleId, setEnrolBundleId] = useState<string>('');
  const [studentSearch, setStudentSearch] = useState('');
  const [enrolling, setEnrolling] = useState(false);

  // Fetch bundles and available programs
  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      // 1. Fetch bundles via RPC admin_list_bundles
      const { data: bData, error: bErr } = await supabase.rpc('admin_list_bundles');
      if (bErr) {
        console.warn('admin_list_bundles RPC failed, fetching directly:', bErr);
        // Fallback: direct query
        const { data: directData } = await supabase
          .from('bundles')
          .select(`
            *,
            bundle_items (
              program:programs (
                id,
                title,
                type,
                category,
                price_paise
              )
            )
          `);
        const mapped = (directData || []).map((b: any) => ({
          ...b,
          price_inr: b.price_paise ? b.price_paise / 100 : (b.price_inr || 0),
          compare_at_price_inr: b.compare_at_price_paise ? b.compare_at_price_paise / 100 : (b.compare_at_price_inr || null),
          programs: (b.bundle_items || []).map((bi: any) => bi.program).filter(Boolean),
          enrollments_count: 0,
        }));
        setBundles(mapped);
      } else {
        setBundles((bData as unknown as BundleRecord[]) || []);
      }

      // 2. Fetch available programs for multi-selector
      const { data: progData } = await supabase
        .from('programs')
        .select('id, title, type, category, price_paise')
        .is('deleted_at', null)
        .order('title', { ascending: true });

      setAvailablePrograms((progData as AvailableProgram[]) || []);
    } catch (err) {
      console.error('Error fetching bundles:', err);
    } finally {
      setLoading(false);
    }
  }, [supabase]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Open Create Modal
  const handleOpenCreate = () => {
    setEditingBundleId(null);
    setBundleForm({
      title: '',
      slug: '',
      description: '',
      price_inr: '3999',
      compare_at_price_inr: '7999',
      cover_image_url: '',
      poster_image_url: '',
      status: 'draft',
      program_ids: [],
    });
    setEditorOpen(true);
  };

  // Open Edit Modal
  const handleOpenEdit = (bundle: BundleRecord) => {
    setEditingBundleId(bundle.id);
    setBundleForm({
      title: bundle.title,
      slug: bundle.slug,
      description: bundle.description || '',
      price_inr: String(bundle.price_inr),
      compare_at_price_inr: bundle.compare_at_price_inr ? String(bundle.compare_at_price_inr) : '',
      cover_image_url: bundle.cover_image_url || '',
      poster_image_url: bundle.poster_image_url || '',
      status: bundle.status,
      program_ids: (bundle.programs || []).map((p) => p.id),
    });
    setEditorOpen(true);
  };

  // Toggle program selection
  const handleToggleProgram = (progId: string) => {
    setBundleForm((prev) => {
      const exists = prev.program_ids.includes(progId);
      return {
        ...prev,
        program_ids: exists
          ? prev.program_ids.filter((id) => id !== progId)
          : [...prev.program_ids, progId],
      };
    });
  };

  // Save Bundle (Create / Update)
  const handleSaveBundle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bundleForm.title.trim() || bundleForm.program_ids.length === 0) {
      alert('Please enter a title and select at least one program.');
      return;
    }

    setSavingBundle(true);
    try {
      const slugVal =
        bundleForm.slug.trim() ||
        bundleForm.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/(^-|-$)+/g, '');

      const priceVal = parseFloat(bundleForm.price_inr) || 0;
      const compareVal = bundleForm.compare_at_price_inr
        ? parseFloat(bundleForm.compare_at_price_inr)
        : null;

      const { error } = await supabase.rpc('admin_save_bundle', {
        p_bundle: {
          id: editingBundleId || null,
          title: bundleForm.title.trim(),
          slug: slugVal,
          description: bundleForm.description.trim() || null,
          price_inr: priceVal,
          compare_at_price_inr: compareVal,
          cover_image_url: bundleForm.cover_image_url.trim() || null,
          poster_image_url: bundleForm.poster_image_url.trim() || null,
          status: bundleForm.status,
          program_ids: bundleForm.program_ids,
        },
      });

      if (error) throw error;

      setEditorOpen(false);
      setToastMessage(editingBundleId ? 'Bundle updated successfully.' : 'Bundle created successfully.');
      setTimeout(() => setToastMessage(null), 3000);
      await fetchData();
    } catch (err: unknown) {
      console.error('Failed to save bundle:', err);
      alert(err instanceof Error ? err.message : 'Failed to save bundle');
    } finally {
      setSavingBundle(false);
    }
  };

  // Delete bundle
  const handleDeleteBundle = async (bundleId: string) => {
    if (!window.confirm('Are you sure you want to delete this bundle package?')) return;
    try {
      const { error } = await supabase.from('bundles').delete().eq('id', bundleId);
      if (error) throw error;
      setBundles((prev) => prev.filter((b) => b.id !== bundleId));
    } catch (err) {
      console.error('Failed to delete bundle:', err);
    }
  };

  // Enrol student in bundle
  const handleEnrolInBundle = async () => {
    if (!studentSearch.trim() || !enrolBundleId) {
      alert('Please enter a student email or user ID and select a bundle.');
      return;
    }

    setEnrolling(true);
    try {
      const res = await adminEnrollStudent(supabase, {
        userEmailOrId: studentSearch.trim(),
        bundleId: enrolBundleId,
      });

      if (!res.ok) throw new Error(res.error || 'Failed to enrol student in bundle');

      setEnrolModalOpen(false);
      setStudentSearch('');
      setToastMessage('Successfully enrolled student in all programs of the bundle.');
      setTimeout(() => setToastMessage(null), 4000);
      await fetchData();
    } catch (err: unknown) {
      console.error('Failed to enroll in bundle:', err);
      alert(err instanceof Error ? err.message : 'Failed to enrol student in bundle');
    } finally {
      setEnrolling(false);
    }
  };

  // Filtered bundles
  const filteredBundles = useMemo(() => {
    return bundles.filter((b) => {
      if (search.trim() && !b.title.toLowerCase().includes(search.toLowerCase().trim())) {
        return false;
      }
      if (statusFilter !== 'all' && b.status !== statusFilter) {
        return false;
      }
      return true;
    });
  }, [bundles, search, statusFilter]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="font-serif text-2xl font-bold text-white">Course & Challenge Bundles</h1>
            <Badge variant="amber">Step 10</Badge>
          </div>
          <p className="text-xs text-[#8D9FA4]">
            Package multiple video courses and live cohort challenges together at a discounted price with idempotent multi-course enrollment.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              if (bundles.length > 0) setEnrolBundleId(bundles[0].id);
              setStudentSearch('');
              setEnrolModalOpen(true);
            }}
            className="gap-1.5 text-xs"
          >
            <UserPlus className="h-4 w-4" /> Enrol Student
          </Button>

          <Button
            size="sm"
            variant="primary"
            onClick={handleOpenCreate}
            className="gap-1.5 text-xs"
          >
            <Plus className="h-4 w-4" /> Create Bundle
          </Button>
        </div>
      </div>

      {toastMessage && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-300">
          <Check className="h-4 w-4 text-emerald-400" />
          {toastMessage}
        </div>
      )}

      {/* Filter and Search Bar */}
      <div className="flex flex-col gap-3 rounded-2xl border border-[#1A373E] bg-[#081619] p-4 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-1 flex-wrap items-center gap-2.5">
          <div className="relative min-w-[240px] flex-1">
            <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-[#8D9FA4]" />
            <input
              type="text"
              placeholder="Search bundles..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] pl-9 pr-3 py-1.5 text-xs text-white placeholder-[#8D9FA4]/50 focus:border-amber-500 focus:outline-none"
            />
          </div>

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
        </div>
      </div>

      {/* Main List */}
      {loading ? (
        <div className="flex min-h-[300px] flex-col items-center justify-center gap-2 text-center">
          <Loader2 className="h-8 w-8 animate-spin text-amber-500" />
          <p className="text-xs text-[#8D9FA4]">Loading bundles and enrolled rosters...</p>
        </div>
      ) : filteredBundles.length === 0 ? (
        <div className="flex min-h-[300px] flex-col items-center justify-center rounded-2xl border border-dashed border-[#1A373E] bg-[#081619]/50 p-8 text-center">
          <Package className="h-10 w-10 text-[#8D9FA4] mb-3" />
          <h3 className="font-serif text-base font-semibold text-white">No Bundles Found</h3>
          <p className="text-xs text-[#8D9FA4] max-w-sm mt-1 mb-4">
            Create package bundles combining multiple courses or challenges at a discounted price.
          </p>
          <Button size="sm" variant="primary" onClick={handleOpenCreate} className="gap-1.5">
            <Plus className="h-4 w-4" /> Create Bundle
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredBundles.map((bundle) => {
            const savingsPercent =
              bundle.compare_at_price_inr && bundle.compare_at_price_inr > bundle.price_inr
                ? Math.round(
                    ((bundle.compare_at_price_inr - bundle.price_inr) /
                      bundle.compare_at_price_inr) *
                      100
                  )
                : null;

            return (
              <div
                key={bundle.id}
                className="flex flex-col justify-between rounded-2xl border border-[#1A373E] bg-[#081619] overflow-hidden hover:border-[#2C525A] transition-all shadow-lg"
              >
                <div>
                  {/* Image / Header */}
                  <div className="relative aspect-video w-full bg-[#040C0E] border-b border-[#1A373E] overflow-hidden">
                    {bundle.cover_image_url || bundle.poster_image_url ? (
                      <img
                        src={bundle.cover_image_url || bundle.poster_image_url || ''}
                        alt={bundle.title}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="h-full w-full flex flex-col items-center justify-center text-[#8D9FA4]">
                        <Layers className="h-8 w-8 text-[#1A373E] mb-1" />
                        <span className="text-[10px]">No Cover Image</span>
                      </div>
                    )}

                    <div className="absolute top-2 left-2 flex gap-1">
                      <Badge
                        variant={bundle.status === 'published' ? 'amber' : 'neutral'}
                        size="sm"
                      >
                        {bundle.status}
                      </Badge>
                      {savingsPercent && (
                        <span className="rounded bg-emerald-500/90 text-black font-bold text-[10px] px-1.5 py-0.5 shadow">
                          Save {savingsPercent}%
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Body */}
                  <div className="p-4 space-y-3">
                    <div>
                      <h3 className="font-serif text-base font-bold text-white line-clamp-1">
                        {bundle.title}
                      </h3>
                      <p className="text-xs text-[#8D9FA4] line-clamp-2 mt-1">
                        {bundle.description || 'No description provided.'}
                      </p>
                    </div>

                    {/* Included Programs List */}
                    <div className="space-y-1.5 pt-2 border-t border-[#1A373E]/60">
                      <span className="text-[11px] font-semibold text-white block">
                        Included Programs ({(bundle.programs || []).length}):
                      </span>
                      <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                        {(bundle.programs || []).map((prog) => (
                          <span
                            key={prog.id}
                            className="inline-flex items-center gap-1 rounded-lg bg-[#040C0E] border border-[#1A373E] px-2 py-1 text-[11px] text-[#8D9FA4]"
                          >
                            <BookOpen className="h-3 w-3 text-amber-500" />
                            <span className="truncate max-w-[140px] text-white">{prog.title}</span>
                          </span>
                        ))}
                      </div>
                    </div>

                    {/* Price and Enrollment Stats */}
                    <div className="flex items-center justify-between text-xs pt-2 border-t border-[#1A373E]/60">
                      <div>
                        <span className="text-base font-bold text-white">
                          ₹{bundle.price_inr.toLocaleString('en-IN')}
                        </span>
                        {bundle.compare_at_price_inr && (
                          <span className="text-xs text-[#8D9FA4] line-through ml-2">
                            ₹{bundle.compare_at_price_inr.toLocaleString('en-IN')}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1 text-[#8D9FA4]">
                        <Users className="h-3.5 w-3.5" />
                        <span>{bundle.enrollments_count || 0} enrolled</span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Footer Actions */}
                <div className="p-4 pt-0 flex gap-2">
                  <Button
                    size="sm"
                    variant="primary"
                    className="flex-1 text-xs gap-1"
                    onClick={() => handleOpenEdit(bundle)}
                  >
                    <Edit className="h-3.5 w-3.5" /> Edit Bundle
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    className="px-2.5 text-xs text-rose-400 hover:bg-rose-500/10"
                    onClick={() => handleDeleteBundle(bundle.id)}
                    title="Delete Bundle"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create / Edit Bundle Modal */}
      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent size="lg" className="max-w-2xl bg-[#081619] border-[#1A373E]">
          <form onSubmit={handleSaveBundle}>
            <DialogHeader className="border-b border-[#1A373E] pb-3">
              <DialogTitle className="text-white text-base font-serif flex items-center gap-2">
                <Layers className="h-4 w-4 text-amber-500" />
                {editingBundleId ? 'Edit Bundle Package' : 'Create Bundle Package'}
              </DialogTitle>
              <DialogDescription className="text-xs text-[#8D9FA4]">
                Configure title, discounted price, and select which courses or challenges are bundled together.
              </DialogDescription>
            </DialogHeader>

            <DialogBody className="space-y-4 py-4 text-xs max-h-[65dvh] overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="font-semibold text-white block mb-1">Bundle Title *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Complete Transformation Masterpack"
                    value={bundleForm.title}
                    onChange={(e) => {
                      setBundleForm({ ...bundleForm, title: e.target.value });
                      if (!editingBundleId && !bundleForm.slug) {
                        setBundleForm((prev) => ({
                          ...prev,
                          slug: e.target.value
                            .toLowerCase()
                            .replace(/[^a-z0-9]+/g, '-')
                            .replace(/(^-|-$)+/g, ''),
                        }));
                      }
                    }}
                    className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="font-semibold text-white block mb-1">Slug *</label>
                  <input
                    type="text"
                    required
                    value={bundleForm.slug}
                    onChange={(e) => setBundleForm({ ...bundleForm, slug: e.target.value })}
                    className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="font-semibold text-white block mb-1">Description</label>
                <textarea
                  rows={2}
                  placeholder="Summary of all inclusions and benefits in this master bundle..."
                  value={bundleForm.description}
                  onChange={(e) => setBundleForm({ ...bundleForm, description: e.target.value })}
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="font-semibold text-white block mb-1">Bundle Price (₹ INR) *</label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    required
                    value={bundleForm.price_inr}
                    onChange={(e) => setBundleForm({ ...bundleForm, price_inr: e.target.value })}
                    className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="font-semibold text-white block mb-1">Compare-At Price (₹ INR)</label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    placeholder="Regular price"
                    value={bundleForm.compare_at_price_inr}
                    onChange={(e) =>
                      setBundleForm({ ...bundleForm, compare_at_price_inr: e.target.value })
                    }
                    className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="font-semibold text-white block mb-1">Status</label>
                  <select
                    value={bundleForm.status}
                    onChange={(e) =>
                      setBundleForm({
                        ...bundleForm,
                        status: e.target.value as 'draft' | 'published' | 'archived',
                      })
                    }
                    className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                  >
                    <option value="draft">Draft</option>
                    <option value="published">Published</option>
                    <option value="archived">Archived</option>
                  </select>
                </div>
              </div>

              {/* Multi-Select Program Picker */}
              <div className="space-y-2 rounded-xl border border-[#1A373E] bg-[#040C0E] p-3">
                <label className="font-semibold text-white block">
                  Select Bundled Programs ({bundleForm.program_ids.length} selected):
                </label>
                <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                  {availablePrograms.map((prog) => {
                    const isSelected = bundleForm.program_ids.includes(prog.id);
                    return (
                      <div
                        key={prog.id}
                        onClick={() => handleToggleProgram(prog.id)}
                        className={`flex items-center justify-between p-2 rounded-lg cursor-pointer border transition-colors ${
                          isSelected
                            ? 'border-amber-500 bg-amber-500/10 text-white font-medium'
                            : 'border-[#1A373E] bg-[#081619] text-[#8D9FA4] hover:text-white'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => {}} // handled by div
                            className="h-3.5 w-3.5 rounded border-[#1A373E] bg-[#040C0E] text-amber-500"
                          />
                          <span>{prog.title}</span>
                          <span className="text-[10px] text-[#8D9FA4]">({prog.type})</span>
                        </div>
                        <span className="text-[11px] font-semibold">
                          ₹{(prog.price_paise / 100).toLocaleString('en-IN')}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </DialogBody>

            <DialogFooter className="border-t border-[#1A373E] pt-3 flex justify-between">
              <Button size="sm" variant="secondary" type="button" onClick={() => setEditorOpen(false)}>
                Cancel
              </Button>
              <Button size="sm" variant="primary" type="submit" disabled={savingBundle}>
                {savingBundle ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Save Bundle'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Enrol Student in Bundle Modal */}
      <Dialog open={enrolModalOpen} onOpenChange={setEnrolModalOpen}>
        <DialogContent size="md" className="bg-[#081619] border-[#1A373E]">
          <DialogHeader className="border-b border-[#1A373E] pb-3">
            <DialogTitle className="text-white text-base font-serif flex items-center gap-2">
              <UserPlus className="h-4 w-4 text-amber-500" />
              Enrol Student in Bundle
            </DialogTitle>
            <DialogDescription className="text-xs text-[#8D9FA4]">
              Idempotently enrol a student into every course and challenge contained within the selected bundle.
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-4 py-4 text-xs">
            {/* Select Bundle */}
            <div>
              <label className="font-semibold text-white block mb-1">Select Bundle *</label>
              <select
                value={enrolBundleId}
                onChange={(e) => setEnrolBundleId(e.target.value)}
                className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
              >
                {bundles.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.title} ({(b.programs || []).length} programs • ₹{b.price_inr})
                  </option>
                ))}
              </select>
            </div>

            {/* Search Student */}
            <div>
              <label className="font-semibold text-white block mb-1">Student Email or User ID *</label>
              <input
                type="text"
                placeholder="e.g. student@example.com or user-uuid"
                value={studentSearch}
                onChange={(e) => setStudentSearch(e.target.value)}
                className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
              />
              <span className="text-[11px] text-[#8D9FA4] mt-1 block">
                Enter student's email address or Supabase user ID. Enrollment will be applied idempotently across all bundle programs.
              </span>
            </div>
          </DialogBody>

          <DialogFooter className="border-t border-[#1A373E] pt-3 flex justify-between">
            <Button size="sm" variant="secondary" onClick={() => setEnrolModalOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={handleEnrolInBundle}
              disabled={enrolling || !studentSearch.trim() || !enrolBundleId}
            >
              {enrolling ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Confirm & Enrol Student'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
