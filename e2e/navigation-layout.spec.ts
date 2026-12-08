import {
  test,
  expect,
  resizeWindow,
  writableInstance,
  type Page,
  desktop,
} from "./desktop-fixture";

test.describe("页面导航与布局结构", () => {
  test("各主页面均可打开并导航", async ({ page }) => {
    test.setTimeout(60_000);
    await page.goto("/");
    await page.waitForTimeout(3000);
    for (const label of ["学科", "对话", "笔记", "教研室", "机器人", "发现"]) {
      const button = page
        .getByRole("navigation", { name: "功能菜单" })
        .getByRole("button", { name: label, exact: true });
      await button.click();
      await expect(button).toHaveAttribute("aria-pressed", "true");
      await page.waitForTimeout(400);
    }
  });

  test("再次点击当前入口回列表，右侧对话保留", async ({ page }) => {
    await page.goto("/");
    const navigation = page.getByRole("navigation", { name: "功能菜单" });
    const entry = (name: string) =>
      navigation.getByRole("button", { name, exact: true });
    const chat = page.getByRole("region", { name: "聊天栏" });
    const composer = chat.locator("textarea");
    const currentChat = chat.getByRole("tab", { selected: true });
    const materials = page.getByRole("region", { name: "资料选择" });
    const book = "高等数学示例教材";
    const pageNumber = page.getByLabel("资料页码");

    for (const name of ["学科", "教研室"]) {
      await entry(name).click();
      await entry(name).click();
      // 其他用例可能打开同名资料的旧版本；本场景只验证本次打开的页签。
      const opened = page.getByRole("group", {
        name: "已打开的资料",
        exact: true,
      });
      const closeTabs = opened.getByRole("button", { name: /^关闭资料：/ });
      while (await closeTabs.count()) await closeTabs.first().click();
      await expect(opened.getByRole("button")).toHaveCount(0);
      await materials
        .getByRole("navigation", { name: "学科", exact: true })
        .getByRole("button", { name: "高等数学", exact: true })
        .click();
      await materials
        .getByRole("region", { name: "学习资料列表" })
        .getByRole("button", { name: new RegExp(book) })
        .click();
      await expect(
        opened.getByRole("button", { name: book, exact: true }),
      ).toHaveCount(1);
      await pageNumber.fill("3");
      await pageNumber.press("Enter");
      await chat.getByRole("button", { name: "在聊天栏新建对话" }).click();
      const draft = `${name}的对话草稿`;
      await composer.fill(draft);
      await expect(currentChat).toBeVisible();
      const originalChat = await chat.elementHandle();

      await entry(name).click();
      await expect(materials).toBeVisible();
      await expect(pageNumber).toHaveCount(0);
      await expect(composer).toHaveValue(draft);
      await expect(currentChat).toBeVisible();
      expect(
        await chat.evaluate(
          (current, before) => current === before,
          originalChat,
        ),
      ).toBe(true);
      await originalChat.dispose();

      // 已在首页时再次点击，列表与原来的资料页签都保留。
      await entry(name).click();
      await expect(materials).toBeVisible();
      await page
        .getByRole("group", { name: "已打开的资料", exact: true })
        .getByRole("button", { name: book, exact: true })
        .click();
      await expect(pageNumber).toHaveValue("3");
      await expect(composer).toHaveValue(draft);
    }

    await entry("笔记").click();
    const notes = page.getByRole("region", { name: "笔记选择" });
    const title = `侧栏首页验收笔记 ${Date.now()}`;
    await notes.getByRole("button", { name: "未分类", exact: true }).click();
    await notes.getByRole("button", { name: "新建笔记", exact: true }).click();
    await page
      .getByRole("dialog", { name: "新建笔记" })
      .getByRole("button", { name: "开始编辑", exact: true })
      .click();
    const reader = page.getByRole("region", { name: "笔记阅读区" });
    await reader.getByRole("textbox", { name: "笔记标题" }).fill(title);
    await reader
      .locator('[contenteditable="true"][aria-label="笔记正文"]')
      .fill("用于验证从编辑页回到笔记列表。");
    await reader.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      reader.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    await composer.fill("保留的笔记对话草稿");
    await reader.getByRole("button", { name: "编辑笔记", exact: true }).click();
    await reader.getByRole("textbox", { name: "笔记标题" }).fill("暂存的修改");
    await entry("笔记").click();
    const unsaved = page.getByRole("alertdialog", {
      name: "笔记有未保存的修改",
    });
    await unsaved.getByRole("button", { name: "继续编辑" }).click();
    await expect(reader.getByRole("textbox", { name: "笔记标题" })).toHaveValue(
      "暂存的修改",
    );
    await entry("笔记").click();
    await unsaved.getByRole("button", { name: "放弃并离开" }).click();
    await expect(notes).toBeVisible();
    await expect(composer).toHaveValue("保留的笔记对话草稿");
    await expect(
      page
        .getByRole("group", { name: "已打开的笔记", exact: true })
        .getByRole("button", { name: title, exact: true }),
    ).toBeVisible();

    await entry("对话").click();
    await expect(page.getByRole("region", { name: "会话列表" })).toBeVisible();
    await composer.fill("会话列表保持当前草稿");
    await entry("对话").click();
    await expect(page.getByRole("region", { name: "会话列表" })).toBeVisible();
    await expect(composer).toHaveValue("会话列表保持当前草稿");
  });

  test("系统设置菜单可打开帮助与反馈", async ({ page }) => {
    test.setTimeout(60_000);
    await page.goto("/");
    await page.waitForTimeout(3000);
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    const menu = page.getByRole("dialog", { name: "系统设置选项" });
    await expect(menu.locator("button, a")).toHaveText([
      "AI 配置",
      "显示设置",
      "通用设置",
      "备份与恢复",
      "帮助与反馈",
    ]);
    await menu.getByRole("button", { name: "帮助与反馈" }).click();
    const help = page.getByRole("dialog", { name: "帮助与反馈" });
    await expect(help.getByRole("link", { name: "意见反馈" })).toHaveAttribute(
      "href",
      /\/issues\/new$/,
    );
    await expect(
      help.getByRole("link", { name: "使用指南", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "用户菜单" }).click();
    const account = page.getByRole("dialog", { name: "用户账户" });
    await expect(
      account.getByRole("button", { name: "账号设置", exact: true }),
    ).toBeVisible();
    await expect(
      account.getByRole("button", { name: "虚拟宠物" }),
    ).toBeEnabled();
    for (const name of ["邀请好友", "退出登录"]) {
      await expect(account.getByRole("button", { name })).toBeDisabled();
    }
    await expect(account.locator("img")).toHaveCount(0);
    const dividers = account.getByRole("separator");
    await expect(dividers).toHaveCount(2);
    await expect(dividers.first()).toBeVisible();
    await expect(dividers.last()).toBeVisible();
    await account.getByRole("button", { name: "账号设置" }).click();
    const dialog = page.getByRole("dialog", { name: "账号设置", exact: true });
    const name = dialog.getByRole("textbox", { name: "昵称" });
    await expect(name).toBeFocused();
    await expect(dialog.getByRole("button", { name: "保存" })).toBeDisabled();
    const initial = await name.inputValue();
    await name.fill("临时修改");
    await dialog.getByRole("button", { name: "取消" }).click();
    const avatar = page.getByRole("button", { name: "用户菜单" });
    await expect(avatar).toBeFocused();
    await avatar.click();
    await account.getByRole("button", { name: "账号设置" }).click();
    await expect(name).toHaveValue(initial);
    await name.press("Escape");
    await expect(avatar).toBeFocused();
    await expect(page.getByRole("button", { name: /帮助/ })).toHaveCount(0);
  });

  test("中间栏标题控制侧栏宽度", async ({ page }) => {
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "功能菜单" });
    const workspace = page.getByRole("region", { name: "学习工作区" });
    for (const label of ["学科", "对话", "笔记", "教研室", "机器人"]) {
      await nav.getByRole("button", { name: label, exact: true }).click();
      const toggle = workspace.getByRole("button", { name: "收起侧栏" });
      await expect(toggle).toHaveCount(1);
      await toggle.click();
      await expect(nav).toHaveAttribute("data-collapsed", "true");
      await workspace.getByRole("button", { name: "展开侧栏" }).click();
      await expect(nav).toHaveAttribute("data-collapsed", "false");
    }
  });

  test("并排工作区的标题栏底边对齐，长机器人名称收在栏内", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 760 });
    await page.goto("/");
    const workspace = page.getByRole("region", { name: "学习工作区" });
    const nav = page.getByRole("navigation", { name: "功能菜单" });
    for (const name of ["对话", "机器人"]) {
      await nav.getByRole("button", { name, exact: true }).click();
      if (name === "机器人") {
        await workspace
          .getByRole("textbox", { name: "名称", exact: true })
          .fill("高等数学与计算机语言答疑".repeat(2));
      }
      const headers = workspace.locator("header:visible:not(article header)");
      const left = headers.nth(0);
      const right = headers.nth(1);
      await expect(right).toBeVisible();
      const [a, b] = await Promise.all([
        left.boundingBox(),
        right.boundingBox(),
      ]);
      expect(a!.x).toBeLessThan(b!.x);
      expect(a!.y + a!.height).toBe(b!.y + b!.height);
      if (name === "机器人") {
        const title = await right.getByRole("heading").boundingBox();
        expect(title!.y).toBeGreaterThanOrEqual(b!.y);
        expect(title!.y + title!.height).toBeLessThanOrEqual(b!.y + b!.height);
      }
    }
  });

  test("后台刷新失败沿系统设置提示，重试成功后清除标记", async ({ page }) => {
    await page.goto("/");
    const settings = page.getByRole("button", {
      name: "系统设置",
      exact: true,
    });
    const status = page.locator('footer[aria-label="状态栏"]');
    await expect(status.getByRole("button")).toHaveCount(2);
    await page.evaluate(() =>
      window.dispatchEvent(
        new Event("beforeinstallprompt", { cancelable: true }),
      ),
    );
    await status.getByRole("button", { name: /^应用更新/ }).click();
    await expect(page.getByRole("button", { name: "安装应用" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "收起侧栏" }).click();
    const box = await page
      .getByRole("button", { name: "学科", exact: true })
      .boundingBox();
    const avatar = await page
      .getByRole("button", { name: "用户菜单" })
      .boundingBox();
    expect(box?.width).toBe(box?.height);
    expect(box?.width).toBe(avatar?.width);
    await page.getByRole("button", { name: "展开侧栏" }).click();

    const url = /\/local-api\/v1\/materials(?:\?.*)?$/;
    await page.route(url, (route) =>
      route.fulfill({
        status: 503,
        json: { detail: "资料列表测试故障" },
      }),
    );
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(settings).toHaveAttribute("data-attention", "true");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await settings.click();
    await page
      .getByRole("button", { name: /备份与恢复.*有操作需要处理/ })
      .click();
    const backup = page.getByRole("dialog", { name: "备份与恢复" });
    await expect(backup).toBeInViewport({ ratio: 1 });
    await backup.getByText("查看详情", { exact: true }).click();
    await expect(
      backup.getByText("资料列表测试故障", { exact: false }),
    ).toBeVisible();
    await page.unroute(url);
    await backup.getByRole("button", { name: "重试刷新" }).click();
    await expect(
      backup.getByText("资料列表测试故障", { exact: false }),
    ).toHaveCount(0);
    await backup.getByRole("button", { name: "关闭备份与恢复" }).click();
    await expect(settings).not.toHaveAttribute("data-attention", "true");
    await settings.click();
    await expect(
      page.getByRole("button", { name: /^备份与恢复(?: |$)/ }),
    ).toBeVisible();
  });

  test("窄屏设置气泡按内容取宽，链接和表单都在视口内", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const widths: number[] = [];
    for (const title of ["帮助与反馈", "显示设置", "AI 配置"]) {
      await page.goto("/");
      await page.getByRole("button", { name: "系统设置", exact: true }).click();
      await page
        .getByRole("dialog", { name: "系统设置选项" })
        .getByRole("button", { name: title, exact: true })
        .click();
      const panel = page.getByRole("dialog", { name: title, exact: true });
      await expect(panel).toBeInViewport({ ratio: 1 });
      const rect = await panel.boundingBox();
      widths.push(rect!.width);
    }
    expect(widths[0]).toBeLessThan(widths[1]);
    expect(widths[1]).toBeLessThan(widths[2]);
  });

  test("窄屏切换学科、阅读和教研技能时保留有效内容空间", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "功能菜单" });
    await nav.getByRole("button", { name: "学科", exact: true }).click();
    const refresh = page.getByRole("button", { name: "刷新学习资料列表" });
    await expect(refresh).toBeInViewport({ ratio: 1 });
    await page
      .getByRole("button", { name: /高等数学示例教材/ })
      .first()
      .click();
    const pdf = page.getByLabel(/^资料第 \d+ 页$/);
    await expect(pdf).toBeVisible();
    expect((await pdf.boundingBox())!.height).toBeGreaterThan(300);
    await expect(
      page.getByRole("button", { name: "双向引用", exact: true }),
    ).toBeInViewport();
    await nav.getByRole("button", { name: "教研室" }).click();
    // 再次点击回到列表；其他用例可能已留下阅读页签。
    await nav.getByRole("button", { name: "教研室" }).click();
    await expect(page.getByRole("region", { name: "资料选择" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "选择教研技能" }),
    ).toBeInViewport();
    await page.getByRole("button", { name: "选择教研技能" }).click();
    const dialog = page.getByRole("dialog", { name: "技能选择", exact: true });
    await dialog.getByRole("button", { name: "PPT 生成", exact: true }).click();
    const field = dialog.locator("textarea").first();
    await expect(field).toBeInViewport({ ratio: 1 });
    const editor = (await field.boundingBox())!;
    const sidebar = (await dialog
      .getByRole("complementary", { name: "技能列表" })
      .boundingBox())!;
    // 共用选择弹窗保留左侧导航；编辑区应宽于导航且不能横向溢出。
    expect(editor.width).toBeGreaterThan(sidebar.width);
    expect(
      await field.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
    await page.keyboard.press("Escape");
    await nav.getByRole("button", { name: "机器人" }).click();
    const hint = page.getByText("记忆与能力选项目前仅保存配置。");
    await expect(hint).toBeHidden();
    await page.getByRole("tab", { name: "记忆与能力" }).click();
    await expect(hint).toBeVisible();
    await page.getByRole("tab", { name: "角色设定" }).click();
    await expect(hint).toBeHidden();
  });

  test("侧栏的宠物入口与账号菜单共用已保存的宠物名称", async ({ page }) => {
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "功能菜单" });
    await nav.getByRole("button", { name: "虚拟宠物" }).click();
    const pet = page.getByRole("dialog", { name: "虚拟宠物" });
    for (const action of ["显示宠物", "投喂", "玩耍"]) {
      await expect(pet.getByRole("button", { name: action })).toBeDisabled();
    }
    await pet.getByRole("button", { name: "修改宠物名称" }).click();
    const rename = page.getByRole("dialog", { name: "重命名" });
    const next = "小黑" + Date.now();
    await rename.getByLabel("名称").fill(next);
    await rename.getByRole("button", { name: "保存" }).click();
    await expect(pet.getByText(next)).toBeVisible();
    await page.reload();
    await page.getByRole("button", { name: "收起侧栏" }).click();
    await nav.getByRole("button", { name: "用户菜单" }).click();
    await page
      .getByRole("dialog", { name: "用户账户" })
      .getByRole("button", { name: "虚拟宠物" })
      .click();
    await expect(pet.getByText(next)).toBeVisible();
  });
});

