import {
  mockMemoryWindow,
  test,
  expect,
  origin,
  writableInstance,
  type Page,
  type Locator,
  desktop,
} from "./desktop-fixture";
import { randomUUID } from "node:crypto";
import { uniqueFixture, uniquePng } from "./helpers/files";
import type { AppData, Material } from "@solvemate/contracts";
import { applyRecords } from "../apps/web/src/storage/application-records";
import { createRequire } from "node:module";
import appSchema from "../packages/contracts/app-data.schema.json" with { type: "json" };
import aiSchema from "../packages/contracts/ai-metadata.schema.json" with { type: "json" };
import { open } from "node:fs/promises";
import { archiveCreatedConversations } from "./helpers/conversation-slots";

test.describe("学科与资料基础操作", () => {
  test("文件拖入范围只覆盖右侧资料正文", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "学科", exact: true }).click();
    const rail = page.getByRole("navigation", { name: "学科", exact: true });
    await rail.getByRole("button", { name: "C 语言", exact: true }).click();
    const library = page.getByRole("region", { name: "学习资料列表" });
    const file = library.getByRole("button", { name: /^C 语言示例教材/ });
    const hint = library.getByText(
      "拖入 PDF、PPTX 或图片，或点击「上传资料」。",
      {
        exact: true,
      },
    );
    const upload = library.getByRole("button", {
      name: "上传资料",
      exact: true,
    });
    const activeDropArea = library.locator("[data-dragging-files]");
    await expect(file).toBeVisible();
    await expect(hint).toBeVisible();
    await expect(activeDropArea).toHaveCount(0);
    const files = await page.evaluateHandle(() => {
      const transfer = new DataTransfer();
      transfer.items.add(
        new File(["%PDF-1.4"], "拖入验收.pdf", { type: "application/pdf" }),
      );
      return transfer;
    });

    await hint.dispatchEvent("dragover", { dataTransfer: files });
    await expect(activeDropArea.getByText("C 语言示例教材")).toBeVisible();
    await expect(
      activeDropArea.getByText(await hint.innerText()),
    ).toBeVisible();
    await expect(
      activeDropArea.getByRole("button", { name: "上传资料" }),
    ).toHaveCount(0);
    await expect(
      activeDropArea.getByRole("navigation", { name: "学科" }),
    ).toHaveCount(0);
    await rail.dispatchEvent("dragover", { dataTransfer: files });
    await expect(activeDropArea).toHaveCount(0);
    await rail.dispatchEvent("drop", { dataTransfer: files });
    const dialog = page.getByRole("dialog", { name: "上传资料" });
    await expect(dialog).toHaveCount(0);

    await file.dispatchEvent("dragover", { dataTransfer: files });
    await expect(activeDropArea).toHaveCount(1);
    await file.dispatchEvent("drop", { dataTransfer: files });
    await expect(
      dialog.getByRole("list", { name: "待上传文件" }),
    ).toContainText("拖入验收.pdf");
    await expect(activeDropArea).toHaveCount(0);
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await upload.click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("list", { name: "待上传文件" })).toHaveCount(
      0,
    );
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await files.dispose();
  });

  test("学科切换、仅资料列表、打开 PDF 阅读", async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto("/");
    await page.getByRole("button", { name: "学科", exact: true }).click();
    await page.waitForTimeout(3000);

    // B1: 学科列表
    await expect(
      page.getByRole("button", { name: "高等数学", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "C 语言", exact: true }),
    ).toBeVisible();

    // 切到 C 语言，学习资料列表出现内置教材
    await page.getByRole("button", { name: "C 语言", exact: true }).click();
    const textbook = page
      .getByRole("region", { name: "学习资料列表" })
      .getByRole("button", { name: /^C 语言示例教材/ });
    await expect(textbook).toBeVisible({ timeout: 15_000 });

    await expect(
      page.getByRole("button", { name: "题目", exact: true }),
    ).toHaveCount(0);

    // C1: 打开 PDF 阅读
    await textbook.click();
    const pageNumber = page.getByLabel("资料页码");
    await expect(pageNumber).toBeVisible({ timeout: 15_000 });
    await expect(
      page
        .locator(`[data-pdf-page="${await pageNumber.inputValue()}"] img`)
        .first(),
    ).toBeVisible({ timeout: 15_000 });
  });
});

