import {
  test,
  expect,
  type Page,
  origin,
  writableInstance,
  openSecondWindow,
  type Locator,
  fetchInitializedState,
  desktop,
} from "./desktop-fixture";
import {
  type RecordChange,
  applyRecords,
  recordChanges,
} from "../apps/web/src/storage/application-records";
import {
  mockAiSettings,
  mockSameServicePlan,
  conversationFixture,
} from "./helpers/conversation";
import type { AppData, Conversation } from "@solvemate/contracts";
import pptSkill from "../packages/contracts/ppt-generation.json" with { type: "json" };
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { archiveCreatedConversations } from "./helpers/conversation-slots";

// 无头 Chromium 默认隐藏原生滚动条；页签滚动条拖动用例需要按正常浏览器显示原生滚动条。
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

test.describe("对话列表、归档、搜索与标签管理", () => {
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

  test("关闭后台或当前页签，保留对话草稿并可从列表重新打开", async ({
    page,
  }) => {
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "功能菜单" });
    const conversations = nav.getByRole("button", {
      name: "对话",
      exact: true,
    });
    await conversations.click();
    const tabs = page.getByRole("tablist", { name: "对话页签" });
    const selected = tabs.getByRole("tab", { selected: true });
    const add = page.getByRole("button", { name: "在聊天栏新建对话" });
    const draft = page.getByRole("textbox", { name: "向阅读助手提问" });
    const workspaceDraft = await draft.inputValue();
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
    await expect(draft).toHaveValue(workspaceDraft);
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
});

