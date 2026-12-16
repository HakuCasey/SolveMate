import {
  mockMemoryWindow,
  test,
  expect,
  type Page,
  origin,
  writableInstance,
  type Locator,
  resizeWindow,
  desktop,
} from "./desktop-fixture";
import {
  applyRecords,
  recordChanges,
} from "../apps/web/src/storage/application-records";
import { skillFixture } from "../apps/web/src/research/skills.test-support";
import { mockAiSettings, conversationFixture } from "./helpers/conversation";
import { randomUUID } from "node:crypto";
import type {
  AppData,
  TurnInput,
  ConversationMetadata,
  Conversation,
} from "@solvemate/contracts";
import fixtures from "../packages/contracts/fixtures/ai-metadata.json" with { type: "json" };
import { aiSettings } from "../apps/web/src/ai/fixtures.test-support";
import { createRequire } from "node:module";
import appSchema from "../packages/contracts/app-data.schema.json" with { type: "json" };
import aiSchema from "../packages/contracts/ai-metadata.schema.json" with { type: "json" };
import { readFileSync } from "node:fs";
import { startIsolatedWebServer } from "./helpers/study";
import ppt from "../packages/contracts/ppt-generation.json" with { type: "json" };

test.describe("技能草稿、分组、只读与保存冲突处理", () => {
  test("技能草稿、分组、只读、测试切换和教研室取消技能", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1440, height: 1000 });
    // 首次打开由应用创建初始数据，独立空目录也能直接运行本用例。
    await page.goto("/");
    await expect(
      page.getByRole("navigation", { name: "功能菜单" }),
    ).toBeVisible();
    // 固定技能目录及空对话，全部写入留在内存，不依赖个人历史或社区安装状态。
    const response = await page.request.get("/local-api/v1/user/state", {
      headers: { "X-SolveMate-Client": "web" },
    });
    expect(response.ok()).toBe(true);
    const snapshot = await response.json();
    snapshot.value.conversations = [];
    snapshot.value.drafts = {};
    snapshot.value.skillDrafts = {};
    snapshot.value.questionResearch = {
      source: null,
      conversationId: null,
      selectedSkillId: null,
      skills: [
        { ...skillFixture("test-custom"), title: "PPT 生成" },
        {
          ...skillFixture("test-community"),
          source: "official",
          version: "a".repeat(64),
        },
      ],
    };
    snapshot.value.drafts = {
      // 本机升级后的形态；升级、事务回滚和重复执行由本机服务用例验证。
      "robot:workspace": {
        text: "当前输入仍保留",
        references: [],
        savedDrafts: [{ text: "旧编辑入口的未发送输入", references: [] }],
      },
    };
    await page.route("**/local-api/v1/user/**", async (route) => {
      const request = route.request(),
        path = new URL(request.url()).pathname;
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
      if (path.includes("/send-queue/"))
        return route.fulfill({ json: { items: [], paused: false } });
      if (request.method() !== "GET")
        return route.fulfill({
          status: 409,
          json: { detail: "本用例禁止真实写入和模型请求" },
        });
      await route.continue();
    });
    await mockAiSettings(page);
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "功能菜单" });
    await nav.getByRole("button", { name: "机器人", exact: true }).click();
    await page.getByRole("button", { name: "技能", exact: true }).click();
    const workspace = page.getByRole("region", { name: "技能管理" });
    const roster = workspace.locator("aside");
    await expect(
      roster.getByRole("button", { name: "社区技能库" }),
    ).toHaveCount(0);
    const title = workspace.getByLabel("技能名称", { exact: true });
    await roster.getByRole("button", { name: "PPT 生成", exact: true }).click();
    await expect(
      roster.getByRole("button", { name: "调整顺序：PPT 生成", exact: true }),
    ).toBeVisible();
    const editableFieldClass = await workspace
      .getByLabel("技能指令", { exact: true })
      .getAttribute("class");
    await expect(
      roster.getByRole("button", { name: "自定义", exact: true }),
    ).toHaveAttribute("aria-expanded", "true");
    await expect(
      roster.getByRole("button", { name: "社区", exact: true }),
    ).toHaveAttribute("aria-expanded", "true");
    await workspace
      .getByRole("button", { name: "新建技能", exact: true })
      .click();
    await expect(title).toHaveValue(/^技能 \d+$/);
    await expect(
      roster.getByRole("button", {
        name: `调整顺序：${await title.inputValue()}`,
        exact: true,
      }),
    ).toBeDisabled();
    const name = `技能交互验收 ${Date.now()}`;
    await title.fill(name);
    await workspace
      .getByLabel("技能指令", { exact: true })
      .fill("仅用于界面验证，回答时先说明结论。");
    await workspace
      .getByLabel("输出模板", { exact: true })
      .fill("# 结论\n\n简短说明。");
    // 空对话只挂引用，不新建页签或清空输入；移除、重新挂载均保留草稿。
    const chat = page.getByRole("region", { name: "聊天栏" });
    await expect(chat.locator("textarea")).toHaveValue("当前输入仍保留");
    await chat
      .getByRole("button", { name: "恢复上一份草稿", exact: true })
      .click();
    await expect(chat.locator("textarea")).toHaveValue(
      "旧编辑入口的未发送输入",
    );
    await chat
      .getByRole("button", { name: "恢复上一份草稿", exact: true })
      .click();
    await expect(chat.locator("textarea")).toHaveValue("当前输入仍保留");
    await chat.locator("textarea").fill("编辑对话草稿");
    const initialTabs = await chat.getByRole("tab").count();
    await workspace
      .getByRole("button", { name: "测试技能", exact: true })
      .click();
    await expect(chat.locator("textarea")).toHaveValue("编辑对话草稿");
    await expect(chat.getByRole("tab")).toHaveCount(initialTabs);
    await expect(
      chat.getByRole("button", { name: "退出技能测试", exact: true }),
    ).toBeVisible();
    await chat.locator("textarea").fill("测试对话草稿");
    await chat
      .getByRole("button", { name: "退出技能测试", exact: true })
      .click();
    await expect(chat.locator("textarea")).toHaveValue("测试对话草稿");
    await workspace
      .getByRole("button", { name: "测试技能", exact: true })
      .click();
    await expect(chat.locator("textarea")).toHaveValue("测试对话草稿");
    await chat
      .getByRole("button", { name: "退出技能测试", exact: true })
      .click();
    // 未保存条目可复制，复制的正文必须包含刚才的修改。
    await roster
      .getByRole("button")
      .filter({ hasText: name })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "复制", exact: true }).click();
    await expect(title).toHaveValue(`${name}（副本）`);
    await expect(workspace.getByLabel("技能指令", { exact: true })).toHaveValue(
      "仅用于界面验证，回答时先说明结论。",
    );
    await workspace.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      workspace.getByRole("button", { name: "保存", exact: true }),
    ).toBeDisabled();
    // 单窗口反复保存：立即保存与等待草稿落盘都必须使用新基线，不得自己制造冲突。
    const savedId = snapshot.value.questionResearch.skills.find(
      (skill: { title: string }) => skill.title === `${name}（副本）`,
    ).id;
    const instructions = workspace.getByLabel("技能指令", { exact: true });
    for (const waitForDraft of [false, true]) {
      const text = `连续编辑 ${waitForDraft ? "等待落盘" : "立即保存"}`;
      await instructions.fill(text);
      if (waitForDraft) {
        await expect
          .poll(() => snapshot.value.skillDrafts[savedId]?.instructions)
          .toBe(text);
      }
      await workspace
        .getByRole("button", { name: "保存", exact: true })
        .click();
      await expect(
        workspace.getByRole("button", { name: "保存", exact: true }),
      ).toBeDisabled();
      await expect(
        page.getByRole("dialog", { name: "保存技能", exact: true }),
      ).toHaveCount(0);
      await expect
        .poll(() => snapshot.value.skillDrafts[savedId])
        .toBeUndefined();
      expect(
        snapshot.value.questionResearch.skills.find(
          (skill: { id: string }) => skill.id === savedId,
        ).instructions.content,
      ).toBe(text);
    }
    await instructions.fill("取消这次修改");
    await workspace
      .getByRole("button", { name: "取消修改", exact: true })
      .click();
    await page
      .getByRole("alertdialog", { name: "放弃修改", exact: true })
      .getByRole("button", { name: "放弃修改", exact: true })
      .click();
    await expect(instructions).toHaveValue("连续编辑 等待落盘");
    expect(snapshot.value.skillDrafts[savedId]).toBeUndefined();
    await instructions.fill("取消后重新编辑");
    await workspace.getByRole("button", { name: "保存", exact: true }).click();
    await expect
      .poll(() => snapshot.value.skillDrafts[savedId])
      .toBeUndefined();
    await expect(
      workspace.getByRole("button", { name: "保存", exact: true }),
    ).toBeDisabled();
    await expect(
      page.getByRole("dialog", { name: "保存技能", exact: true }),
    ).toHaveCount(0);
    // 删除只针对本测试刚创建的独立草稿，保留验证技能及当前对话草稿。
    await workspace
      .getByRole("button", { name: "新建技能", exact: true })
      .click();
    const disposable = await title.inputValue();
    await roster
      .getByRole("button")
      .filter({ hasText: disposable })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "删除", exact: true }).click();
    const confirmation = page.getByRole("alertdialog");
    await confirmation
      .getByRole("button", { name: "删除技能", exact: true })
      .click();
    await expect(
      roster.getByRole("button").filter({ hasText: disposable }),
    ).toHaveCount(0);
    // 社区正文复用自定义输入框；只读仍可聚焦、选择及调整高度。
    await roster.getByRole("button", { name: "试题研发", exact: true }).click();
    await expect(workspace.getByText("只读", { exact: true })).toBeVisible();
    const readonlyInstructions = workspace.getByLabel("技能指令", {
      exact: true,
    });
    await expect(workspace.locator("textarea")).toHaveCount(2);
    await expect(readonlyInstructions).toHaveAttribute("readonly", "");
    await expect(readonlyInstructions).not.toBeDisabled();
    expect(await readonlyInstructions.getAttribute("class")).toBe(
      editableFieldClass,
    );
    await expect(title).toHaveAttribute("readonly", "");
    await expect(workspace.getByRole("button", { name: /^导入/ })).toHaveCount(
      0,
    );
    const originalText = await readonlyInstructions.inputValue();
    await readonlyInstructions.focus();
    await readonlyInstructions.press("ControlOrMeta+A");
    expect(
      await readonlyInstructions.evaluate(
        (element: HTMLTextAreaElement) =>
          element.selectionEnd - element.selectionStart,
      ),
    ).toBe(originalText.length);
    await page.keyboard.insertText("不能写入社区技能");
    await expect(readonlyInstructions).toHaveValue(originalText);
    const heightHandle = workspace.getByRole("separator", {
      name: "调整技能指令高度",
    });
    const initialHeight = Number(
      await heightHandle.getAttribute("aria-valuenow"),
    );
    await heightHandle.press("ArrowDown");
    await expect(heightHandle).toHaveAttribute(
      "aria-valuenow",
      String(initialHeight + 16),
    );
    await roster.getByRole("button", { name: "社区", exact: true }).click();
    await expect(
      workspace.getByRole("heading", { name: "试题研发", exact: true }),
    ).toBeVisible();
    await expect(
      workspace.getByRole("button", { name: "复制后编辑", exact: true }),
    ).toBeVisible();
    await roster.getByRole("button", { name: "社区", exact: true }).click();
    await page.screenshot({
      path: test.info().outputPath("skill-readonly.png"),
    });
    // 教研室允许无技能；标签清除与中间选择器保持一致。
    await nav.getByRole("button", { name: "教研室", exact: true }).click();
    const picker = page.getByRole("button", {
      name: "选择教研技能",
      exact: true,
    });
    await picker.click();
    let dialog = page.getByRole("dialog", { name: "技能选择", exact: true });
    await expect(
      dialog.getByRole("button", { name: "社区技能库" }),
    ).toHaveCount(0);
    await dialog.getByRole("button", { name: "PPT 生成", exact: true }).click();
    const dialogField = dialog.getByRole("textbox", { name: "技能指令内容" });
    const dialogEditableClass = await dialogField.getAttribute("class");
    await dialog.getByRole("button", { name: "试题研发", exact: true }).click();
    await expect(dialogField).toHaveAttribute("readonly", "");
    expect(await dialogField.getAttribute("class")).toBe(dialogEditableClass);
    await expect(dialog.getByRole("button", { name: /^导入/ })).toHaveCount(0);
    await expect(
      dialog.getByRole("button", { name: "调整顺序：试题研发", exact: true }),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "使用技能", exact: true }).click();
    await expect(chat.getByText("试题研发", { exact: true })).toBeVisible();
    await chat.getByRole("button", { name: "不使用技能", exact: true }).click();
    await expect(picker).toHaveText("不使用技能");
    await expect(chat.getByText("试题研发", { exact: true })).toHaveCount(0);
    await picker.click();
    dialog = page.getByRole("dialog", { name: "技能选择", exact: true });
    await expect(
      dialog.getByText("直接与机器人对话，不附加技能指令。", { exact: true }),
    ).toBeVisible();
    await page.setViewportSize({ width: 1000, height: 650 });
    const bounds = await dialog.boundingBox();
    expect(bounds!.y).toBeGreaterThanOrEqual(0);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(650);
    await page.screenshot({
      path: test.info().outputPath("skill-none-small.png"),
    });
    await dialog
      .getByRole("button", { name: "关闭技能选择", exact: true })
      .click();
    await nav.getByRole("button", { name: "发现", exact: true }).click();
    await page.getByRole("button", { name: "社区内容", exact: true }).click();
    await expect(page.getByRole("region", { name: "社区内容" })).toBeVisible();
    expect(errors).toEqual([]);
  });

  for (const action of ["覆盖保存", "另存为新技能", "放弃修改"] as const) {
    test(`冲突技能可${action}，失败保留草稿，成功后不再显示未保存`, async ({
      page,
    }) => {
      const response = await page.request.get("/local-api/v1/user/state", {
        headers: { "X-SolveMate-Client": "web" },
      });
      expect(response.ok()).toBe(true);
      const snapshot = await response.json();
      const saved = {
        ...skillFixture("conflicting-skill"),
        title: "冲突技能",
        updatedAt: 20,
      };
      const draft = {
        title: saved.title,
        instructions: "用户未保存的指令",
        template: "用户未保存的模板",
        baseTitle: saved.title,
        baseUpdatedAt: 10,
      };
      snapshot.value.conversations = [];
      snapshot.value.drafts = {};
      snapshot.value.skillDrafts = { [saved.id]: draft };
      snapshot.value.questionResearch = {
        source: null,
        conversationId: null,
        selectedSkillId: null,
        skills: [saved],
      };
      let failNext = true;
      await page.route("**/local-api/v1/user/**", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path.endsWith("/state")) return route.fulfill({ json: snapshot });
        if (path.endsWith("/records")) {
          const changes =
            request.method() === "PUT" ? request.postDataJSON().changes : [];
          const resolving = changes.some(
            (change: { kind: string; after: unknown }) =>
              change.kind === "skills" ||
              (change.kind === "skillDrafts" && !change.after),
          );
          if (resolving && failNext) {
            failNext = false;
            return route.fulfill({
              status: 503,
              json: { detail: "测试保存失败，草稿保留。" },
            });
          }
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
        if (path.includes("/send-queue/"))
          return route.fulfill({ json: { items: [], paused: false } });
        if (request.method() !== "GET")
          return route.fulfill({
            status: 409,
            json: { detail: "禁止真实写入" },
          });
        return route.continue();
      });
      await mockAiSettings(page);
      await page.goto("/");
      await page
        .getByRole("navigation", { name: "功能菜单" })
        .getByRole("button", { name: "机器人", exact: true })
        .click();
      await page.getByRole("button", { name: "技能", exact: true }).click();
      const workspace = page.getByRole("region", { name: "技能管理" });
      const save = workspace.getByRole("button", { name: "保存", exact: true });
      await expect(save).toBeEnabled();
      await expect(
        workspace.getByRole("button", { name: "复制为新草稿", exact: true }),
      ).toHaveCount(0);
      const cancel = action === "放弃修改";
      const trigger = cancel
        ? workspace.getByRole("button", { name: "取消修改", exact: true })
        : save;
      await trigger.click();
      const dialog = page.getByRole(cancel ? "alertdialog" : "dialog", {
        name: cancel ? "放弃修改" : "保存技能",
        exact: true,
      });
      await expect(dialog).toBeVisible();
      // 关闭确认不丢草稿，不把“取消”误作已经放弃。
      await dialog
        .getByRole("button", { name: cancel ? "取消" : "关闭", exact: true })
        .click();
      await expect(
        workspace.getByLabel("技能指令", { exact: true }),
      ).toHaveValue(draft.instructions);
      await trigger.click();
      if (!cancel)
        await dialog.screenshot({
          path: test.info().outputPath(`skill-save-${action}.png`),
        });
      await dialog.getByRole("button", { name: action, exact: true }).click();
      await expect(dialog.getByRole("alert")).toContainText("测试保存失败");
      expect(snapshot.value.skillDrafts[saved.id]).toEqual(draft);
      expect(snapshot.value.questionResearch.skills).toEqual([saved]);
      await dialog.getByRole("button", { name: action, exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(save).toBeDisabled();
      expect(snapshot.value.skillDrafts[saved.id]).toBeUndefined();
      const records = snapshot.value.questionResearch.skills;
      if (action === "另存为新技能") {
        expect(records).toHaveLength(2);
        expect(records[0]).toEqual(saved);
        expect(records[1].instructions.content).toBe(draft.instructions);
        expect(records[1].title).toBe("冲突技能（副本）");
        expect(snapshot.value.skillDrafts[records[1].id]).toBeUndefined();
      } else if (action === "覆盖保存") {
        expect(records).toHaveLength(1);
        expect(records[0].id).toBe(saved.id);
        expect(records[0].instructions.content).toBe(draft.instructions);
      } else {
        expect(records).toEqual([saved]);
        await expect(
          workspace.getByLabel("技能指令", { exact: true }),
        ).toHaveValue(saved.instructions.content);
      }
      await page.reload();
      expect(snapshot.value.skillDrafts[saved.id]).toBeUndefined();
    });
  }
});

