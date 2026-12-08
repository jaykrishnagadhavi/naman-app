import React, { useState } from 'react';
import { Check, ShieldCheck, Play, ArrowRight, ChevronDown } from 'lucide-react';
import { cn, formatPaise } from '@abrainoconscious/shared/landing-public';
import { Button } from './Button';

// Pricing Card
export interface PricingCardProps {
  title: string;
  badge?: string;
  ribbon?: string;
  description: string;
  pricePaise: number;
  compareAtPricePaise?: number;
  features: string[];
  isFeatured?: boolean;
  ctaText?: string;
  guaranteeText?: string | null;
  pricingSubtitle?: string;
  onJoin?: () => void;
  className?: string;
}

export const PricingCard: React.FC<PricingCardProps> = ({
  title,
  badge,
  ribbon,
  description,
  pricePaise,
  compareAtPricePaise,
  features,
  isFeatured = false,
  ctaText = 'Join Program Now',
  guaranteeText = null,
  pricingSubtitle,
  onJoin,
  className
}) => {
  const isFree = pricePaise === 0;
  const labelPill = ribbon || badge;

  return (
    <div
      className={cn(
        'relative flex flex-col justify-between rounded-3xl border p-8 transition-all duration-300 text-[var(--color-text-body,white)] shadow-xl',
        isFeatured
          ? 'border-amber-500 bg-gradient-to-b from-[#152B30] to-[#081619] text-white shadow-glow md:scale-[1.02]'
          : 'border-[var(--color-border,#1A373E)] bg-[var(--color-surface-2,#0E2024)] hover:border-[#F5871F]/50',
        className
      )}
    >
      {labelPill && (
        <div className="absolute -top-3.5 left-8 rounded-full bg-gradient-to-r from-amber-500 to-amber-600 px-3.5 py-1 text-xs font-bold text-black shadow-md uppercase tracking-wide">
          {labelPill}
        </div>
      )}

      <div className="space-y-6">
        <div className="space-y-2">
          <h3 className={cn('font-serif text-2xl font-bold', isFeatured ? 'text-[#F8FAFA]' : 'text-[var(--color-text-title,#F8FAFA)]')}>
            {title}
          </h3>
          <p className={cn('text-xs leading-relaxed', isFeatured ? 'text-[#A9BCC1]' : 'text-[var(--color-text-muted,#8D9FA4)]')}>
            {description}
          </p>
        </div>

        <div className={cn('flex items-baseline gap-2 pt-2 border-t', isFeatured ? 'border-[#1A373E]' : 'border-[var(--color-border,#1A373E)]')}>
          <span className={cn('font-serif text-4xl font-bold', isFeatured ? 'text-white' : 'text-[var(--color-text-title,white)]')}>
            {isFree ? 'Free' : formatPaise(pricePaise)}
          </span>
          {!isFree && compareAtPricePaise && compareAtPricePaise > pricePaise && (
            <span className="text-sm text-[#8D9FA4] line-through">
              {formatPaise(compareAtPricePaise)}
            </span>
          )}
          <span className="text-xs text-amber-500 font-semibold ml-1">
            {pricingSubtitle ?? (isFree ? 'Open free access' : 'Payments opening soon')}
          </span>
        </div>

        {features.length > 0 && (
          <div className="space-y-3 pt-2">
            <span className={cn('text-[11px] font-semibold uppercase tracking-wider block', isFeatured ? 'text-white' : 'text-[var(--color-text-title,white)]')}>
              What's Included:
            </span>
            {features.map((feat, i) => (
              <div key={i} className={cn('flex items-start gap-2.5 text-xs', isFeatured ? 'text-[#E1E8EA]' : 'text-[var(--color-text-body,#E1E8EA)]')}>
                <Check className="h-4 w-4 text-amber-500 shrink-0 mt-0.5" />
                <span>{feat}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="pt-8 space-y-3">
        <Button
          variant={isFeatured ? 'cta' : 'primary'}
          size="lg"
          onClick={onJoin}
          className="w-full text-sm"
        >
          {ctaText} <ArrowRight className="h-4 w-4 ml-1.5" />
        </Button>
        {guaranteeText && (
          <div className="flex items-center justify-center gap-1.5 text-[11px] text-[#8D9FA4]">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
            <span>{guaranteeText}</span>
          </div>
        )}
      </div>
    </div>
  );
};

// FAQ Accordion
export interface FaqItem {
  question: string;
  answer: string;
}

export const FaqAccordion: React.FC<{ items: FaqItem[]; className?: string }> = ({
  items,
  className
}) => {
  const [openIdx, setOpenIdx] = useState<number | null>(null);

  return (
    <div className={cn('w-full space-y-3', className)}>
      {items.map((item, idx) => {
        const isOpen = openIdx === idx;
        const panelId = `faq-panel-${idx}`;
        return (
          <div
            key={idx}
            data-state={isOpen ? 'open' : 'closed'}
            className={cn(
              'rounded-xl border bg-[#081619] px-5 py-1 text-white shadow-ambient transition-colors',
              isOpen ? 'border-amber-500/40' : 'border-[#1A373E]'
            )}
          >
            <button
              type="button"
              aria-expanded={isOpen}
              aria-controls={panelId}
              onClick={() => setOpenIdx(isOpen ? null : idx)}
              className="flex w-full items-center justify-between gap-4 py-4 font-serif text-sm sm:text-base font-semibold text-[#F8FAFA] hover:text-amber-400 text-left transition-colors"
            >
              <span>{item.question}</span>
              <ChevronDown
                className={cn(
                  'h-4 w-4 shrink-0 text-amber-500 transition-transform duration-200',
                  isOpen && 'rotate-180'
                )}
              />
            </button>
            {isOpen && (
              <div
                id={panelId}
                role="region"
                className="text-xs text-[#8D9FA4] leading-relaxed pb-4 pt-1 border-t border-[#1A373E]/50"
              >
                {item.answer}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

// YouTube Privacy-Enhanced Video Card
export interface YouTubeVideoCardProps {
  videoId: string;
  title: string;
  duration?: string;
  thumbnailUrl?: string;
  className?: string;
}

export const YouTubeVideoCard: React.FC<YouTubeVideoCardProps> = ({
  videoId,
  title,
  duration,
  thumbnailUrl,
  className
}) => {
  const [isPlaying, setIsPlaying] = useState(false);

  return (
    <div className={cn('group overflow-hidden rounded-2xl border border-[#1A373E] bg-[#0E2024] shadow-ambient text-white flex flex-col', className)}>
      <div className="relative aspect-video w-full overflow-hidden bg-black">
        {isPlaying ? (
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0`}
            title={title}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            className="h-full w-full border-0"
          />
        ) : (
          <button
            type="button"
            onClick={() => setIsPlaying(true)}
            aria-label={`Play video: ${title}`}
            className="relative h-full w-full cursor-pointer group block text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
          >
            <img
              src={thumbnailUrl || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`}
              alt={title}
              width={480}
              height={360}
              loading="lazy"
              decoding="async"
              className="h-full w-full object-cover motion-safe:transition-transform duration-300 motion-safe:group-hover:scale-105"
            />
            <div className="absolute inset-0 bg-black/40 group-hover:bg-black/20 transition-colors flex items-center justify-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-red-600 text-white shadow-xl motion-safe:transition-transform motion-safe:group-hover:scale-110">
                <Play className="h-5 w-5 fill-current ml-0.5" />
              </div>
            </div>
            {duration && (
              <span className="absolute bottom-2 right-2 rounded bg-black/80 px-2 py-0.5 text-[10px] font-semibold text-white">
                {duration}
              </span>
            )}
          </button>
        )}
      </div>

      <div className="p-4 space-y-1">
        <h3 className="font-serif text-sm font-semibold text-[#F8FAFA] line-clamp-2">
          {title}
        </h3>
        <span className="text-[11px] text-amber-400 font-medium">Free on YouTube</span>
      </div>
    </div>
  );
};

export { PillarCard, type PillarCardProps } from './PillarCard';

// Sticky Mobile Bottom CTA Bar
export interface StickyCtaBarProps {
  title?: string;
  pricePaise?: number;
  subtitle?: string;
  ctaLabel?: string;
  onJoin: () => void;
  className?: string;
}

export const StickyCtaBar: React.FC<StickyCtaBarProps> = ({
  title = 'ABrainoConscious Programs',
  pricePaise,
  subtitle = 'Free courses open • Sign in with Google',
  ctaLabel = 'JOIN NOW',
  onJoin,
  className
}) => {
  return (
    <div
      style={{ backgroundColor: 'var(--color-surface-1, #081619)' }}
      className={cn(
        'fixed bottom-0 left-0 right-0 z-40 block sm:hidden border-t border-[var(--color-border,#1A373E)] px-4 py-3 backdrop-blur-md text-[var(--color-text-title,white)] shadow-2xl',
        className
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="font-serif text-xs font-bold text-[var(--color-text-title,#F8FAFA)] truncate">{title}</p>
          <div className="flex items-baseline gap-1.5 text-xs">
            {typeof pricePaise === 'number' && pricePaise > 0 && (
              <span className="font-bold text-amber-500">{formatPaise(pricePaise)}</span>
            )}
            <span className="text-[10px] text-[var(--color-text-muted,#8D9FA4)] truncate">{subtitle}</span>
          </div>
        </div>
        <button
          type="button"
          onClick={onJoin}
          className="shrink-0 rounded-xl bg-amber-500 px-5 py-2.5 text-xs font-bold text-black shadow-md hover:bg-amber-400 active:bg-amber-600 transition-colors"
        >
          {ctaLabel}
        </button>
      </div>
    </div>
  );
};

// Join Button with subtle 'Already a member? Login' link
export const JoinButton: React.FC<{
  onJoin?: () => void;
  onLogin?: () => void;
  label?: string;
  size?: 'md' | 'lg' | 'xl';
  className?: string;
}> = ({ onJoin, onLogin, label = 'JOIN NOW', size = 'lg', className }) => {
  return (
    <div className={cn('inline-flex flex-col sm:flex-row sm:items-center gap-3', className)}>
      <Button variant="cta" size={size} onClick={onJoin}>
        {label}
      </Button>
      {onLogin && (
        <button
          type="button"
          onClick={onLogin}
          className="text-xs text-[#8D9FA4] hover:text-white transition-colors underline underline-offset-4"
        >
          Already a member? Login
        </button>
      )}
    </div>
  );
};

