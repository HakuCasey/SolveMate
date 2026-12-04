import { test, expect, type Page } from "./desktop-fixture";

type Favorite = { source: string; kind: string; resourceId: string };
const key = (value: Favorite) =>
  JSON.stringify([value.source, value.kind, value.resourceId]);
async function enter(page: Page) {
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name: "发现", exact: true })
    .click();
  return page.getByRole("region", { name: "发现", exact: true });
}

test("收藏跨分类持久显示，单选筛选，失败恢复且不丢其他收藏", async ({
  page,
}) => {
  let entries: Favorite[] = [];
  let fail = false;
  const writes: Favorite[] = [];
  await page.route(
    "**/local-api/v1/user/discovery-favorites",
    async (route) => {
      if (route.request().method() === "GET")
        return route.fulfill({ json: { storeId: "favorites-test", entries } });
      if (fail)
        return route.fulfill({
          status: 503,
          json: { detail: "测试：收藏保存失败" },
        });
      const body = route.request().postDataJSON();
      const entry = {
        source: body.source,
        kind: body.kind,
        resourceId: body.resourceId,
      };
      writes.push(entry);
      entries = entries.filter((e) => key(e) !== key(entry));
      if (body.saved) entries.push(entry);
      await route.fulfill({
        json: { storeId: "favorites-test", entry, saved: body.saved },
      });
    },
  );
  await page.route("**/local-api/v1/user/discovery", (route) =>
    route.fulfill({
      json: {
        storeId: "favorites-test",
        entries: [
          {
            schemaVersion: 1,
            id: "local-course",
            revision: 1,
            category: "courses",
            title: "本地课程验收",
            url: "https://example.org",
            publisher: "",
            description: "收藏验收",
            tags: ["数学"],
            registrationDeadline: null,
            startsAt: null,
            endsAt: null,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    }),
  );
  let region = await enter(page);
  await expect(
    region.locator('[aria-label="社区标签筛选"] > button').first(),
  ).toHaveText("收藏");
  // 社区资料、技能使用相同按钮，身份不会与发现目录混淆。
  for (const tag of ["资料", "技能"]) {
    await region.getByRole("button", { name: tag, exact: true }).click();
    const card = region.locator("article").first();
    await card.getByRole("button", { name: "收藏", exact: true }).click();
    await expect(
      card.getByRole("button", { name: "取消收藏" }),
    ).toHaveAttribute("aria-pressed", "true");
  }
  expect(writes.map((e) => e.kind)).toEqual(["material", "skill"]);
  const communityBar = region.locator('[aria-label="社区标签筛选"]');
  await communityBar.getByRole("button", { name: "收藏", exact: true }).click();
  await expect(communityBar.locator('[aria-pressed="true"]')).toHaveText(
    "收藏",
  );
  await expect(region.locator("article")).toHaveCount(2);
  await communityBar.getByRole("button", { name: "全部", exact: true }).click();
  await expect(communityBar.locator('[aria-pressed="true"]')).toHaveText(
    "全部",
  );
  expect(await region.locator("article").count()).toBeGreaterThan(2);
  await region.getByRole("button", { name: "课程", exact: true }).click();
  const local = region.getByRole("article", {
    name: "本地课程验收",
    exact: true,
  });
  await local.getByRole("button", { name: "收藏", exact: true }).click();
  await expect(local.getByRole("button", { name: "取消收藏" })).toBeVisible();
  expect(entries.find((e) => e.kind === "local")?.source).toBe("");
  await region.getByRole("button", { name: "竞赛", exact: true }).click();
  const card = region.getByRole("article", {
    name: "全国大学生数学建模竞赛",
    exact: true,
  });
  await card.getByRole("button", { name: "收藏", exact: true }).click();
  await expect(card.getByRole("button", { name: "取消收藏" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const filter = region
    .locator('[aria-label="内容筛选"]')
    .getByRole("button", { name: "收藏", exact: true });
  await expect(
    region.locator('[aria-label="内容筛选"] > button').first(),
  ).toHaveText("收藏");
  await filter.click();
  await expect(filter).toHaveAttribute("aria-pressed", "true");
  expect(
    await filter.locator("svg").evaluate((e) => getComputedStyle(e).fill),
  ).not.toBe("none");
  const filterBar = region.locator('[aria-label="内容筛选"]');
  await expect(filterBar.locator('[aria-pressed="true"]')).toHaveText("收藏");
  await expect(region.locator("article")).toHaveCount(1);
  // 再点收藏不取消；选择标签和全部才切换条件。
  await filter.click();
  await expect(filterBar.locator('[aria-pressed="true"]')).toHaveText("收藏");
  await filterBar.getByRole("button", { name: "全部", exact: true }).click();
  await expect(filterBar.locator('[aria-pressed="true"]')).toHaveText("全部");
  expect(await region.locator("article").count()).toBeGreaterThan(1);
  await filter.click();
  await region.getByRole("button", { name: "工学", exact: true }).click();
  await expect(filterBar.locator('[aria-pressed="true"]')).toHaveText("工学");
  expect(await region.locator("article").count()).toBeGreaterThan(1);
  await region.getByRole("textbox", { name: "搜索竞赛" }).fill("不存在的内容");
  await region.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(region.locator("article")).toHaveCount(0);
  region = await enter(page);
  await region.getByRole("button", { name: "竞赛", exact: true }).click();
  const saved = region
    .getByRole("article", { name: "全国大学生数学建模竞赛", exact: true })
    .getByRole("button", { name: "取消收藏" });
  await expect(saved).toHaveAttribute("aria-pressed", "true");
  fail = true;
  await saved.click();
  await expect(region.getByRole("alert")).toContainText("收藏保存失败");
  await expect(saved).toBeEnabled();
  expect(entries).toHaveLength(4);
  fail = false;
  await saved.click();
  await expect(
    region
      .getByRole("article", { name: "全国大学生数学建模竞赛", exact: true })
      .getByRole("button", { name: "收藏", exact: true }),
  ).toHaveAttribute("aria-pressed", "false");
  expect(entries).toHaveLength(3);
});