test.describe("对话草稿独立保存与切换恢复", () => {
  const recordsPath = "/local-api/v1/user/state";

  const writesPath = "/local-api/v1/user/records";

  const recordsHeaders = { "X-SolveMate-Client": "web" };

  test.beforeEach(async ({ page }) => {
    // 保存与草稿测试使用模拟配置；隔离服务没有真实模型连接。
    await mockAiSettings(page);
    await mockSameServicePlan(page);
  });

  async function openChat(page: Page) {
    await page.goto("/");
    const chat = page.getByRole("region", { name: "聊天栏" });
    const history = page.getByRole("region", { name: "会话列表" });
    await history
      .getByRole("button", { name: "新建对话", exact: true })
      .click();
    const tab = chat.getByRole("tab", { selected: true });
    const id = (await tab.getAttribute("id"))!.replace(/^chat-tab-/, "");
    return { chat, history, tab, id };
  }

  test("刷新时恢复窗口里的未发送页签，未关闭前不进列表", async ({ page }) => {
    const { chat, history, tab, id } = await openChat(page);
    const input = chat.getByRole("textbox", { name: "向阅读助手提问" });
    await input.fill("刷新前输入的新对话");
    await page.reload();
    await expect(tab).toHaveAttribute("id", `chat-tab-${id}`);
    await expect(input).toHaveValue("刷新前输入的新对话");
    await expect(
      history.getByRole("button").filter({ hasText: "刷新前输入的新对话" }),
    ).toHaveCount(0);
  });

  test("只添加页码的对话恢复后，发送失败时保留输入和引用", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "学科", exact: true }).click();
    const library = page.getByRole("region", { name: "资料选择" });
    await library.getByRole("button", { name: "C 语言", exact: true }).click();
    await library.getByRole("button", { name: /C 语言示例教材/ }).click();
    const chat = page.getByRole("region", { name: "聊天栏" });
    await chat.getByRole("button", { name: "在聊天栏新建对话" }).click();
    const selected = chat.getByRole("tab", { selected: true });
    const quote = chat
      .getByLabel("待发送引用")
      .getByText("C 语言示例教材 · 第 2–4 页");
    const id = (await selected.getAttribute("id"))!;
    await chat
      .getByRole("button", { name: /C 语言示例教材 · 第 \d+ 页/ })
      .click();
    await page.getByLabel("起始页").fill("2");
    await page.getByLabel("结束页").fill("4");
    await page.getByRole("button", { name: "确认", exact: true }).click();
    await expect(quote).toBeVisible();
    await chat.getByRole("button", { name: /^关闭对话：新对话/ }).click();
    await expect(chat.getByRole("tab")).toHaveCount(0);
    await page.reload();
    const history = page.getByRole("region", { name: "会话列表" });
    await history.getByRole("button").filter({ hasText: "第 2–4 页" }).click();
    await expect(selected).toHaveAttribute("id", id);
    await expect(
      chat.getByRole("textbox", { name: "向阅读助手提问" }),
    ).toHaveValue("");
    await expect(quote).toBeVisible();
    const input = chat.getByRole("textbox", { name: "向阅读助手提问" });
    const send = chat.getByRole("button", { name: "提问", exact: true });
    const question = "引用页码后发送";
    const message = chat
      .getByRole("article")
      .getByText(question, { exact: true });
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let rejected = false;
    await page.route(`**${writesPath}`, async (route) => {
      const request = route.request();
      const changes: RecordChange[] = request.postDataJSON().changes;
      if (
        !rejected &&
        changes.some(
          (item) => item.kind === "messages" && `chat-tab-${item.owner}` === id,
        )
      ) {
        rejected = true;
        started.resolve();
        await release.promise;
        return route.fulfill({
          status: 500,
          json: { detail: "测试发送保存失败", code: "test_save_error" },
        });
      }
      return route.continue();
    });
    await input.fill(question);
    await send.click();
    await started.promise;
    try {
      await expect(message).toBeVisible();
      await expect(input).toHaveValue("");
      await expect(input).toBeFocused();
      await expect(quote).toHaveCount(0);
    } finally {
      release.resolve();
    }
    await expect(message).toHaveCount(0);
    await expect(input).toHaveValue(question);
    await expect(input).toBeFocused();
    await expect(quote).toBeVisible();
    await send.click();
    await expect(
      history.getByRole("button", { name: question, exact: true }),
    ).toBeVisible();
    await expect(message).toHaveCount(1);
    await expect(selected).toHaveAttribute("id", id);
    await expect(chat.getByRole("button", { name: /^删除引用/ })).toHaveCount(
      0,
    );
  });

  test("首条消息保存前立即显示，关闭页签只增加一条对话", async ({ page }) => {
    const { chat, history, id } = await openChat(page);
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let unsentSaves = 0;
    await page.route(`**${writesPath}`, async (route) => {
      const request = route.request();
      if (request.method() === "PUT") {
        const changes: RecordChange[] = request.postDataJSON().changes;
        const message = changes.some(
          (item) => item.kind === "messages" && item.owner === id,
        );
        if (
          !message &&
          changes.some(
            (item) => item.kind === "conversations" && item.id === id,
          )
        )
          unsentSaves++;
        if (message) {
          started.resolve();
          await release.promise;
        }
      }
      await route.continue();
    });
    const question = "点击发送后立即关闭";
    const input = chat.getByRole("textbox", { name: "向阅读助手提问" });
    await input.fill(question);
    await chat.getByRole("button", { name: "提问", exact: true }).click();
    await started.promise;
    try {
      await expect(
        chat.getByRole("article").getByText(question, { exact: true }),
      ).toBeVisible();
      await expect(input).toHaveValue("");
      await expect(
        chat.getByRole("article", { name: "机器人回复" }),
      ).toHaveCount(0);
      await chat.getByRole("button", { name: /^关闭对话：新对话/ }).click();
      await expect(
        chat.getByRole("button", { name: /^关闭对话：新对话/ }),
      ).toBeDisabled();
    } finally {
      release.resolve();
    }
    await expect(chat.getByRole("tab")).toHaveCount(0);
    await expect(
      history.getByRole("button", { name: question, exact: true }),
    ).toHaveCount(1);
    expect(unsentSaves).toBe(0);
    const response = await page.request.get(recordsPath, {
      headers: recordsHeaders,
    });
    const saved = (await response.json()).value.conversations.filter(
      (item: { id: string }) => item.id === id,
    );
    expect(saved).toHaveLength(1);
    expect(saved[0].messages).toHaveLength(1);
  });

  test("关闭保存失败时保留页签及输入，仍可重试关闭", async ({ page }) => {
    const { chat, history, tab, id } = await openChat(page);
    let shouldFail = true;
    await page.route(`**${writesPath}`, (route) => {
      if (
        shouldFail &&
        route.request().method() === "PUT" &&
        route.request().postData()?.includes(id)
      ) {
        return route.fulfill({
          status: 500,
          json: { detail: "测试保存失败", code: "test_save_error" },
        });
      }
      return route.continue();
    });
    const input = chat.getByRole("textbox", { name: "向阅读助手提问" });
    const close = chat.getByRole("button", { name: /^关闭对话：新对话/ });
    const draft = `本机保存失败时保留的文字 ${id}`;
    await input.fill(draft);
    const failure = page.waitForResponse(
      (response) =>
        response.url().endsWith(writesPath) && response.status() === 500,
    );
    await close.click();
    await failure;
    await expect(close).toBeEnabled();
    await expect(tab).toBeVisible();
    await expect(input).toHaveValue(draft);
    await expect(
      history.getByRole("button").filter({ hasText: draft }),
    ).toHaveCount(0);
    shouldFail = false;
    await close.click();
    await expect(chat.getByRole("tab")).toHaveCount(0);
    const response = await page.request.get(recordsPath, {
      headers: recordsHeaders,
    });
    expect(
      (await response.json()).value.drafts[`conversation:${id}`].text,
    ).toBe(draft);
  });

  test("发送绕过在途草稿写入，迟到的草稿不会恢复", async ({ page }) => {
    const { chat, id } = await openChat(page);
    const input = chat.getByRole("textbox", { name: "向阅读助手提问" });
    const send = chat.getByRole("button", { name: "提问", exact: true });
    await input.fill("第一条已经落盘的提问");
    const firstSave = page.waitForResponse(
      (response) =>
        response.url().endsWith(writesPath) &&
        response.request().postDataJSON()?.turn?.conversationId === id,
    );
    await send.click();
    // 模拟配置没有真实连接。首次提交即被拒绝时，回执不能同时包含“正在回复”。
    const { changes: firstChanges } = (await (await firstSave).json()) as {
      changes: RecordChange[];
    };
    expect(
      firstChanges.filter(
        (entry) => entry.kind === "turns" && entry.owner === id,
      ),
    ).toMatchObject([{ after: { value: { status: "failed" } } }]);
    await expect(
      chat.getByRole("article").getByText("第一条已经落盘的提问"),
    ).toBeVisible();
    await expect(send).toBeDisabled();
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const key = `conversation:${id}`;
    await page.route(`**${writesPath}`, async (route) => {
      const body = route.request().postDataJSON();
      if (
        body.draftWriteId &&
        (body.changes as RecordChange[]).some(({ id: rowId }) => rowId === key)
      ) {
        held.resolve();
        await release.promise;
      }
      return route.continue();
    });
    await input.fill("在途草稿");
    await held.promise;
    try {
      await input.fill("这条消息不等草稿");
      const saved = page.waitForResponse(
        (response) =>
          response.url().endsWith(writesPath) &&
          response.ok() &&
          (response.request().postDataJSON().changes as RecordChange[]).some(
            ({ kind, owner }) => kind === "messages" && owner === id,
          ),
      );
      await send.click();
      const response = await saved;
      const changes: RecordChange[] = response.request().postDataJSON().changes;
      expect(
        changes.every(({ kind }) =>
          ["messages", "turns", "conversations", "drafts", "root"].includes(
            kind,
          ),
        ),
      ).toBeTruthy();
      await expect(
        chat.getByRole("article").getByText("这条消息不等草稿"),
      ).toBeVisible();
    } finally {
      release.resolve();
    }
    const state = await page.request.get(recordsPath, {
      headers: recordsHeaders,
    });
    expect((await state.json()).value.drafts?.[key]).toBeUndefined();
    await expect(input).toHaveValue("");
  });

  test("输入框随文字增高，上沿向上拖大且发送按钮留在底部", async ({ page }) => {
    const { chat } = await openChat(page);
    const input = chat.getByRole("textbox", { name: "向阅读助手提问" });
    const grip = chat.getByRole("separator", { name: "调整输入框高度" });
    const send = chat.getByRole("button", { name: "提问", exact: true });
    const inputHeight = async () => (await input.boundingBox())!.height;
    const initialHeight = await inputHeight();
    const initialSendTop = (await send.boundingBox())!.y;

    const handle = (await grip.boundingBox())!;
    const x = handle.x + handle.width / 2;
    const y = handle.y + handle.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - 60, { steps: 6 });
    await expect.poll(inputHeight).toBeCloseTo(initialHeight + 60, 0);
    await expect
      .poll(async () => (await grip.boundingBox())!.y)
      .toBeCloseTo(handle.y - 60, 0);
    await expect
      .poll(async () => (await send.boundingBox())!.y)
      .toBeCloseTo(initialSendTop, 0);
    await page.mouse.move(x, y - 30, { steps: 3 });
    await page.mouse.up();
    await expect.poll(inputHeight).toBeCloseTo(initialHeight + 30, 0);

    await grip.focus();
    await grip.press("ArrowUp");
    await expect.poll(inputHeight).toBeCloseTo(initialHeight + 46, 0);
    await grip.press("ArrowDown");
    await expect.poll(inputHeight).toBeCloseTo(initialHeight + 30, 0);

    const draft =
      "第一行\n第二行\n第三行\n第四行\n第五行\n第六行\n第七行\n第八行";
    await input.fill(draft);
    await expect.poll(inputHeight).toBeCloseTo(initialHeight + 30, 0);
    await grip.dblclick();
    await expect.poll(inputHeight).toBeGreaterThan(initialHeight + 30);
    await expect(input).toHaveValue(draft);

    const longDraft = "这是一行长文。\n".repeat(100);
    await input.fill(longDraft);
    const max = Number(await grip.getAttribute("aria-valuemax"));
    await expect.poll(inputHeight).toBeCloseTo(max, 0);
    await expect
      .poll(() =>
        input.evaluate(
          (element) => element.scrollHeight - element.clientHeight,
        ),
      )
      .toBeGreaterThan(0);
    await expect
      .poll(async () => (await send.boundingBox())!.y)
      .toBeCloseTo(initialSendTop, 0);

    await input.clear();
    await expect.poll(inputHeight).toBeCloseTo(initialHeight, 0);
    await expect(input).toHaveCSS("resize", "none");
  });

  test("首次发送和排队后继续输入，待发送列表紧靠输入框", async ({ page }) => {
    const first = "测试首次发送后的焦点";
    const next = "测试加入待发送后的焦点";
    const followup = "继续输入下一条";
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await page.route(`**${writesPath}`, async (route) => {
      const changes: RecordChange[] = route.request().postDataJSON().changes;
      if (
        changes.some(
          ({ kind, after }) =>
            kind === "messages" &&
            (after?.value as { content?: string })?.content === first,
        )
      ) {
        started.resolve();
        await release.promise;
      }
      await route.continue();
    });
    let items = [
      {
        id: "sample-queued-question",
        revision: 1,
        submitted: 1,
        text: "第一条待发送消息",
        references: [],
        readingContext: null,
      },
    ];
    await page.route("**/local-api/v1/user/send-queue/*", async (route) => {
      let changes: RecordChange[] = [];
      if (route.request().method() === "POST") {
        // 模拟队列也要消费已提交的草稿，并返回真实写入结果。
        const { consumeDraft } = route.request().postDataJSON();
        const state = await fetchInitializedState(page, recordsHeaders);
        const response = await route.fetch({
          url: new URL(writesPath, route.request().url()).href,
          method: "PUT",
          postData: { storeId: state.storeId, changes: [], consumeDraft },
        });
        expect(response.ok(), await response.text()).toBe(true);
        changes = (await response.json()).changes;
        const { id, text } = route.request().postDataJSON().turn;
        items = [
          ...items,
          { ...items[0], id, text, submitted: items.length + 1 },
        ];
      }
      return route.fulfill({ json: { items, paused: false, changes } });
    });
    await page.goto("/");
    const chat = page.getByRole("region", { name: "聊天栏" });
    const input = chat.getByRole("textbox", { name: "向阅读助手提问" });
    const send = chat.getByRole("button", { name: "提问", exact: true });
    await expect(chat.getByRole("tab", { selected: true })).toHaveCount(0);
    await input.fill(first);
    await send.click();
    await started.promise;
    try {
      await expect(input).toBeFocused();
    } finally {
      release.resolve();
    }
    await expect(chat.getByRole("tab", { selected: true })).toBeVisible();
    await expect(input).toBeFocused();
    await expect(input).toBeEditable();
    await page.keyboard.insertText(next);
    await expect(input).toHaveValue(next);
    await send.click();
    const queue = chat.getByRole("region", { name: "待发送消息" });
    await expect(queue.getByText(next, { exact: true })).toBeVisible();
    await expect(queue.getByText(/^待发送\s+\d+$/)).toHaveCount(0);
    await expect(input).toBeFocused();
    await expect(input).toBeEditable();
    await page.keyboard.insertText(followup);
    await expect(input).toHaveValue(followup);
    await expect
      .poll(async () => {
        const list = (await queue.boundingBox())!;
        const form = (await input
          .locator("xpath=ancestor::form")
          .boundingBox())!;
        return form.y - list.y - list.height;
      })
      .toBeLessThanOrEqual(0);
    // 输入框覆盖队列底部圆角，但不能盖住最后一条消息的操作按钮。
    const form = (await input.locator("xpath=ancestor::form").boundingBox())!;
    const action = (await queue.getByRole("button").last().boundingBox())!;
    expect(action.y + action.height).toBeLessThanOrEqual(form.y);
  });
});