test.describe("快速切页、长草稿与全页面主题配色", () => {
  // 网页版与安装版共用；网页版在已有用户数据上运行。
  test.skip(!writableInstance, "需要 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据");

  async function nav(page: Page, name: string) {
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name, exact: true })
      .click();
  }

  test("DN-FLOW-01 快速导航、重复加载和空消息、长草稿边界", async ({
    page,
  }) => {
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
    await editor.fill("");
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
    if (!desktop) {
      const context = page.context();
      await editor.fill("立即关闭标签页也应保存的草稿");
      await page.close();
      const reopened = await context.newPage();
      await reopened.goto("/");
      await nav(reopened, "对话");
      await expect(
        reopened.getByRole("textbox", { name: "向阅读助手提问" }),
      ).toHaveValue("立即关闭标签页也应保存的草稿");
    }
    expect(errors).toEqual([]);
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
        await page
          .getByRole("navigation", { name: "学科", exact: true })
          .getByRole("button", { name: "高等数学", exact: true })
          .click();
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
});

test.describe("显示模式与账号菜单交互", () => {
  test("快速连续切换白天/夜间模式，刷新后保留最后一次选择（SYS-12）", async ({
    page,
  }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await page.getByText("显示设置", { exact: true }).click();
    const light = page.getByRole("button", { name: "白天模式" });
    const dark = page.getByRole("button", { name: "夜间模式" });
    const original = (await dark.getAttribute("aria-pressed")) === "true";

    for (let i = 0; i < 5; i++) {
      await dark.click();
      await light.click();
    }
    await dark.click();
    await expect(dark).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");

    // 等待设置写入本机服务后再刷新
    await expect
      .poll(async () => {
        const response = await page.request.get("/local-api/v1/user/state", {
          headers: { "X-SolveMate-Client": "web" },
        });
        return (await response.json()).value.settings.appearance;
      })
      .toBe("dark");
    await page.reload();
    await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");

    if (!original) {
      await page.getByRole("button", { name: "系统设置", exact: true }).click();
      await page.getByText("显示设置", { exact: true }).click();
      await page.getByRole("button", { name: "白天模式" }).click();
    }
  });

  test("显示设置可切换夜间模式", async ({ page }) => {
    test.setTimeout(60_000);
    await page.goto("/");
    await page.waitForTimeout(3000);
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await page.getByText("显示设置", { exact: true }).click();

    const dark = page.getByRole("button", { name: "夜间模式" });
    await dark.click();
    await expect(dark).toHaveAttribute("aria-pressed", "true");

    await expect(page.getByRole("slider", { name: "对话字号" })).toHaveCount(0);
  });
});

