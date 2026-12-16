import {
  mockMemoryWindow,
  test,
  expect,
  origin,
  writableInstance,
  type Page,
  resizeWindow,
  fetchInitializedState,
  desktop,
} from "./desktop-fixture";
import type { Material, AppData } from "@solvemate/contracts";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import type { AnnotationList } from "../apps/web/src/materials/pdf-annotations";
import {
  recordChanges,
  applyRecords,
} from "../apps/web/src/storage/application-records";
import { createRequire } from "node:module";
import appSchema from "../packages/contracts/app-data.schema.json" with { type: "json" };
import aiSchema from "../packages/contracts/ai-metadata.schema.json" with { type: "json" };
import { uniqueFixture } from "./helpers/files";
import { archiveCreatedConversations } from "./helpers/conversation-slots";

test.describe("阅读进度保存、恢复与翻页方式", () => {
  archiveCreatedConversations(origin, !desktop);
  function mixedSizePdf() {
    const sizes = ["600 1000", "600 1000", "720 240"];
    const objects = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>",
      ...sizes.map(
        (size) =>
          `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${size}] /Resources <<>> /Contents 6 0 R >>`,
      ),
      "<< /Length 0 >>\nstream\nendstream",
    ];
    let source = "%PDF-1.4\n";
    const offsets = objects.map((object, index) => {
      const offset = source.length;
      source += `${index + 1} 0 obj\n${object}\nendobj\n`;
      return offset.toString().padStart(10, "0") + " 00000 n \n";
    });
    const xref = source.length;
    source += `xref\n0 7\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(source);
  }

  test("Ctrl 滚轮缩放 PDF 保持鼠标锚点，并与阅读设置同步", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "学科", exact: true }).click();
    await page
      .getByRole("navigation", { name: "学科", exact: true })
      .getByRole("button", { name: "C 语言", exact: true })
      .click();
    await page
      .getByRole("region", { name: "学习资料列表" })
      .getByRole("button", { name: /^C 语言示例教材/ })
      .click();
    const paper = page.locator('[data-pdf-page="1"]');
    await expect(paper).toBeVisible();
    const before = (await paper.boundingBox())!;
    const viewport = (await page
      .locator('[data-study-area="reading"]')
      .boundingBox())!;
    const point = {
      x: before.x + before.width * 0.25,
      y: viewport.y + viewport.height * 0.3,
    };
    const relative = {
      x: (point.x - before.x) / before.width,
      y: (point.y - before.y) / before.height,
    };
    await page.mouse.move(point.x, point.y);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -100);
    await page.keyboard.up("Control");
    await expect
      .poll(async () => (await paper.boundingBox())!.width)
      .toBeGreaterThan(before.width * 1.1);
    const after = (await paper.boundingBox())!;
    expect(
      Math.abs(after.y + after.height * relative.y - point.y),
    ).toBeLessThan(3);
    expect(Math.abs(after.x + after.width * relative.x - point.x)).toBeLessThan(
      3,
    );
    expect(await page.evaluate(() => visualViewport!.scale)).toBe(1);
    await page.getByRole("button", { name: "阅读设置", exact: true }).click();
    const fit = page.getByRole("button", { name: "适应栏宽", exact: true });
    await expect(fit).not.toHaveText("100%");
    await fit.click();
    await expect(fit).toHaveText("100%");
    await expect
      .poll(async () =>
        Math.abs((await paper.boundingBox())!.width - before.width),
      )
      .toBeLessThan(1);
  });

  test("连续阅读滚到底时，最后一页较短也会更新页码", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 960 });
    const body = mixedSizePdf();
    const version = "a".repeat(64);
    const material: Material = {
      id: randomUUID(),
      title: "混合尺寸测试资料",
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
        filename: "mixed.pdf",
        sizeBytes: body.byteLength,
        sha256: version,
        pageCount: 3,
        status: "ready",
        error: null,
        processor: null,
        processorVersion: null,
      },
    };
    await page.route("**/local-api/v1/materials?processing=true", (route) =>
      route.fulfill({ json: [material] }),
    );
    await page.route(`**/materials/${material.id}/${version}/reader`, (route) =>
      route.fulfill({ contentType: "application/pdf", body }),
    );
    async function openDocument() {
      await page.getByRole("button", { name: "学科", exact: true }).click();
      await page.getByRole("button", { name: "C 语言", exact: true }).click();
      await page.getByRole("button", { name: /^混合尺寸测试资料/ }).click();
    }
    await page.goto("/");
    await openDocument();
    const pageNumber = page.getByLabel("资料页码");
    await expect(pageNumber).toHaveValue("1");
    await page.locator('[data-pdf-page="1"]').hover();
    await page.mouse.wheel(0, 25000);
    const secondPage = page.locator('[data-pdf-page="2"]');
    await expect(secondPage).toBeInViewport();
    await expect(page.locator('[data-pdf-page="3"]')).toBeInViewport();
    const scrollbar = page.locator(
      '[role="scrollbar"][aria-orientation="vertical"]',
    );
    await expect
      .poll(async () => {
        const offset = Number(await scrollbar.getAttribute("aria-valuenow"));
        const max = Number(await scrollbar.getAttribute("aria-valuemax"));
        return max > 0 && offset === max;
      })
      .toBe(true);
    await expect(pageNumber).toHaveValue("3", { timeout: 2500 });
    const oldOffset = Math.ceil(
      (await scrollbar.boundingBox())!.y - (await secondPage.boundingBox())!.y,
    );
    expect(oldOffset).toBeGreaterThan(0);
    await page.mouse.wheel(0, -100);
    await expect(pageNumber).toHaveValue("2");

    await page
      .getByRole("button", { name: `关闭资料：${material.title}` })
      .click();
    await page.addInitScript(
      ({ materialId, contentVersion, top }) => {
        // 在新页面读取前放入旧检查点；页面卸载时会主动保存当前状态。
        // 原逻辑把到达文档底部的位置保存为第 2 页加页内偏移。
        const location = { materialId, contentVersion, pageNumber: 2 };
        sessionStorage.setItem(
          "solvemate:update-checkpoint:v1",
          JSON.stringify({
            schemaVersion: 1,
            conversationId: null,
            drafts: {},
            reading: {
              positions: {
                [`${materialId}/${contentVersion}/2`]: {
                  scroll: { top, left: 0 },
                },
              },
              documents: {
                [`material:${JSON.stringify([materialId, contentVersion])}`]: {
                  location,
                  zoom: 1,
                  continuous: true,
                },
              },
              references: {},
            },
          }),
        );
      },
      { materialId: material.id, contentVersion: version, top: oldOffset },
    );
    await page.reload();
    await openDocument();
    await expect(pageNumber).toHaveValue("3");
  });

  test("学科恢复资料页签，关完回列表并保留对话草稿与引用", async ({ page }) => {
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "功能菜单" });
    const subject = nav.getByRole("button", { name: "学科", exact: true });
    const picker = page.getByRole("dialog", { name: "资料选择" });
    const list = page.getByRole("region", { name: "资料选择" });
    const pageInput = page.getByLabel("资料页码");
    const chat = page.getByRole("region", { name: "聊天栏" });
    const draft = chat.locator("textarea");
    const cBook = "C 语言示例教材";
    const calculusBook = "高等数学示例教材";
    const tabs = page.getByRole("group", { name: "已打开的资料" });
    const openAnother = page.getByRole("button", {
      name: "打开资料",
      exact: true,
    });
    const close = (title: string) =>
      page.getByRole("button", { name: `关闭资料：${title}`, exact: true });

    await subject.click();
    await expect(list).toBeVisible();
    await expect(picker).toHaveCount(0);
    await expect(draft).toBeVisible();
    // 本场景从无对话页签的工作区开始，明确清空隔离实例已有的草稿。
    await expect(chat.getByRole("tab")).toHaveCount(0);
    await draft.fill("");
    const removeReferences = chat.getByRole("button", { name: /^删除引用：/ });
    while (await removeReferences.count())
      await removeReferences.first().click();
    await draft.fill("保留在学科的草稿");
    await list.getByRole("button", { name: "C 语言", exact: true }).click();
    await list.getByRole("button", { name: new RegExp(cBook) }).click();
    const defaultCitation = chat.getByRole("button", {
      name: /C 语言示例教材 · 第 \d+ 页/,
    });
    await expect(defaultCitation).toBeVisible();
    await expect(draft).toHaveValue("保留在学科的草稿");
    await draft.fill("");
    await close(cBook).click();
    await expect(list).toBeVisible();
    await expect(draft).toBeVisible();
    await expect(draft).toHaveValue("");
    await expect(defaultCitation).toHaveCount(0);

    await draft.fill("保留在学科的草稿");
    await list.getByRole("button", { name: new RegExp(cBook) }).click();
    await expect(draft).toHaveValue("保留在学科的草稿");
    await pageInput.fill("7");
    await pageInput.press("Enter");
    await expect(pageInput).toHaveValue("7");

    await chat
      .getByRole("button", { name: /C 语言示例教材 · 第 7 页/ })
      .click();
    await page.getByLabel("起始页").fill("2");
    await page.getByLabel("结束页").fill("4");
    await page.getByRole("button", { name: "确认", exact: true }).click();
    await expect(chat.getByText(/C 语言示例教材 · 第 2–4 页/)).toBeVisible();

    await openAnother.click();
    await expect(picker).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await expect(pageInput).toHaveValue("7");

    await openAnother.click();
    await picker.getByRole("button", { name: "高等数学", exact: true }).click();
    await picker
      .getByRole("button", { name: new RegExp(calculusBook) })
      .click();
    await expect(draft).toHaveValue("保留在学科的草稿");
    await expect(
      tabs.getByRole("button", { name: calculusBook, exact: true }),
    ).toHaveAttribute("aria-pressed", "true");

    await openAnother.click();
    await picker.getByRole("button", { name: "C 语言", exact: true }).click();
    await picker.getByRole("button", { name: new RegExp(cBook) }).click();
    await expect(
      tabs.getByRole("button", { name: cBook, exact: true }),
    ).toHaveCount(1);
    await expect(pageInput).toHaveValue("7");

    await nav.getByRole("button", { name: "对话", exact: true }).click();
    await subject.click();
    await expect(pageInput).toHaveValue("7");
    await expect(draft).toHaveValue("保留在学科的草稿");
    await close(cBook).click();
    await expect(
      tabs.getByRole("button", { name: calculusBook, exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await close(calculusBook).click();
    await expect(list).toBeVisible();
    await expect(picker).toHaveCount(0);
    await expect(pageInput).toHaveCount(0);
    await expect(draft).toHaveValue("保留在学科的草稿");
    await expect(chat.getByText(/C 语言示例教材 · 第 2–4 页/)).toBeVisible();
    await expect(
      chat.getByRole("button", { name: /C 语言示例教材 · 第 7 页/ }),
    ).toHaveCount(0);

    await list.getByRole("button", { name: new RegExp(cBook) }).click();
    await expect(pageInput).toHaveValue("7");

    const question = `学科页签验收 ${Date.now()}`;
    await chat.getByRole("button", { name: "在聊天栏新建对话" }).click();
    await expect(chat.getByRole("tab", { selected: true })).toHaveText(
      /^新对话/,
    );
    await draft.fill(question);
    await chat.getByRole("button", { name: "提问", exact: true }).click();
    await expect(
      chat.locator("[data-message-content]").getByText(question),
    ).toBeVisible();
    await chat
      .getByRole("button", { name: /C 语言示例教材 · 第 7 页/ })
      .click();
    await page.getByLabel("起始页").fill("5");
    await page.getByLabel("结束页").fill("6");
    await page.getByRole("button", { name: "确认", exact: true }).click();
    await draft.fill("同一个对话的未发送草稿");
    await chat
      .getByRole("button", { name: `关闭对话：${question}`, exact: true })
      .click();
    await expect(chat.getByRole("tab")).toHaveCount(0);
    await expect(draft).not.toHaveValue("同一个对话的未发送草稿");
    await expect(chat.getByText(/C 语言示例教材 · 第 5–6 页/)).toHaveCount(0);

    const conversations = nav.getByRole("button", {
      name: "对话",
      exact: true,
    });
    await conversations.click();
    const history = page.getByRole("region", { name: "会话列表" });
    await history
      .getByRole("button", { name: "新建对话", exact: true })
      .click();
    await expect(
      chat.locator("[data-message-content]").getByText(question),
    ).toHaveCount(0);
    await subject.click();
    await expect(
      chat.locator("[data-message-content]").getByText(question),
    ).toHaveCount(0);
    await conversations.click();
    await history
      .getByRole("button", { name: `返回阅读：${question}`, exact: true })
      .click();
    await expect(pageInput).toHaveValue("7");
    await expect(
      chat.locator("[data-message-content]").getByText(question),
    ).toBeVisible();
    await expect(draft).toHaveValue("同一个对话的未发送草稿");
    await expect(chat.getByText(/C 语言示例教材 · 第 5–6 页/)).toBeVisible();
  });

  for (const workspace of ["学科", "教研室"]) {
    test(`${workspace}的 PDF 全文搜索从阅读栏右上角打开`, async ({ page }) => {
      await page.goto("/");
      await page.getByRole("button", { name: workspace, exact: true }).click();
      // 再点当前导航入口回列表，不依赖上一次是否留有打开的资料。
      await page.getByRole("button", { name: workspace, exact: true }).click();
      const list = page.getByRole("region", { name: "资料选择" });
      await list.getByRole("button", { name: "高等数学", exact: true }).click();
      await list.getByRole("button", { name: /^高等数学示例教材 PDF/ }).click();

      const reader = page.getByRole("region", { name: "学习资料阅读栏" });
      const header = reader.getByLabel("资料页签", { exact: true });
      const trigger = header.getByRole("button", {
        name: "在资料中查找",
        exact: true,
      });
      await expect(trigger).toBeVisible();
      await expect(
        reader
          .locator("footer")
          .getByRole("button", { name: "在资料中查找", exact: true }),
      ).toHaveCount(0);
      if (workspace === "教研室") {
        const tools = header.getByRole("button", { name: "选择教研技能" });
        const [toolBounds, searchBounds] = await Promise.all([
          tools.boundingBox(),
          trigger.boundingBox(),
        ]);
        expect(searchBounds!.x).toBeGreaterThanOrEqual(
          toolBounds!.x + toolBounds!.width,
        );
      }

      await trigger.click();
      const search = reader.getByRole("search", { name: "在资料中查找" });
      const field = search.getByRole("textbox", { name: "查找文字" });
      await expect(field).toBeFocused();
      await expect(trigger).toHaveAttribute("aria-pressed", "true");
      await field.fill("高等数学");
      await expect(search.locator("output")).toHaveText(/\d+ \/ \d+/);

      await field.press("Escape");
      await expect(search).toHaveCount(0);
      await expect(trigger).toHaveAttribute("aria-pressed", "false");
      await page.keyboard.press(
        process.platform === "darwin" ? "Meta+f" : "Control+f",
      );
      await expect(field).toBeFocused();
    });
  }
});

test.describe("PDF 荧光笔、批注与撤销重做", () => {
  // 上传资料会写入本机数据，只能在独立桌面目录或隔离网页实例运行。
  test.skip(
    !writableInstance,
    "需要桌面独立目录或 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据",
  );

  async function openFreshPdf(page: Page, path: string) {
    // 追加注释使每次内容不同，避免按内容去重后复用带旧标注的资料。
    const bytes = await readFile("e2e/fixtures/pages-5.pdf");
    await writeFile(
      path,
      Buffer.concat([bytes, Buffer.from(`\n%annotation-run-${Date.now()}\n`)]),
    );
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "学科", exact: true })
      .click();
    await page.getByRole("button", { name: "上传资料", exact: true }).click();
    const upload = page.getByRole("dialog", { name: "上传资料", exact: true });
    await upload.locator('input[type="file"]').setInputFiles(path);
    await upload.getByRole("button", { name: "下一步", exact: true }).click();
    const annotations = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        /\/materials\/.+\/annotations$/.test(new URL(response.url()).pathname),
      { timeout: 150_000 },
    );
    await upload.getByRole("button", { name: "开始上传", exact: true }).click();
    await upload
      .getByRole("button", { name: "打开资料", exact: true })
      .click({ timeout: 120_000 });
    return new URL((await annotations).url()).pathname;
  }

  async function selectFirstLine(page: Page) {
    const paper = page.locator('[data-pdf-page="1"] img').first();
    await expect(paper).toBeVisible();
    const box = (await paper.boundingBox())!;
    const y = box.y + (box.height * 67) / 792;
    await page.mouse.move(box.x + (box.width * 72) / 612, y);
    await page.mouse.down();
    await page.mouse.move(box.x + (box.width * 430) / 612, y, { steps: 20 });
    await page.mouse.up();
    await expect(page.getByRole("group", { name: "PDF 标注" })).toBeVisible();
    return y;
  }

  async function editMark(page: Page, name: string | RegExp) {
    // 标注可重叠，用键盘打开指定条目，避免点到上层标注。
    const mark = page
      .locator('[data-pdf-page="1"] svg[aria-label="本页标注"]')
      .getByRole("button", { name, exact: typeof name === "string" });
    await mark.focus();
    await mark.press("Enter");
  }

  test("PDF 高亮、下划线和批注可新增、修改、删除，刷新后保留", async ({
    page,
  }, info) => {
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const name = `annotations-${randomUUID().slice(0, 8)}`;
    await openFreshPdf(page, info.outputPath(`${name}.pdf`));
    const tools = page.getByRole("group", { name: "PDF 标注" });
    const layer = page.locator(
      '[data-pdf-page="1"] svg[aria-label="本页标注"]',
    );

    const lineY = await selectFirstLine(page);
    await tools.getByRole("button", { name: "黄色高亮", exact: true }).click();
    const yellow = layer.getByRole("button", {
      name: "编辑黄色高亮",
      exact: true,
    });
    await expect(yellow).toHaveCount(1);
    const markBox = (await yellow.boundingBox())!;
    expect(markBox.y).toBeLessThanOrEqual(lineY + 12);
    expect(markBox.y + markBox.height).toBeGreaterThanOrEqual(lineY - 12);

    await selectFirstLine(page);
    await tools
      .getByRole("button", { name: "添加下划线", exact: true })
      .click();
    await expect(
      layer.getByRole("button", { name: "编辑下划线", exact: true }),
    ).toHaveCount(1);

    await selectFirstLine(page);
    await tools.getByRole("button", { name: "添加批注", exact: true }).click();
    let dialog = page.getByRole("dialog", { name: "批注", exact: true });
    const save = dialog.getByRole("button", { name: "保存", exact: true });
    await expect(save).toBeDisabled();
    await dialog.getByLabel("批注正文").fill("   ");
    await expect(save).toBeDisabled();
    await dialog.getByLabel("批注正文").fill("首次批注");
    await save.click();
    await expect(dialog).toHaveCount(0);
    await expect(
      layer.getByRole("button", { name: "编辑批注：首次批注", exact: true }),
    ).toHaveCount(1);

    // 依次切换黄 -> 绿 -> 红三种颜色，改色后只保留一条高亮。
    await editMark(page, "编辑黄色高亮");
    dialog = page.getByRole("dialog", { name: "黄色高亮", exact: true });
    await dialog.getByRole("button", { name: "绿色高亮", exact: true }).click();
    dialog = page.getByRole("dialog", { name: "绿色高亮", exact: true });
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      layer.getByRole("button", { name: /^编辑.色高亮$/ }),
    ).toHaveCount(1);
    await expect(
      layer.getByRole("button", { name: "编辑绿色高亮", exact: true }),
    ).toHaveCount(1);

    await editMark(page, "编辑绿色高亮");
    dialog = page.getByRole("dialog", { name: "绿色高亮", exact: true });
    await dialog.getByRole("button", { name: "红色高亮", exact: true }).click();
    dialog = page.getByRole("dialog", { name: "红色高亮", exact: true });
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      layer.getByRole("button", { name: /^编辑.色高亮$/ }),
    ).toHaveCount(1);
    await expect(
      layer.getByRole("button", { name: "编辑红色高亮", exact: true }),
    ).toHaveCount(1);

    // 取消不保存修改；再次修改后保存。
    await editMark(page, "编辑批注：首次批注");
    dialog = page.getByRole("dialog", { name: "批注", exact: true });
    await dialog.getByLabel("批注正文").fill("取消的修改");
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      layer.getByRole("button", { name: "编辑批注：首次批注", exact: true }),
    ).toHaveCount(1);
    await editMark(page, "编辑批注：首次批注");
    await expect(dialog.getByLabel("批注正文")).toHaveValue("首次批注");
    await dialog.getByLabel("批注正文").fill("修改后的批注");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      layer.getByRole("button", {
        name: "编辑批注：修改后的批注",
        exact: true,
      }),
    ).toHaveCount(1);

    await editMark(page, "编辑下划线");
    dialog = page.getByRole("dialog", { name: "下划线", exact: true });
    await dialog.getByRole("button", { name: "删除", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      layer.getByRole("button", { name: "编辑下划线", exact: true }),
    ).toHaveCount(0);

    await page.reload();
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "学科", exact: true })
      .click();
    await page
      .getByRole("region", { name: "学习资料列表" })
      .getByRole("button", { name: new RegExp(name) })
      .click();
    await expect(page.locator('[data-pdf-page="1"] img').first()).toBeVisible({
      timeout: 60_000,
    });
    await expect(
      layer.getByRole("button", { name: "编辑红色高亮", exact: true }),
    ).toHaveCount(1);
    await expect(
      layer.getByRole("button", {
        name: "编辑批注：修改后的批注",
        exact: true,
      }),
    ).toHaveCount(1);
    await expect(
      layer.getByRole("button", { name: "编辑下划线", exact: true }),
    ).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("编辑中标注被另一窗口删除，保存时提示并保留输入", async ({
    page,
  }, info) => {
    test.setTimeout(240_000);
    const path = await openFreshPdf(
      page,
      info.outputPath(`conflict-${randomUUID().slice(0, 8)}.pdf`),
    );
    const layer = page.locator(
      '[data-pdf-page="1"] svg[aria-label="本页标注"]',
    );
    await selectFirstLine(page);
    await page
      .getByRole("group", { name: "PDF 标注" })
      .getByRole("button", { name: "添加批注", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "批注", exact: true });
    await dialog.getByLabel("批注正文").fill("原批注");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      layer.getByRole("button", { name: "编辑批注：原批注", exact: true }),
    ).toHaveCount(1);

    await editMark(page, "编辑批注：原批注");
    await dialog.getByLabel("批注正文").fill("尚未保存的新批注");

    const headers = {
      "X-SolveMate-Client": "web",
      Origin: origin,
    };
    const list = (await (
      await page.request.get(path, { headers })
    ).json()) as AnnotationList;
    const [record] = list.items;
    const removed = await page.request.delete(
      `${path}/${encodeURIComponent(record.id)}`,
      {
        headers,
        data: {
          expectedStoreId: list.storeId,
          expectedRevision: record.revision,
        },
      },
    );
    expect(removed.ok(), await removed.text()).toBe(true);

    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(dialog).toContainText("这条标注已删除。可以复制上面的内容。");
    await expect(dialog.getByLabel("批注正文")).toHaveValue("尚未保存的新批注");
    await expect(
      dialog.getByRole("button", { name: "保存", exact: true }),
    ).toBeDisabled();
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(layer.getByRole("button")).toHaveCount(0);
  });
});

test.describe("阅读页码边界、快速缩放与无结果查找", () => {
  // 网页版与安装版共用；网页版在已有用户数据上运行。
  test.skip(!writableInstance, "需要 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据");

  async function nav(page: Page, name: string) {
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name, exact: true })
      .click();
  }

  test("DN-FLOW-03 阅读页码边界、快速缩放和无结果查找", async ({
    page,
    nativeApp,
  }) => {
    await resizeWindow(page, nativeApp, 1800, 1000);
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
    // 资料会回到上次阅读位置，先回到第一页。
    await number.fill("1");
    await number.press("Enter");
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
    await page
      .getByRole("button", { name: "在资料中查找", exact: true })
      .click();
    const search = page.getByRole("textbox", { name: "查找文字" });
    await search.fill("桌面测试不存在的内容9f312");
    await search.press("Enter");
    await expect(page.getByText(/没有找到|未找到|无匹配/)).toBeVisible();
  });
});

test.describe("连续阅读主可见页与关联提问", () => {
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
      page.getByRole("button", {
        name: "C 语言示例教材 · 第 2 页",
        exact: true,
      }),
    ).toBeVisible();
  });
});

test.describe("PDF 标注读取异常诊断与恢复", () => {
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

  test("PDF 标注读取失败必须进入刷新诊断，恢复后可以重新读取", async ({
    page,
  }) => {
    await protectData(page);
    let unavailable = true;
    let reads = 0;
    await page.route(
      "**/local-api/v1/materials/*/*/annotations",
      async (route) => {
        reads++;
        return unavailable
          ? route.fulfill({
              status: 503,
              json: { detail: "测试标注服务暂不可用", code: "unavailable" },
            })
          : route.fulfill({ json: { storeId: "test-annotations", items: [] } });
      },
    );
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "学科", exact: true })
      .click();
    const library = page.getByRole("region", { name: "学习资料列表" });
    await library.getByRole("button", { name: "C 语言", exact: true }).click();
    await library.getByRole("button", { name: /^C 语言示例教材/ }).click();
    await expect(page.getByRole("button", { name: "重试标注" })).toBeVisible();
    const count = reads;
    await page.waitForTimeout(1100);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => reads).toBeGreaterThan(count);
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await page.getByRole("button", { name: /^备份与恢复/ }).click();
    const dialog = page.getByRole("dialog", { name: "备份与恢复" });
    await dialog.getByRole("button", { name: /^诊断/ }).click();
    await expect(dialog).toContainText("测试标注服务暂不可用");
    unavailable = false;
    await dialog
      .getByRole("button", { name: "关闭备份与恢复", exact: true })
      .click();
    await page.getByRole("button", { name: "重试标注" }).click();
    await expect(page.getByRole("button", { name: "重试标注" })).toHaveCount(0);
  });
});

test.describe("PDF 与笔记阅读底栏一致性", () => {
  test("PDF 和笔记阅读底栏的高度、位置和图标一致", async ({ page }) => {
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "功能菜单" });
    await nav.getByRole("button", { name: "学科", exact: true }).click();
    const subjects = page.getByRole("region", { name: "资料选择" });
    await subjects
      .getByRole("button", { name: "高等数学", exact: true })
      .click();
    await subjects.getByRole("button", { name: /高等数学示例教材/ }).click();

    const pdfFooter = page
      .getByRole("region", { name: "学习资料阅读栏" })
      .locator("footer");
    const statusFooter = nav.getByLabel("状态栏", { exact: true });
    async function expectStatusAligned(
      footer: typeof pdfFooter,
      settings: string,
    ) {
      const [side, reader, statusIcon, displayIcon] = await Promise.all([
        statusFooter.boundingBox(),
        footer.boundingBox(),
        statusFooter
          .getByRole("button", { name: /^应用更新/ })
          .locator("svg")
          .boundingBox(),
        footer
          .getByRole("button", { name: settings, exact: true })
          .locator("svg")
          .boundingBox(),
      ]);
      expect(side!.y).toBeCloseTo(reader!.y, 0);
      expect(side!.height).toBe(reader!.height);
      expect(statusIcon!.y + statusIcon!.height / 2).toBeCloseTo(
        displayIcon!.y + displayIcon!.height / 2,
        0,
      );
    }
    async function footerGeometry(footer: typeof pdfFooter, settings: string) {
      const eye = footer.getByRole("button", { name: settings, exact: true });
      const links = footer.getByRole("button", {
        name: "双向引用",
        exact: true,
      });
      await expect(eye).toBeVisible();
      await expect(links).toBeVisible();
      const [bar, eyeBox, linkBox, eyeIcon, linkIcon] = await Promise.all([
        footer.boundingBox(),
        eye.boundingBox(),
        links.boundingBox(),
        eye.locator("svg").boundingBox(),
        links.locator("svg").boundingBox(),
      ]);
      return {
        height: bar!.height,
        eyeInset: eyeBox!.x - bar!.x,
        linkInset: bar!.x + bar!.width - linkBox!.x - linkBox!.width,
        eyeSize: [eyeIcon!.width, eyeIcon!.height],
        linkSize: [linkIcon!.width, linkIcon!.height],
        controlHeights: [eyeBox!.height, linkBox!.height],
      };
    }
    const pdf = await footerGeometry(pdfFooter, "阅读设置");
    expect(pdf.height).toBe(34);
    await expectStatusAligned(pdfFooter, "阅读设置");
    expect(pdf.controlHeights).toEqual([28, 28]);
    expect(pdf.eyeSize).toEqual(pdf.linkSize);
    const footerBounds = (await pdfFooter.boundingBox())!;
    const pageControl = (await pdfFooter
      .getByRole("group", { name: "资料翻页" })
      .boundingBox())!;
    expect(pageControl.x + pageControl.width / 2).toBeCloseTo(
      footerBounds.x + footerBounds.width / 2,
      0,
    );
    await pdfFooter.getByRole("button", { name: "阅读设置" }).click();
    const settings = page.getByRole("dialog", { name: "阅读设置" });
    await expect(
      settings.getByRole("switch", { name: "页面连续" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    await nav.getByRole("button", { name: "笔记", exact: true }).click();
    await page
      .getByRole("region", { name: "笔记列表" })
      .getByRole("button", { name: "新建笔记", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "新建笔记" })
      .getByRole("button", { name: "开始编辑" })
      .click();
    const note = page.getByRole("region", { name: "笔记阅读区" });
    const title = `底栏对齐 ${Date.now()}`;
    await note.getByRole("textbox", { name: "笔记标题" }).fill(title);
    await note
      .locator('[contenteditable="true"][aria-label="笔记正文"]')
      .fill("检查阅读底栏。");
    await note.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      note.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();

    const noteFooter = note.locator("footer");
    expect(await footerGeometry(noteFooter, "笔记显示选项")).toEqual(pdf);
    await expectStatusAligned(noteFooter, "笔记显示选项");
    await noteFooter.getByRole("button", { name: "笔记显示选项" }).click();
    await expect(
      page
        .getByRole("dialog", { name: "笔记显示选项" })
        .getByRole("radiogroup", { name: "背景" }),
    ).toBeVisible();
  });
});

test.describe("资料引用页码边界、选段上限与拖选引用", () => {
  const headers = {
    "X-SolveMate-Client": "web",
    Origin: origin,
  };

  // 网页版与安装版共用；需要真实窗口的步骤通过 nativeApp 区分。网页版在长期使用的
  // 独立实例上运行，每例创建自己命名唯一的数据，结束后归档本例新建的进行中对话。
  test.skip(!writableInstance, "需要 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据");

  archiveCreatedConversations(origin, !desktop);

  const tag = () => randomUUID().slice(0, 8);

  async function seed(page: Page, change: (data: AppData) => void) {
    const before = await fetchInitializedState(page, headers);
    const next: AppData = structuredClone(before.value);
    change(next);
    const response = await page.request.put("/local-api/v1/user/records", {
      headers,
      data: {
        storeId: before.storeId,
        changes: recordChanges(before.value, next),
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return next;
  }

  // 在“未分类”笔记本中新建本例独占的笔记。
  async function addNote(page: Page, title: string, content: string) {
    await seed(page, (data) => {
      const now = Date.now();
      data.noteLibrary!.notes.push({
        id: `note-${randomUUID()}`,
        notebookId: "notebook-unclassified",
        title,
        content,
        origins: [],
        tagIds: ["subject:unclassified"],
        revision: 1,
        createdAt: now,
        updatedAt: now,
      } as NonNullable<AppData["noteLibrary"]>["notes"][number]);
    });
  }

  async function openNote(page: Page, title: string) {
    await nav(page, "笔记");
    const list = page.getByRole("region", { name: "笔记列表" });
    await list.getByRole("button", { name: "未分类", exact: true }).click();
    await list.getByRole("button", { name: title, exact: true }).click();
  }

  // 按本例唯一标识精确移除本例加入草稿的引用，不影响同时段其他操作产生的数据。
  async function dropReferencesMatching(
    page: Page,
    matches: (ref: { title: string; content: string }) => boolean,
  ) {
    await seed(page, (data) => {
      for (const draft of Object.values(data.drafts ?? {}))
        if (draft.references)
          draft.references = draft.references.filter(
            (r) => !matches(r.reference),
          );
    });
  }

  async function nav(page: Page, name: string) {
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name, exact: true })
      .click();
  }

  test("DN-EXTRA-09 资料引用页码边界，记录笔记后双向引用与页码保持一致", async ({
    page,
  }) => {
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
    const chat = page.getByRole("region", { name: "聊天栏" });
    // 网页版聊天栏可能停在带有旧引用的对话，先新建空白对话。
    await chat
      .getByRole("button", { name: "在聊天栏新建对话", exact: true })
      .click();
    const number = page.getByLabel("资料页码", { exact: true });
    await number.fill("3");
    await number.press("Enter");
    await chat
      .getByRole("button", { name: /C 语言示例教材 · 第 3 页/ })
      .click();
    const pages = page.getByRole("dialog", { name: "参考页码", exact: true });
    for (const [start, end] of [
      ["5", "2"],
      ["0", "99999"],
      ["abc", "2"],
    ]) {
      await pages.getByLabel("起始页", { exact: true }).fill(start);
      await pages.getByLabel("结束页", { exact: true }).fill(end);
      await pages.getByRole("button", { name: "确认", exact: true }).click();
      await expect(pages.getByRole("alert")).toBeVisible();
    }
    await pages.getByRole("button", { name: "取消", exact: true }).click();
    await expect(
      chat.getByRole("button", { name: /C 语言示例教材 · 第 3 页/ }),
    ).toBeVisible();
    const reader = page.getByRole("region", {
      name: "学习资料阅读栏",
      exact: true,
    });
    await reader.getByRole("button", { name: "双向引用", exact: true }).click();
    await page.getByRole("button", { name: "记录笔记", exact: true }).click();
    const note = page.getByRole("dialog", { name: "记录笔记", exact: true });
    const title = `桌面来源笔记 ${tag()}`;
    await note.getByLabel("标题", { exact: true }).fill(title);
    await note.getByLabel("正文", { exact: true }).fill("记录第三页的理解。");
    await note.getByRole("button", { name: "保存笔记", exact: true }).click();
    await expect(note).toBeHidden();
    const snapshot = await (
      await page.request.get("/local-api/v1/user/state", { headers })
    ).json();
    const saved = snapshot.value.noteLibrary!.notes.find(
      (n: { title: string }) => n.title === title,
    );
    expect(saved.origins).toHaveLength(1);
    expect(saved.origins[0].pageNumber).toBe(3);
    await nav(page, "学科");
    await expect(number).toHaveValue("3");
    await reader.getByRole("button", { name: "双向引用", exact: true }).click();
    await expect(
      page.getByRole("dialog", { name: "双向引用", exact: true }),
    ).toContainText(title);
  });

  test("DN-EXTRA-21 选段加入引用，第五条被拒绝且前四条保留", async ({
    page,
  }) => {
    const title = `引用上限笔记 ${tag()}`;
    await addNote(
      page,
      title,
      "甲段独立内容，乙段独立内容，丙段独立内容，丁段独立内容，戊段独立内容。",
    );
    try {
      await referenceLimit(page, title);
    } finally {
      await dropReferencesMatching(page, (r) => r.title.includes(title));
    }
  });

  async function referenceLimit(page: Page, title: string) {
    await page.goto("/");
    await openNote(page, title);
    const paragraph = page
      .getByRole("region", { name: "笔记阅读区" })
      .locator("p")
      .filter({ hasText: "甲段独立内容" });
    for (let i = 0; i < 5; i++) {
      await paragraph.evaluate((element, offset) => {
        const range = document.createRange();
        const node = element.firstChild!;
        range.setStart(node, offset * 7);
        range.setEnd(node, offset * 7 + 6);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      }, i);
      await page
        .getByRole("button", { name: "添加到侧边对话", exact: true })
        .click();
      if (i === 4)
        await expect(page.getByRole("alert")).toContainText("最多支持 4 条");
    }
    await page.keyboard.press("Escape");
    await expect
      .poll(async () => {
        const state = await (
          await page.request.get("/local-api/v1/user/state", { headers })
        ).json();
        return Object.values((state.value as AppData).drafts ?? {})
          .flatMap((d) => d.references ?? [])
          .filter((r) => r.reference.title.includes(title)).length;
      })
      .toBe(4);
    await page.reload();
    await nav(page, "笔记");
    await expect(page.getByRole("region", { name: "聊天栏" })).toContainText(
      "丁段独立内容",
    );
  }

  test("DN-EXTRA-27 PDF 实际拖选文字后加入对话和笔记，保留页码与原文", async ({
    page,
  }) => {
    test.setTimeout(180000);
    const id = tag();
    try {
      await selectText(page, id);
    } finally {
      await dropReferencesMatching(page, (r) =>
        r.title.includes(`selection-${id}`),
      );
    }
  });

  async function selectText(page: Page, id: string) {
    await page.goto("/");
    await nav(page, "学科");
    await page.getByRole("button", { name: "上传资料", exact: true }).click();
    const upload = page.getByRole("dialog", { name: "上传资料", exact: true });
    await upload.locator('input[type="file"]').setInputFiles({
      name: `selection-${id}.pdf`,
      mimeType: "application/pdf",
      buffer: await uniqueFixture("pages-5.pdf", id),
    });
    await upload.getByRole("button", { name: "下一步", exact: true }).click();
    await upload.getByRole("button", { name: "开始上传", exact: true }).click();
    await upload
      .getByRole("button", { name: "打开资料", exact: true })
      .click({ timeout: 120000 });
    const paper = page.locator('[data-pdf-page="1"] img').first();
    await expect(paper).toBeVisible();
    async function select() {
      const box = (await paper.boundingBox())!;
      await page.mouse.move(
        box.x + (box.width * 72) / 612,
        box.y + (box.height * 67) / 792,
      );
      await page.mouse.down();
      await page.mouse.move(
        box.x + (box.width * 430) / 612,
        box.y + (box.height * 67) / 792,
        { steps: 20 },
      );
      await page.mouse.up();
    }
    await select();
    await page
      .getByRole("button", { name: "添加到侧边对话", exact: true })
      .click();
    const snapshot = async (): Promise<AppData> =>
      (
        await (
          await page.request.get("/local-api/v1/user/state", { headers })
        ).json()
      ).value;
    await expect
      .poll(async () =>
        Object.values((await snapshot()).drafts ?? {}).some((d) =>
          d.references?.some((r) => r.reference.content.includes("page 1")),
        ),
      )
      .toBe(true);
    await select();
    await page.getByRole("button", { name: "添加到笔记", exact: true }).click();
    const note = page.getByRole("dialog", { name: "添加到笔记", exact: true });
    await expect(
      note.getByRole("textbox", { name: "笔记正文", exact: true }),
    ).toHaveValue(/page 1/);
    await note.getByRole("button", { name: "保存笔记", exact: true }).click();
    await expect
      .poll(
        async () =>
          (await snapshot())
            .noteLibrary!.notes.find((n) =>
              n.content.includes("Fixture page 1"),
            )
            ?.origins.find((origin) => origin.kind === "document")?.pageNumber,
      )
      .toBe(1);
  }
});
