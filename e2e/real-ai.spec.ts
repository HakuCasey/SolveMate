import {
  test,
  expect,
  desktop,
  origin,
  writableInstance,
  type Page,
} from "./desktop-fixture";
import { archiveCreatedConversations } from "./helpers/conversation-slots";
import { expectCompletedReply } from "./helpers/reply";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Conversation } from "@solvemate/contracts";

test.describe("真实 Harness 会话恢复、排队引导、技能快照与跨服务切换", () => {
  // 网页版与安装版共用；DN-AI-01/10 请求 desktopApp，只在安装版执行。
  test.skip(
    !writableInstance || process.env.SOLVEMATE_E2E_REAL_AI !== "1",
    "只在显式启用真实 AI 的独立测试实例执行",
  );

  const headers = { "X-SolveMate-Client": "web", Origin: origin };

  // 安装版夹具每例从 SOLVEMATE_DESKTOP_TEST_AI_CONFIG 写入专用配置；网页版在此写入同一份配置。
  test.beforeEach(async ({ page }) => {
    if (desktop) return;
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

  archiveCreatedConversations(origin, !desktop);

  async function current(page: Page): Promise<Conversation> {
    const selected = page
      .getByRole("region", { name: "聊天栏" })
      .getByRole("tab", { selected: true });
    const id = (await selected.getAttribute("id"))!.replace(/^chat-tab-/, "");
    const state = await (
      await page.request.get("/local-api/v1/user/state", { headers })
    ).json();
    return state.value.conversations.find(
      (item: Conversation) => item.id === id,
    );
  }

  async function send(page: Page, question: string) {
    await page
      .getByRole("region", { name: "聊天栏", exact: true })
      .getByRole("textbox")
      .fill(question);
    await page.getByRole("button", { name: "提问", exact: true }).click();
  }

  async function fresh(page: Page) {
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "对话", exact: true })
      .click();
    await page.getByRole("button", { name: "新建对话", exact: true }).click();
  }

  test("DN-AI-01 真实会话、文件副本、服务重启后仍恢复同一原生编号", async ({
    page,
    desktopApp,
  }, info) => {
    test.setTimeout(780_000);
    await fresh(page);
    const token = `QA-${randomUUID().slice(0, 8)}`;
    const first = `桌面验收标记是 ${token}。请记住它，只回复“收到”。`;
    await send(page, first);
    await expectCompletedReply(page, first);
    const before = await current(page);
    const native = before.turns.at(-1)!.externalSessionId;
    expect(native).toBeTruthy();
    expect(before.turns.at(-1)!.connectionId).not.toContain("codex");
    await info.attach("registered-native-session", {
      body: JSON.stringify({
        conversationId: before.id,
        connectionId: before.turns.at(-1)!.connectionId,
        externalSessionId: native,
        question: first,
      }),
      contentType: "application/json",
    });

    const fileToken = `FILE-${randomUUID().slice(0, 8)}`;
    const transfer = await page.evaluateHandle((value) => {
      const data = new DataTransfer();
      data.items.add(
        new File([`附件核验码：${value}`], "桌面附件 空格.txt", {
          type: "text/plain",
        }),
      );
      return data;
    }, fileToken);
    await page
      .getByRole("region", { name: "聊天栏" })
      .locator("form")
      .dispatchEvent("drop", { dataTransfer: transfer });
    await transfer.dispose();
    await expect(
      page.getByText("桌面附件 空格.txt", { exact: true }),
    ).toBeVisible();
    const attachmentQuestion = "读取刚上传的文件，只回复文件中的附件核验码。";
    await send(page, attachmentQuestion);
    await expectCompletedReply(page, attachmentQuestion);
    const withFile = await current(page);
    expect(withFile.messages.at(-1)!.content).toContain(fileToken);
    expect(withFile.turns.at(-1)!.externalSessionId).toBe(native);

    // 仅停止本例的冻结服务。恢复选择注入原生确认框，实际重启与加载走主进程。
    await desktopApp.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({
        response: 0,
        checkboxChecked: false,
      });
    });
    const pid = Number(
      execFileSync("lsof", ["-tiTCP:43127", "-sTCP:LISTEN"], {
        encoding: "utf8",
      }).trim(),
    );
    expect(
      execFileSync("ps", ["-p", String(pid), "-o", "command="], {
        encoding: "utf8",
      }),
    ).toContain("SolveMate.app/Contents/Resources/local/");
    const loaded = page.waitForEvent("load", { timeout: 90_000 });
    process.kill(pid, "SIGKILL");
    await loaded;
    await page
      .getByRole("region", { name: "会话列表" })
      .getByRole("button")
      .filter({ hasText: before.title })
      .click();
    const followup = "第一条消息让我记住的桌面验收标记是什么？只回复该标记。";
    await send(page, followup);
    await expectCompletedReply(page, followup);
    const after = await current(page);
    expect(after.turns.at(-1)!.externalSessionId).toBe(native);
    expect(after.messages.at(-1)!.content).toContain(token);
  });

  test("DN-AI-02 真实生成中排队、停止后发送指定消息，其他消息保留", async ({
    page,
  }, info) => {
    test.setTimeout(600_000);
    await fresh(page);
    await send(
      page,
      "这是桌面停止与排队验收。请通过工具等待 30 秒，然后只回复“等待完成”。",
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
    await expect(queue.getByText("发送已暂停")).toBeVisible({
      timeout: 45_000,
    });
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
        { timeout: 45_000 },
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
    await page
      .getByRole("textbox", { name: "向阅读助手提问" })
      .press("ArrowUp");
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

  test("DN-AI-03 真实技能测试使用未保存内容，移除后可重新挂载", async ({
    page,
  }) => {
    test.setTimeout(600_000);
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "机器人", exact: true })
      .click();
    await page.getByRole("button", { name: "技能", exact: true }).click();
    const skill = page.getByRole("region", { name: "技能管理" });
    await skill
      .locator("aside")
      .getByRole("button", { name: "PPT 生成", exact: true })
      .click();
    // 在聊天栏新建空白对话后测试技能，网页版聊天栏可能保留着已有历史的对话。
    await page
      .getByRole("region", { name: "聊天栏", exact: true })
      .getByRole("button", { name: "在聊天栏新建对话", exact: true })
      .click();
    const marker = `SKILL-${randomUUID().slice(0, 8)}`;
    await skill
      .getByRole("textbox", { name: "技能指令", exact: true })
      .fill(`本技能用于桌面测试。回答用户问题，并在末尾添加 ${marker}。`);
    await skill
      .getByRole("textbox", { name: "输出模板", exact: true })
      .fill("简洁回答。");
    await skill.getByRole("button", { name: "测试技能", exact: true }).click();
    const question = "请回复测试成功。";
    await send(page, question);
    await expectCompletedReply(page, question);
    expect((await current(page)).messages.at(-1)!.content).toContain(marker);
    await page
      .getByRole("button", { name: "退出技能测试", exact: true })
      .click();
    await skill.getByRole("button", { name: "测试技能", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "测试技能", exact: true });
    await dialog
      .getByRole("button", { name: "继续当前对话", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "退出技能测试", exact: true }),
    ).toBeVisible();
  });

  test("DN-AI-04 DSH 与 Hermes 真实切换、取消保留草稿、重建带入上下文", async ({
    page,
  }, info) => {
    test.setTimeout(900_000);
    const writeHeaders = headers;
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

  test("DN-AI-05 错误安装路径检测不破坏已保存连接，取消后仍可真实提问", async ({
    page,
  }) => {
    test.setTimeout(480_000);
    await fresh(page);
    const before = await (
      await page.request.get("/local-api/v1/settings", { headers })
    ).json();
    const connection = before.connections.find(
      (item: { id: string }) => item.id === "deepseek-local",
    );
    expect(connection).toBeTruthy();
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await page.getByRole("button", { name: "AI 配置", exact: true }).click();
    const pane = page.getByRole("region", { name: "AI 配置", exact: true });
    await pane
      .getByLabel("安装路径", { exact: true })
      .fill("/missing/desktop-audit/dsh");
    await pane.getByRole("button", { name: "检测连接", exact: true }).click();
    await expect(pane.getByRole("alert")).toBeVisible();
    const after = await (
      await page.request.get("/local-api/v1/settings", { headers })
    ).json();
    expect(
      after.connections.find(
        (item: { id: string }) => item.id === connection.id,
      ),
    ).toEqual(connection);
    await pane.getByRole("button", { name: "取消修改", exact: true }).click();
    await expect(pane.getByLabel("安装路径", { exact: true })).toHaveValue(
      connection.config.executablePath,
    );
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    const question = "连接保护验收，只回复连接正常。";
    await send(page, question);
    await expectCompletedReply(page, question);
    expect((await current(page)).turns.at(-1)!.connectionId).toBe(
      connection.id,
    );
  });

  test("DN-AI-06 真实回复在离开聊天页后完成，重开直接显示正文和终态", async ({
    page,
  }, info) => {
    test.setTimeout(780_000);
    await fresh(page);
    const question = "后台完成验收，只回复后台完成。";
    await send(page, question);
    await expect
      .poll(async () => (await current(page))?.turns?.length ?? 0)
      .toBe(1);
    const before = await current(page);
    expect(before.id).toBeTruthy();
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "发现", exact: true })
      .click();
    await expect
      .poll(
        async () => {
          const state = await (
            await page.request.get("/local-api/v1/user/state", { headers })
          ).json();
          const conversation = state.value.conversations.find(
            (item: Conversation) => item.id === before.id,
          );
          return conversation?.turns.at(-1)?.status;
        },
        { timeout: 600_000 },
      )
      .toBe("completed");
    await page.reload();
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "对话", exact: true })
      .click();
    await page
      .getByRole("region", { name: "会话列表" })
      .getByRole("button", { name: question, exact: true })
      .click();
    await expectCompletedReply(page, question);
    const after = await current(page);
    expect(after.messages.at(-1)!.content).toContain("后台完成");
    await info.attach("registered-background-session", {
      body: JSON.stringify({
        conversationId: after.id,
        turnId: after.turns.at(-1)!.id,
        externalSessionId: after.turns.at(-1)!.externalSessionId,
      }),
      contentType: "application/json",
    });
  });

  test("DN-AI-07 真实连接检测、推理配置保存与取消、删除后阻止发送并可恢复", async ({
    page,
  }) => {
    test.setTimeout(480_000);
    await fresh(page);
    const before = await (
      await page.request.get("/local-api/v1/settings", { headers })
    ).json();
    const connection = before.connections.find(
      (item: { id: string }) => item.id === "deepseek-local",
    );
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await page.getByRole("button", { name: "AI 配置", exact: true }).click();
    const pane = page.getByRole("region", { name: "AI 配置", exact: true });
    const detecting = page.waitForResponse(
      (r) => r.url().endsWith("/v1/detect") && r.request().method() === "POST",
    );
    await pane.getByRole("button", { name: "检测连接", exact: true }).click();
    const detected = await detecting;
    expect(detected.ok()).toBe(true);
    const options = await detected.json();
    expect(options.models.length).toBeGreaterThan(0);
    await expect(
      pane.getByRole("combobox", { name: "模型", exact: true }),
    ).toBeEnabled();
    const reasoning = pane.getByRole("combobox", {
      name: "推理等级",
      exact: true,
    });
    const currentName = await reasoning.innerText();
    await reasoning.click();
    const names = await page.getByRole("option").allTextContents();
    const chosen = names.find((name) => name.trim() !== currentName.trim());
    expect(chosen).toBeTruthy();
    await page.getByRole("option", { name: chosen!, exact: true }).click();
    await pane.getByRole("button", { name: "取消修改", exact: true }).click();
    expect(
      (
        await (
          await page.request.get("/local-api/v1/settings", { headers })
        ).json()
      ).connections.find((item: { id: string }) => item.id === connection.id)
        .config,
    ).toEqual(connection.config);
    await reasoning.click();
    await page.getByRole("option", { name: chosen!, exact: true }).click();
    await pane.getByRole("button", { name: "保存配置", exact: true }).click();
    await expect
      .poll(
        async () =>
          (
            await (
              await page.request.get("/local-api/v1/settings", { headers })
            ).json()
          ).connections.find(
            (item: { id: string }) => item.id === connection.id,
          ).config.reasoningEffort,
      )
      .not.toBe(connection.config.reasoningEffort);
    await pane.getByRole("button", { name: "删除配置", exact: true }).click();
    const confirm = page.getByRole("alertdialog", {
      name: "删除 AI 配置",
      exact: true,
    });
    await confirm.getByRole("button", { name: "取消", exact: true }).click();
    await pane.getByRole("button", { name: "删除配置", exact: true }).click();
    await confirm
      .getByRole("button", { name: "删除配置", exact: true })
      .click();
    await expect
      .poll(async () =>
        (
          await (
            await page.request.get("/local-api/v1/settings", { headers })
          ).json()
        ).connections.some((item: { id: string }) => item.id === connection.id),
      )
      .toBe(false);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "选择机器人", exact: true }).click();
    await expect(
      page.getByRole("dialog", { name: "机器人列表", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await send(page, "删除连接后保留问题");
    await expect(
      page.getByRole("button", { name: "重试回复", exact: true }),
    ).toBeVisible();
    expect((await current(page)).turns.at(-1)!.status).toBe("failed");
    // 恢复本例连接供后续人工核查，不改变其他实例。
    const restored = await page.request.put("/local-api/v1/settings", {
      headers: headers,
      data: { ...connection.config, makeDefault: true },
    });
    expect(restored.ok(), await restored.text()).toBe(true);
  });

  test("DN-AI-08 生成中切换资料和技能不改已提交快照，下一轮使用新选择", async ({
    page,
  }, info) => {
    test.setTimeout(780000);
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "功能菜单" });
    await nav.getByRole("button", { name: "教研室", exact: true }).click();
    const picker = page.getByRole("button", {
      name: "选择教研技能",
      exact: true,
    });
    async function choose(name: string) {
      await picker.click();
      const dialog = page.getByRole("dialog", {
        name: "技能选择",
        exact: true,
      });
      await dialog.getByRole("button", { name, exact: true }).click();
      await dialog
        .getByRole("button", { name: "使用技能", exact: true })
        .click();
    }
    // 教研室已有打开的资料时，先回到“资料选择”页签。
    const library = page.getByRole("region", { name: "资料选择" });
    const home = page.getByRole("button", { name: "资料选择", exact: true });
    await expect(library.or(home).first()).toBeVisible();
    if (!(await library.isVisible())) await home.click();
    await library
      .getByRole("button", { name: "高等数学", exact: true })
      .click();
    await library
      .getByRole("button", { name: /^高等数学示例教材 PDF/ })
      .click();
    await choose("试题研发");
    const first = "桌面技能快照验收。请先等待 15 秒再回复收到，不生成题目。";
    await send(page, first);
    await expect.poll(async () => (await current(page))?.turns.length).toBe(1);
    const submitted = (await current(page)).messages.find(
      (m) => m.role === "user",
    )!;
    expect(submitted.research?.skillTitle).toBe("试题研发");
    const firstTurn = submitted;
    expect(firstTurn.readingContext?.material?.materialId).toBe(
      "calculus:textbooks:B001",
    );
    await page.getByRole("button", { name: "打开资料", exact: true }).click();
    const materials = page.getByRole("dialog", { name: "资料选择" });
    await materials
      .getByRole("button", { name: "C 语言", exact: true })
      .click();
    await materials.getByRole("button", { name: /C 语言示例教材/ }).click();
    await choose("试题精讲");
    expect(
      (await current(page)).messages.find((m) => m.id === submitted.id)
        ?.research,
    ).toEqual(submitted.research);
    expect(
      (await current(page)).messages.find((m) => m.id === submitted.id)
        ?.readingContext,
    ).toEqual(firstTurn.readingContext);
    await expectCompletedReply(page, first);
    await page
      .getByRole("region", { name: "聊天栏", exact: true })
      .getByRole("button", { name: "不使用技能", exact: true })
      .click();
    await expect(picker).toHaveText("不使用技能");
    const second = "现在只回答二加二等于几。";
    await send(page, second);
    await expectCompletedReply(page, second);
    const chat = await current(page);
    expect(
      chat.messages.filter((m) => m.role === "user").at(-1)?.readingContext
        ?.material?.materialId,
    ).toBe("c-language:textbooks:CB001");
    expect(
      chat.messages.filter((m) => m.role === "user").at(-1)?.research?.skillId,
    ).toBeFalsy();
    expect(chat.turns.at(-1)!.externalSessionId).toBe(
      chat.turns[0].externalSessionId,
    );
    await info.attach("registered-research-session", {
      body: JSON.stringify({
        conversationId: chat.id,
        connectionId: chat.turns[0].connectionId,
        externalSessionId: chat.turns[0].externalSessionId,
      }),
      contentType: "application/json",
    });
  });

  test("DN-AI-09 同一 DSH 服务切换模型续聊，删除机器人绑定连接后仍可打开配置", async ({
    page,
  }, info) => {
    test.setTimeout(600000);
    await fresh(page);
    const first = "桌面模型切换验收，只回复收到。";
    await send(page, first);
    await expectCompletedReply(page, first);
    const original = await current(page);
    await page.getByRole("button", { name: "选择机器人", exact: true }).click();
    const picker = page.getByRole("dialog", {
      name: "机器人列表",
      exact: true,
    });
    await picker
      .getByRole("button", { name: "配置通用机器人的 AI", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "通用机器人 · AI 选择",
      exact: true,
    });
    const model = dialog.getByRole("combobox", { name: "模型", exact: true });
    const oldLabel = (await model.innerText()).trim();
    await model.click();
    const options = await page.getByRole("option").allTextContents();
    const next = options.find(
      (label) =>
        label.trim() !== oldLabel &&
        /4\.1[\s-]*flash[\s-]*1017|deepseek-v4\.1-flash-1017/i.test(label),
    );
    expect(
      next,
      "本例要求当前 DSH 可选用 deepseek-v4.1-flash-1017 模型",
    ).toBeTruthy();
    await page.getByRole("option", { name: next!, exact: true }).click();
    await dialog.getByRole("button", { name: "保存选择", exact: true }).click();
    await page.keyboard.press("Escape");
    const second = "二加三等于几？只回复数字。";
    await send(page, second);
    await expect(
      page.getByRole("alertdialog", { name: "重建会话并发送？" }),
    ).toBeHidden();
    await expectCompletedReply(page, second);
    const changed = await current(page);
    expect(changed.turns.at(-1)!.model).not.toBe(original.turns[0].model);
    expect(changed.turns.at(-1)!.externalSessionId).toBe(
      original.turns[0].externalSessionId,
    );
    await info.attach("registered-model-session", {
      body: JSON.stringify({
        conversationId: changed.id,
        turns: changed.turns.map((t) => ({
          connectionId: t.connectionId,
          model: t.model,
          externalSessionId: t.externalSessionId,
        })),
      }),
      contentType: "application/json",
    });
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await page.getByRole("button", { name: "AI 配置", exact: true }).click();
    await page
      .getByRole("region", { name: "AI 配置", exact: true })
      .getByRole("button", { name: "删除配置", exact: true })
      .click();
    await page
      .getByRole("alertdialog", { name: "删除 AI 配置", exact: true })
      .getByRole("button", { name: "删除配置", exact: true })
      .click();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "选择机器人", exact: true }).click();
    await expect(picker).toBeVisible();
    await picker
      .getByRole("button", { name: "配置通用机器人的 AI", exact: true })
      .click();
    await expect(dialog).toBeVisible();
  });

  test("DN-AI-10 生成中原生引导并关闭桌面窗口，恢复后显示完整回复", async ({
    page,
    desktopApp,
  }, info) => {
    test.setTimeout(600000);
    await fresh(page);
    const first =
      "桌面引导验收，请使用工具等待 30 秒后再回答，先不要输出正文。";
    await send(page, first);
    await expect(
      page.getByRole("button", { name: "停止生成", exact: true }),
    ).toBeVisible();
    const followup = "补充要求：完成后只回复桌面引导已收到。";
    await send(page, followup);
    const queue = page.getByRole("region", { name: "待发送消息" });
    await queue
      .getByRole("button", { name: `引导：${followup}`, exact: true })
      .click();
    await expect
      .poll(
        async () =>
          (await current(page)).messages.filter((m) => m.role === "user")
            .length,
      )
      .toBe(2);
    const id = (await current(page)).id;
    await desktopApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].close(),
    );
    await expect
      .poll(
        async () => {
          const snapshot = await (
            await page.request.get("/local-api/v1/user/state", { headers })
          ).json();
          const chat = snapshot.value.conversations.find(
            (c: Conversation) => c.id === id,
          );
          return chat?.turns.at(-1)?.status;
        },
        { timeout: 300000, intervals: [1000, 2000] },
      )
      .toBe("completed");
    await desktopApp.evaluate(({ app }) => app.emit("activate"));
    await expectCompletedReply(page, followup);
    const chat = await current(page);
    expect(chat.messages.at(-1)!.content).toContain("桌面引导已收到");
    await expect(queue.locator("li")).toHaveCount(0);
    await info.attach("registered-steering-session", {
      body: JSON.stringify({
        conversationId: chat.id,
        turns: chat.turns.map((t) => ({
          status: t.status,
          connectionId: t.connectionId,
          externalSessionId: t.externalSessionId,
        })),
      }),
      contentType: "application/json",
    });
  });

  test("DN-AI-11 检测在途禁止重复检测和保存，完成后正常恢复", async ({
    page,
  }) => {
    await fresh(page);
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await page.getByRole("button", { name: "AI 配置", exact: true }).click();
    const pane = page.getByRole("region", { name: "AI 配置", exact: true });
    let calls = 0;
    let release!: () => void;
    await page.route("**/local-api/v1/detect", async (route) => {
      calls++;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      await route.continue();
    });
    const detect = pane.getByRole("button", { name: "检测连接", exact: true });
    await detect.click();
    await expect.poll(() => calls).toBe(1);
    await expect(pane.getByRole("button", { name: /检测中/ })).toBeDisabled();
    await expect(
      pane.getByRole("button", { name: "保存配置", exact: true }),
    ).toBeDisabled();
    await pane
      .getByRole("button", { name: /检测中/ })
      .evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
      });
    expect(calls).toBe(1);
    release();
    await expect(detect).toBeEnabled();
    expect(calls).toBe(1);
  });

  test("DN-AI-12 排队跨服务确认取消、原生重建失败保留正文，恢复后重试成功", async ({
    page,
  }, info) => {
    test.setTimeout(900000);
    const { writeFile, chmod, unlink } = await import("node:fs/promises");
    const writeHeaders = headers;
    const executable =
      process.env.SOLVEMATE_TEST_HERMES_PATH ??
      join(homedir(), ".local/bin/hermes");
    // 故障只作用于本例的可执行包装文件；不修改用户安装的 Harness 或账号。
    const wrapper = info.outputPath("hermes-test");
    const blocked = info.outputPath("block-hermes");
    const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
    await writeFile(
      wrapper,
      `#!/bin/sh\nif [ -f ${quote(blocked)} ]; then echo 'Desktop test: native launch unavailable' >&2; exit 71; fi\nexec ${quote(executable)} "$@"\n`,
      "utf8",
    );
    await chmod(wrapper, 0o700);
    await fresh(page);
    const setupQuestion = "桌面重建验收，先只回复收到。";
    await send(page, setupQuestion);
    await expectCompletedReply(page, setupQuestion);
    expect((await current(page)).turns[0].externalSessionId).toBeTruthy();
    const first = "这是桌面跨服务失败恢复验收，请用工具等待 30 秒再回复收到。";
    await send(page, first);
    await expect(
      page.getByRole("button", { name: "停止生成", exact: true }),
    ).toBeVisible();
    const question = "恢复验收，只回复恢复成功。";
    await send(page, question);
    const queue = page.getByRole("region", { name: "待发送消息" });
    await expect(queue.locator("li")).toHaveCount(1);
    await page.getByRole("button", { name: "停止生成", exact: true }).click();
    await expect(queue.getByText("发送已暂停")).toBeVisible({ timeout: 45000 });
    const initial = await current(page);
    const detection = await page.request.post("/local-api/v1/detect", {
      headers: writeHeaders,
      data: { provider: "hermes", executablePath: wrapper },
    });
    expect(detection.ok(), await detection.text()).toBe(true);
    const model = (await detection.json()).models.find((m: { value: string }) =>
      /deepseek.*pro.*0813/i.test(m.value),
    );
    expect(model).toBeTruthy();
    const saved = await page.request.put("/local-api/v1/settings", {
      headers: writeHeaders,
      data: {
        provider: "hermes",
        executablePath: wrapper,
        model: model.value,
        makeDefault: true,
      },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
    await writeFile(blocked, "故障注入", "utf8");
    const confirmation = page.getByRole("alertdialog", {
      name: "重建会话并发送？",
    });
    await queue
      .getByRole("button", { name: `发送这条：${question}`, exact: true })
      .click();
    await expect(confirmation).toContainText("Hermes");
    await confirmation
      .getByRole("button", { name: "取消", exact: true })
      .click();
    await expect(queue).toContainText(question);
    expect((await current(page)).turns).toHaveLength(initial.turns.length);
    await queue
      .getByRole("button", { name: `发送这条：${question}`, exact: true })
      .click();
    await confirmation.getByRole("button", { name: "继续发送" }).click();
    await expect
      .poll(async () => (await current(page)).turns.at(-1)?.status, {
        timeout: 120000,
      })
      .toBe("failed");
    expect(
      (await current(page)).messages.find((m) => m.content === first),
    ).toBeTruthy();
    const failedId = (await current(page)).turns.at(-1)!.id;
    await unlink(blocked);
    // Hermes 运行环境按正式入口解析，恢复时重新保存原程序路径。
    const restored = await page.request.put("/local-api/v1/settings", {
      headers: writeHeaders,
      data: {
        provider: "hermes",
        executablePath: executable,
        model: model.value,
        makeDefault: true,
      },
    });
    expect(restored.ok(), await restored.text()).toBe(true);
    await page
      .getByRole("button", { name: "重试回复", exact: true })
      .last()
      .click();
    if (await confirmation.isVisible())
      await confirmation.getByRole("button", { name: "继续发送" }).click();
    await expect
      .poll(
        async () =>
          (await current(page)).messages.findLast(
            (m) => m.role === "user" && m.content === question,
          )?.turnId,
      )
      .not.toBe(failedId);
    await expectCompletedReply(page, question);
    const result = await current(page);
    expect(result.turns.at(-1)?.connectionId).toBe("hermes-local");
    expect(result.messages.at(-1)?.content).toContain("恢复成功");
    expect(
      result.messages.filter(
        (m) => m.role === "user" && m.content === question,
      ),
    ).toHaveLength(1);
    await info.attach("registered-rebuild-recovery", {
      body: JSON.stringify(result),
      contentType: "application/json",
    });
  });
});