test.describe("隔离实例账号菜单取消恢复", () => {
  // 网页版与安装版共用；需要真实窗口的步骤通过 nativeApp 区分。网页版在长期使用的
  // 独立实例上运行，每例创建自己命名唯一的数据，结束后归档本例新建的进行中对话。
  test.skip(!writableInstance, "需要 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据");

  test("DN-EXTRA-13 用户菜单关闭、账号编辑取消保留原值", async ({ page }) => {
    await page.goto("/");
    const open = page.getByRole("button", { name: "用户菜单", exact: true });
    await open.click();
    await expect(
      page.getByRole("button", { name: "账号设置", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "账号设置", exact: true }),
    ).toBeHidden();
    await open.click();
    await page.getByRole("button", { name: "账号设置", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "账号设置", exact: true });
    const name = dialog.getByLabel("昵称", { exact: true });
    const old = await name.inputValue();
    await name.fill("仅用于取消的昵称");
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await page.reload();
    await open.click();
    await page.getByRole("button", { name: "账号设置", exact: true }).click();
    await expect(name).toHaveValue(old);
  });
});

test.describe("多窗口尺寸与全页面可视区域巡检", () => {
  // 请求 desktopApp 的用例只在安装版执行；其余为网页版与安装版共用。
  test.skip(!writableInstance, "需要 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据");

  const names = ["学科", "对话", "笔记", "教研室", "机器人", "发现"];

  for (const [index, size] of [
    [1024, 680],
    [1280, 760],
    [1600, 1000],
  ].entries()) {
    for (const mode of ["白天模式", "夜间模式"]) {
      for (const [section, name] of names.entries()) {
        const id = `DN-VIS-${String(index * 12 + (mode === "夜间模式" ? 6 : 0) + section + 1).padStart(2, "0")}`;
        test(`${id} ${name} × ${mode} × ${size.join("×")}`, async ({
          page,
          nativeApp,
        }, info) => {
          // 安装版真正调整 BrowserWindow，网页版调整同尺寸浏览器视口。
          await resizeWindow(page, nativeApp, size[0], size[1]);
          await page.goto("/");
          await page
            .getByRole("button", { name: "系统设置", exact: true })
            .click();
          await page.getByText("显示设置", { exact: true }).click();
          const modeButton = page.getByRole("button", {
            name: mode,
            exact: true,
          });
          await modeButton.click();
          await expect(modeButton).toHaveAttribute("aria-pressed", "true");
          await page.keyboard.press("Escape");
          const nav = page.getByRole("navigation", { name: "功能菜单" });
          const target = nav.getByRole("button", { name, exact: true });
          await target.click();
          await expect(target).toHaveAttribute("aria-pressed", "true");
          await expect(target).toBeInViewport({ ratio: 1 });
          const geometry = await page.evaluate(() => ({
            width: innerWidth,
            height: innerHeight,
            scrollWidth: document.documentElement.scrollWidth,
            scrollHeight: document.documentElement.scrollHeight,
          }));
          expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width + 1);
          expect(geometry.scrollHeight).toBeLessThanOrEqual(
            geometry.height + 1,
          );
          if (name === "发现")
            await expect(
              page.getByRole("region", { name: "聊天栏" }),
            ).toHaveCount(0);
          else
            await expect(
              page.getByRole("region", { name: "聊天栏" }),
            ).toBeVisible();
          await page.screenshot({ path: info.outputPath(`${id}.png`) });
        });
      }
    }
  }
});
