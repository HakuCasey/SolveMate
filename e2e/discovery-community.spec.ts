import {
  test,
  expect,
  type Page,
  desktop,
  writableInstance,
} from "./desktop-fixture";
import catalogSource from "../data/discovery.json" with { type: "json" };
import { verifyCommunityUpdate } from "./helpers/community-update";
import { startIsolatedWebServer } from "./helpers/study";

test.describe("发现目录浏览、标签筛选、搜索与刷新策略", () => {
  const competitions = catalogSource.entries.filter((entry) =>
    entry.categories.includes("competitions"),
  );

  // 公开目录验收固定本地集合；本地增删改由本文件后续分组覆盖。
  test.beforeEach(async ({ page }) => {
    await page.route("**/local-api/v1/user/discovery", (route) =>
      route.fulfill({ json: { storeId: "catalog-test", entries: [] } }),
    );
  });

  async function discover(page: Page) {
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
    await expect(region.getByRole("article", { name: /Zotero/ })).toHaveCount(
      0,
    );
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
    await community
      .getByRole("textbox", { name: "搜索社区内容" })
      .press("Enter");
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
    await expect(region.locator("article")).toHaveCount(
      competitions.length + 50,
    );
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
    await page.route("**/open", (route) =>
      route.fulfill({ json: { ok: true } }),
    );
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
    const snapshots = () =>
      requests.filter((url) => url.includes("/discovery/"));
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
    const long = region.getByRole("article", {
      name: "长标签验收",
      exact: true,
    });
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
});

test.describe("跨分类收藏、单选筛选与保存失败恢复", () => {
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
          return route.fulfill({
            json: { storeId: "favorites-test", entries },
          });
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
    await communityBar
      .getByRole("button", { name: "收藏", exact: true })
      .click();
    await expect(communityBar.locator('[aria-pressed="true"]')).toHaveText(
      "收藏",
    );
    await expect(region.locator("article")).toHaveCount(2);
    await communityBar
      .getByRole("button", { name: "全部", exact: true })
      .click();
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
    await expect(
      card.getByRole("button", { name: "取消收藏" }),
    ).toHaveAttribute("aria-pressed", "true");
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
    await region
      .getByRole("textbox", { name: "搜索竞赛" })
      .fill("不存在的内容");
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
});

test.describe("本地发现条目增删改、冲突保护与重开保留", () => {
  async function enter(page: Page, category = "课程") {
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "发现", exact: true })
      .click();
    const region = page.getByRole("region", { name: "发现", exact: true });
    await region.getByRole("button", { name: category, exact: true }).click();
    await expect(
      region.getByRole("button", { name: "新建", exact: true }),
    ).toBeEnabled();
    return region;
  }

  test("四类新建表单、失败保留、编辑复制删除和刷新", async ({ page }) => {
    let entries: Record<string, unknown>[] = [];
    let revision = 0;
    let fail = false;
    const payloads: Record<string, unknown>[] = [];
    await page.route("**/local-api/v1/user/discovery{,/*}", async (route) => {
      if (route.request().method() === "GET")
        return route.fulfill({ json: { storeId: "test-directory", entries } });
      if (fail)
        return route.fulfill({
          status: 503,
          json: { code: "write_failed", detail: "测试：保存失败，输入保留。" },
        });
      const body = route.request().postDataJSON();
      const id = route.request().url().split("/").at(-1)!;
      const old = entries.find((e) => e.id === id);
      if ((old?.revision ?? 0) !== body.expectedRevision)
        return route.fulfill({
          status: 409,
          json: { code: "revision_conflict", detail: "内容已变化" },
        });
      const entry = body.value
        ? {
            ...body.value,
            id,
            schemaVersion: 1,
            revision: ++revision,
            createdAt: old?.createdAt ?? Date.now(),
            updatedAt: Date.now(),
          }
        : null;
      entries = entries.filter((e) => e.id !== id);
      if (entry) entries.push(entry);
      payloads.push(body);
      await route.fulfill({ json: { storeId: "test-directory", entry } });
    });
    let region = await enter(page);
    for (const category of ["竞赛", "课程", "skills", "科研"]) {
      await region.getByRole("button", { name: category, exact: true }).click();
      const plus = region.getByRole("button", { name: "新建", exact: true });
      await expect(plus).toHaveAttribute("title", "新建");
      expect((await plus.innerText()).trim()).toBe("");
      await plus.click();
      const form = page.getByRole("dialog", {
        name: `新建${category}`,
        exact: true,
      });
      await form.getByRole("button", { name: "保存", exact: true }).click();
      await expect(form.getByRole("alert")).toHaveText("请填写名称。");
      await form
        .getByRole("textbox", { name: "名称", exact: true })
        .fill(`验收${category}`);
      await form
        .getByRole("textbox", { name: "链接", exact: true })
        .fill("https://example.org/test");
      if (category === "竞赛") {
        await form
          .getByRole("textbox", { name: "组织单位", exact: true })
          .fill("测试组织");
        await form
          .getByLabel("报名截止", { exact: true })
          .fill("2027-02-01T18:00");
      } else {
        await form
          .getByRole("textbox", { name: "简述", exact: true })
          .fill("表单验收内容");
      }
      await form.getByRole("button", { name: "标签", exact: true }).click();
      await form
        .getByRole("textbox", { name: "标签", exact: true })
        .fill("测试，理");
      fail = true;
      await form.getByRole("button", { name: "保存", exact: true }).click();
      await expect(form.getByRole("alert")).toContainText("输入保留");
      await form.getByRole("button", { name: "基本信息", exact: true }).click();
      await expect(
        form.getByRole("textbox", { name: "名称", exact: true }),
      ).toHaveValue(`验收${category}`);
      fail = false;
      await form.getByRole("button", { name: "保存", exact: true }).click();
      await expect(form).toBeHidden();
      const card = region.getByRole("article", {
        name: `验收${category}`,
        exact: true,
      });
      await expect(card).toBeVisible();
      await expect(card).not.toContainText("自建");
      await card.getByRole("button", { name: "更多操作" }).click();
      await page.getByRole("menuitem", { name: "编辑", exact: true }).click();
      const editor = page.getByRole("dialog", {
        name: `编辑${category}`,
        exact: true,
      });
      await expect(
        editor.getByRole("textbox", { name: "名称", exact: true }),
      ).toHaveValue(`验收${category}`);
      await editor
        .getByRole("textbox", { name: "名称", exact: true })
        .fill(`修改${category}`);
      await editor.getByRole("button", { name: "保存", exact: true }).click();
      await expect(editor).toBeHidden();
      const changed = region.getByRole("article", {
        name: `修改${category}`,
        exact: true,
      });
      await changed.getByRole("button", { name: "更多操作" }).click();
      await page.getByRole("menuitem", { name: "复制", exact: true }).click();
      const copy = page.getByRole("dialog", {
        name: `新建${category}`,
        exact: true,
      });
      await expect(
        copy.getByRole("textbox", { name: "名称", exact: true }),
      ).toHaveValue(`修改${category} 副本`);
      await copy.getByRole("button", { name: "保存", exact: true }).click();
      await expect(copy).toBeHidden();
      const copied = region.getByRole("article", {
        name: `修改${category} 副本`,
        exact: true,
      });
      await copied.getByRole("button", { name: "更多操作" }).click();
      await page.getByRole("menuitem", { name: "删除", exact: true }).click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "删除内容", exact: true })
        .click();
      await expect(copied).toBeHidden();
      await expect(changed).toBeVisible();
    }
    expect(
      payloads.find(
        (p) => (p.value as { category?: string })?.category === "competitions",
      )?.value,
    ).toMatchObject({
      registrationDeadline: expect.stringMatching(/Z$/),
      startsAt: null,
      endsAt: null,
    });
    region = await enter(page, "科研");
    await expect(
      region.getByRole("article", { name: "修改科研", exact: true }),
    ).toBeVisible();
    await region.getByRole("button", { name: "刷新发现内容" }).click();
    await expect(
      region.getByRole("article", { name: "修改科研", exact: true }),
    ).toBeVisible();
  });

  test("窄窗口取消确认和过期修改保留表单", async ({ page }) => {
    const entry = {
      id: "8d688c7e-07be-4adb-a093-1e2cb66e50e9",
      schemaVersion: 1,
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      category: "courses",
      title: "冲突验收",
      url: "https://example.org",
      publisher: "",
      description: "",
      tags: [],
      registrationDeadline: null,
      startsAt: null,
      endsAt: null,
    };
    await page.route("**/local-api/v1/user/discovery{,/*}", (route) =>
      route.fulfill(
        route.request().method() === "GET"
          ? { json: { storeId: "test-directory", entries: [entry] } }
          : {
              status: 409,
              json: {
                code: "revision_conflict",
                detail: "这条内容已在另一窗口修改。",
              },
            },
      ),
    );
    await page.setViewportSize({ width: 390, height: 670 });
    const region = await enter(page, "竞赛");
    await region.getByRole("button", { name: "新建", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "新建竞赛" });
    await dialog
      .getByRole("textbox", { name: "名称", exact: true })
      .fill("还没保存");
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "继续编辑" })
      .click();
    await expect(
      dialog.getByRole("textbox", { name: "名称", exact: true }),
    ).toHaveValue("还没保存");
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "放弃修改" })
      .click();
    await expect(dialog).toBeHidden();
    await region.getByRole("button", { name: "课程", exact: true }).click();
    await region
      .getByRole("article", { name: "冲突验收" })
      .getByRole("button", { name: "更多操作" })
      .click();
    await page.getByRole("menuitem", { name: "编辑", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "编辑课程" });
    await editor
      .getByRole("textbox", { name: "名称", exact: true })
      .fill("我的修改");
    await editor.getByRole("button", { name: "保存", exact: true }).click();
    await expect(editor.getByRole("alert")).toContainText("另一窗口");
    await expect(
      editor.getByRole("textbox", { name: "名称", exact: true }),
    ).toHaveValue("我的修改");
  });

  test("隔离实例本地新增并重开，保留验收内容", async ({ page }, testInfo) => {
    const region = await enter(page);
    const title = `发现验收 · 本地课程 ${Date.now()}`;
    await region.getByRole("button", { name: "新建", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "新建课程" });
    await dialog
      .getByRole("textbox", { name: "名称", exact: true })
      .fill(title);
    await dialog
      .getByRole("textbox", { name: "链接", exact: true })
      .fill("https://ocw.mit.edu/courses/18-06-linear-algebra-spring-2010/");
    await dialog
      .getByRole("textbox", { name: "作者", exact: true })
      .fill("Gilbert Strang / MIT");
    await dialog
      .getByRole("textbox", { name: "简述", exact: true })
      .fill("用于验证本地新增、保存和重开；保留供用户检查。");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(
      region.getByRole("article", { name: title, exact: true }),
    ).toBeVisible();
    await enter(page);
    await expect(
      page.getByRole("article", { name: title, exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("discovery-create.png"),
    });
  });
});