test.describe("真实对话发送、上键回填与连续追问", () => {
  // 真实模型验收单独启用，避免普通回归隐式调用账号服务。
  test.skip(
    process.env.SOLVEMATE_E2E_REAL_AI !== "1",
    "需要显式启用专用真实 AI 验收",
  );

  const replyTimeout = 240_000;

  async function openNewConversation(page: Page) {
    await page.goto("/");
    await page.getByRole("button", { name: "对话", exact: true }).click();
    await page.getByRole("button", { name: "新建对话", exact: true }).click();
    await expect(page.getByRole("tab", { selected: true })).toContainText(
      "新对话",
    );
  }

  test("新建对话、发送、收到回复、上键回填、追问", async ({ page }) => {
    test.setTimeout(600_000);
    await openNewConversation(page);
    const input = page.getByRole("textbox", { name: "向阅读助手提问" });
    const send = page.getByRole("button", { name: "提问", exact: true });
    const messages = page.locator("[data-message-content]");

    const question = "用一句话解释什么是极限";
    await input.click();
    await input.type(question);
    await send.click();
    // 等待助手回复（1 用户 + 1 助手）
    await expect(messages).toHaveCount(2, { timeout: replyTimeout });
    await expectCompletedReply(page, question);

    // D9：空输入按 ↑ 回填上一次发送的内容
    await input.press("ArrowUp");
    await expect(input).toHaveValue(question);

    // 追问
    await input.click();
    await input.fill("再详细一点");
    await send.click();
    await expect(messages).toHaveCount(4, { timeout: replyTimeout });
    await expectCompletedReply(page, "再详细一点");
  });
});

