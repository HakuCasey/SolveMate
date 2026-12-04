import { test, expect } from "./desktop-fixture";
import { applyRecords } from "../apps/web/src/storage/application-records";
import { skillFixture } from "../apps/web/src/research/skills.test-support";
import { mockAiSettings } from "./helpers/conversation";

test("技能草稿、分组、只读、测试切换和教研室取消技能", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1000 });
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
  const title = workspace.getByLabel("技能名称", { exact: true });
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
  await expect(chat.locator("textarea")).toHaveValue("旧编辑入口的未发送输入");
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
  await chat.getByRole("button", { name: "退出技能测试", exact: true }).click();
  await expect(chat.locator("textarea")).toHaveValue("测试对话草稿");
  await workspace
    .getByRole("button", { name: "测试技能", exact: true })
    .click();
  await expect(chat.locator("textarea")).toHaveValue("测试对话草稿");
  await chat.getByRole("button", { name: "退出技能测试", exact: true }).click();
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
    await workspace.getByRole("button", { name: "保存", exact: true }).click();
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
  await expect.poll(() => snapshot.value.skillDrafts[savedId]).toBeUndefined();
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
  // 收起组不改变当前编辑对象。社区正文为可选文本，不能看起来可编辑。
  await roster.getByRole("button", { name: "试题研发", exact: true }).click();
  await expect(workspace.getByText("只读", { exact: true })).toBeVisible();
  await expect(workspace.locator("textarea")).toHaveCount(0);
  await roster.getByRole("button", { name: "社区", exact: true }).click();
  await expect(
    workspace.getByRole("heading", { name: "试题研发", exact: true }),
  ).toBeVisible();
  await expect(
    workspace.getByRole("button", { name: "复制后编辑", exact: true }),
  ).toBeVisible();
  await roster.getByRole("button", { name: "社区", exact: true }).click();
  await page.screenshot({ path: "test-results/skill-readonly.png" });
  // 教研室允许无技能；标签清除与中间选择器保持一致。
  await nav.getByRole("button", { name: "教研室", exact: true }).click();
  const picker = page.getByRole("button", {
    name: "选择教研技能",
    exact: true,
  });
  await picker.click();
  let dialog = page.getByRole("dialog", { name: "技能选择", exact: true });
  await dialog.getByRole("button", { name: "试题研发", exact: true }).click();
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
  await page.screenshot({ path: "test-results/skill-none-small.png" });
  await dialog
    .getByRole("button", { name: "关闭技能选择", exact: true })
    .click();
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
        return route.fulfill({ status: 409, json: { detail: "禁止真实写入" } });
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
    await expect(workspace.getByLabel("技能指令", { exact: true })).toHaveValue(
      draft.instructions,
    );
    await trigger.click();
    if (!cancel)
      await dialog.screenshot({
        path: `test-results/skill-save-${action}.png`,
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