test.describe("资料上传、打开、重命名、移动与删除持久化", () => {
  // 网页版与安装版共用。资料按内容去重，每例上传带唯一内容和名称的文件。
  test.skip(!writableInstance, "需要 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据");

  const headers = {
    "X-SolveMate-Client": "web",
    Origin: origin,
  };

  async function upload(name: string, tag: string) {
    const [base, extension] = name.split(".");
    return {
      name: `${base}-${tag}.${extension}`,
      mimeType: "application/octet-stream",
      buffer: await uniqueFixture(name, tag),
    };
  }

  async function records(page: Page) {
    const response = await page.request.get(
      "/local-api/v1/materials?processing=true",
      { headers },
    );
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }

  // 教研室已有打开的资料时，需先回到“资料选择”页签。
  async function researchPicker(page: Page) {
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "教研室", exact: true })
      .click();
    const region = page.getByRole("region", { name: "资料选择" });
    const home = page.getByRole("button", { name: "资料选择", exact: true });
    await expect(region.or(home).first()).toBeVisible();
    if (!(await region.isVisible())) await home.click();
    return region;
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
        buffer: await uniqueFixture(filename),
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
      await dialog
        .getByRole("button", { name: "打开资料", exact: true })
        .click();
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
    const tag = randomUUID().slice(0, 8);
    const names = [`corrupt-${tag}`, `fake-${tag}`];
    const dialog = await openUpload(page);
    await dialog
      .locator('input[type="file"]')
      .setInputFiles([
        await upload("corrupt.pdf", tag),
        await upload("fake.pptx", tag),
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
              names.includes(item.title) &&
              item.availability?.processing?.phase === "finished",
          ).length,
        { timeout: 90_000 },
      )
      .toBe(2);
    const failed = (await records(page)).filter((item: { title: string }) =>
      names.includes(item.title),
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
    const tag = randomUUID().slice(0, 8);
    const title = `桌面多图 ${tag}`;
    await dialog.locator('input[type="file"]').setInputFiles([
      {
        name: "icon-192.png",
        mimeType: "image/png",
        buffer: await uniquePng("apps/web/public/icon-192.png", tag),
      },
      {
        name: "icon-512.png",
        mimeType: "image/png",
        buffer: await uniquePng("apps/web/public/icon-512.png", tag),
      },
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
    const tag = randomUUID().slice(0, 8);
    const [pdf, corrupt] = [`pages-5-${tag}`, `corrupt-${tag}`];
    const valid = await upload("pages-5.pdf", tag);
    const dialog = await openUpload(page);
    await dialog
      .locator('input[type="file"]')
      .setInputFiles([valid, await upload("corrupt.pdf", tag)]);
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
              [pdf, corrupt].includes(m.title) &&
              m.availability?.processing?.phase === "finished",
          ).length,
        { timeout: 90_000 },
      )
      .toBe(2);
    const before = (await records(page)).filter((m: { title: string }) =>
      [pdf, corrupt].includes(m.title),
    );
    expect(
      before.find((m: { title: string }) => m.title === pdf).availability
        .processing.error,
    ).toBeFalsy();
    expect(
      before.find((m: { title: string }) => m.title === corrupt).availability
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
    await dialog.locator('input[type="file"]').setInputFiles(valid);
    await dialog.getByRole("button", { name: "下一步" }).click();
    await dialog.getByRole("button", { name: "开始上传" }).click();
    await expect(dialog).toContainText("与已有资料");
    const after = (await records(page)).filter((m: { title: string }) =>
      [pdf, corrupt].includes(m.title),
    );
    expect(after.map((m: { id: string }) => m.id).sort()).toEqual(
      before.map((m: { id: string }) => m.id).sort(),
    );
  });

  test("DN-MAT-06 文件传输未完成时不能误关窗口，完成后跨页面资料一致", async ({
    page,
  }) => {
    const tag = randomUUID().slice(0, 8);
    const pdf = `pages-5-${tag}`;
    const renamed = `跨页面资料 ${tag}`;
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
      .setInputFiles(await upload("pages-5.pdf", tag));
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
    ).toContainText(pdf);
    await expect(await researchPicker(page)).toContainText(pdf);
    expect(
      (await records(page)).filter((m: { title: string }) => m.title === pdf),
    ).toHaveLength(1);
    const library = page.getByRole("region", { name: "资料选择" });
    await library
      .getByRole("button", { name: new RegExp(`^${pdf} `) })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "重命名", exact: true }).click();
    const rename = page.getByRole("dialog", { name: "重命名资料" });
    await rename.getByLabel("资料名称").fill(renamed);
    await rename.getByRole("button", { name: "保存", exact: true }).click();
    await nav.getByRole("button", { name: "学科", exact: true }).click();
    const list = page.getByRole("region", { name: "学习资料列表" });
    await expect(list).toContainText(renamed);
    await list
      .getByRole("button", { name: new RegExp(`^${renamed} `) })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "移动", exact: true }).click();
    const move = page.getByRole("dialog", { name: "移动资料" });
    await move.getByRole("combobox", { name: "目标学科" }).click();
    await page.getByRole("option", { name: "C 语言", exact: true }).click();
    await move.getByRole("button", { name: "移动", exact: true }).click();
    await researchPicker(page);
    await library.getByRole("button", { name: "C 语言", exact: true }).click();
    await expect(library).toContainText(renamed);
    await library
      .getByRole("button", { name: new RegExp(`^${renamed} `) })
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
    await expect(list).not.toContainText(renamed);
  });

  test("DN-MAT-07 多图中损坏图片导致整批失败，换成有效图片后只生成一份资料", async ({
    page,
  }) => {
    test.setTimeout(180000);
    const dialog = await openUpload(page);
    const tag = randomUUID().slice(0, 8);
    const title = `桌面图片失败恢复 ${tag}`;
    const valid = {
      name: "有效.png",
      mimeType: "image/png",
      buffer: await uniquePng("apps/web/public/icon-192.png", tag),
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
        buffer: await uniquePng("apps/web/public/icon-512.png", tag),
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
});

test.describe("学科与上传表单边界校验", () => {
  // 隔离实例的数据跨次保留，测试数据统一使用带时间戳的唯一名称并在结束时清理。

  function unique(prefix: string) {
    return `${prefix}${Date.now().toString(36)}`;
  }

  async function openFeature(page: Page, name: string) {
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name, exact: true })
      .click();
  }

  test("学科新增、重命名、删除的校验与取消（SUB-01~08）", async ({ page }) => {
    await page.goto("/");
    await openFeature(page, "学科");
    const subjects = page.getByRole("navigation", { name: "学科" });
    const create = page.getByRole("dialog", { name: "新增学科" });
    const name = create.getByLabel("学科名称");
    const save = create.getByRole("button", { name: "保存", exact: true });
    const subject = unique("校验学科");

    await subjects.getByRole("button", { name: "新增学科" }).click();
    await expect(save).toBeDisabled();
    await name.fill("   ");
    await expect(save).toBeDisabled();

    await name.fill("未分类");
    await save.click();
    await expect(create.getByRole("alert")).toHaveText(
      "“未分类”是系统分类，请使用其他名称。",
    );
    await name.fill("长".repeat(41));
    await save.click();
    await expect(create.getByRole("alert")).toHaveText(
      "学科名称须为 1–40 个字符。",
    );

    // 取消不应创建任何学科
    await name.fill(subject);
    await create.getByRole("button", { name: "取消", exact: true }).click();
    await expect(create).toHaveCount(0);
    await expect(
      subjects.getByRole("button", { name: subject, exact: true }),
    ).toHaveCount(0);

    await subjects.getByRole("button", { name: "新增学科" }).click();
    await name.fill(`  ${subject}  `);
    await save.click();
    await expect(create).toHaveCount(0);
    const row = subjects.getByRole("button", { name: subject, exact: true });
    await expect(row).toBeVisible();

    // 同名比较忽略大小写与多余空白
    await subjects.getByRole("button", { name: "新增学科" }).click();
    await name.fill(` ${subject.toUpperCase()} `);
    await save.click();
    await expect(create.getByRole("alert")).toHaveText(
      "已有同名学科，请使用其他名称。",
    );
    await page.keyboard.press("Escape");
    await expect(create).toHaveCount(0);

    const renamed = `${subject}改`;
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "重命名" }).click();
    const rename = page.getByRole("dialog", { name: "重命名学科" });
    await expect(rename.getByLabel("学科名称")).toHaveValue(subject);
    await rename.getByLabel("学科名称").fill(renamed);
    await rename.getByRole("button", { name: "保存", exact: true }).click();
    const renamedRow = subjects.getByRole("button", {
      name: renamed,
      exact: true,
    });
    await expect(renamedRow).toBeVisible();

    await renamedRow.click({ button: "right" });
    await page.getByRole("menuitem", { name: "删除" }).click();
    const remove = page.getByRole("alertdialog", { name: "删除学科" });
    await remove.getByRole("button", { name: "取消", exact: true }).click();
    await expect(remove).toHaveCount(0);
    await expect(renamedRow).toBeVisible();

    await renamedRow.click({ button: "right" });
    await page.getByRole("menuitem", { name: "删除" }).click();
    await remove.getByRole("button", { name: "确认删除" }).click();
    // 列表会先乐观更新，对话框在保存成功后才关闭
    await expect(remove).toHaveCount(0);
    await expect(renamedRow).toHaveCount(0);
    await page.reload();
    await openFeature(page, "学科");
    await expect(
      page
        .getByRole("navigation", { name: "学科" })
        .getByRole("button", { name: renamed, exact: true }),
    ).toHaveCount(0);
  });

  test("上传对话框拒绝不支持的格式与空文件（UPL-02~05）", async ({ page }) => {
    await page.goto("/");
    await openFeature(page, "学科");
    await page.getByRole("button", { name: "上传资料", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "上传资料" });
    const next = dialog.getByRole("button", { name: "下一步" });
    const files = dialog.getByRole("list", { name: "待上传文件" });
    await expect(next).toBeDisabled();

    await dialog.locator('input[type="file"]').setInputFiles([
      {
        name: "笔记.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("不是资料"),
      },
      {
        name: "空白.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.alloc(0),
      },
    ]);
    await expect(
      files.getByText("请上传 PDF、PPTX、JPEG、PNG 或 WebP。"),
    ).toBeVisible();
    await expect(files.getByText("文件为空，请重新选择。")).toBeVisible();
    await expect(next).toBeDisabled();

    await dialog.getByRole("button", { name: "移除文件：笔记.txt" }).click();
    await expect(next).toBeDisabled();
    await dialog.getByRole("button", { name: "移除文件：空白.pdf" }).click();
    await expect(files.getByRole("listitem")).toHaveCount(0);
    await expect(next).toBeDisabled();

    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(dialog).toHaveCount(0);
  });
});

