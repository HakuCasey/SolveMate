import { test, expect, type Page } from "./desktop-fixture";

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
  await dialog.getByRole("textbox", { name: "名称", exact: true }).fill(title);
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
  await page.screenshot({ path: testInfo.outputPath("discovery-create.png") });
});
