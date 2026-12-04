import { test, expect, type Page } from "./desktop-fixture";
import type {
  AppData,
  Material,
  ConversationMetadata,
  Conversation,
} from "@solvemate/contracts";
import fixtures from "../packages/contracts/fixtures/ai-metadata.json" with { type: "json" };
import { aiSettings } from "../apps/web/src/ai/fixtures.test-support";
import {
  applyRecords,
  type RecordChange,
} from "../apps/web/src/storage/application-records";

import { createRequire } from "node:module";
import appSchema from "../packages/contracts/app-data.schema.json" with { type: "json" };
import aiSchema from "../packages/contracts/ai-metadata.schema.json" with { type: "json" };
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
      const changes = route.request().postDataJSON().changes as RecordChange[];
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
        json: { storeId: "failure-regression", revision: ++revision, changes },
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
      expect(value!.robots.find((r) => r.name === "新机器人验收")).toBeTruthy();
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

for (const focus of ["input", "button"]) {
  test.skip(`F-14 已知问题，用户暂不处理：嵌套弹窗 ${focus}`, async ({
    page,
  }) => {
    await page.route("**/local-api/**", (route) =>
      route.request().method() === "GET"
        ? route.continue()
        : route.fulfill({ status: 503, json: { detail: "测试禁止真实写入" } }),
    );
    await page.route("**/local-api/v1/user/directory", (route) =>
      route.fulfill({
        json: { current: "/test/current", configurable: true, pending: null },
      }),
    );
    await page.goto("/");
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await page.getByRole("button", { name: /^备份与恢复/ }).click();
    const parent = page.getByRole("dialog", {
      name: "备份与恢复",
      exact: true,
    });
    await parent.getByRole("button", { name: "用户数据", exact: true }).click();
    await parent.getByRole("button", { name: "更改目录", exact: true }).click();
    const child = page.getByRole("dialog", {
      name: "更改用户数据目录",
      exact: true,
    });
    await (
      focus === "input"
        ? child.getByLabel("数据文件夹")
        : child.getByRole("button", { name: "取消", exact: true })
    ).focus();
    await page.keyboard.press("Escape");
    await expect(child).toBeHidden();
    await expect(parent).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(parent).toBeHidden();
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

test("连续阅读以主要可见页显示页码并关联提问", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await useMemoryUserData(page);
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "功能菜单" });
  await nav.getByRole("button", { name: "学科", exact: true }).click();
  await page.getByRole("button", { name: "C 语言", exact: true }).click();
  await page.getByRole("button", { name: /^C 语言示例教材/ }).click();
  const pageNumber = page.getByLabel("资料页码");
  await expect(page.locator('[data-pdf-page="1"]')).toBeInViewport();
  await pageNumber.fill("2");
  await pageNumber.press("Enter");
  const second = page.locator('[data-pdf-page="2"]');
  await expect(second).toBeInViewport();
  await second.hover();
  await page.mouse.wheel(0, -65);
  await expect(page.locator('[data-pdf-page="1"]')).toBeInViewport();
  await expect(pageNumber).toHaveValue("2");
  await expect(
    page.getByRole("button", { name: "C 语言示例教材 · 第 2 页", exact: true }),
  ).toBeVisible();
});

test("改名上传相同资料时说明复用原资料并可打开", async ({ page }) => {
  await useMemoryUserData(page);
  const version = "a".repeat(64);
  const existing: Material = {
    id: "11111111-1111-4111-8111-111111111111",
    title: "C 语言示例教材",
    subjectId: "c-language",
    source: "personal",
    kind: "textbooks",
    currentVersion: version,
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    version: {
      storagePath: "uploads/test/version",
      contentVersion: version,
      mediaType: "application/pdf",
      originalAssetId: "original.pdf",
      readerAssetId: "original.pdf",
      filename: "original.pdf",
      sizeBytes: 100,
      sha256: version,
      pageCount: 3,
      status: "ready",
      error: null,
      processor: null,
      processorVersion: null,
    },
  };
  let imports = 0;
  await page.route("**/local-api/v1/materials?*", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: [existing] });
    if (route.request().method() !== "POST") return route.fallback();
    imports++;
    return route.fulfill({ status: 200, json: existing });
  });
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name: "学科", exact: true })
    .click();
  await page.getByRole("button", { name: "C 语言", exact: true }).click();
  await page.getByRole("button", { name: "上传资料", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "上传资料", exact: true });
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "另一个文件名.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4 test"),
  });
  await dialog.getByRole("button", { name: "下一步", exact: true }).click();
  await dialog.getByRole("button", { name: "开始上传", exact: true }).click();
  await expect(dialog).toContainText(
    "「另一个文件名.pdf」与已有资料「C 语言示例教材」相同，已使用该资料。",
  );
  await expect(
    dialog.getByRole("button", { name: "打开资料", exact: true }),
  ).toBeVisible();
  expect(imports).toBe(1);
});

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
  const region = page.getByRole("region", { name: "机器人配置", exact: true });
  const input = region.getByRole("textbox", { name: "名称", exact: true });
  await input.fill("冲突时保留的机器人名称");
  await region.getByRole("button", { name: "保存", exact: true }).click();
  await expect(input).toHaveValue("冲突时保留的机器人名称");
  await expect(region).toContainText(/(修改冲突|尚未保存|重新读取)/);
  await page.getByRole("button", { name: "系统设置", exact: true }).click();
  await page.getByRole("button", { name: /^备份与恢复/ }).click();
  const dialog = page.getByRole("dialog", { name: "备份与恢复", exact: true });
  await dialog.getByRole("button", { name: /^诊断/ }).click();
  await expect(dialog).toContainText("重命名机器人配置");
  await expect(dialog).not.toContainText("更新阅读记录");
});

test("重开后已完成的教研对话直接恢复正文且不显示正在回复", async ({ page }) => {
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
    .getByRole("button", { name: "关闭对话：后台完成的教研对话", exact: true })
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