test.describe("技能测试会话切换、草稿保留与附件发送", () => {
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
    await expect(
      chat.getByText("之前的测试问题", { exact: true }),
    ).toBeVisible();
    await chat.locator("textarea").fill("原测试对话草稿");
    await workspace
      .getByLabel("技能指令", { exact: true })
      .fill("再次修改的指令");
    await expect(chat.locator("textarea")).toHaveValue("原测试对话草稿");
    await testButton.click();
    await page.screenshot({
      path: test.info().outputPath("skill-change-dialog.png"),
    });
    await dialog.getByRole("button", { name: "开启新对话" }).click();
    const tab = chat.getByRole("tab", { selected: true });
    await expect(dialog).toHaveCount(0);
    const newId = await tab.getAttribute("id");
    expect(newId).not.toBe(`chat-tab-${conversation.id}`);
    const created = await page.evaluate((id) => {
      const pending = JSON.parse(
        sessionStorage.getItem("solvemate:pending-conversation-tabs:v1") ??
          "{}",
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
      const {
        workspace,
        chat,
        dialog,
        testButton,
        conversation,
        sent,
        uploads,
      } = await setup(page, true);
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
      expect(sent[0].references?.[0]?.content).toBe("这里是引用的原文");
      expect(sent[0].research?.instructions.content).toBe(
        "发送前刚修改，尚未保存",
      );
      await expect(
        chat.getByRole("tabpanel").getByText("带着附件测试", { exact: true }),
      ).toBeVisible();
      await expect(chat.locator("textarea")).toHaveValue("");
      await page.screenshot({
        path: test
          .info()
          .outputPath(`skill-send-${fresh ? "new" : "existing"}-files.png`),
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
    await chat
      .locator("form")
      .dispatchEvent("drop", { dataTransfer: transfer });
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
});

test.describe("技能测试即时反馈与退出状态", () => {
  test("点测试后立即显示技能，不依赖输入；按钮常驻且标签可退出", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const response = await page.request.get("/local-api/v1/user/state", {
      headers: { "X-SolveMate-Client": "web" },
    });
    const snapshot = await response.json();
    snapshot.value.conversations = [];
    snapshot.value.drafts = {};
    snapshot.value.skillDrafts = {};
    snapshot.value.questionResearch = {
      ...snapshot.value.questionResearch,
      selectedSkillId: null,
      skills: ["PPT 生成", "试题研发"].map((title, index) => ({
        ...skillFixture(`test-skill-${index}`),
        title,
      })),
    };
    await page.route("**/local-api/v1/**", async (route) => {
      const request = route.request(),
        path = new URL(request.url()).pathname;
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
      if (path.includes("/send-queue/"))
        return route.fulfill({ json: { items: [], paused: false } });
      if (request.method() !== "GET")
        return route.fulfill({
          status: 409,
          json: { detail: "测试禁止真实写入" },
        });
      return route.continue();
    });
    await mockAiSettings(page);
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "机器人", exact: true })
      .click();
    await page.getByRole("button", { name: "技能", exact: true }).click();
    const workspace = page.getByRole("region", { name: "技能管理" });
    const chat = page.getByRole("region", { name: "聊天栏" });
    const roster = workspace.locator("aside");
    for (const name of ["PPT 生成", "试题研发"]) {
      await roster.getByRole("button", { name, exact: true }).click();
      await expect(
        chat.getByRole("button", { name: "退出技能测试", exact: true }),
      ).toHaveCount(0);
      await workspace
        .getByRole("button", { name: "测试技能", exact: true })
        .click();
      // 不输入文字、不发送消息，标签与输入用途必须立即变化。
      await expect(
        chat.locator("form").getByText(name, { exact: true }),
      ).toBeVisible();
      await expect(chat.locator("textarea")).toHaveAttribute(
        "placeholder",
        "有什么疑问或想法？",
      );
      await expect(
        workspace.getByRole("button", {
          name: "测试技能",
          exact: true,
        }),
      ).toBeVisible();
      const trialDraft = await chat.locator("textarea").inputValue();
      await chat
        .getByRole("button", { name: "退出技能测试", exact: true })
        .click();
      await expect(
        chat.locator("form").getByText(name, { exact: true }),
      ).toHaveCount(0);
      await expect(
        workspace.getByRole("button", { name: "测试技能", exact: true }),
      ).toBeVisible();
      await expect(chat.locator("textarea")).toHaveValue(trialDraft);
      await expect(chat.locator("textarea")).toHaveAttribute(
        "placeholder",
        "有什么疑问或想法？",
      );
      await workspace
        .getByRole("button", { name: "测试技能", exact: true })
        .click();
      await expect(chat.locator("textarea")).toHaveValue(trialDraft);
      await expect(
        chat.locator("form").getByText(name, { exact: true }),
      ).toBeVisible();
      await chat
        .getByRole("button", { name: "退出技能测试", exact: true })
        .click();
      await expect(
        chat.getByRole("button", { name: "退出技能测试", exact: true }),
      ).toHaveCount(0);
    }
    // 浏览左侧其他技能不改变当前对话的引用；点击测试才切换测试目标。
    await workspace
      .getByRole("button", { name: "测试技能", exact: true })
      .click();
    await roster.getByRole("button", { name: "PPT 生成", exact: true }).click();
    await expect(
      chat.locator("form").getByText("试题研发", { exact: true }),
    ).toBeVisible();
    await workspace
      .getByRole("button", { name: "测试技能", exact: true })
      .click();
    await expect(
      chat.locator("form").getByText("PPT 生成", { exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath("skill-trial-feedback.png"),
    });
    await chat
      .getByRole("button", { name: "退出技能测试", exact: true })
      .click();
    expect(errors).toEqual([]);
  });
});

test.describe("技能列表拖拽排序同步", () => {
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

  test("SKILL-09 技能拖动排序后，管理页、选择弹窗和刷新后的顺序一致", async ({
    page,
  }) => {
    const run = Date.now();
    const names = ["甲", "乙"].map((name) => `排序技能${name}-${run}`);
    await seed(page, (data) => {
      const skills = names.map((title, index) => ({
        ...skillFixture(`reorder-${run}-${index}`),
        title,
      }));
      data.questionResearch = {
        ...data.questionResearch!,
        skills: [...skills, ...(data.questionResearch?.skills ?? [])],
      };
    });
    await nav(page, "机器人");
    await page.getByRole("button", { name: "技能", exact: true }).click();
    const manager = page
      .getByRole("region", { name: "技能管理" })
      .getByLabel("技能列表", { exact: true });
    const grip = (scope: Locator, name: string) =>
      scope.getByRole("button", { name: `调整顺序：${name}`, exact: true });
    await expect(grip(manager, names[1])).toBeVisible();
    expect(await order(manager, names)).toEqual(
      names.map((name) => `调整顺序：${name}`),
    );
    await drag(page, grip(manager, names[1]), grip(manager, names[0]));
    const expected = [names[1], names[0]].map((n) => `调整顺序：${n}`);
    await expect.poll(() => order(manager, names)).toEqual(expected);

    await page.reload();
    await nav(page, "教研室");
    await page
      .getByRole("button", { name: "选择教研技能", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    const choices = dialog.getByLabel("技能列表", { exact: true });
    await expect(grip(choices, names[0])).toBeVisible();
    expect(await order(choices, names)).toEqual(expected);

    // 在弹窗中拖回原顺序，管理页同步。
    await drag(page, grip(choices, names[0]), grip(choices, names[1]));
    await expect
      .poll(() => order(choices, names))
      .toEqual(names.map((n) => `调整顺序：${n}`));
    await page.keyboard.press("Escape");
    await nav(page, "机器人");
    await page.getByRole("button", { name: "技能", exact: true }).click();
    await expect
      .poll(() => order(manager, names))
      .toEqual(names.map((n) => `调整顺序：${n}`));
  });
});

test.describe("已完成教研对话重开状态恢复", () => {
  const Ajv2020 = createRequire(
    new URL("../packages/contracts/package.json", import.meta.url),
  )("ajv/dist/2020.js").default;

  const validateFixture = new Ajv2020({ allErrors: true, strict: false })
    .addSchema(aiSchema)
    .compile(appSchema);

  async function useMemoryUserData(
    page: Page,
    configure?: (value: AppData) => void,
  ) {
    await mockMemoryWindow(page);
    let value: AppData;
    let revision = 1;
    await page.route("**/local-api/**", (route) =>
      route.request().method() === "GET"
        ? route.continue()
        : route.fulfill({ status: 503, json: { detail: "测试禁止真实写入" } }),
    );
    await page.route("**/local-api/v1/user/state", async (route) => {
      if (!value) {
        const response = await route.fetch();
        value = (await response.json()).value;
        delete value.readingProgress;
        delete value.materialSelection;
        value.conversations = [];
        value.drafts = {};
        configure?.(value);
        expect(
          validateFixture(value),
          JSON.stringify(validateFixture.errors),
        ).toBe(true);
      }
      return route.fulfill({
        json: { value, revision, storeId: "reading-regression" },
      });
    });
    await page.route("**/local-api/v1/user/records{,?*}", async (route) => {
      if (route.request().method() === "GET")
        return route.fulfill({
          json: { storeId: "reading-regression", revision, changes: [] },
        });
      const { changes } = route.request().postDataJSON();
      value = applyRecords(value, changes);
      return route.fulfill({
        json: { storeId: "reading-regression", revision: ++revision, changes },
      });
    });
  }

  test("重开后已完成的教研对话直接恢复正文且不显示正在回复", async ({
    page,
  }) => {
    await useMemoryUserData(page, (value) => {
      const metadata = fixtures.find(
        (item) => item.name === "ConversationMetadata",
      )!.value as ConversationMetadata;
      const robot = value.robots[0];
      const chat: Conversation = {
        ...metadata,
        id: "completed-research",
        title: "后台完成的教研对话",
        robotId: robot.id,
        robotIdentity: { id: robot.id, name: robot.name, icon: robot.icon },
        selection: null,
        binding: null,
        example: false,
        research: {
          kind: "question-research",
          instructions: {
            id: "research-instructions",
            title: "技能要求",
            content: "按问题回答",
          },
          template: {
            id: "research-template",
            title: "输出模板",
            content: "按需组织",
          },
        },
        turns: [
          {
            id: "completed-turn",
            revision: 2,
            connectionId: "deepseek-local",
            status: "completed",
            startedAt: 100,
            completedAt: 200,
            snapshot: null,
            dispatch: null,
            reportedModelId: null,
            submissionStatus: "accepted",
          },
        ],
        messages: [
          {
            id: "completed-user",
            role: "user",
            content: "请解释一个例子",
            turnId: "completed-turn",
          },
          {
            id: "completed-assistant",
            role: "assistant",
            content: "网页关闭期间保存的完整回复",
            turnId: "completed-turn",
          },
        ],
      };
      value.conversations = [chat];
      value.questionResearch = {
        source: null,
        conversationId: chat.id,
        skills: [],
        selectedSkillId: null,
      };
    });
    await page.route("**/local-api/v1/settings", (route) =>
      route.fulfill({ json: aiSettings() }),
    );
    await page.goto("/");
    await expect(
      page.getByRole("button", { name: /对话状态.*AI 空闲/ }),
    ).toBeVisible();
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "教研室", exact: true })
      .click();
    await expect(
      page.getByText("网页关闭期间保存的完整回复", { exact: true }),
    ).toBeVisible();
    await page.reload();
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "教研室", exact: true })
      .click();
    await expect(
      page.getByText("网页关闭期间保存的完整回复", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /对话状态.*AI 空闲/ }),
    ).toBeVisible();
    await page
      .getByRole("button", {
        name: "关闭对话：后台完成的教研对话",
        exact: true,
      })
      .click();
    await expect(
      page.getByText("网页关闭期间保存的完整回复", { exact: true }),
    ).toBeHidden();
    await page.reload();
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "教研室", exact: true })
      .click();
    await expect(page.getByRole("tablist", { name: "对话页签" })).toContainText(
      "新对话",
    );
    await expect(
      page.getByText("网页关闭期间保存的完整回复", { exact: true }),
    ).toBeHidden();
  });
});

