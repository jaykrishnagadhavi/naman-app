import React, { useEffect, useRef, useState } from 'react';
import { Menu, X, Moon, Sun } from 'lucide-react';
import { cn, getAppUrl, getRootDomain } from '@abrainoconscious/shared/landing-public';
import { Button } from '../components/Button';
import { Img } from '../components/Img';

export interface LandingLayoutProps {
  children: React.ReactNode;
  onJoin?: () => void;
  onLogin?: () => void;
  brandName?: string;
  footerTagline?: string;
  disclaimerTitle?: string;
  disclaimerBody?: string;
  copyrightText?: string;
  ctaLabel?: string;
  isDark?: boolean;
  onToggleTheme?: () => void;
  currentYear?: number;
}

type NavSurfaceTone = 'dark' | 'paper' | 'light';

export const LandingLayout: React.FC<LandingLayoutProps> = ({
  children,
  onJoin,
  onLogin,
  brandName = 'ABrainoConscious',
  footerTagline = 'Educational live challenges and structured courses helping you grow emotionally, mentally, academically, and personally. Guided by Naman.',
  disclaimerTitle = 'Important Educational Disclaimer & Crisis Support:',
  disclaimerBody = 'All programs, challenges, videos, and interactions provided on ABrainoConscious are strictly educational and built for self-reflection and habit systems. They are not a substitute for professional mental healthcare, clinical diagnosis, psychiatry, or therapy. We make no guaranteed claims of specific exam ranks, marks, or career incomes.',
  copyrightText,
  ctaLabel = 'JOIN NOW',
  isDark = true,
  onToggleTheme,
  currentYear = 2026
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isScrolled, setIsScrolled] = useState(false);
  const [overPaperBand, setOverPaperBand] = useState(false);
  const headerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    let rafId: number | null = null;

    const evaluateNavSurface = () => {
      rafId = null;
      const scrollY = window.scrollY || window.pageYOffset || 0;
      const nextScrolled = scrollY > 12;
      setIsScrolled((prev) => (prev === nextScrolled ? prev : nextScrolled));

      const headerHeight = headerRef.current?.getBoundingClientRect().height || 64;
      const probeY = Math.min(headerHeight + 4, 72);
      const sections = document.querySelectorAll<HTMLElement>('[data-nav-surface]');
      let touchingPaper = false;
      for (const sec of sections) {
        const rect = sec.getBoundingClientRect();
        if (rect.top <= probeY && rect.bottom > probeY) {
          if (sec.dataset.navSurface === 'paper') {
            touchingPaper = true;
          }
          break;
        }
      }
      setOverPaperBand((prev) => (prev === touchingPaper ? prev : touchingPaper));
    };

    const scheduleCheck = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(evaluateNavSurface);
    };

    evaluateNavSurface();
    const observer =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(scheduleCheck)
        : null;
    observer?.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('scroll', scheduleCheck, { passive: true });
    window.addEventListener('resize', scheduleCheck, { passive: true });

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      observer?.disconnect();
      window.removeEventListener('scroll', scheduleCheck);
      window.removeEventListener('resize', scheduleCheck);
    };
  }, []);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileMenuOpen]);

  const surfaceTone: NavSurfaceTone = !isDark ? 'light' : overPaperBand ? 'paper' : 'dark';
  const isLightHeader = surfaceTone !== 'dark';

  const headerSurfaceStyle: React.CSSProperties =
    surfaceTone === 'light'
      ? {
          backgroundColor: 'rgba(255, 255, 255, 0.96)',
          borderBottomColor: '#CDDADF',
          boxShadow: isScrolled ? '0 8px 24px -6px rgba(12, 26, 29, 0.12)' : 'none',
        }
      : surfaceTone === 'paper'
      ? {
          backgroundColor: 'rgba(247, 244, 235, 0.97)',
          borderBottomColor: '#D8D1C2',
          boxShadow: isScrolled ? '0 8px 24px -6px rgba(20, 34, 37, 0.14)' : 'none',
        }
      : {
          backgroundColor: 'rgba(4, 12, 14, 0.96)',
          borderBottomColor: isScrolled ? '#1A373E' : 'rgba(26, 55, 62, 0.72)',
          boxShadow: isScrolled ? '0 8px 28px -6px rgba(0, 0, 0, 0.65)' : 'none',
        };

  const navLinkClass = cn(
    'rounded-md px-1.5 py-1 transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2',
    isLightHeader
      ? 'text-[#142225] hover:text-[#9A3412] focus-visible:ring-offset-[#F7F4EB]'
      : 'text-[#C2D0D4] hover:text-[#F8FAFA] focus-visible:ring-offset-[#040C0E]'
  );

  const mobileLinkClass = cn(
    'block rounded-lg px-2 py-2 transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
    isLightHeader
      ? 'text-[#142225] hover:bg-[#EFECE1]'
      : 'text-[#E1E8EA] hover:bg-[#0E2024]'
  );

  return (
    <div
      className={cn(
        'min-h-screen bg-[var(--color-bg-base,#040C0E)] text-[var(--color-text-body,#E1E8EA)] selection:bg-amber-500 selection:text-black',
        isDark ? 'dark' : 'light'
      )}
    >
      {/* Skip to content link */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-amber-500 focus:px-4 focus:py-2 focus:text-xs focus:font-bold focus:text-black focus:shadow-xl focus:outline-none focus:ring-2 focus:ring-white"
      >
        Skip to main content
      </a>

      {/* Top Sticky Scroll-Aware Header */}
      <header
        ref={headerRef}
        data-surface-tone={surfaceTone}
        style={headerSurfaceStyle}
        className="sticky top-0 z-50 w-full border-b backdrop-blur-md motion-safe:transition-[background-color,color,border-color,box-shadow] motion-safe:duration-200"
      >
        <div className="max-w-7xl mx-auto flex h-16 items-center justify-between px-4 sm:px-6 lg:px-8">
          {/* Logo / Brand Name */}
          <a
            href="/"
            className={cn(
              'flex items-center gap-3 group rounded-lg px-1 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
              isLightHeader ? 'focus-visible:ring-offset-[#F7F4EB]' : 'focus-visible:ring-offset-[#040C0E]'
            )}
          >
            <div className="relative h-9 w-9 overflow-hidden rounded-full border border-amber-500/50 bg-black shadow shrink-0">
              <Img
                id="brand/logo"
                alt={`${brandName} emblem`}
                aspectRatio="1/1"
                sizes="44px"
                priority
                className="h-full w-full object-cover scale-125"
              />
            </div>
            <div className="flex flex-col min-w-0">
              <span
                className={cn(
                  'font-serif text-base sm:text-lg font-bold tracking-tight transition-colors motion-reduce:transition-none whitespace-nowrap',
                  isLightHeader
                    ? 'text-[#142225] group-hover:text-[#9A3412]'
                    : 'text-[#F8FAFA] group-hover:text-amber-400'
                )}
              >
                {brandName}
              </span>
              <span
                className={cn(
                  'text-[10px] -mt-0.5 hidden xl:block whitespace-nowrap',
                  isLightHeader ? 'text-[#45595E]' : 'text-[#98AAB0]'
                )}
              >
                Four Pillars of Personal Growth
              </span>
            </div>
          </a>

          {/* Desktop Nav */}
          <nav
            aria-label="Primary Navigation"
            className="hidden lg:flex items-center gap-3 xl:gap-4 text-xs font-medium whitespace-nowrap"
          >
            <a href="/#pillars" className={navLinkClass}>The 4 Pillars</a>
            <a href="/#programs" className={navLinkClass}>Programs</a>
            <a href="/#story" className={navLinkClass}>Our Story</a>
            <a href="/#how-it-works" className={navLinkClass}>How It Works</a>
            <a href="/#faq" className={navLinkClass}>FAQ</a>
            <a href="/#creator" className={navLinkClass}>About Naman</a>
            <a
              href="/support"
              className={cn(
                'rounded-md px-1.5 py-1 font-semibold transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
                isLightHeader ? 'text-[#9A3412] hover:text-[#7C2D12]' : 'text-amber-400 hover:text-amber-300'
              )}
            >
              Support
            </a>
          </nav>

          {/* CTA, Theme Toggle & Login */}
          <div className="flex items-center gap-2 sm:gap-3 shrink-0 whitespace-nowrap">
            {onToggleTheme && (
              <button
                type="button"
                onClick={onToggleTheme}
                aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
                className={cn(
                  'min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg p-1.5 transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
                  isLightHeader
                    ? 'text-[#3E5256] hover:bg-[#E5E0D3] hover:text-[#142225]'
                    : 'text-[#C2D0D4] hover:bg-[#0E2024] hover:text-[#F8FAFA]'
                )}
              >
                {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>
            )}
            <button
              type="button"
              onClick={onLogin}
              className={cn(
                'hidden sm:inline-flex min-h-[36px] items-center rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
                isLightHeader
                  ? 'text-[#142225] hover:bg-[#E5E0D3]'
                  : 'text-[#E1E8EA] hover:bg-[#0E2024] hover:text-white'
              )}
            >
              Login
            </button>
            <Button size="sm" variant="primary" onClick={onJoin} className="hidden sm:inline-flex whitespace-nowrap">
              {ctaLabel}
            </Button>
            <button
              type="button"
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileMenuOpen}
              aria-controls="landing-mobile-nav"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              className={cn(
                'lg:hidden min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg p-2 transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
                isLightHeader
                  ? 'text-[#142225] hover:bg-[#E5E0D3]'
                  : 'text-[#E1E8EA] hover:bg-[#0E2024] hover:text-white'
              )}
            >
              {mobileMenuOpen ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
            </button>
          </div>
        </div>

        {/* Mobile & Tablet dropdown menu */}
        {mobileMenuOpen && (
          <div
            id="landing-mobile-nav"
            className={cn(
              'lg:hidden border-b px-4 py-4 space-y-3',
              surfaceTone === 'light'
                ? 'border-[#CDDADF] bg-white text-[#0C1A1D]'
                : surfaceTone === 'paper'
                ? 'border-[#D8D1C2] bg-[#F7F4EB] text-[#142225]'
                : 'border-[#1A373E] bg-[#081619] text-[#F8FAFA]'
            )}
          >
            <nav aria-label="Mobile Navigation" className="flex flex-col space-y-1 text-sm font-medium">
              <a href="/#pillars" onClick={() => setMobileMenuOpen(false)} className={mobileLinkClass}>The 4 Pillars</a>
              <a href="/#programs" onClick={() => setMobileMenuOpen(false)} className={mobileLinkClass}>Programs</a>
              <a href="/#story" onClick={() => setMobileMenuOpen(false)} className={mobileLinkClass}>Our Story</a>
              <a href="/#how-it-works" onClick={() => setMobileMenuOpen(false)} className={mobileLinkClass}>How It Works</a>
              <a href="/#faq" onClick={() => setMobileMenuOpen(false)} className={mobileLinkClass}>FAQ</a>
              <a href="/#creator" onClick={() => setMobileMenuOpen(false)} className={mobileLinkClass}>About Naman</a>
              <a
                href="/support"
                onClick={() => setMobileMenuOpen(false)}
                className={cn(
                  'block rounded-lg px-2 py-2 font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
                  isLightHeader ? 'text-[#9A3412] hover:bg-[#EFECE1]' : 'text-amber-400 hover:bg-[#0E2024]'
                )}
              >
                Crisis Support & Helplines
              </a>
            </nav>
            <div
              className={cn(
                'pt-3 border-t flex items-center justify-between gap-3',
                isLightHeader ? 'border-[#D8D1C2]' : 'border-[#1A373E]'
              )}
            >
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onLogin?.();
                }}
                className={cn(
                  'min-h-[36px] px-2 rounded-lg text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
                  isLightHeader ? 'text-[#142225] hover:bg-[#E5E0D3]' : 'text-[#E1E8EA] hover:bg-[#0E2024]'
                )}
              >
                Already enrolled? Login
              </button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onJoin?.();
                }}
              >
                {ctaLabel}
              </Button>
            </div>
          </div>
        )}
      </header>

      {/* Main Content */}
      <main id="main-content" tabIndex={-1} className="flex-1 focus:outline-none">
        {children}
      </main>

      {/* Footer */}
      <footer className="border-t border-[var(--color-border,#1A373E)] bg-[var(--color-surface-1,#081619)] pt-12 pb-24 sm:pb-12 text-[var(--color-text-muted,#8D9FA4)] text-xs">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
            <div className="space-y-3 md:col-span-2">
              <div className="flex items-center gap-2">
                <span className="font-serif text-lg font-bold text-[var(--color-text-title,white)]">{brandName}</span>
              </div>
              <p className="text-xs max-w-sm text-[var(--color-text-muted,#8D9FA4)] leading-relaxed">
                {footerTagline}
              </p>
              <div className="text-[11px] opacity-80">
                {getRootDomain()} • Educational self-growth across 4 pillars
              </div>
            </div>

            <div className="space-y-2">
              <h2 className="font-semibold text-[var(--color-text-title,white)] uppercase tracking-wider text-[11px]">Growth Pillars</h2>
              <ul className="space-y-0.5">
                <li><a href="/#pillars" className="inline-flex min-h-[28px] items-center rounded hover:text-[var(--color-text-title,white)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500">Emotional Resilience</a></li>
                <li><a href="/#pillars" className="inline-flex min-h-[28px] items-center rounded hover:text-[var(--color-text-title,white)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500">Mental Clarity</a></li>
                <li><a href="/#pillars" className="inline-flex min-h-[28px] items-center rounded hover:text-[var(--color-text-title,white)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500">Academic Mastery</a></li>
                <li><a href="/#pillars" className="inline-flex min-h-[28px] items-center rounded hover:text-[var(--color-text-title,white)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500">Personal Momentum</a></li>
              </ul>
            </div>

            <div className="space-y-2">
              <h2 className="font-semibold text-[var(--color-text-title,white)] uppercase tracking-wider text-[11px]">Platform & Legal</h2>
              <ul className="space-y-0.5">
                <li><a href={getAppUrl('/login')} className="inline-flex min-h-[28px] items-center rounded hover:text-[var(--color-text-title,white)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500">Student Portal</a></li>
                <li><a href={getAppUrl('/explore')} className="inline-flex min-h-[28px] items-center rounded hover:text-[var(--color-text-title,white)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500">Explore Programs</a></li>
                <li><a href="/refund-policy" className="inline-flex min-h-[28px] items-center rounded hover:text-[var(--color-text-title,white)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500">Refund Policy</a></li>
                <li><a href="/terms" className="inline-flex min-h-[28px] items-center rounded hover:text-[var(--color-text-title,white)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500">Terms of Service</a></li>
                <li><a href="/privacy" className="inline-flex min-h-[28px] items-center rounded hover:text-[var(--color-text-title,white)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500">Privacy Policy</a></li>
                <li><a href="/support" className="inline-flex min-h-[28px] items-center rounded hover:text-[var(--color-text-title,white)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500">Crisis Support & Helplines</a></li>
              </ul>
            </div>
          </div>

          {/* Mandatory Claims & Mental Health Guardrails Disclaimer */}
          <div className="rounded-xl border border-[var(--color-border,#1A373E)] bg-[var(--color-bg-base,#040C0E)] p-4 text-[11px] leading-relaxed opacity-90 space-y-1.5">
            <p className="font-semibold text-amber-500">{disclaimerTitle}</p>
            <p>{disclaimerBody}</p>
            <p>
              If you or someone you know is in acute distress, please contact national helplines immediately:{' '}
              <strong>Tele-MANAS (Govt. of India): 14416 or 1800-891-4416</strong> or KIRAN at 1800-599-0019.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-center justify-between gap-4 border-t border-[var(--color-border,#1A373E)]/60 pt-6 text-[11px]">
            <p>{copyrightText || `© ${currentYear} ${brandName} by Naman. All rights reserved.`}</p>
            <p className="opacity-75">Protected learning workspace designed for distraction-free focus.</p>
          </div>
        </div>
      </footer>
    </div>
  );
};
