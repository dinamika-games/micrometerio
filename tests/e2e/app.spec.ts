// The built app in a real browser (Chromium as a phone), with a fake camera
// that plays a rendered video of a plate (scripts/make-fake-camera.ts).

import { expect, test, type Page } from "@playwright/test";

interface State {
  mode: "welcome" | "record" | "measure";
  plate: string | null;
  quality: string;
  renderer: string;
  recording: { good: number; target: number; analysed: number } | null;
  combining: boolean;
  combined: number;
  takingPhoto: boolean;
  canTakePhotos: boolean;
  still: { kind: "photo" | "recording" | "frame" | "other"; width: number; height: number } | null;
  blobs: { x: number; y: number; length: number; width: number | null }[];
  measurements: number[];
  video: string;
}

const state = (page: Page) => page.evaluate(() => (window as unknown as { micrometerio: { testState(): State } }).micrometerio.testState());
const pagePoint = (page: Page, x: number, y: number) =>
  page.evaluate(([x, y]) => (window as unknown as { micrometerio: { pagePointOf(x: number, y: number): { x: number; y: number } } }).micrometerio.pagePointOf(x, y), [x, y]);

test("the seeds sample is measured automatically at the press of a button", async ({ page }) => {
  await page.goto("./");
  await page.click('#welcome [data-sample="sample-standard-80"]');
  await expect.poll(async () => (await state(page)).plate, { timeout: 20_000 }).toBe("standard-80");
  await expect(page.locator("#quality")).toHaveAttribute("data-level", "green");
  // Nothing measured by itself at first.
  expect((await state(page)).blobs).toHaveLength(0);
  await expect(page.locator("#find-objects")).toBeEnabled();
  await page.click("#find-objects");
  await expect(page.locator("#find-objects")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await state(page)).blobs.length, { timeout: 20_000 }).toBe(4);
  const s = await state(page);
  const pumpkin = s.blobs.find((b) => Math.hypot(b.x + 9.5, b.y - 9.5) < 1)!;
  expect(pumpkin.length).toBeCloseTo(12, 0);
  expect(pumpkin.width!).toBeCloseTo(7, 0);
  // Measure mode: only its buttons.
  await expect(page.locator("#save")).toBeVisible();
  await expect(page.locator("#record")).toBeHidden();
});

test("measures a distance by dragging a ruler between two points", async ({ page }) => {
  await page.goto("./?sample=sample-standard-80");
  await expect.poll(async () => (await state(page)).plate, { timeout: 20_000 }).toBe("standard-80");
  const a = (await pagePoint(page, -15, -15))!;
  const b = (await pagePoint(page, 15, -15))!;
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 5 });
  await page.mouse.move(b.x, b.y, { steps: 5 });
  await page.mouse.up();
  const [length] = (await state(page)).measurements;
  // 30 mm, up to how precisely a CSS pixel can be hit.
  expect(Math.abs(length - 30)).toBeLessThan(0.3);
});

test("the skin spot sample: the ring plate and the spot", async ({ page }) => {
  await page.goto("./?sample=sample-ring-30");
  await expect.poll(async () => (await state(page)).plate, { timeout: 20_000 }).toBe("ring-30");
  await expect(page.locator("#find-objects")).toBeEnabled();
  await page.click("#find-objects");
  await expect.poll(async () => (await state(page)).blobs.length, { timeout: 20_000 }).toBeGreaterThan(0);
  const spot = (await state(page)).blobs.find((b) => b.length > 3)!;
  expect(spot.length).toBeCloseTo(4.8, 0);
  // The straight-down view, from the menu.
  await page.click("#menu-button");
  await page.click("#flat-view");
  await page.click("#menu-button");
  await expect(page.locator("#flat-view")).toContainText("Photo view");
});

/** Recording tests: no photo taken by itself in between. */
async function autoPhotoOff(page: Page): Promise<void> {
  const button = page.locator("#auto-photo");
  if ((await button.isVisible()) && (await button.getAttribute("aria-pressed")) === "true") await button.click();
}

test("takes a photo by itself when every marker is seen, where the camera can take photos", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("./");
  await page.click("#start-camera");
  await expect.poll(async () => (await state(page)).mode).toBe("record");
  test.skip(!(await state(page)).canTakePhotos, "This browser's camera cannot take photos (no ImageCapture)");
  await expect(page.locator("#auto-photo")).toBeVisible();
  await expect(page.locator("#auto-photo")).toHaveAttribute("aria-pressed", "true");
  // A ring shows how far the photo is: the markers read, then taking it.
  await expect(page.locator("#photo-status")).toBeVisible();
  await expect(page.locator("#photo-count")).toHaveText(/markers|No plate|Focusing|Click|Looking|Done/);
  // No button pressed: the photo comes by itself, and is measured.
  await expect.poll(async () => (await state(page)).mode, { timeout: 90_000 }).toBe("measure");
  const s = await state(page);
  expect(s.still?.kind).toBe("photo");
  expect(s.combined).toBe(0);
  await expect.poll(async () => (await state(page)).plate, { timeout: 20_000 }).toBe("standard-80");
});

