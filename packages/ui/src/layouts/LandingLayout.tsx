import React, { useState } from 'react';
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
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-amber-500 focus:px-4 focus:py-2 focus:text-xs focus:font-bold focus:text-black focus:shadow-xl"
      >
        Skip to main content
      </a>

      {/* Top Header */}
      <header className="sticky top-0 z-50 w-full border-b border-[var(--color-border,#1A373E)]/80 bg-[var(--color-bg-base,#040C0E)]/95 backdrop-blur-sm">
        <div className="max-w-7xl mx-auto flex h-16 items-center justify-between px-4 sm:px-6 lg:px-8">
          {/* Logo / Brand Name */}
          <a href="/" className="flex items-center gap-3 group">
            <div className="relative h-9 w-9 overflow-hidden rounded-full border border-amber-500/40 bg-black shadow shrink-0">
              <Img
                id="brand/logo"
                alt={`${brandName} emblem`}
                aspectRatio="1/1"
                sizes="44px"
                priority
                className="h-full w-full object-cover scale-125"
              />
            </div>
            <div className="flex flex-col">
              <span className="font-serif text-lg font-bold tracking-tight text-[var(--color-text-title,#F8FAFA)] group-hover:text-amber-500 transition-colors">
                {brandName}
              </span>
              <span className="text-[10px] text-[var(--color-text-muted,#8D9FA4)] -mt-1 hidden sm:block">
                Four Pillars of Personal Growth
              </span>
            </div>
          </a>

          {/* Desktop Nav */}
          <nav aria-label="Primary Navigation" className="hidden md:flex items-center gap-5 text-xs font-medium text-[var(--color-text-muted,#8D9FA4)]">
            <a href="/#pillars" className="hover:text-[var(--color-text-title,white)] transition-colors">The 4 Pillars</a>
            <a href="/#programs" className="hover:text-[var(--color-text-title,white)] transition-colors">Programs</a>
            <a href="/#story" className="hover:text-[var(--color-text-title,white)] transition-colors">Our Story</a>
            <a href="/#how-it-works" className="hover:text-[var(--color-text-title,white)] transition-colors">How It Works</a>
            <a href="/#faq" className="hover:text-[var(--color-text-title,white)] transition-colors">FAQ</a>
            <a href="/#creator" className="hover:text-[var(--color-text-title,white)] transition-colors">About Naman</a>
            <a href="/support" className="hover:text-amber-500 transition-colors">Support</a>
          </nav>

          {/* CTA, Theme Toggle & Login */}
          <div className="hidden sm:flex items-center gap-3">
            {onToggleTheme && (
              <button
                type="button"
                onClick={onToggleTheme}
                aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
                className="rounded-lg p-1.5 text-[var(--color-text-muted,#8D9FA4)] hover:bg-[var(--color-surface-2,#0E2024)] hover:text-[var(--color-text-title,white)] transition-colors"
              >
                {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>
            )}
            <button
              type="button"
              onClick={onLogin}
              className="text-xs font-medium text-[var(--color-text-muted,#8D9FA4)] hover:text-[var(--color-text-title,white)] transition-colors px-2 py-1"
            >
              Login
            </button>
            <Button size="sm" variant="primary" onClick={onJoin}>
              {ctaLabel}
            </Button>
          </div>

          {/* Mobile hamburger */}
          <div className="flex sm:hidden items-center gap-1.5">
            {onToggleTheme && (
              <button
                type="button"
                onClick={onToggleTheme}
                aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
                className="rounded-lg p-2 text-[var(--color-text-muted,#8D9FA4)] hover:bg-[var(--color-surface-2,#0E2024)]"
              >
                {isDark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
              </button>
            )}
            <button
              type="button"
              aria-label="Toggle mobile menu"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="rounded-lg p-2 text-[var(--color-text-muted,#8D9FA4)] hover:bg-[var(--color-surface-2,#0E2024)] hover:text-[var(--color-text-title,white)]"
            >
              {mobileMenuOpen ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
            </button>
          </div>
        </div>

        {/* Mobile dropdown menu */}
        {mobileMenuOpen && (
          <div className="md:hidden border-b border-[var(--color-border,#1A373E)] bg-[var(--color-surface-1,#081619)] px-4 py-4 space-y-3">
            <nav className="flex flex-col space-y-2.5 text-sm font-medium text-[var(--color-text-muted,#8D9FA4)]">
              <a href="/#pillars" onClick={() => setMobileMenuOpen(false)} className="hover:text-[var(--color-text-title,white)]">The 4 Pillars</a>
              <a href="/#programs" onClick={() => setMobileMenuOpen(false)} className="hover:text-[var(--color-text-title,white)]">Programs</a>
              <a href="/#story" onClick={() => setMobileMenuOpen(false)} className="hover:text-[var(--color-text-title,white)]">Our Story</a>
              <a href="/#how-it-works" onClick={() => setMobileMenuOpen(false)} className="hover:text-[var(--color-text-title,white)]">How It Works</a>
              <a href="/#faq" onClick={() => setMobileMenuOpen(false)} className="hover:text-[var(--color-text-title,white)]">FAQ</a>
              <a href="/#creator" onClick={() => setMobileMenuOpen(false)} className="hover:text-[var(--color-text-title,white)]">About Naman</a>
              <a href="/support" onClick={() => setMobileMenuOpen(false)} className="hover:text-amber-500">Crisis Support & Helplines</a>
            </nav>
            <div className="pt-3 border-t border-[var(--color-border,#1A373E)] flex items-center justify-between">
              <button
                type="button"
                onClick={onLogin}
                className="text-xs text-[var(--color-text-muted,#8D9FA4)] hover:text-[var(--color-text-title,white)]"
              >
                Already enrolled? Login
              </button>
              <Button size="sm" variant="primary" onClick={onJoin}>
                {ctaLabel}
              </Button>
            </div>
          </div>
        )}
      </header>

      {/* Main Content */}
      <main id="main-content" className="flex-1">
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
              <p className="font-semibold text-[var(--color-text-title,white)] uppercase tracking-wider text-[11px]">Growth Pillars</p>
              <ul className="space-y-0.5">
                <li><a href="/#pillars" className="inline-flex min-h-[28px] items-center hover:text-[var(--color-text-title,white)]">Emotional Resilience</a></li>
                <li><a href="/#pillars" className="inline-flex min-h-[28px] items-center hover:text-[var(--color-text-title,white)]">Mental Clarity</a></li>
                <li><a href="/#pillars" className="inline-flex min-h-[28px] items-center hover:text-[var(--color-text-title,white)]">Academic Mastery</a></li>
                <li><a href="/#pillars" className="inline-flex min-h-[28px] items-center hover:text-[var(--color-text-title,white)]">Personal Momentum</a></li>
              </ul>
            </div>

            <div className="space-y-2">
              <p className="font-semibold text-[var(--color-text-title,white)] uppercase tracking-wider text-[11px]">Platform & Legal</p>
              <ul className="space-y-0.5">
                <li><a href={getAppUrl('/login')} className="inline-flex min-h-[28px] items-center hover:text-[var(--color-text-title,white)]">Student Portal</a></li>
                <li><a href={getAppUrl('/explore')} className="inline-flex min-h-[28px] items-center hover:text-[var(--color-text-title,white)]">Explore Programs</a></li>
                <li><a href="/refund-policy" className="inline-flex min-h-[28px] items-center hover:text-[var(--color-text-title,white)]">Refund Policy</a></li>
                <li><a href="/terms" className="inline-flex min-h-[28px] items-center hover:text-[var(--color-text-title,white)]">Terms of Service</a></li>
                <li><a href="/privacy" className="inline-flex min-h-[28px] items-center hover:text-[var(--color-text-title,white)]">Privacy Policy</a></li>
                <li><a href="/support" className="inline-flex min-h-[28px] items-center hover:text-[var(--color-text-title,white)]">Crisis Support & Helplines</a></li>
              </ul>
            </div>
          </div>

          {/* Mandatory Claims & Mental Health Guardrails Disclaimer */}
          <div className="rounded-xl border border-[var(--color-border,#1A373E)] bg-[var(--color-bg-base,#040C0E)] p-4 text-[11px] leading-relaxed opacity-90 space-y-1.5">
            <p className="font-semibold text-amber-500">{disclaimerTitle}</p>
            <p>{disclaimerBody}</p>
            <p>
              If you or someone you know is in acute distress, please contact national helplines immediately:{' '}
              <strong>Tele-MANAS (Govt. of India): 14416 or 1800-891-4416</strong> or KIRAN at 1800-599-0019 (verify before launch).
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-center justify-between gap-4 border-t border-[var(--color-border,#1A373E)]/60 pt-6 text-[11px]">
            <p>{copyrightText || `© ${currentYear} ${brandName} by Naman. All rights reserved.`}</p>
            <p className="opacity-75">Protected video streaming built in-house for distraction-free study.</p>
          </div>
        </div>
      </footer>
    </div>
  );
};
