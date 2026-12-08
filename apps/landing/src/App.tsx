import React, { Component, Suspense, lazy, useEffect, useState, type ErrorInfo, type ReactNode } from 'react';
import { BrowserRouter, Routes, Route, Link } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { HelmetProvider, Helmet } from 'react-helmet-async';
import { LandingLayout } from '@abrainoconscious/ui/landing-hero';
import { fetchLandingContent, getAppUrl, getRootDomain, isDev } from '@abrainoconscious/shared/landing-public';
import { Wrench, WifiOff } from 'lucide-react';
import { LandingPage } from './pages/LandingPage';
import { getLandingSupabase } from './lib/supabase';

const DesignSystemPage = lazy(() =>
  import('@abrainoconscious/ui/design-system').then((m) => ({ default: m.DesignSystemPage }))
);
const DesignSystemRoute: React.FC = () => (
  <>
    <Helmet>
      <title>Design System | ABrainoConscious</title>
      <meta name="robots" content="noindex, nofollow" />
    </Helmet>
    <DesignSystemPage />
  </>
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

class LandingErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; error: Error | null }
> {
  public state = { hasError: false, error: null as Error | null };

  public static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Landing render error:', error, info);
  }

  public render() {
    if (this.state.hasError) {
      return (
        <main className="flex min-h-screen flex-col items-center justify-center bg-[#040C0E] p-6 text-center text-[#E1E8EA]">
          <div className="max-w-md w-full rounded-2xl border border-[#1A373E] bg-[#081619] p-8 space-y-4">
            <h1 className="font-serif text-2xl font-bold text-[#F8FAFA]">Unable to display this page</h1>
            <p className="text-xs text-[#98AAB0] leading-relaxed">
              Something interrupted loading the page. Reload below or try again shortly.
            </p>
            {isDev() && this.state.error && (
              <details className="text-left rounded-xl border border-[#1A373E] bg-[#040C0E] p-3 text-[11px] text-[#98AAB0]">
                <summary className="cursor-pointer font-semibold text-amber-400">Developer details</summary>
                <pre className="mt-2 whitespace-pre-wrap break-all">{this.state.error.message}</pre>
              </details>
            )}
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-xl bg-amber-500 px-5 py-2.5 text-xs font-bold text-black hover:bg-amber-400 transition-colors"
            >
              Reload Page
            </button>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}

const OfflineBanner: React.FC = () => {
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine === false : false
  );

  useEffect(() => {
    const onOffline = () => setIsOffline(true);
    const onOnline = () => setIsOffline(false);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  if (!isOffline) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="bg-amber-500/15 border-b border-amber-500/40 px-4 py-2 text-center text-xs text-amber-200 flex items-center justify-center gap-2"
    >
      <WifiOff className="h-3.5 w-3.5 text-amber-400 shrink-0" />
      <span>You appear to be offline. Live program counts and links will refresh when connected.</span>
    </div>
  );
};

export const App: React.FC = () => {
  return (
    <LandingErrorBoundary>
      <HelmetProvider>
        <QueryClientProvider client={queryClient}>
          <BrowserRouter>
            <OfflineBanner />
            <MaintenanceGate>
              <Suspense
                fallback={
                  <div className="min-h-screen flex items-center justify-center bg-[#040C0E] text-[#98AAB0] text-xs">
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
                  <Route path="/design-system" element={<DesignSystemRoute />} />
                  <Route path="*" element={<LandingNotFoundPage />} />
                </Routes>
              </Suspense>
            </MaintenanceGate>
          </BrowserRouter>
        </QueryClientProvider>
      </HelmetProvider>
    </LandingErrorBoundary>
  );
};

export default App;
