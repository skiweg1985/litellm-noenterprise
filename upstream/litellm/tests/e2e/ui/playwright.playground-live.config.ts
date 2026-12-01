import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./playground-live",
  workers: 1,
  retries: 0,
  timeout: 90000,
  outputDir: process.env.UI_EVIDENCE_DIR ?? "test-results/playground-live",
  reporter: "list",
  use: {
    baseURL: process.env.VOICE_PROXY_URL,
    actionTimeout: 15000,
    channel: process.env.UI_BROWSER_CHANNEL ?? "chromium",
    viewport: { width: 1440, height: 1000 },
    launchOptions: {
      args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--no-proxy-server"],
    },
    trace: "off",
    video: "off",
    screenshot: "only-on-failure",
  },
});
