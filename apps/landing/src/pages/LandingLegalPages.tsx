import React, { useState, useEffect } from 'react';
import { Helmet } from 'react-helmet-async';
import { useQuery } from '@tanstack/react-query';
import { LandingLayout, SectionBand, ErrorDetailsAlert } from '@abrainoconscious/ui/landing-hero';
import { sanitizeRichText } from '@abrainoconscious/ui/landing-legal';
import {
  fetchLandingContent,
  getAppUrl,
  getLandingUrl,
  getRootDomain,
  DEFAULT_PUBLIC_SITE_SETTINGS,
} from '@abrainoconscious/shared/landing-public';
import { FileText, Shield, RotateCcw, PhoneCall, AlertTriangle, Clock, MapPin } from 'lucide-react';
import { getLandingSupabase } from '../lib/supabase';

function useLandingPublicData() {
  return useQuery({
    queryKey: ['landing-public-content'],
    queryFn: async () => fetchLandingContent(await getLandingSupabase()),
    staleTime: 1000 * 60 * 5,
  });
}

interface LegalPageWrapperProps {
  routePath: string;
  pageTitle: string;
  metaDescription: string;
  heading: string;
  subtitle: string;
  icon: React.ReactNode;
  htmlContent: string;
  showMedicalDisclaimer?: boolean;
  extraContent?: React.ReactNode;
}

