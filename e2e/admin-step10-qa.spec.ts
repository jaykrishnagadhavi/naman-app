import { test, expect } from '@playwright/test';
import * as path from 'node:path';
import * as fs from 'node:fs';

const QA_DIR = path.resolve('docs/qa-step10');

const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
};

async function loginAdmin(page: any) {
  await page.goto('http://127.0.0.1:5174/login');
  await expect(page.locator('text=Naman Studio')).toBeVisible({ timeout: 15000 });
  await page.fill('input[type="email"], input[placeholder*="admin@"]', 'admin@abrainoconscious.com');
  await page.fill('input[type="password"]', 'Password123!');
  await page.click('button[type="submit"]:has-text("Sign In to Studio")');
  await page.waitForURL((url: URL) => url.pathname === '/', { timeout: 15000 });
}

test.describe('Step 10 QA Verification: Video Courses, Curriculum Builder, HLS DRM & Bundles', () => {
  test.beforeAll(async () => {
    fs.mkdirSync(QA_DIR, { recursive: true });
  });

  test.beforeEach(async ({ page }) => {
    await page.context().clearCookies();
  });

  // =========================================================================
  // 1. Video Courses Manager (/courses)
  // =========================================================================
  test('1. Video Courses list renders filters, course cards/table, needs attention badges, and create modal', async ({
    page,
  }) => {
    await page.setViewportSize(VIEWPORTS.desktop);
    await loginAdmin(page);

    await page.goto('http://127.0.0.1:5174/courses');
    await expect(page.locator('h1')).toContainText('Video Courses');

    // Verify search and filter inputs
    const searchInput = page.locator('input[placeholder*="Search courses"]');
    await expect(searchInput).toBeVisible();

    // Verify Create Course button
    const createBtn = page.locator('button:has-text("Create Course")');
    await expect(createBtn.first()).toBeVisible();

    // Open Create Course Modal
    await createBtn.first().click();
    await expect(page.locator('h2:has-text("Create Video Course")')).toBeVisible();

    // Take Desktop Screenshot with Modal Open
    await page.screenshot({ path: path.join(QA_DIR, '01-courses-create-modal-desktop.png') });

    // Close modal
    await page.locator('button:has-text("Cancel")').click();

    // Take Desktop List Screenshot
    await page.screenshot({ path: path.join(QA_DIR, '01-courses-list-desktop.png'), fullPage: true });

    // Mobile Viewport (390px)
    await page.setViewportSize(VIEWPORTS.mobile);
    await expect(page.locator('h1')).toContainText('Video Courses');
    await page.screenshot({ path: path.join(QA_DIR, '01-courses-list-mobile.png'), fullPage: true });
  });

  // =========================================================================
  // 2. Curriculum Builder & Video Preview (/courses/:id/content)
  // =========================================================================
  test('2. Curriculum Builder renders DnD tree, section editor, lesson editor, and modals', async ({
    page,
  }) => {
    await page.setViewportSize(VIEWPORTS.desktop);
    await loginAdmin(page);

    // Navigate to courses list first, then pick the first course or create a dummy to open content
    await page.goto('http://127.0.0.1:5174/courses');

    // Look for Build Curriculum button on any existing course or use direct URL
    const buildBtn = page.locator('button:has-text("Build Curriculum")');
    const emptyState = page.locator('h3:has-text("No Video Courses Found")');

    await Promise.race([
      buildBtn.first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => {}),
      emptyState.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {}),
    ]);

    if ((await buildBtn.count()) > 0) {
      await buildBtn.first().click();
    } else {
      const ts = Date.now();
      await page.locator('button:has-text("Create Course")').first().click();
      await expect(page.locator('h2:has-text("Create Video Course")')).toBeVisible();
      await page.fill('input[placeholder*="Master Your Mindset"]', `Deep Focus Masterclass ${ts}`);
      await page.locator('button[type="submit"]:has-text("Create & Open Curriculum")').click();
    }

    await page.waitForURL(/.*\/courses\/.*\/content/, { timeout: 15000 });
    await expect(page.getByText('Curriculum Outline', { exact: true })).toBeVisible();

    // Take Desktop Builder Screenshot
    await page.screenshot({ path: path.join(QA_DIR, '02-course-builder-desktop.png'), fullPage: true });

    // Verify and Open Bulk Video Upload Modal
    const bulkUploadBtn = page.locator('button:has-text("Bulk Video Upload")');
    await expect(bulkUploadBtn).toBeVisible();
    await bulkUploadBtn.click();
    await expect(page.locator('h2:has-text("Bulk Video Uploader")')).toBeVisible();
    await expect(page.locator('text=Chunked resumable upload (tus.io)')).toBeVisible();

    // Screenshot Bulk Upload Modal
    await page.screenshot({ path: path.join(QA_DIR, '02-bulk-upload-modal-desktop.png') });
    await page.locator('button:has-text("Cancel"), button:has-text("Close")').first().click();

    // Verify and Open Course Images Modal
    const courseImagesBtn = page.locator('button:has-text("Course Images")');
    await expect(courseImagesBtn).toBeVisible();
    await courseImagesBtn.click();
    await expect(page.locator('h2:has-text("Course Images & Artwork")')).toBeVisible();
    await expect(page.locator('text=Catalog Thumbnail (16:9)')).toBeVisible();
    await expect(page.locator('text=Streaming App Poster (2:3)')).toBeVisible();
    await page.locator('button:has-text("Close")').first().click();

    // Verify and Open Publish Checklist Modal
    const checklistBtn = page.locator('button:has-text("Publish Checklist")');
    await expect(checklistBtn).toBeVisible();
    await checklistBtn.click();
    await expect(page.locator('h2:has-text("Course Launch & Publish Checklist")')).toBeVisible();
    await expect(page.locator('text=Course Thumbnail & Poster Images')).toBeVisible();

    // Screenshot Checklist Modal
    await page.screenshot({ path: path.join(QA_DIR, '02-publish-checklist-modal-desktop.png') });
    await page.locator('button:has-text("Close")').first().click();

    // Mobile Viewport (390px)
    await page.setViewportSize(VIEWPORTS.mobile);
    await page.screenshot({ path: path.join(QA_DIR, '02-course-builder-mobile.png'), fullPage: true });
  });

  // =========================================================================
  // 3. Course Bundles Manager (/bundles)
  // =========================================================================
  test('3. Bundles Manager renders bundle list, creation modal, and student bundle enrollment', async ({
    page,
  }) => {
    await page.setViewportSize(VIEWPORTS.desktop);
    await loginAdmin(page);

    await page.goto('http://127.0.0.1:5174/bundles');
    await expect(page.locator('h1')).toContainText('Course & Challenge Bundles');

    // Verify Create Bundle Modal
    const createBundleBtn = page.locator('button:has-text("Create Bundle")');
    await expect(createBundleBtn.first()).toBeVisible();
    await createBundleBtn.first().click();

    await expect(page.locator('h2:has-text("Create Bundle Package")')).toBeVisible();
    await expect(page.locator('text=Select Bundled Programs')).toBeVisible();

    // Screenshot Create Bundle Modal
    await page.screenshot({ path: path.join(QA_DIR, '03-bundle-editor-modal-desktop.png') });
    await page.locator('button:has-text("Cancel")').first().click();

    // Verify Enrol Student in Bundle Modal
    const enrolBtn = page.locator('button:has-text("Enrol Student")');
    await expect(enrolBtn.first()).toBeVisible();
    await enrolBtn.first().click();

    await expect(page.locator('h2:has-text("Enrol Student in Bundle")')).toBeVisible();
    await page.screenshot({ path: path.join(QA_DIR, '03-enrol-bundle-modal-desktop.png') });
    await page.locator('button:has-text("Cancel")').first().click();

    // Take Desktop & Mobile Full Page Screenshots
    await page.screenshot({ path: path.join(QA_DIR, '03-bundles-list-desktop.png'), fullPage: true });

    await page.setViewportSize(VIEWPORTS.mobile);
    await expect(page.locator('h1')).toContainText('Course & Challenge Bundles');
    await page.screenshot({ path: path.join(QA_DIR, '03-bundles-list-mobile.png'), fullPage: true });
  });

  // =========================================================================
  // 4. Video Server & Storage Diagnostics (/settings -> Video tab)
  // =========================================================================
  test('4. Platform Settings renders Video Server & Storage panel with health and disk stats', async ({
    page,
  }) => {
    await page.setViewportSize(VIEWPORTS.desktop);
    await loginAdmin(page);

    await page.goto('http://127.0.0.1:5174/settings');
    await expect(page.locator('h1')).toContainText('Platform Settings');

    // Click on Video Server & Storage Tab
    const videoTab = page.locator('button:has-text("Video Server & Storage")');
    await expect(videoTab).toBeVisible();
    await videoTab.click();

    await expect(page.locator('text=Self-Hosted Video Streaming Engine')).toBeVisible();
    await expect(page.locator('text=Video Storage Volume')).toBeVisible();
    await expect(page.locator('text=Transcode Worker Queue')).toBeVisible();
    await expect(page.locator('text=Security & Video Pipeline Architecture')).toBeVisible();

    // Desktop Screenshot
    await page.screenshot({ path: path.join(QA_DIR, '04-settings-video-server-desktop.png'), fullPage: true });

    // Mobile Viewport (390px)
    await page.setViewportSize(VIEWPORTS.mobile);
    await page.screenshot({ path: path.join(QA_DIR, '04-settings-video-server-mobile.png'), fullPage: true });
  });
});