test.describe("相同资料重复上传复用提示", () => {
  const Ajv2020 = createRequire(
    new URL("../packages/contracts/package.json", import.meta.url),
  )("ajv/dist/2020.js").default;

  const validateFixture = new Ajv2020({ allErrors: true, strict: false })
    .addSchema(aiSchema)
    .compile(appSchema);

  async function useMemoryUserData(
    page: Page,
    configure?: (value: AppData) => void,
  ) {
    await mockMemoryWindow(page);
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
});

test.describe("资料直接拖拽换学科与失败恢复", () => {
  const unclassifiedNotebookId = "notebook-unclassified";

  async function setup(page: Page, extraNotebooks = 0) {
    // 读取配置作为测试基线；所有移动、排序和草稿写入仅修改本用例的内存副本。
    const response = await page.request.get("/local-api/v1/user/state", {
      headers: { "X-SolveMate-Client": "web" },
    });
    const snapshot = (await response.json()) as {
      storeId: string;
      revision: number;
      value: AppData;
    };
    const data = snapshot.value;
    data.noteLibrary = {
      notebooks: [
        { id: "drag-book-a", title: "拖动笔记本甲", revision: 1 },
        { id: "drag-book-b", title: "拖动笔记本乙", revision: 1 },
        ...Array.from({ length: extraNotebooks }, (_, i) => ({
          id: `drag-book-extra-${i}`,
          title: `更多笔记本 ${i + 1}`,
          revision: 1,
        })),
        { id: unclassifiedNotebookId, title: "未分类", revision: 1 },
      ],
      notes: [
        {
          id: "drag-note-b",
          title: "拖动笔记二",
          content: "保留正文二",
          notebookId: "drag-book-a",
          revision: 1,
          createdAt: 1,
          updatedAt: 1,
          origins: [],
          tagIds: [],
        },
        {
          id: "drag-note-a",
          title: "拖动笔记一",
          content: "保留正文一",
          notebookId: "drag-book-a",
          revision: 1,
          createdAt: 1,
          updatedAt: 1,
          origins: [],
          tagIds: [],
        },
      ],
      customTags: [],
    };
    data.subjects = [
      ...(data.subjects ?? []),
      { id: "drag-subject-a", title: "拖动学科甲", deleted: false },
      { id: "drag-subject-b", title: "拖动学科乙", deleted: false },
    ];
    snapshot.value = data;
    const responseMaterials = await page.request.get(
      "/local-api/v1/materials?processing=true",
      { headers: { "X-SolveMate-Client": "web" } },
    );
    const originals = (await responseMaterials.json()) as Material[];
    const original = originals.find(
      (item) => item.kind === "textbooks" && !item.deletedAt,
    )!;
    expect(original).toBeTruthy();
    let materials = [1, 2].map((n) => ({
      ...structuredClone(original),
      id: `drag-material-${n}`,
      title: `拖动资料${n}`,
      subjectId: "drag-subject-a",
    }));
    let reject = false;
    let moves = 0;
    const orders: Record<string, string[]> = {};
    await page.route("**/local-api/v1/**", async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (path.endsWith("/user/state"))
        return route.fulfill({ json: snapshot });
      if (path.endsWith("/materials"))
        return route.fulfill({ json: materials });
      if (path.endsWith("/subject") && req.method() === "PATCH") {
        if (reject)
          return route.fulfill({
            status: 409,
            json: { detail: "移动失败，原资料保留。" },
          });
        const id = path.split("/").at(-2);
        const item = materials.find((m) => m.id === id)!;
        const body = req.postDataJSON();
        expect(body.expectedRevision).toBe(item.revision);
        const changed = {
          ...item,
          subjectId: body.subjectId,
          revision: item.revision + 1,
        };
        materials = materials.map((m) => (m.id === id ? changed : m));
        moves++;
        return route.fulfill({ json: changed });
      }
      if (path.endsWith("/user/list-orders")) {
        if (req.method() === "PUT") {
          const body = req.postDataJSON();
          orders[body.scope] = body.ids;
          return route.fulfill({
            json: { storeId: snapshot.storeId, ids: body.ids },
          });
        }
        return route.fulfill({ json: { storeId: snapshot.storeId, orders } });
      }
      if (path.endsWith("/user/records")) {
        const changes =
          req.method() === "PUT" ? req.postDataJSON().changes : [];
        if (reject && changes.some((c: { kind: string }) => c.kind === "notes"))
          return route.fulfill({
            status: 409,
            json: { detail: "移动失败，原笔记保留。" },
          });
        if (changes.length) {
          snapshot.value = applyRecords(snapshot.value, changes);
          snapshot.revision++;
          moves++;
        }
        return route.fulfill({
          json: {
            storeId: snapshot.storeId,
            revision: snapshot.revision,
            changes,
          },
        });
      }
      if (req.method() !== "GET")
        return route.fulfill({
          status: 409,
          json: { detail: "本用例禁止真实写入" },
        });
      return route.continue();
    });
    await page.goto("/");
    return {
      state: () => snapshot.value,
      materials: () => materials,
      reject: (v: boolean) => {
        reject = v;
      },
      moves: () => moves,
    };
  }

  async function lift(page: Page, row: Locator) {
    const box = (await row.boundingBox())!;
    await page.mouse.move(
      box.x + Math.min(80, box.width / 2),
      box.y + box.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      box.x + Math.min(80, box.width / 2) + 10,
      box.y + box.height / 2,
      { steps: 3 },
    );
    const preview = page.locator("[data-reorder-preview]");
    await expect(preview).toBeVisible();
    await expect(preview).toHaveCSS("opacity", "0.5");
  }

  async function destination(page: Page, target: Locator) {
    const box = (await target.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
      steps: 10,
    });
    await expect(target).toHaveAttribute("data-move-active", "true");
  }

  test("资料直接拖到学科，原分类不提交，失败可重试且不会触发上传", async ({
    page,
  }) => {
    const t = await setup(page);
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "学科", exact: true })
      .click();
    const library = page.getByRole("region", { name: "学习资料列表" });
    await library
      .getByRole("button", { name: "拖动学科甲", exact: true })
      .click();
    const row = library.locator('[data-reorder-id="drag-material-1"]');
    const source = library.locator('[data-move-destination="drag-subject-a"]');
    const target = library.locator('[data-move-destination="drag-subject-b"]');
    const original = structuredClone(t.materials()[0]);
    await lift(page, row.getByRole("button", { name: /^拖动资料1/ }));
    const sourceBox = (await source.boundingBox())!;
    await page.mouse.move(
      sourceBox.x + 50,
      sourceBox.y + sourceBox.height / 2,
      {
        steps: 10,
      },
    );
    await expect(source).not.toHaveAttribute("data-move-active", "true");
    await page.mouse.up();
    expect(t.moves()).toBe(0);
    t.reject(true);
    await lift(page, row.getByRole("button", { name: /^拖动资料1/ }));
    await destination(page, target);
    await page.mouse.up();
    await expect(
      library.getByRole("alert").filter({ hasText: "移动失败" }).first(),
    ).toBeVisible();
    await expect(row).toBeVisible();
    t.reject(false);
    await lift(page, row.getByRole("button", { name: /^拖动资料1/ }));
    await destination(page, target);
    await page.mouse.up();
    await expect(row).toHaveCount(0);
    await library
      .getByRole("button", { name: "拖动学科乙", exact: true })
      .click();
    await expect(row).toBeVisible();
    expect(t.materials()[0]).toEqual({
      ...original,
      subjectId: "drag-subject-b",
      revision: original.revision + 1,
    });
    await expect(page.getByRole("dialog", { name: "上传资料" })).toHaveCount(0);
    await lift(page, row.getByRole("button", { name: /^拖动资料1/ }));
    await destination(
      page,
      library.locator('[data-move-destination="subject:unclassified"]'),
    );
    await page.mouse.up();
    await expect.poll(() => t.materials()[0].subjectId).toBe(null);
  });
});

