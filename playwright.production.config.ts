import { defineConfig } from "@playwright/test";
const basePath=process.env.VITE_BASE_PATH || '/';
export default defineConfig({
  testDir: "./tests/production",
  use: { baseURL: `http://127.0.0.1:4176${basePath}` },
  webServer: {
    command: "npm run preview -- --port 4176 --strictPort",
    url: `http://127.0.0.1:4176${basePath}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120000,
  },
});
