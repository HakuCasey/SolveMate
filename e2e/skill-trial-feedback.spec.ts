import { skillFixture } from "../apps/web/src/research/skills.test-support";
import { mockAiSettings } from "./helpers/conversation";
import { applyRecords } from "../apps/web/src/storage/application-records";
import { test, expect } from "./desktop-fixture";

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
  await page.screenshot({ path: "test-results/skill-trial-feedback.png" });
  await chat.getByRole("button", { name: "退出技能测试", exact: true }).click();
  expect(errors).toEqual([]);
});
