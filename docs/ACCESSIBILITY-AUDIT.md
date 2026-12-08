# ABrainoConscious Pre-Launch Accessibility Audit (WCAG 2.2 AA)

**Scope:** Landing Marketing & Legal Pages, Student Portal (`/` & `/login`), Admin Studio (`/login`), Shared UI Component Library (`packages/ui`), Keyboard Navigation, Screen Reader Semantics, Color Contrast, and Motion Preferences.  
**Last Verified:** 7 December 2026

---

## 1. Remediation Summary

### 1.1 Color Contrast (WCAG 2.2 AA >= 4.5:1 Normal Text, >= 3:1 Large Text/UI)
- Replaced low-contrast muted slate `#556B71` with `#98AAB0` across `packages/ui/src/layouts/Layouts.tsx`, `EmpathyAndSteps.tsx`, `ModuleAndCreator.tsx`, `ContentRail.tsx`, `LandingPage.tsx`, `WebPages.tsx`, `LoginPage.tsx`, `SignupPage.tsx`, `OnboardingPage.tsx`, `VerifyEmailPage.tsx`, `StudentSessionCard.tsx`, and `AdminLoginPage.tsx`.
- Fixed light-mode accent contrast (`--color-accent: #B45A06`) in `packages/ui/src/styles.css`, `apps/web/src/index.css`, `apps/admin/src/index.css`, and applied `--color-accent` to the hero login CTA (`LandingPage.tsx`) so light-mode interactive amber text clears AA contrast on white backgrounds.
- Fixed sticky landing header contrast over warm cream (`#F7F4EB`) `#story` bands (`packages/ui/src/layouts/LandingLayout.tsx`): added `MutationObserver` + scroll probe updating header background to `rgba(247, 244, 235, 0.97)` with crisp `#142225` (`rgb(20, 34, 37)`) primary navigation links and `#9A3412` Support link.

### 1.2 Landmarks, Headings, Form Labels & Interactive Controls
- **Semantic Landmarks (`Layouts.tsx`, `AuthSplitLayout.tsx`)**: Added Admin skip link + `<main id="main-content">` (`Layouts.tsx`) and promoted `<aside>` + `<main id="main-content">` inside `AuthSplitLayout.tsx` (lifting Admin `/login` Lighthouse Accessibility from `88` to **`100`**).
- **Heading Order (`HeroBanner.tsx`, `HomePage.tsx`, `PosterCard.tsx`, `AuthSplitLayout.tsx`)**: Eliminated skipped/duplicate heading levels so each page flows sequentially from `<h1>` -> `<h2>` -> `<h3>`.
- **Keyboard Accessibility & Focus Management**:
  - `PillarCard.tsx` and `PosterCard.tsx`: Added `role="button"`, `tabIndex={0}`, `Enter`/`Space` key handlers, and visible `focus-visible:ring-2` outlines.
  - `Layouts.tsx` & `LandingLayout.tsx`: Added `role="dialog"`, `aria-modal="true"` (Admin mobile drawer), `Escape` key closing handlers, and `aria-expanded` / `aria-controls` state bindings.
- **Form Labels & Toolbar Names**: Added deterministic `useId()` `<label htmlFor>` bindings in `Input.tsx` and auth pages (`LoginPage`, `AdminLoginPage`), and accessible `aria-label` attributes on `RichTextEditor.tsx` formatting buttons.
- **WCAG 2.5.3 Label in Name (`Layouts.tsx`)**: Fixed `Search... ⌘K` header button (`aria-label` mismatch caught by `axe-core`), added contextual unread counts to Notification `aria-label`, and hid decorative `{initials}` inside `User menu` with `aria-hidden="true"`.
- **Reduced Motion**: Preserved `prefers-reduced-motion: reduce` stylesheet guardrooms and `motion-safe:`/`motion-reduce:` Tailwind classes across transitions and hover lifts.

---

## 2. Automated Verification Results (Post-Final Edit)

| Tool / Suite | Targets Checked | Result |
| --- | --- | --- |
| `axe-core` via Playwright (`e2e/audit-regression.spec.ts`) | `abrainoconscious.com` (`/`, `/privacy`, `/support`), `app.abrainoconscious.com` (`/`, `/login`), `admin.abrainoconscious.com` (`/login`) | **0 critical / serious WCAG 2.2 AA violations** (`14/14` Playwright checks passed). |
| Mobile & Keyboard Regression (`audit-regression.spec.ts`) | Navbar surface adaptation, Escape closes mobile drawer, split `tel:` links, 404/offline status | **All passed**. |
| Lighthouse Accessibility | `landing` (M/D), `web` (M/D), `admin` `/login` (D) | **`100 / 100`** across all 5 tested targets (up from `93` on Web and `88` on Admin). |