test.describe("聊天栏页签滚动条交互", () => {
  test("原生滚动条可拖动，操作固定，切换与关闭页签保持一致", async ({
    page,
  }) => {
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
    await page.screenshot({
      path: test.info().outputPath("chat-tab-scrollbar.png"),
    });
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
});

test.describe("聊天栏溢出页签下拉菜单", () => {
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
    expect(
      Math.abs(center(tabBounds!) - center(addBounds!)),
    ).toBeLessThanOrEqual(1);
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
});

test.describe("对话列表拖拽排序", () => {
  // 顺序写入本机记录，只能在独立桌面目录或隔离网页实例运行。
  test.skip(
    !writableInstance,
    "需要桌面独立目录或 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据",
  );

  const headers = { "X-SolveMate-Client": "web", Origin: origin };

  async function seed(page: Page, change: (data: AppData) => void) {
    await page.goto("/");
    await expect
      .poll(async () => {
        const response = await page.request.get("/local-api/v1/user/state", {
          headers,
        });
        return response.ok() && (await response.json()).value !== null;
      })
      .toBe(true);
    const before = await (
      await page.request.get("/local-api/v1/user/state", { headers })
    ).json();
    const next: AppData = structuredClone(before.value);
    change(next);
    const response = await page.request.put("/local-api/v1/user/records", {
      headers: { ...headers, Origin: new URL(page.url()).origin },
      data: {
        storeId: before.storeId,
        changes: recordChanges(before.value, next),
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
    await page.reload();
  }

  async function drag(page: Page, from: Locator, to: Locator) {
    const source = (await from.boundingBox())!;
    const target = (await to.boundingBox())!;
    await page.mouse.move(
      source.x + source.width / 2,
      source.y + source.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(target.x + target.width / 2, target.y + 1, {
      steps: 12,
    });
    await page.mouse.up();
  }

  async function order(scope: Locator, names: string[]) {
    const grips = scope.getByRole("button", { name: /^调整顺序：/ });
    const labels = (await grips.evaluateAll((items) =>
      items.map((item) => item.getAttribute("aria-label")),
    )) as string[];
    return labels.filter((label) =>
      names.some((name) => label === `调整顺序：${name}`),
    );
  }

  function nav(page: Page, name: string) {
    return page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name, exact: true })
      .click();
  }

  test("CONV-14 对话拖动排序，拖回原位和连续拖动后刷新仍按最后结果", async ({
    page,
  }) => {
    const run = Date.now();
    const names = ["甲", "乙", "丙"].map((name) => `排序对话${name}-${run}`);
    await seed(page, (data) => {
      names.forEach((title, index) => {
        data.conversations.push({
          ...conversationFixture(data),
          title,
          createdAt: run - index,
          updatedAt: run - index,
          lastActivityAt: run - index,
        });
      });
    });
    await nav(page, "对话");
    const list = page.getByRole("region", { name: "会话列表" });
    const grip = (name: string) =>
      list.getByRole("button", { name: `调整顺序：${name}`, exact: true });
    await expect(grip(names[2])).toBeVisible();
    expect(await order(list, names)).toEqual(
      names.map((name) => `调整顺序：${name}`),
    );

    // 拖到自身位置不改变顺序。
    await drag(page, grip(names[1]), grip(names[1]));
    expect(await order(list, names)).toEqual(
      names.map((name) => `调整顺序：${name}`),
    );

    await drag(page, grip(names[2]), grip(names[0]));
    await expect
      .poll(() => order(list, names))
      .toEqual([names[2], names[0], names[1]].map((n) => `调整顺序：${n}`));
    await drag(page, grip(names[1]), grip(names[2]));
    const expected = [names[1], names[2], names[0]].map(
      (n) => `调整顺序：${n}`,
    );
    await expect.poll(() => order(list, names)).toEqual(expected);
    await expect(list.getByRole("alert")).toHaveCount(0);

    await page.reload();
    await nav(page, "对话");
    await expect(grip(names[0])).toBeVisible();
    expect(await order(list, names)).toEqual(expected);
    for (const name of names)
      await expect(list.getByRole("button", { name, exact: true })).toHaveCount(
        1,
      );
  });
});

test.describe("对话链接打开、文件菜单与队列层级", () => {
  // 使用当前应用与本机快照，写入和模型请求在本用例内拦截，不调用真实模型。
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
                json: {
                  detail: "文件或文件夹已不存在，请确认是否移动或删除。",
                },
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
    await expect(
      chat.getByText("第一条排队消息", { exact: true }),
    ).toBeVisible();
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
    await page.screenshot({
      path: test.info().outputPath("queue-layering-links.png"),
    });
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
    await chat
      .getByRole("button", { name: "退出技能测试", exact: true })
      .click();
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
    await page.screenshot({
      path: test.info().outputPath("message-file-menu.png"),
    });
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
});

test.describe("对话容量上限、归档等高与删除校验", () => {
  const limits = JSON.parse(
    readFileSync("packages/contracts/conversation-limits.json", "utf8"),
  ) as { active: number };

  // 网页版与安装版共用；网页版在已有用户数据上运行。
  test.skip(!writableInstance, "需要 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据");

  const headers = {
    "X-SolveMate-Client": "web",
    Origin: origin,
  };

  async function seed(page: Page, change: (data: AppData) => void) {
    const before = await fetchInitializedState(page, headers);
    const next = structuredClone(before.value);
    change(next);
    const result = await page.request.put("/local-api/v1/user/records", {
      headers,
      data: {
        storeId: before.storeId,
        changes: recordChanges(before.value, next),
      },
    });
    expect(result.ok(), await result.text()).toBe(true);
  }

  async function nav(page: Page, name: string) {
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name, exact: true })
      .click();
  }

  test("DN-FLOW-02 对话满额拒绝新建、归档分组等高、取消删除和空白名称", async ({
    page,
  }) => {
    // 补足进行中对话到上限，另加两个归档对话；结束后删除本例对话以释放名额。
    const prefix = `桌面长列表 ${randomUUID().slice(0, 8)}`;
    let archived = 0;
    await seed(page, (data) => {
      const active = data.conversations.filter(
        (item) => item.status === "active",
      ).length;
      archived =
        data.conversations.filter((item) => item.status === "archived").length +
        2;
      const fill = limits.active - active;
      data.conversations.push(
        ...Array.from({ length: fill + 2 }, (_, index) => ({
          ...conversationFixture(data),
          title: `${prefix} ${index}`,
          status: index < fill ? ("active" as const) : ("archived" as const),
          archivedAt: index < fill ? null : 2,
        })),
      );
    });
    try {
      await mockAiSettings(page);
      await mockSameServicePlan(page);
      await page.goto("/");
      await nav(page, "对话");
      await page.getByRole("button", { name: "新建对话", exact: true }).click();
      // 空白页签尚未成为正式对话；首次发送才占名额。
      await page
        .getByRole("textbox", { name: "向阅读助手提问" })
        .fill("满额时首次发送");
      await page.getByRole("button", { name: "提问", exact: true }).click();
      const limit = page.getByRole("alertdialog", {
        name: "进行中的对话已达上限",
      });
      await expect(limit).toBeVisible();
      await limit.getByRole("button").first().click();
      const list = page.getByRole("region", { name: "会话列表" });
      await list
        .getByRole("button", { name: `已归档 ${archived}`, exact: true })
        .click();
      const groups = list.locator("section[data-open=true]");
      await expect(groups).toHaveCount(2);
      const heights = await groups.evaluateAll((es) =>
        es.map((e) => e.getBoundingClientRect().height),
      );
      expect(Math.abs(heights[0] - heights[1])).toBeLessThan(3);
      const row = list.getByRole("button", {
        name: `${prefix} 0`,
        exact: true,
      });
      await row.click({ button: "right" });
      await page.getByRole("menuitem", { name: "重命名", exact: true }).click();
      await page.getByLabel("对话名称", { exact: true }).fill(" ");
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await expect(
        page.getByText("请输入对话名称。", { exact: true }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await row.click({ button: "right" });
      await page.getByRole("menuitem", { name: "删除", exact: true }).click();
      const confirm = page.getByRole("alertdialog");
      await confirm.getByRole("button", { name: "取消", exact: true }).click();
      await expect(row).toBeVisible();
    } finally {
      await seed(page, (data) => {
        for (const item of data.conversations)
          if (item.title.startsWith(prefix)) {
            item.status = "deleted";
            item.deletedAt = Date.now();
          }
      });
    }
  });
});

test.describe("聊天空白输入与空白标签拦截", () => {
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
    await expect(panel.getByLabel("标签名称")).toHaveAttribute(
      "maxlength",
      "24",
    );
    await page.keyboard.press("Escape");

    await saved.click({ button: "right" });
    await page.getByRole("menuitem", { name: "删除" }).click();
    const remove = page.getByRole("alertdialog", { name: "删除对话" });
    await remove.getByRole("button", { name: "删除对话" }).click();
    await expect(remove).toHaveCount(0);
    await expect(saved).toHaveCount(0);
  });
});

test.describe("聊天栏对话字号预览与保存", () => {
  test("聊天栏即时预览并保存对话字号", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "学科", exact: true }).click();
    await page
      .locator('nav[aria-label="学科"]')
      .getByRole("button", { name: "高等数学", exact: true })
      .click();
    await page
      .getByRole("region", { name: "学习资料列表" })
      .getByRole("button", { name: /^高等数学示例教材/ })
      .click();
    await expect(page.getByLabel("资料页码")).toBeVisible();
    const chat = page.getByRole("region", { name: "聊天栏" });
    const input = chat.locator("textarea");
    await chat.getByRole("button", { name: "调整对话字号" }).click();
    const slider = page.getByRole("slider", { name: "对话字号" });
    await expect(slider).toHaveAttribute("aria-valuemin", "8");
    await expect(slider).toHaveAttribute("aria-valuemax", "21");
    await slider.press("End");
    await expect(input).toHaveCSS("font-size", "21px");
    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith("/local-api/v1/user/records") &&
        response.request().method() === "PUT" &&
        response.request().postData()?.includes('"chatFontSize":8') === true &&
        response.ok(),
    );
    await slider.press("Home");
    await saved;
    await expect(input).toHaveCSS("font-size", "8px");
    await slider.press("Escape");
    await page.reload();
    await expect(input).toHaveCSS("font-size", "8px");
  });
});

