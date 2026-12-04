import { test, expect } from "./desktop-fixture";
import catalogSource from "../data/discovery.json" with { type: "json" };

const competitions = catalogSource.entries.filter((entry) =>
  entry.categories.includes("competitions"),
);

// 公开目录验收固定本地集合；本地增删改由 discovery-local.spec.ts 覆盖。
test.beforeEach(async ({ page }) => {
  await page.route("**/local-api/v1/user/discovery", (route) =>
    route.fulfill({ json: { storeId: "catalog-test", entries: [] } }),
  );
});

async function discover(page: import("@playwright/test").Page) {
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name: "发现", exact: true })
    .click();
  const region = page.getByRole("region", { name: "发现", exact: true });
  await expect(
    region.getByRole("button", { name: "竞赛", exact: true }),
  ).toBeVisible();
  return region;
}

test("发现分类、常驻搜索、外链与订阅入口", async ({ page }) => {
  const opened: string[] = [];
  await page.route("**/open", async (route) => {
    opened.push(route.request().postDataJSON().target);
    await route.fulfill({ json: { ok: true } });
  });
  const region = await discover(page);
  await expect(
    region.getByRole("textbox", { name: "搜索社区内容" }),
  ).toBeVisible();
  await region.getByRole("button", { name: "软件官网", exact: true }).click();
  await expect
    .poll(() => opened)
    .toContain("https://hakucasey.github.io/SolveMate/");
  await expect(page.getByRole("region", { name: "聊天栏" })).toBeHidden();
  await region.getByRole("button", { name: "竞赛", exact: true }).click();
  await expect(region.locator("article")).toHaveCount(competitions.length);
  await region.getByRole("textbox", { name: "搜索竞赛" }).fill("恩智浦");
  await region.getByRole("textbox", { name: "搜索竞赛" }).press("Enter");
  await expect(region.locator("article")).toHaveCount(1);
  await region.getByRole("link", { name: "访问官网" }).click();
  await expect.poll(() => opened).toContain("https://www.smartcar.zone/");
  await region.getByRole("button", { name: "课程", exact: true }).click();
  await region.getByRole("textbox", { name: "搜索课程" }).fill("吴恩达");
  await region.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(region.locator("article")).toHaveCount(2);
  await region.getByRole("button", { name: "科研", exact: true }).click();
  await region.getByRole("button", { name: "专利", exact: true }).click();
  await expect(region.locator("article")).toHaveCount(2);
  await region.getByRole("button", { name: "订阅内容", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "订阅内容" })).toContainText(
    "暂未开放",
  );
  await page.getByRole("button", { name: "好的", exact: true }).click();
});

test("统一磁贴截断长文本、固定操作位置并支持跨学科筛选", async ({ page }) => {
  const region = await discover(page);
  await region.getByRole("button", { name: "竞赛", exact: true }).click();
  await region.getByRole("button", { name: "工学", exact: true }).click();
  await expect(region.locator("article")).toHaveCount(
    competitions.filter((entry) => entry.tags.includes("工学")).length,
  );
  const modeling = region.getByRole("article", {
    name: "全国大学生数学建模竞赛",
    exact: true,
  });
  for (const tag of ["理学", "工学", "经济学", "管理学"]) {
    await expect(modeling.locator('[aria-label="标签"]')).toContainText(tag);
    await region.getByRole("button", { name: tag, exact: true }).click();
    await expect(modeling).toBeVisible();
  }
  for (const category of ["竞赛", "课程", "skills", "科研"]) {
    await region.getByRole("button", { name: category, exact: true }).click();
    await region.getByRole("button", { name: "全部", exact: true }).click();
    for (const card of await region.locator("article").all()) {
      const title = card.getByRole("heading");
      expect(await title.getAttribute("title")).toBe(await title.innerText());
      await expect(title).toHaveCSS("white-space", "nowrap");
      await expect(title).toHaveCSS("text-overflow", "ellipsis");
      await expect(title).toHaveCSS("font-weight", "600");
      await expect(card.locator("header svg")).toHaveCount(2);
      const action = await card.getByRole("link").boundingBox();
      const box = await card.boundingBox();
      expect(action!.x + action!.width).toBeCloseTo(
        box!.x + box!.width - 17,
        0,
      );
      expect(action!.y).toBeCloseTo(box!.y + 17, 0);
      for (const text of await card.locator("p, dd").all()) {
        await expect(text).toHaveCSS("white-space", "nowrap");
        expect(await text.getAttribute("title")).toBeTruthy();
      }
    }
  }
  await expect(region.getByText("信息来源", { exact: true })).toHaveCount(0);
  await expect(region.getByRole("article", { name: /Zotero/ })).toHaveCount(0);
  await expect(
    region
      .getByRole("article", { name: "arXiv", exact: true })
      .locator("header p"),
  ).toHaveCount(0);
});

