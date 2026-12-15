import React, { Component, ErrorInfo, ReactNode, Suspense, lazy, useState, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useNavigate, useLocation, Link } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  AdminLayout,
  AuthProvider,
  useAuth,
  RequireRole,
  PublicOnly,
  useAdminIdleTimeout,
  AdminIdleWarningModal,
  MissingLinkBanner,
} from '@abrainoconscious/ui';
import {
  ADMIN_AUTH_STORAGE_KEY,
  isEligibleLiveControlProgram,
  parseAuthCallbackParams,
  isRecoveryOrInviteAuthType,
} from '@abrainoconscious/shared';
import { isAdminPaymentsEnabled, isAdminVideoCoursesEnabled } from './lib/env';

const DesignSystemPage = lazy(() =>
  import('@abrainoconscious/ui/design-system').then((m) => ({ default: m.DesignSystemPage }))
);
const AdminOverviewPage = lazy(() => import('./pages/AdminOverviewPage').then((m) => ({ default: m.AdminOverviewPage })));
const AdminProgramsPage = lazy(() => import('./pages/AdminProgramsPage').then((m) => ({ default: m.AdminProgramsPage })));
const AdminProgramEditorPage = lazy(() => import('./pages/AdminProgramEditorPage').then((m) => ({ default: m.AdminProgramEditorPage })));
const AdminSessionsPage = lazy(() => import('./pages/AdminSessionsPage').then((m) => ({ default: m.AdminSessionsPage })));
const AdminAnnouncementsPage = lazy(() => import('./pages/AdminAnnouncementsPage').then((m) => ({ default: m.AdminAnnouncementsPage })));
const AdminStudentsPage = lazy(() => import('./pages/AdminStudentsPage').then((m) => ({ default: m.AdminStudentsPage })));
const AdminCouponsPage = lazy(() => import('./pages/AdminCouponsPage').then((m) => ({ default: m.AdminCouponsPage })));
const AdminPaymentsPage = lazy(() => import('./pages/AdminPaymentsPage').then((m) => ({ default: m.AdminPaymentsPage })));
const AdminReviewsPage = lazy(() => import('./pages/AdminReviewsPage').then((m) => ({ default: m.AdminReviewsPage })));
const AdminAttendancePage = lazy(() => import('./pages/AdminAttendancePage').then((m) => ({ default: m.AdminAttendancePage })));
const AdminTeamPage = lazy(() => import('./pages/AdminTeamPage').then((m) => ({ default: m.AdminTeamPage })));
const AdminSettingsPage = lazy(() => import('./pages/AdminSettingsPage').then((m) => ({ default: m.AdminSettingsPage })));
const AdminAuditLogPage = lazy(() => import('./pages/AdminAuditLogPage').then((m) => ({ default: m.AdminAuditLogPage })));
const AdminCoursesPage = lazy(() => import('./pages/AdminCoursesPage').then((m) => ({ default: m.AdminCoursesPage })));
const AdminCourseBuilderPage = lazy(() => import('./pages/AdminCourseBuilderPage').then((m) => ({ default: m.AdminCourseBuilderPage })));
const AdminBundlesPage = lazy(() => import('./pages/AdminBundlesPage').then((m) => ({ default: m.AdminBundlesPage })));
const AdminLandingEditorPage = lazy(() => import('./pages/AdminLandingEditorPage').then((m) => ({ default: m.AdminLandingEditorPage })));
const AdminLoginPage = lazy(() => import('./pages/auth/AdminLoginPage').then((m) => ({ default: m.AdminLoginPage })));
const AdminForgotPasswordPage = lazy(() => import('./pages/auth/AdminForgotPasswordPage').then((m) => ({ default: m.AdminForgotPasswordPage })));
const AdminResetPasswordPage = lazy(() => import('./pages/auth/AdminResetPasswordPage').then((m) => ({ default: m.AdminResetPasswordPage })));
const AdminAuthCallbackPage = lazy(() => import('./pages/auth/AdminAuthCallbackPage').then((m) => ({ default: m.AdminAuthCallbackPage })));

import { AlertTriangle, Copy, Check, RefreshCw, LogIn, WifiOff } from 'lucide-react';

const queryClient = new QueryClient();

