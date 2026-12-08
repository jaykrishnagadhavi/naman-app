import React, { useState, useEffect, useMemo, startTransition, Suspense, lazy } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { useQuery } from '@tanstack/react-query';
import {
  LandingLayout,
  StatsStrip,
  SectionBand,
  PillarCard,
  Img,
  ErrorDetailsAlert,
  type StatItem,
} from '@abrainoconscious/ui/landing-hero';
import {
  fetchLandingContent,
  fetchLandingPreviewContent,
  fetchCatalog,
  fetchTrendingPrograms,
  extractYouTubeVideoId,
  getAppUrl,
  getRootDomain,
  sanitizeProgramSlug,
  DEFAULT_LANDING_SECTIONS,
  DEFAULT_PUBLIC_SITE_SETTINGS,
  type CatalogItem,
} from '@abrainoconscious/shared/landing-public';
import {
  HeartHandshake,
  Brain,
  GraduationCap,
  Sparkles,
  Play,
  ArrowRight,
  ShieldCheck,
  Eye,
} from 'lucide-react';
import { getLandingSupabase } from '../lib/supabase';

const NotifyMeDialog = lazy(() =>
  import('../components/NotifyMeDialog').then((m) => ({ default: m.NotifyMeDialog }))
);
const LandingBelowFold = lazy(() =>
  import('../components/LandingBelowFold').then((m) => ({ default: m.LandingBelowFold }))
);

export interface LandingPageProps {
  previewMode?: boolean;
}

const PILLAR_ICONS: Record<string, React.ReactNode> = {
  emotional: <HeartHandshake className="h-6 w-6" />,
  mental: <Brain className="h-6 w-6" />,
  academic: <GraduationCap className="h-6 w-6" />,
  personal: <Sparkles className="h-6 w-6" />,
};

