import React, { Component, ErrorInfo, ReactNode, Suspense, lazy, useState, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useNavigate, useLocation, Link } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { HelmetProvider, Helmet } from 'react-helmet-async';
import {
  StudentLayout,
  AuthProvider,
  useAuth,
  RequireAuth,
  PublicOnly
} from '@abrainoconscious/ui';
import {
  WEB_AUTH_STORAGE_KEY,
  fetchUnreadCounts,
  parseAuthCallbackParams,
  isRecoveryOrInviteAuthType,
} from '@abrainoconscious/shared';
import { isWebPaymentsEnabled, isWebVideoCoursesEnabled } from './lib/env';
import { Wrench, ShieldAlert, WifiOff } from 'lucide-react';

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

import { HomePage } from './pages/HomePage';
const ExplorePage = lazy(() => import('./pages/ExplorePage').then((m) => ({ default: m.ExplorePage })));
const ProgramPreviewPage = lazy(() => import('./pages/ProgramPage').then((m) => ({ default: m.ProgramPage })));
const CheckoutPage = lazy(() => import('./pages/CheckoutPage').then((m) => ({ default: m.CheckoutPage })));
const ProgramLearnPage = lazy(() => import('./pages/ProgramPage').then((m) => ({ default: m.ProgramPage })));
const CourseWatchPage = lazy(() => import('./pages/CourseWatchPage').then((m) => ({ default: m.CourseWatchPage })));
const MyProgramsPage = lazy(() => import('./pages/MyProgramsPage').then((m) => ({ default: m.MyProgramsPage })));
const InboxPage = lazy(() => import('./pages/InboxPage').then((m) => ({ default: m.InboxPage })));
const OrdersPage = lazy(() => import('./pages/OrdersPage').then((m) => ({ default: m.OrdersPage })));

const TermsPage = lazy(() => import('./pages/PublicLegalPages').then((m) => ({ default: m.TermsPage })));
const PrivacyPage = lazy(() => import('./pages/PublicLegalPages').then((m) => ({ default: m.PrivacyPage })));
const RefundPolicyPage = lazy(() => import('./pages/PublicLegalPages').then((m) => ({ default: m.RefundPolicyPage })));
const SupportPage = lazy(() => import('./pages/PublicLegalPages').then((m) => ({ default: m.SupportPage })));

const SignupPage = lazy(() => import('./pages/auth/SignupPage').then((m) => ({ default: m.SignupPage })));
const LoginPage = lazy(() => import('./pages/auth/LoginPage').then((m) => ({ default: m.LoginPage })));
const ForgotPasswordPage = lazy(() => import('./pages/auth/ForgotPasswordPage').then((m) => ({ default: m.ForgotPasswordPage })));
const ResetPasswordPage = lazy(() => import('./pages/auth/ResetPasswordPage').then((m) => ({ default: m.ResetPasswordPage })));
const VerifyEmailPage = lazy(() => import('./pages/auth/VerifyEmailPage').then((m) => ({ default: m.VerifyEmailPage })));
const AuthCallbackPage = lazy(() => import('./pages/auth/AuthCallbackPage').then((m) => ({ default: m.AuthCallbackPage })));
const OnboardingPage = lazy(() => import('./pages/auth/OnboardingPage').then((m) => ({ default: m.OnboardingPage })));
const ProfilePage = lazy(() => import('./pages/auth/ProfilePage').then((m) => ({ default: m.ProfilePage })));

const queryClient = new QueryClient();

const FeaturePausedNotice: React.FC<{ title: string; description: string }> = ({
  title,
  description,
}) => (
  <div className="mx-auto max-w-xl py-16 px-4 text-center space-y-4">
    <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-6 sm:p-8 space-y-3">
      <h1 className="font-serif text-xl sm:text-2xl font-bold text-white">{title}</h1>
      <p className="text-xs sm:text-sm text-[#8D9FA4] leading-relaxed">{description}</p>
      <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
        <Link
          to="/my-programs"
          className="inline-flex items-center justify-center rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-black hover:bg-amber-400 transition-colors"
        >
          Go to My Programs
        </Link>
        <Link
          to="/explore"
          className="inline-flex items-center justify-center rounded-xl border border-[#1A373E] bg-[#040C0E] px-4 py-2 text-xs font-semibold text-white hover:border-amber-500/50 transition-colors"
        >
          Explore Free Challenge
        </Link>
      </div>
    </div>
  </div>
);

