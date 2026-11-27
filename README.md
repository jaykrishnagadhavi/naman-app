# ABrainoConscious Platform

> Self-growth education platform and creator hub for **ABrainoConscious** by **Naman**, helping students and young professionals grow across four pillars: **Emotional**, **Mental**, **Academic**, and **Personal**.

---

## 1. Monorepo Structure

```
├── apps/
│   ├── landing/    # Public conversion & storytelling site (Port 5175) -> abrainoconscious.com
│   ├── web/        # Student application & video player (Port 5173) -> app.abrainoconscious.com
│   └── admin/      # Creator control panel for Naman (Port 5174) -> admin.abrainoconscious.com
├── packages/
│   ├── ui/         # Shared design system, Tailwind preset, Radix components & Img pipeline
│   └── shared/     # Shared types, Zod schemas, typed env loaders & formatting utilities
├── services/
│   └── video/      # Self-hosted encrypted video streaming stack (Docker / tusd / FFmpeg)
├── supabase/       # Postgres migrations, seed scripts, and Edge Functions
├── assets/
│   └── photos/     # Original, uncompressed source photographs & brand assets
├── docs/
│   ├── SPEC.md             # Master platform prompt & specification
│   ├── DESIGN.md           # Brand voice, design research & design tokens
│   ├── DECISIONS.md        # Recorded architectural & copy decisions
│   ├── assets-manifest.md  # Photographic inventory & recommended usage
│   ├── design-research/    # Screenshots & extracted tokens from reference sites
│   └── screenshots/        # Mobile & desktop screenshots of landing & design system
```

---

## 2. Quickstart & Local Setup

### Prerequisites
- **Node.js:** `v22` or `v24` (Tested on `v24.11.1`)
- **pnpm:** `v12` or later

### Installation
```bash
# Install all dependencies across workspaces
pnpm install
```

### Running All Three Apps in Development
```bash
# Concurrently starts web (5173), admin (5174), and landing (5175)
pnpm dev
```
- **Landing Page:** [http://localhost:5175](http://localhost:5175)
- **Student App:** [http://localhost:5173](http://localhost:5173)
- **Admin Panel:** [http://localhost:5174](http://localhost:5174)
- **Design System Showcase:** Available on `/design-system` on any of the three ports.

### Verification & CI Quality Checks
```bash
# Typecheck all TypeScript workspaces
pnpm typecheck

# Lint with ESLint
pnpm lint

# Production build test
pnpm build
```

---

## 3. How to Add or Replace Photos

1. **Place Source Files:**
   Add new high-resolution images (`JPG`, `PNG`, or `WebP`) into `assets/photos/`:
   - `assets/photos/programs/`: Course thumbnails (16:9 at `1920x1080`), posters (2:3 at `1200x1800`), wide banners (`2400x1000`).
   - `assets/photos/community/`: Student testimonial avatars (`600x600`), live session screenshots (`1920x1080`).
   - `assets/photos/naman/`: Additional portraits or live workshop captures.
2. **Execute the Optimization Pipeline:**
   ```bash
   pnpm images
   ```
   - Automatically generates responsive `AVIF` and `WebP` files at `480` and `960` widths (never upscales).
   - Generates tiny base64 inline blur placeholders.
   - Synchronizes optimized assets to `apps/*/public/img`.
   - Generates typed index `packages/ui/src/generated-images.ts`.
3. **Render Using the Shared `Img` Component:**
   ```tsx
   import { Img } from '@abrainoconscious/ui';

   <Img
     id="naman/naman-header"
     alt="Naman teaching live cohort"
     aspectRatio="4/5"
     focalPoint="50% 32%"
   />
   ```

---

## 4. Environment Variables & Database Administration

### Client Environment Variables
Each app includes an `.env.example` file for client-side configuration:
```env
VITE_SUPABASE_URL=https://placeholder-project.supabase.co
VITE_SUPABASE_ANON_KEY=placeholder-anon-key
VITE_ROOT_DOMAIN=abrainoconscious.com
VITE_RAZORPAY_KEY_ID=rzp_test_placeholder
VITE_VIDEO_DOMAIN=video.abrainoconscious.com
```
A typed Zod loader (`packages/shared/src/env.ts`) validates environment variables upon startup with clear errors if required keys are missing.

### Root Environment Variables (Database & Admin Seeding)
The repository root includes a `.env.example` template for backend tasks and administrative scripts:
```env
SUPABASE_URL=http://127.0.0.1:54321
SUPABASE_SERVICE_ROLE_KEY=your-supabase-service-role-key
ADMIN_EMAILS=admin@abrainoconscious.com,creator@abrainoconscious.com
```

### Seeding Administrator Accounts
To seed or promote administrator accounts defined in `ADMIN_EMAILS`:
```bash
# Local development:
pnpm seed:admin

# Remote linked Supabase project (requires safety confirmation):
pnpm seed:admin -- --yes
```
Safety checks refuse execution if `SUPABASE_URL` does not match the linked Supabase CLI project, and require the `--yes` confirmation flag before executing against remote databases.

---

## 5. Video Protection & Honest Anti-Piracy Limits

The platform employs a multi-layered protection model built on open standards without third-party video hosts or external DRM:
- **AES-128 Encrypted HLS Delivery**: Video segments are encrypted with per-video keys decrypted only in memory on `video-api` for verified student sessions (`Cache-Control: no-store` on keys, `private` on segments).
- **Short-Lived Tokens & Single-Stream Control**: Edge Functions issue 10-minute student tokens tied to user, device, and session, rotated by 60-second heartbeats; starting playback on another device ends prior active streams when concurrent streams = 1.
- **Registered Device Limits**: Accounts default to 2 active browsers/devices with at most 2 self-removals per 7 days in Profile > Devices.
- **DOM-Protected Moving Watermark**: Displays `{name} · {email_masked} · {code}` across random positions above controls and pauses playback with a server flag if hidden, deleted, or covered.
- **Anti-Scraping Guards**: Origin/Referer allow-lists and Redis per-session throttling return HTTP 429 and log `scraping` flags on >4x real-time pulls or requests >60s ahead of declared playback position.

### Honest Limits
No web software or browser DRM can prevent someone from filming a screen with an external camera/phone or capturing via OS/hardware capture devices ("the analog hole"). What these layers honestly achieve is stopping casual download extensions, shared credential farms, hotlinked playlist ripping, and undetected watermark removal.




### Step 11 validation

See docs/STUDENT-PLAYER.md for validation and outstanding database failures. Run pnpm exec playwright test e2e/generated-preview.spec.ts for the generated-clip regression suite.

Self-hosted HLS is not studio-grade DRM. These controls deter casual downloading and extensions, limit sharing and make leaks traceable through a watermark. A determined authorized viewer can capture a stream, and no system prevents filming the screen.