const AdminFeaturePausedPanel: React.FC<{ title: string; description: string }> = ({
  title,
  description,
}) => (
  <div className="mx-auto max-w-xl my-12 rounded-2xl border border-[#1A373E] bg-[#081619] p-6 text-center space-y-3">
    <h2 className="font-serif text-xl font-bold text-white">{title}</h2>
    <p className="text-xs text-[#8D9FA4] leading-relaxed">{description}</p>
    <div className="pt-2">
      <Link
        to="/programs"
        className="inline-flex items-center justify-center rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-black hover:bg-amber-400 transition-colors"
      >
        Manage Live Programs
      </Link>
    </div>
  </div>
);

// Top-Level Error Boundary with Detailed Developer Error View & Copy Details
interface ErrorBoundaryProps {
  children: ReactNode;
}
interface ErrorBoundaryState {
  hasError: boolean;
  error?: Error | null;
  errorInfo?: ErrorInfo | null;
  copied?: boolean;
}
class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = { hasError: false, error: null, errorInfo: null, copied: false };
  public static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { hasError: true, error };
  }
  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Admin App fatal error:', error, errorInfo);
    this.setState({ errorInfo });
  }

  private handleCopy = () => {
    const isDev = import.meta.env.DEV;
    const payload = JSON.stringify(
      isDev
        ? {
            message: this.state.error?.message,
            name: this.state.error?.name,
            stack: this.state.error?.stack,
            componentStack: this.state.errorInfo?.componentStack,
            url: window.location.href,
            time: new Date().toISOString(),
          }
        : {
            reference: 'ADMIN_UI_ERROR',
            path: window.location.pathname,
            time: new Date().toISOString(),
          },
      null,
      2
    );
    navigator.clipboard?.writeText(payload);
    this.setState({ copied: true });
    setTimeout(() => this.setState({ copied: false }), 2000);
  };

  public render() {
    if (this.state.hasError) {
      const isDev = import.meta.env.DEV;
      return (
        <div className="flex min-h-screen flex-col items-center justify-center bg-[#040C0E] p-6 text-white">
          <div className="max-w-2xl w-full rounded-2xl border border-rose-500/30 bg-[#081619] p-8 shadow-2xl space-y-4">
            <div className="flex items-center gap-3 text-rose-400">
              <AlertTriangle className="h-8 w-8" />
              <div>
                <h1 className="font-serif text-2xl font-bold text-white">Admin Application Error</h1>
                <p className="text-xs text-[#98AAB0]">
                  An unexpected error halted the dashboard renderer. Please reload or return to login.
                </p>
              </div>
            </div>

            {isDev ? (
              <div className="rounded-xl border border-rose-900/40 bg-black/50 p-4 text-xs font-mono text-rose-300 space-y-2 overflow-x-auto">
                <div className="font-semibold text-rose-200">
                  {this.state.error?.message || 'Unknown runtime error'}
                </div>
                {this.state.error?.stack && (
                  <pre className="max-h-48 overflow-y-auto text-[11px] text-rose-400/80 whitespace-pre-wrap">
                    {this.state.error.stack}
                  </pre>
                )}
                {this.state.errorInfo?.componentStack && (
                  <details className="pt-2 text-rose-400/70 border-t border-rose-950/60">
                    <summary className="cursor-pointer hover:underline text-[11px]">Component Stack</summary>
                    <pre className="mt-1 max-h-36 overflow-y-auto text-[10px] text-rose-300 whitespace-pre-wrap">
                      {this.state.errorInfo.componentStack}
                    </pre>
                  </details>
                )}
              </div>
            ) : null}

            <div className="pt-2 flex items-center gap-3 flex-wrap">
              <button
                type="button"
                className="inline-flex items-center gap-2 rounded-xl bg-amber-500 px-4 py-2.5 text-xs font-bold text-black hover:bg-amber-400 transition-colors"
                onClick={() => window.location.reload()}
              >
                <RefreshCw className="h-4 w-4" />
                <span>Reload Dashboard</span>
              </button>

              <button
                type="button"
                className="inline-flex items-center gap-2 rounded-xl border border-[#1A373E] bg-[#0E2024] px-4 py-2.5 text-xs font-medium text-[#E1E8EA] hover:text-white transition-colors"
                onClick={this.handleCopy}
              >
                {this.state.copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
                <span>{this.state.copied ? 'Copied Details' : 'Copy Error Details'}</span>
              </button>

              <button
                type="button"
                className="inline-flex items-center gap-2 rounded-xl border border-[#1A373E] bg-transparent px-4 py-2.5 text-xs font-medium text-[#8D9FA4] hover:text-white transition-colors ml-auto"
                onClick={() => {
                  window.location.href = '/login';
                }}
              >
                <LogIn className="h-4 w-4" />
                <span>Return to Login</span>
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// In-Page Error Boundary: renders inline inside AdminLayout so navigation remains interactive
export interface PageErrorBoundaryProps {
  children: ReactNode;
  pageName?: string;
}
interface PageErrorBoundaryState {
  hasError: boolean;
  error?: Error | null;
  errorInfo?: ErrorInfo | null;
}
export class PageErrorBoundary extends Component<PageErrorBoundaryProps, PageErrorBoundaryState> {
  public state: PageErrorBoundaryState = { hasError: false, error: null, errorInfo: null };
  public static getDerivedStateFromError(error: Error): Partial<PageErrorBoundaryState> {
    return { hasError: true, error };
  }
  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error(`Page error [${this.props.pageName || 'page'}]:`, error, errorInfo);
    this.setState({ errorInfo });
  }
  public render() {
    if (this.state.hasError) {
      const isDev = import.meta.env.DEV;
      return (
        <div className="rounded-2xl border border-rose-500/30 bg-rose-950/20 p-6 text-rose-200">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-6 w-6 text-rose-400 shrink-0 mt-0.5" />
            <div className="flex-1 min-w-0">
              <h2 className="font-serif text-lg font-bold text-white mb-1">
                Unable to load {this.props.pageName || 'this view'}
              </h2>
              <p className="text-xs text-rose-200/90 mb-3">
                {isDev && this.state.error?.message
                  ? this.state.error.message
                  : 'An unexpected error occurred while rendering this view. Please retry.'}
              </p>
              <div className="flex items-center gap-3 flex-wrap">
                <button
                  type="button"
                  onClick={() => this.setState({ hasError: false, error: null, errorInfo: null })}
                  className="rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-bold text-black hover:bg-amber-400 transition-colors"
                >
                  Retry Page
                </button>
                {isDev && (this.state.error?.stack || this.state.errorInfo?.componentStack) && (
                  <details className="text-xs text-rose-300">
                    <summary className="cursor-pointer hover:underline">Show technical details</summary>
                    <pre className="mt-2 p-3 rounded-lg bg-black/60 border border-rose-900/50 font-mono text-[11px] overflow-auto max-h-48 text-rose-300">
                      {this.state.error?.stack}
                      {this.state.errorInfo?.componentStack}
                    </pre>
                  </details>
                )}
              </div>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const AdminPageLoader: React.FC = () => (
  <div className="flex min-h-[40vh] items-center justify-center bg-[#040C0E] text-xs text-[#98AAB0]">
    Loading view...
  </div>
);

const AdminOfflineBanner: React.FC = () => {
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
      <span>You appear to be offline. Studio updates require an active network connection.</span>
    </div>
  );
};

const NotFoundPage = () => (
  <div className="flex min-h-[60vh] flex-col items-center justify-center text-center text-white space-y-3">
    <span className="font-serif text-6xl font-bold text-amber-500">404</span>
    <h1 className="text-xl font-bold">Admin Route Not Found</h1>
    <Link to="/" className="text-xs text-amber-400 underline">
      Return to Overview
    </Link>
  </div>
);

const AdminAppContent: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [isDark, setIsDark] = useState(true);
  const { user, profile, profileLoading, passwordRecoveryPending, signOut, supabase } = useAuth();

  useEffect(() => {
    if (isDark) {
      document.documentElement.classList.add('dark');
      document.documentElement.classList.remove('light');
    } else {
      document.documentElement.classList.add('light');
      document.documentElement.classList.remove('dark');
    }
  }, [isDark]);

  // Missing Link Warning Checker (Starts within 2 hours, no link) - Unconditional hooks
  const [upcomingWarningSession, setUpcomingWarningSession] = useState<{
    id: string;
    title: string;
    scheduled_at: string;
    program_title?: string;
    day_number?: number;
  } | null>(null);

  // Admin Session Idle Timeout: initialize ONLY after role authorization succeeds
  const isAuthRoute = ['/login', '/forgot-password', '/reset-password', '/auth/callback'].some((p) =>
    location.pathname.startsWith(p)
  );
  const isAuthorizedAdmin = Boolean(
    user &&
      profile &&
      !profileLoading &&
      ['admin', 'staff'].includes(profile.role) &&
      !profile.is_blocked
  );

  const { showWarning, secondsRemaining, staySignedIn } = useAdminIdleTimeout({
    enabled: !isAuthRoute && isAuthorizedAdmin,
    totalTimeoutMs: 30 * 60 * 1000,
    warningThresholdMs: 28 * 60 * 1000,
  });

  useEffect(() => {
    async function checkMissingLinks() {
      if (!isAuthorizedAdmin || isAuthRoute) return;
      try {
        const now = new Date();
        const twoHoursLater = new Date(now.getTime() + 2 * 60 * 60 * 1000);

        const { data: upcoming } = await supabase
          .from('program_sessions')
          .select(`
            id,
            day_number,
            title,
            scheduled_at,
            status,
            programs!inner (
              id,
              title,
              type,
              status,
              deleted_at
            )
          `)
          .eq('status', 'scheduled')
          .is('programs.deleted_at', null)
          .eq('programs.type', 'challenge')
          .in('programs.status', ['published', 'live'])
          .gte('scheduled_at', now.toISOString())
          .lte('scheduled_at', twoHoursLater.toISOString())
          .order('scheduled_at', { ascending: true });

        const eligibleUpcoming = (upcoming || []).filter((s) => {
          const prog = Array.isArray(s.programs) ? s.programs[0] : s.programs;
          return isEligibleLiveControlProgram(prog);
        });

        if (eligibleUpcoming.length === 0) {
          setUpcomingWarningSession(null);
          return;
        }

        const sessionIds = eligibleUpcoming.map((s) => s.id);
        const { data: links } = await supabase
          .from('session_links')
          .select('session_id, live_url, link_published_at')
          .in('session_id', sessionIds);

        const linksMap = new Map((links || []).map((l) => [l.session_id, l]));

        const missing = eligibleUpcoming.find((s) => {
          const l = linksMap.get(s.id);
          return !l || !l.live_url || !l.link_published_at;
        });

        if (missing) {
          const prog = Array.isArray(missing.programs) ? missing.programs[0] : missing.programs;
          setUpcomingWarningSession({
            id: missing.id,
            title: missing.title,
            scheduled_at: missing.scheduled_at,
            program_title: prog?.title,
            day_number: missing.day_number,
          });
        } else {
          setUpcomingWarningSession(null);
        }
      } catch (err) {
        console.error('Error checking missing session links:', err);
      }
    }

    if (!isAuthRoute && isAuthorizedAdmin) {
      checkMissingLinks();
      const interval = setInterval(checkMissingLinks, 60000);
      return () => clearInterval(interval);
    }
  }, [isAuthorizedAdmin, isAuthRoute, supabase]);

  // Route Supabase recovery, invite, or OAuth params arriving at Site URL root
  const parsedAdminRootAuth = parseAuthCallbackParams(location.search, location.hash);
  if (
    !location.pathname.startsWith('/auth/callback') &&
    !location.pathname.startsWith('/reset-password')
  ) {
    if (parsedAdminRootAuth.hasAuthParams || (parsedAdminRootAuth.error && parsedAdminRootAuth.type)) {
      const targetBase = isRecoveryOrInviteAuthType(parsedAdminRootAuth.type)
        ? '/reset-password'
        : '/auth/callback';
      return <Navigate to={`${targetBase}${location.search}${location.hash}`} replace />;
    }
    if (user && profile && ['admin', 'staff'].includes(profile.role) && !profile.is_blocked) {
      if (passwordRecoveryPending) {
        return <Navigate to="/reset-password?mode=recovery" replace />;
      }
      if ((profile as { must_change_password?: boolean }).must_change_password) {
        return <Navigate to="/reset-password?required=1" replace />;
      }
    }
  }

  if (location.pathname === '/design-system') {
    return (
      <Suspense fallback={<AdminPageLoader />}>
        <DesignSystemPage />
      </Suspense>
    );
  }

  // Standalone Auth Routes (Render outside AdminLayout)
  if (isAuthRoute) {
    return (
      <>
        <AdminOfflineBanner />
        <Suspense fallback={<AdminPageLoader />}>
          <Routes>
            <Route
              path="/login"
              element={
                <PublicOnly checkOnboarding={false}>
                  <AdminLoginPage />
                </PublicOnly>
              }
            />
            <Route
              path="/forgot-password"
              element={
                <PublicOnly checkOnboarding={false}>
                  <AdminForgotPasswordPage />
                </PublicOnly>
              }
            />
            <Route path="/reset-password" element={<AdminResetPasswordPage />} />
            <Route path="/auth/callback" element={<AdminAuthCallbackPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </Suspense>
      </>
    );
  }

  const currentUserName = profile?.full_name || user?.email || 'Naman (Super Admin)';
  const currentUserRole = profile?.role || 'admin';

  const handleSignOut = async () => {
    await signOut();
    navigate('/login', { replace: true });
  };

  const environmentName: 'local' | 'staging' | 'production' =
    import.meta.env.MODE === 'production'
      ? 'production'
      : import.meta.env.MODE === 'staging'
      ? 'staging'
      : 'local';
  const isTestMode = environmentName !== 'production';
  const paymentsEnabled = isAdminPaymentsEnabled();
  const videoCoursesEnabled = isAdminVideoCoursesEnabled();

  return (
    <>
      <AdminOfflineBanner />
      <RequireRole allowedRoles={['admin', 'staff']} enforceMfa fallbackPath="/login">
        <AdminLayout
          activePath={location.pathname}
          onNavigate={(path) => navigate(path)}
          onToggleTheme={() => setIsDark(!isDark)}
          isDark={isDark}
          userName={currentUserName}
          userRole={currentUserRole}
          environmentName={environmentName}
          isTestMode={isTestMode}
          paymentsEnabled={paymentsEnabled}
          videoCoursesEnabled={videoCoursesEnabled}
          onSignOut={handleSignOut}
        >
          {/* Global Missing Live Link Warning Banner (Step 5 per SPEC Part B item 7) */}
          {upcomingWarningSession && (
            <div className="mb-6">
              <MissingLinkBanner
                sessionTitle={upcomingWarningSession.title}
                scheduledAt={upcomingWarningSession.scheduled_at}
                programTitle={upcomingWarningSession.program_title}
                dayNumber={upcomingWarningSession.day_number}
                onAddLink={() => navigate('/sessions')}
              />
            </div>
          )}

          <Suspense fallback={<AdminPageLoader />}>
          <Routes>
            {/* Step 4 Live Routes */}
            <Route
              path="/"
              element={
                <PageErrorBoundary pageName="Overview Dashboard">
                  <AdminOverviewPage />
                </PageErrorBoundary>
              }
            />
            <Route
              path="/programs"
              element={
                <PageErrorBoundary pageName="Programs Manager">
                  <AdminProgramsPage />
                </PageErrorBoundary>
              }
            />
            <Route
              path="/programs/new"
              element={
                <PageErrorBoundary pageName="Program Editor">
                  <AdminProgramEditorPage />
                </PageErrorBoundary>
              }
            />
            <Route
              path="/programs/:id"
              element={
                <PageErrorBoundary pageName="Program Editor">
                  <AdminProgramEditorPage />
                </PageErrorBoundary>
              }
            />
            <Route
              path="/audit-log"
              element={
                <PageErrorBoundary pageName="Audit Log">
                  <AdminAuditLogPage />
                </PageErrorBoundary>
              }
            />

            {/* Step 5 Live Routes */}
            <Route
              path="/sessions"
              element={
                <PageErrorBoundary pageName="Live Sessions Controller">
                  <AdminSessionsPage />
                </PageErrorBoundary>
              }
            />
            <Route
              path="/announcements"
              element={
                <PageErrorBoundary pageName="Announcements & Broadcasts">
                  <AdminAnnouncementsPage />
                </PageErrorBoundary>
              }
            />

            {/* Step 10 Course Builder & Video Streaming (gated via VITE_VIDEO_COURSES_ENABLED) */}
            <Route
              path="/courses"
              element={
                videoCoursesEnabled ? (
                  <PageErrorBoundary pageName="Courses Manager">
                    <AdminCoursesPage />
                  </PageErrorBoundary>
                ) : (
                  <AdminFeaturePausedPanel
                    title="Recorded Video Courses Paused"
                    description="Self-hosted recorded video courses are disabled for the free live challenge launch (VITE_VIDEO_COURSES_ENABLED=false)."
                  />
                )
              }
            />
            <Route
              path="/courses/:id/content"
              element={
                videoCoursesEnabled ? (
                  <PageErrorBoundary pageName="Course Curriculum Builder">
                    <AdminCourseBuilderPage />
                  </PageErrorBoundary>
                ) : (
                  <AdminFeaturePausedPanel
                    title="Course Curriculum Builder Paused"
                    description="Recorded video modules remain safely stored and disabled until VITE_VIDEO_COURSES_ENABLED=true."
                  />
                )
              }
            />
            <Route
              path="/bundles"
              element={
                videoCoursesEnabled ? (
                  <PageErrorBoundary pageName="Bundles Manager">
                    <AdminBundlesPage />
                  </PageErrorBoundary>
                ) : (
                  <AdminFeaturePausedPanel
                    title="Course Bundles Paused"
                    description="Course bundles are hidden during the free challenge launch window (VITE_VIDEO_COURSES_ENABLED=false)."
                  />
                )
              }
            />
            <Route
              path="/students"
              element={
                <PageErrorBoundary pageName="Students Directory">
                  <AdminStudentsPage />
                </PageErrorBoundary>
              }
            />
            <Route
              path="/attendance"
              element={
                <PageErrorBoundary pageName="Attendance & Engagement">
                  <AdminAttendancePage />
                </PageErrorBoundary>
              }
            />
            <Route
              path="/payments"
              element={
                paymentsEnabled ? (
                  <PageErrorBoundary pageName="Orders & Payments">
                    <AdminPaymentsPage />
                  </PageErrorBoundary>
                ) : (
                  <AdminFeaturePausedPanel
                    title="Orders & Payments Paused"
                    description="Online payment collection is paused until checkout is enabled (VITE_PAYMENTS_ENABLED=false). Student payment-interest leads remain visible on Overview."
                  />
                )
              }
            />
            <Route
              path="/coupons"
              element={
                paymentsEnabled ? (
                  <PageErrorBoundary pageName="Discount Coupons">
                    <AdminCouponsPage />
                  </PageErrorBoundary>
                ) : (
                  <AdminFeaturePausedPanel
                    title="Discount Coupons Paused"
                    description="Coupon management is paused while online payments are off (VITE_PAYMENTS_ENABLED=false)."
                  />
                )
              }
            />
            <Route
              path="/landing-editor"
              element={
                <PageErrorBoundary pageName="Landing Page Editor">
                  <AdminLandingEditorPage />
                </PageErrorBoundary>
              }
            />
            <Route
              path="/reviews"
              element={
                <PageErrorBoundary pageName="Reviews Moderation">
                  <AdminReviewsPage />
                </PageErrorBoundary>
              }
            />
            <Route
              path="/team"
              element={
                <PageErrorBoundary pageName="Team Management">
                  <AdminTeamPage />
                </PageErrorBoundary>
              }
            />
            <Route
              path="/settings"
              element={
                <PageErrorBoundary pageName="Platform Settings">
                  <AdminSettingsPage />
                </PageErrorBoundary>
              }
            />

            <Route path="*" element={<NotFoundPage />} />
          </Routes>
          </Suspense>
        </AdminLayout>
      </RequireRole>

      {/* 30-Minute Idle Warning Modal */}
      <AdminIdleWarningModal
        show={showWarning}
        secondsRemaining={secondsRemaining}
        onStaySignedIn={staySignedIn}
      />
    </>
  );
};

export const App: React.FC = () => {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AuthProvider storageKey={ADMIN_AUTH_STORAGE_KEY} onAuthReset={() => queryClient.clear()}>
          <BrowserRouter>
            <AdminAppContent />
          </BrowserRouter>
        </AuthProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
};

export default App;