test("without photos, takes the video frame by itself as soon as every marker is read", async ({ page }) => {
  test.setTimeout(120_000);
  // A browser without ImageCapture (like Safari or Firefox).
  await page.addInitScript(() => delete (window as unknown as { ImageCapture?: unknown }).ImageCapture);
  await page.goto("./");
  await page.click("#start-camera");
  await expect.poll(async () => (await state(page)).mode).toBe("record");
  expect((await state(page)).canTakePhotos).toBe(false);
  await expect(page.locator("#auto-photo")).toHaveAttribute("aria-pressed", "true");
  // No button pressed: as soon as every marker is read, that frame is measured.
  await expect.poll(async () => (await state(page)).mode, { timeout: 90_000 }).toBe("measure");
  const s = await state(page);
  expect(s.still?.kind).toBe("frame");
  expect(s.combined).toBe(0);
  await expect.poll(async () => (await state(page)).plate, { timeout: 20_000 }).toBe("standard-80");
});

test("records with the camera until there are enough sharp pictures, combines them, measures and saves", async ({ page }) => {
  // Recording analyses many frames under a software GPU.
  test.setTimeout(180_000);
  await page.goto("./");
  await page.click("#start-camera");
  await expect.poll(async () => (await state(page)).mode).toBe("record");
  await autoPhotoOff(page);
  await expect.poll(async () => (await state(page)).plate, { timeout: 45_000 }).toBe("standard-80");
  // Live: no objects looked for, only the markers.
  expect((await state(page)).blobs).toHaveLength(0);
  await page.click("#record");
  await expect(page.locator("#record-status")).toBeVisible();
  await expect.poll(async () => (await state(page)).recording?.good ?? -1, { timeout: 60_000 }).toBeGreaterThan(0);
  // It stops by itself when there are enough, and combines them.
  await expect.poll(async () => (await state(page)).mode, { timeout: 120_000 }).toBe("measure");
  const s = await state(page);
  expect(s.combined).toBeGreaterThanOrEqual(16);
  await expect.poll(async () => (await state(page)).plate, { timeout: 20_000 }).toBe("standard-80");
  await expect(page.locator("#find-objects")).toBeEnabled();
  await page.click("#find-objects");
  await expect.poll(async () => (await state(page)).blobs.length, { timeout: 20_000 }).toBeGreaterThan(0);
  const download = page.waitForEvent("download");
  await page.click("#save");
  expect((await download).suggestedFilename()).toMatch(/^micrometerio-.*\.png$/);
  // Back to the camera.
  await page.click("#record-again");
  await expect.poll(async () => (await state(page)).mode).toBe("record");
});

test("stopping a recording right away keeps the camera running", async ({ page }) => {
  await page.goto("./");
  await page.click("#start-camera");
  await expect.poll(async () => (await state(page)).mode).toBe("record");
  await autoPhotoOff(page);
  await expect(page.locator("#photo-status")).toBeHidden();
  await page.click("#record");
  await page.click("#record");
  await expect(page.locator("#hint")).toContainText("Not enough sharp pictures");
  expect((await state(page)).mode).toBe("record");
  expect((await state(page)).recording).toBeNull();
});

test("the back button leaves a sample and the camera for the start screen", async ({ page }) => {
  await page.goto("./");
  await expect(page.locator("#back")).toBeHidden();
  await page.click('#welcome [data-sample="sample-standard-80"]');
  await expect.poll(async () => (await state(page)).plate, { timeout: 20_000 }).toBe("standard-80");
  await page.click("#back");
  expect((await state(page)).mode).toBe("welcome");
  await expect(page.locator("#welcome")).toBeVisible();
  await expect(page.locator("#back")).toBeHidden();
  await page.click("#start-camera");
  await expect.poll(async () => (await state(page)).mode).toBe("record");
  await page.click("#back");
  expect((await state(page)).mode).toBe("welcome");
  expect((await state(page)).video).toBe("0x0");
});

test("the plates can be downloaded", async ({ page, request }) => {
  await page.goto("./");
  await page.click('#welcome [data-open="plates-sheet"]');
  const links = page.locator("#plates-list a");
  await expect(links).toHaveCount(8);
  for (const href of await links.evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).getAttribute("href")!))) {
    const response = await request.get(href);
    expect(response.ok()).toBe(true);
    expect((await response.body()).subarray(0, 5).toString()).toBe("%PDF-");
  }
});
