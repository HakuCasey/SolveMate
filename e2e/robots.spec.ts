import {
  test,
  expect,
  type Page,
  origin,
  writableInstance,
  fetchInitializedState,
  desktop,
  resizeWindow,
} from "./desktop-fixture";
import type { AppData } from "@solvemate/contracts";
import { aiSettings } from "../apps/web/src/ai/fixtures.test-support";
import { mockSameServicePlan } from "./helpers/conversation";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  recordChanges,
  applyRecords,
  type RecordChange,
} from "../apps/web/src/storage/application-records";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import appSchema from "../packages/contracts/app-data.schema.json" with { type: "json" };
import aiSchema from "../packages/contracts/ai-metadata.schema.json" with { type: "json" };
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { archiveCreatedConversations } from "./helpers/conversation-slots";

test.describe("聊天栏机器人切换与专属模型配置", () => {
  test("从机器人名称选用并配置，设置图标只修改该机器人的默认模型", async ({
    page,
  }) => {
    const settings = aiSettings();
    await mockSameServicePlan(page);
    await page.route("**/local-api/v1/settings", (route) =>
      route.fulfill({ json: settings }),
    );
    async function getRecords(): Promise<AppData> {
      const response = await page.request.get("/local-api/v1/user/state", {
        headers: { "X-SolveMate-Client": "web" },
      });
      expect(response.ok()).toBe(true);
      return (await response.json()).value;
    }

    await page.goto("/");
    await page.getByRole("button", { name: "对话", exact: true }).click();
    await page.getByRole("button", { name: "新建对话", exact: true }).click();
    const selectedTab = page.getByRole("tab", { selected: true });
    const originalId = (await selectedTab.getAttribute("id"))!.replace(
      /^chat-tab-/,
      "",
    );
    const editor = page.getByRole("textbox", { name: "向阅读助手提问" });
    const draft = `切换机器人前的内容 ${Date.now()}`;
    await editor.fill(draft);
    await page.getByRole("button", { name: /^关闭对话：新对话/ }).click();
    await page
      .getByRole("region", { name: "会话列表" })
      .getByRole("button")
      .filter({ hasText: draft })
      .click();

    const picker = page.getByRole("button", { name: "选择机器人" });
    await expect(picker).toHaveText("通用机器人");
    const triggerBounds = (await picker.boundingBox())!;
    const tabBounds = (await selectedTab.boundingBox())!;
    expect(triggerBounds.x).toBeGreaterThan(tabBounds.x + tabBounds.width);
    await picker.click();
    const menu = page.getByRole("dialog", { name: "机器人列表" });
    await expect(menu).toBeVisible();
    const menuBounds = (await menu.boundingBox())!;
    expect(menuBounds.y).toBeGreaterThanOrEqual(
      triggerBounds.y + triggerBounds.height,
    );
    const original = (await getRecords()).conversations.find(
      ({ id }) => id === originalId,
    );
    expect(original?.aiConfig.modelId).toBe("a");

    const configure = menu.getByRole("button", { name: "配置高数教师的 AI" });
    const target = menu.getByRole("button", { name: "高数教师", exact: true });
    const ai = page.getByRole("dialog", { name: "高数教师 · AI 选择" });
    const model = ai.getByRole("combobox", { name: "模型" });
    const save = ai.getByRole("button", { name: "保存选择" });
    const chooseModel = async (name: string) => {
      await model.click();
      await page.getByRole("option", { name }).click();
      await expect(ai).toBeVisible();
      await save.click();
      await expect(ai).toBeHidden();
    };

    await configure.click();
    await expect(ai).toBeVisible();
    await expect(picker).toHaveText("通用机器人");
    await expect(target).toHaveAttribute("aria-pressed", "false");
    await chooseModel("DeepSeek-V4-Pro");

    const changedRobot = (await getRecords()).robots.find(
      ({ name }) => name === "高数教师",
    );
    expect(changedRobot?.aiDefaults?.modelId).toBe("b");
    await expect(target).toBeVisible();
    await target.click();
    await expect(picker).toHaveText("高数教师");
    await expect(target).toHaveAttribute("aria-pressed", "true");
    await expect(ai).toBeVisible();
    await expect(model).toHaveText("DeepSeek-V4-Pro");
    await expect(page.getByRole("tab")).toHaveCount(2);
    const newId = (await selectedTab.getAttribute("id"))!.replace(
      /^chat-tab-/,
      "",
    );
    expect(newId).not.toBe(originalId);
    await expect(page.getByText("确认切换")).toBeHidden();
    await chooseModel("GLM 5.3");
    await picker.click();
    const newDraft = `高数教师草稿 ${Date.now()}`;
    await editor.fill(newDraft);
    await page
      .getByRole("button", {
        name: `关闭对话：${await selectedTab.getAttribute("aria-label")}`,
        exact: true,
      })
      .click();

    await expect(page.getByRole("tab")).toHaveCount(1);
    const records = await getRecords();
    expect(
      records.robots.find(({ id }) => id === changedRobot?.id)?.aiDefaults
        ?.modelId,
    ).toBe("a");
    expect(records.conversations.find(({ id }) => id === originalId)).toEqual(
      original,
    );
    expect(records.conversations.find(({ id }) => id === newId)).toMatchObject({
      robotId: changedRobot?.id,
      aiConfig: { modelId: "a" },
    });

    await page
      .getByRole("region", { name: "会话列表" })
      .getByRole("button")
      .filter({ hasText: newDraft })
      .click();
    await picker.click();
    await configure.click();
    await chooseModel("DeepSeek-V4-Pro");
    const configured = await getRecords();
    expect(
      configured.robots.find(({ id }) => id === changedRobot?.id)?.aiDefaults
        ?.modelId,
    ).toBe("b");
    expect(
      configured.conversations.find(({ id }) => id === newId)?.aiConfig.modelId,
    ).toBe("a");
    await target.click();
    await expect(model).toHaveText("DeepSeek-V4-Pro");
    await expect(save).toBeEnabled();
    await save.click();
    await expect(ai).toBeHidden();
    expect(
      (await getRecords()).conversations.find(({ id }) => id === newId)
        ?.aiConfig.modelId,
    ).toBe("b");
    await expect(page.getByRole("tab")).toHaveCount(2);
  });
});

