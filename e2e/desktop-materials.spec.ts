import { test, expect, type Page } from "./desktop-fixture";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

test.skip(process.env.SOLVEMATE_E2E_DESKTOP !== "1", "仅在打包桌面应用中执行");
const headers = {
  "X-SolveMate-Client": "web",
  Origin: "http://127.0.0.1:43127",
};
async function records(page: Page) {
  const response = await page.request.get(
    "/local-api/v1/materials?processing=true",
    { headers },
  );
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}
async function openUpload(page: Page) {
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name: "学科", exact: true })
    .click();
  await page.getByRole("button", { name: "上传资料", exact: true }).click();
  return page.getByRole("dialog", { name: "上传资料", exact: true });
}

for (const [index, filename, pages] of [
  [1, "pages-5.pdf", 5],
  [2, "lesson.pptx", 3],
] as const) {
  test(`DN-MAT-0${index} ${filename} 真正上传、解析与阅读，重开保留`, async ({
    page,
  }, info) => {
    test.setTimeout(180_000);
    const title = `桌面资料 ${index} ${Date.now()}`;
    const extension = filename.split(".").at(-1);
    const dialog = await openUpload(page);
    await dialog.locator('input[type="file"]').setInputFiles({
      name: `${title}.${extension}`,
      mimeType: "application/octet-stream",
      buffer: await readFile(resolve("e2e/fixtures", filename)),
    });
    await dialog.getByRole("button", { name: "下一步" }).click();
    await dialog.getByRole("button", { name: "上一步" }).click();
    await expect(
      dialog.getByRole("list", { name: "待上传文件" }),
    ).toContainText(title);
    await dialog.getByRole("button", { name: "下一步" }).click();
    await dialog.getByRole("combobox", { name: "所属学科" }).click();
    await page
      .getByRole("option", { name: "＋ 新建学科", exact: true })
      .click();
    await dialog.getByLabel("新学科名称").fill(title);
    await dialog.getByRole("button", { name: "开始上传" }).click();
    await expect(
      dialog.getByRole("button", { name: "打开资料", exact: true }),
    ).toBeVisible({ timeout: 150_000 });
    const material = (await records(page)).find(
      (item: { title: string }) => item.title === title,
    );
    expect(material).toBeTruthy();
    await info.attach("material", {
      body: JSON.stringify(material, null, 2),
      contentType: "application/json",
    });
    expect(material.version.pageCount).toBe(pages);
    expect(material.availability.processing.failures).toEqual({});
    await dialog.getByRole("button", { name: "打开资料", exact: true }).click();
    const number = page.getByLabel("资料页码");
    await expect(number).toBeVisible();
    await number.fill(String(pages));
    await number.press("Enter");
    await expect(number).toHaveValue(String(pages));
    await expect(
      page.locator(`[data-pdf-page="${pages}"] img`).first(),
    ).toBeVisible();
    await page.reload();
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "学科", exact: true })
      .click();
    await page.getByRole("button", { name: title, exact: true }).click();
    await page
      .getByRole("button", { name: new RegExp(`^${title} (PDF|PPTX)`) })
      .click();
    await expect(number).toHaveValue(String(pages));
  });
}

test("DN-MAT-03 损坏 PDF 与 PPTX 明确失败，重试不产生副本", async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  const dialog = await openUpload(page);
  await dialog
    .locator('input[type="file"]')
    .setInputFiles([
      resolve("e2e/fixtures/corrupt.pdf"),
      resolve("e2e/fixtures/fake.pptx"),
    ]);
  await dialog.getByRole("button", { name: "下一步" }).click();
  await dialog.getByRole("button", { name: "开始上传" }).click();
  await expect
    .poll(
      async () =>
        (await records(page)).filter(
          (item: {
            title: string;
            availability?: { processing?: { phase: string } };
          }) =>
            ["corrupt", "fake"].includes(item.title) &&
            item.availability?.processing?.phase === "finished",
        ).length,
      { timeout: 90_000 },
    )
    .toBe(2);
  const failed = (await records(page)).filter((item: { title: string }) =>
    ["corrupt", "fake"].includes(item.title),
  );
  for (const item of failed)
    expect(item.availability.processing.error).toBeTruthy();
  await info.attach("failed-materials", {
    body: JSON.stringify(failed),
    contentType: "application/json",
  });
  await expect(dialog).toContainText("失败");
  const ids = failed.map((item: { id: string }) => item.id);
  for (const item of failed) {
    const response = await page.request.post(
      `/local-api/v1/materials/${item.id}/${item.currentVersion}/ocr`,
      { headers, data: { action: "retry" } },
    );
    expect(response.ok(), await response.text()).toBe(true);
  }
  await expect
    .poll(
      async () =>
        (await records(page)).filter(
          (item: {
            id: string;
            availability: { processing: { phase: string } };
          }) =>
            ids.includes(item.id) &&
            item.availability.processing.phase === "finished",
        ).length,
      { timeout: 90_000 },
    )
    .toBe(2);
  expect(
    (await records(page)).filter((item: { id: string }) =>
      ids.includes(item.id),
    ),
  ).toHaveLength(2);
});