test.describe("阅读当前页关联提问与无提取文本回退", () => {
  // 真实模型验收单独启用，避免普通回归隐式调用账号服务。
  test.skip(
    process.env.SOLVEMATE_E2E_REAL_AI !== "1",
    "需要显式启用专用真实 AI 验收",
  );

  for (const missingText of [false, true]) {
    test(
      missingText
        ? "当前页无可提取文字时按 PDF 页码继续发送"
        : "关联当前页提问被正常提交并收到回复",
      async ({ page }) => {
        test.setTimeout(600_000);
        if (missingText) {
          await page.route(
            "**/local-api/v1/materials/**/pages/5",
            async (route) => {
              const response = await route.fetch();
              await route.fulfill({
                response,
                json: { ...(await response.json()), text: "" },
              });
            },
          );
        }
        await page.goto("/");
        await page.getByRole("button", { name: "学科", exact: true }).click();
        await page.getByRole("button", { name: "C 语言", exact: true }).click();
        await page.getByRole("button", { name: /C 语言示例教材/ }).click();
        const pageNumber = page.getByLabel("资料页码");
        await expect(pageNumber).toBeVisible({ timeout: 15_000 });
        await pageNumber.fill("5");
        await pageNumber.press("Enter");
        await expect(
          page.getByRole("button", {
            name: "C 语言示例教材 · 第 5 页",
            exact: true,
          }),
        ).toBeVisible();

        const input = page.getByRole("textbox", { name: "向阅读助手提问" });
        const messages = page.locator("[data-message-content]");
        const before = await messages.count();
        const question = missingText
          ? "请读取这一页并概括内容。"
          : "这一页讲了什么？";
        await input.fill(question);
        const [submission] = await Promise.all([
          page.waitForRequest(
            (request) =>
              request.method() === "PUT" &&
              new URL(request.url()).pathname ===
                "/local-api/v1/user/records" &&
              request.postDataJSON().turn?.text === question,
            { timeout: 15_000 },
          ),
          page.getByRole("button", { name: "提问", exact: true }).click(),
        ]);

        const turn = submission.postDataJSON().turn;
        expect(turn.readingContext.material.pageNumber).toBe(5);
        if (missingText) {
          expect(turn.readingContext).toMatchObject({
            content: "",
            pageNumbers: [5],
          });
        } else {
          expect(turn.readingContext.content).toContain("按值传递");
          expect(turn.readingContext).not.toHaveProperty("pageNumbers");
        }
        await expect(
          messages.getByText(question, { exact: true }),
        ).toBeVisible();
        await expect(messages).toHaveCount(before + 2, { timeout: 240_000 });
        await expectCompletedReply(page, question);
      },
    );
  }
});

