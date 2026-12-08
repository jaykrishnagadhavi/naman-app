# ABrainoConscious Pre-Launch Performance Audit

**Scope:** Bundle splitting, lazy loading, cache headers, and Core Web Vitals (FCP, LCP, CLS, TBT) measured on compiled production builds served behind Apache `httpd:2.4-alpine` with Hostinger `.htaccess` rules.  
**Last Verified:** 7 December 2026

---

## 1. Optimizations Implemented

1. **Vendor & Heavy Dependency Chunk Splitting (`apps/landing/vite.config.ts`, `apps/web/vite.config.ts`, `apps/admin/vite.config.ts`)**:
   - Extracted deterministic `manualChunks`: `vendor-react`, `vendor-query`, `vendor-radix`, `vendor-supabase`, `vendor-hls`, `vendor-editor` (TipTap), `vendor-dnd`, and `vendor-tus`.
   - Deferred heavy HLS playback (`vendor-hls`, `598.08 kB`) and TipTap rich-text editor (`vendor-editor`, `409.70 kB`) off initial login/home routes.
2. **Route-Level Code Splitting (`apps/web/src/App.tsx`, `apps/admin/src/App.tsx`, `packages/ui/package.json`)**:
   - Enabled tree-shaking side-effect hints (`"sideEffects": ["**/*.css"]` in `packages/ui/package.json`).
   - Lazy-loaded secondary Web & Admin pages while keeping `/` (`HomePage.tsx`, `12.79 kB` source / eager chunk) immediately available so initial portal hydration has zero suspense waterfall.
3. **Zero Layout Shift (CLS) Skeleton Reservation (`apps/web/src/App.tsx`, `apps/web/src/pages/HomePage.tsx`)**:
   - Reserved `min-h-[85vh]` in `PageLoader` so lazy route transitions do not pull `<footer>` into the viewport before content settles.
   - Reserved `min-h-[248px]` on the `HomePage` hero slot and matched `h-[440px]` poster skeleton cards in `"Trending Cohorts"` (`2:3` poster height + metadata), eliminating a `0.610`–`0.926` desktop layout shift discovered during intermediate Lighthouse testing.
4. **Immutable Asset Caching & Compression (`.htaccess`)**: Verified `Cache-Control: immutable` on hashed `/assets/*.js` & CSS, non-immutable caching on HTML documents, and `mod_expires` + `mod_deflate` support.

---

## 2. Production Bundle Metrics (`pnpm release:hostinger`)

| App | Main Entry JS (Raw / Gzip) | CSS Bundle (Raw / Gzip) | Archive Size (`release/hostinger/`) | Key Split Chunks |
| --- | --- | --- | --- | --- |
| `apps/landing` | `201.33 kB` / `57.11 kB` | `74.59 kB` / `12.61 kB` | `landing.zip` (`35` files, `940.0 KiB`) | `vendor-react` `198.59 kB`, `design-system` `145.95 kB` (lazy), `vendor-query` `38.92 kB` |
| `apps/web` | `213.04 kB` / `57.75 kB` | `81.96 kB` / `13.55 kB` | `student.zip` (`74` files, `1247.1 KiB`) | `vendor-react` `222.27 kB`, `vendor-supabase` `227.52 kB`, `vendor-radix` `111.88 kB`, `vendor-hls` `598.08 kB` (lazy) |
| `apps/admin` | `206.62 kB` / `57.84 kB` | `86.25 kB` / `14.06 kB` | `admin.zip` (`106` files, `1501.8 KiB`) | `vendor-editor` `409.70 kB`, `vendor-hls` `598.08 kB`, `vendor-tus` `60.20 kB`, `vendor-dnd` `45.88 kB` |

---

## 3. Before vs. After Lighthouse Benchmarks (Local Apache Docker + Headless Chrome)

| Target | Preset | Perf (Before → After) | FCP | LCP (Before → After) | CLS (Before → After) | TBT (Before → After) |
| --- | --- | --- | --- | --- | --- | --- |
| `landing` (`/`) | Mobile | `91` → **`94`** | `1.1 s` → `1.2 s` | `2.7 s` → `2.7 s` | `0` → `0` | `270 ms` → **`160 ms`** |
| `landing` (`/`) | Desktop | `100` → **`100`** | `0.4 s` → `0.3 s` | `0.6 s` → `0.7 s` | `0.017` → `0.017` | `50 ms` → **`0 ms`** |
| `web` (`/`) | Mobile | `62` → **`73`** | `1.3 s` → `1.3 s` | `12.6 s` → **`4.9 s`** | `0.081` → **`0.033`** | `450 ms` → **`390 ms`** |
| `web` (`/`) | Desktop | `85` → **`99`** | `0.4 s` → `0.3 s` | `2.4 s` → **`0.9 s`** | `0.016` → **`0`** | `100 ms` → **`10 ms`** |
| `admin` (`/login`) | Desktop | `86` → **`99`** | `0.4 s` → `0.4 s` | `2.6 s` → **`1.0 s`** | `0` → `0` | `20 ms` → `20 ms` |

### Remaining Performance Opportunity (Mobile Student Portal)
- Mobile throttled `web` (`/` unauthenticated) downloads external catalog thumbnails (`480px`/`640px` WebP from Supabase Storage) alongside the initial React/Supabase payload (`LCP 4.9 s`, up from `12.6 s`). Post-launch, adding `<link rel="preconnect" href="https://qwzmonsevvpbxvclnlhw.supabase.co" crossorigin />` and smaller hero/thumbnail breakpoints (`320w`) can reduce mobile LCP further.