test.describe("对话标签、未配置重试、Markdown 渲染与进行中归档保护", () => {
  const headers = {
    "X-SolveMate-Client": "web",
    Origin: origin,
  };

  // 网页版与安装版共用；需要真实窗口的步骤通过 nativeApp 区分。网页版在长期使用的
  // 独立实例上运行，每例创建自己命名唯一的数据，结束后归档本例新建的进行中对话。
  test.skip(!writableInstance, "需要 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据");

  archiveCreatedConversations(origin, !desktop);

  test("跨窗口打开对话，切换页签不释放，关闭后接手最后输入", async ({
    page,
    nativeApp,
  }) => {
    await page.goto("/");
    const text = "窗口交接 " + randomUUID();
    const input = (target: Page) =>
      target.getByRole("textbox", { name: "向阅读助手提问" });
    const row = (target: Page) =>
      target
        .getByRole("region", { name: "会话列表" })
        .getByRole("button")
        .filter({ hasText: text });
    const add = page.getByRole("button", { name: "在聊天栏新建对话" });
    await add.click();
    const tab = page.getByRole("tab", { selected: true });
    const title = await tab.getAttribute("aria-label");
    await input(page).fill(text);
    await page
      .getByRole("button", { name: "关闭对话：" + title, exact: true })
      .click();
    await row(page).click();
    await expect(input(page)).toHaveValue(text);
    const second = await openSecondWindow(page, nativeApp);
    try {
      await row(second).click();
      const chat = second.getByRole("region", { name: "聊天栏" });
      await expect(
        chat.getByText("已在其他窗口打开，当前只读。"),
      ).toBeVisible();
      await expect(input(second)).toHaveCount(0);
      const name = await tab.getAttribute("aria-label");
      await input(page).fill("最后一次修改");
      await add.click();
      await expect(
        chat.getByText("已在其他窗口打开，当前只读。"),
      ).toBeVisible();
      await page
        .getByRole("button", { name: "关闭对话：" + name, exact: true })
        .click();
      await expect(input(second)).toHaveValue("最后一次修改");
    } finally {
      await second.close();
    }
  });

  const tag = () => randomUUID().slice(0, 8);

  async function seed(page: Page, change: (data: AppData) => void) {
    const before = await fetchInitializedState(page, headers);
    const next: AppData = structuredClone(before.value);
    change(next);
    const response = await page.request.put("/local-api/v1/user/records", {
      headers,
      data: {
        storeId: before.storeId,
        changes: recordChanges(before.value, next),
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return next;
  }

  async function nav(page: Page, name: string) {
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name, exact: true })
      .click();
  }

  test("DN-EXTRA-01 对话预置和自定义标签、取消及确认删除", async ({ page }) => {
    const id = tag();
    const data = await seed(page, (data) => {
      data.conversations.push({
        ...conversationFixture(data),
        title: `桌面对话标签验收 ${id}`,
      });
    });
    await page.goto("/");
    await nav(page, "对话");
    const row = page
      .getByRole("region", { name: "会话列表" })
      .getByRole("button", {
        name: data.conversations.at(-1)!.title,
        exact: true,
      });
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "标签", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "标签", exact: true });
    await dialog.getByRole("button", { name: "重要", exact: true }).click();
    await expect(dialog).toBeHidden();
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "标签", exact: true }).click();
    await dialog
      .getByRole("button", { name: "自定义标签", exact: true })
      .click();
    await dialog.getByLabel("标签名称", { exact: true }).fill(`验证${id}`);
    await dialog.getByRole("button", { name: "保存标签", exact: true }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await nav(page, "对话");
    await expect(page.getByRole("region", { name: "会话列表" })).toContainText(
      `验证${id}`,
    );
    for (const name of ["取消", "删除对话"]) {
      await row.click({ button: "right" });
      await page.getByRole("menuitem", { name: "删除", exact: true }).click();
      await page
        .getByRole("alertdialog", { name: "删除对话", exact: true })
        .getByRole("button", { name, exact: true })
        .click();
      await expect(row).toHaveCount(name === "取消" ? 1 : 0);
    }
  });

  test("DN-EXTRA-06 对话改名保存失败保留输入，重试持久化", async ({ page }) => {
    const id = tag();
    await seed(page, (data) => {
      data.conversations.push({
        ...conversationFixture(data),
        title: `待修改对话 ${id}`,
      });
    });
    await page.goto("/");
    await nav(page, "对话");
    await page
      .getByRole("region", { name: "会话列表" })
      .getByRole("button", { name: `待修改对话 ${id}`, exact: true })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "重命名", exact: true }).click();
    const dialog = page.getByRole("dialog", {
      name: "重命名对话",
      exact: true,
    });
    const input = dialog.getByRole("textbox");
    const title = `写入失败恢复 ${id}`;
    await input.fill(title);
    await page.route("**/local-api/v1/user/records", async (route) => {
      if (route.request().method() === "PUT")
        await route.fulfill({
          status: 503,
          json: { detail: "Desktop audit write failure" },
        });
      else await route.continue();
    });
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(input).toHaveValue(title);
    const before = await (
      await page.request.get("/local-api/v1/user/state", { headers })
    ).json();
    expect(JSON.stringify(before.value)).not.toContain(title);
    await page.unroute("**/local-api/v1/user/records");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await nav(page, "对话");
    await expect(
      page
        .getByRole("region", { name: "会话列表" })
        .getByRole("button", { name: title, exact: true }),
    ).toBeVisible();
  });

  test("DN-EXTRA-17 未配置 AI 时问题保留在对话并提供重试", async ({ page }) => {
    // 网页版实例已配置 AI：先删除全部连接，结束后按原配置写回。
    const settings = await (
      await page.request.get("/local-api/v1/settings", { headers })
    ).json();
    let revision = settings.preferencesRevision;
    for (const connection of settings.connections) {
      const removed = await page.request.delete(
        `/local-api/v1/connections/${connection.id}`,
        {
          headers,
          data: {
            expectedRevision: connection.revision,
            expectedPreferencesRevision: revision,
          },
        },
      );
      expect(removed.ok(), await removed.text()).toBe(true);
      revision = (await removed.json()).preferencesRevision ?? revision;
    }
    try {
      await unconfigured(page);
    } finally {
      for (const connection of settings.connections) {
        const restored = await page.request.put("/local-api/v1/settings", {
          headers,
          data: {
            ...connection.config,
            makeDefault: connection.id === settings.defaultConnectionId,
          },
        });
        expect(restored.ok(), await restored.text()).toBe(true);
      }
    }
  });

  async function unconfigured(page: Page) {
    const question = `没有连接时保留此问题 ${tag()}`;
    await page.goto("/");
    await nav(page, "对话");
    await page.getByRole("button", { name: "新建对话", exact: true }).click();
    const text = page.getByRole("textbox", { name: "向阅读助手提问" });
    await text.fill(question);
    await page.getByRole("button", { name: "提问", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("配置 AI");
    await expect(page.getByRole("tabpanel")).toContainText(question);
    await expect(
      page.getByRole("button", { name: "重试回复", exact: true }),
    ).toBeVisible();
    const data = await (
      await page.request.get("/local-api/v1/user/state", { headers })
    ).json();
    const conversation = data.value.conversations.find(
      (c: { messages: { content: string }[] }) =>
        c.messages.some((m) => m.content === question),
    );
    expect(conversation.turns.at(-1).status).toBe("failed");
    expect(conversation.turns.at(-1).externalSessionId).toBeFalsy();
  }

  test("DN-EXTRA-25 对话正文公式、表格和代码块使用统一 Markdown 渲染", async ({
    page,
  }) => {
    const title = `桌面富文本回复验收 ${tag()}`;
    await seed(page, (data) => {
      const chat = conversationFixture(data);
      chat.title = title;
      chat.messages = [
        {
          id: crypto.randomUUID(),
          role: "user",
          content: "展示数学公式与代码",
        },
        {
          id: crypto.randomUUID(),
          role: "assistant",
          content:
            "平方公式 $x^2+y^2$\n\n$$\\frac{1}{2}w^Tw$$\n\n```python\nprint('desktop')\n```\n\n| 方法 | 结果 |\n| --- | --- |\n| SVM | 分类 |",
        },
      ];
      data.conversations.push(chat);
    });
    await page.goto("/");
    await nav(page, "对话");
    await page
      .getByRole("region", { name: "会话列表" })
      .getByRole("button", { name: title, exact: true })
      .click();
    const content = page.locator("[data-message-content]").last();
    await expect(content.locator(".katex")).toHaveCount(2);
    await expect(content.locator("pre code")).toHaveText("print('desktop')\n");
    await expect(content.getByRole("table")).toContainText("SVM");
  });

  for (const action of ["归档", "删除"] as const) {
    test(`DN-EXTRA-${action === "归档" ? "28" : "29"} 对话${action}写入失败不移除原条目，重试后持久化`, async ({
      page,
    }) => {
      const title = `桌面${action}失败保留 ${tag()}`;
      const data = await seed(page, (data) => {
        data.conversations.push({ ...conversationFixture(data), title });
      });
      const id = data.conversations.at(-1)!.id;
      await page.goto("/");
      await nav(page, "对话");
      const row = page
        .getByRole("region", { name: "会话列表" })
        .getByRole("button", { name: title, exact: true });
      let fail = true;
      await page.route("**/local-api/v1/user/records", (route) =>
        route.request().method() === "PUT" && fail
          ? route.fulfill({
              status: 503,
              json: { detail: "Desktop audit save failure" },
            })
          : route.continue(),
      );
      async function act() {
        await row.click({ button: "right" });
        await page.getByRole("menuitem", { name: action, exact: true }).click();
        if (action === "删除")
          await page
            .getByRole("alertdialog", { name: "删除对话", exact: true })
            .getByRole("button", { name: "删除对话", exact: true })
            .click();
      }
      await act();
      await expect(
        page
          .getByRole("alert")
          .filter({ hasText: /Desktop audit save failure/ })
          .first(),
      ).toBeVisible();
      const stored = async () =>
        (
          await (
            await page.request.get("/local-api/v1/user/state", { headers })
          ).json()
        ).value.conversations.find((c: Conversation) => c.id === id);
      expect((await stored()).archivedAt).toBeFalsy();
      fail = false;
      if (action === "归档") await page.keyboard.press("Escape");
      if (action === "删除")
        await page
          .getByRole("alertdialog", { name: "删除对话", exact: true })
          .getByRole("button", { name: "删除对话", exact: true })
          .click();
      else await act();
      await expect
        .poll(
          async () =>
            (await stored())?.status ===
            (action === "删除" ? "deleted" : "archived"),
        )
        .toBe(true);
      await page.reload();
      expect(
        (await stored())?.status ===
          (action === "删除" ? "deleted" : "archived"),
      ).toBe(true);
    });
  }
});