test.describe("指定页码范围提问与引用提交", () => {
  // 真实模型验收单独启用，避免普通回归隐式调用账号服务。
  test.skip(
    process.env.SOLVEMATE_E2E_REAL_AI !== "1",
    "需要显式启用专用真实 AI 验收",
  );

  test("指定页码提问被正常提交并收到回复", async ({ page }) => {
    test.setTimeout(600_000);
    await page.goto("/");
    await page.getByRole("button", { name: "学科", exact: true }).click();
    await page.getByRole("button", { name: "C 语言", exact: true }).click();
    await page.getByRole("button", { name: /C 语言示例教材/ }).click();
    await expect(page.getByLabel("资料页码")).toBeVisible({ timeout: 15_000 });

    // 设置页码范围 5-8
    await page
      .getByRole("button", { name: /C 语言示例教材 · 第 \d+ 页/ })
      .click();
    await page.getByLabel("起始页").fill("5");
    await page.getByLabel("结束页").fill("8");
    await page.getByRole("button", { name: "确认", exact: true }).click();

    // 提问
    const input = page.getByRole("textbox", { name: "向阅读助手提问" });
    const question = "这几页一共有几个公式？";
    await input.fill(question);
    const messages = page.locator("[data-message-content]");
    const before = await messages.count();
    const [submission] = await Promise.all([
      page.waitForRequest(
        (request) =>
          request.method() === "PUT" &&
          new URL(request.url()).pathname === "/local-api/v1/user/records" &&
          request.postDataJSON().turn?.text === question,
        { timeout: 15_000 },
      ),
      page.getByRole("button", { name: "提问", exact: true }).click(),
    ]);

    const turn = submission.postDataJSON().turn;
    expect(turn.references).toHaveLength(1);
    expect(turn.references[0]).toMatchObject({
      content: "",
      pageNumbers: [5, 6, 7, 8],
    });
    expect(turn).not.toHaveProperty("readingContext");
    await expect(messages.getByText(question, { exact: true })).toBeVisible();
    await expect(messages).toHaveCount(before + 2, { timeout: 240_000 });
    await expectCompletedReply(page, question);
  });
});