test.describe("社区内容内置目录展示", () => {
  test("社区内容展示内置资料与技能", async ({ page }) => {
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "发现", exact: true })
      .click();
    await page
      .getByRole("region", { name: "发现", exact: true })
      .getByRole("button", { name: "社区内容", exact: true })
      .click();
    const content = page.getByRole("region", { name: "社区内容", exact: true });
    await expect(
      content.getByRole("button", { name: "资料", exact: true }),
    ).toBeVisible();
    await expect(
      content.getByRole("button", { name: "技能", exact: true }),
    ).toBeVisible();
    await expect(content.getByText("高等数学示例教材").first()).toBeVisible();
    await expect(content.getByText("C 语言示例教材").first()).toBeVisible();
  });
});

test.describe("社区查询与本机刷新并发状态同步", () => {
  async function protectData(page: Page) {
    // 本用例只读取正式数据，配置写入由各测试的内存接口接管。
    await page.route("**/local-api/**", async (route) => {
      if (route.request().method() === "GET") return route.continue();
      return route.fulfill({
        status: 409,
        json: { detail: "测试禁止真实写入" },
      });
    });
  }

  test("社区目录查询期间刷新本机课程，检查状态仍能结束", async ({ page }) => {
    await protectData(page);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let catalogs = 0;
    let reads = 0;
    await page.route("**/local-api/v1/user/content", async (route) => {
      reads++;
      await route.fulfill({ json: { versions: [], heads: [] } });
    });
    await page.route("**/catalog.json", async (route) => {
      catalogs++;
      await gate;
      await route.fulfill({
        json: { schema_version: 1, courses: [], tools: [] },
      });
    });
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "发现", exact: true })
      .click();
    await page
      .getByRole("region", { name: "发现", exact: true })
      .getByRole("button", { name: "社区内容", exact: true })
      .click();
    await expect.poll(() => catalogs).toBeGreaterThanOrEqual(2);
    const previousReads = reads;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => reads).toBeGreaterThan(previousReads);
    release();
    await expect(
      page
        .getByRole("region", { name: "社区内容" })
        .getByRole("button", { name: "检查更新", exact: true }),
    ).toBeEnabled();
  });
});

