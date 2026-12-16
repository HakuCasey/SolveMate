import {
  test as base,
  expect,
  _electron,
  request as requests,
  type ElectronApplication,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { appendFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { recordChanges } from "../apps/web/src/storage/application-records";

export { expect, _electron };
export type {
  Page,
  Locator,
  BrowserContext,
  APIRequestContext,
  ElectronApplication,
} from "@playwright/test";
export const desktop = process.env.SOLVEMATE_E2E_DESKTOP === "1";
const rawOrigin = desktop
  ? "http://127.0.0.1:43127"
  : (process.env.SOLVEMATE_E2E_BASE_URL ?? "http://127.0.0.1:4174");
export const origin = (() => {
  try {
    return new URL(rawOrigin).origin;
  } catch {
    return rawOrigin.replace(/\/+$/, "");
  }
})();
export function isOfficialWebOrigin(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return (
      parsed.port === "4173" &&
      ["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsed.hostname)
    );
  } catch {
    return true;
  }
}
// 共用用例在网页版会写入大量用户数据，只允许显式声明且非 4173 的独立实例。
export const writableInstance =
  desktop ||
  (process.env.SOLVEMATE_E2E_ISOLATED === "1" && !isOfficialWebOrigin(origin));

/** 每次执行使用新的目录；用例内部的重启复用返回路径。 */
export async function createDesktopTestDirectory(info: TestInfo) {
  const root = resolve(
    process.env.SOLVEMATE_DESKTOP_TEST_DIR ?? ".debug-instances/desktop-suite",
  );
  await mkdir(root, { recursive: true });
  const prefix = createHash("sha256")
    .update(`${info.testId}:${info.repeatEachIndex}`)
    .digest("hex")
    .slice(0, 16);
  const directory = await mkdtemp(resolve(root, `${prefix}-`));
  await info.attach("desktop-test-directory", {
    body: directory,
    contentType: "text/plain",
  });
  return directory;
}

/** 读取已初始化的用户状态；全新数据目录尚未生成初始状态时先打开应用完成初始化。 */
export async function fetchInitializedState(
  page: Page,
  headers: Record<string, string>,
) {
  let response = await page.request.get("/local-api/v1/user/state", {
    headers,
  });
  let snapshot = response.ok() ? await response.json() : { value: null };
  if (snapshot.value === null) {
    // Web 用临时页初始化存储，不把默认页签和计时器带入被测页面。
    // 安装版的首窗由 Electron 管理，继续使用已有窗口。
    const bootstrap = desktop ? page : await page.context().newPage();
    try {
      await bootstrap.goto(`${origin}/`);
      await expect
        .poll(async () => {
          response = await page.request.get("/local-api/v1/user/state", {
            headers,
          });
          if (!response.ok()) return false;
          snapshot = await response.json();
          return snapshot.value !== null;
        })
        .toBe(true);
    } finally {
      if (bootstrap !== page) await bootstrap.close();
    }
  }
  return snapshot;
}

// 共用业务用例在安装版真实窗口执行。仅将测试代码中的相对 URL 转成完整地址，
// 不改应用请求、页面状态或桌面桥接；Electron launch 本身没有 baseURL 选项。
// 网页版运行同一批用例；请求 desktopApp 的用例只属于安装版，自动跳过。
// nativeApp 供共用用例在安装版中调整真实窗口，网页版为 null。
export const test = base.extend<{
  launchDesktopApp: boolean;
  desktopApp: ElectronApplication;
  nativeApp: ElectronApplication | null;
}>(
  desktop
    ? {
        launchDesktopApp: [true, { option: true }],
        desktopApp: [
          async ({ launchDesktopApp }, use, testInfo) => {
            if (!launchDesktopApp) {
              await use(undefined as never);
              return;
            }
            const directory = await createDesktopTestDirectory(testInfo);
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
        nativeApp: async ({ desktopApp }, use) => {
          await use(desktopApp);
        },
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
        launchDesktopApp: [true, { option: true }],
        desktopApp: async ({}, use, testInfo) => {
          testInfo.skip(true, "需要桌面安装版窗口");
          await use(undefined as never);
        },
        nativeApp: async ({}, use) => {
          await use(null);
        },
        page: async ({ page }, use) => {
          // 与桌面首窗一致，隔离实例先完成初始数据准备，测试才能读取并构造业务对象。
          if (writableInstance)
            await fetchInitializedState(page, { "X-SolveMate-Client": "web" });
          await use(page);
        },
      },
);

/** 安装版调整真实 BrowserWindow，网页版调整浏览器视口。 */
export async function resizeWindow(
  page: Page,
  app: ElectronApplication | null,
  width: number,
  height: number,
) {
  if (!app) return page.setViewportSize({ width, height });
  await app.evaluate(
    ({ BrowserWindow }, size) =>
      BrowserWindow.getAllWindows()[0].setContentSize(size[0], size[1]),
    [width, height],
  );
}

/** 安装版新开应用窗口，网页版新开同一浏览器上下文中的标签页。 */
export async function openSecondWindow(
  page: Page,
  app: ElectronApplication | null,
): Promise<Page> {
  if (!app) {
    const second = await page.context().newPage();
    await second.goto(origin);
    return second;
  }
  const ready = app.waitForEvent("window");
  await app.evaluate(async ({ BrowserWindow }, url) => {
    const second = new BrowserWindow({
      width: 1280,
      height: 800,
      webPreferences: { contextIsolation: true, sandbox: true },
    });
    await second.loadURL(url);
  }, `${origin}/`);
  return ready;
}

/** 内存数据用例没有对应的本机目录，同样隔离窗口连接，避免占用真实对象。 */
export async function mockMemoryWindow(page: Page) {
  await page.routeWebSocket("**/local-api/v1/user/window", (socket) => {
    socket.onMessage((raw) => {
      const { sequence } = JSON.parse(raw.toString());
      socket.send(
        JSON.stringify({ sequence, token: "memory-window", busy: [] }),
      );
    });
  });
}
