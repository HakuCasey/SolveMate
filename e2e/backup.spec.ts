import { test, expect } from "./desktop-fixture";

test("备份与恢复使用顶部导航和统一的操作行", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/");
  await page.getByRole("button", { name: "系统设置", exact: true }).click();
  await page.getByRole("button", { name: "备份与恢复", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: "备份与恢复", exact: true });
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("heading", { name: "导出备份" })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "恢复备份" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "备份文件", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  const labels = ["备份文件", "用户数据", "诊断"];
  const positions = await Promise.all(
    labels.map(async (name) =>
      dialog.getByRole("button", { name, exact: true }).boundingBox(),
    ),
  );
  expect(positions.map((position) => position?.y)).toEqual(
    labels.map(() => positions[0]?.y),
  );
  await page.getByRole("button", { name: "用户数据", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "用户数据目录" }),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "更改目录" })).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "加载用户数据" }),
  ).toBeVisible();
  await expect(page.getByText("导出备份", { exact: true })).toBeHidden();
  await page.getByRole("button", { name: "诊断", exact: true }).click();
  const diagnostics = dialog.getByRole("region", { name: "诊断", exact: true });
  const check = diagnostics.getByRole("button", { name: "检查本机数据" });
  const status = diagnostics.getByRole("status");
  await expect(status).toHaveCount(0);
  await page.route("**/local-api/v1/user/diagnostics", (route) =>
    route.fulfill({ status: 503, json: { detail: "Unavailable." } }),
  );
  await check.click();
  await expect(status).toContainText("无法取得本机检查结果");
  await page.unroute("**/local-api/v1/user/diagnostics");
  await check.click();
  await expect(status).toContainText("用户数据库和 AI 会话库检查通过。");
  await expect(
    diagnostics.getByRole("button", { name: "导出诊断日志" }),
  ).toBeVisible();
});

test("导出备份打开导出窗口", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/");
  await page.getByRole("button", { name: "系统设置", exact: true }).click();
  await page.getByRole("button", { name: "备份与恢复", exact: true }).click();
  await page.getByRole("button", { name: "导出", exact: true }).click();

  await expect(page.getByText("保存位置")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "确认", exact: true }),
  ).toBeVisible();
});

test("选择备份后先显示确认信息，取消返回备份文件", async ({ page }) => {
  await page.route("**/local-api/v1/user/backups/inspect", (route) =>
    route.fulfill({
      json: {
        token: "backup-preview-test",
        createdAt: "2026-12-02T00:00:00Z",
        files: 3,
        bytes: 4096,
      },
    }),
  );
  await page.route(
    "**/local-api/v1/user/backups/backup-preview-test",
    (route) => route.fulfill({ status: 204 }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "系统设置", exact: true }).click();
  await page.getByRole("button", { name: "备份与恢复", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "备份与恢复", exact: true });
  const select = dialog.getByRole("button", { name: "选择文件", exact: true });
  const chooser = page.waitForEvent("filechooser");
  await select.click();
  await (
    await chooser
  ).setFiles({
    name: "测试备份.zip",
    mimeType: "application/zip",
    buffer: Buffer.from("mock archive"),
  });
  await expect(dialog.getByText("测试备份.zip", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "确认恢复" })).toBeVisible();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(select).toBeVisible();
  await expect(dialog.getByRole("button", { name: "确认恢复" })).toHaveCount(0);
});