test.describe("机器人重名拦截、取消恢复与无效导入提示", () => {
  // 隔离实例的数据跨次保留，测试数据统一使用带时间戳的唯一名称并在结束时清理。

  async function openFeature(page: Page, name: string) {
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name, exact: true })
      .click();
  }

  test("机器人重名不能保存，取消修改后恢复（BOT-03~06）", async ({ page }) => {
    await page.goto("/");
    await openFeature(page, "机器人");
    const pane = page.getByRole("region", { name: "机器人配置" });
    const list = pane.getByLabel("机器人列表");
    const add = pane.getByRole("button", { name: "新建机器人" });
    test.skip(await add.isDisabled(), "机器人已达上限，无法新建");

    const robots = list.locator('button[aria-pressed="false"]');
    const existing = await robots.first().getAttribute("aria-label");
    const before = await list.locator("button[aria-pressed]").count();
    await add.click();
    await expect(list.locator("button[aria-pressed]")).toHaveCount(before + 1);
    const selected = list.locator('button[aria-pressed="true"]');
    const created = (await selected.getAttribute("aria-label"))!;
    expect(created).not.toBe(existing);
    const nameInput = pane.getByRole("textbox", { name: "名称" });
    await expect(nameInput).toHaveValue(created);

    await nameInput.fill(existing!);
    await pane.getByRole("button", { name: "保存", exact: true }).click();
    await expect(pane.getByRole("alert").first()).toHaveText(
      "命名重复，请重新命名。",
    );
    await expect(nameInput).toHaveAttribute("aria-invalid", "true");

    await pane.getByRole("button", { name: "取消修改" }).click();
    await expect(nameInput).toHaveValue(created);

    await list
      .getByRole("button", { name: created, exact: true })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "删除" }).click();
    const remove = page.getByRole("alertdialog", { name: "删除机器人" });
    await remove.getByRole("button", { name: "删除机器人" }).click();
    await expect(
      list.getByRole("button", { name: created, exact: true }),
    ).toHaveCount(0);
  });

  test("机器人导入无效配置文件时提示且列表不变（BOT-10~11）", async ({
    page,
  }) => {
    await page.goto("/");
    await openFeature(page, "机器人");
    const pane = page.getByRole("region", { name: "机器人配置" });
    const input = pane.locator('input[type="file"][accept*=".json"]');
    const rows = pane.getByLabel("机器人列表").getByRole("button");
    const before = await rows.count();

    await input.setInputFiles({
      name: "坏文件.json",
      mimeType: "application/json",
      buffer: Buffer.from("{不是 JSON"),
    });
    await expect(pane.getByRole("alert")).toHaveText(
      "文件不是有效的 JSON，请重新选择导出的配置文件。",
    );
    await input.setInputFiles({
      name: "其他.json",
      mimeType: "application/json",
      buffer: Buffer.from('{"hello":"world"}'),
    });
    await expect(pane.getByRole("alert")).toHaveText(
      "请选择通过“导出配置”生成的 JSON 文件。",
    );
    await expect(rows).toHaveCount(before);
  });
});

