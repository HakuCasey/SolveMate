import { skillFixture } from "../apps/web/src/research/skills.test-support";
import { conversationFixture, mockAiSettings } from "./helpers/conversation";
import { test, expect, type Page } from "./desktop-fixture";
import { randomUUID } from "node:crypto";
import type { AppData, ChatFile, TurnInput } from "@solvemate/contracts";
import type { QueuedQuestion } from "../apps/web/src/ai/useSendQueue";
import { applyRecords } from "../apps/web/src/storage/application-records";

const imageId = "a".repeat(64) + ".png";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  "base64",
);

const draftFile = { id: "f".repeat(32), name: "草稿附件.txt", size: 20 };

const files: ChatFile[] = [
  "课程讲义.pdf",
  "课堂练习.docx",
  "长文件名用于确认省略显示与悬停完整名称的课程补充资料.txt",
  "第四份.txt",
].map((name, i) => ({ id: String(i + 1).repeat(32), name, size: 30 }));

async function setup(
  page: Page,
  options: {
    emptyDraft?: boolean;
    recoveredDraft?: boolean;
    queueOffline?: boolean;
  } = {},
) {
  // 只读取环境配置，所有写入及 AI 请求均由本用例接管。
  const response = await page.request.get("/local-api/v1/user/state", {
    headers: { "X-SolveMate-Client": "web" },
  });
  expect(response.ok()).toBe(true);
  const snapshot = (await response.json()) as {
    storeId: string;
    revision: number;
    value: AppData;
  };
  const data = snapshot.value;
  const skill = skillFixture(randomUUID());
  skill.title = "排队附件验收";
  data.questionResearch!.skills = [skill];
  data.questionResearch!.selectedSkillId = null;
  data.skillDrafts = {};
  const conversation = conversationFixture(data);
  conversation.id = randomUUID();
  conversation.status = "active";
  conversation.title = "排队附件测试";
  conversation.research = {
    kind: "skill-trial",
    skillId: skill.id,
    skillTitle: skill.title,
    instructions: skill.instructions,
    template: skill.template,
  };
  conversation.messages = [
    {
      id: randomUUID(),
      role: "user",
      content: "原测试消息",
      research: structuredClone(conversation.research),
    },
  ];
  conversation.turns = [];
  conversation.binding = null;
  conversation.bindings = [];
  data.conversations = [conversation];
  const reference = {
    title: "草稿引用",
    content: "原草稿引用内容",
    note: { noteId: "fixture-note", revision: 1 },
    selection: null,
    quoteKind: "selection" as const,
  };
  data.drafts = {
    [`conversation:${conversation.id}`]: {
      text: "尚未发送的原草稿",
      files: [draftFile],
      imageIds: [imageId],
      references: [{ id: "fixture-reference", reference }],
    },
  };
  if (options.emptyDraft)
    data.drafts[`conversation:${conversation.id}`] = {
      text: "",
      references: [],
    };
  let items: QueuedQuestion[] = [
    {
      id: randomUUID(),
      revision: 1,
      submitted: 1,
      text: "根据附件整理知识点",
      files: structuredClone(files),
      imageIds: [imageId, "b".repeat(64) + ".png", "c".repeat(64) + ".png"],
      references: [reference],
      readingContext: null,
    },
    {
      id: randomUUID(),
      revision: 1,
      submitted: 2,
      text: "",
      files: [files[2]],
      references: [],
      readingContext: null,
    },
  ];
  const draftKey = `conversation:${conversation.id}`;
  if (options.recoveredDraft) {
    data.drafts[draftKey] = { text: "底儿掉", references: [], research: null };
    items = [];
  }
  const originalId = items[0]?.id;
  let rejectTake = false;
  let rejectSend = false;
  const submitted: TurnInput[] = [];
  let queueOffline = options.queueOffline ?? false;
  const sent: QueuedQuestion[] = [];
  const uploads: ChatFile[] = [];
  await page.route("**/local-api/v1/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.endsWith("/state")) return route.fulfill({ json: snapshot });
    if (path.endsWith("/service-plan"))
      return route.fulfill({
        json: {
          selection: conversation.aiConfig,
          change: null,
          needsConfirmation: false,
          fromName: "",
          toName: "",
        },
      });
    if (path.includes("/send-queue/")) {
      if (queueOffline)
        return route.fulfill({
          status: 503,
          json: { detail: "队列暂时不可用" },
        });
      if (!path.includes(conversation.id))
        return route.fulfill({ json: { items: [], paused: false } });
      if (req.method() === "POST" && !path.endsWith("/resume")) {
        if (rejectSend)
          return route.fulfill({
            status: 503,
            json: { detail: "测试：发送失败，草稿保留。" },
          });
        const { turn } = req.postDataJSON();
        submitted.push(turn);
        items.push({ ...turn, revision: 1, submitted: Date.now() });
        const before = snapshot.value.drafts?.[draftKey];
        const changes = [
          {
            kind: "drafts",
            owner: "",
            id: draftKey,
            before: { position: 0, value: before },
            after: {
              position: 0,
              value: {
                text: "",
                references: [],
                research: before?.research,
                savedDrafts: before?.savedDrafts,
              },
            },
          },
        ];
        snapshot.value = applyRecords(snapshot.value, changes);
        snapshot.revision++;
        return route.fulfill({ json: { items, paused: true, changes } });
      }
      if (req.method() === "PUT") {
        const body = req.postDataJSON();
        if (path.endsWith("/order"))
          items = body.ordered.map((id: string) =>
            items.find((x) => x.id === id)!,
          );
        else {
          const item = items.find((x) => path.endsWith(x.id))!;
          if (!item || body.revision !== item.revision)
            return route.fulfill({
              status: 409,
              json: { detail: "待发送消息已更新，请重新读取。" },
            });
          if (body.action === "take") {
            if (rejectTake)
              return route.fulfill({
                status: 503,
                json: { detail: "测试：取回失败，请重试。" },
              });
            const before = snapshot.value.drafts?.[draftKey] ?? {
              text: "",
              references: [],
            };
            expect(body.expectedDraft).toEqual(before);
            const { savedDrafts = [], ...previous } = before;
            const retained =
              previous.text.trim() ||
              previous.files?.length ||
              previous.imageIds?.length ||
              previous.references.length;
            const next = {
              text: item.text,
              files: item.files,
              imageIds: item.imageIds,
              references: item.references.map((reference, i) => ({
                id: `${item.id}:${i}`,
                reference,
              })),
              readingContext: item.readingContext,
              research: conversation.research,
              savedDrafts: [...savedDrafts, ...(retained ? [previous] : [])],
            };
            const changes = [
              {
                kind: "drafts",
                owner: "",
                id: draftKey,
                before: { position: 0, value: before },
                after: { position: 0, value: next },
              },
            ];
            snapshot.value = applyRecords(snapshot.value, changes);
            snapshot.revision++;
            items = items.filter((x) => x !== item);
            return route.fulfill({
              json: { items, paused: !!items.length, changes },
            });
          }
          if (["remove", "send"].includes(body.action)) {
            if (body.action === "send") sent.push(structuredClone(item));
            items = items.filter((x) => x !== item);
          }
        }
      }
      return route.fulfill({
        json: { items, paused: !!items.length, canSteer: false },
      });
    }
    if (path.endsWith("/chat-files") && req.method() === "POST") {
      const file = {
        id: randomUUID().replaceAll("-", ""),
        name: new URL(req.url()).searchParams.get("name")!,
        size: req.postDataBuffer()?.length ?? 0,
      };
      uploads.push(file);
      return route.fulfill({ status: 201, json: file });
    }
    if (path.includes("/chat-images/"))
      return route.fulfill({ contentType: "image/png", body: png });
    if (path.endsWith("/chat-images") && req.method() === "POST")
      return route.fulfill({ json: { name: "d".repeat(64) + ".png" } });
    if (path.endsWith("/records")) {
      if (req.method() === "PUT" && req.postDataJSON().turn) {
        if (rejectSend)
          return route.fulfill({
            status: 503,
            json: { detail: "测试：发送失败，草稿保留。" },
          });
        submitted.push(req.postDataJSON().turn);
      }
      const changes = req.method() === "PUT" ? req.postDataJSON().changes : [];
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
    if (req.method() !== "GET")
      return route.fulfill({
        status: 409,
        json: { detail: "测试禁止真实写入及模型请求" },
      });
    return route.continue();
  });
  await mockAiSettings(page);
  await page.addInitScript((id) => {
    if (!sessionStorage.getItem("solvemate:conversation-tabs:v1"))
      sessionStorage.setItem(
        "solvemate:conversation-tabs:v1",
        JSON.stringify({
          "robot:workspace": { ids: [id], activeId: id },
        }),
      );
  }, conversation.id);
  await page.goto("/");
  async function openConversation() {
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "机器人", exact: true })
      .click();
    await page.getByRole("button", { name: "技能", exact: true }).click();
    const workspace = page.getByRole("region", { name: "技能管理" });
    await workspace
      .locator("aside")
      .getByRole("button", { name: skill.title, exact: true })
      .click();
    await workspace
      .getByRole("button", { name: "测试技能", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "测试技能", exact: true })
      .getByRole("button", { name: "继续当前对话" })
      .click();
  }
  await openConversation();
  const chat = page.getByRole("region", { name: "聊天栏" });
  const queue = chat.getByRole("region", { name: "待发送消息" });
  const form = chat.locator("form");
  const input = form.locator("textarea");
  if (!options.queueOffline && items.length) await expect(queue).toBeVisible();
  return {
    chat,
    queue,
    form,
    input,
    conversation,
    uploads,
    sent,
    originalId,
    openConversation,
    items: () => items,
    savedDraft: () => snapshot.value.drafts?.[draftKey],
    submitted,
    failTake: (value: boolean) => {
      rejectTake = value;
    },
    failSend: (value: boolean) => {
      rejectSend = value;
    },
    recoverQueue: () => {
      queueOffline = false;
    },
  };
}

