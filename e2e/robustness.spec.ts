import { test, expect, type Page } from "./desktop-fixture";

// 对应 docs/testing/test-cases.md 中标记为 robustness.spec.ts 的用例。
// 隔离实例的数据跨次保留，测试数据统一使用带时间戳的唯一名称并在结束时清理。

function unique(prefix: string) {
  return `${prefix}${Date.now().toString(36)}`;
}

async function openFeature(page: Page, name: string) {
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name, exact: true })
    .click();
}

test("学科新增、重命名、删除的校验与取消（SUB-01~08）", async ({ page }) => {
  await page.goto("/");
  await openFeature(page, "学科");
  const subjects = page.getByRole("navigation", { name: "学科" });
  const create = page.getByRole("dialog", { name: "新增学科" });
  const name = create.getByLabel("学科名称");
  const save = create.getByRole("button", { name: "保存", exact: true });
  const subject = unique("校验学科");

  await subjects.getByRole("button", { name: "新增学科" }).click();
  await expect(save).toBeDisabled();
  await name.fill("   ");
  await expect(save).toBeDisabled();

  await name.fill("未分类");
  await save.click();
  await expect(create.getByRole("alert")).toHaveText(
    "“未分类”是系统分类，请使用其他名称。",
  );
  await name.fill("长".repeat(41));
  await save.click();
  await expect(create.getByRole("alert")).toHaveText(
    "学科名称须为 1–40 个字符。",
  );

  // 取消不应创建任何学科
  await name.fill(subject);
  await create.getByRole("button", { name: "取消", exact: true }).click();
  await expect(create).toHaveCount(0);
  await expect(
    subjects.getByRole("button", { name: subject, exact: true }),
  ).toHaveCount(0);

  await subjects.getByRole("button", { name: "新增学科" }).click();
  await name.fill(`  ${subject}  `);
  await save.click();
  await expect(create).toHaveCount(0);
  const row = subjects.getByRole("button", { name: subject, exact: true });
  await expect(row).toBeVisible();

  // 同名比较忽略大小写与多余空白
  await subjects.getByRole("button", { name: "新增学科" }).click();
  await name.fill(` ${subject.toUpperCase()} `);
  await save.click();
  await expect(create.getByRole("alert")).toHaveText(
    "已有同名学科，请使用其他名称。",
  );
  await page.keyboard.press("Escape");
  await expect(create).toHaveCount(0);

  const renamed = `${subject}改`;
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "重命名" }).click();
  const rename = page.getByRole("dialog", { name: "重命名学科" });
  await expect(rename.getByLabel("学科名称")).toHaveValue(subject);
  await rename.getByLabel("学科名称").fill(renamed);
  await rename.getByRole("button", { name: "保存", exact: true }).click();
  const renamedRow = subjects.getByRole("button", {
    name: renamed,
    exact: true,
  });
  await expect(renamedRow).toBeVisible();

  await renamedRow.click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除" }).click();
  const remove = page.getByRole("alertdialog", { name: "删除学科" });
  await remove.getByRole("button", { name: "取消", exact: true }).click();
  await expect(remove).toHaveCount(0);
  await expect(renamedRow).toBeVisible();

  await renamedRow.click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除" }).click();
  await remove.getByRole("button", { name: "确认删除" }).click();
  // 列表会先乐观更新，对话框在保存成功后才关闭
  await expect(remove).toHaveCount(0);
  await expect(renamedRow).toHaveCount(0);
  await page.reload();
  await openFeature(page, "学科");
  await expect(
    page
      .getByRole("navigation", { name: "学科" })
      .getByRole("button", { name: renamed, exact: true }),
  ).toHaveCount(0);
});

