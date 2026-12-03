import React from 'react';
import { cn } from '@abrainoconscious/shared/landing-public';

export interface PillarCardProps {
  title: string;
  tagline: string;
  description: string;
  icon: React.ReactNode;
  accentColor?: string;
  programsCount?: number;
  onClick?: () => void;
  className?: string;
}

export const PillarCard: React.FC<PillarCardProps> = ({
  title,
  tagline,
  description,
  icon,
  programsCount = 3,
  onClick,
  className
}) => {
  return (
    <div
      onClick={onClick}
      className={cn(
        'group flex flex-col justify-between rounded-2xl border border-[#1A373E] bg-[#0E2024] p-6 text-white shadow-ambient transition-all duration-300 hover:border-amber-500/50 hover:shadow-lift hover:-translate-y-1 cursor-pointer select-none',
        className
      )}
    >
      <div className="space-y-4">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#152B30] text-amber-500 shadow-inner group-hover:scale-110 transition-transform">
          {icon}
        </div>
        <div>
          <span className="text-[10px] font-semibold uppercase tracking-wider text-amber-400">
            {tagline}
          </span>
          <h3 className="font-serif text-xl font-bold text-[#F8FAFA] mt-0.5">
            {title}
          </h3>
        </div>
        <p className="text-xs text-[#8D9FA4] leading-relaxed">
          {description}
        </p>
      </div>

      <div className="mt-6 pt-3 border-t border-[#1A373E] flex items-center justify-between text-xs text-[#8D9FA4]">
        <span>{programsCount} Programs Available</span>
        <span className="text-amber-500 font-medium group-hover:translate-x-1 transition-transform">
          Explore &rarr;
        </span>
      </div>
    </div>
  );
};
