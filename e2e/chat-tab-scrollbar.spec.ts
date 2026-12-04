import { conversationFixture, mockAiSettings } from "./helpers/conversation";
import { expect, test } from "./desktop-fixture";
import type { AppData } from "@solvemate/contracts";
import { applyRecords } from "../apps/web/src/storage/application-records";

// 无头 Chromium 默认隐藏原生滚动条；本用例需按正常浏览器显示并实际拖动。
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

test("原生滚动条可拖动，操作固定，切换与关闭页签保持一致", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  const response = await page.request.get("/local-api/v1/user/state", {
    headers: { "X-SolveMate-Client": "web" },
  });
  expect(response.ok()).toBe(true);
  const snapshot = (await response.json()) as {
    storeId: string;
    revision: number;
    value: AppData;
  };
  // 使用既有结构构造内存快照；不写个人数据、不调用模型。
  const base = conversationFixture(snapshot.value);
  delete base.research;
  delete base.material;
  delete base.noteId;
  snapshot.value.conversations = Array.from({ length: 8 }, (_, index) => ({
    ...base,
    id: `scrollbar-check-${index}`,
    title: `对话 ${index + 1} · 横向滚动与长标题验收`,
    selection: null,
    status: "active",
    example: false,
    messages: [],
    turns: [],
    binding: null,
    bindings: [],
  }));
  const ids = snapshot.value.conversations.map(({ id }) => id);
  await page.addInitScript((ids) => {
    sessionStorage.setItem(
      "solvemate:conversation-tabs:v1",
      JSON.stringify({ "robot:workspace": { ids, activeId: ids[0] } }),
    );
  }, ids);
  await page.route("**/local-api/v1/user/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/state")) return route.fulfill({ json: snapshot });
    if (path.endsWith("/records")) {
      const changes =
        request.method() === "PUT" ? request.postDataJSON().changes : [];
      if (changes.length) {
        snapshot.value = applyRecords(snapshot.value, changes);
        snapshot.revision++;
      }
      return route.fulfill({
        json: {
          storeId: snapshot.storeId,
          revision: snapshot.revision,
          changes,
        },
      });
    }
    if (request.method() !== "GET")
      return route.fulfill({
        status: 400,
        json: { detail: "该验证不执行真实写入" },
      });
    await route.continue();
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await mockAiSettings(page);
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name: "机器人", exact: true })
    .click();
  const chat = page.getByRole("region", { name: "聊天栏" });
  const header = chat.locator("header");
  const tabs = header.getByRole("tablist", { name: "对话页签" });
  const more = header.getByRole("button", { name: "所有已打开的对话" });
  const add = header.getByRole("button", { name: "在聊天栏新建对话" });
  await expect(tabs.getByRole("tab")).toHaveCount(8);
  await expect(header).toHaveAttribute("data-tabs-overflow", "true");
  await expect(tabs).toHaveCSS("scrollbar-width", "auto");
  await chat.locator("textarea").fill("拖动期间保留的输入");
  const initialHeight = (await header.boundingBox())!.height;
  // 中间编辑栏与右侧对话栏使用同一高度，滚动条出现与消失均不改变底线。
  const peerHeaders = () =>
    page.locator("header").evaluateAll((nodes) =>
      nodes
        .filter((node) => node.getBoundingClientRect().width > 0)
        .map((node) => ({
          top: node.getBoundingClientRect().top,
          bottom: node.getBoundingClientRect().bottom,
        })),
    );
  const chatBounds = (await header.boundingBox())!;
  const peers = (await peerHeaders()).filter(
    (item) => Math.abs(item.top - chatBounds.y) < 1,
  );
  expect(peers.length).toBeGreaterThan(1);
  for (const item of peers)
    expect(item.bottom).toBeCloseTo(chatBounds.y + initialHeight, 0);
  const fixed = await add.boundingBox();
  const firstTabHeight = (await tabs.getByRole("tab").first().boundingBox())!
    .height;
  const bounds = (await tabs.boundingBox())!;
  // 直接拖动浏览器原生滑块，而非通过脚本设置 scrollLeft。
  await page.mouse.move(bounds.x + 10, bounds.y + bounds.height - 3);
  await page.mouse.down();
  await page.mouse.move(
    bounds.x + bounds.width - 8,
    bounds.y + bounds.height - 3,
    { steps: 12 },
  );
  await page.mouse.up();
  await expect
    .poll(() => tabs.evaluate((node) => node.scrollLeft))
    .toBeGreaterThan(100);
  await expect(tabs.getByRole("tab", { selected: true })).toHaveAttribute(
    "id",
    `chat-tab-${ids[0]}`,
  );
  await expect(chat.locator("textarea")).toHaveValue("拖动期间保留的输入");
  expect(await add.boundingBox()).toEqual(fixed);
  await more.click();
  const menu = page.getByRole("dialog", { name: "已打开的对话列表" });
  await menu
    .getByRole("button", {
      name: snapshot.value.conversations[7].title,
      exact: true,
    })
    .click();
  const selected = tabs.getByRole("tab", { selected: true });
  const visible = (await tabs.boundingBox())!,
    last = (await selected.boundingBox())!;
  expect(last.x + last.width).toBeLessThanOrEqual(
    visible.x + visible.width + 1,
  );
  await page.screenshot({ path: "test-results/chat-tab-scrollbar.png" });
  await page.setViewportSize({ width: 1000, height: 700 });
  await expect(more).toBeVisible();
  expect((await header.boundingBox())!.height).toBe(initialHeight);
  expect((await selected.boundingBox())!.height).toBe(firstTabHeight);
  await more.click();
  for (let index = 0; index < 7; index++) {
    await menu
      .getByRole("button", {
        name: `关闭对话：${snapshot.value.conversations[index].title}`,
        exact: true,
      })
      .click();
    await expect(menu).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1800, height: 800 });
  await expect(more).toHaveCount(0);
  await expect(header).not.toHaveAttribute("data-tabs-overflow", "true");
  expect((await header.boundingBox())!.height).toBe(initialHeight);
  expect((await selected.boundingBox())!.height).toBe(firstTabHeight);
  await selected.focus();
  await page.keyboard.press("Home");
  await expect(selected).toBeFocused();
  expect(errors).toEqual([]);
});