test("DN-MAT-04 多图实际合成与识别，页序和重开结果一致", async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  const dialog = await openUpload(page);
  const title = `桌面多图 ${Date.now()}`;
  await dialog
    .locator('input[type="file"]')
    .setInputFiles([
      resolve("apps/web/public/icon-192.png"),
      resolve("apps/web/public/icon-512.png"),
    ]);
  await dialog.getByRole("button", { name: "下一步" }).click();
  await dialog.getByLabel("资料名称").fill(title);
  await dialog.getByRole("button", { name: "开始上传" }).click();
  await expect(
    dialog.getByRole("button", { name: "打开资料", exact: true }),
  ).toBeVisible({ timeout: 150_000 });
  const item = (await records(page)).find(
    (item: { title: string }) => item.title === title,
  );
  expect(item.availability.processing.total).toBe(2);
  expect(item.availability.processing.failures).toEqual({});
  await info.attach("images-material", {
    body: JSON.stringify(item),
    contentType: "application/json",
  });
  await dialog.getByRole("button", { name: "打开资料", exact: true }).click();
  await expect(page.getByLabel("资料页码")).toHaveValue("1");
  await expect(page.locator('[data-pdf-page="1"] img').first()).toBeVisible();
  await page.getByLabel("资料页码").fill("2");
  await page.getByLabel("资料页码").press("Enter");
  await expect(page.locator('[data-pdf-page="2"] img').first()).toBeVisible();
});

test("DN-MAT-05 批量上传部分失败、再次上传成功文件不生成副本", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const dialog = await openUpload(page);
  await dialog
    .locator('input[type="file"]')
    .setInputFiles([
      resolve("e2e/fixtures/pages-5.pdf"),
      resolve("e2e/fixtures/corrupt.pdf"),
    ]);
  await dialog.getByRole("button", { name: "下一步" }).click();
  await dialog.getByRole("button", { name: "开始上传" }).click();
  await expect
    .poll(
      async () =>
        (await records(page)).filter(
          (m: {
            title: string;
            availability?: { processing?: { phase: string } };
          }) =>
            ["pages-5", "corrupt"].includes(m.title) &&
            m.availability?.processing?.phase === "finished",
        ).length,
      { timeout: 90_000 },
    )
    .toBe(2);
  const before = (await records(page)).filter((m: { title: string }) =>
    ["pages-5", "corrupt"].includes(m.title),
  );
  expect(
    before.find((m: { title: string }) => m.title === "pages-5").availability
      .processing.error,
  ).toBeFalsy();
  expect(
    before.find((m: { title: string }) => m.title === "corrupt").availability
      .processing.error,
  ).toBeTruthy();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name: "笔记", exact: true })
    .click();
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name: "学科", exact: true })
    .click();
  await page.getByRole("button", { name: "上传资料", exact: true }).click();
  await dialog
    .locator('input[type="file"]')
    .setInputFiles(resolve("e2e/fixtures/pages-5.pdf"));
  await dialog.getByRole("button", { name: "下一步" }).click();
  await dialog.getByRole("button", { name: "开始上传" }).click();
  await expect(dialog).toContainText("与已有资料");
  const after = (await records(page)).filter((m: { title: string }) =>
    ["pages-5", "corrupt"].includes(m.title),
  );
  expect(after.map((m: { id: string }) => m.id).sort()).toEqual(
    before.map((m: { id: string }) => m.id).sort(),
  );
});

