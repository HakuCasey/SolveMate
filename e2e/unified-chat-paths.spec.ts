import { conversationFixture, mockAiSettings } from "./helpers/conversation";
import { test, expect, type Page } from "@playwright/test";
import { applyRecords } from "../apps/web/src/storage/application-records";
import type { AppData } from "@solvemate/contracts";
import pptSkill from "../packages/contracts/ppt-generation.json" with { type: "json" };

// 使用 4173 的应用与本机快照，写入和模型请求在本用例内拦截，不调用真实模型。
async function setup(page: Page) {
  const response = await page.request.get("/local-api/v1/user/state", {
    headers: { "X-SolveMate-Client": "web" },
  });
  expect(response.ok()).toBe(true);
  const snapshot = (await response.json()) as {
    storeId: string;
    revision: number;
    value: AppData;
  };
  const base = conversationFixture(snapshot.value);
  delete base.research;
  delete base.material;
  delete base.noteId;
  base.id = "ui-paths-validation";
  base.selection = null;
  base.title = "链接与普通对话验证";
  base.status = "active";
  base.example = false;
  base.messages = [
    { id: "ui-user", role: "user", content: "展示文件" },
    {
      id: "ui-assistant",
      role: "assistant",
      content:
        "[网页](https://example.org/report)\n\n[输出文件](file:///tmp/result.pdf)\n\n`./output/result.pdf`",
    },
  ];
  base.turns = [];
  base.binding = null;
  base.bindings = [];
  snapshot.value.conversations = [base];
  // 技能切换用固定夹具，不依赖个人技能是否已修改、重命名或删除。
  snapshot.value.skillDrafts = {};
  snapshot.value.questionResearch = {
    source: null,
    conversationId: null,
    skills: [{ ...pptSkill, source: "user" }],
    selectedSkillId: null,
  };
  const opened: Record<string, unknown>[] = [];
  const resolved: Record<string, unknown>[] = [];
  let path = "/tmp/default-output";
  let configured: string | null = null;
  let failOpen = false;
  await page.route("**/local-api/v1/user/**", async (route) => {
    const request = route.request(),
      url = new URL(request.url()).pathname;
    if (url.endsWith("/state")) return route.fulfill({ json: snapshot });
    if (url.endsWith("/records")) {
      const changes =
        request.method() === "PUT" ? request.postDataJSON().changes : [];
      if (request.method() === "PUT") {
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
    if (url.includes("/send-queue/"))
      return route.fulfill({
        json: {
          paused: true,
          items: [
            {
              id: "q1",
              revision: 1,
              submitted: 1,
              text: "第一条排队消息",
              references: [],
              readingContext: null,
            },
            {
              id: "q2",
              revision: 1,
              submitted: 2,
              text: "第二条排队消息",
              references: [],
              readingContext: null,
            },
          ],
        },
      });
    if (url.endsWith("/paths/choose")) {
      expect(request.headers()["content-type"]).toBe("application/json");
      return route.fulfill({ json: { path: "/tmp/中文 文件夹" } });
    }
    if (url.endsWith("/paths/resolve")) {
      resolved.push(request.postDataJSON());
      return route.fulfill({ json: { path: "/tmp/结果%20 文件.pptx" } });
    }
    if (url.endsWith("/paths")) {
      if (request.method() === "PUT") {
        configured = request.postDataJSON().path;
        path = configured ?? "/tmp/default-output";
      }
      return route.fulfill({
        json: {
          output: path,
          configured,
          default: "/tmp/default-output",
          workspace: "/tmp/original-workspace",
        },
      });
    }
    if (url.endsWith("/open")) {
      opened.push(request.postDataJSON());
      return route.fulfill(
        failOpen
          ? {
              status: 422,
              json: { detail: "文件或文件夹已不存在，请确认是否移动或删除。" },
            }
          : { json: { opened: true } },
      );
    }
    if (request.method() !== "GET")
      return route.fulfill({
        status: 400,
        json: { detail: "该验证不提交真实用户修改" },
      });
    await route.continue();
  });
  await page.route("**/local-api/v1/turns", (route) =>
    route.fulfill({ status: 400, json: { detail: "该验证不调用模型" } }),
  );
  await mockAiSettings(page);
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name: "机器人", exact: true })
    .click();
  return {
    opened,
    resolved,
    fail: (value = true) => {
      failOpen = value;
    },
    chat: page.getByRole("region", { name: "聊天栏" }),
  };
}