test.describe("机器人配置文件导入校验与重名自动编号", () => {
  // 对应 docs/testing/test-cases.md 中标记为 robustness-2.spec.ts 的用例。
  // 样本位于 e2e/fixtures，由 e2e/fixtures/generate.py 生成。

  const fixture = (name: string) =>
    path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", name);

  async function openFeature(page: Page, name: string) {
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name, exact: true })
      .click();
  }

  test("机器人导入拒绝无效配置，同名导入自动改名（BOT-12、BOT-13）", async ({
    page,
  }) => {
    await page.goto("/");
    await openFeature(page, "机器人");
    const region = page.getByRole("region", { name: "机器人配置" });
    const rows = region
      .getByLabel("机器人列表")
      .locator("button[aria-pressed]");
    const input = region.locator('input[type="file"]');
    const error = region.getByRole("alert");
    await expect(rows.first()).toBeVisible();
    const before = await rows.count();
    test.skip(before > 7, "需要至少 2 个空位用于导入");

    const rejected: [string | { name: string; buffer: Buffer }, string][] = [
      [
        fixture("robot-future-version.json"),
        "此配置文件的版本暂不支持，请更新应用后重试。",
      ],
      [
        fixture("robot-incomplete.json"),
        "配置不完整或字段无效，原有配置未更改。",
      ],
      [
        {
          name: "robot-large.json",
          buffer: Buffer.from(" ".repeat(1024 * 1024 + 1)),
        },
        "配置文件不能超过 1 MB。",
      ],
    ];
    for (const [file, message] of rejected) {
      await input.setInputFiles(
        typeof file === "string"
          ? file
          : { ...file, mimeType: "application/json" },
      );
      await expect(error).toHaveText(message);
      await expect(rows).toHaveCount(before);
    }

    const imported = (name: string) =>
      region.getByRole("button", { name: new RegExp(`^${name}`) });
    const existing = await imported("导入样本教师").count();
    const created: string[] = [];
    await input.setInputFiles(fixture("robot-valid.json"));
    await expect(rows).toHaveCount(before + 1);
    created.push(
      (await region
        .getByLabel("机器人列表")
        .locator('button[aria-pressed="true"]')
        .getAttribute("aria-label"))!,
    );
    await input.setInputFiles(fixture("robot-valid.json"));
    await expect(rows).toHaveCount(before + 2);
    created.push(
      (await region
        .getByLabel("机器人列表")
        .locator('button[aria-pressed="true"]')
        .getAttribute("aria-label"))!,
    );
    await expect(imported("导入样本教师（导入）").first()).toBeVisible();
    await expect(error).toHaveCount(0);

    // 清理本次导入的两个机器人
    for (const name of created) {
      await region
        .getByLabel("机器人列表")
        .getByRole("button", { name, exact: true })
        .click({ button: "right" });
      await page.getByRole("menuitem", { name: "删除" }).click();
      const confirm = page.getByRole("alertdialog", { name: "删除机器人" });
      await confirm.getByRole("button", { name: "删除机器人" }).click();
      await expect(confirm).toHaveCount(0);
    }
    await expect(rows).toHaveCount(before);
    await expect(imported("导入样本教师")).toHaveCount(existing);
  });
});

