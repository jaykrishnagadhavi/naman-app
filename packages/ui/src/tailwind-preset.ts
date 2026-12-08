import type { Config } from 'tailwindcss';

const PLATFORM_FONT_STACK = ['Verdana', 'Geneva', 'Tahoma', 'sans-serif'];

export const abrainoPreset: Partial<Config> = {
  darkMode: ['class'],
  theme: {
    extend: {
      colors: {
        brand: {
          base: 'var(--color-bg-base)',
          surface1: 'var(--color-surface-1)',
          surface2: 'var(--color-surface-2)',
          surface3: 'var(--color-surface-3)',
          border: 'var(--color-border)',
          accent: 'var(--color-accent)',
          accentHover: 'var(--color-accent-hover)',
          accentDark: 'var(--color-accent-dark)',
          accentSubtle: 'var(--color-accent-subtle)',
          title: 'var(--color-text-title)',
          body: 'var(--color-text-body)',
          muted: 'var(--color-text-muted)'
        },
        paper: {
          bg: 'var(--color-paper-bg)',
          card: 'var(--color-paper-card)',
          border: 'var(--color-paper-border)',
          text: 'var(--color-paper-text)',
          muted: 'var(--color-paper-muted)'
        }
      },
      fontFamily: {
        serif: PLATFORM_FONT_STACK,
        sans: PLATFORM_FONT_STACK,
        display: PLATFORM_FONT_STACK,
        heading: PLATFORM_FONT_STACK,
        body: PLATFORM_FONT_STACK,
        mono: PLATFORM_FONT_STACK
      },
      // Calibrated for Verdana's taller x-height and wider horizontal character advance
      fontSize: {
        xs: ['0.75rem', { lineHeight: '1.5' }],
        sm: ['0.875rem', { lineHeight: '1.55' }],
        base: ['0.9375rem', { lineHeight: '1.65' }],
        lg: ['1.0625rem', { lineHeight: '1.5' }],
        xl: ['1.1875rem', { lineHeight: '1.35' }],
        '2xl': ['1.375rem', { lineHeight: '1.28' }],
        '3xl': ['1.6875rem', { lineHeight: '1.24' }],
        '4xl': ['2rem', { lineHeight: '1.2' }],
        '5xl': ['2.4375rem', { lineHeight: '1.16' }],
        '6xl': ['2.875rem', { lineHeight: '1.14' }],
        '7xl': ['3.5rem', { lineHeight: '1.1' }],
        '8xl': ['4.5rem', { lineHeight: '1.05' }]
      },
      letterSpacing: {
        tighter: '-0.03em',
        tight: '-0.02em',
        normal: '-0.005em',
        wide: '0.015em',
        wider: '0.025em',
        widest: '0.05em'
      },
      boxShadow: {
        ambient: '0 4px 20px -2px rgba(0, 0, 0, 0.5)',
        lift: '0 12px 32px -4px rgba(0, 0, 0, 0.7), 0 0 20px rgba(245, 135, 31, 0.15)',
        glow: '0 0 24px -2px rgba(245, 135, 31, 0.35)'
      },
      animation: {
        'fade-in': 'fadeIn 0.3s cubic-bezier(0.16, 1, 0.3, 1) forwards',
        'fade-up': 'fadeUp 0.4s cubic-bezier(0.16, 1, 0.3, 1) forwards'
      },
      keyframes: {
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' }
        },
        fadeUp: {
          '0%': { opacity: '0', transform: 'translateY(12px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' }
        }
      }
    }
  }
};

export default abrainoPreset;

