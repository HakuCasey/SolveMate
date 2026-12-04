import { defineConfig } from "@playwright/test";
process.env.SOLVEMATE_E2E_DESKTOP = "1";
export default defineConfig({
  testDir: "./e2e",
  // Service Worker 更新只属于 Web；桌面安装包更新在 desktop-native 中验收。
  testIgnore: ["**/application-update.spec.ts"],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  outputDir: "test-results/desktop",
  reporter: [
    ["list"],
    ["json", { outputFile: "test-results/desktop-report.json" }],
  ],
  use: { baseURL: "http://127.0.0.1:43127", trace: "off", screenshot: "off" },
});
