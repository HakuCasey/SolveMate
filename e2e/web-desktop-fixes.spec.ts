import { test, expect, type Page } from "./desktop-fixture";
import { expectCompletedReply } from "./helpers/reply";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Conversation } from "@solvemate/contracts";

// 本组会写入学习区间、笔记和专用 AI 对话，只允许独立 Web 实例。
test.skip(
  process.env.SOLVEMATE_E2E_DESKTOP === "1" ||
    process.env.SOLVEMATE_E2E_ISOLATED !== "1",
  "网页版专项需要独立实例",
);
const baseURL = process.env.SOLVEMATE_E2E_BASE_URL;
const headers = { "X-SolveMate-Client": "web", Origin: baseURL ?? "" };
test.beforeEach(async ({ page }, info) => {
  expect(process.env.SOLVEMATE_E2E_ISOLATED, "必须显式使用独立测试数据").toBe(
    "1",
  );
  expect(baseURL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect(baseURL).not.toBe("http://127.0.0.1:4173");
  if (!/WB-(04|09)/.test(info.title)) return;
  test.skip(process.env.SOLVEMATE_E2E_REAL_AI !== "1", "需要专用真实 AI 配置");
  const config = JSON.parse(
    await readFile(process.env.SOLVEMATE_E2E_AI_CONFIG!, "utf8"),
  );
  expect(config.provider).toBe("deepseek-harness");
  const response = await page.request.put("/local-api/v1/settings", {
    headers,
    data: { ...config, makeDefault: true },
  });
  expect(response.ok(), await response.text()).toBe(true);
});
test.afterEach(async ({ page }, info) => {
  if (
    !/WB-(04|09)/.test(info.title) ||
    process.env.SOLVEMATE_E2E_REAL_AI !== "1"
  )
    return;
  const response = await page.request.get("/local-api/v1/user/state", {
    headers,
  });
  if (response.ok())
    await info.attach("registered-web-ai-state", {
      body: await response.text(),
      contentType: "application/json",
    });
});
async function nav(page: Page, name: string) {
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name, exact: true })
    .click();
}
async function current(page: Page): Promise<Conversation> {
  const tab = page
    .getByRole("region", { name: "聊天栏" })
    .getByRole("tab", { selected: true });
  const id = (await tab.getAttribute("id"))!.replace(/^chat-tab-/, "");
  const state = await (
    await page.request.get("/local-api/v1/user/state", { headers })
  ).json();
  return state.value.conversations.find((item: Conversation) => item.id === id);
}
async function send(page: Page, question: string) {
  await page
    .getByRole("region", { name: "聊天栏" })
    .getByRole("textbox")
    .fill(question);
  await page.getByRole("button", { name: "提问", exact: true }).click();
}
async function fresh(page: Page) {
  await page.goto("/");
  await nav(page, "对话");
  await page.getByRole("button", { name: "新建对话", exact: true }).click();
}

