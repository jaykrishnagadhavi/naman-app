# Naman Studio — Course Builder & Curriculum Management Guide

Welcome to the **Course Builder & Curriculum Management Manual**. This guide is written for studio administrators and content creators to quickly create, structure, upload, and publish video courses and multi-course bundles on the Abraino Conscious platform.

---

## 1. Overview of Courses & Curriculum Structure

On Abraino Conscious, learning content is organized hierarchically:

```
Course (Program with type = 'course')
  └── Section / Module (e.g., "Module 1: Foundations of Breath")
        └── Lessons (e.g., "01: The Science of Pranayama", "02: Box Breathing Exercise")
              ├── Video Content (Encrypted HLS streaming)
              ├── Candidate Thumbnails (Auto-extracted frames)
              ├── Subtitles (.vtt / .srt)
              ├── Downloadable Attachments (PDFs, worksheets up to 50 MB)
              └── Study Notes / Markdown Body
```

---

## 2. Creating a New Course

1. Navigate to **Courses** (`/courses`) in the left navigation sidebar of Naman Studio.
2. Click the teal **Create Course** button in the top right corner.
3. Fill in the course creation dialog:
   - **Course Title**: e.g., *Deep Focus & Emotional Equilibrium Masterclass*.
   - **Slug**: Automatically generated from title or customizable (e.g., `deep-focus-masterclass`).
   - **Category**: Select *Pranayama*, *Meditation*, *Mindset*, *Breathwork*, or *Philosophy*.
   - **Short Description**: A compelling 1–2 sentence overview of the transformational outcome.
4. Click **Create & Open Curriculum**. You will be redirected immediately to the visual **Curriculum Builder** (`/courses/:id/content`).

---

## 3. The Curriculum Builder Interface

The Curriculum Builder is split into two coordinated panels:
- **Left Panel (Curriculum Outline)**: Tree view showing all modules and lessons. Drag-and-drop handles allow you to rearrange lessons within or between sections.
- **Right Panel (Editor)**: Context-aware inspector. When a section is selected, edit the section's name, description, and drip unlock rules. When a lesson is selected, edit the lesson's title, video asset, drip rules, thumbnails, subtitles, attachments, and written notes.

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

## 6. Video Transcoding, Previews & Thumbnails

### Transcoding Status Badges
In both the left curriculum outline and right editor, video status updates in real time via live database subscriptions:
- **Uploading**: File is being transferred from browser to server.
- **Transcoding**: High-efficiency FFmpeg worker is generating 360p, 540p, 720p, and 1080p encrypted renditions.
- **Ready**: Video has finished encoding and is available for instant streaming.
- **Error**: Transcoding failed; click *Retry Transcode* in settings or re-upload.

### Admin Secure Video Preview
- Click **Preview Video** on any lesson with a `Ready` video.
- The built-in HLS player loads with a temporary 15-minute encrypted preview token, verifying your high-definition playback, adaptive bitrate switching, and audio clarity.

### Selecting Video Thumbnails
- Once transcoding completes, the server automatically captures **3 candidate frames** at 10%, 40%, and 70% of the video duration.
- In the **Video Thumbnail** section of the lesson editor, simply click one of the 3 candidate thumbnails to set it as the lesson poster.
- Alternatively, click **Upload Custom Image** to upload a branded PNG or JPG cover.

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
Before publishing a course to the public library, click the **Publish Checklist** button at the top of the builder. The system verifies:
1. [x] Course title & description are populated.
2. [x] Pricing and currency are configured.
3. [x] Cover and poster artwork are uploaded.
4. [x] At least one section exists.
5. [x] At least one lesson is published.
6. [x] All videos have completed transcoding (`Ready`).

Once all checklist items are green, toggle **Course Published** to **Live**.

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

