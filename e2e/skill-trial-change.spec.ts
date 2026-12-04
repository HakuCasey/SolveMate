import { skillFixture } from "../apps/web/src/research/skills.test-support";
import { conversationFixture, mockAiSettings } from "./helpers/conversation";
import { test, expect, type Page } from "./desktop-fixture";
import { randomUUID } from "node:crypto";
import type { AppData, TurnInput } from "@solvemate/contracts";
import { applyRecords } from "../apps/web/src/storage/application-records";

// 浏览器内模拟快照和写入，不修改个人数据，也不调用真实模型。
async function setup(page: Page, withReferences = false) {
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
  skill.title = "技能变更弹窗验收";
  skill.instructions.content = "修改后的指令";
  skill.template.content = "# 输出";
  data.questionResearch!.skills = [skill];
  data.questionResearch!.selectedSkillId = null;
  data.skillDrafts = {};
  const conversation = conversationFixture(data);
  conversation.id = randomUUID();
  conversation.status = "active";
  conversation.title = "原测试对话";
  conversation.research = {
    kind: "skill-trial",
    skillId: skill.id,
    skillTitle: skill.title,
    instructions: { ...skill.instructions, content: "旧指令" },
    template: skill.template,
  };
  conversation.messages = [
    {
      id: randomUUID(),
      role: "user",
      content: "之前的测试问题",
      research: structuredClone(conversation.research),
    },
  ];
  conversation.turns = [];
  conversation.binding = null;
  conversation.bindings = [];
  data.conversations = [conversation];
  if (withReferences)
    data.drafts = {
      [`conversation:${conversation.id}`]: {
        text: "",
        references: [
          {
            id: "test-reference",
            reference: {
              title: "测试选段",
              content: "这里是引用的原文",
              note: { noteId: "test-note", revision: 1 },
              selection: null,
              quoteKind: "selection",
            },
          },
        ],
        imageIds: ["a".repeat(64) + ".png"],
      },
    };

  const sent: TurnInput[] = [];
  const uploads: { id: string; name: string; size: number }[] = [];
  let rejectSend = false;
  await page.route("**/local-api/v1/user/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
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
    if (path.includes("/send-queue/") && request.method() === "GET")
      return route.fulfill({ json: { items: [], paused: false } });
    if (path.endsWith("/chat-files") && request.method() === "POST") {
      const file = {
        id: randomUUID().replaceAll("-", ""),
        name: new URL(request.url()).searchParams.get("name")!,
        size: request.postDataBuffer()?.length ?? 0,
      };
      uploads.push(file);
      return route.fulfill({ status: 201, json: file });
    }
    if (path.endsWith("/state")) return route.fulfill({ json: snapshot });
    if (path.endsWith("/records")) {
      if (request.method() === "PUT" && request.postDataJSON().turn) {
        if (rejectSend)
          return route.fulfill({
            status: 503,
            json: { detail: "测试：保存失败，原输入保留。" },
          });
        sent.push(request.postDataJSON().turn);
      }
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
    if (request.method() !== "GET")
      return route.fulfill({
        status: 400,
        json: { detail: "本用例不执行真实写入" },
      });
    await route.continue();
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
  return {
    workspace,
    conversation,
    sent,
    uploads,
    setRejectSend: (value: boolean) => {
      rejectSend = value;
    },
    snapshot,
    chat: page.getByRole("region", { name: "聊天栏" }),
    dialog: page.getByRole("dialog", { name: "测试技能", exact: true }),
    testButton: workspace.getByRole("button", {
      name: "测试技能",
      exact: true,
    }),
  };
}

test("技能变化后取消、恢复旧对话、新开测试与草稿保留", async ({ page }) => {
  const { workspace, conversation, chat, dialog, testButton } =
    await setup(page);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await chat.locator("textarea").fill("编辑技能时的草稿");
  await testButton.click();
  await expect(dialog).toContainText(
    "当前对话已有历史消息，是否开启新对话测试技能？",
  );
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(testButton).toBeVisible();
  await expect(chat.locator("textarea")).toHaveValue("编辑技能时的草稿");
  await testButton.click();
  await dialog.getByRole("button", { name: "继续当前对话" }).click();
  await expect(chat.getByRole("tab", { selected: true })).toHaveAttribute(
    "id",
    `chat-tab-${conversation.id}`,
  );
  await expect(chat.getByText("之前的测试问题", { exact: true })).toBeVisible();
  await chat.locator("textarea").fill("原测试对话草稿");
  await workspace
    .getByLabel("技能指令", { exact: true })
    .fill("再次修改的指令");
  await expect(chat.locator("textarea")).toHaveValue("原测试对话草稿");
  await testButton.click();
  await page.screenshot({ path: "test-results/skill-change-dialog.png" });
  await dialog.getByRole("button", { name: "开启新对话" }).click();
  const tab = chat.getByRole("tab", { selected: true });
  await expect(dialog).toHaveCount(0);
  const newId = await tab.getAttribute("id");
  expect(newId).not.toBe(`chat-tab-${conversation.id}`);
  const created = await page.evaluate((id) => {
    const pending = JSON.parse(
      sessionStorage.getItem("solvemate:pending-conversation-tabs:v1") ?? "{}",
    );
    return pending[id!.replace("chat-tab-", "")].conversation;
  }, newId);
  expect(created.research.kind).toBe("skill-trial");
  expect(created.research.instructions.content).toBe("再次修改的指令");
  expect(created.messages).toEqual([]);
  expect(created.binding).toBeNull();
  await expect(chat.locator("textarea")).toHaveValue("原测试对话草稿");
  await expect(chat.getByRole("tab")).toHaveCount(2);
  await testButton.click();
  await expect(dialog).toHaveCount(0);
  await expect(tab).toHaveAttribute("id", newId!);
  await chat.getByRole("tab", { name: "原测试对话", exact: true }).click();
  await expect(chat.locator("textarea")).toHaveValue("原测试对话草稿");
  // 有历史时始终询问；是否修改和是否已挂技能不改变这个判断。
  await workspace.getByLabel("技能指令", { exact: true }).fill("旧指令");
  await workspace.getByLabel("技能名称", { exact: true }).fill("只改名称");
  await testButton.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "继续当前对话" }).click();
  await expect(tab).toHaveAttribute("id", `chat-tab-${conversation.id}`);
  expect(errors).toEqual([]);
});

