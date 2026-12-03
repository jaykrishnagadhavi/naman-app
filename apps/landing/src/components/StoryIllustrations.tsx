import React from 'react';

export interface StoryIllustrationProps {
  name?: string;
  index?: number;
}

/**
 * Six bespoke inline vector illustrations for Section 5 ("How your reality changes"),
 * paired with cream paper styling (#EFECE1 background, #142225 ink, #D9730D saffron).
 */
export const StoryIllustration: React.FC<StoryIllustrationProps> = ({ name, index = 0 }) => {
  const key = name || ['desk-focus', 'mind-untangle', 'phone-friction', 'grounded-calm', 'memory-map', 'steady-compass'][index % 6];

  switch (key) {
    case 'desk-focus':
      return (
        <svg viewBox="0 0 240 110" className="h-full w-full max-h-28" role="img" aria-label="Before chaotic desk stacks, after single structured 90-minute focus block">
          {/* Before: overwhelmed tall scattered books on left */}
          <rect x="20" y="64" width="38" height="10" rx="2" fill="#D9D3C4" stroke="#52676B" strokeWidth="1.5" />
          <rect x="24" y="51" width="34" height="10" rx="2" fill="#E5E0D3" stroke="#52676B" strokeWidth="1.5" transform="rotate(-5 24 51)" />
          <rect x="18" y="38" width="40" height="10" rx="2" fill="#D9D3C4" stroke="#8C2D2D" strokeWidth="1.5" transform="rotate(6 18 38)" />
          <path d="M26 24 L32 16 M39 22 L39 13 M52 24 L46 16" stroke="#8C2D2D" strokeWidth="1.5" strokeLinecap="round" />
          {/* Divider arrow */}
          <path d="M96 55 H134 M127 48 L135 55 L127 62" stroke="#D9730D" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          {/* After: single open notebook & focused timer ring on right */}
          <rect x="155" y="42" width="60" height="38" rx="4" fill="#F7F4EB" stroke="#1E3E2F" strokeWidth="1.8" />
          <line x1="185" y1="42" x2="185" y2="80" stroke="#1E3E2F" strokeWidth="1.5" />
          <line x1="163" y1="53" x2="178" y2="53" stroke="#D9730D" strokeWidth="2" strokeLinecap="round" />
          <line x1="163" y1="62" x2="176" y2="62" stroke="#52676B" strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="200" cy="59" r="9" fill="none" stroke="#1E3E2F" strokeWidth="2" />
          <path d="M200 50 A9 9 0 1 1 191 59" stroke="#D9730D" strokeWidth="2.5" fill="none" strokeLinecap="round" />
        </svg>
      );

    case 'mind-untangle':
      return (
        <svg viewBox="0 0 240 110" className="h-full w-full max-h-28" role="img" aria-label="Before tangled overthinking loops, after calm clear linear horizon">
          {/* Before: knotted chaotic scribble */}
          <path
            d="M25 60 C18 30, 58 25, 45 55 C32 82, 68 72, 62 42 C56 22, 28 45, 55 62 C72 72, 78 35, 58 30"
            fill="none"
            stroke="#8C2D2D"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <circle cx="48" cy="52" r="28" fill="none" stroke="#52676B" strokeDasharray="3 3" strokeWidth="1" />
          {/* Arrow */}
          <path d="M98 55 H134 M127 48 L135 55 L127 62" stroke="#D9730D" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          {/* After: untangled flowing waves & stillness dot */}
          <path d="M152 44 C172 34, 198 54, 218 44" fill="none" stroke="#1E3E2F" strokeWidth="2" strokeLinecap="round" />
          <path d="M152 58 C172 48, 198 68, 218 58" fill="none" stroke="#1E3E2F" strokeWidth="2" strokeLinecap="round" opacity="0.7" />
          <path d="M152 72 C172 62, 198 82, 218 72" fill="none" stroke="#52676B" strokeWidth="1.5" strokeLinecap="round" opacity="0.45" />
          <circle cx="185" cy="28" r="6" fill="#D9730D" />
        </svg>
      );

    case 'phone-friction':
      return (
        <svg viewBox="0 0 240 110" className="h-full w-full max-h-28" role="img" aria-label="Before endless notification bells, after silenced phone beside clear workspace">
          {/* Before: buzzing smartphone */}
          <rect x="34" y="25" width="32" height="58" rx="5" fill="#F7F4EB" stroke="#8C2D2D" strokeWidth="1.8" />
          <rect x="39" y="33" width="22" height="36" rx="2" fill="#E5E0D3" />
          <circle cx="64" cy="27" r="7" fill="#8C2D2D" />
          <path d="M22 40 Q18 52 22 64 M75 40 Q79 52 75 64" fill="none" stroke="#8C2D2D" strokeWidth="1.8" strokeLinecap="round" />
          {/* Arrow */}
          <path d="M98 55 H134 M127 48 L135 55 L127 62" stroke="#D9730D" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          {/* After: clean shield over silent screen */}
          <rect x="166" y="25" width="32" height="58" rx="5" fill="#EFECE1" stroke="#1E3E2F" strokeWidth="1.8" />
          <path d="M182 40 L194 46 V56 C194 64 182 70 182 70 C182 70 170 64 170 56 V46 Z" fill="#DCE8E1" stroke="#1E3E2F" strokeWidth="1.5" />
          <path d="M177 54 L181 58 L188 50" fill="none" stroke="#D9730D" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    case 'grounded-calm':
      return (
        <svg viewBox="0 0 240 110" className="h-full w-full max-h-28" role="img" aria-label="Before isolation waves, after balanced horizon anchor">
          {/* Before: jagged steep wave */}
          <polyline
            points="18,72 30,36 42,78 55,28 67,74 79,48"
            fill="none"
            stroke="#8C2D2D"
            strokeWidth="2"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          {/* Arrow */}
          <path d="M98 55 H134 M127 48 L135 55 L127 62" stroke="#D9730D" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          {/* After: balanced concentric circles */}
          <circle cx="186" cy="56" r="28" fill="none" stroke="#1E3E2F" strokeWidth="1.2" opacity="0.35" />
          <circle cx="186" cy="56" r="19" fill="none" stroke="#1E3E2F" strokeWidth="1.6" opacity="0.65" />
          <circle cx="186" cy="56" r="10" fill="#DCE8E1" stroke="#1E3E2F" strokeWidth="2" />
          <circle cx="186" cy="56" r="4" fill="#D9730D" />
        </svg>
      );

    case 'memory-map':
      return (
        <svg viewBox="0 0 240 110" className="h-full w-full max-h-28" role="img" aria-label="Before fading blurred lines, after connected recall nodes">
          {/* Before: fragmented dashed fragments */}
          <line x1="22" y1="34" x2="68" y2="34" stroke="#52676B" strokeWidth="2.5" strokeDasharray="4 4" opacity="0.6" />
          <line x1="22" y1="48" x2="68" y2="48" stroke="#52676B" strokeWidth="2.5" strokeDasharray="3 6" opacity="0.4" />
          <line x1="22" y1="62" x2="68" y2="62" stroke="#8C2D2D" strokeWidth="2.5" strokeDasharray="2 8" opacity="0.5" />
          <line x1="22" y1="76" x2="54" y2="76" stroke="#52676B" strokeWidth="2.5" strokeDasharray="2 10" opacity="0.3" />
          {/* Arrow */}
          <path d="M98 55 H134 M127 48 L135 55 L127 62" stroke="#D9730D" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          {/* After: connected knowledge graph */}
          <line x1="166" y1="34" x2="188" y2="55" stroke="#1E3E2F" strokeWidth="1.8" />
          <line x1="210" y1="36" x2="188" y2="55" stroke="#1E3E2F" strokeWidth="1.8" />
          <line x1="166" y1="76" x2="188" y2="55" stroke="#1E3E2F" strokeWidth="1.8" />
          <line x1="210" y1="76" x2="188" y2="55" stroke="#1E3E2F" strokeWidth="1.8" />
          <circle cx="188" cy="55" r="9" fill="#D9730D" />
          <circle cx="166" cy="34" r="5" fill="#1E3E2F" />
          <circle cx="210" cy="36" r="5" fill="#1E3E2F" />
          <circle cx="166" cy="76" r="5" fill="#1E3E2F" />
          <circle cx="210" cy="76" r="5" fill="#1E3E2F" />
        </svg>
      );

    case 'steady-compass':
    default:
      return (
        <svg viewBox="0 0 240 110" className="h-full w-full max-h-28" role="img" aria-label="Before steep crash curve, after steady ascending stepping stones">
          {/* Before: sharp spike and crash */}
          <polyline
            points="18,78 34,26 48,80 62,78 76,80"
            fill="none"
            stroke="#8C2D2D"
            strokeWidth="2.2"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          {/* Arrow */}
          <path d="M98 55 H134 M127 48 L135 55 L127 62" stroke="#D9730D" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          {/* After: gentle steady stepping bars */}
          <rect x="150" y="68" width="12" height="14" rx="2" fill="#1E3E2F" opacity="0.45" />
          <rect x="166" y="60" width="12" height="22" rx="2" fill="#1E3E2F" opacity="0.65" />
          <rect x="182" y="50" width="12" height="32" rx="2" fill="#1E3E2F" opacity="0.85" />
          <rect x="198" y="38" width="12" height="44" rx="2" fill="#D9730D" />
        </svg>
      );
  }
};
