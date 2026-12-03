import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route, Link } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { HelmetProvider, Helmet } from 'react-helmet-async';
import { LandingLayout } from '@abrainoconscious/ui/landing-hero';
import { fetchLandingContent, getAppUrl, getRootDomain } from '@abrainoconscious/shared/landing-public';
import { Wrench } from 'lucide-react';
import { LandingPage } from './pages/LandingPage';
import { getLandingSupabase } from './lib/supabase';

const DesignSystemPage = lazy(() =>
  import('@abrainoconscious/ui/design-system').then((m) => ({ default: m.DesignSystemPage }))
);
const LandingTermsPage = lazy(() =>
  import('./pages/LandingLegalPages').then((m) => ({ default: m.LandingTermsPage }))
);
const LandingPrivacyPage = lazy(() =>
  import('./pages/LandingLegalPages').then((m) => ({ default: m.LandingPrivacyPage }))
);
const LandingRefundPolicyPage = lazy(() =>
  import('./pages/LandingLegalPages').then((m) => ({ default: m.LandingRefundPolicyPage }))
);
const LandingSupportPage = lazy(() =>
  import('./pages/LandingLegalPages').then((m) => ({ default: m.LandingSupportPage }))
);

const queryClient = new QueryClient();

const LandingNotFoundPage: React.FC = () => (
  <LandingLayout
    onJoin={() => {
      window.location.href = getAppUrl('/signup');
    }}
    onLogin={() => {
      window.location.href = getAppUrl('/login');
    }}
  >
    <Helmet>
      <title>Page Not Found | ABrainoConscious</title>
      <meta name="robots" content="noindex" />
    </Helmet>
    <div className="flex min-h-[60vh] flex-col items-center justify-center px-4 text-center space-y-4">
      <span className="font-serif text-6xl font-bold text-amber-500">404</span>
      <h1 className="font-serif text-2xl font-bold text-[var(--color-text-title,white)]">Page Not Found</h1>
      <p className="text-xs text-[var(--color-text-muted,#8D9FA4)] max-w-md">
        The page you requested does not exist on {getRootDomain()}.
      </p>
      <Link
        to="/"
        className="rounded-xl bg-amber-500 px-5 py-2.5 text-xs font-bold text-black hover:bg-amber-400 transition-colors"
      >
        Return Home
      </Link>
    </div>
  </LandingLayout>
);

const MaintenanceGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { data } = useQuery({
    queryKey: ['landing-public-content'],
    queryFn: async () => fetchLandingContent(await getLandingSupabase()),
    staleTime: 1000 * 60 * 5,
  });

  const isPreview = window.location.pathname.startsWith('/preview');
  const isLegalOrSupport = ['/privacy', '/terms', '/refund-policy', '/support'].includes(
    window.location.pathname
  );

  if (data?.site_settings?.maintenance_mode && !isPreview && !isLegalOrSupport) {
    const email = data.site_settings.support_email || 'support@abrainoconscious.com';
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#040C0E] p-6 text-center text-white">
        <Helmet>
          <title>{`Scheduled Maintenance | ${data.site_settings.brand_name || 'ABrainoConscious'}`}</title>
          <meta name="robots" content="noindex" />
        </Helmet>
        <div className="max-w-md w-full rounded-2xl border border-amber-500/30 bg-[#081619] p-8 shadow-2xl space-y-4">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/10 text-amber-500">
            <Wrench className="h-7 w-7" />
          </div>
          <h1 className="font-serif text-2xl font-bold text-white">Under Scheduled Maintenance</h1>
          <p className="text-xs text-[#8D9FA4] leading-relaxed">
            {data.site_settings.brand_name || 'ABrainoConscious'} is undergoing brief scheduled improvements. We will be back online shortly.
          </p>
          <p className="text-[11px] text-[#8D9FA4]">
            Need support? Contact{' '}
            <a href={`mailto:${email}`} className="text-amber-400 underline">
              {email}
            </a>{' '}
            or visit{' '}
            <Link to="/support" className="text-amber-400 underline">
              Crisis Support
            </Link>
            .
          </p>
        </div>
      </div>
    );
  }

  return <>{children}</>;
};

export const App: React.FC = () => {
  return (
    <HelmetProvider>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <MaintenanceGate>
            <Suspense
              fallback={
                <div className="min-h-screen flex items-center justify-center bg-[#040C0E] text-[#8D9FA4] text-xs">
                  Loading...
                </div>
              }
            >
              <Routes>
                <Route path="/" element={<LandingPage />} />
                <Route path="/preview" element={<LandingPage previewMode />} />
                <Route path="/privacy" element={<LandingPrivacyPage />} />
                <Route path="/terms" element={<LandingTermsPage />} />
                <Route path="/refund-policy" element={<LandingRefundPolicyPage />} />
                <Route path="/support" element={<LandingSupportPage />} />
                <Route path="/design-system" element={<DesignSystemPage />} />
                <Route path="*" element={<LandingNotFoundPage />} />
              </Routes>
            </Suspense>
          </MaintenanceGate>
        </BrowserRouter>
      </QueryClientProvider>
    </HelmetProvider>
  );
};

export default App;