test("社区内容统一按标签筛选，打开和右键管理仍可用", async ({ page }) => {
  const region = await discover(page);
  const community = region.getByRole("region", {
    name: "社区内容",
    exact: true,
  });
  await expect(community.locator("article").first()).toBeVisible();
  await community.getByRole("button", { name: "资料", exact: true }).click();
  for (const card of await community.locator("article").all()) {
    await expect(card.locator('[aria-label="标签"]')).toContainText("资料");
    await expect(card.locator("header p")).toHaveCount(0);
  }
  await community.getByRole("button", { name: "技能", exact: true }).click();
  await expect(community.locator("article").first()).toBeVisible();
  for (const card of await community.locator("article").all()) {
    await expect(card.locator('[aria-label="标签"]')).toHaveText("技能");
  }
  const installed = community
    .locator("article")
    .filter({
      has: page.getByRole("button", { name: "查看技能", exact: true }),
    })
    .first();
  await installed.click({ button: "right" });
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await installed
    .getByRole("button", { name: "查看技能", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
});

test("失败保留缓存，刷新恢复，社区搜索不改变下载状态", async ({ page }) => {
  const region = await discover(page);
  await region.getByRole("button", { name: "skills", exact: true }).click();
  const skillCount = catalogSource.entries.filter((entry) =>
    entry.categories.includes("ai-tools"),
  ).length;
  await expect(region.locator("article")).toHaveCount(skillCount);
  await page.route("**/api/v1/catalog.json", (route) =>
    route.fulfill({ status: 503, body: "unavailable" }),
  );
  await region.getByRole("button", { name: "刷新发现内容" }).click();
  await expect(region.getByRole("alert")).toContainText("上次获取");
  await expect(region.locator("article")).toHaveCount(skillCount);
  await page.reload();
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name: "发现", exact: true })
    .click();
  await region.getByRole("button", { name: "skills", exact: true }).click();
  await expect(region.locator("article")).toHaveCount(skillCount);
  await page.unroute("**/api/v1/catalog.json");
  await expect(region.getByRole("button", { name: "重试" })).toBeEnabled();
  await region.getByRole("button", { name: "重试" }).click();
  await expect(region.getByRole("alert")).toHaveCount(0);
  await region.getByRole("button", { name: "社区内容", exact: true }).click();
  const community = region.getByRole("region", {
    name: "社区内容",
    exact: true,
  });
  const initial = await community.locator("article").count();
  expect(initial).toBeGreaterThan(0);
  await community
    .getByRole("textbox", { name: "搜索社区内容" })
    .fill("不存在的发现内容xyz");
  await community.getByRole("textbox", { name: "搜索社区内容" }).press("Enter");
  await expect(community.locator("article")).toHaveCount(0);
  await community.getByRole("textbox", { name: "搜索社区内容" }).fill("");
  await community.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(community.locator("article")).toHaveCount(initial);
});

