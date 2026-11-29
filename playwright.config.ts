import { defineConfig, devices } from "@playwright/test";

// The built app (npm run build) served by `vite preview`. Locally the
// installed Google Chrome is used when PW_CHANNEL=chrome; CI installs
// Playwright's Chromium. The fake camera plays a rendered video of a plate.
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: "http://localhost:4183/",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "phone",
      use: {
        ...devices["Pixel 7"],
        channel: process.env.PW_CHANNEL,
        launchOptions: {
          args: [
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream",
            "--use-file-for-fake-video-capture=build/fake-camera.mjpeg",
            "--enable-unsafe-webgpu",
            "--enable-features=Vulkan",
            "--use-angle=swiftshader",
          ],
        },
        permissions: ["camera"],
      },
    },
  ],
  webServer: {
    command: "npx vite preview --port 4183 --strictPort",
    url: "http://localhost:4183/",
    reuseExistingServer: false,
  },
});
