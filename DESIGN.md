# DESIGN SYSTEM & BRAND SPECIFICATION
## ABrainoConscious Platform

---

## 1. Executive Summary & Design Thesis

ABrainoConscious is a digital growth sanctuary founded by Naman. The design is a disciplined synthesis of two distinct references studied in `docs/design-research/`:
1. **Peterson Academy:** Cinematic gravitas, deep near-black teal surfaces (`#040c0e`), dignified typography, horizontal streaming rails, and high-production content showcases.
2. **Art of Conversation:** Warm, human, story-driven conversion flow, empathetic before-and-after storytelling bands set on warm cream paper (`#F7F4EB`), numbered frameworks, and persistent mobile actions.

The result is **The Cinematic Mentor**: a platform that feels like an HBO-tier masterclass library when browsing and watching, yet feels like an intimate, encouraging conversation when reading stories, exploring challenges, and reflecting on everyday struggles.

---

## 2. Brand, Audience and Voice

### 2.1 The Four Growth Pillars
All curriculum, tags, navigation rails, and badges are anchored in four foundational pillars:
- **Emotional:** Overcoming anxiety, handling loneliness, emotional regulation, inner peace, and self-compassion.
- **Mental:** Beating brain fog and overthinking, sharp mental models, focus retention, cognitive clarity, and mindfulness.
- **Academic:** Exam mastery, high-retention study systems, beating procrastination, competitive discipline, and deep work.
- **Personal:** Habit architecture, daily routines, authentic confidence, career direction, and purpose-driven living.

### 2.2 The Target Audience
- **Primary:** Students, university candidates, and young professionals (ages 18–32) across India and the global Indian diaspora, predominantly arriving on mobile via Naman's YouTube channel.
- **Mindset:** Seekers who feel overwhelmed by academic pressure, career uncertainty, and internal self-doubt, desiring genuine clarity rather than corporate hustle porn or loud motivational shouting.

### 2.3 Tone of Voice
- **The Honest Mentor-Friend:** Calm, steady, deeply empathetic. Speaks like someone sitting across the table with a cup of tea.
- **Simple Conversational Language:** Short sentences, clear words, natural cadence. Light, tasteful Hinglish allowed when natural (e.g., *funda*, *jugaad-free*, *chinta nahi*), never forced.
- **Absolute Rejection of Hype:**
  - **No fake urgency:** No ticking red countdown timers counting down to arbitrary fake price rises.
  - **No shaming:** No "You are failing because you are lazy" narratives.
  - **No exaggerated claims:** Empathy first, practical systems second, sustainable growth always.

### 2.4 Claims Guardrails & Legal Boundaries
- **Strictly Educational:** ABrainoConscious programs are self-paced and community-supported educational experiences. They are **not** psychotherapy, psychiatric treatment, medical counseling, or clinical therapy.
- **No Guaranteed Outcomes:** We never promise guaranteed marks, top ranks, specific salaries, or overnight mindset cures.
- **Mandatory Crisis Helplines:** Present in the footer, within the student app support section (`/support`), and prominently on all Emotional pillar pages.
  - **Default (India):** Tele-MANAS (`14416` or `1800-891-4416`), Kiran (`1800-599-0019`). (Marked *Verify before launch*).

### 2.5 Imagery Rules
- Real studio portraits and honest workshop photography.
- Warm, directional natural light and honest black/charcoal studio backdrops.
- No medical or clinical tropes (no brain scans, stethoscopes, or clipboards).
- No stock photography clichés (no isolated silhouettes standing on mountain summits at sunset).

---

## 3. Landing Hero Headlines & Subheads

Three distinct positioning directions built around growth across the four pillars:

### Option 1 (Recommended)
> **Headline:** Master your mind, emotions, studies and habits — with a friend in your corner.  
> **Subhead:** Structured live challenges and video courses by Naman to help you move from overthinking and academic pressure into calm, daily clarity.

*Why this is recommended:* It directly addresses all four pillars (mind, emotions, studies, habits) in everyday language, introduces Naman's personal mentor role ("a friend in your corner"), and clearly specifies what the platform offers (live challenges and video courses) without buzzwords.

### Option 2 (The Student & Career Focus)
> **Headline:** Clear thinking. Calm emotions. Better results in your studies and life.  
> **Subhead:** Turn Naman’s proven YouTube frameworks into daily live habits, focused deep work, and quiet inner confidence.

*Why consider:* Highly direct and tangible for students preparing for high-stakes exams and career pivots.

### Option 3 (The Reflective Transformation)
> **Headline:** Stop fighting your own mind. Build emotional resilience, sharp focus, and real momentum.  
> **Subhead:** Join thousands of learners in guided 21-day challenges and in-depth video courses for the emotional, mental, academic, and personal sides of your life.

*Why consider:* Opens with intense empathy regarding internal friction ("Stop fighting your own mind"), great for high-empathy YouTube audiences.

---

## 4. Color Palette & Chromatic Architecture