test("输入不筛选，回车或放大镜才搜索，输入法确认不提交", async ({ page }) => {
  const region = await discover(page);
  for (const [category, keyword] of [
    ["社区内容", "高等数学"],
    ["竞赛", "RoboMaster"],
    ["课程", "吴恩达"],
    ["skills", "pptx"],
    ["科研", "arXiv"],
  ]) {
    await region.getByRole("button", { name: category, exact: true }).click();
    await expect(region.locator("article").first()).toBeVisible();
    const total = await region.locator("article").count();
    const input = region.getByRole("textbox", { name: `搜索${category}` });
    await expect(input).toHaveValue("");
    expect(await input.getAttribute("placeholder")).toBeNull();
    await input.fill(keyword);
    await expect(region.locator("article")).toHaveCount(total);
    const prevented = await input.evaluate(
      (element) =>
        !element.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            isComposing: true,
            bubbles: true,
            cancelable: true,
          }),
        ),
    );
    expect(prevented).toBe(true);
    await expect(region.locator("article")).toHaveCount(total);
    await input.press("Enter");
    const matched = await region.locator("article").count();
    expect(matched).toBeGreaterThan(0);
    expect(matched).toBeLessThan(total);
    await input.fill("不存在的内容xyz");
    await expect(region.locator("article")).toHaveCount(matched);
    await region.getByRole("button", { name: "搜索", exact: true }).click();
    await expect(region.locator("article")).toHaveCount(0);
    await input.fill("");
    await expect(region.locator("article")).toHaveCount(0);
    await input.press("Enter");
    await expect(region.locator("article")).toHaveCount(total);
    await input.fill("未提交的输入");
  }
});

test("窄窗口、独立滚动与返回原对话", async ({ page }) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "功能菜单" });
  await nav.getByRole("button", { name: "对话", exact: true }).click();
  const chat = page.getByRole("region", { name: "聊天栏" });
  const original = await chat.locator("textarea").inputValue();
  const tabs = await chat.getByRole("tab").allTextContents();
  await nav.getByRole("button", { name: "发现", exact: true }).click();
  const region = page.getByRole("region", { name: "发现", exact: true });
  await region.getByRole("button", { name: "科研", exact: true }).click();
  for (const width of [1100, 740, 390]) {
    await page.setViewportSize({ width, height: 680 });
    await expect(
      region.getByRole("textbox", { name: "搜索科研" }),
    ).toBeVisible();
    const searchBox = await region
      .getByRole("textbox", { name: "搜索科研" })
      .boundingBox();
    const filters = await region
      .locator('[aria-label="内容筛选"]')
      .boundingBox();
    expect(searchBox!.y + searchBox!.height).toBeLessThanOrEqual(filters!.y);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await region.locator("article").last().scrollIntoViewIfNeeded();
    await expect(
      region.getByRole("textbox", { name: "搜索科研" }),
    ).toBeVisible();
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await nav.getByRole("button", { name: "对话", exact: true }).click();
  await expect(chat.locator("textarea")).toHaveValue(original);
  expect(await chat.getByRole("tab").allTextContents()).toEqual(tabs);
});

test("远端新增内容无需重建，长列表滚动与打开失败可恢复", async ({ page }) => {
  // 从当前隔离实例实际请求的地址读取目录，不依赖日常服务的 8000 端口。
  const response = page.waitForResponse((response) =>
    response.url().endsWith("/api/v1/catalog.json"),
  );
  await discover(page);
  const catalogResponse = await response;
  const catalog = await catalogResponse.json();
  const original = await (
    await page.request.get(
      new URL(
        `discovery/${catalog.discovery.version}.json`,
        catalogResponse.url(),
      ).href,
    )
  ).json();
  const { createHash } = await import("node:crypto");
  let snapshot = structuredClone(original);
  snapshot.entries.push(
    ...Array.from({ length: 50 }, (_, index) => ({
      ...original.entries[0],
      id: `test-resource-${index}`,
      title: `长列表验证 ${index}`,
    })),
  );
  const version = () =>
    createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
  await page.route("**/api/v1/catalog.json", (route) =>
    route.fulfill({
      json: {
        ...catalog,
        discovery: { version: version(), versions: [version()] },
      },
    }),
  );
  await page.route("**/discovery/*.json", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(snapshot),
    }),
  );
  const region = await discover(page);
  await region.getByRole("button", { name: "竞赛", exact: true }).click();
  await expect(region.locator("article")).toHaveCount(competitions.length + 50);
  const header = region.getByRole("textbox", { name: "搜索竞赛" });
  const before = await header.boundingBox();
  await region.locator("article").last().scrollIntoViewIfNeeded();
  await expect(header).toBeVisible();
  expect((await header.boundingBox())?.y).toBe(before?.y);
  snapshot = original;
  await region.getByRole("button", { name: "刷新发现内容" }).click();
  await expect(region.locator("article")).toHaveCount(competitions.length);
  await page.route("**/open", (route) =>
    route.fulfill({ status: 503, json: { detail: "文件打开服务暂不可用" } }),
  );
  await region.getByRole("link", { name: "访问官网" }).first().click();
  await expect(region.getByRole("alert")).toBeVisible();
  await page.unroute("**/open");
  await page.route("**/open", (route) => route.fulfill({ json: { ok: true } }));
  await region.getByRole("link", { name: "访问官网" }).first().click();
  await expect(region.getByRole("alert")).toHaveCount(0);
});

