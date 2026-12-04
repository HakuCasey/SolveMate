import { test, expect, type Page } from "./desktop-fixture";
import type { RecordChange } from "../apps/web/src/storage/application-records";
import { mockAiSettings, mockSameServicePlan } from "./helpers/conversation";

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
  await history.getByRole("button", { name: "新建对话", exact: true }).click();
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
  await expect(chat.getByRole("button", { name: /^删除引用/ })).toHaveCount(0);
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
        changes.some((item) => item.kind === "conversations" && item.id === id)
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
    await expect(chat.getByRole("article", { name: "机器人回复" })).toHaveCount(
      0,
    );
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
  expect((await response.json()).value.drafts[`conversation:${id}`].text).toBe(
    draft,
  );
});

test("发送绕过在途草稿写入，迟到的草稿不会恢复", async ({ page }) => {
  const { chat, id } = await openChat(page);
  const input = chat.getByRole("textbox", { name: "向阅读助手提问" });
  const send = chat.getByRole("button", { name: "提问", exact: true });
  await input.fill("第一条已经落盘的提问");
  await send.click();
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
        ["messages", "turns", "conversations", "drafts", "root"].includes(kind),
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
      input.evaluate((element) => element.scrollHeight - element.clientHeight),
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
  await page.route("**/local-api/v1/user/send-queue/*", (route) => {
    if (route.request().method() === "POST") {
      const { id, text } = route.request().postDataJSON().turn;
      items = [
        ...items,
        { ...items[0], id, text, submitted: items.length + 1 },
      ];
    }
    return route.fulfill({ json: { items, paused: false } });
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
      const form = (await input.locator("xpath=ancestor::form").boundingBox())!;
      return form.y - list.y - list.height;
    })
    .toBeLessThanOrEqual(0);
  // 输入框覆盖队列底部圆角，但不能盖住最后一条消息的操作按钮。
  const form = (await input.locator("xpath=ancestor::form").boundingBox())!;
  const action = (await queue.getByRole("button").last().boundingBox())!;
  expect(action.y + action.height).toBeLessThanOrEqual(form.y);
});