test.describe("社区资料离线重开与版本更新校验恢复", () => {
  // 网页版与安装版共用；需要真实窗口的步骤通过 nativeApp 区分。网页版在长期使用的
  // 独立实例上运行，每例创建自己命名唯一的数据，结束后归档本例新建的进行中对话。
  test.skip(!writableInstance, "需要 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据");

  // 打开社区内容，并从页面实际请求的目录地址得到社区服务地址。
  async function contentSource(page: Page): Promise<string> {
    const response = page.waitForResponse((response) =>
      response.url().endsWith("/catalog.json"),
    );
    await page.goto("/");
    await community(page);
    return (await response).url().replace(/\/catalog\.json$/, "");
  }

  async function nav(page: Page, name: string) {
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name, exact: true })
      .click();
  }

  async function community(page: Page) {
    await nav(page, "发现");
    await page
      .getByRole("region", { name: "发现", exact: true })
      .getByRole("button", { name: "社区内容", exact: true })
      .click();
  }

  test("DN-EXTRA-12 社区资料移除、重新下载、断网重开仍可阅读", async ({
    page,
  }) => {
    const source = await contentSource(page);
    const content = page.getByRole("region", { name: "社区内容", exact: true });
    const card = content.getByRole("article", {
      name: "C 语言示例教材",
      exact: true,
    });
    await expect(
      card.getByRole("button", { name: "打开资料", exact: true }),
    ).toBeVisible();
    await card.click({ button: "right" });
    await page.getByRole("menuitem", { name: "删除", exact: true }).click();
    const dialog = page.getByRole("alertdialog", {
      name: "删除资料",
      exact: true,
    });
    await dialog.getByRole("button", { name: "移除资料", exact: true }).click();
    await expect(
      card.getByRole("button", { name: "下载资料", exact: true }),
    ).toBeVisible();
    await card.getByRole("button", { name: "下载资料", exact: true }).click();
    await expect(
      card.getByRole("button", { name: "打开资料", exact: true }),
    ).toBeVisible({ timeout: 30_000 });
    // 仅断开远端社区，本机服务与已保存PDF照常访问。
    await page.route(`${source}/**`, (route) => route.abort());
    await page.reload();
    await community(page);
    await card.getByRole("button", { name: "打开资料", exact: true }).click();
    await expect(page.getByLabel("资料页码")).toHaveValue("1");
    await expect(page.locator('[data-pdf-page="1"] img').first()).toBeVisible();
  });

  test("DN-EXTRA-23 社区更新校验失败、断网与重试，旧版本保持可读且无需刷新即可打开新版本", async ({
    page,
    baseURL,
  }) => {
    if (!desktop && (!baseURL || new URL(baseURL).port === "4173"))
      throw new Error("不能使用日常验收实例运行更新测试");
    await verifyCommunityUpdate(page);
  });
});

