import { test, expect, type Page } from "./desktop-fixture";
import {
  conversationFixture,
  mockAiSettings,
  mockSameServicePlan,
} from "./helpers/conversation";
import { recordChanges } from "../apps/web/src/storage/application-records";
import type { AppData } from "@solvemate/contracts";

test.skip(process.env.SOLVEMATE_E2E_DESKTOP !== "1", "实际桌面补充组合");
const headers = {
  "X-SolveMate-Client": "web",
  Origin: "http://127.0.0.1:43127",
};
async function seed(page: Page, change: (data: AppData) => void) {
  const before = await (
    await page.request.get("/local-api/v1/user/state", { headers })
  ).json();
  const next = structuredClone(before.value);
  change(next);
  const result = await page.request.put("/local-api/v1/user/records", {
    headers,
    data: {
      storeId: before.storeId,
      changes: recordChanges(before.value, next),
    },
  });
  expect(result.ok(), await result.text()).toBe(true);
}
async function nav(page: Page, name: string) {
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name, exact: true })
    .click();
}

test("DN-FLOW-01 快速导航、重复加载和空消息、长草稿边界", async ({ page }) => {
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
  expect(errors).toEqual([]);
});

test("DN-FLOW-02 对话满额拒绝新建、归档分组等高、取消删除和空白名称", async ({
  page,
}) => {
  await seed(page, (data) => {
    data.conversations = Array.from({ length: 34 }, (_, index) => ({
      ...conversationFixture(data),
      title: `桌面长列表 ${index}`,
      status: index < 32 ? "active" : "archived",
      archivedAt: index < 32 ? null : 2,
    }));
  });
  await mockAiSettings(page);
  await mockSameServicePlan(page);
  await page.goto("/");
  await nav(page, "对话");
  await page.getByRole("button", { name: "新建对话", exact: true }).click();
  // 空白页签尚未成为正式对话；首次发送才占名额。
  await page
    .getByRole("textbox", { name: "向阅读助手提问" })
    .fill("满额时首次发送");
  await page.getByRole("button", { name: "提问", exact: true }).click();
  const limit = page.getByRole("alertdialog", { name: "进行中的对话已达上限" });
  await expect(limit).toBeVisible();
  await limit.getByRole("button").first().click();
  const list = page.getByRole("region", { name: "会话列表" });
  await list.getByRole("button", { name: "已归档 2", exact: true }).click();
  const groups = list.locator("section[data-open=true]");
  await expect(groups).toHaveCount(2);
  const heights = await groups.evaluateAll((es) =>
    es.map((e) => e.getBoundingClientRect().height),
  );
  expect(Math.abs(heights[0] - heights[1])).toBeLessThan(3);
  const row = list.getByRole("button", { name: "桌面长列表 0", exact: true });
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "重命名", exact: true }).click();
  await page.getByLabel("对话名称", { exact: true }).fill(" ");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByText("请输入对话名称。", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除", exact: true }).click();
  const confirm = page.getByRole("alertdialog");
  await confirm.getByRole("button", { name: "取消", exact: true }).click();
  await expect(row).toBeVisible();
});

test("DN-FLOW-03 阅读页码边界、快速缩放和无结果查找", async ({
  page,
  desktopApp,
}) => {
  await desktopApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1800, 1000),
  );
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
  // 带页签的阅读器固定使用精简底栏：页码跳转，缩放位于阅读设置。
  for (const value of ["2", "3", "4"]) {
    await number.fill(value);
    await number.press("Enter");
    await expect(number).toHaveValue(value);
  }
  await expect(number).toHaveValue("4");
  await page.getByRole("button", { name: "阅读设置", exact: true }).click();
  for (let i = 0; i < 3; i++) {
    await page.getByRole("button", { name: "放大资料", exact: true }).click();
    await page.getByRole("button", { name: "缩小资料", exact: true }).click();
  }
  await expect(number).toHaveValue("4");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "在资料中查找", exact: true }).click();
  const search = page.getByRole("textbox", { name: "查找文字" });
  await search.fill("桌面测试不存在的内容9f312");
  await search.press("Enter");
  await expect(page.getByText(/没有找到|未找到|无匹配/)).toBeVisible();
});

test("DN-FLOW-04 本机接口拒绝外部来源、缺少标识及跨站写入", async ({
  page,
}) => {
  const before = await (
    await page.request.get("/local-api/v1/user/state", { headers })
  ).json();
  const rejectedHeaders: Record<string, string>[] = [
    { Origin: "https://example.org", "X-SolveMate-Client": "web" },
    { Origin: "http://127.0.0.1:43127" },
    { "X-SolveMate-Client": "web" },
  ];
  for (const extraHTTPHeaders of rejectedHeaders) {
    const response = await page.request.put("/local-api/v1/user/state", {
      headers: extraHTTPHeaders,
      data: { value: before.value, expectedRevision: before.revision },
    });
    expect(response.status()).toBe(403);
  }
  expect(
    (
      await (
        await page.request.get("/local-api/v1/user/state", { headers })
      ).json()
    ).value,
  ).toEqual(before.value);
});

for (const [toneIndex, tone] of ["水晶", "晴空", "谷雨", "灰度"].entries())
  for (const [modeIndex, mode] of ["白天模式", "夜间模式"].entries())
    test(`DN-THEME-${String(toneIndex * 2 + modeIndex + 1).padStart(2, "0")} ${tone} × ${mode} 保存、重开及原图不被滤镜染色`, async ({
      page,
    }, info) => {
      await page.goto("/");
      const open = async () => {
        await page
          .getByRole("button", { name: "系统设置", exact: true })
          .click();
        await page
          .getByRole("button", { name: "显示设置", exact: true })
          .click();
      };
      await open();
      await page.getByRole("button", { name: mode, exact: true }).click();
      await page.getByRole("button", { name: tone, exact: true }).click();
      await expect(
        page.getByRole("button", { name: tone, exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      await page.reload();
      await open();
      await expect(
        page.getByRole("button", { name: tone, exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(
        page.getByRole("button", { name: mode, exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await nav(page, "学科");
      await page.getByRole("button", { name: /^高等数学示例教材/ }).click();
      const image = page.locator('[data-pdf-page="1"] img').first();
      await expect(image).toBeVisible();
      expect(
        await image.evaluate((el) => {
          for (
            let current: Element | null = el;
            current;
            current = current.parentElement
          )
            if (getComputedStyle(current).filter !== "none") return true;
          return false;
        }),
      ).toBe(false);
      await page.screenshot({ path: info.outputPath("theme.png") });
    });
