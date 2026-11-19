# Naman Studio — Course Builder & Curriculum Management Guide

Welcome to the **Course Builder & Curriculum Management Manual**. This guide is written for studio administrators and content creators to quickly create, structure, upload, and publish video courses and multi-course bundles on the Abraino Conscious platform.

---

## 1. Overview of Courses & Curriculum Structure

On Abraino Conscious, learning content is organized hierarchically:

```
Course (Program with type = 'course')
  ├── Course Artwork (16:9 Thumbnail, 2:3 Streaming Poster, wide Hero Banner)
  └── Section / Module (e.g., "Module 1: Foundations of Breath")
        └── Lessons (e.g., "01: The Science of Pranayama", "02: Box Breathing Exercise")
              ├── Video Content (Encrypted HLS streaming)
              ├── Subtitles (.vtt / .srt)
              ├── Downloadable Attachments (PDFs, worksheets up to 50 MB)
              └── Study Notes / Markdown Body
```

> [!NOTE]
> **Architectural Decision — No Lesson-Level Thumbnails**: Individual lessons do **not** have thumbnails. Only the course itself possesses visual artwork (16:9 Thumbnail, 2:3 Streaming Poster, and optional Hero Banner). In the student app, lessons render with a clean video icon, title, duration, and preview badge. When a video player needs a poster image, it cleanly falls back to the course thumbnail. This eliminates asset clutter, makes transcoding significantly faster, and ensures visual consistency.

---

## 2. Creating a New Course

1. Navigate to **Courses** (`/courses`) in the left navigation sidebar of Naman Studio.
2. Click the teal **Create Course** button in the top right corner.
3. Fill in the course creation dialog (equipped with a comfortable scrollable body and sticky footer):
   - **Course Title**: e.g., *Deep Focus & Emotional Equilibrium Masterclass*.
   - **Slug**: Automatically generated from title or customizable (e.g., `deep-focus-masterclass`).
   - **Category**: Select *Pranayama*, *Meditation*, *Mindset*, *Breathwork*, or *Philosophy*.
   - **Short Description**: A compelling 1–2 sentence overview of the transformational outcome.
   - **Course Images (Optional at creation, required before publish)**:
     - **Thumbnail (16:9)**: Catalog card, player poster fallback, search results.
     - **Streaming Poster (2:3)**: Vertical poster for browse rails and hero shelves.
4. Click **Create & Open Curriculum**. You will be redirected immediately to the visual **Curriculum Builder** (`/courses/:id/content`).

---

## 3. The Curriculum Builder Interface & Course Artwork

The Curriculum Builder top header includes:
- **Header Preview Chips**: Miniature 16:9 Thumbnail and 2:3 Poster chips displaying real uploaded artwork or an amber "Needs Visuals" warning badge.
- **Course Images Button**: Opens the **Course Images & Artwork Modal** to manage all 3 visual surfaces:
  1. **Catalog Thumbnail (16:9, Required to Publish)**: Used on library cards, search results, and as the player poster frame.
  2. **Streaming App Poster (2:3, Required to Publish)**: Vertical cinematic poster used in "Trending" and browse carousels.
  3. **Course Hero Banner (Wide, Optional)**: Full-width atmospheric background banner.
  - Features real-time multi-surface previews (*Catalog Card*, *Trending Poster*, *Course Hero*), alt-text configuration, replace/remove buttons, and subtle fallback gradients.
  - Powered by the client-side safe image pipeline: magic bytes validation, off-screen canvas re-encoding (EXIF and GPS metadata stripped), responsive WebP renditions (480w, 960w, 1600w / 320w, 640w, 1000w), stored in Supabase `program-images`.
- **Publish Checklist Button**: Pre-flight verification modal ensuring all launch criteria are satisfied before publishing.

The builder workspace is split into two coordinated panels:
- **Left Panel (Curriculum Outline)**: Tree view showing all modules and lessons. Drag-and-drop handles allow you to rearrange lessons within or between sections.
- **Right Panel (Editor)**: Context-aware inspector. When a section is selected, edit the section's name, description, and drip unlock rules. When a lesson is selected, edit the lesson's title, video asset, drip rules, subtitles, attachments, and written notes. (Lesson-level thumbnail fields have been completely removed).

---

## 4. Organizing Sections & Lessons with Drag-and-Drop

- **Adding a Module**: Click **+ Add Module** at the bottom of the left outline. Enter the module title (e.g., *Module 1: Mindful Awakening*).
- **Adding a Lesson**: Click the **+** icon on any module header to add a lesson directly into that module.
- **Reordering**:
  - Grab the grip handle (`:::`) on any section or lesson card.
  - Drag up or down to change the sequence.
  - The builder saves your new order immediately in the background using optimistic updates.

---

## 5. Bulk Video Uploading (Resumable Tus Uploads)

Instead of uploading lessons one by one, use the **Bulk Video Uploader**:

1. Click **Bulk Video Upload** in the top action bar of the Curriculum Builder.
2. Select your target module where newly created lessons should be placed.
3. Drag and drop your `.mp4`, `.mov`, `.mkv`, or `.webm` video files into the upload dropzone (or click to browse).
4. **Filename Clean-Up Magic**: The system automatically cleans filenames into clean lesson titles:
   - `01 - Introduction_to_Pranayama.mp4` $\rightarrow$ `Introduction to Pranayama`
   - `02_box-breathing-demo_v2.mov` $\rightarrow$ `Box Breathing Demo`