test.describe("机器人跨条目草稿、设默认、复制与默认回退", () => {
  // 网页版与安装版共用；对象名称带唯一后缀，不依赖空数据目录。
  test.skip(!writableInstance, "需要 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据");

  const headers = {
    "X-SolveMate-Client": "web",
    Origin: origin,
  };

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
  }

  async function state(page: Page) {
    return (
      await (
        await page.request.get("/local-api/v1/user/state", { headers })
      ).json()
    ).value as AppData;
  }

  test("DN-MAN-05 机器人修改、跨条目草稿、设默认、复制及删除默认对象", async ({
    page,
  }) => {
    // 本例会修改通用机器人和默认机器人，结束后恢复原对象。
    const original = await state(page);
    const robot = original.robots.find((value) => value.name === "通用机器人")!;
    const draft = `桌面角色草稿 ${randomUUID().slice(0, 8)}`;
    try {
      await page.goto("/");
      await page
        .getByRole("navigation", { name: "功能菜单" })
        .getByRole("button", { name: "机器人", exact: true })
        .click();
      const pane = page.getByRole("region", {
        name: "机器人配置",
        exact: true,
      });
      const list = pane.getByLabel("机器人列表");
      const name = pane.getByRole("textbox", { name: "名称", exact: true });
      await list
        .getByRole("button", { name: "通用机器人", exact: true })
        .click();
      await name.fill(draft);
      await list.getByRole("button", { name: "高数教师", exact: true }).click();
      await list
        .getByRole("button", { name: new RegExp(`^(通用机器人|${draft})$`) })
        .click();
      await expect(name).toHaveValue(draft);
      const prompt = pane.getByRole("textbox", {
        name: "角色指令",
        exact: true,
      });
      await prompt.fill("");
      await pane.getByRole("button", { name: "保存", exact: true }).click();
      await expect(
        pane.getByText("请填写角色指令。", { exact: true }),
      ).toBeVisible();
      await prompt.fill("回答清楚、简洁。桌面角色验收。");
      await pane.getByRole("button", { name: "保存", exact: true }).click();
      const row = list.getByRole("button", { name: draft, exact: true });
      await expect(row).toBeVisible();
      await row.click({ button: "right" });
      await page.getByRole("menuitem", { name: "复制", exact: true }).click();
      const selected = list.locator('button[aria-pressed="true"]');
      await expect(name).not.toHaveValue(draft);
      const copied = (await selected.getAttribute("aria-label"))!;
      await selected.click({ button: "right" });
      await page
        .getByRole("menuitem", { name: "设为默认", exact: true })
        .click();
      const snapshot = await state(page);
      expect(
        snapshot.robots.find((value) => value.id === snapshot.defaultRobotId)
          ?.name,
      ).toBe(copied);
      await selected.click({ button: "right" });
      await page.getByRole("menuitem", { name: "删除", exact: true }).click();
      await page
        .getByRole("alertdialog", { name: "删除机器人", exact: true })
        .getByRole("button", { name: "删除机器人", exact: true })
        .click();
      const result = await state(page);
      expect(
        result.robots.some((value) => value.id === result.defaultRobotId),
      ).toBe(true);
      expect(result.robots.some((value) => value.name === copied)).toBe(false);
      await row.click();
      await pane.getByRole("button", { name: "开始对话", exact: true }).click();
      await expect(
        page
          .getByRole("region", { name: "聊天栏" })
          .getByRole("button", { name: "选择机器人", exact: true }),
      ).toContainText(draft);
    } finally {
      await seed(page, (data) => {
        data.robots = data.robots.map((value) =>
          value.id === robot.id ? robot : value,
        );
        data.defaultRobotId = original.defaultRobotId;
      });
    }
  });
});

