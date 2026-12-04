import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "./desktop-fixture";

// 对应 docs/testing/test-cases.md 中标记为 robustness-2.spec.ts 的用例。
// 样本位于 e2e/fixtures，由 e2e/fixtures/generate.py 生成。

const fixture = (name: string) =>
  path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", name);

async function openFeature(page: Page, name: string) {
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name, exact: true })
    .click();
}

async function openBackup(page: Page) {
  await page.getByRole("button", { name: "系统设置", exact: true }).click();
  await page.getByRole("button", { name: /^备份与恢复/ }).click();
  return page.getByRole("dialog", { name: "备份与恢复", exact: true });
}

test("机器人导入拒绝无效配置，同名导入自动改名（BOT-12、BOT-13）", async ({
  page,
}) => {
  await page.goto("/");
  await openFeature(page, "机器人");
  const region = page.getByRole("region", { name: "机器人配置" });
  const rows = region.getByLabel("机器人列表").locator("button[aria-pressed]");
  const input = region.locator('input[type="file"]');
  const error = region.getByRole("alert");
  await expect(rows.first()).toBeVisible();
  const before = await rows.count();
  test.skip(before > 7, "需要至少 2 个空位用于导入");

  const rejected: [string | { name: string; buffer: Buffer }, string][] = [
    [
      fixture("robot-future-version.json"),
      "此配置文件的版本暂不支持，请更新应用后重试。",
    ],
    [
      fixture("robot-incomplete.json"),
      "配置不完整或字段无效，原有配置未更改。",
    ],
    [
      {
        name: "robot-large.json",
        buffer: Buffer.from(" ".repeat(1024 * 1024 + 1)),
      },
      "配置文件不能超过 1 MB。",
    ],
  ];
  for (const [file, message] of rejected) {
    await input.setInputFiles(
      typeof file === "string"
        ? file
        : { ...file, mimeType: "application/json" },
    );
    await expect(error).toHaveText(message);
    await expect(rows).toHaveCount(before);
  }

  const imported = (name: string) =>
    region.getByRole("button", { name: new RegExp(`^${name}`) });
  const existing = await imported("导入样本教师").count();
  const created: string[] = [];
  await input.setInputFiles(fixture("robot-valid.json"));
  await expect(rows).toHaveCount(before + 1);
  created.push(
    (await region
      .getByLabel("机器人列表")
      .locator('button[aria-pressed="true"]')
      .getAttribute("aria-label"))!,
  );
  await input.setInputFiles(fixture("robot-valid.json"));
  await expect(rows).toHaveCount(before + 2);
  created.push(
    (await region
      .getByLabel("机器人列表")
      .locator('button[aria-pressed="true"]')
      .getAttribute("aria-label"))!,
  );
  await expect(imported("导入样本教师（导入）").first()).toBeVisible();
  await expect(error).toHaveCount(0);

  // 清理本次导入的两个机器人
  for (const name of created) {
    await region
      .getByLabel("机器人列表")
      .getByRole("button", { name, exact: true })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "删除" }).click();
    const confirm = page.getByRole("alertdialog", { name: "删除机器人" });
    await confirm.getByRole("button", { name: "删除机器人" }).click();
    await expect(confirm).toHaveCount(0);
  }
  await expect(rows).toHaveCount(before);
  await expect(imported("导入样本教师")).toHaveCount(existing);
});

test("恢复备份拒绝损坏、外来和不支持的文件（SYS-22）", async ({ page }) => {
  await page.goto("/");
  const dialog = await openBackup(page);
  const input = dialog.locator('input[type="file"]');
  const error = dialog.getByRole("alert");
  const broken = "备份文件无效或已损坏，请重新选择完整的 ZIP 备份。";

  for (const name of ["backup-invalid.zip", "backup-foreign.zip"]) {
    await input.setInputFiles(fixture(name));
    await expect(error).toHaveText(broken);
  }
  await input.setInputFiles({
    name: "empty.zip",
    mimeType: "application/zip",
    buffer: Buffer.alloc(0),
  });
  await expect(error).toHaveText(broken);
  await input.setInputFiles(fixture("backup-future-version.zip"));
  await expect(error).toHaveText(
    "当前版本不支持该备份格式，请使用对应版本恢复。",
  );
  await input.setInputFiles(fixture("not-material.txt"));
  await expect(error).toHaveText("请选择不超过 4 GiB 的 ZIP 备份。");
  await expect(page.getByRole("button", { name: "确认恢复" })).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("更改数据路径校验无效目录，取消不改设置（SYS-24）", async ({ page }) => {
  await page.goto("/");
  const backup = await openBackup(page);
  await backup.getByRole("button", { name: "用户数据", exact: true }).click();
  const change = backup.getByRole("button", { name: "更改目录" });
  const configurable = await expect(change)
    .toBeEnabled({ timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  test.skip(!configurable, "当前环境不允许更改数据路径");
  await expect(backup.getByRole("button", { name: "撤销切换" })).toHaveCount(0);
  await change.click();

  const dialog = page.getByRole("dialog", { name: "更改用户数据目录" });
  const folder = dialog.getByRole("textbox", { name: "数据文件夹" });
  const migrate = dialog.getByRole("checkbox", {
    name: "将现有数据复制到新目录",
  });
  const save = dialog.getByRole("button", { name: "保存路径" });
  const error = dialog.getByRole("alert");

  await folder.fill("");
  await expect(save).toBeDisabled();
  await folder.fill("relative/solvemate-data");
  await save.click();
  await expect(error).toHaveText("请输入完整的文件夹路径。");
  await folder.fill(path.resolve("package.json"));
  await save.click();
  await expect(error).toHaveText("请选择文件夹。");
  await migrate.check();
  await folder.fill(path.resolve("e2e"));
  await save.click();
  await expect(error).toHaveText(
    "迁移需要空文件夹。若要使用已有用户数据，请关闭迁移并选择其数据目录。",
  );

  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(backup.getByRole("button", { name: "撤销切换" })).toHaveCount(0);
});