test("只在进入和手动刷新时检查，相同版本不下载快照", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (/\/api\/v1\/(catalog\.json|discovery\/)/.test(request.url()))
      requests.push(request.url());
  });
  const region = await discover(page);
  const refresh = region.getByRole("button", {
    name: "刷新发现内容",
    exact: true,
  });
  await expect(refresh).toBeEnabled();
  expect(await refresh.innerText()).toBe("");
  expect(
    await region
      .getByRole("button", { name: "订阅内容", exact: true })
      .innerText(),
  ).toBe("");
  expect(await refresh.locator("..").getByRole("button").count()).toBe(2);
  const snapshots = () => requests.filter((url) => url.includes("/discovery/"));
  expect(snapshots()).toHaveLength(1);
  const initial = requests.length;
  await page.clock.install();
  await page.clock.fastForward(31 * 60 * 1000);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(refresh).toBeEnabled();
  expect(requests).toHaveLength(initial);
  await refresh.click();
  await expect.poll(() => requests.length).toBeGreaterThan(initial);
  await expect(refresh).toBeEnabled();
  expect(snapshots()).toHaveLength(1);
  const afterManual = requests.length;
  const nav = page.getByRole("navigation", { name: "功能菜单" });
  await nav.getByRole("button", { name: "机器人", exact: true }).click();
  await nav.getByRole("button", { name: "发现", exact: true }).click();
  await expect.poll(() => requests.length).toBeGreaterThan(afterManual);
  await expect(refresh).toBeEnabled();
  expect(snapshots()).toHaveLength(1);
});

test("标签最多四个且长标签不撑大磁贴，隐藏标签仍可筛选", async ({ page }) => {
  const tags = [
    "这是一个很长的标签需要显示省略号并且在不同窗口宽度下都不能撑大磁贴的高度和宽度",
    "工学",
    "经济学",
    "管理学",
    "隐藏标签",
    "其他标签",
  ];
  await page.route("**/local-api/v1/user/discovery", (route) =>
    route.fulfill({
      json: {
        storeId: "tag-layout-test",
        entries: [
          { id: "short-tags", title: "短标签验收", tags: ["理学"] },
          { id: "long-tags", title: "长标签验收", tags },
        ].map((entry) => ({
          ...entry,
          schemaVersion: 1,
          revision: 1,
          category: "courses",
          publisher: "作者",
          description: "简介",
          url: "https://example.org",
          registrationDeadline: null,
          startsAt: null,
          endsAt: null,
          createdAt: 1,
          updatedAt: 1,
        })),
      },
    }),
  );
  const region = await discover(page);
  await region.getByRole("button", { name: "课程", exact: true }).click();
  const short = region.getByRole("article", {
    name: "短标签验收",
    exact: true,
  });
  const long = region.getByRole("article", { name: "长标签验收", exact: true });
  const row = long.locator('[aria-label="标签"]');
  await expect(row.locator("span")).toHaveCount(4);
  await expect(row).toHaveAttribute("title", tags.join("、"));
  for (const width of [1440, 900, 740]) {
    await page.setViewportSize({ width, height: 1000 });
    const a = await short.boundingBox(),
      b = await long.boundingBox();
    expect(b!.height).toBeCloseTo(a!.height, 1);
    expect(b!.width).toBeCloseTo(a!.width, 1);
    const spans = await row.locator("span").evaluateAll((elements) =>
      elements.map((e) => ({
        top: e.getBoundingClientRect().top,
        height: e.getBoundingClientRect().height,
      })),
    );
    expect(new Set(spans.map((e) => e.top)).size).toBe(1);
    expect(spans.every((e) => e.height === 26)).toBe(true);
    await expect(row.locator("span").first()).toHaveCSS(
      "text-overflow",
      "ellipsis",
    );
    expect(
      await row
        .locator("span")
        .first()
        .evaluate((e) => e.scrollWidth > e.clientWidth),
    ).toBe(true);
  }
  await region.getByRole("button", { name: "展开标签", exact: true }).click();
  await region.getByRole("button", { name: "隐藏标签", exact: true }).click();
  await expect(region.locator("article")).toHaveCount(1);
  await expect(long).toBeVisible();
});

