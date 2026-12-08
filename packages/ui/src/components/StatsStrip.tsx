import React from 'react';
import { cn } from '@abrainoconscious/shared/landing-public';

export interface StatItem {
  value: string;
  label: string;
  detail?: string;
}

export interface StatsStripProps {
  stats?: StatItem[];
  className?: string;
  variant?: 'dark' | 'paper';
}

export const StatsStrip: React.FC<StatsStripProps> = ({
  stats = [
    { value: '0', label: 'Active Learners', detail: 'Learning across 4 pillars' },
    { value: '0', label: 'Published Programs', detail: 'Guided directly by Naman' },
    { value: '0', label: 'Focused Lessons', detail: 'Distraction-free private player' },
    { value: '0', label: 'Hours of Guidance', detail: 'Live + structured courses' }
  ],
  className,
  variant = 'dark'
}) => {
  if (!stats || stats.length === 0) return null;
  const isPaper = variant === 'paper';
  const gridColsClass =
    stats.length === 1
      ? 'max-w-sm grid-cols-1'
      : stats.length === 2
        ? 'max-w-2xl grid-cols-2'
        : stats.length === 3
          ? 'max-w-4xl grid-cols-1 sm:grid-cols-3'
          : 'max-w-6xl grid-cols-2 lg:grid-cols-4';

  return (
    <div
      data-testid="landing-stats-strip"
      className={cn(
        'w-full py-8 border-y',
        isPaper
          ? 'bg-[#EFECE1] border-[#E0DBD0] text-[#142225]'
          : 'bg-[#081619] border-[#1A373E] text-[#F8FAFA]',
        className
      )}
    >
      <div className={cn('mx-auto px-4 sm:px-6 grid gap-6 sm:gap-8 text-center', gridColsClass)}>
        {stats.map((stat, i) => (
          <div key={i} className="space-y-1">
            <div className={cn('font-serif text-3xl sm:text-4xl font-bold tracking-tight', isPaper ? 'text-[#142225]' : 'text-[#F5871F]')}>
              {stat.value}
            </div>
            <div className={cn('text-xs sm:text-sm font-semibold', isPaper ? 'text-[#142225]' : 'text-white')}>
              {stat.label}
            </div>
            {stat.detail && (
              <div className={cn('text-[11px]', isPaper ? 'text-[#52676B]' : 'text-[#8D9FA4]')}>
                {stat.detail}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

export default StatsStrip;