async function drop(
  page: Page,
  form: ReturnType<Page["locator"]>,
  names: string[],
) {
  const transfer = await page.evaluateHandle((names) => {
    const data = new DataTransfer();
    names.forEach((name) =>
      data.items.add(
        new File(["test attachment"], name, { type: "text/plain" }),
      ),
    );
    return data;
  }, names);
  await form.dispatchEvent("drop", { dataTransfer: transfer });
  await transfer.dispose();
}

test("队列附件可辨识、可展开，窄窗口保持 10px 缩进与圆角贴合", async ({
  page,
}) => {
  const { queue, form, chat } = await setup(page);
  const first = queue.locator("li").first();
  await expect(first.getByText(files[0].name, { exact: true })).toBeVisible();
  await first.getByRole("button", { name: "查看全部 4 个文件附件" }).click();
  const all = page.getByRole("dialog", { name: "全部文件附件" });
  await expect(all.getByText(files[3].name, { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await first.getByRole("button", { name: "查看全部 3 张图片" }).click();
  await expect(
    page
      .getByRole("dialog", { name: "全部图片附件" })
      .getByRole("button", { name: "查看图片", exact: true }),
  ).toHaveCount(3);
  await page.keyboard.press("Escape");
  await expect(
    queue
      .locator("li")
      .nth(1)
      .getByRole("button", { name: `打开文件路径：${files[2].name}` }),
  ).toHaveAttribute("title", `打开文件路径：${files[2].name}`);
  for (const width of [1440, 900]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(async () =>
        Math.round(
          (await queue.boundingBox())!.x - (await form.boundingBox())!.x,
        ),
      )
      .toBe(10);
    await expect
      .poll(async () =>
        Math.round(
          (await form.boundingBox())!.width -
            (await queue.boundingBox())!.width,
        ),
      )
      .toBe(20);
    // 窗口缩放会触发输入框重新测量；在同一帧读取两者，避免混用重排前后的坐标。
    await expect
      .poll(() =>
        chat.evaluate((el) => {
          const queue = el
            .querySelector('[aria-label="待发送消息"]')!
            .getBoundingClientRect();
          const form = el.querySelector("form")!.getBoundingClientRect();
          return form.top - queue.bottom;
        }),
      )
      .toBeLessThan(0);
    expect(
      await form.evaluate((el) => getComputedStyle(el).borderTopLeftRadius),
    ).toBe("13px");
    expect(await queue.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: test.info().outputPath(`queue-${width}.png`),
    });
  }
});

async function takeFirst(page: Page, t: Awaited<ReturnType<typeof setup>>) {
  await t.queue
    .getByRole("button", { name: "编辑待发送消息：根据附件整理知识点" })
    .click();
  const dialog = page.getByRole("dialog", { name: "取回排队消息" });
  if (await dialog.count())
    await dialog.getByRole("button", { name: "取回编辑" }).click();
  await expect(t.input).toHaveValue("根据附件整理知识点");
}

test("取回前取消不改变内容；失败重试后附件引用完整，原草稿可恢复", async ({
  page,
}) => {
  const t = await setup(page);
  const edit = () =>
    t.queue
      .getByRole("button", { name: "编辑待发送消息：根据附件整理知识点" })
      .click();
  await edit();
  await page
    .getByRole("dialog", { name: "取回排队消息" })
    .getByRole("button", { name: "取消", exact: true })
    .click();
  await expect(t.input).toHaveValue("尚未发送的原草稿");
  expect(t.items()).toHaveLength(2);
  t.failTake(true);
  await edit();
  const dialog = page.getByRole("dialog", { name: "取回排队消息" });
  await dialog.getByRole("button", { name: "取回编辑" }).click();
  await expect(dialog.getByRole("alert")).toContainText("取回失败");
  expect(t.items()).toHaveLength(2);
  t.failTake(false);
  await dialog.getByRole("button", { name: "取回编辑" }).click();
  await expect(t.input).toHaveValue("根据附件整理知识点");
  expect(t.items()).toHaveLength(1);
  await expect(t.form.getByText(files[0].name, { exact: true })).toBeVisible();
  await expect(
    t.form.getByText("原草稿引用内容", { exact: true }),
  ).toBeVisible();
  await expect(
    t.form.getByRole("button", { name: "退出技能测试" }),
  ).toBeVisible();
  await expect(
    t.form.getByRole("button", { name: "保存待发送消息" }),
  ).toHaveCount(0);
  await t.input.fill("取回后修改");
  await drop(page, t.form, ["新附件.txt"]);
  await t.form.getByRole("button", { name: "恢复上一份草稿" }).click();
  await expect(t.input).toHaveValue("尚未发送的原草稿");
  await expect(t.form.getByText(draftFile.name, { exact: true })).toBeVisible();
  await t.form.getByRole("button", { name: "恢复上一份草稿" }).click();
  await expect(t.input).toHaveValue("取回后修改");
  await expect(t.form.getByText("新附件.txt", { exact: true })).toBeVisible();
});

test("取回后刷新和切换对话保留修改，反复测试与移除技能正常联动", async ({
  page,
}) => {
  const t = await setup(page);
  await takeFirst(page, t);
  await t.input.fill("刷新后继续的草稿");
  await drop(page, t.form, ["刷新附件.txt"]);
  await expect.poll(() => t.savedDraft()?.text).toBe("刷新后继续的草稿");
  await page.reload();
  await t.openConversation();
  await expect(t.input).toHaveValue("刷新后继续的草稿");
  await expect(t.form.getByText("刷新附件.txt", { exact: true })).toBeVisible();
  await t.chat.getByRole("button", { name: "在聊天栏新建对话" }).click();
  await t.chat.locator(`[id="chat-tab-${t.conversation.id}"]`).click();
  await expect(t.input).toHaveValue("刷新后继续的草稿");
  await t.form.getByRole("button", { name: "退出技能测试" }).click();
  await expect(
    t.form.getByRole("button", { name: "退出技能测试" }),
  ).toHaveCount(0);
  for (let i = 0; i < 2; i++) {
    await page.getByRole("button", { name: "测试技能", exact: true }).click();
    await page
      .getByRole("dialog", { name: "测试技能", exact: true })
      .getByRole("button", { name: "继续当前对话" })
      .click();
    await expect(
      t.form.getByRole("button", { name: "退出技能测试" }),
    ).toBeVisible();
    await expect(t.input).toHaveValue("刷新后继续的草稿");
  }
  await t.form.getByRole("button", { name: "恢复上一份草稿" }).click();
  await expect(t.input).toHaveValue("尚未发送的原草稿");
});

test("上键取最后一条，取回后清空不会锁住输入框，队列可继续移除", async ({
  page,
}) => {
  const t = await setup(page, { emptyDraft: true });
  await t.input.press("ArrowUp");
  await expect(t.form.getByText(files[2].name, { exact: true })).toBeVisible();
  expect(t.items()).toHaveLength(1);
  await t.form
    .getByRole("button", { name: `移除附件：${files[2].name}` })
    .click();
  await expect(
    t.form.getByRole("button", { name: "提问", exact: true }),
  ).toBeDisabled();
  await t.queue.getByRole("button", { name: /^移除待发送消息/ }).click();
  await expect(t.queue.locator("li")).toHaveCount(0);
  await t.input.press("ArrowUp");
  await expect(t.input).toHaveValue("原测试消息");
});

test("已有附件但没有文字，上键先确认并可恢复原草稿", async ({ page }) => {
  const t = await setup(page);
  await t.input.fill("");
  await t.input.press("ArrowUp");
  const dialog = page.getByRole("dialog", { name: "取回排队消息" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "取回编辑" }).click();
  await expect(t.form.getByText(files[2].name, { exact: true })).toBeVisible();
  await t.form.getByRole("button", { name: "恢复上一份草稿" }).click();
  await expect(t.form.getByText(draftFile.name, { exact: true })).toBeVisible();
});

test("旧版编辑项迁移为草稿后，测试技能立即显示引用且保留输入", async ({
  page,
}) => {
  const t = await setup(page, { recoveredDraft: true });
  await expect(t.input).toHaveValue("底儿掉");
  await expect(
    t.form.getByRole("button", { name: "退出技能测试" }),
  ).toBeVisible();
  await expect(
    t.form.getByRole("button", { name: "取消编辑待发送消息" }),
  ).toHaveCount(0);
  await expect(
    t.form.getByRole("button", { name: "提问", exact: true }),
  ).toBeEnabled();
  await t.form.getByRole("button", { name: "退出技能测试" }).click();
  await page.getByRole("button", { name: "测试技能", exact: true }).click();
  await page
    .getByRole("dialog", { name: "测试技能", exact: true })
    .getByRole("button", { name: "继续当前对话" })
    .click();
  await expect(
    t.form.getByRole("button", { name: "退出技能测试" }),
  ).toBeVisible();
});

test("取回后使用普通发送，发送失败保留草稿和技能附件", async ({ page }) => {
  const t = await setup(page);
  await takeFirst(page, t);
  await t.input.fill("修改后发送");
  t.failSend(true);
  await t.form.getByRole("button", { name: "提问", exact: true }).click();
  await expect(
    t.chat.getByRole("status").filter({ hasText: "发送失败" }),
  ).toBeVisible();
  await expect(t.input).toHaveValue("修改后发送");
  await expect(t.form.getByText(files[0].name, { exact: true })).toBeVisible();
  t.failSend(false);
  await t.form.getByRole("button", { name: "提问", exact: true }).click();
  await expect.poll(() => t.submitted.length).toBe(1);
  expect(t.submitted[0].files).toEqual(files);
  expect(t.items().at(-1)?.text).toBe("修改后发送");
  expect(t.items()[0].text).toBe("");
  expect(t.submitted[0].research?.skillId).toBe(
    t.conversation.research?.skillId,
  );
  await expect(t.input).toHaveValue("");
  await t.form.getByRole("button", { name: "恢复上一份草稿" }).click();
  await expect(t.input).toHaveValue("尚未发送的原草稿");
});

test("队列首次读取失败后，恢复连接能直接读回排队消息", async ({ page }) => {
  const t = await setup(page, { queueOffline: true });
  await expect(t.input).toBeVisible();
  // 等待首次失败完成，再触发正常的窗口重新联网事件。
  await page.waitForTimeout(1100);
  t.recoverQueue();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(t.queue).toBeVisible();
  await expect(
    t.queue.getByText("根据附件整理知识点", { exact: true }),
  ).toBeVisible();
  await expect(t.input).toHaveValue("尚未发送的原草稿");
});
