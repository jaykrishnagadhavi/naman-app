import React, { useState } from 'react';
import { Youtube, Instagram, Check, Award, Radio, ChevronDown } from 'lucide-react';
import { cn } from '@abrainoconscious/shared/landing-public';
import { sanitizeHref } from '../lib/sanitizeRichText';
import { Img } from './Img';

export interface ModuleItem {
  number: string; // '01', '02', '03'
  title: string;
  duration: string;
  description: string;
  lessons: string[];
}

export interface ModuleAccordionProps {
  modules: ModuleItem[];
  className?: string;
}

export const ModuleAccordion: React.FC<ModuleAccordionProps> = ({ modules, className }) => {
  const [openKey, setOpenKey] = useState<string | null>(null);

  return (
    <div className={cn('w-full space-y-3', className)}>
      {modules.map((m) => {
        const isOpen = openKey === m.number;
        const panelId = `module-panel-${m.number}`;
        return (
          <div
            key={m.number}
            data-state={isOpen ? 'open' : 'closed'}
            className={cn(
              'rounded-xl border bg-[#0E2024] px-5 py-1 text-white shadow-ambient transition-colors',
              isOpen ? 'border-amber-500/40' : 'border-[#1A373E]'
            )}
          >
            <button
              type="button"
              aria-expanded={isOpen}
              aria-controls={panelId}
              onClick={() => setOpenKey(isOpen ? null : m.number)}
              className="flex w-full items-center justify-between gap-4 py-4 text-left"
            >
              <div className="flex items-center gap-4 text-left">
                <span className="font-serif text-lg font-bold text-amber-500">{m.number}</span>
                <div>
                  <h3 className="font-serif text-sm sm:text-base font-semibold text-[#F8FAFA]">{m.title}</h3>
                  <p className="text-xs text-[#8D9FA4] font-normal">{m.duration}</p>
                </div>
              </div>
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
                className="pt-2 pb-4 text-xs text-[#8D9FA4] space-y-3 border-t border-[#1A373E]/60"
              >
                <p className="leading-relaxed">{m.description}</p>
                <div className="space-y-1.5 pl-2">
                  <span className="text-[11px] font-semibold text-white uppercase tracking-wider block">Key Lessons:</span>
                  {m.lessons.map((lesson, idx) => (
                    <div key={idx} className="flex items-center gap-2 text-xs text-[#E1E8EA]">
                      <Check className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                      <span>{lesson}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

export interface CreatorCardProps {
  name?: string;
  roleTitle?: string;
  headline?: string;
  bio?: string;
  portraitUrl?: string | null;
  portraitAlt?: string;
  credentials?: string[];
  subscriberCount?: number;
  youtubeLink?: string;
  podcastLink?: string;
  instagramLink?: string;
  className?: string;
}

export const CreatorCard: React.FC<CreatorCardProps> = ({
  name = 'Naman',
  roleTitle = 'Founder & Instructor',
  headline = '"No hype, no shame. Just practical clarity for your real struggles."',
  bio = 'Founder of ABrainoConscious, educator, and mentor dedicated to helping students and ambitious young people cut through mental clutter and build resilient emotional, academic, and personal foundations.',
  portraitUrl,
  portraitAlt = 'Naman teaching with a marker against studio backdrop',
  credentials = [
    'Practical frameworks across Emotional, Mental, Academic, and Personal growth',
    'Structured daily tasks designed around realistic schedules',
    'Jargon-free educational guidance grounded in real human empathy'
  ],
  subscriberCount = 0,
  youtubeLink = 'https://youtube.com/@abrainoconscious',
  podcastLink = '',
  instagramLink = '',
  className
}) => {
  const hasSubscribers = typeof subscriberCount === 'number' && subscriberCount > 0;
  const displayCredentials = hasSubscribers
    ? [`${subscriberCount.toLocaleString('en-IN')}+ YouTube subscribers`, ...credentials]
    : credentials;

  const safeYoutubeLink = youtubeLink ? sanitizeHref(youtubeLink) : '#';
  const safePodcastLink = podcastLink ? sanitizeHref(podcastLink) : '#';
  const safeInstagramLink = instagramLink ? sanitizeHref(instagramLink) : '#';

  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-3xl border border-[var(--color-border,#1A373E)] bg-[var(--color-surface-1,#081619)] p-6 sm:p-10 shadow-2xl text-[var(--color-text-title,#F8FAFA)]',
        className
      )}
    >
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
        {/* Creator Portrait using uploaded site-asset or built-in local portrait */}
        <div className="lg:col-span-5 relative">
          <div className="relative mx-auto aspect-[4/5] w-full max-w-sm overflow-hidden rounded-2xl border-2 border-[var(--color-border,#1A373E)] bg-[#040C0E] shadow-2xl">
            <Img
              id={portraitUrl ? undefined : 'naman/naman-header'}
              src={portraitUrl || undefined}
              alt={portraitAlt}
              aspectRatio="4/5"
              focalPoint="50% 32%"
              className="h-full w-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-[#081619] via-transparent to-transparent opacity-60" />
            <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between rounded-xl bg-black/80 px-3 py-2 backdrop-blur-md border border-white/10">
              <span className="font-serif text-sm font-bold text-white">{name}</span>
              <span className="text-[10px] text-amber-400 font-medium">{roleTitle}</span>
            </div>
          </div>
        </div>

        {/* Bio & Links */}
        <div className="lg:col-span-7 space-y-6">
          <div className="space-y-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-amber-500">
              Meet Your Mentor
            </span>
            <h2 className="font-serif text-2xl sm:text-3xl lg:text-4xl font-bold text-[var(--color-text-title,#F8FAFA)]">
              {headline}
            </h2>
          </div>

          <p className="text-sm text-[var(--color-text-body,#E1E8EA)] leading-relaxed">
            {bio}
          </p>

          <div className="space-y-2 pt-1">
            {displayCredentials.map((cred, i) => (
              <div key={i} className="flex items-start gap-2.5 text-xs text-[var(--color-text-muted,#8D9FA4)]">
                <Award className="h-4 w-4 text-amber-500 shrink-0 mt-0.5" />
                <span>{cred}</span>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-3 border-t border-[var(--color-border,#1A373E)]">
            {safeYoutubeLink !== '#' && (
              <a
                href={safeYoutubeLink}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2 rounded-lg bg-[var(--color-surface-2,#0E2024)] px-4 py-2 text-xs font-semibold text-[var(--color-text-title,white)] border border-[var(--color-border,#1A373E)] hover:border-red-500 hover:text-red-400 transition-colors"
              >
                <Youtube className="h-4 w-4" /> YouTube Channel
              </a>
            )}
            {safePodcastLink !== '#' && (
              <a
                href={safePodcastLink}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2 rounded-lg bg-[var(--color-surface-2,#0E2024)] px-4 py-2 text-xs font-semibold text-[var(--color-text-title,white)] border border-[var(--color-border,#1A373E)] hover:border-amber-500 hover:text-amber-400 transition-colors"
              >
                <Radio className="h-4 w-4" /> Podcast
              </a>
            )}
            {safeInstagramLink !== '#' && (
              <a
                href={safeInstagramLink}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2 rounded-lg bg-[var(--color-surface-2,#0E2024)] px-4 py-2 text-xs font-semibold text-[var(--color-text-title,white)] border border-[var(--color-border,#1A373E)] hover:border-pink-500 hover:text-pink-400 transition-colors"
              >
                <Instagram className="h-4 w-4" /> Instagram
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export interface TestimonialItem {
  id: string;
  name: string;
  role: string;
  pillar?: string;
  quote: string;
  avatarText?: string;
  imageUrl?: string | null;
  isSample?: boolean;
}

export const TestimonialCard: React.FC<{ item: TestimonialItem; className?: string }> = ({
  item,
  className
}) => {
  return (
    <div
      className={cn(
        'relative flex flex-col justify-between rounded-2xl border border-[var(--color-border,#1A373E)] bg-[var(--color-surface-2,#0E2024)] p-6 text-[var(--color-text-body,white)] shadow-ambient space-y-4 select-none',
        className
      )}
    >
      <div className="flex items-center justify-between border-b border-[var(--color-border,#1A373E)] pb-3">
        <span className="text-[10px] uppercase font-bold tracking-wider text-amber-500">
          {item.pillar ? `${item.pillar} Pillar` : 'Student Reflection'}
        </span>
        {item.isSample && (
          <span className="rounded bg-black/60 px-2 py-0.5 text-[10px] text-[#8D9FA4] italic border border-white/5">
            Sample Testimonial
          </span>
        )}
      </div>

      <p className="font-serif text-sm italic text-[var(--color-text-title,#E1E8EA)] leading-relaxed">
        "{item.quote}"
      </p>

      <div className="flex items-center gap-3 pt-2">
        {item.imageUrl ? (
          <img
            src={item.imageUrl}
            alt={item.name}
            loading="lazy"
            className="h-9 w-9 rounded-full object-cover border border-[var(--color-border,#1A373E)] shrink-0"
          />
        ) : (
          <div className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--color-surface-3,#152B30)] text-xs font-bold text-amber-400 border border-[var(--color-border,#1A373E)] shrink-0">
            {item.avatarText || item.name.slice(0, 2).toUpperCase()}
          </div>
        )}
        <div className="min-w-0">
          <h3 className="text-xs font-semibold text-[var(--color-text-title,white)] truncate">{item.name}</h3>
          {item.role && <p className="text-[10px] text-[var(--color-text-muted,#8D9FA4)] truncate">{item.role}</p>}
        </div>
      </div>
    </div>
  );
};