test("新建失败保留选择弹窗与编辑状态，仍可打开原对话", async ({ page }) => {
  const { workspace, conversation, chat, dialog, testButton } =
    await setup(page);
  await testButton.click();
  await page.evaluate(() => {
    const original = crypto.randomUUID.bind(crypto);
    crypto.randomUUID = () => {
      crypto.randomUUID = original;
      throw new Error("无法创建测试页签");
    };
  });
  await dialog.getByRole("button", { name: "开启新对话" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("无法创建测试页签");
  // 模态弹窗会把背景从无障碍树隐藏，使用 DOM 检查仍停留在编辑状态。
  await expect(
    page
      .locator('[aria-label="技能管理"] button')
      .filter({ hasText: "测试技能" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "继续当前对话" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(chat.getByRole("tab", { selected: true })).toHaveAttribute(
    "id",
    `chat-tab-${conversation.id}`,
  );
  await expect(
    workspace.getByRole("button", { name: "测试技能", exact: true }),
  ).toBeVisible();
});

for (const fresh of [false, true])
  test(`发送时检查未保存技能，${fresh ? "新对话" : "原对话"}携带文件`, async ({
    page,
  }) => {
    const { workspace, chat, dialog, testButton, conversation, sent, uploads } =
      await setup(page, true);
    await testButton.click();
    await dialog.getByRole("button", { name: "继续当前对话" }).click();
    await workspace
      .getByLabel("技能指令", { exact: true })
      .fill("发送前刚修改，尚未保存");
    await chat.locator("textarea").fill("带着附件测试");
    const transfer = await page.evaluateHandle(() => {
      const value = new DataTransfer();
      value.items.add(
        new File(["example"], "测试 文件.txt", { type: "text/plain" }),
      );
      value.items.add(
        new File(["second"], "第二份.txt", { type: "text/plain" }),
      );
      return value;
    });
    await chat
      .locator("form")
      .dispatchEvent("drop", { dataTransfer: transfer });
    await expect(
      chat.getByRole("button", {
        name: "移除附件：测试 文件.txt",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      chat.getByRole("button", { name: "移除附件：第二份.txt", exact: true }),
    ).toBeVisible();
    await chat.locator("textarea").press("Enter");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(chat.locator("textarea")).toHaveValue("带着附件测试");
    expect(sent).toHaveLength(0);
    await chat.locator("textarea").press("Enter");
    await dialog
      .getByRole("button", { name: fresh ? "开启新对话" : "打开原对话" })
      .click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0].conversationId === conversation.id).toBe(!fresh);
    expect(sent[0].text).toBe("带着附件测试");
    expect(sent[0].files).toEqual(uploads);
    expect(sent[0].imageIds).toEqual(["a".repeat(64) + ".png"]);
    expect(sent[0].references[0].content).toBe("这里是引用的原文");
    expect(sent[0].research?.instructions.content).toBe(
      "发送前刚修改，尚未保存",
    );
    await expect(
      chat.getByRole("tabpanel").getByText("带着附件测试", { exact: true }),
    ).toBeVisible();
    await expect(chat.locator("textarea")).toHaveValue("");
    await page.screenshot({
      path: `test-results/skill-send-${fresh ? "new" : "existing"}-files.png`,
    });
  });

test("单附件可发送；保存失败保留输入和附件", async ({ page }) => {
  const { chat, dialog, testButton, setRejectSend, sent } = await setup(page);
  await testButton.click();
  await dialog.getByRole("button", { name: "继续当前对话" }).click();
  const transfer = await page.evaluateHandle(() => {
    const value = new DataTransfer();
    value.items.add(
      new File(["only file"], "附件.txt", { type: "text/plain" }),
    );
    return value;
  });
  await chat.locator("form").dispatchEvent("drop", { dataTransfer: transfer });
  await expect(
    chat.getByRole("button", { name: "移除附件：附件.txt", exact: true }),
  ).toBeVisible();
  setRejectSend(true);
  await chat.locator("textarea").press("Enter");
  await expect(
    chat.getByText("测试：保存失败，原输入保留。", { exact: true }),
  ).toBeVisible();
  await expect(
    chat.getByRole("button", { name: "移除附件：附件.txt", exact: true }),
  ).toBeVisible();
  setRejectSend(false);
  await chat.locator("textarea").press("Enter");
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0].text).toBe("");
  expect(sent[0].files?.[0].name).toBe("附件.txt");
});

test("已有技能引用无需再点测试，发送读取未保存的最新指令和模板", async ({
  page,
}) => {
  const { workspace, chat, dialog, sent, conversation, snapshot } =
    await setup(page);
  await expect(
    chat.getByRole("button", { name: "退出技能测试" }),
  ).toBeVisible();
  await workspace
    .getByLabel("技能指令", { exact: true })
    .fill("直接发送使用的新指令");
  await workspace.getByLabel("输出模板", { exact: true }).fill("# 新模板");
  await chat.locator("textarea").fill("不点测试按钮，直接发送");
  await chat.locator("textarea").press("Enter");
  await expect(dialog).toContainText("技能已修改");
  await dialog.getByRole("button", { name: "打开原对话" }).click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0].research?.instructions.content).toBe("直接发送使用的新指令");
  expect(sent[0].research?.template.content).toBe("# 新模板");
  const original = snapshot.value.conversations.find(
    (item) => item.id === conversation.id,
  )!;
  expect(original.messages[0].research?.instructions.content).toBe("旧指令");
});
