import { test, expect } from "./desktop-fixture";
import type { AppData } from "@solvemate/contracts";
import { aiSettings } from "../apps/web/src/ai/fixtures.test-support";
import { mockSameServicePlan } from "./helpers/conversation";

test("从机器人名称选用并配置，设置图标只修改该机器人的默认模型", async ({
  page,
}) => {
  const settings = aiSettings();
  await mockSameServicePlan(page);
  await page.route("**/local-api/v1/settings", (route) =>
    route.fulfill({ json: settings }),
  );
  async function getRecords(): Promise<AppData> {
    const response = await page.request.get("/local-api/v1/user/state", {
      headers: { "X-SolveMate-Client": "web" },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).value;
  }

  await page.goto("/");
  await page.getByRole("button", { name: "对话", exact: true }).click();
  await page.getByRole("button", { name: "新建对话", exact: true }).click();
  const selectedTab = page.getByRole("tab", { selected: true });
  const originalId = (await selectedTab.getAttribute("id"))!.replace(
    /^chat-tab-/,
    "",
  );
  const editor = page.getByRole("textbox", { name: "向阅读助手提问" });
  const draft = `切换机器人前的内容 ${Date.now()}`;
  await editor.fill(draft);
  await page.getByRole("button", { name: /^关闭对话：新对话/ }).click();
  await page
    .getByRole("region", { name: "会话列表" })
    .getByRole("button")
    .filter({ hasText: draft })
    .click();

  const picker = page.getByRole("button", { name: "选择机器人" });
  await expect(picker).toHaveText("通用机器人");
  const triggerBounds = (await picker.boundingBox())!;
  const tabBounds = (await selectedTab.boundingBox())!;
  expect(triggerBounds.x).toBeGreaterThan(tabBounds.x + tabBounds.width);
  await picker.click();
  const menu = page.getByRole("dialog", { name: "机器人列表" });
  await expect(menu).toBeVisible();
  const menuBounds = (await menu.boundingBox())!;
  expect(menuBounds.y).toBeGreaterThanOrEqual(
    triggerBounds.y + triggerBounds.height,
  );
  const original = (await getRecords()).conversations.find(
    ({ id }) => id === originalId,
  );
  expect(original?.aiConfig.modelId).toBe("a");

  const configure = menu.getByRole("button", { name: "配置高数教师的 AI" });
  const target = menu.getByRole("button", { name: "高数教师", exact: true });
  const ai = page.getByRole("dialog", { name: "高数教师 · AI 选择" });
  const model = ai.getByRole("combobox", { name: "模型" });
  const save = ai.getByRole("button", { name: "保存选择" });
  const chooseModel = async (name: string) => {
    await model.click();
    await page.getByRole("option", { name }).click();
    await expect(ai).toBeVisible();
    await save.click();
    await expect(ai).toBeHidden();
  };

  await configure.click();
  await expect(ai).toBeVisible();
  await expect(picker).toHaveText("通用机器人");
  await expect(target).toHaveAttribute("aria-pressed", "false");
  await chooseModel("DeepSeek-V4-Pro");

  const changedRobot = (await getRecords()).robots.find(
    ({ name }) => name === "高数教师",
  );
  expect(changedRobot?.aiDefaults?.modelId).toBe("b");
  await expect(target).toBeVisible();
  await target.click();
  await expect(picker).toHaveText("高数教师");
  await expect(target).toHaveAttribute("aria-pressed", "true");
  await expect(ai).toBeVisible();
  await expect(model).toHaveText("DeepSeek-V4-Pro");
  await expect(page.getByRole("tab")).toHaveCount(2);
  const newId = (await selectedTab.getAttribute("id"))!.replace(
    /^chat-tab-/,
    "",
  );
  expect(newId).not.toBe(originalId);
  await expect(page.getByText("确认切换")).toBeHidden();
  await chooseModel("GLM 5.3");
  await picker.click();
  const newDraft = `高数教师草稿 ${Date.now()}`;
  await editor.fill(newDraft);
  await page
    .getByRole("button", {
      name: `关闭对话：${await selectedTab.getAttribute("aria-label")}`,
      exact: true,
    })
    .click();

  await expect(page.getByRole("tab")).toHaveCount(1);
  const records = await getRecords();
  expect(
    records.robots.find(({ id }) => id === changedRobot?.id)?.aiDefaults
      ?.modelId,
  ).toBe("a");
  expect(records.conversations.find(({ id }) => id === originalId)).toEqual(
    original,
  );
  expect(records.conversations.find(({ id }) => id === newId)).toMatchObject({
    robotId: changedRobot?.id,
    aiConfig: { modelId: "a" },
  });

  await page
    .getByRole("region", { name: "会话列表" })
    .getByRole("button")
    .filter({ hasText: newDraft })
    .click();
  await picker.click();
  await configure.click();
  await chooseModel("DeepSeek-V4-Pro");
  const configured = await getRecords();
  expect(
    configured.robots.find(({ id }) => id === changedRobot?.id)?.aiDefaults
      ?.modelId,
  ).toBe("b");
  expect(
    configured.conversations.find(({ id }) => id === newId)?.aiConfig.modelId,
  ).toBe("a");
  await target.click();
  await expect(model).toHaveText("DeepSeek-V4-Pro");
  await expect(save).toBeEnabled();
  await save.click();
  await expect(ai).toBeHidden();
  expect(
    (await getRecords()).conversations.find(({ id }) => id === newId)?.aiConfig
      .modelId,
  ).toBe("b");
  await expect(page.getByRole("tab")).toHaveCount(2);
});

test("对话页签超出顶栏时，可在下拉列表切换和关闭", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 760 });
  await page.goto("/");
  await page.getByRole("button", { name: "学科", exact: true }).click();
  await page.getByRole("button", { name: /高等数学示例教材/ }).click();
  const toolbar = page
    .getByRole("region", { name: "聊天栏" })
    .locator("header");
  const tabList = toolbar.getByRole("tablist", { name: "对话页签" });
  const add = toolbar.getByRole("button", { name: "在聊天栏新建对话" });
  const picker = toolbar.getByRole("button", { name: "选择机器人" });
  const overflow = toolbar.getByRole("button", { name: "所有已打开的对话" });
  await expect(picker).toBeVisible();
  await expect(overflow).toHaveCount(0);
  const initialHeight = (await toolbar.boundingBox())!.height;
  const titles: string[] = [];
  for (let count = 1; count <= 8; count++) {
    await add.click();
    await expect(tabList.getByRole("tab")).toHaveCount(count);
    titles.push(
      (await tabList
        .getByRole("tab", { selected: true })
        .getAttribute("aria-label"))!,
    );
  }

  const lastTabId = (await tabList
    .getByRole("tab", { selected: true })
    .getAttribute("id"))!.replace(/^chat-tab-/, "");
  const draft = `从下拉列表关闭的草稿 ${Date.now()}`;
  await page.getByRole("textbox", { name: "向阅读助手提问" }).fill(draft);
  await expect(overflow).toBeVisible();
  await expect(tabList).toHaveCSS("scrollbar-width", "auto");
  // 滚动条使用工具栏内的预留空间，溢出时不再改变相邻栏的高度。
  expect((await toolbar.boundingBox())!.height).toBe(initialHeight);
  const [tabBounds, addBounds, pickerBounds] = await Promise.all([
    tabList.getByRole("tab", { selected: true }).boundingBox(),
    add.boundingBox(),
    picker.boundingBox(),
  ]);
  const center = (bounds: { y: number; height: number }) =>
    bounds.y + bounds.height / 2;
  expect(Math.abs(center(tabBounds!) - center(addBounds!))).toBeLessThanOrEqual(
    1,
  );
  expect(
    Math.abs(center(tabBounds!) - center(pickerBounds!)),
  ).toBeLessThanOrEqual(1);
  expect(
    await tabList.evaluate((element) => element.scrollLeft),
  ).toBeGreaterThan(0);

  await overflow.click();
  const menu = page.getByRole("dialog", { name: "已打开的对话列表" });
  for (const title of titles)
    await expect(
      menu.getByRole("button", { name: title, exact: true }),
    ).toBeVisible();
  await expect(
    menu.getByRole("button", { name: titles.at(-1), exact: true }),
  ).toHaveAttribute("aria-current", "true");
  await menu.getByRole("button", { name: titles[0], exact: true }).click();
  await expect(menu).toHaveCount(0);
  await expect(
    tabList.getByRole("tab", { selected: true }),
  ).toHaveAccessibleName(titles[0]);
  await expect
    .poll(() => tabList.evaluate((element) => element.scrollLeft))
    .toBe(0);

  await overflow.click();
  const lastTitle = titles.at(-1)!;
  await menu
    .getByRole("button", { name: `关闭对话：${lastTitle}`, exact: true })
    .click();
  await expect(
    menu.getByRole("button", { name: lastTitle, exact: true }),
  ).toHaveCount(0);
  await expect(
    tabList.getByRole("tab", { selected: true }),
  ).toHaveAccessibleName(titles[0]);
  await expect(tabList.getByRole("tab")).toHaveCount(titles.length - 1);

  const response = await page.request.get("/local-api/v1/user/state", {
    headers: { "X-SolveMate-Client": "web" },
  });
  const records: AppData = (await response.json()).value;
  expect(records.drafts?.[`conversation:${lastTabId}`]?.text).toBe(draft);

  await menu
    .getByRole("button", { name: `关闭对话：${titles[0]}`, exact: true })
    .click();
  await expect(
    tabList.getByRole("tab", { selected: true }),
  ).toHaveAccessibleName(titles[1]);

  await expect(menu).toBeVisible();
  await expect(
    menu.getByRole("button", { name: titles[1], exact: true }),
  ).toHaveAttribute("aria-current", "true");
  await expect(
    menu.getByRole("button", { name: `关闭对话：${titles[1]}`, exact: true }),
  ).toBeFocused();

  await page.setViewportSize({ width: 3200, height: 760 });
  for (const [index, title] of titles.slice(1, -1).entries()) {
    await expect(menu).toBeVisible();
    await menu
      .getByRole("button", { name: `关闭对话：${title}`, exact: true })
      .click();
    await expect(tabList.getByRole("tab")).toHaveCount(
      titles.length - 3 - index,
    );
  }
  await expect(menu).toHaveCount(0);
  await expect(overflow).toHaveCount(0);
  await add.click();
  await expect(overflow).toHaveCount(0);
});
