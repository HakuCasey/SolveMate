import {
  test as base,
  expect,
  _electron,
  request as requests,
  type ElectronApplication,
} from "@playwright/test";
import { mkdir, readFile } from "node:fs/promises";
import { appendFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { recordChanges } from "../apps/web/src/storage/application-records";

export { expect };
export type {
  Page,
  Locator,
  BrowserContext,
  APIRequestContext,
} from "@playwright/test";
const desktop = process.env.SOLVEMATE_E2E_DESKTOP === "1";
const origin = "http://127.0.0.1:43127";

// 共用业务用例在安装版真实窗口执行。仅将测试代码中的相对 URL 转成完整地址，
// 不改应用请求、页面状态或桌面桥接；Electron launch 本身没有 baseURL 选项。
export const test = base.extend<{ desktopApp: ElectronApplication }>(
  desktop
    ? {
        desktopApp: [
          async ({}, use, testInfo) => {
            const directory = resolve(
              process.env.SOLVEMATE_DESKTOP_TEST_DIR ??
                ".debug-instances/desktop-suite",
              createHash("sha256")
                .update(`${testInfo.testId}:${testInfo.repeatEachIndex}`)
                .digest("hex")
                .slice(0, 16),
            );
            const profile = resolve(directory, "profile");
            await mkdir(resolve(profile, "desktop-session"), {
              recursive: true,
            });
            const application = await _electron.launch({
              executablePath: resolve(
                process.env.SOLVEMATE_DESKTOP_EXECUTABLE ??
                  "apps/desktop/out/mac-arm64/SolveMate.app/Contents/MacOS/SolveMate",
              ),
              args: [
                `--user-data-dir=${profile}`,
                ...(process.env.SOLVEMATE_DESKTOP_TEST_NET_LOG === "1"
                  ? [`--log-net-log=${testInfo.outputPath("network-log.json")}`]
                  : []),
              ],
              env: {
                ...process.env,
                SOLVEMATE_DESKTOP_USER_DIR: resolve(directory, "application"),
              },
              artifactsDir: testInfo.outputPath("electron-artifacts"),
              timeout: 120_000,
            });
            const child = application.process();
            let processLog = "";
            const capture = (chunk: Buffer) => {
              processLog = (processLog + chunk.toString("utf8")).slice(
                -512_000,
              );
              appendFileSync(testInfo.outputPath("desktop-process.log"), chunk);
            };
            child.stdout?.on("data", capture);
            child.stderr?.on("data", capture);
            try {
              const identity = await application.evaluate(({ app }) => ({
                packaged: app.isPackaged,
                version: app.getVersion(),
                userData: app.getPath("userData"),
                sessionData: app.getPath("sessionData"),
              }));
              expect(identity.packaged).toBe(true);
              expect(identity.userData).toBe(profile);
              await testInfo.attach("desktop-identity", {
                body: JSON.stringify(identity),
                contentType: "application/json",
              });
              const page = await application.firstWindow();
              await page.waitForURL(`${origin}/**`, { timeout: 120_000 });
              await page
                .getByRole("navigation", { name: "功能菜单" })
                .waitFor({ timeout: 60_000 });
              if (process.env.SOLVEMATE_DESKTOP_TEST_CONTENT_URL) {
                const api = await requests.newContext({
                  baseURL: origin,
                  extraHTTPHeaders: {
                    "X-SolveMate-Client": "web",
                    Origin: origin,
                  },
                });
                const response = await api.get("/local-api/v1/user/state");
                expect(response.ok()).toBe(true);
                const snapshot = await response.json();
                const next = {
                  ...snapshot.value,
                  settings: {
                    ...snapshot.value.settings,
                    contentServiceUrl:
                      process.env.SOLVEMATE_DESKTOP_TEST_CONTENT_URL,
                  },
                };
                const changes = recordChanges(snapshot.value, next);
                if (changes.length)
                  expect(
                    (
                      await api.put("/local-api/v1/user/records", {
                        data: { storeId: snapshot.storeId, changes },
                      })
                    ).ok(),
                  ).toBe(true);
                await api.dispose();
              }
              if (process.env.SOLVEMATE_DESKTOP_TEST_AI_CONFIG) {
                if (process.env.SOLVEMATE_E2E_REAL_AI !== "1")
                  throw new Error(
                    "Real AI configuration requires explicit test opt-in.",
                  );
                const config = JSON.parse(
                  await readFile(
                    process.env.SOLVEMATE_DESKTOP_TEST_AI_CONFIG,
                    "utf8",
                  ),
                );
                if (!["deepseek-harness", "hermes"].includes(config.provider))
                  throw new Error(
                    "Desktop real tests allow only DSH and Hermes.",
                  );
                const api = await requests.newContext({
                  baseURL: origin,
                  extraHTTPHeaders: {
                    "X-SolveMate-Client": "web",
                    Origin: origin,
                  },
                });
                try {
                  const saved = await api.put("/local-api/v1/settings", {
                    data: { ...config, makeDefault: true },
                  });
                  expect(saved.ok(), await saved.text()).toBe(true);
                } finally {
                  await api.dispose();
                }
              }
              await application
                .context()
                .tracing.start({ screenshots: true, snapshots: true });
              // 桌面首窗先完成数据库初始化，共用用例随后才注入专用页签。
              // 清理本例启动时产生的临时页签，不能携带上一例的 profile 或用户数据。
              await page.evaluate(() => sessionStorage.clear());
              await use(application);
            } finally {
              if (process.env.SOLVEMATE_E2E_REAL_AI === "1") {
                // 专用数据中的完整会话编号和正文作为验收证据保留，不清理 Harness 会话。
                const response = await fetch(
                  `${origin}/local-api/v1/user/state`,
                  {
                    headers: { "X-SolveMate-Client": "web" },
                    signal: AbortSignal.timeout(5000),
                  },
                ).catch(() => null);
                if (response?.ok)
                  await testInfo.attach("real-ai-state", {
                    body: await response.text(),
                    contentType: "application/json",
                  });
              }
              await testInfo.attach("desktop-process-log", {
                body: processLog,
                contentType: "text/plain",
              });
              const page = application.windows()[0];
              if (page && !page.isClosed())
                await page
                  .screenshot({ path: testInfo.outputPath("desktop.png") })
                  .catch(() => {});
              await application
                .context()
                .tracing.stop({ path: testInfo.outputPath("trace.zip") })
                .catch(() => {});
              if (child.exitCode === null) await application.close();
              // 打包的 Python 服务检测父进程退出后自行收尾，下一例不得争用固定端口。
              await expect
                .poll(
                  async () => {
                    try {
                      await fetch(`${origin}/healthz`, {
                        signal: AbortSignal.timeout(500),
                      });
                      return true;
                    } catch {
                      return false;
                    }
                  },
                  { timeout: 20_000 },
                )
                .toBe(false);
            }
          },
          { auto: true, timeout: 160_000 },
        ],
        context: async ({ desktopApp }, use) => {
          await use(desktopApp.context());
        },
        page: async ({ desktopApp }, use) => {
          const page = await desktopApp.firstWindow();
          const goto = page.goto.bind(page);
          page.goto = (url, options) =>
            goto(new URL(url, origin).href, options);
          const api = await requests.newContext({ baseURL: origin });
          Object.defineProperty(page, "request", {
            value: api,
            configurable: true,
          });
          try {
            await use(page);
          } finally {
            await api.dispose();
          }
        },
      }
    : {
        desktopApp: async () => {
          throw new Error(
            "Desktop operations require playwright.desktop.config.ts.",
          );
        },
      },
);