const LegalPageShell: React.FC<LegalPageWrapperProps> = ({
  routePath,
  pageTitle,
  metaDescription,
  heading,
  subtitle,
  icon,
  htmlContent,
  showMedicalDisclaimer = true,
  extraContent,
}) => {
  const [isDark, setIsDark] = useState(true);
  const { data, isLoading, error, refetch } = useLandingPublicData();
  const settings = data?.site_settings || DEFAULT_PUBLIC_SITE_SETTINGS;
  const canonical = `https://${getRootDomain()}${routePath}`;
  const ogImageUrl = `https://${getRootDomain()}/img/brand/logo-960.webp`;
  const breadcrumbLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: settings.brand_name || 'ABrainoConscious', item: `https://${getRootDomain()}/` },
      { '@type': 'ListItem', position: 2, name: heading, item: canonical },
    ],
  };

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

  const handleJoin = () => {
    window.location.href = getAppUrl('/signup');
  };
  const handleLogin = () => {
    window.location.href = getAppUrl('/login');
  };

  return (
    <LandingLayout
      onJoin={handleJoin}
      onLogin={handleLogin}
      brandName={settings.brand_name}
      footerTagline={data?.sections.footer.tagline}
      disclaimerTitle={data?.sections.footer.disclaimer_title}
      disclaimerBody={data?.sections.footer.disclaimer_body}
      copyrightText={data?.sections.footer.copyright}
      isDark={isDark}
      onToggleTheme={() => setIsDark((prev) => !prev)}
    >
      <Helmet>
        <title>{pageTitle}</title>
        <meta name="description" content={metaDescription} />
        <link rel="canonical" href={canonical} />
        <meta property="og:site_name" content={settings.brand_name || 'ABrainoConscious'} />
        <meta property="og:title" content={pageTitle} />
        <meta property="og:description" content={metaDescription} />
        <meta property="og:url" content={canonical} />
        <meta property="og:type" content="website" />
        <meta property="og:image" content={ogImageUrl} />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:image" content={ogImageUrl} />
        <script type="application/ld+json">{JSON.stringify(breadcrumbLd)}</script>
      </Helmet>

      <SectionBand variant="dark" className="py-12 sm:py-16">
        <div className="max-w-4xl mx-auto space-y-6">
          <div className="border-b border-[var(--color-border,#1A373E)] pb-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="mt-1">{icon}</div>
              <div>
                <h1 className="font-serif text-3xl sm:text-4xl font-bold text-[var(--color-text-title,#F8FAFA)]">
                  {heading}
                </h1>
                <p className="text-xs text-[var(--color-text-muted,#8D9FA4)] mt-1">
                  {settings.brand_name} • {subtitle}
                </p>
              </div>
            </div>
            <span className="inline-flex items-center rounded-full border border-amber-500/40 bg-amber-500/10 px-3 py-1 text-[11px] font-semibold text-amber-400 self-start sm:self-center">
              DRAFT, to be reviewed by Naman and a lawyer
            </span>
          </div>

          {error ? (
            <ErrorDetailsAlert
              error={error}
              title="Unable to refresh latest policy from server; showing saved default draft."
              onDismiss={() => refetch()}
            />
          ) : null}

          {isLoading ? (
            <div className="space-y-4">
              <div className="h-32 rounded-2xl border border-[#1A373E] bg-[#081619] animate-pulse" />
              <div className="h-32 rounded-2xl border border-[#1A373E] bg-[#081619] animate-pulse" />
            </div>
          ) : (
            <>
              <article
                className="rounded-2xl border border-[var(--color-border,#1A373E)] bg-[var(--color-surface-1,#081619)] p-6 sm:p-8 text-xs sm:text-sm text-[var(--color-text-body,#E1E8EA)] leading-relaxed space-y-4 [&>h2]:font-serif [&>h2]:text-lg [&>h2]:font-bold [&>h2]:text-[var(--color-text-title,white)] [&>h2]:pt-2 [&>h3]:font-serif [&>h3]:text-base [&>h3]:font-bold [&>h3]:text-amber-500 [&>p]:text-[var(--color-text-muted,#8D9FA4)] [&>ul]:list-disc [&>ul]:pl-5"
                dangerouslySetInnerHTML={{ __html: sanitizeRichText(htmlContent) }}
              />

              {extraContent}

              {showMedicalDisclaimer && settings.medical_disclaimer_html && (
                <div
                  className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-200 leading-relaxed"
                  dangerouslySetInnerHTML={{ __html: sanitizeRichText(settings.medical_disclaimer_html) }}
                />
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--color-text-muted,#8D9FA4)] pt-2">
                <span>
                  Public URL: <a href={getLandingUrl(routePath)} className="underline">{getLandingUrl(routePath)}</a>
                </span>
                <span>
                  Questions?{' '}
                  <a href={`mailto:${settings.support_email}`} className="text-amber-500 underline">
                    {settings.support_email}
                  </a>
                </span>
              </div>
            </>
          )}
        </div>
      </SectionBand>
    </LandingLayout>
  );
};

export const LandingTermsPage: React.FC = () => {
  const { data } = useLandingPublicData();
  const settings = data?.site_settings || DEFAULT_PUBLIC_SITE_SETTINGS;

  return (
    <LegalPageShell
      routePath="/terms"
      pageTitle={`Terms of Service | ${settings.brand_name}`}
      metaDescription="Draft Terms of Service for ABrainoConscious educational cohorts and courses."
      heading="Terms of Service"
      subtitle="Educational scope, Indian law, and learner agreement"
      icon={<FileText className="h-6 w-6 text-amber-500" />}
      htmlContent={settings.terms_html}
    />
  );
};

export const LandingPrivacyPage: React.FC = () => {
  const { data } = useLandingPublicData();
  const settings = data?.site_settings || DEFAULT_PUBLIC_SITE_SETTINGS;

  return (
    <LegalPageShell
      routePath="/privacy"
      pageTitle={`Privacy Policy | ${settings.brand_name}`}
      metaDescription="Draft Privacy Policy covering Google sign-in data handling and India DPDP deletion rights."
      heading="Privacy Policy"
      subtitle="Data protection, India DPDP rights, and account erasure"
      icon={<Shield className="h-6 w-6 text-emerald-400" />}
      htmlContent={settings.privacy_html}
    />
  );
};

export const LandingRefundPolicyPage: React.FC = () => {
  const { data } = useLandingPublicData();
  const settings = data?.site_settings || DEFAULT_PUBLIC_SITE_SETTINGS;

  return (
    <LegalPageShell
      routePath="/refund-policy"
      pageTitle={`Refund Policy | ${settings.brand_name}`}
      metaDescription="Draft Refund Policy explaining pre-launch enrolment status and cancellation terms."
      heading="Refund & Cancellation Policy"
      subtitle="Enrolment terms and pre-launch payment status"
      icon={<RotateCcw className="h-6 w-6 text-cyan-400" />}
      htmlContent={settings.refund_policy_html}
    />
  );
};

export const LandingSupportPage: React.FC = () => {
  const [isDark, setIsDark] = useState(true);
  const { data, isLoading } = useLandingPublicData();
  const settings = data?.site_settings || DEFAULT_PUBLIC_SITE_SETTINGS;
  const canonical = `https://${getRootDomain()}/support`;
  const ogImageUrl = `https://${getRootDomain()}/img/brand/logo-960.webp`;
  const helplines =
    settings.support_helplines && settings.support_helplines.length > 0
      ? settings.support_helplines
      : DEFAULT_PUBLIC_SITE_SETTINGS.support_helplines;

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

  return (
    <LandingLayout
      onJoin={() => {
        window.location.href = getAppUrl('/signup');
      }}
      onLogin={() => {
        window.location.href = getAppUrl('/login');
      }}
      brandName={settings.brand_name}
      footerTagline={data?.sections.footer.tagline}
      disclaimerTitle={data?.sections.footer.disclaimer_title}
      disclaimerBody={data?.sections.footer.disclaimer_body}
      copyrightText={data?.sections.footer.copyright}
      isDark={isDark}
      onToggleTheme={() => setIsDark((prev) => !prev)}
    >
      <Helmet>
        <title>{`Support & Crisis Helplines | ${settings.brand_name}`}</title>
        <meta
          name="description"
          content="Verified crisis helpline numbers (Tele-MANAS 14416), educational scope notice, and student support contact."
        />
        <link rel="canonical" href={canonical} />
        <meta property="og:site_name" content={settings.brand_name || 'ABrainoConscious'} />
        <meta property="og:title" content={`Support & Crisis Helplines | ${settings.brand_name}`} />
        <meta property="og:url" content={canonical} />
        <meta property="og:image" content={ogImageUrl} />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:image" content={ogImageUrl} />
      </Helmet>

      <SectionBand variant="dark" className="py-12 sm:py-16">
        <div className="max-w-4xl mx-auto space-y-8">
          <div className="rounded-2xl border border-rose-500/40 bg-gradient-to-b from-rose-500/10 to-[var(--color-surface-1,#081619)] p-6 sm:p-8 space-y-4">
            <div className="flex items-center gap-3 text-rose-400">
              <PhoneCall className="h-7 w-7" />
              <h1 className="font-serif text-2xl sm:text-3xl font-bold text-[var(--color-text-title,white)]">
                Need Support Right Now?
              </h1>
            </div>
            <p className="text-sm text-[var(--color-text-body,#E1E8EA)] leading-relaxed">
              If you are feeling overwhelmed, distressed, or experiencing an acute emotional crisis, please reach out to trained crisis responders immediately.
            </p>
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-200 flex items-start gap-2.5">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
              <span>
                <strong>Educational Scope Notice:</strong> {settings.brand_name} cohorts are strictly educational — not therapy, medical treatment, or emergency clinical care.
              </span>
            </div>
          </div>

          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-serif text-xl font-bold text-[var(--color-text-title,white)]">
                Crisis &amp; Mental Health Helplines (India)
              </h2>
              <span className="text-xs text-[var(--color-text-muted,#8D9FA4)]">
                Status reflects latest verification record
              </span>
            </div>

            {isLoading ? (
              <div className="space-y-3">
                <div className="h-24 rounded-xl border border-[#1A373E] bg-[#081619] animate-pulse" />
                <div className="h-24 rounded-xl border border-[#1A373E] bg-[#081619] animate-pulse" />
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {helplines.map((hl, idx) => {
                  const dialNumbers = hl.number
                    .split('/')
                    .map((part) => part.trim())
                    .filter(Boolean);

                  return (
                    <div
                      key={idx}
                      className="rounded-xl border border-[var(--color-border,#1A373E)] bg-[var(--color-surface-1,#081619)] p-5 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h3 className="font-serif text-base font-bold text-[var(--color-text-title,white)]">
                            {hl.name}
                          </h3>
                          <div className="flex items-center gap-1.5 text-xs text-[var(--color-text-muted,#8D9FA4)] mt-0.5">
                            <MapPin className="h-3 w-3 text-amber-500" />
                            <span>{hl.region}</span>
                          </div>
                        </div>
                        <span
                          className={
                            hl.verified
                              ? 'rounded px-2 py-0.5 text-[10px] font-semibold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                              : 'rounded px-2 py-0.5 text-[10px] font-semibold bg-amber-500/10 text-amber-300 border border-amber-500/30'
                          }
                        >
                          {hl.verified ? 'Verified' : 'Unverified'}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--color-border,#1A373E)]">
                        <div className="flex flex-wrap items-center gap-2">
                          {dialNumbers.map((num, nIdx) => {
                            const sanitizedTel = num.replace(/[^\d+]/g, '');
                            return (
                              <a
                                key={nIdx}
                                href={`tel:${sanitizedTel}`}
                                aria-label={`Call ${hl.name} at ${num}`}
                                className="flex items-center gap-2 rounded-lg bg-amber-500/10 border border-amber-500/30 px-3 py-1.5 font-mono text-sm font-bold text-amber-400 hover:bg-amber-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                              >
                                <PhoneCall className="h-3.5 w-3.5" />
                                <span>{num}</span>
                              </a>
                            );
                          })}
                        </div>

                        <div className="flex items-center gap-1 text-[11px] text-[var(--color-text-muted,#8D9FA4)]">
                          <Clock className="h-3 w-3" />
                          <span>{hl.hours}</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-[var(--color-border,#1A373E)] bg-[var(--color-surface-1,#081619)] p-6 space-y-3 text-xs">
            <h3 className="font-serif text-sm font-bold text-[var(--color-text-title,white)]">
              Platform & Account Support
            </h3>
            <p className="text-[var(--color-text-muted,#8D9FA4)]">
              For cohort access, Google login assistance, or account deletion requests:
            </p>
            <div className="flex flex-wrap items-center gap-4">
              <a href={`mailto:${settings.support_email}`} className="text-amber-500 font-medium underline">
                {settings.support_email}
              </a>
              {settings.support_whatsapp && (
                <span className="font-mono text-emerald-400">WhatsApp: {settings.support_whatsapp}</span>
              )}
            </div>
          </div>
        </div>
      </SectionBand>
    </LandingLayout>
  );
};