test.describe("学科排序、超大文件拦截与删除级联清理", () => {
  const headers = {
    "X-SolveMate-Client": "web",
    Origin: origin,
  };

  // 网页版与安装版共用；需要真实窗口的步骤通过 nativeApp 区分。网页版在长期使用的
  // 独立实例上运行，每例创建自己命名唯一的数据，结束后归档本例新建的进行中对话。
  test.skip(!writableInstance, "需要 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据");

  archiveCreatedConversations(origin, !desktop);

  const tag = () => randomUUID().slice(0, 8);

  async function nav(page: Page, name: string) {
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name, exact: true })
      .click();
  }

  test("DN-EXTRA-05 学科新增保存失败保留输入，重试持久化", async ({ page }) => {
    const id = tag();
    await page.goto("/");
    await nav(page, "学科");
    await page
      .getByRole("navigation", { name: "学科", exact: true })
      .getByRole("button", { name: "新增学科", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "新增学科", exact: true });
    const input = dialog.getByRole("textbox");
    const title = `写入失败恢复 ${id}`;
    await input.fill(title);
    await page.route("**/local-api/v1/user/records", async (route) => {
      if (route.request().method() === "PUT")
        await route.fulfill({
          status: 503,
          json: { detail: "Desktop audit write failure" },
        });
      else await route.continue();
    });
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(input).toHaveValue(title);
    const before = await (
      await page.request.get("/local-api/v1/user/state", { headers })
    ).json();
    expect(JSON.stringify(before.value)).not.toContain(title);
    await page.unroute("**/local-api/v1/user/records");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await nav(page, "学科");
    await expect(
      page
        .getByRole("navigation", { name: "学科", exact: true })
        .getByRole("button", { name: title, exact: true }),
    ).toBeVisible();
  });

  test("DN-EXTRA-10 学科拖动排序后重开顺序不变", async ({ page }) => {
    await page.goto("/");
    await nav(page, "学科");
    const scope = page.getByRole("navigation", { name: "学科", exact: true });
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
    await nav(page, "学科");
    await expect(order.first()).toHaveAttribute("aria-label", moved);
  });

  test("DN-EXTRA-18 超过 100 MiB 的资料在上传前拒绝", async ({
    page,
  }, info) => {
    await page.goto("/");
    await nav(page, "学科");
    await page.getByRole("button", { name: "上传资料", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "上传资料", exact: true });
    const uploads: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().includes("/materials"))
        uploads.push(request.url());
    });
    const path = info.outputPath("oversized.pdf");
    const file = await open(path, "w");
    await file.truncate(100 * 1024 * 1024 + 1);
    await file.close();
    await dialog.locator('input[type="file"]').setInputFiles(path);
    await expect(dialog).toContainText("文件超过 100 MiB");
    await expect(
      dialog.getByRole("button", { name: "下一步", exact: true }),
    ).toBeDisabled();
    expect(uploads).toEqual([]);
  });

  for (const removeSubject of [false, true])
    test(`DN-EXTRA-${removeSubject ? "24" : "22"} 删除${removeSubject ? "学科" : "资料"}后对话与笔记来源保留，历史 PDF 尺寸不变`, async ({
      page,
    }) => {
      test.setTimeout(180_000);
      // 每例上传自己的资料到新学科，删除时不影响其他用例使用的示例教材。
      const id = tag();
      const subject = `删除来源学科 ${id}`;
      const material = `history-${id}`;
      await page.goto("/");
      await nav(page, "学科");
      await page.getByRole("button", { name: "上传资料", exact: true }).click();
      const upload = page.getByRole("dialog", {
        name: "上传资料",
        exact: true,
      });
      await upload.locator('input[type="file"]').setInputFiles({
        name: `${material}.pdf`,
        mimeType: "application/pdf",
        buffer: await uniqueFixture("pages-5.pdf", id),
      });
      await upload.getByRole("button", { name: "下一步", exact: true }).click();
      await upload.getByRole("combobox", { name: "所属学科" }).click();
      await page
        .getByRole("option", { name: "＋ 新建学科", exact: true })
        .click();
      await upload.getByLabel("新学科名称").fill(subject);
      await upload
        .getByRole("button", { name: "开始上传", exact: true })
        .click();
      await upload
        .getByRole("button", { name: "打开资料", exact: true })
        .click({ timeout: 150_000 });
      const number = page.getByLabel("资料页码", { exact: true });
      await number.fill("3");
      await number.press("Enter");
      const paper = page.locator('[data-pdf-page="3"] img').first();
      await expect(paper).toBeVisible();
      const before = (await paper.boundingBox())!;
      const question = `删除资料后的历史位置验收 ${id}`;
      await page
        .getByRole("textbox", { name: "向阅读助手提问" })
        .fill(question);
      await page.getByRole("button", { name: "提问", exact: true }).click();
      // 问题保存到对话后继续；本例不依赖回复结果，安装版未配置 AI 时回复失败。
      await expect
        .poll(async () => {
          const state = await (
            await page.request.get("/local-api/v1/user/state", { headers })
          ).json();
          return (state.value as AppData).conversations.some((c) =>
            c.messages.some((m) => m.content === question),
          );
        })
        .toBe(true);
      await page.getByRole("button", { name: "双向引用", exact: true }).click();
      await page.getByRole("button", { name: "记录笔记", exact: true }).click();
      const note = page.getByRole("dialog", { name: "记录笔记", exact: true });
      await note.getByLabel("标题", { exact: true }).fill(`历史来源笔记 ${id}`);
      await note
        .getByLabel("正文", { exact: true })
        .fill("资料移除后此笔记仍保留。");
      await note.getByRole("button", { name: "保存笔记", exact: true }).click();
      await expect(note).toBeHidden();
      await nav(page, "学科");
      await page
        .getByRole("button", { name: `关闭资料：${material}`, exact: true })
        .click();
      if (removeSubject) {
        await page
          .getByRole("navigation", { name: "学科", exact: true })
          .getByRole("button", { name: subject, exact: true })
          .click({ button: "right" });
        await page.getByRole("menuitem", { name: "删除", exact: true }).click();
        await page
          .getByRole("alertdialog", { name: "删除学科", exact: true })
          .getByRole("button", { name: "确认删除", exact: true })
          .evaluate((button: HTMLButtonElement) => {
            button.click();
            button.click();
          });
        await expect(
          page
            .getByRole("navigation", { name: "学科", exact: true })
            .getByRole("button", { name: subject, exact: true }),
        ).toHaveCount(0);
      } else {
        await page
          .getByRole("region", { name: "学习资料列表" })
          .getByRole("button", { name: new RegExp(`^${material}`) })
          .click({ button: "right" });
        await page.getByRole("menuitem", { name: "删除", exact: true }).click();
        await page
          .getByRole("alertdialog", { name: "删除资料", exact: true })
          .getByRole("button", { name: "移除资料", exact: true })
          .click();
      }
      await nav(page, "对话");
      await page
        .getByRole("region", { name: "会话列表" })
        .getByRole("button", {
          name: `返回阅读：${question}`,
          exact: true,
        })
        .click();
      await expect(number).toHaveValue("3");
      await expect(
        page.getByText("该资料已从资料库删除，当前显示历史内容。", {
          exact: true,
        }),
      ).toBeVisible();
      const after = (await paper.boundingBox())!;
      expect(after.width).toBeCloseTo(before.width, 0);
      expect(after.height).toBeCloseTo(before.height, 0);
      await expect(paper).toBeVisible();
      await number.fill("4");
      await number.press("Enter");
      await expect(number).toHaveValue("4");
      await nav(page, "笔记");
      await expect(
        page.getByRole("heading", { name: `历史来源笔记 ${id}`, exact: true }),
      ).toBeVisible();
      await page
        .getByRole("region", { name: "笔记阅读区" })
        .getByRole("button", { name: "双向引用", exact: true })
        .click();
      await page
        .getByRole("dialog", { name: "双向引用", exact: true })
        .getByRole("button", { name: new RegExp(`${material}.*第 3 页`) })
        .click();
      await expect(number).toHaveValue("3");
    });
});