test("上传对话框拒绝不支持的格式与空文件（UPL-02~05）", async ({ page }) => {
  await page.goto("/");
  await openFeature(page, "学科");
  await page.getByRole("button", { name: "上传资料", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "上传资料" });
  const next = dialog.getByRole("button", { name: "下一步" });
  const files = dialog.getByRole("list", { name: "待上传文件" });
  await expect(next).toBeDisabled();

  await dialog.locator('input[type="file"]').setInputFiles([
    {
      name: "笔记.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("不是资料"),
    },
    { name: "空白.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(0) },
  ]);
  await expect(
    files.getByText("请上传 PDF、PPTX、JPEG、PNG 或 WebP。"),
  ).toBeVisible();
  await expect(files.getByText("文件为空，请重新选择。")).toBeVisible();
  await expect(next).toBeDisabled();

  await dialog.getByRole("button", { name: "移除文件：笔记.txt" }).click();
  await expect(next).toBeDisabled();
  await dialog.getByRole("button", { name: "移除文件：空白.pdf" }).click();
  await expect(files.getByRole("listitem")).toHaveCount(0);
  await expect(next).toBeDisabled();

  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("笔记本名称校验，“未分类”不可改名或删除（NOTE-01~06）", async ({
  page,
}) => {
  await page.goto("/");
  await openFeature(page, "笔记");
  const books = page.getByRole("navigation", { name: "笔记本" });
  const dialog = page.getByRole("dialog", { name: "新建笔记本" });
  const name = dialog.getByRole("textbox", { name: "名称" });
  const create = dialog.getByRole("button", { name: "创建", exact: true });
  const book = unique("校验本");

  await books.getByRole("button", { name: "新建笔记本" }).click();
  await expect(create).toBeDisabled();
  await name.fill("  ");
  await expect(create).toBeDisabled();
  await name.fill(book);
  await create.click();
  await expect(dialog).toHaveCount(0);
  const row = books.getByRole("button", { name: book, exact: true });
  await expect(row).toHaveAttribute("aria-pressed", "true");

  await books.getByRole("button", { name: "新建笔记本" }).click();
  await name.fill(book.toUpperCase());
  await create.click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "已有同名笔记本，请使用其他名称。",
  );
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  await books
    .getByRole("button", { name: "未分类", exact: true })
    .click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "重命名" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await expect(page.getByRole("menuitem", { name: "删除" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await page.keyboard.press("Escape");

  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除" }).click();
  const remove = page.getByRole("alertdialog", { name: "删除笔记本" });
  await expect(remove).toBeVisible();
  await remove.getByRole("button", { name: "取消", exact: true }).click();
  await expect(row).toBeVisible();

  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除" }).click();
  await remove.getByRole("button", { name: /删除/ }).last().click();
  await expect(row).toHaveCount(0);
});

test("机器人重名不能保存，取消修改后恢复（BOT-03~06）", async ({ page }) => {
  await page.goto("/");
  await openFeature(page, "机器人");
  const pane = page.getByRole("region", { name: "机器人配置" });
  const list = pane.getByLabel("机器人列表");
  const add = pane.getByRole("button", { name: "新建机器人" });
  test.skip(await add.isDisabled(), "机器人已达上限，无法新建");

  const robots = list.locator('button[aria-pressed="false"]');
  const existing = await robots.first().getAttribute("aria-label");
  const before = await list.locator("button[aria-pressed]").count();
  await add.click();
  await expect(list.locator("button[aria-pressed]")).toHaveCount(before + 1);
  const selected = list.locator('button[aria-pressed="true"]');
  const created = (await selected.getAttribute("aria-label"))!;
  expect(created).not.toBe(existing);
  const nameInput = pane.getByRole("textbox", { name: "名称" });
  await expect(nameInput).toHaveValue(created);

  await nameInput.fill(existing!);
  await pane.getByRole("button", { name: "保存", exact: true }).click();
  await expect(pane.getByRole("alert").first()).toHaveText(
    "命名重复，请重新命名。",
  );
  await expect(nameInput).toHaveAttribute("aria-invalid", "true");

  await pane.getByRole("button", { name: "取消修改" }).click();
  await expect(nameInput).toHaveValue(created);

  await list
    .getByRole("button", { name: created, exact: true })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除" }).click();
  const remove = page.getByRole("alertdialog", { name: "删除机器人" });
  await remove.getByRole("button", { name: "删除机器人" }).click();
  await expect(
    list.getByRole("button", { name: created, exact: true }),
  ).toHaveCount(0);
});

test("机器人导入无效配置文件时提示且列表不变（BOT-10~11）", async ({
  page,
}) => {
  await page.goto("/");
  await openFeature(page, "机器人");
  const pane = page.getByRole("region", { name: "机器人配置" });
  const input = pane.locator('input[type="file"][accept*=".json"]');
  const rows = pane.getByLabel("机器人列表").getByRole("button");
  const before = await rows.count();

  await input.setInputFiles({
    name: "坏文件.json",
    mimeType: "application/json",
    buffer: Buffer.from("{不是 JSON"),
  });
  await expect(pane.getByRole("alert")).toHaveText(
    "文件不是有效的 JSON，请重新选择导出的配置文件。",
  );
  await input.setInputFiles({
    name: "其他.json",
    mimeType: "application/json",
    buffer: Buffer.from('{"hello":"world"}'),
  });
  await expect(pane.getByRole("alert")).toHaveText(
    "请选择通过“导出配置”生成的 JSON 文件。",
  );
  await expect(rows).toHaveCount(before);
});

test("聊天栏空白内容不能提问，标签不能为空白（CHAT-02、CONV-08）", async ({
  page,
}) => {
  await page.goto("/");
  await openFeature(page, "对话");
  await page.getByRole("button", { name: "在聊天栏新建对话" }).click();
  const input = page.getByRole("textbox", { name: "向阅读助手提问" });
  const ask = page.getByRole("button", { name: "提问", exact: true });
  await expect(ask).toBeDisabled();
  await input.fill("   \n\t  ");
  await expect(ask).toBeDisabled();
  await input.press("Enter");
  await expect(page.locator("[data-message-content]")).toHaveCount(0);

  const draft = unique("标签校验");
  await input.fill(draft);
  await expect(ask).toBeEnabled();
  // 未保存的新页签没有管理菜单；关闭后草稿保存为对话，再从会话列表管理
  const tab = page
    .getByRole("tablist", { name: "对话页签" })
    .getByRole("tab", { selected: true });
  const pending = (await tab.getAttribute("aria-label"))!;
  await page
    .getByRole("button", { name: `关闭对话：${pending}`, exact: true })
    .click();
  const saved = page
    .getByRole("region", { name: "会话列表" })
    .getByRole("button")
    .filter({ hasText: draft });
  await saved.click({ button: "right" });
  await page.getByRole("menuitem", { name: "标签" }).click();
  const panel = page.getByRole("dialog", { name: "标签", exact: true });
  await panel.getByRole("button", { name: "自定义标签" }).click();
  await panel.getByLabel("标签名称").fill("   ");
  await panel.getByRole("button", { name: "保存标签" }).click();
  await expect(panel.getByRole("alert")).toHaveText("请输入标签名称。");
  await expect(panel.getByLabel("标签名称")).toHaveAttribute("maxlength", "24");
  await page.keyboard.press("Escape");

  await saved.click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除" }).click();
  const remove = page.getByRole("alertdialog", { name: "删除对话" });
  await remove.getByRole("button", { name: "删除对话" }).click();
  await expect(remove).toHaveCount(0);
  await expect(saved).toHaveCount(0);
});

test("快速连续切换白天/夜间模式，刷新后保留最后一次选择（SYS-12）", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "系统设置", exact: true }).click();
  await page.getByText("显示设置", { exact: true }).click();
  const light = page.getByRole("button", { name: "白天模式" });
  const dark = page.getByRole("button", { name: "夜间模式" });
  const original = (await dark.getAttribute("aria-pressed")) === "true";

  for (let i = 0; i < 5; i++) {
    await dark.click();
    await light.click();
  }
  await dark.click();
  await expect(dark).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");

  // 等待设置写入本机服务后再刷新
  await expect
    .poll(async () => {
      const response = await page.request.get("/local-api/v1/user/state", {
        headers: { "X-SolveMate-Client": "web" },
      });
      return (await response.json()).value.settings.appearance;
    })
    .toBe("dark");
  await page.reload();
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");

  if (!original) {
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await page.getByText("显示设置", { exact: true }).click();
    await page.getByRole("button", { name: "白天模式" }).click();
  }
});