### 4.1 Dominant Color Influences
Analysis of Naman’s photos (`assets/photos/`):
- `brand/logo.jpg`: Extracted high-energy saffron-amber (`#F5871F` / `#F08020`) set against pure black (`#000000`) and neutral monochrome grays.
- `naman/naman-header.jpg`: Warm skin tones (`#D0B0A0`), crisp white cotton (`#F2F2F0`), deep studio black (`#000000`), and subtle emerald marker accent (`#0B826A`).
- **Synthesis:** The brand adopts the Peterson Academy deep near-black teal (`#040C0E` / `#051012`) as the cinematic substrate, paired with Naman's signature vibrant saffron-amber (`#F5871F`) as the singular warm beacon for primary CTAs and highlights.

```
       DARK CINEMATIC BASE                      ACCENT & HIGHLIGHTS
┌─────────────────────────────────┐     ┌─────────────────────────────────┐
│ #040C0E  Base Near-Black Teal   │     │ #F5871F  Primary Brand Saffron  │
│ #081619  Surface Layer 1        │     │ #FF9E3B  Hover Saffron Glow     │
│ #0E2024  Surface Layer 2 (Cards)│     │ #D9730D  Active / Pressed       │
│ #18333A  Borders & Dividers     │     │ #00A884  Teal Success / Marker  │
└─────────────────────────────────┘     └─────────────────────────────────┘

       TEXT & TYPOGRAPHY                        STORYTELLING CREAM PAPER
┌─────────────────────────────────┐     ┌─────────────────────────────────┐
│ #F8FAFA  Display & Headline 1   │     │ #F7F4EB  Warm Paper Background  │
│ #E1E8EA  Body & Primary Copy    │     │ #EFECE1  Paper Card Surface     │
│ #8D9FA4  Muted Secondary Text   │     │ #E0DBD0  Paper Subtle Border    │
│ #556B71  Subtle / Disabled      │     │ #142225  Dark Ink on Paper      │
└─────────────────────────────────┘     └─────────────────────────────────┘
```

### 4.2 Complete Palette Tokens (Hex & CSS Variables)

| Token Name | Hex Value | Role & Usage |
| :--- | :--- | :--- |
| `--color-bg-base` | `#040C0E` | Main page background (Cinematic near-black teal) |
| `--color-surface-1` | `#081619` | Top navigation, secondary panels, footer |
| `--color-surface-2` | `#0E2024` | Poster cards, accordions, input containers |
| `--color-surface-3` | `#152B30` | Hover states on cards, active row selections |
| `--color-border` | `#1A373E` | Restrained card borders and dividers |
| `--color-border-glow`| `rgba(245, 135, 31, 0.25)` | Focus rings and featured card outline |
| `--color-accent` | `#F5871F` | Primary CTA button, progress rings, badges |
| `--color-accent-hover`| `#FF9E3B` | Interactive hover state for accent controls |
| `--color-accent-dark` | `#D9730D` | Active / pressed state |
| `--color-accent-subtle`| `rgba(245, 135, 31, 0.12)`| Accent badge background, highlight pill |
| `--color-text-title` | `#F8FAFA` | Headlines, hero promises, card titles |
| `--color-text-body` | `#E1E8EA` | Body paragraphs, modal copy |
| `--color-text-muted` | `#8D9FA4` | Meta descriptions, timestamps, lesson counts |
| `--color-paper-bg` | `#F7F4EB` | Art-of-Conversation story & empathy band background |
| `--color-paper-card`| `#EFECE1` | Illustrated panels and checklist cards inside paper band |
| `--color-paper-text`| `#142225` | Deep teal-ink headline & text on paper bands |
| `--color-paper-muted`| `#52676B` | Secondary copy on paper bands |

---

## 5. Typography System

The platform uses a unified native system sans-serif stack (`Verdana, Geneva, Tahoma, sans-serif`) across all three applications (`apps/landing`, `apps/web`, `apps/admin`) and shared `@abrainoconscious/ui` components — eliminating third-party font requests and FOIT/FOUT layout shifts while preserving clear typographic hierarchy:

1. **Unified Font Stack (Headings, Display, Body, UI, Controls, Tables, Modals, Notifications & Code):**  
   `Verdana, Geneva, Tahoma, sans-serif`
   - Configured globally in [packages/ui/src/tailwind-preset.ts](file:///d:/codebase/naman-app/packages/ui/src/tailwind-preset.ts) (`sans`, `serif`, `display`, `heading`, `body`, `mono` Tailwind font families) and exposed via CSS custom properties in `packages/ui/src/styles.css` and each app's `src/index.css`:
     - `--font-family-base: Verdana, Geneva, Tahoma, sans-serif;`
     - `--font-sans`, `--font-serif`, `--font-display`, `--font-heading`, `--font-body`, `--font-ui`, `--font-mono` → `var(--font-family-base)`
   - Applied via global `@layer base` defaults across `html`, `body`, `h1`–`h6`, `button`, `input`, `select`, `textarea`, `table`, `th`, `td`, `code`, `kbd`, `samp`, and `pre`.
   - Uses regular (`400`), medium/semibold (`500`/`600`), and bold (`700`) weights natively without custom `@font-face` files, `<link>` preconnects, or Google Fonts requests.

### 5.1 Type Scale & Verdana Calibration

Because **Verdana** has a higher x-height and wider horizontal character advance than condensed web fonts, large display sizes are scaled proportionally and letter spacing is slightly tightened so headings, uppercase pills, navigation bars, tables, and mobile viewports (390px+) remain balanced without horizontal overflow or crowding:

| Scale Token | Calibrated Size | Line Height | Tracking | Application |
| :--- | :--- | :--- | :--- | :--- |
| `text-6xl` (`display-2xl`) | `46px / 2.875rem` | `1.14` | `-0.02em` (`tracking-tight`) | Hero main headline (desktop) |
| `text-5xl` (`display-xl`) | `39px / 2.4375rem` | `1.16` | `-0.02em` (`tracking-tight`) | Section major titles, tablet hero headline |
| `text-4xl` (`display-lg`) | `32px / 2rem` | `1.20` | `-0.02em` (`tracking-tight`) | Mobile hero, large stats, modal feature numbers |
| `text-3xl` (`heading-1`) | `27px / 1.6875rem` | `1.24` | `-0.02em` | Section headers, studio overview headers |
| `text-2xl` (`heading-2`) | `22px / 1.375rem` | `1.28` | `-0.02em` | Card titles, sub-page headings |
| `text-lg` (`body-lg`) | `17px / 1.0625rem` | `1.50` | `-0.005em` | Hero lead paragraphs, subheads |
| `text-base` (`body-md`) | `15px / 0.9375rem` | `1.65` | `-0.005em` | Default body copy, lesson descriptions |
| `text-sm` (`ui-md`) | `14px / 0.875rem` | `1.55` | `-0.005em` | Inputs, buttons, secondary copy |
| `text-xs` (`body-sm`) | `12px / 0.75rem` | `1.50` | `-0.005em` | Nav links, table cells, badges, helper text |
| Uppercase Tracking | `tracking-wide` / `wider` / `widest` | — | `+0.015em` / `+0.025em` / `+0.05em` | Eyebrows, pillar pills, CTA buttons, table headers |

---

## 6. Spacing, Radii, Borders & Shadows

### 6.1 Spacing Scale
Built on an 8pt rhythm:
- `space-1` = `4px`
- `space-2` = `8px`
- `space-3` = `12px`
- `space-4` = `16px`
- `space-6` = `24px`
- `space-8` = `32px`
- `space-12` = `48px`
- `space-16` = `64px`
- `space-24` = `96px`
- `space-32` = `128px` (Generous section rhythm between dark blocks)

### 6.2 Radii
- `rounded-sm`: `4px` (Tags, micro-badges)
- `rounded-md`: `8px` (Inputs, buttons, dropdown menus)
- `rounded-lg`: `12px` (Cards, video thumbnails)
- `rounded-xl`: `16px` (Modals, banners, story panels)
- `rounded-2xl`: `24px` (Featured showcase containers)
- `rounded-full`: `9999px` (Category chips, avatar badges, Join pill buttons)

### 6.3 Shadows & Atmosphere
- **Ambient Card:** `0 4px 20px -2px rgba(0, 0, 0, 0.5)`
- **Hover Lift:** `0 12px 32px -4px rgba(0, 0, 0, 0.7), 0 0 20px rgba(245, 135, 31, 0.15)`
- **Saffron Glow:** `0 0 24px -2px rgba(245, 135, 31, 0.4)`

---

## 7. Motion & Interaction Rules

- **Standard Duration:** `200ms` for micro-interactions (buttons, chips), `300ms` for layout reveals.
- **Easing:** `cubic-bezier(0.16, 1, 0.3, 1)` (smooth deceleration).
- **Hover Lift:** Cards lift `4px` with a subtle increase in border luminosity on desktop.
- **Scroll Entrance:** Sections subtly fade and rise (`12px` translation over `300ms`).
- **Reduced Motion:** Fully adheres to `@media (prefers-reduced-motion: reduce)` by reducing transform translation to `0px` and using instantaneous opacity toggles.

---

## 8. Photo Treatment & Art Direction

1. **No Destructive Edits:** Original photos in `assets/photos/` are preserved in pristine condition.
2. **CSS-Only Cinematic Grading:**
   - Soft vignette on full-width backgrounds: `radial-gradient(circle at center, transparent 40%, #040C0E 90%)`.
   - Left-to-right gradient on hero portraits: `linear-gradient(90deg, #040C0E 0%, #040C0E 40%, rgba(4,12,14,0.6) 70%, transparent 100%)`.
3. **Face Protection Rule:** Text is strictly aligned left or bottom with a minimum `45%` dark gradient shield ensuring text contrast never interferes with eyes, nose, or mouth.
4. **Focal-Point Preservation:** All image containers declare explicit `object-position: var(--focal-point, 50% 50%)`.

---

## 9. Light & Dark Themes

- **Landing Page:** Dark by default with organic alternating cream paper bands (`#F7F4EB`) for the storytelling and empathy sections.
- **Student App:** Supports both Dark (default) and Light mode via high-contrast Tailwind tokens.
- **Admin Panel:** Supports Dark and Light mode with a neutral, utilitarian slate treatment for high-density tabular workflows.