test("WB-01 学习段位回退、休息统计与提醒确认", async ({ page }, info) => {
  const { storeId } = await (
    await page.request.get("/local-api/v1/user/study", { headers })
  ).json();
  const start = new Date();
  start.setDate(start.getDate() - 9);
  start.setHours(8, 0, 0, 0);
  const response = await page.request.post("/local-api/v1/user/study", {
    headers,
    data: {
      expectedStoreId: storeId,
      intervals: [
        { startMs: start.getTime(), endMs: start.getTime() + 8 * 3_600_000 },
      ],
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const saved = await response.json();
  expect(saved.rank).toMatchObject({
    milliseconds: 7 * 3_600_000,
    restDays: 8,
  });
  await page.goto("/");
  const dialog = page.getByRole("alertdialog", {
    name: "逆水行舟",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("连续休息超过 7 天，累计学习段位已回退。");
  await page.screenshot({ path: info.outputPath("rank-decline.png") });
  await dialog.getByRole("button", { name: "好的", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await page
    .getByRole("button", { name: "炼气 · 已点亮", exact: true })
    .click();
  await expect(page.getByText("连续学习/休息", { exact: true })).toBeVisible();
  await expect(page.getByText("0/8", { exact: false })).toBeVisible();
  await expect(dialog).toBeHidden();
  const current = await (
    await page.request.get("/local-api/v1/user/study", { headers })
  ).json();
  expect(current.rank.acknowledged).toBe(saved.rank.decline.id);
  expect(current.days[0].milliseconds).toBe(8 * 3_600_000);
});

test("WB-05 刚输入即刷新，普通草稿连续重开不丢失", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  for (const name of [
    "学科",
    "机器人",
    "笔记",
    "发现",
    "教研室",
    "对话",
    "笔记",
    "学科",
    "对话",
    "发现",
    "机器人",
    "对话",
  ])
    await nav(page, name);
  const editor = page.getByRole("textbox", { name: "向阅读助手提问" });
  await editor.fill("");
  await expect(
    page.getByRole("button", { name: "提问", exact: true }),
  ).toBeDisabled();
  await editor.fill(" ");
  await editor.press("Enter");
  await expect(
    page.getByRole("button", { name: "提问", exact: true }),
  ).toBeDisabled();
  await editor.fill("长".repeat(10010));
  expect((await editor.inputValue()).length).toBe(10000);
  await editor.fill("快速切页后保留的草稿");
  for (let i = 0; i < 3; i++) {
    await page.reload();
    await expect(editor).toHaveValue("快速切页后保留的草稿");
  }
  const context = page.context();
  await editor.fill("立即关闭标签页也应保存的草稿");
  await page.close();
  const reopened = await context.newPage();
  await reopened.goto("/");
  await nav(reopened, "对话");
  await expect(
    reopened.getByRole("textbox", { name: "向阅读助手提问" }),
  ).toHaveValue("立即关闭标签页也应保存的草稿");
  expect(errors).toEqual([]);
});

test("WB-06 非法 PDF 页码回车恢复，正常页码可跳转", async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1000 });
  await page.goto("/");
  await nav(page, "学科");
  await page
    .getByRole("navigation", { name: "学科", exact: true })
    .getByRole("button", { name: "C 语言", exact: true })
    .click();
  await page
    .getByRole("region", { name: "学习资料列表" })
    .getByRole("button", { name: /^C 语言示例教材/ })
    .click();
  const number = page.getByLabel("资料页码");
  await expect(number).toHaveValue("1");
  for (const value of ["0", "-1", "99999", ""]) {
    await number.fill(value);
    await number.press("Enter");
    await expect(number).toHaveValue("1");
  }
});

test("WB-11 清空笔记后不可保存，重新输入后保存成功", async ({ page }) => {
  await page.goto("/");
  await nav(page, "笔记");
  const list = page.getByRole("region", { name: "笔记列表" });
  await list.getByRole("button", { name: "未分类", exact: true }).click();
  await list
    .getByRole("button", { name: "支持向量机：从间隔到分类", exact: true })
    .first()
    .click();
  const reader = page.getByRole("region", { name: "笔记阅读区", exact: true });
  await reader.getByRole("button", { name: "编辑笔记", exact: true }).click();
  const body = reader.getByRole("textbox", { name: "笔记正文", exact: true });
  // 定位正文文字，避免点击编辑器中心恰好选中图片；图片的全选作用域不同。
  await body.locator("[data-slate-leaf]").first().click();
  await body.press("ControlOrMeta+A");
  await body.press("Backspace");
  await expect(body.locator("[data-slate-string]")).toHaveCount(0);
  await expect(
    reader.getByRole("button", { name: "保存", exact: true }),
  ).toBeDisabled();
  await body.fill("恢复后的正文");
  await reader.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    reader.getByRole("button", { name: "编辑笔记", exact: true }),
  ).toBeVisible();
  await expect(reader).toContainText("恢复后的正文");
});

test("WB-04 真实 DSH 停止后终态一致，指定队列消息可以发送", async ({
  page,
}, info) => {
  test.setTimeout(600_000);
  await fresh(page);
  await send(
    page,
    "这是Web 停止与排队验收。请通过工具等待 30 秒，然后只回复“等待完成”。",
  );
  await expect(
    page.getByRole("button", { name: "停止生成", exact: true }),
  ).toBeVisible();
  const firstQueued = `保留队列 ${randomUUID().slice(0, 8)}`;
  const secondQueued = `现在只回复 已收到 ${randomUUID().slice(0, 8)}`;
  await send(page, firstQueued);
  await send(page, secondQueued);
  const queue = page.getByRole("region", { name: "待发送消息" });
  await expect(queue.locator("li")).toHaveCount(2);
  await page.getByRole("button", { name: "停止生成", exact: true }).click();
  await expect(queue.getByText("发送已暂停")).toBeVisible({ timeout: 45_000 });
  // 队列暂停早于原生任务取消完成；等待执行库的真实终态，再核对正式对话。
  const stoppingId = (await current(page)).turns.at(-1)!.id;
  await expect
    .poll(
      async () => {
        const response = await page.request.get(
          `/local-api/v1/turns/${stoppingId}`,
          { headers },
        );
        return (await response.json()).status;
      },
      { timeout: 45000 },
    )
    .toBe("cancelled");
  const stopped = (await current(page)).turns.at(-1)!;
  const execution = await (
    await page.request.get(`/local-api/v1/turns/${stopped.id}`, { headers })
  ).json();
  expect(stopped.status).toBe("cancelled");
  expect(execution.status).toBe(stopped.status);
  await queue
    .getByRole("button", { name: `发送这条：${secondQueued}`, exact: true })
    .click();
  await expectCompletedReply(page, secondQueued);
  await expect(queue).toContainText(firstQueued);
  await expect(queue.locator("li")).toHaveCount(1);
  await page.getByRole("textbox", { name: "向阅读助手提问" }).press("ArrowUp");
  await expect(
    page.getByRole("textbox", { name: "向阅读助手提问" }),
  ).toHaveValue(firstQueued);
  await page.getByRole("textbox", { name: "向阅读助手提问" }).fill("");
  await expect(queue.locator("li")).toHaveCount(0);
  await info.attach("queue-native-result", {
    body: JSON.stringify(await current(page)),
    contentType: "application/json",
  });
});

test("WB-09 真实 DSH 与 Hermes 切换、取消保留草稿、最新配置发送", async ({
  page,
}, info) => {
  test.setTimeout(900_000);
  const writeHeaders = { ...headers, Origin: baseURL! };
  await fresh(page);
  const token = `SWITCH-${randomUUID().slice(0, 8)}`;
  const first = `记住标记 ${token}，只回答收到。`;
  await send(page, first);
  await expectCompletedReply(page, first);
  const original = await current(page);
  const dsh = original.turns.at(-1)!;
  const executablePath =
    process.env.SOLVEMATE_TEST_HERMES_PATH ??
    join(homedir(), ".local/bin/hermes");
  const detection = await page.request.post("/local-api/v1/detect", {
    headers: writeHeaders,
    data: { provider: "hermes", executablePath },
  });
  expect(detection.ok(), await detection.text()).toBe(true);
  const options = await detection.json();
  const model = options.models.find((item: { value: string }) =>
    /deepseek.*pro.*0813/i.test(item.value),
  );
  expect(model, "Hermes 中需要已配置 DeepSeek V4 Pro 0813").toBeTruthy();
  const saved = await page.request.put("/local-api/v1/settings", {
    headers: writeHeaders,
    data: {
      provider: "hermes",
      executablePath,
      model: model.value,
      makeDefault: true,
    },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const followup = "第一条消息中的标记是什么？只回答标记。";
  await send(page, followup);
  const confirm = page.getByRole("alertdialog", { name: "重建会话并发送？" });
  await expect(confirm).toContainText("Hermes");
  await confirm.getByRole("button", { name: "取消", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "向阅读助手提问" }),
  ).toHaveValue(followup);
  expect((await current(page)).turns).toHaveLength(1);
  await page.getByRole("button", { name: "提问", exact: true }).click();
  await confirm.getByRole("button", { name: "继续发送" }).click();
  await expectCompletedReply(page, followup);
  const hermes = await current(page);
  expect(hermes.turns.at(-1)!.connectionId).toBe("hermes-local");
  expect(hermes.turns.at(-1)!.externalSessionId).toBeTruthy();
  expect(hermes.messages.at(-1)!.content).toContain(token);
  const settings = await (
    await page.request.get("/local-api/v1/settings", { headers })
  ).json();
  expect(
    (
      await page.request.put("/local-api/v1/default-connection", {
        headers: writeHeaders,
        data: {
          expectedRevision: settings.preferencesRevision,
          connectionId: "deepseek-local",
          modelId: dsh.model,
        },
      })
    ).ok(),
  ).toBe(true);
  const back = "再次核对第一条消息里的标记，只回答标记。";
  await send(page, back);
  await expect(confirm).toContainText("DSH");
  await confirm.getByRole("button", { name: "继续发送" }).click();
  await expectCompletedReply(page, back);
  const returned = await current(page);
  expect(returned.turns.at(-1)!.connectionId).toBe("deepseek-local");
  expect(returned.turns.at(-1)!.externalSessionId).not.toBe(
    dsh.externalSessionId,
  );
  expect(returned.messages.at(-1)!.content).toContain(token);
  await info.attach("registered-switch-sessions", {
    body: JSON.stringify(
      returned.turns.map((t) => ({
        id: t.id,
        connectionId: t.connectionId,
        externalSessionId: t.externalSessionId,
      })),
    ),
    contentType: "application/json",
  });
});
