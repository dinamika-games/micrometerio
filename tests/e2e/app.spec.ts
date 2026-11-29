// The built app in a real browser (Chromium as a phone), with a fake camera
// that plays a rendered video of a plate (scripts/make-fake-camera.ts).

import { expect, test, type Page } from "@playwright/test";

interface State {
  plate: string | null;
  quality: string;
  renderer: string;
  blobs: { x: number; y: number; length: number; width: number | null }[];
  measurements: number[];
}

const state = (page: Page) => page.evaluate(() => (window as unknown as { micrometerio: { testState(): State } }).micrometerio.testState());
const pagePoint = (page: Page, x: number, y: number) =>
  page.evaluate(([x, y]) => (window as unknown as { micrometerio: { pagePointOf(x: number, y: number): { x: number; y: number } } }).micrometerio.pagePointOf(x, y), [x, y]);

test("the seeds sample is measured automatically", async ({ page }) => {
  await page.goto("./");
  await page.click('#welcome [data-sample="sample-standard-80"]');
  await expect.poll(async () => (await state(page)).plate, { timeout: 20_000 }).toBe("standard-80");
  await expect(page.locator("#quality")).toHaveAttribute("data-level", "green");
  const s = await state(page);
  expect(s.blobs).toHaveLength(4);
  const pumpkin = s.blobs.find((b) => Math.hypot(b.x + 9.5, b.y - 9.5) < 1)!;
  expect(pumpkin.length).toBeCloseTo(12, 0);
  expect(pumpkin.width!).toBeCloseTo(7, 0);
  await expect(page.locator("#info-grid")).toContainText("Grid:");
});

test("measures a distance by dragging between two points", async ({ page }) => {
  await page.goto("./?sample=sample-standard-80");
  await expect.poll(async () => (await state(page)).plate, { timeout: 20_000 }).toBe("standard-80");
  await page.click("#measure");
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
  const spot = (await state(page)).blobs.find((b) => b.length > 3)!;
  expect(spot.length).toBeCloseTo(4.8, 0);
  await page.click("#view-flat");
  await expect(page.locator("#view-flat")).toHaveClass(/active/);
});

test("the live camera finds the plate, captures and saves an annotated picture", async ({ page }) => {
  await page.goto("./");
  await page.click("#start-camera");
  await expect.poll(async () => (await state(page)).plate, { timeout: 45_000 }).toBe("standard-80");
  await page.click("#capture");
  await expect(page.locator("#capture")).toContainText("Live", { timeout: 20_000 });
  await expect.poll(async () => (await state(page)).plate, { timeout: 20_000 }).toBe("standard-80");
  const download = page.waitForEvent("download");
  await page.click("#save");
  expect((await download).suggestedFilename()).toMatch(/^micrometerio-.*\.png$/);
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