test.describe("教研室真实提问与现场独立恢复", () => {
  test("教研室列表、技能和对话现场可独立恢复", async ({ page }) => {
    test.skip(
      process.env.SOLVEMATE_E2E_REAL_AI !== "1",
      "需要显式启用专用真实 AI 验收",
    );
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "功能菜单" });
    const research = nav.getByRole("button", { name: "教研室", exact: true });
    const list = page.getByRole("region", { name: "资料选择" });
    const picker = page.getByRole("dialog", { name: "资料选择" });
    const pageInput = page.getByLabel("资料页码");
    const tool = page.getByRole("button", { name: "选择教研技能" });
    const chat = page.getByRole("region", { name: "聊天栏" });
    const draft = chat.locator("textarea");
    const runId = Date.now();
    const question = `教研室页签验收 ${runId}`;
    const noteTitle = `从教研室记录 ${runId}`;

    await research.click();
    const previousTab = page.getByRole("button", { name: /^关闭资料：/ });
    await expect(list.or(previousTab)).toBeVisible();
    if (await previousTab.isVisible()) await previousTab.click();
    await expect(list).toBeVisible();
    await expect(picker).toHaveCount(0);
    await expect(draft).toBeVisible();
    await expect(draft).toHaveValue("");
    await tool.click();
    const toolPicker = page.getByRole("dialog", { name: "技能选择" });
    for (const name of ["试题研发", "试题精讲"]) {
      await expect(
        toolPicker.getByRole("button", { name, exact: true }),
      ).toBeVisible();
    }
    await toolPicker
      .getByRole("button", { name: "试题研发", exact: true })
      .click();
    await toolPicker
      .getByRole("button", { name: "使用技能", exact: true })
      .click();
    await expect(tool).toHaveText("试题研发");

    const openBook = list.getByRole("button", { name: /高等数学示例教材/ });
    const closeBook = page.getByRole("button", {
      name: "关闭资料：高等数学示例教材",
    });
    const defaultCitation = chat.getByRole("button", {
      name: /高等数学示例教材 · 第 \d+ 页/,
    });
    await openBook.click();
    await expect(defaultCitation).toBeVisible();
    await closeBook.click();
    await expect(list).toBeVisible();
    await expect(draft).toBeVisible();
    await expect(draft).toHaveValue("");
    await expect(defaultCitation).toHaveCount(0);

    await openBook.click();
    await pageInput.fill("4");
    await pageInput.press("Enter");
    await chat.getByRole("button", { name: "在聊天栏新建对话" }).click();
    await expect(chat.getByRole("tab", { selected: true })).toHaveText(
      /^新对话/,
    );
    await draft.fill(question);
    await chat.getByRole("button", { name: "提问", exact: true }).click();
    await expect(
      chat
        .locator("[data-message-content]")
        .getByText(question, { exact: true }),
    ).toBeVisible();
    await draft.fill("保留在教研室的草稿");
    await chat
      .getByRole("button", { name: `关闭对话：${question}`, exact: true })
      .click();
    await expect(chat.getByRole("tab")).toHaveCount(0);
    const referenceLinks = page.getByRole("button", {
      name: "双向引用",
      exact: true,
    });
    await referenceLinks.click();
    const references = page.getByRole("dialog", {
      name: "双向引用",
      exact: true,
    });
    await references
      .getByRole("button", { name: new RegExp(question) })
      .click();
    await expect(pageInput).toHaveValue("4");
    await expect(tool).toHaveText("试题研发");
    await expect(draft).toHaveValue("保留在教研室的草稿");
    await defaultCitation.click();
    await page.getByLabel("起始页").fill("2");
    await page.getByLabel("结束页").fill("3");
    await page.getByRole("button", { name: "确认", exact: true }).click();
    const manualCitation = chat.getByText("高等数学示例教材 · 第 2–3 页", {
      exact: true,
    });
    await expect(manualCitation).toBeVisible();

    await nav.getByRole("button", { name: "笔记", exact: true }).click();
    await research.click();
    await expect(pageInput).toHaveValue("4");
    await expect(tool).toHaveText("试题研发");
    await expect(draft).toHaveValue("保留在教研室的草稿");
    await expect(manualCitation).toBeVisible();
    await expect(defaultCitation).toHaveCount(0);
    await page.getByRole("button", { name: "打开资料", exact: true }).click();
    await picker.getByRole("button", { name: "C 语言", exact: true }).click();
    await picker.getByRole("button", { name: /C 语言示例教材/ }).click();
    await expect(draft).toHaveValue("保留在教研室的草稿");
    await page
      .getByRole("button", { name: "关闭资料：C 语言示例教材" })
      .click();
    await expect(pageInput).toHaveValue("4");
    await page
      .getByRole("button", { name: "关闭资料：高等数学示例教材" })
      .click();
    await expect(list).toBeVisible();
    await expect(picker).toHaveCount(0);
    await expect(tool).toHaveText("试题研发");
    await expect(draft).toHaveValue("保留在教研室的草稿");
    await expect(manualCitation).toBeVisible();
    await expect(chat.getByRole("button", { name: "引用页码" })).toHaveCount(0);

    await nav.getByRole("button", { name: "对话", exact: true }).click();
    await page
      .getByRole("button", { name: `返回教研室：${question}`, exact: true })
      .click();
    await expect(pageInput).toHaveValue("4");
    await expect(draft).toHaveValue("保留在教研室的草稿");

    await referenceLinks.click();
    await references
      .getByRole("button", { name: "记录笔记", exact: true })
      .click();
    const editor = page.getByRole("dialog", { name: "记录笔记" });
    await editor.getByLabel("标题").fill(noteTitle);
    await editor.getByLabel("正文").fill("这篇笔记来自高等数学第 4 页。");
    await editor.getByRole("button", { name: "保存笔记", exact: true }).click();

    await referenceLinks.click();
    await references
      .getByRole("region", { name: "来源", exact: true })
      .getByRole("button", { name: "高等数学示例教材 第 4 页", exact: true })
      .click();
    await expect(pageInput).toHaveValue("4");
    await referenceLinks.click();
    await references
      .getByRole("region", { name: "笔记", exact: true })
      .getByRole("button", { name: new RegExp(noteTitle) })
      .click();
    await expect(page.getByRole("heading", { name: noteTitle })).toBeVisible();
    // 同一份资料能找到两边的对话。普通对话保持自己的会话类型。
    await nav.getByRole("button", { name: "学科", exact: true }).click();
    await chat.getByRole("button", { name: "在聊天栏新建对话" }).click();
    await expect(chat.getByRole("tab", { selected: true })).toHaveText(
      /^新对话/,
    );
    const subjectQuestion = `学科引用验收 ${Date.now()}`;
    await draft.fill(subjectQuestion);
    await chat.getByRole("button", { name: "提问", exact: true }).click();
    await expect(
      chat.locator("[data-message-content]").getByText(subjectQuestion),
    ).toBeVisible();

    await research.click();
    await referenceLinks.click();
    await references
      .getByRole("button", { name: new RegExp(subjectQuestion) })
      .click();
    await expect(page.getByRole("region", { name: "会话列表" })).toBeVisible();
    await expect(
      chat.locator("[data-message-content]").getByText(subjectQuestion),
    ).toBeVisible();
    await research.click();
    await expect(pageInput).toHaveValue("4");
    await expect(tool).toHaveText("试题研发");
    await expect(draft).toHaveValue("保留在教研室的草稿");
    await page
      .getByRole("button", { name: "关闭资料：高等数学示例教材" })
      .click();
  });
});