5. Click **Start Upload**:
   - The uploader transfers up to **2 files concurrently** using the resumable `tus.io` protocol.
   - You can **Pause** and **Resume** at any time.
   - If your WiFi drops or page reloads, the upload resumes right from the last chunk.
6. Once an upload finishes, a draft lesson is automatically created with the video attached, and the background transcode worker begins encoding HLS multi-bitrate streams.

---

## 6. Video Transcoding & Admin Previews

### Transcoding Status Badges
In both the left curriculum outline and right editor, video status updates in real time via live database subscriptions:
- **Uploading**: File is being transferred from browser to server.
- **Transcoding**: High-efficiency FFmpeg worker generates 360p, 540p, 720p, and 1080p encrypted HLS renditions. Candidate frame extraction has been removed, ensuring transcoding is ultra-fast and reliable.
- **Ready**: Video has finished encoding and is available for instant streaming.
- **Error**: Transcoding failed; click *Retry Transcode* in settings or re-upload.

### Admin Secure Video Preview
- Click **Preview Video** on any lesson with a `Ready` video.
- The built-in HLS player loads with a temporary 15-minute encrypted preview token, verifying your high-definition playback, adaptive bitrate switching, and audio clarity.
- The player poster automatically displays the **Course Thumbnail (16:9)**.

---

## 7. Configuring Drip Content Schedules

Drip rules control when enrolled students can access specific modules or lessons.

Select any section or lesson and choose one of the three **Release Modes**:

1. **Immediate Release (`immediate`)**:
   - The content unlocks as soon as the student enrolls in the course.
   - Best for introductory lessons, course orientations, or self-paced courses.
2. **Fixed Calendar Date (`fixed_date`)**:
   - The content remains locked until a specific calendar date and time in Indian Standard Time (IST).
   - E.g., `2026-12-01 07:00 IST`.
   - Best for cohort-based courses, live workshops, or seasonal challenges.
3. **Days After Enrolment (`days_after_enrolment`)**:
   - The content unlocks a set number of days after each individual student's enrolment timestamp.
   - E.g., `Day 7` (unlocks 7 days after signup).
   - Best for automated drip courses and habit-building programs.

> [!NOTE]
> **Cascading Drip Rule**: If a Section has a drip rule (e.g. unlocks on Day 5), all lessons inside that section will remain locked until Day 5, regardless of the individual lesson's setting.

---

## 8. Subtitles, Attachments & Lesson Notes

### Subtitles (.vtt / .srt)
- Under **Subtitles & Captions**, click **Upload Subtitles File**.
- Supports `.vtt` and `.srt` formats. If an `.srt` file is uploaded, the platform automatically parses and converts it to standards-compliant WebVTT with correct timing.

### Downloadable Resources (Attachments)
- Under **Lesson Attachments**, upload companion materials:
  - Guided meditation audio (`.mp3`)
  - Worksheets and journals (`.pdf`)
  - Checklists and templates (`.docx`, `.zip`)
- Maximum file size: **50 MB per file**. Files are stored in a private storage bucket accessible only to enrolled students.

### Lesson Body & Notes
- Enter rich markdown text, practice prompts, mantras, or homework instructions in the **Study Notes & Lesson Body** field.

---

## 9. Launching & Publishing Your Course

### Pre-Flight Checklist
Before publishing a course to the public library, click the **Publish Checklist** button at the top of the builder. The system validates:
1. [x] At least one section / module exists.
2. [x] At least one lesson is published.
3. [x] All attached videos are encrypted and ready (`Ready` status).
4. [x] **Course Imagery**: Both **Course Thumbnail (16:9)** and **Streaming Poster (2:3)** are configured (required to publish; publishing is blocked if either is missing, with clear instructions to open the Course Images modal).
5. [x] Pricing and currency are configured.
6. [x] All drip release dates are valid (future dates).

Once all checklist items are green, click **Publish Course** to go Live. If either image is missing, the button is disabled and the checklist displays an explicit warning.

---

## 10. Multi-Course Bundles (`/bundles`)

Bundles allow you to package multiple courses together at an attractive promotional price (e.g., *Mind & Breath Mastery Bundle* containing 3 standalone courses).

### Creating a Bundle
1. Navigate to **Bundles** (`/bundles`) in the left navigation sidebar.
2. Click **Create Bundle**.
3. Set the bundle title, description, and pricing:
   - **Bundle Price**: e.g., ₹4,999.
   - **Compare-at Price**: e.g., ₹9,999 (displays strikethrough discount).
4. In the **Included Courses** selector, choose the courses that belong to this bundle.
5. Save and publish.

### Manual Student Bundle Enrolment
1. On the Bundles page, click **Enrol Student** on any bundle card.
2. Enter the student's email address or user ID.
3. Set an optional access expiry date (leave empty for lifetime access).
4. Click **Enrol Student in Bundle**:
   - The platform executes `admin_enroll` with bundle support.
   - The student is automatically and idempotently granted full access to every individual course included in the bundle.

---

## 11. Database Migrations & Operational Deployment Commands

To deploy this update to your local or remote environment, execute the following commands in order:

```bash
# 1. Apply database schema forward migration to remote Supabase
# Drops lessons.thumbnail_url, lessons.thumbnail_srcset, videos.thumbnail_candidates, videos.thumbnail_path
# Updates admin_get_course_content and admin_save_lesson RPCs
pnpm db:push

# 2. Restart the self-hosted video stack to load updated Fastify API and FFmpeg worker
pnpm video:down && pnpm video:up

# 3. Deploy Edge Functions (if functions were modified)
pnpm fn:deploy
```
