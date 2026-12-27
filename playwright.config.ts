import { defineConfig, devices } from "@playwright/test";
export default defineConfig({
  timeout: 60000,
  testDir: "./tests/browser",
  use: { baseURL: "http://127.0.0.1:4173", screenshot: "only-on-failure" },
  webServer: {
    command: "npm run dev -- --port 4173 --strictPort",
    env: {
      VITE_SUPABASE_URL: "https://caneflow-test.supabase.co",
      VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic_test_only",
    },
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 120000,
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    {
      name: "mobile",
      use: { ...devices["iPhone 13"], defaultBrowserType: "chromium" },
    },
  ],
});