test.describe("新建保存期间输入锁定与多端冲突恢复", () => {
  const Ajv2020 = createRequire(
    new URL("../packages/contracts/package.json", import.meta.url),
  )("ajv/dist/2020.js").default;

  const validateFixture = new Ajv2020({ allErrors: true, strict: false })
    .addSchema(aiSchema)
    .compile(appSchema);

  for (const fail of [false, true]) {
    test(`新建机器人等待保存期间不编辑旧机器人，保存${fail ? "失败" : "成功"}后恢复`, async ({
      page,
    }) => {
      let value: AppData;
      let revision = 1;
      let release!: () => void;
      let started = false;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const writes: RecordChange[][] = [];
      // 写入全部拦截，测试不触碰用户资料；初始数据只读取一次。
      await page.route("**/local-api/**", async (route) => {
        if (route.request().method() === "GET") return route.continue();
        return route.fulfill({
          status: 503,
          json: { detail: "测试禁止真实写入" },
        });
      });
      await page.route("**/local-api/v1/settings", (route) =>
        route.fulfill({ json: aiSettings() }),
      );
      await page.route("**/local-api/v1/user/state", async (route) => {
        if (!value) {
          const response = await route.fetch();
          value = (await response.json()).value;
          value.conversations = [];
          value.robots = value.robots.slice(0, 3);
          value.defaultRobotId = value.robots[0].id;
          value.drafts = {};
        }
        return route.fulfill({
          json: { value, revision, storeId: "failure-regression" },
        });
      });
      await page.route("**/local-api/v1/user/records{,?*}", async (route) => {
        if (route.request().method() === "GET")
          return route.fulfill({
            json: { storeId: "failure-regression", revision, changes: [] },
          });
        const changes = route.request().postDataJSON()
          .changes as RecordChange[];
        writes.push(changes);
        if (changes.some((c) => c.kind === "robots" && !c.before && c.after)) {
          started = true;
          await held;
          if (fail)
            return route.fulfill({
              status: 503,
              json: { detail: "测试保存失败，原配置保留。" },
            });
        }
        value = applyRecords(value, changes);
        return route.fulfill({
          json: {
            storeId: "failure-regression",
            revision: ++revision,
            changes,
          },
        });
      });
      await page.goto("/");
      await page
        .getByRole("navigation", { name: "功能菜单" })
        .getByRole("button", { name: "机器人", exact: true })
        .click();
      const region = page.getByRole("region", {
        name: "机器人配置",
        exact: true,
      });
      const input = region.getByRole("textbox", { name: "名称", exact: true });
      const original = await input.inputValue();
      const priorRobots = structuredClone(value!.robots);
      await region
        .getByRole("button", { name: "新建机器人", exact: true })
        .click();
      await expect.poll(() => started).toBe(true);
      await expect(input).toBeDisabled();
      await page.keyboard.type("不应该写入旧机器人");
      release();
      await expect(input).toBeEnabled();
      if (fail) {
        await expect(input).toHaveValue(original);
        expect(value!.robots).toEqual(priorRobots);
        await expect(region).toContainText("测试保存失败");
      } else {
        await expect(input).not.toHaveValue(original);
        await input.fill("新机器人验收");
        await region.getByRole("button", { name: "保存", exact: true }).click();
        await expect(region).toContainText("配置已更新");
        expect(
          value!.robots.find((r) => r.name === "新机器人验收"),
        ).toBeTruthy();
        for (const robot of priorRobots)
          expect(value!.robots.find((r) => r.id === robot.id)).toEqual(robot);
        expect(
          writes
            .flat()
            .filter((c) => c.kind === "robots" && c.before)
            .every((c) => !priorRobots.some((r) => r.id === c.id)),
        ).toBe(true);
      }
    });
  }

  async function useMemoryUserData(
    page: Page,
    configure?: (value: AppData) => void,
  ) {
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

  test("机器人保存冲突保留输入，并以机器人操作显示诊断", async ({ page }) => {
    await useMemoryUserData(page);
    await page.route("**/local-api/v1/user/records", (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      const { changes } = route.request().postDataJSON();
      if (!changes.some((item: RecordChange) => item.kind === "robots"))
        return route.fallback();
      return route.fulfill({
        status: 409,
        json: {
          code: "revision_conflict",
          detail: "其他窗口已更新用户数据，本页更改尚未保存，请重新读取。",
        },
      });
    });
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "机器人", exact: true })
      .click();
    const region = page.getByRole("region", {
      name: "机器人配置",
      exact: true,
    });
    const input = region.getByRole("textbox", { name: "名称", exact: true });
    await input.fill("冲突时保留的机器人名称");
    await region.getByRole("button", { name: "保存", exact: true }).click();
    await expect(input).toHaveValue("冲突时保留的机器人名称");
    await expect(region).toContainText(/(修改冲突|尚未保存|重新读取)/);
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await page.getByRole("button", { name: /^备份与恢复/ }).click();
    const dialog = page.getByRole("dialog", {
      name: "备份与恢复",
      exact: true,
    });
    await dialog.getByRole("button", { name: /^诊断/ }).click();
    await expect(dialog).toContainText("重命名机器人配置");
    await expect(dialog).not.toContainText("更新阅读记录");
  });
});

