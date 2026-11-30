import { test, expect, type Page } from "@playwright/test";

const recordsPath = "/local-api/v1/user/state";
const recordsHeaders = { "X-SolveMate-Client": "web" };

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

test("只添加页码的对话关闭后可从进行中恢复引用", async ({ page }) => {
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
  await chat
    .getByRole("textbox", { name: "向阅读助手提问" })
    .fill("引用页码后发送");
  await chat.getByRole("button", { name: "提问", exact: true }).click();
  await expect(
    history.getByRole("button", { name: "引用页码后发送", exact: true }),
  ).toBeVisible();
  await expect(selected).toHaveAttribute("id", id);
  await expect(chat.getByRole("button", { name: /^删除引用/ })).toHaveCount(0);
});

test("首条消息保存期间关闭页签，只增加一条对话", async ({ page }) => {
  const { chat, history, id } = await openChat(page);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let unsentSaves = 0;
  await page.route(`**${recordsPath}`, async (route) => {
    const request = route.request();
    if (request.method() === "PUT") {
      const candidate = request
        .postDataJSON()
        .value.conversations.find((item: { id: string }) => item.id === id);
      if (candidate && !candidate.messages.length) unsentSaves++;
      if (candidate?.messages.length) {
        started.resolve();
        await release.promise;
      }
    }
    await route.continue();
  });
  await chat
    .getByRole("textbox", { name: "向阅读助手提问" })
    .fill("点击发送后立即关闭");
  await chat.getByRole("button", { name: "提问", exact: true }).click();
  await started.promise;
  try {
    await chat.getByRole("button", { name: /^关闭对话：新对话/ }).click();
    await expect(
      chat.getByRole("button", { name: /^关闭对话：新对话/ }),
    ).toBeDisabled();
  } finally {
    release.resolve();
  }
  await expect(chat.getByRole("tab")).toHaveCount(0);
  await expect(
    history.getByRole("button", { name: "点击发送后立即关闭", exact: true }),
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
  await page.route(`**${recordsPath}`, (route) => {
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
      response.url().endsWith(recordsPath) && response.status() === 500,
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

  const draft = "第一行\n第二行\n第三行\n第四行\n第五行";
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