test("设置弹窗保持一致，路径保存、重开、只读与社区页签", async ({ page }) => {
  test.setTimeout(60_000);
  const { opened } = await setup(page);
  async function open(name: string) {
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await page.getByRole("button", { name, exact: true }).click();
  }
  await open("通用设置");
  let dialog = page.getByRole("dialog", { name: "通用设置", exact: true });
  await expect(dialog).toContainText("/tmp/default-output");
  await dialog.getByRole("button", { name: "选择文件夹", exact: true }).click();
  await expect(dialog).toContainText("/tmp/中文 文件夹");
  await dialog.getByRole("button", { name: "工作区路径", exact: true }).click();
  await expect(dialog).toContainText("/tmp/original-workspace");
  await expect(
    dialog.getByRole("button", { name: "选择文件夹", exact: true }),
  ).toHaveCount(0);
  await expect(dialog).toContainText("只读");
  await dialog
    .getByRole("button", { name: "关闭通用设置", exact: true })
    .click();
  await open("通用设置");
  dialog = page.getByRole("dialog", { name: "通用设置", exact: true });
  await expect(dialog).toContainText("/tmp/中文 文件夹");
  await page.screenshot({ path: "test-results/general-settings.png" });
  await dialog.getByRole("button", { name: "恢复默认", exact: true }).click();
  await expect(dialog).toContainText("/tmp/default-output");
  await dialog
    .getByRole("button", { name: "关闭通用设置", exact: true })
    .click();
  await page.getByRole("button", { name: "系统设置", exact: true }).click();
  const menu = page.getByRole("dialog", { name: "系统设置选项" });
  await expect(
    menu.getByRole("button", { name: "社区内容", exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name: "发现", exact: true })
    .click();
  const content = page.getByRole("region", { name: "社区内容", exact: true });
  await expect(
    content.getByRole("button", { name: "检查更新", exact: true }),
  ).toBeVisible();
  await content.getByRole("button", { name: "社区设置", exact: true }).click();
  const community = page.getByRole("dialog", { name: "社区内容", exact: true });
  await expect(community.getByLabel("服务地址")).toBeVisible();
  await expect(
    community.getByRole("button", { name: "浏览社区内容" }),
  ).toHaveCount(0);
  const address = community.getByLabel("服务地址");
  const initial = await address.inputValue();
  const replacement = "http://localhost:8000/api/v1";
  await address.fill("invalid-url");
  await community.getByRole("button", { name: "保存", exact: true }).click();
  await expect(community.getByRole("alert")).toBeVisible();
  await address.fill(replacement);
  await page.route("**/local-api/v1/user/records", async (route) => {
    if (route.request().method() === "PUT")
      return route.fulfill({ status: 503, json: { detail: "验证保存失败" } });
    return route.fallback();
  });
  await community.getByRole("button", { name: "保存", exact: true }).click();
  await expect(community.getByRole("alert")).toBeVisible();
  await expect(address).toHaveValue(replacement);
  await page.unroute("**/local-api/v1/user/records");
  await community.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    community.getByRole("button", { name: "保存", exact: true }),
  ).toBeDisabled();
  await community
    .getByRole("button", { name: "关闭社区内容", exact: true })
    .click();
  await page.reload();
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name: "发现", exact: true })
    .click();
  await expect(content).not.toContainText("系统设置 → 社区内容");
  await content.getByRole("button", { name: "社区设置", exact: true }).click();
  await expect(address).toHaveValue(replacement);
  await community
    .getByRole("button", { name: "恢复默认", exact: true })
    .click();
  await expect(address).not.toHaveValue(replacement);
  await address.fill(initial);
  await community.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    community.getByRole("button", { name: "保存", exact: true }),
  ).toBeDisabled();
  await address.fill(replacement);
  page.once("dialog", (dialog) => dialog.dismiss());
  await community
    .getByRole("button", { name: "关闭社区内容", exact: true })
    .click();
  await expect(address).toHaveValue(replacement);
  page.once("dialog", (dialog) => dialog.accept());
  await community
    .getByRole("button", { name: "关闭社区内容", exact: true })
    .click();
  await content.getByRole("button", { name: "社区设置", exact: true }).click();
  await expect(address).toHaveValue(initial);
  await page.screenshot({
    path: "test-results/community-settings-address.png",
  });
  await community
    .getByRole("button", { name: "软件官网", exact: true })
    .click();
  await community
    .getByRole("button", { name: "打开官网", exact: true })
    .click();
  expect(opened.at(-1)?.target).toBe("https://hakucasey.github.io/SolveMate/");
  await page.screenshot({ path: "test-results/community-settings.png" });
  await page.setViewportSize({ width: 900, height: 700 });
  await expect(
    community.getByRole("button", { name: "打开官网", exact: true }),
  ).toBeVisible();
  const bounds = await community.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(900);
  await page.screenshot({ path: "test-results/community-settings-narrow.png" });
});

