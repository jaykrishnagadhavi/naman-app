# ABrainoConscious Pre-Launch Technical SEO Audit

**Scope:** Public Marketing Site (`https://abrainoconscious.com`), Student Web Portal (`https://app.abrainoconscious.com`), and Admin Studio (`https://admin.abrainoconscious.com`).  
**Last Verified:** 7 December 2026

---

## 1. Indexability & Crawl Segmentation

| Surface | Target Domain | Indexing Policy | Mechanism Implemented |
| --- | --- | --- | --- |
| Public Marketing & Legal Pages (`/`, `/privacy`, `/terms`, `/refund-policy`, `/support`) | `abrainoconscious.com` | **Indexable** | `robots.txt` allows public routes; Apache whitelist serves HTTP `200` only for canonical public routes + valid `/sitemap.xml`. |
| Landing Preview & Design System (`/preview`, `/design-system`) | `abrainoconscious.com` | **Noindex** | `apps/landing/public/.htaccess` emits `X-Robots-Tag: noindex, nofollow` on `/preview`; `apps/landing/src/App.tsx` renders `<meta name="robots" content="noindex, nofollow" />` on `/design-system` & `/preview`. |
| Unknown Paths on Marketing Site | `abrainoconscious.com` | **True HTTP 404** | Replaced blanket SPA rewrite in `apps/landing/public/.htaccess` with explicit route whitelist + `ErrorDocument 404 /404.html` (prevents soft-404 crawl budget waste). |
| Student Portal App | `app.abrainoconscious.com` | **Noindex** | `X-Robots-Tag: noindex, nofollow` in `.htaccess`, `<meta name="robots" content="noindex, nofollow" />` in `index.html`, and `Disallow: /` in `robots.txt`. |
| Admin Console | `admin.abrainoconscious.com` | **Noindex** | `X-Robots-Tag: noindex, nofollow` in `.htaccess`, `<meta name="robots" content="noindex, nofollow" />` in `index.html`, and `Disallow: /` in `robots.txt`. |

> [!NOTE]
> Google Lighthouse SEO scores intentionally measure `66` on `app.abrainoconscious.com` and `58` on `admin.abrainoconscious.com` strictly because those authenticated portals intentionally disallow crawler indexing (`is-crawlable` audit).

---

## 2. Structured Data (JSON-LD), Canonical & Social Metadata Fixes

- **Unified `@graph` Schema (`apps/landing/src/pages/LandingPage.tsx`)**: Upgraded JSON-LD to emit clean interconnected `@graph` entities (`EducationalOrganization`, `Person` for founder Naman, `WebSite`, plus live `Course` / `CourseInstance` entries populated strictly from published database catalog records with zero fabricated numbers or offers).
- **Breadcrumb Schema (`apps/landing/src/pages/LandingLegalPages.tsx`)**: Added `BreadcrumbList` structured data to legal & crisis support pages (`/privacy`, `/terms`, `/refund-policy`, `/support`).
- **Social Cards & Canonical Tags (`apps/landing/index.html`, `LandingPage.tsx`, `LandingLegalPages.tsx`)**: Added `og:site_name`, `og:image:alt`, absolute HTTPS `og:image`, and `twitter:image` metadata; preserved `www -> apex` canonical `301` redirect in `.htaccess`.
- **Single Heading Hierarchy**: Enforced one semantic `<h1>` per route (`LandingPage`, `HomePage`, `AuthSplitLayout`, `LandingLegalPages`), preventing duplicate `<h1>` dilution (`HomePage` HeroBanner title vs empty fallback, `HeroBanner` heading semantic alignment, `PosterCard` rank badge heading cleanup).

---

## 3. Verification Results

- **Lighthouse SEO (`landing-mobile` & `landing-desktop`)**: **100 / 100** before and after hardening.
- **Apache HTTP Checks (`scripts/smoke-test-prod.mjs` + direct probes)**: Verified `robots.txt`, valid XML `sitemap.xml`, `301` canonical `www -> apex`, `X-Robots-Tag: noindex` on `/preview`, `web`, and `admin`, and true HTTP `404` + branded `404.html` on nonexistent routes at `abrainoconscious.com`.
- **Temporary Hostinger Staging Target Note**: While hosted on `winged-blue-lion-59.hostingersite.com`, Hostinger's `hcdn` edge proxy intercepts public `GET /robots.txt` with a staging `User-agent: Googlebot / Disallow: /` response; CI verifies origin `public_html/robots.txt` SHA-256 directly over SSH (`hostinger-deploy.sh verify-seo`) against the build artifact and emits a non-fatal staging SEO warning strictly for `winged-blue-lion-59.hostingersite.com`. Upon DNS cutover to `https://abrainoconscious.com`, `--hosting-mode production` MUST pass with `0 warnings, 0 failed` (`robots.txt` serving `Sitemap: https://abrainoconscious.com/sitemap.xml`, valid `sitemap.xml`, and Google Search Console verification; see [PRE-LAUNCH-CHECKLIST.md](file:///d:/codebase/naman-app/docs/PRE-LAUNCH-CHECKLIST.md) and [CICD.md](file:///d:/codebase/naman-app/docs/CICD.md)).