test.describe("机器人满额限制、排序、导出与长指令编辑", () => {
  const maxRobots: number = JSON.parse(
    readFileSync("packages/contracts/robot-limits.json", "utf8"),
  ).maxCount;

  const headers = {
    "X-SolveMate-Client": "web",
    Origin: origin,
  };

  // 网页版与安装版共用；需要真实窗口的步骤通过 nativeApp 区分。网页版在长期使用的
  // 独立实例上运行，每例创建自己命名唯一的数据，结束后归档本例新建的进行中对话。
  test.skip(!writableInstance, "需要 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据");

  archiveCreatedConversations(origin, !desktop);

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

  test("DN-EXTRA-02 机器人满额后新建、复制和导入不可用", async ({ page }) => {
    // 按当前数量补足到上限，结束后删除本例补充的机器人。
    const before = await seed(page, () => {});
    const added: string[] = Array.from(
      { length: maxRobots - before.robots.length },
      () => randomUUID(),
    );
    const id = tag();
    await seed(page, (data) => {
      added.forEach((robot, i) =>
        data.robots.push({
          ...data.robots[0],
          id: robot,
          name: `桌面机器人 ${id} ${i + 1}`,
        }),
      );
    });
    try {
      await robotsFull(page, before.robots[0].name);
    } finally {
      await seed(page, (data) => {
        data.robots = data.robots.filter((robot) => !added.includes(robot.id));
      });
    }
  });

  async function robotsFull(page: Page, name: string) {
    await page.goto("/");
    await nav(page, "机器人");
    const pane = page.getByRole("region", { name: "机器人配置", exact: true });
    await expect(
      pane.getByRole("button", { name: "新建机器人", exact: true }),
    ).toBeDisabled();
    await expect(
      pane.getByRole("button", { name: "导入机器人配置", exact: true }),
    ).toBeDisabled();
    await pane
      .getByLabel("机器人列表")
      .getByRole("button", { name, exact: true })
      .click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "复制", exact: true }),
    ).toHaveAttribute("aria-disabled", "true");
  }

  test("DN-EXTRA-11 机器人拖动排序后重开顺序不变", async ({ page }) => {
    await page.goto("/");
    await nav(page, "机器人");
    const scope = page
      .getByRole("region", { name: "机器人配置", exact: true })
      .getByLabel("机器人列表");
    const order = scope.getByRole("button", { name: /^调整顺序：/ });
    const first = order.nth(0);
    const second = order.nth(1);
    const moved = (await second.getAttribute("aria-label"))!;
    const source = await second.boundingBox();
    const target = await first.boundingBox();
    expect(source).toBeTruthy();
    expect(target).toBeTruthy();
    await page.mouse.move(
      source!.x + source!.width / 2,
      source!.y + source!.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(target!.x + target!.width / 2, target!.y + 1, {
      steps: 12,
    });
    await page.mouse.up();
    await expect(order.first()).toHaveAttribute("aria-label", moved);
    await page.reload();
    await nav(page, "机器人");
    await expect(order.first()).toHaveAttribute("aria-label", moved);
  });

  test("DN-EXTRA-14 桌面机器人配置导出包含实际数据", async ({ page }, info) => {
    let bytes: Buffer | undefined;
    await page.route("**/local-api/v1/user/exports/save?*", async (route) => {
      bytes = route.request().postDataBuffer()!;
      await writeFile(info.outputPath("robot.json"), bytes);
      await route.fulfill({
        json: { filename: "robot.json", directory: info.outputDir },
      });
    });
    await page.goto("/");
    await nav(page, "机器人");
    await page
      .getByLabel("机器人列表")
      .getByRole("button", { name: "通用机器人", exact: true })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "导出配置", exact: true }).click();
    const dialog = page.getByRole("dialog", {
      name: "机器人导出",
      exact: true,
    });
    await dialog.getByRole("button", { name: "确认", exact: true }).click();
    await expect.poll(() => bytes?.length ?? 0).toBeGreaterThan(20);
    const value = JSON.parse(bytes!.toString());
    expect(JSON.stringify(value)).toContain("通用机器人");
  });

  test("DN-EXTRA-19 机器人长文本编辑、拖动高度和小窗口保持保存入口可达", async ({
    page,
    nativeApp,
  }) => {
    await page.goto("/");
    await nav(page, "机器人");
    const pane = page.getByRole("region", { name: "机器人配置", exact: true });
    const text = pane.getByRole("textbox", { name: "角色指令", exact: true });
    const original = await text.inputValue();
    const content = "长文本编辑边界，保留全部文字。\n".repeat(100).trim();
    await text.fill(content);
    const handle = pane.getByRole("separator", {
      name: "调整角色指令高度",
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
    await expect(text).toHaveValue(content);
    await text.fill(original);
    await pane.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      pane.getByRole("button", { name: "保存", exact: true }),
    ).toBeDisabled();
  });
});
