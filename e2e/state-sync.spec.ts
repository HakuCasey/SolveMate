import { test, expect, type Page } from "./desktop-fixture";

async function protectData(page: Page) {
  // 本用例只读取正式数据，配置写入由各测试的内存接口接管。
  await page.route("**/local-api/**", async (route) => {
    if (route.request().method() === "GET") return route.continue();
    return route.fulfill({ status: 409, json: { detail: "测试禁止真实写入" } });
  });
}

test("社区目录查询期间刷新本机课程，检查状态仍能结束", async ({ page }) => {
  await protectData(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let catalogs = 0;
  let reads = 0;
  await page.route("**/local-api/v1/user/content", async (route) => {
    reads++;
    await route.fulfill({ json: { versions: [], heads: [] } });
  });
  await page.route("**/catalog.json", async (route) => {
    catalogs++;
    await gate;
    await route.fulfill({
      json: { schema_version: 1, courses: [], tools: [] },
    });
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name: "发现", exact: true })
    .click();
  await page
    .getByRole("region", { name: "发现", exact: true })
    .getByRole("button", { name: "社区内容", exact: true })
    .click();
  await expect.poll(() => catalogs).toBeGreaterThanOrEqual(2);
  const previousReads = reads;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => reads).toBeGreaterThan(previousReads);
  release();
  await expect(
    page
      .getByRole("region", { name: "社区内容" })
      .getByRole("button", { name: "检查更新", exact: true }),
  ).toBeEnabled();
});

test("输出路径保存冲突后读取最新配置，再次操作能够保存", async ({ page }) => {
  await protectData(page);
  let current: string | null = "/tmp/原输出目录";
  let reads = 0;
  const info = () => ({
    output: current ?? "/tmp/默认目录",
    configured: current,
    default: "/tmp/默认目录",
    workspace: "/tmp/工作区",
  });
  await page.route("**/local-api/v1/user/paths", async (route) => {
    if (route.request().method() === "GET") {
      reads++;
      return route.fulfill({ json: info() });
    }
    const body = route.request().postDataJSON();
    if (body.expected !== current)
      return route.fulfill({
        status: 409,
        json: {
          detail: "输出路径已更新，请重新读取。",
          code: "revision_conflict",
        },
      });
    current = body.path;
    return route.fulfill({ json: info() });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "系统设置", exact: true }).click();
  await page.getByRole("button", { name: "通用设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "通用设置" });
  await expect(
    dialog.getByText("/tmp/原输出目录", { exact: true }),
  ).toBeVisible();
  const count = reads;
  current = "/tmp/另一窗口的输出目录";
  await dialog.getByRole("button", { name: "恢复默认", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("输出路径已更新");
  await expect.poll(() => reads).toBeGreaterThan(count);
  await expect(dialog.getByText(current, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "恢复默认", exact: true }).click();
  await expect(
    dialog.getByText("/tmp/默认目录", { exact: true }),
  ).toBeVisible();
  expect(current).toBeNull();
});

test("PDF 标注读取失败必须进入刷新诊断，恢复后可以重新读取", async ({
  page,
}) => {
  await protectData(page);
  let unavailable = true;
  let reads = 0;
  await page.route(
    "**/local-api/v1/materials/*/*/annotations",
    async (route) => {
      reads++;
      return unavailable
        ? route.fulfill({
            status: 503,
            json: { detail: "测试标注服务暂不可用", code: "unavailable" },
          })
        : route.fulfill({ json: { storeId: "test-annotations", items: [] } });
    },
  );
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name: "学科", exact: true })
    .click();
  const library = page.getByRole("region", { name: "学习资料列表" });
  await library.getByRole("button", { name: "C 语言", exact: true }).click();
  await library.getByRole("button", { name: /^C 语言示例教材/ }).click();
  await expect(page.getByRole("button", { name: "重试标注" })).toBeVisible();
  const count = reads;
  await page.waitForTimeout(1100);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => reads).toBeGreaterThan(count);
  await page.getByRole("button", { name: "系统设置", exact: true }).click();
  await page.getByRole("button", { name: /^备份与恢复/ }).click();
  const dialog = page.getByRole("dialog", { name: "备份与恢复" });
  await dialog.getByRole("button", { name: /^诊断/ }).click();
  await expect(dialog).toContainText("测试标注服务暂不可用");
  unavailable = false;
  await dialog
    .getByRole("button", { name: "关闭备份与恢复", exact: true })
    .click();
  await page.getByRole("button", { name: "重试标注" }).click();
  await expect(page.getByRole("button", { name: "重试标注" })).toHaveCount(0);
});

test("用户数据目录首次读取失败后能恢复，刷新不覆盖正在编辑的路径", async ({
  page,
}) => {
  await protectData(page);
  let unavailable = true;
  let current = "/tmp/用户数据";
  let reads = 0;
  await page.route("**/local-api/v1/user/directory", async (route) => {
    reads++;
    return unavailable
      ? route.fulfill({ status: 503, json: { detail: "目录服务暂不可用" } })
      : route.fulfill({
          json: {
            current,
            default: current,
            pending: null,
            error: "",
            configurable: true,
          },
        });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "系统设置", exact: true }).click();
  await page.getByRole("button", { name: /^备份与恢复/ }).click();
  const dialog = page.getByRole("dialog", { name: "备份与恢复" });
  await dialog.getByRole("button", { name: "用户数据", exact: true }).click();
  await expect.poll(() => reads).toBeGreaterThan(0);
  unavailable = false;
  await page.waitForTimeout(1100);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(dialog.getByText(current, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "更改目录", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "更改用户数据目录" });
  await editor.getByLabel("数据文件夹").fill("/tmp/尚未保存的目录");
  current = "/tmp/外部已更改的目录";
  await page.waitForTimeout(1100);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(editor.getByLabel("数据文件夹")).toHaveValue(
    "/tmp/尚未保存的目录",
  );
  await editor.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog.getByText(current, { exact: true })).toBeVisible();
});