export const LandingPage: React.FC<LandingPageProps> = ({ previewMode = false }) => {
  const [searchParams] = useSearchParams();
  const previewToken = previewMode ? searchParams.get('token') : null;

  const [isDark, setIsDark] = useState(true);
  const [mountSecondary, setMountSecondary] = useState(false);
  const [showStickyBar, setShowStickyBar] = useState(false);
  const [notifyProgram, setNotifyProgram] = useState<{
    id: string;
    title: string;
    slug: string;
  } | null>(null);

  useEffect(() => {
    const id = window.requestAnimationFrame(() => {
      startTransition(() => setMountSecondary(true));
    });
    return () => window.cancelAnimationFrame(id);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (isDark) {
      root.classList.add('dark');
      root.classList.remove('light');
    } else {
      root.classList.add('light');
      root.classList.remove('dark');
    }
  }, [isDark]);

  useEffect(() => {
    const handleScroll = () => {
      setShowStickyBar(window.scrollY > 480);
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  // Fetch either private preview (authenticated staff/admin or token) or public published CMS data
  const {
    data: cmsData,
    error: cmsError,
    isLoading: cmsLoading,
    refetch: refetchCms,
  } = useQuery({
    queryKey: previewMode ? ['landing-preview-content', previewToken || 'session'] : ['landing-public-content'],
    queryFn: async () => {
      const client = await getLandingSupabase();
      return previewMode
        ? fetchLandingPreviewContent(client, previewToken)
        : fetchLandingContent(client);
    },
    enabled: previewMode || mountSecondary,
    retry: previewMode ? false : 1,
    staleTime: previewMode ? 0 : 1000 * 60 * 5,
  });

  // Fetch published/live catalog programs & ranked trending shelf after first hero paint
  const { data: catalogResult } = useQuery({
    queryKey: ['landing-catalog-programs'],
    queryFn: async () => fetchCatalog(await getLandingSupabase(), { limit: 24, sort: 'sort_order' }),
    enabled: mountSecondary,
    staleTime: 1000 * 60 * 5,
  });

  const { data: trendingPrograms = [] } = useQuery<CatalogItem[]>({
    queryKey: ['landing-trending-programs'],
    queryFn: async () => fetchTrendingPrograms(await getLandingSupabase(), 10),
    enabled: mountSecondary,
    staleTime: 1000 * 60 * 5,
  });

  const sections = cmsData?.sections || DEFAULT_LANDING_SECTIONS;
  const siteSettings = cmsData?.site_settings || DEFAULT_PUBLIC_SITE_SETTINGS;
  const statsData = cmsData?.stats;
  const testimonials = cmsData?.testimonials || [];
  const faqs = cmsData?.faqs || [];

  const allPrograms = useMemo(
    () => (catalogResult?.items || []).filter((p) => p.status === 'published' || p.status === 'live'),
    [catalogResult]
  );

  // Determine featured/primary program slug for CTAs preserving ?program=<slug>
  const primaryProgram = useMemo(() => {
    const configuredSlug = sanitizeProgramSlug(sections.hero.default_program_slug);
    if (configuredSlug) {
      const matched = allPrograms.find((p) => p.slug === configuredSlug);
      if (matched) return matched;
    }
    return allPrograms.find((p) => p.is_featured) || trendingPrograms[0] || allPrograms[0] || null;
  }, [sections.hero.default_program_slug, allPrograms, trendingPrograms]);

  const primaryJoinUrl = primaryProgram
    ? getAppUrl(`/signup?program=${encodeURIComponent(primaryProgram.slug)}`)
    : getAppUrl('/signup');

  const handleJoin = (slug?: string) => {
    const clean = slug ? sanitizeProgramSlug(slug) : primaryProgram?.slug || '';
    window.location.href = clean
      ? getAppUrl(`/signup?program=${encodeURIComponent(clean)}`)
      : getAppUrl('/signup');
  };

  const handleLogin = (slug?: string) => {
    const clean = slug ? sanitizeProgramSlug(slug) : primaryProgram?.slug || '';
    window.location.href = clean
      ? getAppUrl(`/login?program=${encodeURIComponent(clean)}`)
      : getAppUrl('/login');
  };

  // Compute visible stats items from REAL get_public_stats() counts + admin visibility toggles
  const visibleStats = useMemo<StatItem[]>(() => {
    if (!statsData) return [];
    const cfg = sections.stats_config;
    const candidates: Array<{ show: boolean; value: number; label: string; detail: string; suffix?: string }> = [
      {
        show: cfg.show_students,
        value: statsData.students,
        label: cfg.labels.students || 'Learners Joined',
        detail: 'Registered across India',
      },
      {
        show: cfg.show_programs,
        value: statsData.programs,
        label: cfg.labels.programs || 'Published Programs',
        detail: 'Cohorts & focused courses',
      },
      {
        show: cfg.show_lessons,
        value: statsData.lessons,
        label: cfg.labels.lessons || 'Focused Lessons',
        detail: 'Distraction-free private player',
      },
      {
        show: cfg.show_hours,
        value: statsData.hours,
        label: cfg.labels.hours || 'Hours of Guidance',
        detail: 'Practical video & daily tools',
      },
    ];

    return candidates
      .filter((item) => item.show && Number.isFinite(item.value) && item.value > 0)
      .map((item) => ({
        value: Number.isInteger(item.value)
          ? item.value.toLocaleString('en-IN')
          : String(item.value),
        label: item.label,
        detail: item.detail,
      }));
  }, [statsData, sections.stats_config]);

  // Extract valid channel videos (skip invalid/empty IDs; hide section if empty)
  const validChannelVideos = useMemo(() => {
    return (sections.channel.videos || [])
      .map((v) => {
        const extracted = extractYouTubeVideoId(v.videoId || v.url);
        if (!extracted) return null;
        return {
          ...v,
          videoId: extracted,
        };
      })
      .filter((v): v is NonNullable<typeof v> => v !== null);
  }, [sections.channel.videos]);

  // Program counts per pillar from live catalog
  const pillarProgramCounts = useMemo(() => {
    const counts: Record<string, number> = { emotional: 0, mental: 0, academic: 0, personal: 0 };
    for (const p of allPrograms) {
      counts[p.category] = (counts[p.category] || 0) + 1;
    }
    return counts;
  }, [allPrograms]);

  // Featured & Plan Cards: real programs from DB
  const planPrograms = useMemo(() => {
    const featuredFirst = [...allPrograms].sort((a, b) => {
      if (Boolean(a.is_featured) !== Boolean(b.is_featured)) return a.is_featured ? -1 : 1;
      return (a.sort_order ?? 0) - (b.sort_order ?? 0);
    });
    return featuredFirst.slice(0, 4);
  }, [allPrograms]);

  const railPrograms = trendingPrograms.length > 0 ? trendingPrograms : allPrograms;

  // Dynamic structured data JSON-LD (grounded strictly in real published DB metadata)
  const rootDomain = getRootDomain();
  const siteBaseUrl = `https://${rootDomain}/`;
  const canonicalUrl = previewMode ? `https://${rootDomain}/preview` : siteBaseUrl;
  const jsonLd = useMemo(() => {
    const orgId = `${siteBaseUrl}#organization`;
    const personId = `${siteBaseUrl}#founder`;
    const brandName = siteSettings.brand_name || 'ABrainoConscious';
    const founderName = sections.creator_bio.name || 'Naman';
    const socialUrls = Object.values(siteSettings.social_links || {}).filter(
      (u): u is string => typeof u === 'string' && /^https:\/\//i.test(u.trim())
    );

    const graph: Record<string, unknown>[] = [
      {
        '@type': 'EducationalOrganization',
        '@id': orgId,
        name: brandName,
        url: siteBaseUrl,
        logo: `https://${rootDomain}/img/brand/logo-960.webp`,
        founder: { '@id': personId },
        ...(socialUrls.length > 0 ? { sameAs: socialUrls } : {}),
        ...(siteSettings.support_email
          ? {
              contactPoint: {
                '@type': 'ContactPoint',
                contactType: 'student support',
                email: siteSettings.support_email,
              },
            }
          : {}),
        description:
          sections.hero.subhead ||
          'Educational cohorts and courses for emotional resilience, mental clarity, academic mastery, and personal momentum.',
      },
      {
        '@type': 'Person',
        '@id': personId,
        name: founderName,
        jobTitle: 'Founder & Instructor',
        worksFor: { '@id': orgId },
        url: siteBaseUrl,
        ...(sections.creator_bio.youtube_url && /^https:\/\//i.test(sections.creator_bio.youtube_url)
          ? { sameAs: [sections.creator_bio.youtube_url] }
          : {}),
      },
      {
        '@type': 'WebSite',
        '@id': `${siteBaseUrl}#website`,
        name: brandName,
        url: siteBaseUrl,
        publisher: { '@id': orgId },
      },
    ];

    for (const p of planPrograms.slice(0, 3)) {
      const programUrl = getAppUrl(`/programs/${p.slug}`);
      graph.push({
        '@type': 'Course',
        name: p.title,
        description: p.short_description,
        provider: { '@id': orgId },
        url: programUrl,
        offers: {
          '@type': 'Offer',
          price: ((p.price_paise || 0) / 100).toFixed(2),
          priceCurrency: 'INR',
          availability: 'https://schema.org/InStock',
          url: programUrl,
        },
        ...(p.starts_at
          ? {
              hasCourseInstance: {
                '@type': 'CourseInstance',
                courseMode: 'online',
                startDate: p.starts_at,
                ...(p.ends_at ? { endDate: p.ends_at } : {}),
              },
            }
          : {}),
      });
    }

    return {
      '@context': 'https://schema.org',
      '@graph': graph,
    };
  }, [
    siteSettings.brand_name,
    siteSettings.social_links,
    siteSettings.support_email,
    rootDomain,
    siteBaseUrl,
    sections.creator_bio.name,
    sections.creator_bio.youtube_url,
    sections.hero.subhead,
    planPrograms,
  ]);

  // Unauthorized preview token guard
  if (previewMode && cmsError) {
    return (
      <div className="min-h-screen bg-[#040C0E] text-[#E1E8EA] flex items-center justify-center p-6">
        <Helmet>
          <title>Private Draft Preview | ABrainoConscious</title>
          <meta name="robots" content="noindex, nofollow" />
        </Helmet>
        <div className="max-w-lg w-full rounded-2xl border border-rose-500/30 bg-[#081619] p-8 space-y-5 text-center shadow-2xl">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-rose-500/15 text-rose-400">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <h1 className="font-serif text-2xl font-bold text-white">Preview Access Required</h1>
          <p className="text-xs text-[#8D9FA4] leading-relaxed">
            Draft previews are private. Open Preview directly from Naman Studio with a fresh signed preview token or staff session.
          </p>
          <ErrorDetailsAlert error={cmsError} />
          <div className="pt-2 flex items-center justify-center gap-3">
            <Link to="/" className="rounded-xl bg-amber-500 px-5 py-2.5 text-xs font-bold text-black hover:bg-amber-400">
              View Public Landing Page
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <LandingLayout
      onJoin={() => handleJoin()}
      onLogin={() => handleLogin()}
      brandName={siteSettings.brand_name}
      footerTagline={sections.footer.tagline}
      disclaimerTitle={sections.footer.disclaimer_title}
      disclaimerBody={sections.footer.disclaimer_body}
      copyrightText={sections.footer.copyright}
      isDark={isDark}
      onToggleTheme={() => setIsDark((prev) => !prev)}
    >
      <Helmet>
        <title>{`${siteSettings.brand_name} by ${sections.creator_bio.name} — Four Pillars of Personal Growth`}</title>
        <meta name="description" content={sections.hero.subhead} />
        <link rel="canonical" href={canonicalUrl} />
        {previewMode && <meta name="robots" content="noindex, nofollow" />}
        <meta property="og:site_name" content={siteSettings.brand_name || 'ABrainoConscious'} />
        <meta property="og:title" content={`${siteSettings.brand_name} — ${sections.hero.headline}`} />
        <meta property="og:description" content={sections.hero.subhead} />
        <meta property="og:type" content="website" />
        <meta property="og:url" content={canonicalUrl} />
        <meta property="og:image" content={`https://${rootDomain}/img/brand/logo-960.webp`} />
        <meta property="og:image:alt" content={`${siteSettings.brand_name} — ${sections.creator_bio.name}`} />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={`${siteSettings.brand_name} by ${sections.creator_bio.name}`} />
        <meta name="twitter:description" content={sections.hero.subhead} />
        <meta name="twitter:image" content={`https://${rootDomain}/img/brand/logo-960.webp`} />
        <script type="application/ld+json">{JSON.stringify(jsonLd)}</script>
      </Helmet>

      {/* Private Draft Preview Banner */}
      {previewMode && (
        <div
          role="status"
          className="border-b border-amber-500/40 bg-amber-500/15 px-4 py-2.5 text-center text-xs text-amber-200 flex flex-wrap items-center justify-center gap-3"
        >
          <span className="inline-flex items-center gap-1.5 font-semibold text-amber-400">
            <Eye className="h-3.5 w-3.5" /> Private Draft Preview
          </span>
          <span>Unpublished edits are visible here only with your preview token. Visitors still see the published site.</span>
          <button
            type="button"
            onClick={() => refetchCms()}
            className="underline font-medium hover:text-white"
          >
            Refresh Preview
          </button>
        </div>
      )}

      {/* 2. HERO BAND */}
      <section
        data-nav-surface="dark"
        className="relative overflow-hidden border-b border-[var(--color-border,#1A373E)] pt-6 pb-10 sm:pt-20 sm:pb-24"
      >
        <div
          className="absolute -top-32 right-0 -z-0 h-96 w-96 rounded-full opacity-70 pointer-events-none"
          style={{ background: 'radial-gradient(circle, rgba(245,135,31,0.14) 0%, transparent 70%)' }}
        />
        <div
          className="absolute bottom-0 left-0 -z-0 h-72 w-72 rounded-full opacity-60 pointer-events-none"
          style={{ background: 'radial-gradient(circle, rgba(0,168,132,0.12) 0%, transparent 70%)' }}
        />

        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
          <div className="lg:col-span-7 space-y-5 sm:space-y-6">
            <div className="inline-flex items-center gap-2 rounded-full border border-amber-500/40 bg-amber-500/10 px-3.5 py-1 text-xs font-semibold text-amber-500">
              <Sparkles className="h-3.5 w-3.5" />
              <span>{sections.hero.eyebrow}</span>
            </div>

            <h1 className="font-serif text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-[var(--color-text-title,#F8FAFA)] leading-[1.18]">
              {sections.hero.headline}
            </h1>

            <p className="text-base sm:text-lg text-[var(--color-text-muted,#8D9FA4)] leading-relaxed max-w-2xl">
              {sections.hero.subhead}
            </p>

            <div className="flex flex-col sm:flex-row sm:items-center gap-3 pt-2">
              <a
                href={primaryJoinUrl}
                className="inline-flex items-center justify-center rounded-xl bg-amber-500 px-7 py-4 text-sm sm:text-base font-bold text-black shadow-lg hover:bg-amber-400 active:bg-amber-600 transition-colors"
              >
                {sections.hero.primary_cta} <ArrowRight className="h-5 w-5 ml-2" />
              </a>

              <a
                href={getAppUrl('/explore')}
                className="inline-flex items-center justify-center rounded-xl border border-[var(--color-border,#1A373E)] bg-[var(--color-surface-2,#0E2024)] px-6 py-4 text-sm sm:text-base font-semibold text-[var(--color-text-title,white)] hover:border-amber-500/50 transition-colors"
              >
                <Play className="h-4 w-4 mr-2 text-amber-500" /> {sections.hero.secondary_cta || 'Explore Programs'}
              </a>
            </div>

            {sections.hero.trust_line && (
              <div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-[var(--color-text-muted,#8D9FA4)]">
                <div className="flex items-center gap-1.5">
                  <ShieldCheck className="h-4 w-4 text-emerald-500 shrink-0" />
                  <span>{sections.hero.trust_line}</span>
                </div>
                <button
                  type="button"
                  onClick={() => handleLogin()}
                  className="text-[var(--color-accent,#F59E0B)] hover:underline font-medium"
                >
                  {sections.hero.member_cta || 'Already a member? Login'}
                </button>
              </div>
            )}
          </div>

          {/* Real Creator Photo Frame */}
          <div className="lg:col-span-5 relative">
            <div className="relative mx-auto max-w-md overflow-hidden rounded-3xl border border-[var(--color-border,#1A373E)] bg-[var(--color-surface-1,#081619)] shadow-2xl">
              <Img
                id="naman/naman-header"
                alt="Naman teaching from the ABrainoConscious studio"
                aspectRatio="4/5"
                focalPoint="50% 32%"
                sizes="(max-width: 1024px) 92vw, 448px"
                priority
                className="h-full w-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#040C0E] via-[#040C0E]/20 to-transparent opacity-85" />
              <div className="absolute bottom-4 left-4 right-4 flex items-center justify-between rounded-xl bg-black/80 px-4 py-2.5 backdrop-blur-md border border-white/10">
                <div>
                  <p className="font-serif text-sm font-bold text-white">{sections.creator_bio.name || 'Naman'}</p>
                  <p className="text-[11px] text-amber-400">Mentor & Creator • Live Cohorts</p>
                </div>
                <span className="text-[10px] font-semibold uppercase tracking-wider text-emerald-300 bg-emerald-500/15 px-2.5 py-1 rounded-full border border-emerald-500/30">
                  4 Pillars
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 3. STATS STRIP (Real DB metrics via get_public_stats(); hidden if all counts are 0 or toggled off) */}
      {visibleStats.length > 0 && <StatsStrip stats={visibleStats} variant="dark" />}

      {/* 4. THE 4 GROWTH PILLARS OVERVIEW */}
      <SectionBand id="pillars" variant="dark" className="border-b border-[var(--color-border,#1A373E)]">
        <div className="space-y-10">
          <div className="text-center space-y-2 max-w-2xl mx-auto">
            <span className="text-xs font-semibold uppercase tracking-wider text-amber-500">
              {sections.pillars.eyebrow}
            </span>
            <h2 className="font-serif text-3xl sm:text-4xl font-bold text-[var(--color-text-title,#F8FAFA)]">
              {sections.pillars.headline}
            </h2>
            {sections.pillars.subheading && (
              <p className="text-sm text-[var(--color-text-muted,#8D9FA4)]">
                {sections.pillars.subheading}
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
            {sections.pillars.items.map((pillar) => (
              <PillarCard
                key={pillar.id}
                title={pillar.title}
                tagline={pillar.tagline}
                description={pillar.description}
                icon={PILLAR_ICONS[pillar.id] || <Sparkles className="h-6 w-6" />}
                programsCount={pillarProgramCounts[pillar.id] ?? 0}
                onClick={() => {
                  window.location.href = getAppUrl(`/explore?category=${encodeURIComponent(pillar.id)}`);
                }}
              />
            ))}
          </div>
        </div>
      </SectionBand>

      {/* 5–14. Lazy Below-the-Fold Sections & Sticky CTA mounted after initial Hero paint */}
      {mountSecondary && (
        <Suspense fallback={<div className="min-h-[600px]" aria-hidden="true" />}>
          <LandingBelowFold
            sections={sections}
            siteSettings={siteSettings}
            railPrograms={railPrograms}
            planPrograms={planPrograms}
            validChannelVideos={validChannelVideos}
            testimonials={testimonials}
            faqs={faqs}
            onJoin={handleJoin}
            onLogin={handleLogin}
            onNotifyProgram={setNotifyProgram}
            showStickyBar={showStickyBar}
            primaryProgram={primaryProgram}
          />
        </Suspense>
      )}

      {/* Paid Cohort Waitlist Dialog (Payments On Hold) */}
      {notifyProgram && (
        <Suspense fallback={null}>
          <NotifyMeDialog
            open={Boolean(notifyProgram)}
            onOpenChange={(nextOpen) => {
              if (!nextOpen) setNotifyProgram(null);
            }}
            program={notifyProgram}
          />
        </Suspense>
      )}

      {/* Hidden status hook for loading diagnostics */}
      {cmsLoading && <span className="sr-only">Loading landing content</span>}
    </LandingLayout>
  );
};

export default LandingPage;