test("编辑对象不切换普通对话，队列圆角覆盖，回复链接共用打开接口", async ({
  page,
}) => {
  const { chat, opened, fail } = await setup(page);
  const active = chat.getByRole("tab", { selected: true });
  await expect(active).toHaveAttribute("id", "chat-tab-ui-paths-validation");
  await chat.locator("textarea").fill("这条普通草稿要保留");
  await page
    .getByRole("group", { name: "机器人页面", exact: true })
    .getByRole("button", { name: "技能", exact: true })
    .click();
  await expect(chat.locator("textarea")).toHaveValue("这条普通草稿要保留");
  await expect(active).toHaveAttribute("id", "chat-tab-ui-paths-validation");
  const workspace = page.getByRole("region", { name: "技能管理" });
  await workspace
    .locator("aside")
    .getByRole("button", { name: "PPT 生成", exact: true })
    .click();
  await expect(active).toHaveAttribute("id", "chat-tab-ui-paths-validation");
  await expect(chat.locator("textarea")).toHaveValue("这条普通草稿要保留");
  await chat.getByRole("link", { name: "网页", exact: true }).click();
  await expect.poll(() => opened.length).toBe(1);
  expect(opened[0]).toEqual({
    target: "https://example.org/report",
    action: "reveal",
    conversationId: "ui-paths-validation",
    messageId: "ui-assistant",
  });
  await chat
    .getByRole("link", { name: "./output/result.pdf", exact: true })
    .click();
  await expect.poll(() => opened.length).toBe(2);
  fail();
  await chat.getByRole("link", { name: "输出文件", exact: true }).click();
  await expect(
    chat.getByRole("alert").filter({ hasText: "文件或文件夹已不存在" }),
  ).toBeVisible();
  fail(false);
  await chat.getByRole("link", { name: "输出文件", exact: true }).click();
  await expect.poll(() => opened.length).toBe(4);
  await expect(chat.getByRole("alert")).toHaveCount(0);
  await expect(chat.getByText("第一条排队消息", { exact: true })).toBeVisible();
  const queue = chat
    .locator('[class*="queue"]')
    .filter({ has: page.getByText("第一条排队消息", { exact: true }) })
    .first();
  const compose = chat.locator("form");
  const q = await queue.boundingBox(),
    c = await compose.boundingBox();
  expect(q!.x).toBeGreaterThan(c!.x);
  expect(q!.x + q!.width).toBeLessThan(c!.x + c!.width);
  expect(c!.y).toBeLessThan(q!.y + q!.height);
  expect(
    await compose.evaluate((el) => getComputedStyle(el).borderTopLeftRadius),
  ).not.toBe("0px");
  await page.screenshot({ path: "test-results/queue-layering-links.png" });
  await page.setViewportSize({ width: 1000, height: 700 });
  expect(
    await compose.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  await workspace
    .getByRole("button", { name: "测试技能", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "测试技能", exact: true })
    .getByRole("button", { name: "继续当前对话" })
    .click();
  await expect(
    chat.getByRole("button", { name: "退出技能测试", exact: true }),
  ).toBeVisible();
  const trialTab = chat.getByRole("tab", { selected: true });
  const trialId = (await trialTab.count())
    ? await trialTab.getAttribute("id")
    : null;
  await chat.locator("textarea").fill("测试后继续讨论的草稿");
  await chat.getByRole("button", { name: "退出技能测试", exact: true }).click();
  await expect(
    chat.getByRole("button", { name: "退出技能测试", exact: true }),
  ).toHaveCount(0);
  await expect(chat.locator("textarea")).toHaveValue("测试后继续讨论的草稿");
  if (trialId)
    await expect(chat.getByRole("tab", { selected: true })).toHaveAttribute(
      "id",
      trialId,
    );
});

test("文件链接菜单顺序、默认定位、打开、复制、失败恢复及边界", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { chat, opened, resolved, fail } = await setup(page);
  const file = chat.getByRole("link", { name: "输出文件", exact: true });
  await file.click();
  await expect.poll(() => opened.length).toBe(1);
  expect(opened[0]).toMatchObject({
    action: "reveal",
    conversationId: "ui-paths-validation",
    messageId: "ui-assistant",
  });
  await file.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "文件操作" });
  await expect(menu.getByRole("menuitem")).toHaveText([
    "打开文件路径默认",
    "打开文件",
    "复制文件路径",
  ]);
  await page.screenshot({ path: "test-results/message-file-menu.png" });
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  expect(opened).toHaveLength(1);
  await file.focus();
  await page.keyboard.press("Shift+F10");
  await expect(menu).toBeVisible();
  await page.keyboard.press("End");
  await expect(
    menu.getByRole("menuitem", { name: "复制文件路径", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Home");
  await expect(
    menu.getByRole("menuitem", { name: "打开文件路径", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await file.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "打开文件", exact: true }).click();
  await expect.poll(() => opened.length).toBe(2);
  expect(opened[1]?.action).toBe("open");
  await file.click({ button: "right" });
  await menu
    .getByRole("menuitem", { name: "复制文件路径", exact: true })
    .click();
  await expect(
    chat.getByRole("status").filter({ hasText: "已复制文件路径" }),
  ).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "/tmp/结果%20 文件.pptx",
  );
  expect(resolved[0]).toEqual({
    target: "file:///tmp/result.pdf",
    conversationId: "ui-paths-validation",
    messageId: "ui-assistant",
  });
  expect(opened).toHaveLength(2);
  fail();
  await file.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "打开文件", exact: true }).click();
  await expect(
    chat.getByRole("alert").filter({ hasText: "不存在" }),
  ).toBeVisible();
  fail(false);
  await file.click();
  await expect(chat.getByRole("alert")).toHaveCount(0);
  await expect.poll(() => opened.length).toBe(4);
  expect(opened.at(-1)?.action).toBe("reveal");
  const inline = chat.getByRole("link", {
    name: "./output/result.pdf",
    exact: true,
  });
  await inline.click({ button: "right" });
  await menu
    .getByRole("menuitem", { name: "复制文件路径", exact: true })
    .click();
  await expect.poll(() => resolved.length).toBe(2);
  expect(resolved[1]?.target).toBe("./output/result.pdf");
  await chat
    .getByRole("link", { name: "网页", exact: true })
    .click({ button: "right" });
  await expect(menu).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 900, height: 600 });
  await file.click({ button: "right" });
  const box = await menu.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(900);
  expect(box!.y + box!.height).toBeLessThanOrEqual(600);
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "write", {
      configurable: true,
      value: () =>
        Promise.reject(new DOMException("denied", "NotAllowedError")),
    });
  });
  await file.click({ button: "right" });
  await menu
    .getByRole("menuitem", { name: "复制文件路径", exact: true })
    .click();
  await expect(
    chat.getByRole("alert").filter({ hasText: "剪贴板权限" }),
  ).toBeVisible();
});