test.describe("社区提示与地址恢复", () => {
  test.skip(desktop, "在独立网页实例验证共用界面，不启动桌面窗口");
  test("社区反馈按预置地址分支，恢复地址失败保留原值，重试后恢复正常内容", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const publicContentService =
      "https://hakucasey.github.io/SolveMate/community";
    const server = await startIsolatedWebServer("http://127.0.0.1:4173");
    let unavailable = false;
    let refuseSave = false;
    const requests: string[] = [];
    await page.route("**/catalog.json", async (route) => {
      requests.push(route.request().url());
      if (unavailable) return route.abort("failed");
      return route.fulfill({
        json: { schema_version: 1, courses: [], tools: [] },
      });
    });
    await page.route("**/local-api/v1/user/records", async (route) => {
      if (refuseSave && route.request().method() === "PUT") {
        return route.fulfill({
          status: 503,
          json: { detail: "地址保存失败，请重试。" },
        });
      }
      await route.continue();
    });
    try {
      await page.goto(server.origin);
      await page
        .getByRole("navigation", { name: "功能菜单" })
        .getByRole("button", { name: "发现", exact: true })
        .click();
      const community = page.getByRole("region", {
        name: "社区内容",
        exact: true,
      });
      const search = community.getByRole("textbox", { name: "搜索社区内容" });
      await search.fill("不存在的内容xyz");
      await community
        .getByRole("button", { name: "搜索", exact: true })
        .click();
      const empty = community.getByText("没有找到相关内容", { exact: true });
      await expect(empty).toBeVisible();
      await expect(community.getByRole("alert")).toHaveCount(0);
      await expect(community.getByText(/当前内容服务/)).toHaveCount(0);
      expect(
        await empty.evaluate((node) => {
          const probe = document.createElement("span");
          probe.style.color = "var(--sm-soft)";
          node.append(probe);
          const sameColor =
            getComputedStyle(node).color === getComputedStyle(probe).color;
          probe.remove();
          return sameColor;
        }),
      ).toBe(true);

      await community
        .getByRole("button", { name: "社区设置", exact: true })
        .click();
      const settings = page.getByRole("dialog", {
        name: "社区内容",
        exact: true,
      });
      const custom = "https://unavailable.example/community";
      await settings.getByRole("textbox", { name: "服务地址" }).fill(custom);
      await settings.getByRole("button", { name: "保存", exact: true }).click();
      await settings
        .getByRole("button", { name: "关闭社区内容", exact: true })
        .click();
      await expect(community.getByRole("alert")).toHaveCount(0);
      unavailable = true;
      await page
        .getByRole("button", { name: "刷新发现内容", exact: true })
        .click();
      const feedback = community.getByRole("alert");
      await expect(feedback).toHaveCount(1);
      await expect(feedback).toContainText(custom);
      await expect(feedback).toContainText("右上角「社区设置」");
      await expect(feedback).toContainText(publicContentService);
      await expect(empty).toHaveCount(0);

      refuseSave = true;
      await feedback.getByRole("button", { name: "使用此地址并重试" }).click();
      await expect(feedback).toContainText("地址保存失败");
      await expect(feedback).toContainText(custom);
      refuseSave = false;
      await feedback.getByRole("button", { name: "使用此地址并重试" }).click();
      await expect(feedback).toContainText(
        `当前网络无法访问 ${publicContentService}`,
      );
      await expect(
        feedback.getByRole("button", { name: "使用此地址并重试" }),
      ).toHaveCount(0);
      expect(requests.some((url) => url.startsWith(publicContentService))).toBe(
        true,
      );
      const state = await page.request.get(
        `${server.origin}/local-api/v1/user/state`,
        {
          headers: { "X-SolveMate-Client": "web", Origin: server.origin },
        },
      );
      expect(state.ok()).toBe(true);
      expect((await state.json()).value.settings.contentServiceUrl).toBe(
        publicContentService,
      );
      unavailable = false;
      await feedback.getByRole("button", { name: "重试", exact: true }).click();
      await expect(community.getByRole("alert")).toHaveCount(0);
      await expect(empty).toBeVisible();
    } finally {
      await server.stop();
    }
  });
});