test("标签栏默认单行，展开收起与窗口缩放不丢筛选状态", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  const region = await discover(page);
  await region.getByRole("button", { name: "竞赛", exact: true }).click();
  const bar = region.locator('[aria-label="内容筛选"]');
  const expand = bar.getByRole("button", { name: "展开标签", exact: true });
  await expect(expand).toBeVisible();
  const collapsedHeight = (await bar.boundingBox())!.height;
  const categoryHeader = region.locator("aside > header");
  const contentHeader = region
    .getByRole("textbox", { name: "搜索竞赛" })
    .locator("xpath=ancestor::header");
  const leftHeaderBounds = (await categoryHeader.boundingBox())!;
  const rightHeaderBounds = (await contentHeader.boundingBox())!;
  expect(leftHeaderBounds.y + leftHeaderBounds.height).toBe(
    rightHeaderBounds.y + rightHeaderBounds.height,
  );
  await expect(
    bar.getByRole("button", { name: "历史学", exact: true }),
  ).toHaveCount(0);
  await expand.click();
  await expect(
    bar.getByRole("button", { name: "历史学", exact: true }),
  ).toBeVisible();
  expect((await bar.boundingBox())!.height).toBeGreaterThan(collapsedHeight);
  const tagButton = bar.getByRole("button", { name: "历史学", exact: true });
  const originalOrder = await bar
    .locator("button[aria-pressed]")
    .allTextContents();
  const originalBounds = await tagButton.boundingBox();
  await tagButton.click();
  await expect(tagButton).toHaveAttribute("aria-pressed", "true");
  expect(await bar.locator("button[aria-pressed]").allTextContents()).toEqual(
    originalOrder,
  );
  expect(await tagButton.boundingBox()).toEqual(originalBounds);
  await bar.getByRole("button", { name: "收起标签", exact: true }).click();
  await expect(tagButton).toHaveCount(0);
  expect((await bar.boundingBox())!.height).toBe(collapsedHeight);
  for (const width of [740, 1440, 900]) {
    await page.setViewportSize({ width, height: 900 });
    expect((await bar.boundingBox())!.height).toBe(collapsedHeight);
  }
  await bar.getByRole("button", { name: "展开标签", exact: true }).click();
  await expect(tagButton).toHaveAttribute("aria-pressed", "true");
  expect(await bar.locator("button[aria-pressed]").allTextContents()).toEqual(
    originalOrder,
  );
  await region.getByRole("button", { name: "课程", exact: true }).click();
  expect((await bar.boundingBox())!.height).toBe(collapsedHeight);
  await region.getByRole("button", { name: "社区内容", exact: true }).click();
  const community = region.locator('[aria-label="社区标签筛选"]');
  expect((await community.boundingBox())!.height).toBe(collapsedHeight);
});
