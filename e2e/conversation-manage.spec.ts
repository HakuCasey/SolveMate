import { test, expect } from "./desktop-fixture";

test("左键选择页签，右键管理指定对话，归档后可直接恢复", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "对话", exact: true }).click();
  const add = page.getByRole("button", { name: "在聊天栏新建对话" });
  const selected = page.getByRole("tab", { selected: true });
  await add.click();
  await expect(selected).toBeVisible();
  const firstId = await selected.getAttribute("id");
  const first = page.locator(`[id="${firstId}"]`);
  const draft = page.getByRole("textbox", { name: "向阅读助手提问" });
  const pendingTitle = (await first.getAttribute("aria-label"))!;
  const firstDraft = `保存后管理对话 ${Date.now()}`;
  await draft.fill(firstDraft);
  await page
    .getByRole("button", { name: `关闭对话：${pendingTitle}`, exact: true })
    .click();
  const saved = page
    .getByRole("region", { name: "会话列表" })
    .getByRole("button")
    .filter({ hasText: firstDraft });
  await saved.click();
  await add.click();
  await expect(first).toHaveAttribute("aria-selected", "false");
  await selected.click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await first.click({ button: "right" });
  await page.getByRole("menuitem", { name: "重命名" }).click();
  const name = page.getByLabel("对话名称", { exact: true });
  const title = `后台页签 ${Date.now()}`;
  await name.fill(title);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(first).toHaveAccessibleName(title);
  await expect(first).toHaveAttribute("aria-selected", "false");
  await first.click();
  await expect(first).toHaveAttribute("aria-selected", "true");
  await first.click({ button: "right" });
  await page.getByRole("menuitem", { name: "归档" }).click();
  const restore = page.getByRole("button", { name: "移回进行中" });
  await expect(restore).toBeVisible();
  await restore.click();
  await expect(restore).toHaveCount(0);
  await expect(first).toHaveAttribute("aria-selected", "true");
});

test("关闭后台或当前页签，保留对话草稿并可从列表重新打开", async ({ page }) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "功能菜单" });
  const conversations = nav.getByRole("button", { name: "对话", exact: true });
  await conversations.click();
  const tabs = page.getByRole("tablist", { name: "对话页签" });
  const selected = tabs.getByRole("tab", { selected: true });
  const add = page.getByRole("button", { name: "在聊天栏新建对话" });
  const draft = page.getByRole("textbox", { name: "向阅读助手提问" });
  const history = page.getByRole("region", { name: "会话列表" });
  const counter = history.getByRole("button", { name: /^进行中/ });
  const initial = await page.request.get("/local-api/v1/user/state", {
    headers: { "X-SolveMate-Client": "web" },
  });
  const initialCount = (
    (await initial.json()).value?.conversations ?? []
  ).filter((item: { status: string }) => item.status === "active").length;
  await expect(counter).toContainText(`${initialCount}/`);
  const titles = [];
  for (let count = 1; count <= 3; count++) {
    await add.click();
    await expect(tabs.getByRole("tab")).toHaveCount(count);
    titles.push((await selected.getAttribute("aria-label"))!);
  }
  const [first, middle, last] = titles;
  await expect(counter).toContainText(`${initialCount}/`);
  const select = (title: string) =>
    tabs.getByRole("tab", { name: title, exact: true }).click();
  const close = (title: string) =>
    tabs
      .getByRole("button", { name: `关闭对话：${title}`, exact: true })
      .click();
  await select(middle);
  const id = (await selected.getAttribute("id"))!.replace(/^chat-tab-/, "");
  const savedDraft = `关闭页签后保留的草稿 ${id}`;
  await draft.fill(savedDraft);
  await expect(counter).toContainText(`${initialCount}/`);
  await close(middle);
  await expect(selected).toHaveAccessibleName(last);
  await expect(draft).toHaveValue("");
  await close(last);
  await expect(selected).toHaveAccessibleName(first);
  await add.click();
  await expect(tabs.getByRole("tab")).toHaveCount(2);
  const newest = (await selected.getAttribute("aria-label"))!;
  await close(first);
  await expect(selected).toHaveAccessibleName(newest);
  await close(newest);
  await expect(tabs.getByRole("tab")).toHaveCount(0);
  await expect(draft).toHaveValue("");
  await expect(counter).toContainText(`${initialCount + 1}/`);

  await nav.getByRole("button", { name: "学科", exact: true }).click();
  await conversations.click();
  await expect(tabs.getByRole("tab")).toHaveCount(0);
  const reopen = history.getByRole("button").filter({ hasText: savedDraft });
  const savedTitle = (await reopen.getAttribute("aria-label"))!;
  await reopen.click();
  await expect(selected).toHaveAttribute("id", `chat-tab-${id}`);
  await expect(draft).toHaveValue(savedDraft);

  // 用本机接口核对关闭时提交的数据，再验证刷新后可以显式找回。
  await expect
    .poll(async () => {
      const response = await page.request.get("/local-api/v1/user/state", {
        headers: { "X-SolveMate-Client": "web" },
      });
      return (await response.json()).value?.drafts?.[`conversation:${id}`]
        ?.text;
    })
    .toBe(savedDraft);
  await close(savedTitle);
  await page.reload();
  await conversations.click();
  await expect(tabs.getByRole("tab")).toHaveCount(0);
  await reopen.click();
  await expect(selected).toHaveAttribute("id", `chat-tab-${id}`);
  await expect(draft).toHaveValue(savedDraft);
});
