// Takes the screenshots of the README (docs/screenshots/) with Playwright and
// the built app: npm run build && node scripts/screenshots.ts
// Uses Google Chrome when PW_CHANNEL=chrome, else Playwright's Chromium.

import { chromium, devices } from "@playwright/test";
import { spawn } from "node:child_process";

const out = process.argv[2] ?? "docs/screenshots";
const server = spawn("npx", ["vite", "preview", "--port", "4174", "--strictPort"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 2500));
try {
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL, args: ["--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-vulkan=swiftshader", "--use-webgpu-adapter=swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"] });
  const context = await browser.newContext({ ...devices["Pixel 7"] });
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  page.on("pageerror", (e) => console.log("pageerror:", e.message));
  page.on("console", (m) => m.type() === "error" && console.log("console:", m.text()));
  await page.goto("http://localhost:4174/");
  await page.waitForFunction(() => document.documentElement.dataset.renderer !== undefined);
  console.log("renderer:", await page.evaluate(() => document.documentElement.dataset.renderer));
  await page.screenshot({ path: `${out}/welcome.png` });
  for (const sample of ["sample-standard-80", "sample-ring-30"]) {
    await page.click(`#welcome [data-sample="${sample}"], #menu-button`);
    if (await page.locator("#menu-sheet[open]").count()) await page.click(`#menu-sheet [data-sample="${sample}"]`);
    await page.waitForFunction(() => document.querySelector(".quality-text")?.textContent !== "No plate", null, { timeout: 120_000 });
    await page.waitForFunction(() => !(document.getElementById("find-objects") as HTMLButtonElement).disabled);
    await page.click("#find-objects");
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `${out}/${sample}.png` });
    console.log(sample, await page.textContent(".quality-text"));
  }
  await page.click("#menu-button");
  await page.click("#flat-view");
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${out}/flat-ring.png` });
  await browser.close();
} finally {
  server.kill();
}