test("DN-MAT-06 文件传输未完成时不能误关窗口，完成后跨页面资料一致", async ({
  page,
}) => {
  const dialog = await openUpload(page);
  let arrived = false;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/local-api/v1/materials?*", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    arrived = true;
    await pending;
    await route.continue();
  });
  await dialog
    .locator('input[type="file"]')
    .setInputFiles(resolve("e2e/fixtures/pages-5.pdf"));
  await dialog.getByRole("button", { name: "下一步" }).click();
  await dialog.getByRole("button", { name: "开始上传" }).click();
  try {
    await expect.poll(() => arrived).toBe(true);
    await expect(
      dialog.getByRole("button", { name: "关闭上传窗口" }),
    ).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
  } finally {
    release();
  }
  await expect(
    dialog.getByRole("button", { name: "打开资料", exact: true }),
  ).toBeVisible({ timeout: 90000 });
  await dialog.getByRole("button", { name: "关闭上传窗口" }).click();
  const nav = page.getByRole("navigation", { name: "功能菜单" });
  await nav.getByRole("button", { name: "笔记", exact: true }).click();
  await nav.getByRole("button", { name: "学科", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "学习资料列表" }),
  ).toContainText("pages-5");
  await nav.getByRole("button", { name: "教研室", exact: true }).click();
  await expect(page.getByRole("region", { name: "资料选择" })).toContainText(
    "pages-5",
  );
  expect(
    (await records(page)).filter(
      (m: { title: string }) => m.title === "pages-5",
    ),
  ).toHaveLength(1);
  const library = page.getByRole("region", { name: "资料选择" });
  await library
    .getByRole("button", { name: /^pages-5 / })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "重命名", exact: true }).click();
  const rename = page.getByRole("dialog", { name: "重命名资料" });
  await rename.getByLabel("资料名称").fill("跨页面资料");
  await rename.getByRole("button", { name: "保存", exact: true }).click();
  await nav.getByRole("button", { name: "学科", exact: true }).click();
  const list = page.getByRole("region", { name: "学习资料列表" });
  await expect(list).toContainText("跨页面资料");
  await list
    .getByRole("button", { name: /^跨页面资料 / })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "移动", exact: true }).click();
  const move = page.getByRole("dialog", { name: "移动资料" });
  await move.getByRole("combobox", { name: "目标学科" }).click();
  await page.getByRole("option", { name: "C 语言", exact: true }).click();
  await move.getByRole("button", { name: "移动", exact: true }).click();
  await nav.getByRole("button", { name: "教研室", exact: true }).click();
  await library.getByRole("button", { name: "C 语言", exact: true }).click();
  await expect(library).toContainText("跨页面资料");
  await library
    .getByRole("button", { name: /^跨页面资料 / })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除", exact: true }).click();
  await page
    .getByRole("alertdialog", { name: "删除资料" })
    .getByRole("button", { name: "移除资料", exact: true })
    .click();
  await nav.getByRole("button", { name: "学科", exact: true }).click();
  await page
    .getByRole("navigation", { name: "学科", exact: true })
    .getByRole("button", { name: "C 语言", exact: true })
    .click();
  await expect(list).not.toContainText("跨页面资料");
});

test("DN-MAT-07 多图中损坏图片导致整批失败，换成有效图片后只生成一份资料", async ({
  page,
}) => {
  test.setTimeout(180000);
  const dialog = await openUpload(page);
  const title = "桌面图片失败恢复";
  const valid = {
    name: "有效.png",
    mimeType: "image/png",
    buffer: await readFile(resolve("apps/web/public/icon-192.png")),
  };
  await dialog.locator('input[type="file"]').setInputFiles([
    valid,
    {
      name: "损坏.png",
      mimeType: "image/png",
      buffer: Buffer.from("invalid image"),
    },
  ]);
  await dialog.getByRole("button", { name: "下一步" }).click();
  await dialog.getByLabel("资料名称").fill(title);
  await dialog.getByRole("button", { name: "开始上传" }).click();
  await expect(
    dialog.getByRole("button", { name: "返回文件列表" }),
  ).toBeVisible({ timeout: 90000 });
  expect(
    (await records(page)).filter((m: { title: string }) => m.title === title),
  ).toHaveLength(0);
  await dialog.getByRole("button", { name: "返回文件列表" }).click();
  // 文件选择器替换本次待上传集合，成功前不会保留不完整 PDF。
  await dialog.getByRole("button", { name: "关闭上传窗口" }).click();
  await page.getByRole("button", { name: "上传资料", exact: true }).click();
  await dialog.locator('input[type="file"]').setInputFiles([
    valid,
    {
      name: "第二页.png",
      mimeType: "image/png",
      buffer: await readFile(resolve("apps/web/public/icon-512.png")),
    },
  ]);
  await dialog.getByRole("button", { name: "下一步" }).click();
  await dialog.getByLabel("资料名称").fill(title);
  await dialog.getByRole("button", { name: "开始上传" }).click();
  await expect(
    dialog.getByRole("button", { name: "打开资料", exact: true }),
  ).toBeVisible({ timeout: 120000 });
  const matches = (await records(page)).filter(
    (m: { title: string }) => m.title === title,
  );
  expect(matches).toHaveLength(1);
  expect(matches[0].version.pageCount).toBe(2);
});