test.describe("预置技能与示例笔记内容核对", () => {
  test("预置内容实际显示新版 PPT 技能与 SVM 笔记", async ({ page }) => {
    test.setTimeout(60_000);
    // 预置内容必须在首次安装的数据中验证，不能读取已被其他编辑用例修改过的示例。
    const isolated = desktop ? null : await startIsolatedWebServer(origin);
    const target = isolated?.origin ?? origin;
    try {
      await page.goto(`${target}/`);
      await expect(
        page.getByRole("navigation", { name: "功能菜单" }),
      ).toBeVisible();
      const response = await page.request.get(
        `${target}/local-api/v1/user/state`,
        {
          headers: { "X-SolveMate-Client": "web" },
        },
      );
      expect(response.ok()).toBe(true);
      const { value } = await response.json();
      expect(
        value.robots.some(
          (robot: { id: string }) => robot.id === "c-language-teacher",
        ),
      ).toBe(false);
      expect(
        value.questionResearch.skills.some(
          (skill: { id: string }) => skill.id === "lecture-development",
        ),
      ).toBe(false);
      const installed = value.questionResearch.skills.find(
        (skill: { id: string }) => skill.id === ppt.id,
      );
      expect(installed?.instructions).toEqual(ppt.instructions);
      expect(installed?.template).toEqual(ppt.template);
      const note = value.noteLibrary.notes.find(
        (item: { id: string }) => item.id === "builtin-note-svm",
      );
      expect(note?.notebookId).toBe("notebook-unclassified");
      expect(note?.content).toBe(
        readFileSync(
          new URL("../apps/web/src/data/svm-note.md", import.meta.url),
          "utf8",
        ),
      );
      await page.goto(`${target}/`);
      const nav = page.getByRole("navigation", { name: "功能菜单" });
      await nav.getByRole("button", { name: "机器人", exact: true }).click();
      for (const name of ["通用机器人", "高数教师"]) {
        await expect(
          page.getByText(name, { exact: true }).first(),
        ).toBeVisible();
      }
      await page.getByRole("button", { name: "技能", exact: true }).click();
      const skills = page.getByRole("region", { name: "技能管理" });
      await skills
        .locator("aside")
        .getByRole("button", { name: "PPT 生成", exact: true })
        .click();
      await expect(skills.getByLabel("技能指令", { exact: true })).toHaveValue(
        ppt.instructions.content,
      );
      await expect(skills.getByLabel("输出模板", { exact: true })).toHaveValue(
        ppt.template.content,
      );
      await skills.screenshot({
        path: test.info().outputPath("installed-ppt-skill.png"),
      });
      await nav.getByRole("button", { name: "笔记", exact: true }).click();
      const list = page.getByRole("region", { name: "笔记列表" });
      await list.getByRole("button", { name: "未分类", exact: true }).click();
      await list.getByRole("button", { name: note.title, exact: true }).click();
      const reader = page.getByRole("region", { name: "笔记阅读区" });
      await expect(reader.locator("table")).toHaveCount(1);
      await expect(reader.locator("pre")).toHaveCount(1);
      await expect(reader.locator("input[type=checkbox]")).toHaveCount(4);
      expect(await reader.locator(".katex").count()).toBeGreaterThan(10);
      await reader
        .locator("img")
        .evaluate((image: HTMLImageElement) => image.decode());
      await reader.screenshot({
        path: test.info().outputPath("installed-svm-note.png"),
      });
    } finally {
      await isolated?.stop();
    }
  });
});