// Error Boundary
interface ErrorBoundaryProps {
  children: ReactNode;
}
interface ErrorBoundaryState {
  hasError: boolean;
  error?: Error | null;
}
class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = { hasError: false, error: null };
  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }
  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Web App error:', error, errorInfo);
  }
  public render() {
    if (this.state.hasError) {
      return (
        <main className="flex min-h-screen flex-col items-center justify-center bg-[#040C0E] p-6 text-center text-white">
          <div className="max-w-md w-full rounded-2xl border border-[#1A373E] bg-[#081619] p-8 space-y-4">
            <h1 className="font-serif text-2xl font-bold text-amber-500">Something went wrong.</h1>
            <p className="text-xs text-[#98AAB0] leading-relaxed">
              We hit an unexpected issue loading this view. Reload below or return home.
            </p>
            {import.meta.env.DEV && this.state.error && (
              <details className="text-left rounded-xl border border-[#1A373E] bg-[#040C0E] p-3 text-[11px] text-[#98AAB0]">
                <summary className="cursor-pointer font-semibold text-amber-400">Developer details</summary>
                <pre className="mt-2 whitespace-pre-wrap break-all">{this.state.error.message}</pre>
              </details>
            )}
            <div className="flex items-center justify-center gap-3 pt-2">
              <button
                type="button"
                className="rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-black hover:bg-amber-400"
                onClick={() => window.location.reload()}
              >
                Reload Application
              </button>
              <a
                href="/"
                className="rounded-xl border border-[#1A373E] px-4 py-2 text-xs text-[#98AAB0] hover:text-white"
              >
                Home
              </a>
            </div>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}

const PageLoader: React.FC = () => (
  <div className="flex min-h-[85vh] items-center justify-center bg-[#040C0E] text-xs text-[#98AAB0]">
    Loading view...
  </div>
);

const OfflineStatusBar: React.FC = () => {
  const [offline, setOffline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine === false : false
  );
  useEffect(() => {
    const handleOffline = () => setOffline(true);
    const handleOnline = () => setOffline(false);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, []);
  if (!offline) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="border-b border-amber-500/40 bg-amber-500/15 px-4 py-2 text-center text-xs text-amber-200 flex items-center justify-center gap-2"
    >
      <WifiOff className="h-3.5 w-3.5 text-amber-400 shrink-0" />
      <span>You are offline. Changes and live stream access require an internet connection.</span>
    </div>
  );
};

// 404
const NotFoundPage = () => (
  <div className="flex min-h-[60vh] flex-col items-center justify-center text-center text-white space-y-3 px-4">
    <span className="font-serif text-6xl font-bold text-amber-500">404</span>
    <h1 className="text-xl font-bold">Page Not Found</h1>
    <p className="text-xs text-[#98AAB0] max-w-md">The requested portal page could not be found.</p>
    <Link to="/" className="mt-2 rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-black hover:bg-amber-400">
      Return Home
    </Link>
  </div>
);

const AppContent: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [isDark, setIsDark] = useState(true);
  const { user, profile, loading, passwordRecoveryPending, signOut, supabase } = useAuth();

  useEffect(() => {
    if (isDark) {
      document.documentElement.classList.add('dark');
      document.documentElement.classList.remove('light');
    } else {
      document.documentElement.classList.add('light');
      document.documentElement.classList.remove('dark');
    }
  }, [isDark]);

  // Student Unread Announcements & Notifications Count
  const { data: unreadData } = useQuery({
    queryKey: ['student-unread-counts', user?.id],
    queryFn: () => fetchUnreadCounts(supabase),
    enabled: Boolean(user),
    staleTime: 1000 * 30,
  });

  // Public Site Settings (Maintenance mode and brand details via SECURITY DEFINER RPC)
  const { data: publicSettings } = useQuery({
    queryKey: ['web-site-settings'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_public_site_settings');
      if (error || !data || typeof data !== 'object' || Array.isArray(data)) return null;
      return data as {
        maintenance_mode?: boolean;
        brand_name?: string;
        support_email?: string;
      };
    },
    staleTime: 1000 * 60,
  });

  // Route Supabase recovery, invite, or OAuth params arriving at Site URL root (e.g. from Dashboard emails)
  const parsedRootAuth = parseAuthCallbackParams(location.search, location.hash);
  if (
    !location.pathname.startsWith('/auth/callback') &&
    !location.pathname.startsWith('/reset-password')
  ) {
    if (parsedRootAuth.hasAuthParams || (parsedRootAuth.error && parsedRootAuth.type)) {
      const targetBase = isRecoveryOrInviteAuthType(parsedRootAuth.type)
        ? '/reset-password'
        : '/auth/callback';
      return <Navigate to={`${targetBase}${location.search}${location.hash}`} replace />;
    }
    if (!loading && user && passwordRecoveryPending) {
      return <Navigate to="/reset-password?mode=recovery" replace />;
    }
  }

  // Maintenance Mode Guard (Admin and staff retain access)
  const isPrivileged = profile?.role === 'admin' || profile?.role === 'staff';
  const isAuthPath =
    location.pathname.startsWith('/login') ||
    location.pathname.startsWith('/auth') ||
    location.pathname.startsWith('/reset-password') ||
    location.pathname.startsWith('/forgot-password') ||
    location.pathname.startsWith('/verify-email');

  if (publicSettings?.maintenance_mode && !isPrivileged && !isAuthPath) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#040C0E] p-6 text-center text-white">
        <div className="max-w-md w-full rounded-2xl border border-amber-500/30 bg-[#081619] p-8 shadow-2xl space-y-4">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/10 text-amber-400 mx-auto">
            <Wrench className="h-7 w-7" />
          </div>
          <h1 className="font-serif text-2xl font-bold text-white">Under Scheduled Maintenance</h1>
          <p className="text-xs text-[#8D9FA4] leading-relaxed">
            {publicSettings?.brand_name || 'ABrainoConscious'} is currently undergoing routine maintenance to upgrade our live session and streaming infrastructure. We will be back online shortly.
          </p>
          <div className="pt-2 text-[11px] text-[#98AAB0]">
            Need assistance? Email{' '}
            <a
              href={`mailto:${publicSettings?.support_email || 'support@abrainoconscious.com'}`}
              className="text-amber-400 underline"
            >
              {publicSettings?.support_email || 'support@abrainoconscious.com'}
            </a>
          </div>
        </div>
      </div>
    );
  }

  // Blocked Student Paused Screen
  if (user && profile?.is_blocked) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#040C0E] p-6 text-center text-white">
        <div className="max-w-md w-full rounded-2xl border border-rose-500/30 bg-[#081619] p-8 shadow-2xl space-y-4">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-rose-500/10 text-rose-400 mx-auto">
            <ShieldAlert className="h-7 w-7" />
          </div>
          <h1 className="font-serif text-2xl font-bold text-white">Account Temporarily Suspended</h1>
          <p className="text-xs text-[#8D9FA4] leading-relaxed">
            Your student account access has been paused by an administrator.
            {profile?.blocked_reason && (
              <span className="block mt-2 font-mono text-[11px] text-rose-300">
                Reason: "{profile.blocked_reason}"
              </span>
            )}
          </p>
          <p className="text-xs text-[#8D9FA4]">
            If you believe this is in error or wish to appeal, please contact support.
          </p>
          <div className="pt-2 flex items-center justify-center gap-3">
            <a
              href={`mailto:${publicSettings?.support_email || 'support@abrainoconscious.com'}`}
              className="rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-black hover:bg-amber-400"
            >
              Contact Support
            </a>
            <button
              type="button"
              onClick={() => signOut()}
              className="rounded-xl border border-[#1A373E] px-4 py-2 text-xs text-[#8D9FA4] hover:text-white"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (location.pathname === '/design-system') {
    return (
      <Suspense fallback={<PageLoader />}>
        <DesignSystemRoute />
      </Suspense>
    );
  }

  // Standalone Auth Screens (Render outside StudentLayout for pristine split/focused styling)
  const isAuthStandalone = [
    '/signup',
    '/login',
    '/forgot-password',
    '/reset-password',
    '/verify-email',
    '/auth/callback',
    '/onboarding',
  ].some((path) => location.pathname.startsWith(path));

  if (isAuthStandalone) {
    return (
      <>
        <OfflineStatusBar />
        <Suspense fallback={<PageLoader />}>
          <Routes>
            <Route
              path="/signup"
              element={
                <PublicOnly>
                  <SignupPage />
                </PublicOnly>
              }
            />
            <Route
              path="/login"
              element={
                <PublicOnly>
                  <LoginPage />
                </PublicOnly>
              }
            />
            <Route
              path="/forgot-password"
              element={
                <PublicOnly>
                  <ForgotPasswordPage />
                </PublicOnly>
              }
            />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route path="/verify-email" element={<VerifyEmailPage />} />
            <Route path="/auth/callback" element={<AuthCallbackPage />} />
            <Route
              path="/onboarding"
              element={
                <RequireAuth>
                  <OnboardingPage />
                </RequireAuth>
              }
            />
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </Suspense>
      </>
    );
  }

  // Fallback catch if authenticated recovery event fires directly inside StudentLayout
  if (!loading && user && passwordRecoveryPending) {
    return <Navigate to="/reset-password?mode=recovery" replace />;
  }

  const currentUserName = profile?.full_name || user?.user_metadata?.full_name || 'Student';
  const paymentsEnabled = isWebPaymentsEnabled();
  const videoCoursesEnabled = isWebVideoCoursesEnabled();

  // Standard student portal routes inside StudentLayout
  return (
    <>
      <OfflineStatusBar />
      <StudentLayout
        activePath={location.pathname}
        onNavigate={(path) => navigate(path)}
        onToggleTheme={() => setIsDark(!isDark)}
        isDark={isDark}
        userName={currentUserName}
        userEmail={user?.email}
        isLoggedIn={!!user}
        unreadCount={unreadData?.total_unread || 0}
        paymentsEnabled={paymentsEnabled}
        videoCoursesEnabled={videoCoursesEnabled}
        onSignOut={() => signOut()}
      >
        <Suspense fallback={<PageLoader />}>
          <Routes>
        {/* Public & Preview Routes */}
        <Route path="/" element={<HomePage />} />
        <Route path="/explore" element={<ExplorePage />} />
        <Route path="/programs/:slug" element={<ProgramPreviewPage />} />
        <Route
          path="/checkout/:slug"
          element={
            <RequireAuth>
              <CheckoutPage />
            </RequireAuth>
          }
        />
        <Route
          path="/checkout/bundle/:slug"
          element={
            <RequireAuth>
              <CheckoutPage />
            </RequireAuth>
          }
        />
        <Route path="/support" element={<SupportPage />} />
        <Route path="/terms" element={<TermsPage />} />
        <Route path="/privacy" element={<PrivacyPage />} />
        <Route path="/refund-policy" element={<RefundPolicyPage />} />

        {/* Authenticated Routes */}
        <Route
          path="/my-programs"
          element={
            <RequireAuth>
              <MyProgramsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/programs/:slug/learn"
          element={
            <RequireAuth>
              <ProgramLearnPage />
            </RequireAuth>
          }
        />
        <Route
          path="/courses/:slug/watch/:lessonId"
          element={
            videoCoursesEnabled ? (
              <CourseWatchPage />
            ) : (
              <FeaturePausedNotice
                title="Recorded Courses Opening Soon"
                description="Self-paced recorded video courses are opening after our live cohort launch. Join the free live challenge today inside My Programs."
              />
            )
          }
        />
        <Route
          path="/inbox"
          element={
            <RequireAuth>
              <InboxPage />
            </RequireAuth>
          }
        />
        <Route
          path="/orders"
          element={
            paymentsEnabled ? (
              <RequireAuth>
                <OrdersPage />
              </RequireAuth>
            ) : (
              <FeaturePausedNotice
                title="Orders & Payments Opening Soon"
                description="Online paid programs and receipts are paused for our initial free live challenge launch. Join the free challenge or register your waitlist interest on any upcoming cohort."
              />
            )
          }
        />
        <Route
          path="/profile"
          element={
            <RequireAuth>
              <ProfilePage />
            </RequireAuth>
          }
        />

        <Route path="*" element={<NotFoundPage />} />
      </Routes>
        </Suspense>
    </StudentLayout>
    </>
  );
};

export const App: React.FC = () => {
  return (
    <ErrorBoundary>
      <HelmetProvider>
        <QueryClientProvider client={queryClient}>
          <AuthProvider storageKey={WEB_AUTH_STORAGE_KEY} onAuthReset={() => queryClient.clear()}>
            <BrowserRouter>
              <AppContent />
            </BrowserRouter>
          </AuthProvider>
        </QueryClientProvider>
      </HelmetProvider>
    </ErrorBoundary>
  );
};

export default App;