test.describe("技能长指令编辑与小窗口保存可达性", () => {
  // 网页版与安装版共用；需要真实窗口的步骤通过 nativeApp 区分。网页版在长期使用的
  // 独立实例上运行，每例创建自己命名唯一的数据，结束后归档本例新建的进行中对话。
  test.skip(!writableInstance, "需要 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据");

  async function nav(page: Page, name: string) {
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name, exact: true })
      .click();
  }

  test("DN-EXTRA-20 技能长文本编辑、拖动高度和小窗口保持保存入口可达", async ({
    page,
    nativeApp,
  }) => {
    await page.goto("/");
    await nav(page, "机器人");
    await page.getByRole("button", { name: "技能", exact: true }).click();
    const pane = page.getByRole("region", { name: "技能管理", exact: true });
    await pane
      .locator("aside")
      .getByRole("button", { name: "PPT 生成", exact: true })
      .click();
    const text = pane.getByRole("textbox", { name: "技能指令", exact: true });
    const original = await text.inputValue();
    const content = "长文本编辑边界，保留全部文字。\n".repeat(100).trim();
    await text.fill(content);
    const handle = pane.getByRole("separator", {
      name: "调整技能指令高度",
      exact: true,
    });
    await handle.scrollIntoViewIfNeeded();
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, 1500, { steps: 5 });
    await page.mouse.up();
    await expect(
      pane.getByRole("button", { name: "保存", exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await handle.scrollIntoViewIfNeeded();
    await handle.dblclick();
    await resizeWindow(page, nativeApp, 1024, 680);
    await expect(
      pane.getByRole("button", { name: "保存", exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await expect(text).toHaveValue(content);
    await pane.getByRole("button", { name: "保存", exact: true }).click();
    await page.reload();
    await nav(page, "机器人");
    await page.getByRole("button", { name: "技能", exact: true }).click();
    await pane
      .locator("aside")
      .getByRole("button", { name: "PPT 生成", exact: true })
      .click();
    await expect(text).toHaveValue(content);
    await text.fill(original);
    await pane.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      pane.getByRole("button", { name: "保存", exact: true }),
    ).toBeDisabled();
  });
});
