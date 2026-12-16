import {
  expect,
  test,
  type Page,
  origin,
  writableInstance,
  fetchInitializedState,
  type Locator,
  desktop,
  openSecondWindow,
} from "./desktop-fixture";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { readFileSync } from "node:fs";
import {
  recordChanges,
  applyRecords,
} from "../apps/web/src/storage/application-records";
import type { AppData, Material } from "@solvemate/contracts";
import { execFileSync } from "node:child_process";
import { archiveCreatedConversations } from "./helpers/conversation-slots";

test.describe("笔记编辑器公式、表格、引用与复制剪切", () => {
  async function openNoteEditor(page: Page) {
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "笔记", exact: true })
      .click();
    await page
      .getByRole("region", { name: "笔记列表" })
      .getByRole("button", { name: "新建笔记", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "新建笔记" })
      .getByRole("button", { name: "开始编辑" })
      .click();

    const reader = page.getByRole("region", { name: "笔记阅读区" });
    const body = reader.locator(
      '[contenteditable="true"][aria-label="笔记正文"]',
    );
    return { reader, body };
  }

  test("用方向键跨过公式后可以输入，工具栏引用保留正文光标", async ({
    page,
  }, info) => {
    const { reader, body } = await openNoteEditor(page);
    await body.evaluate((el) => {
      const checkpoints: unknown[] = [];
      (el as HTMLElement & { checkpoints: unknown[] }).checkpoints =
        checkpoints;
      el.addEventListener(
        "keydown",
        (event) => {
          const key = (event as KeyboardEvent).key;
          const selection = document.getSelection();
          checkpoints.push({
            key,
            html: el.innerHTML,
            focus: selection?.focusNode?.textContent,
            offset: selection?.focusOffset,
          });
        },
        true,
      );
    });
    await body.fill("计算");
    await body.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
    await page.keyboard.type(" $x=2$");
    const equation = body.getByRole("button", { name: "编辑公式" });
    await expect(equation).toHaveCount(1);
    await page.keyboard.insertText("结果");
    await expect(body).toContainText("结果");

    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.insertText("公式前");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.insertText("公式后");

    await body.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
    await page.keyboard.press("Enter");
    await reader.getByRole("button", { name: "引用", exact: true }).click();
    await page.keyboard.insertText("引用正文");
    await info.attach("caret-checkpoints", {
      body: JSON.stringify(
        await body.evaluate(
          (el) => (el as HTMLElement & { checkpoints: unknown[] }).checkpoints,
        ),
        null,
        2,
      ),
      contentType: "application/json",
    });
    await expect(body.locator("blockquote")).toContainText("引用正文");

    await reader.getByRole("button", { name: "笔记显示选项" }).click();
    await page.getByRole("radio", { name: "Markdown", exact: true }).check();
    const source = reader.getByRole("textbox", { name: "Markdown 源码" });
    await expect(source).toContainText("计算 公式前$x=2$公式后结果");
    await expect(source).toContainText("> 引用正文");
  });

  test("用快捷键选中正文后立即复制和剪切", async ({ page }) => {
    const { body } = await openNoteEditor(page);
    await body.fill("复制和剪切");
    await body.press("ControlOrMeta+a");
    const clipboard = async (type: "copy" | "cut") =>
      body.evaluate((element, eventType) => {
        const data = new DataTransfer();
        element.dispatchEvent(
          new ClipboardEvent(eventType, {
            clipboardData: data,
            bubbles: true,
            cancelable: true,
          }),
        );
        return data.getData("text/plain");
      }, type);
    expect(await clipboard("copy")).toBe("复制和剪切");
    expect(await clipboard("cut")).toBe("复制和剪切");
    await expect(body).not.toContainText("复制和剪切");
  });

  test("插入表格后可直接编辑表头，空单元格有可见光标的位置", async ({
    page,
  }) => {
    const { reader, body } = await openNoteEditor(page);
    await body.fill("上一段");
    await body.press("End");
    await reader.getByRole("button", { name: "表格", exact: true }).click();
    const table = body.getByRole("table");
    const header = table.getByRole("columnheader").first();
    const cell = table.getByRole("cell").first();

    async function expectCaretIn(target: typeof header) {
      await expect
        .poll(() =>
          target.evaluate((element) => {
            const selection = element.ownerDocument.getSelection();
            if (
              !selection?.isCollapsed ||
              !element.contains(selection.anchorNode)
            )
              return false;
            const caret = selection.getRangeAt(0).getBoundingClientRect();
            const block = element.firstElementChild!.getBoundingClientRect();
            return (
              caret.height > 0 &&
              caret.left >= block.left &&
              caret.left < block.right
            );
          }),
        )
        .toBe(true);
    }

    await expectCaretIn(header);
    await page.keyboard.insertText("表头");
    await expect(header).toHaveText("表头");
    await cell.click();
    await expectCaretIn(cell);
    await page.keyboard.press("Tab");
    const nextCell = table.getByRole("cell").nth(1);
    await expectCaretIn(nextCell);
    await page.keyboard.insertText("表内");
    await expect(nextCell).toHaveText("表内");
  });

  test("独立公式旁和表格之后能继续输入正文", async ({ page }) => {
    const { reader, body } = await openNoteEditor(page);
    await body.fill("上一段");
    await body.press("End");
    await reader.getByRole("button", { name: "公式", exact: true }).click();
    await page.getByRole("menuitem", { name: "独立公式" }).click();
    const formulaInput = reader.getByRole("textbox", { name: "LaTeX 公式" });
    await formulaInput.fill("x=2");
    await reader.getByRole("button", { name: "完成公式编辑" }).click();

    const formula = body.getByRole("button", { name: "编辑公式" });
    const wrapper = formula.locator("../..");
    const bounds = (await wrapper.boundingBox())!;
    await page.mouse.click(
      bounds.x + bounds.width - 4,
      bounds.y + bounds.height * 0.75,
    );
    await page.keyboard.insertText("公式后正文");
    await expect(body.locator("p").last()).toHaveText("公式后正文");

    await body.press("End");
    await reader.getByRole("button", { name: "表格", exact: true }).click();
    const tail = body.locator(":scope > p").last();
    await tail.click({ position: { x: 2, y: 4 } });
    await page.keyboard.insertText("表格后正文");
    await expect(tail).toHaveText("表格后正文");
  });

  test("行内与独立公式在阅读和编辑时随栏宽完整显示", async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 840 });
    const { reader, body } = await openNoteEditor(page);
    const title = `公式栏宽验证 ${Date.now()}`;
    await reader.getByRole("textbox", { name: "笔记标题" }).fill(title);
    await body.fill("测试矩阵和多行公式。");
    await reader.getByRole("button", { name: "笔记显示选项" }).click();
    await page.getByRole("radio", { name: "Markdown", exact: true }).check();
    const source = reader.getByRole("textbox", { name: "Markdown 源码" });
    const wide =
      "\\begin{bmatrix}" +
      Array.from({ length: 24 }, (_, i) => `x_{${i + 1}}`).join(" & ") +
      "\\end{bmatrix}";
    const short = String.raw`\begin{aligned}x &= 2 \\ y &= 3\end{aligned}`;
    await source.fill(
      [`公式前 $${wide}$ 公式后`, `$$\n${short}\n$$`, `$$\n${wide}\n$$`].join(
        "\n\n",
      ),
    );
    await reader.getByRole("button", { name: "笔记显示选项" }).click();
    await page.getByRole("radio", { name: "可视化", exact: true }).check();

    const formulas = reader.locator("[data-formula-fit]");
    async function measure() {
      return formulas.evaluateAll((nodes) =>
        nodes.map((node) => {
          const slot = node.getBoundingClientRect();
          const visual = node.firstElementChild!.getBoundingClientRect();
          return {
            fits:
              visual.width > 0 &&
              visual.left >= slot.left - 1 &&
              visual.right <= slot.right + 1,
            scroll: [...node.querySelectorAll(".katex, .katex-display")].some(
              (part) =>
                ["scroll", "auto"].includes(getComputedStyle(part).overflowX),
            ),
            scale:
              Number(
                (node as HTMLElement).style.getPropertyValue("--formula-scale"),
              ) || 1,
          };
        }),
      );
    }
    async function assertFitted() {
      await expect(formulas).toHaveCount(3);
      await expect
        .poll(async () => {
          const slots = await measure();
          return (
            slots.every(({ fits, scroll }) => fits && !scroll) &&
            slots[0]?.scale < 1 &&
            slots[1]?.scale === 1 &&
            slots[2]?.scale < 1
          );
        })
        .toBe(true);
    }
    await expect(body).toBeVisible();
    await assertFitted();
    const before = (await measure())[2].scale;
    await page.setViewportSize({ width: 1500, height: 840 });
    await expect
      .poll(async () => (await measure())[2].scale)
      .toBeGreaterThan(before);
    await page.setViewportSize({ width: 1100, height: 840 });
    await reader.getByRole("button", { name: "保存", exact: true }).click();
    await expect(reader.getByRole("heading", { name: title })).toBeVisible();
    await assertFitted();
  });
});

test.describe("笔记图片前后光标移动与输入", () => {
  const imagePath = fileURLToPath(
    new URL("../apps/web/public/icon-192.png", import.meta.url),
  );

  test("点击图片前后可以输入并保存正文", async ({ page }) => {
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "笔记", exact: true })
      .click();
    await page
      .getByRole("region", { name: "笔记列表" })
      .getByRole("button", { name: "新建笔记", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "新建笔记" })
      .getByRole("button", { name: "开始编辑" })
      .click();

    const reader = page.getByRole("region", { name: "笔记阅读区" });
    const title = `图片输入 ${Date.now()}`;
    await reader.getByRole("textbox", { name: "笔记标题" }).fill(title);
    const body = reader.locator(
      '[contenteditable="true"][aria-label="笔记正文"]',
    );
    await body.fill("上一段");
    await body.press("End");
    const chooser = page.waitForEvent("filechooser");
    await reader.getByRole("button", { name: "插入图片" }).click();
    await (await chooser).setFiles(imagePath);

    const image = body.getByRole("img", { name: "icon-192", exact: true });
    await expect(image).toBeVisible();
    const paragraph = body.locator("p").filter({
      has: page.getByRole("img", { name: "icon-192", exact: true }),
    });
    const inlineText = paragraph.locator(':scope > [data-slate-node="text"]');
    const imageSelection = body.getByRole("button", {
      name: "选中图片：icon-192",
    });

    const standalone = (await image.boundingBox())!;
    await page.mouse.click(
      standalone.x + standalone.width + 12,
      standalone.y + standalone.height / 2,
    );
    await page.keyboard.press("ArrowLeft");
    await expect(imageSelection).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("ArrowLeft");
    await expect(imageSelection).toHaveAttribute("aria-pressed", "false");
    await expect
      .poll(() =>
        paragraph.evaluate((row) => {
          const selection = row.ownerDocument.getSelection();
          if (
            !selection?.isCollapsed ||
            !row.firstElementChild?.contains(selection.anchorNode)
          )
            return false;
          const caret = selection.getRangeAt(0).getBoundingClientRect();
          return (
            caret.height > 0 &&
            caret.left < row.querySelector("img")!.getBoundingClientRect().left
          );
        }),
      )
      .toBe(true);
    await page.keyboard.insertText("键");
    await expect(inlineText.first()).toHaveText("键");
    await page.keyboard.press("Backspace");

    const leading = (await image.boundingBox())!;
    await page.mouse.click(leading.x - 6, leading.y + leading.height / 2);
    await page.keyboard.type("abc");
    const ime = await page.context().newCDPSession(page);
    await ime.send("Input.imeSetComposition", {
      text: "tuqian",
      selectionStart: 6,
      selectionEnd: 6,
    });
    await ime.send("Input.insertText", { text: "图前" });
    await expect(inlineText.first()).toHaveText("abc图前");

    const trailing = (await image.boundingBox())!;
    await page.mouse.click(
      trailing.x + trailing.width + 12,
      trailing.y + trailing.height / 2,
    );
    await page.keyboard.insertText("图后");
    await expect(inlineText.last()).toHaveText("图后");

    await image.click();
    await expect(imageSelection).toHaveAttribute("aria-pressed", "true");
    await reader.getByRole("button", { name: "保存", exact: true }).click();
    await expect(reader.getByRole("heading", { name: title })).toBeVisible();
    await reader.getByRole("button", { name: "编辑笔记" }).click();
    await expect(inlineText.first()).toHaveText("abc图前");
    await expect(inlineText.last()).toHaveText("图后");
  });
});

test.describe("笔记含图 PDF 与 Markdown 导入导出", () => {
  const imagePath = fileURLToPath(
    new URL("../apps/web/public/icon-192.png", import.meta.url),
  );

  const userState = "/local-api/v1/user/state";

  async function openNotebooks(page: Page) {
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "笔记", exact: true })
      .click();
    return page.getByRole("region", { name: "笔记列表" });
  }

  async function createNotebook(page: Page, name: string) {
    const list = await openNotebooks(page);
    await list.getByRole("button", { name: "新建笔记本" }).click();
    const dialog = page.getByRole("dialog", { name: "新建笔记本" });
    await dialog.getByRole("textbox").fill(name);
    await dialog.getByRole("button", { name: "创建", exact: true }).click();
    await expect(dialog).toBeHidden();
    return list;
  }

  async function startImport(
    page: Page,
    file: { name: string; mimeType: string; buffer: Buffer },
  ) {
    await page
      .getByRole("region", { name: "笔记列表" })
      .getByRole("button", { name: "导入笔记" })
      .click();
    const dialog = page.getByRole("dialog", { name: "导入笔记" });
    await dialog.getByLabel("笔记文件").setInputFiles(file);
    return dialog;
  }

  async function exportFile(page: Page, menu: string) {
    await page.getByRole("menuitem", { name: menu }).click();
    const dialog = page.getByRole("dialog", { name: /导出笔记|笔记本导出/ });
    const saved = page.waitForResponse((response) =>
      response.url().includes("/exports/save?"),
    );
    await dialog.getByRole("button", { name: "确认" }).click();
    const receipt = await saved;
    expect(receipt.ok(), await receipt.text()).toBe(true);
    await expect(dialog.getByText("导出成功")).toBeVisible();
    const result = (await receipt.json()) as { path: string; filename: string };
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    return { ...result, buffer: await readFile(result.path) };
  }

  async function currentNotes(page: Page, title: string) {
    const result = await page.request.get(userState, {
      headers: { "X-SolveMate-Client": "web" },
    });
    expect(result.ok()).toBe(true);
    const { value } = await result.json();
    return value.noteLibrary.notes.filter(
      (note: { title: string }) => note.title === title,
    );
  }

  test("笔记含图 PDF 和 Markdown 文件走真实导入导出流程", async ({
    page,
  }, testInfo) => {
    test.setTimeout(60000);
    const token = randomUUID().slice(0, 8);
    const bookName = `文件验收 ${token}`;
    const title = `汉字公式 ${token}`;
    const image = await readFile(imagePath);
    const name = `${createHash("sha256").update(image).digest("hex")}.png`;
    const relative = `images/${name}`;
    const labels = ["高等数学示例教材 · 第 5 页"];
    const noteFile = `<!-- solvemate-note:v1 ${JSON.stringify({ title, sourceLabels: labels })} -->\n`;
    const simple = "原始正文\n\n行内公式 $x=2$\n";
    const sample = [
      "导出验收正文。",
      "行内公式 $x=2$",
      "$$\n\\frac{1}{2}\n$$",
      "$$\n\\begin{bmatrix}" +
        Array.from({ length: 42 }, (_, i) => `x_{${i + 1}}`).join(" & ") +
        "\\end{bmatrix}\n$$",
      "| 列甲 | 列乙 |\n| --- | --- |\n| 表内内容 | 值 |",
      `![小图](${relative}#solvemate-width=80)`,
      `![大图](${relative}#solvemate-width=160 "同一张图")`,
    ].join("\n\n");
    const parts = {
      "solvemate-notes.json": strToU8(
        JSON.stringify({ version: 1, notes: ["001 图文.md", "002 同名.md"] }),
      ),
      "001 图文.md": strToU8(noteFile + sample),
      "002 同名.md": strToU8(noteFile + simple),
    };
    const input = (files: Parameters<typeof zipSync>[0]) => ({
      name: "导入 图文.zip",
      mimeType: "application/zip",
      buffer: Buffer.from(zipSync(files)),
    });

    await page.goto("/");
    const list = await createNotebook(page, bookName);
    let dialog = await startImport(page, input(parts));
    await dialog.getByRole("button", { name: "导入", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText("缺少图片「小图」");
    expect(await currentNotes(page, title)).toHaveLength(0);
    await dialog
      .getByLabel("笔记文件")
      .setInputFiles(input({ ...parts, [relative]: image }));
    await dialog.getByRole("button", { name: "导入", exact: true }).click();
    await expect(dialog).toBeHidden();
    const group = list.getByRole("group", { name: `${bookName}条目` });
    const matchingNotes = group.getByRole("button", {
      name: title,
      exact: true,
    });
    await expect(matchingNotes).toHaveCount(2);

    const books = list.getByRole("navigation", { name: "笔记本" });
    const book = books.getByRole("button", { name: bookName, exact: true });
    await book.click({ button: "right" });
    await page.getByRole("menuitem", { name: "导出 PDF" }).click();
    const printDialog = page.getByRole("dialog", { name: "笔记本导出" });
    const missingImage = "**/local-api/v1/user/note-images/" + name;
    await page.route(missingImage, (route) =>
      route.fulfill({ status: 404, json: { detail: "验收：找不到图片" } }),
    );
    await printDialog.getByRole("button", { name: "确认" }).click();
    await expect(printDialog.getByRole("alert")).toContainText(
      `「${title}」中的图片「小图」`,
    );
    await page.unroute(missingImage);

    const holdPrint = Promise.withResolvers<void>();
    const intercepted = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    await page.route("**/exports/notebook.pdf", async (route) => {
      intercepted.resolve();
      await holdPrint.promise;
      await route.abort().catch(() => undefined);
      released.resolve();
    });
    try {
      await printDialog.getByRole("button", { name: "确认" }).click();
      await intercepted.promise;
      await printDialog
        .getByRole("button", { name: "取消", exact: true })
        .click();
      await expect(printDialog).toBeHidden();
    } finally {
      holdPrint.resolve();
      await released.promise;
      await page.unroute("**/exports/notebook.pdf");
    }
    await book.click({ button: "right" });
    const printRequest = page.waitForRequest("**/exports/notebook.pdf");
    const pdf = await exportFile(page, "导出 PDF");
    expect((await printRequest).postDataJSON().html).toMatch(
      /--formula-scale:\s*0\./,
    );
    expect(pdf.buffer.subarray(0, 5).toString()).toBe("%PDF-");
    expect(await readFile(pdf.path)).toEqual(pdf.buffer);
    await writeFile(testInfo.outputPath("笔记验收.pdf"), pdf.buffer);

    await book.click({ button: "right" });
    const bundle = await exportFile(page, "导出 Markdown");
    const exported = unzipSync(bundle.buffer);
    const manifest = JSON.parse(
      strFromU8(exported["solvemate-notes.json"]),
    ) as {
      notes: string[];
    };
    expect(manifest.notes).toHaveLength(2);
    expect(
      Object.keys(exported).filter((path) => path.startsWith("images/")),
    ).toEqual([relative]);
    expect(Buffer.from(exported[relative])).toEqual(image);
    expect(strFromU8(exported[manifest.notes[0]])).toBe(noteFile + sample);
    expect(strFromU8(exported[manifest.notes[1]])).toBe(noteFile + simple);

    await matchingNotes.nth(1).click({ button: "right" });
    const raw = await exportFile(page, "导出 Markdown");
    expect(raw.filename.endsWith(".md")).toBe(true);
    expect(raw.buffer.toString()).toBe(noteFile + simple);

    const target = `重新导入 ${token}`;
    if (process.env.SOLVEMATE_NOTE_IMPORT_TARGET)
      await page.goto(process.env.SOLVEMATE_NOTE_IMPORT_TARGET);
    const targetList = await createNotebook(page, target);
    dialog = await startImport(page, {
      name: "损坏.zip",
      mimeType: "application/zip",
      buffer: Buffer.from("invalid"),
    });
    await dialog.getByRole("button", { name: "导入", exact: true }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(dialog).toBeHidden();
    dialog = await startImport(page, {
      ...bundle,
      mimeType: "application/zip",
      name: bundle.filename,
    });
    await dialog.getByRole("button", { name: "导入", exact: true }).click();
    await expect(dialog).toBeHidden();
    const imported = targetList
      .getByRole("group", { name: `${target}条目` })
      .getByRole("button", { name: title, exact: true });
    await expect(imported).toHaveCount(2);
    await imported.first().click();
    const reader = page.getByRole("region", { name: "笔记阅读区" });
    await expect(reader.getByRole("img", { name: "小图" })).toBeVisible();
    await expect(reader.getByRole("img", { name: "大图" })).toBeVisible();
    await expect(reader.getByText(labels[0], { exact: false })).toBeVisible();
    await expect(reader.getByRole("table")).toContainText("表内内容");
    await expect(reader.locator(".katex")).toHaveCount(3);
    const records = await currentNotes(page, title);
    const importedRecord = records.find((record: { content: string }) =>
      record.content.includes("导出验收正文"),
    );
    expect(importedRecord.origins).toEqual([]);
    expect(importedRecord.sourceLabels).toEqual(labels);
    expect(importedRecord.content).not.toContain("solvemate-note:v1");

    await reader.getByRole("button", { name: "编辑笔记", exact: true }).click();
    const visual = reader.getByRole("textbox", {
      name: "笔记正文",
      exact: true,
    });
    await expect(visual.getByRole("img", { name: "小图" })).toBeVisible();
    await reader.getByRole("button", { name: "笔记显示选项" }).click();
    await page.getByRole("radio", { name: "Markdown", exact: true }).check();
    const source = reader.getByRole("textbox", { name: "Markdown 源码" });
    await source.press("ControlOrMeta+End");
    await page.keyboard.insertText("\n\n保存重开检查");
    await expect(source).toContainText("保存重开检查");
    await reader.getByRole("button", { name: "笔记显示选项" }).click();
    await page.getByRole("radio", { name: "可视化", exact: true }).check();
    await expect(visual).toContainText("保存重开检查");
    await reader.getByRole("button", { name: "保存", exact: true }).click();
    await expect(reader.getByRole("heading", { name: title })).toBeVisible();
    await page.reload();
    const reopenedList = await openNotebooks(page);
    await reopenedList
      .getByRole("button", { name: target, exact: true })
      .click();
    await reopenedList
      .getByRole("button", { name: title, exact: true })
      .first()
      .click();
    await expect(reader).toContainText("保存重开检查");
    await expect(reader.getByRole("img", { name: "大图" })).toBeVisible();
  });
});

test.describe("笔记页签草稿、未保存提示与排序移动", () => {
  test("NOTE-25 初始 SVM 笔记可视化编辑保存后保留图片、表格和公式", async ({
    page,
  }) => {
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "功能菜单" });
    await nav.getByRole("button", { name: "笔记", exact: true }).click();
    await page
      .getByRole("region", { name: "笔记列表" })
      .getByRole("button", { name: "未分类", exact: true })
      .click();
    const title = "支持向量机：从间隔到分类";
    await page
      .getByRole("region", { name: "笔记列表" })
      .getByRole("button", { name: title, exact: true })
      .click();
    const reader = page.getByRole("region", { name: "笔记阅读区" });
    const formulaCount = await reader.locator(".katex").count();
    expect(formulaCount).toBeGreaterThan(10);
    await expect(reader.locator("table")).toHaveCount(1);
    await reader
      .locator("img")
      .evaluate((image: HTMLImageElement) => image.decode());
    await reader.getByRole("button", { name: "编辑笔记", exact: true }).click();
    const editor = reader.locator("[contenteditable=true]");
    await expect(editor).toBeVisible();
    const marker = `笔记格式验收 ${Date.now()}`;
    await editor.locator("p").last().click({ clickCount: 3 });
    await editor.press("ArrowRight");
    await editor.pressSequentially(marker);
    await reader.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      reader.getByRole("button", { name: "编辑笔记", exact: true }),
    ).toBeVisible();
    await page.reload();
    await nav.getByRole("button", { name: "笔记", exact: true }).click();
    await nav.getByRole("button", { name: "笔记", exact: true }).click();
    await page
      .getByRole("region", { name: "笔记列表" })
      .getByRole("button", { name: title, exact: true })
      .click();
    await expect(reader).toContainText(marker);
    await expect(reader.locator(".katex")).toHaveCount(formulaCount);
    await expect(reader.locator("table")).toHaveCount(1);
    await expect(reader.locator("pre")).toHaveCount(1);
    await expect(reader.locator("input[type=checkbox]")).toHaveCount(4);
    await reader
      .locator("img")
      .evaluate((image: HTMLImageElement) => image.decode());
  });

  test("笔记直接显示列表，选择和关闭页签时保留草稿", async ({ page }) => {
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "功能菜单" });
    const notes = nav.getByRole("button", { name: "笔记", exact: true });
    const list = page.getByRole("region", { name: "笔记选择" });
    const picker = page.getByRole("dialog", { name: "笔记选择" });
    const draft = page
      .getByRole("region", { name: "聊天栏" })
      .locator("textarea");

    await notes.click();
    await expect(list.getByRole("region", { name: "笔记列表" })).toBeVisible();
    await expect(
      list.getByRole("button", { name: "未分类", exact: true }),
    ).toBeVisible();
    await expect(picker).toHaveCount(0);
    await expect(draft).toBeVisible();
    await expect(draft).toHaveValue("");

    const subjects = nav.getByRole("button", { name: "学科", exact: true });
    await subjects.click();
    await page.getByRole("button", { name: /高等数学示例教材/ }).click();
    const stamp = Date.now().toString(36);
    const firstNote = `页签测试笔记甲 ${stamp}`;
    const secondNote = `页签测试笔记乙 ${stamp}`;
    for (const title of [firstNote, secondNote]) {
      if ((await subjects.getAttribute("aria-pressed")) !== "true")
        await subjects.click();
      await page.getByRole("button", { name: "双向引用", exact: true }).click();
      await page.getByRole("button", { name: "记录笔记" }).click();
      const editor = page.getByRole("dialog", { name: "记录笔记" });
      await editor.getByLabel("标题").fill(title);
      await editor.getByLabel("正文").fill("正文内容。\n\n".repeat(180));
      await editor
        .getByRole("button", { name: "保存笔记", exact: true })
        .click();
      await expect(
        page.getByRole("heading", { name: title, exact: true }),
      ).toBeVisible();
    }

    const reader = page.getByRole("region", { name: "笔记阅读区" });
    const chat = page.getByRole("region", { name: "聊天栏" });
    const closeNote = (title: string) =>
      page
        .getByRole("button", { name: `关闭笔记：${title}`, exact: true })
        .click();
    await expect(
      chat.getByText(`笔记 · ${secondNote}`, { exact: true }),
    ).toBeVisible();
    await closeNote(secondNote);
    await expect(
      chat.getByText(`笔记 · ${firstNote}`, { exact: true }),
    ).toBeVisible();
    await closeNote(firstNote);
    await expect(list).toBeVisible();
    await expect(draft).toBeVisible();
    await expect(draft).toHaveValue("");
    await expect(chat.getByRole("tab")).toHaveCount(0);
    await expect(chat.getByText(/^笔记 · /)).toHaveCount(0);

    await list.getByRole("button", { name: firstNote, exact: true }).click();
    await page.getByRole("button", { name: "打开笔记", exact: true }).click();
    await picker.getByRole("button", { name: secondNote, exact: true }).click();
    await chat.getByRole("button", { name: "在聊天栏新建对话" }).click();
    await expect(chat.getByRole("tab", { selected: true })).toHaveText(
      /^新对话/,
    );
    await draft.fill("保留在笔记的草稿");
    await chat.getByRole("button", { name: /^关闭对话：新对话/ }).click();
    await expect(chat.getByRole("tab")).toHaveCount(0);
    await reader.getByRole("button", { name: "双向引用", exact: true }).click();
    const links = page.getByRole("dialog", { name: "双向引用" });
    await expect(
      links.getByRole("button", { name: /高等数学示例教材\s+第 \d+ 页/ }),
    ).toBeVisible();
    await links
      .getByRole("region", { name: "对话" })
      .getByRole("button", { name: /^新对话/ })
      .click();
    await expect(links).toHaveCount(0);
    await expect(
      reader.getByRole("heading", { name: secondNote }),
    ).toBeVisible();
    const noteViewport = reader.locator('[class*="noteViewport"]');
    await noteViewport.evaluate((element) => {
      element.scrollTop = 430;
    });
    await expect
      .poll(() => noteViewport.evaluate((element) => element.scrollTop))
      .toBe(430);
    await expect(draft).toHaveValue("保留在笔记的草稿");
    await nav.getByRole("button", { name: "对话", exact: true }).click();
    await notes.click();
    await expect(page.getByRole("heading", { name: secondNote })).toBeVisible();
    await expect
      .poll(() => noteViewport.evaluate((element) => element.scrollTop))
      .toBe(430);
    await expect(draft).toHaveValue("保留在笔记的草稿");

    await chat.getByRole("button", { name: /^关闭对话：新对话/ }).click();
    await expect(chat.getByRole("tab")).toHaveCount(0);
    await nav.getByRole("button", { name: "对话", exact: true }).click();
    await notes.click();
    await expect(chat.getByRole("tab")).toHaveCount(0);
    await reader.getByRole("button", { name: "双向引用", exact: true }).click();
    await links
      .getByRole("region", { name: "对话" })
      .getByRole("button", { name: /^新对话/ })
      .click();
    await expect(draft).toHaveValue("保留在笔记的草稿");

    await page.getByRole("button", { name: "打开笔记", exact: true }).click();
    await expect(picker).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await closeNote(secondNote);
    await expect(page.getByRole("heading", { name: firstNote })).toBeVisible();
    await closeNote(firstNote);
    await expect(list).toBeVisible();
    await expect(picker).toHaveCount(0);
    await expect(draft).toHaveValue("保留在笔记的草稿");
    await expect(chat.getByText(/^笔记 · /)).toHaveCount(0);
  });

  test("独立新建笔记并在离开编辑时处理未保存的内容", async ({ page }) => {
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "笔记", exact: true })
      .click();
    const list = page.getByRole("region", { name: "笔记列表" });
    const reader = page.locator('section[aria-label="笔记阅读区"]');
    const toolbar = reader.locator('header[aria-label="笔记页签"]');
    const picker = page.getByRole("dialog", { name: "笔记选择" });
    const tabs = reader.getByRole("group", { name: "已打开的笔记" });
    const title = reader.locator('input[aria-label="笔记标题"]');
    const body = reader.locator(
      '[contenteditable="true"][aria-label="笔记正文"]',
    );
    const confirmExit = page.getByRole("alertdialog", {
      name: "笔记有未保存的修改",
    });
    const bookName = `测试本 ${Date.now()}`;
    const pendingBook = `${bookName} 草稿`;
    const first = "独立笔记甲";
    const second = "独立笔记乙";

    await list.getByRole("button", { name: "新建笔记本", exact: true }).click();
    const bookDialog = page.getByRole("dialog", { name: "新建笔记本" });
    await bookDialog.getByRole("textbox", { name: "名称" }).fill(bookName);
    await bookDialog.getByRole("button", { name: "创建", exact: true }).click();
    await expect(
      list.getByRole("button", { name: bookName, exact: true }),
    ).toHaveAttribute("aria-pressed", "true");

    async function startNote(
      from: typeof list,
      target: string,
      newBook?: string,
    ) {
      await from.getByRole("button", { name: "新建笔记", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "新建笔记" });
      const destination = dialog.getByRole("combobox", { name: "笔记本" });
      await expect(destination).toHaveText(target);
      if (newBook) {
        await destination.click();
        await page.getByRole("option", { name: "新建笔记本" }).click();
        await dialog
          .getByRole("textbox", { name: "新笔记本名称" })
          .fill(newBook);
      }
      await dialog.getByRole("button", { name: "开始编辑" }).click();
      await expect(title).toBeFocused();
    }

    await startNote(list, bookName, pendingBook);
    await reader.getByRole("button", { name: "取消", exact: true }).click();
    await expect(list).toBeVisible();
    await expect(list.getByRole("button", { name: pendingBook })).toHaveCount(
      0,
    );
    await expect(
      list.getByRole("button", { name: bookName, exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await startNote(list, bookName);
    await title.fill(first);
    await body.fill("第一篇独立笔记的正文。");
    await toolbar.getByRole("button", { name: "保存", exact: true }).click();
    await expect(reader.getByRole("heading", { name: first })).toBeVisible();
    await toolbar.getByRole("button", { name: "编辑笔记" }).click();
    await expect(
      toolbar.getByRole("button", { name: "取消", exact: true }),
    ).toBeVisible();
    await expect(toolbar.getByRole("button", { name: "编辑笔记" })).toHaveCount(
      0,
    );
    await body.fill("这段正文已重新保存。");
    await toolbar.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      toolbar.getByRole("button", { name: "编辑笔记" }),
    ).toBeVisible();
    await expect(
      toolbar.getByRole("button", { name: "保存", exact: true }),
    ).toHaveCount(0);

    await reader.getByRole("button", { name: "打开笔记", exact: true }).click();
    await startNote(picker, bookName, pendingBook);
    await title.fill(second);
    await body.fill("第二篇独立笔记的正文。");
    await tabs.getByRole("button", { name: first, exact: true }).click();
    await expect(confirmExit).toContainText(second);
    await confirmExit.getByRole("button", { name: "继续编辑" }).click();
    await expect(title).toHaveValue(second);

    let rejectSave = true;
    await page.route("**/local-api/v1/user/records", async (route) => {
      if (
        rejectSave &&
        route.request().method() === "PUT" &&
        route.request().postData()?.includes(second)
      ) {
        rejectSave = false;
        await route.fulfill({
          status: 503,
          json: { detail: "暂时无法保存测试笔记" },
        });
      } else {
        await route.continue();
      }
    });
    await tabs.getByRole("button", { name: first, exact: true }).click();
    await confirmExit.getByRole("button", { name: "保存并切换" }).click();
    await expect(confirmExit.getByRole("alert")).toBeVisible();
    await expect(title).toHaveValue(second);
    await expect(body).toHaveText("第二篇独立笔记的正文。");
    await confirmExit.getByRole("button", { name: "保存并切换" }).click();
    await expect(reader.getByRole("heading", { name: first })).toBeVisible();
    await expect(
      reader.getByRole("button", { name: "保存", exact: true }),
    ).toHaveCount(0);

    await tabs.getByRole("button", { name: second, exact: true }).click();
    await reader.getByRole("button", { name: "编辑笔记" }).click();
    await title.fill("这次修改应放弃");
    await tabs
      .getByRole("button", { name: `关闭笔记：${second}`, exact: true })
      .click();
    await confirmExit.getByRole("button", { name: "放弃并关闭" }).click();
    await expect(reader.getByRole("heading", { name: first })).toBeVisible();
    await reader.getByRole("button", { name: "打开笔记", exact: true }).click();
    await picker
      .getByRole("button", { name: pendingBook, exact: true })
      .click();
    await picker.getByRole("button", { name: second, exact: true }).click();
    await expect(reader.getByRole("heading", { name: second })).toBeVisible();

    await reader.getByRole("button", { name: "编辑笔记" }).click();
    await title.fill("保存后关闭的笔记");
    await tabs
      .getByRole("button", { name: `关闭笔记：${second}`, exact: true })
      .click();
    await confirmExit.getByRole("button", { name: "保存并关闭" }).click();
    await expect(reader.getByRole("heading", { name: first })).toBeVisible();
    await tabs
      .getByRole("button", { name: `关闭笔记：${first}`, exact: true })
      .click();
    await expect(
      list.getByRole("button", { name: "保存后关闭的笔记", exact: true }),
    ).toBeVisible();
    await page.reload();
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "笔记", exact: true })
      .click();
    await expect(
      list.getByRole("button", { name: pendingBook, exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      list.getByRole("button", { name: "保存后关闭的笔记", exact: true }),
    ).toBeVisible();
  });

  test("上下拖动笔记本和笔记、跨笔记本移动后，刷新保留顺序和归属", async ({
    page,
  }) => {
    await page.goto("/");
    const notes = page.getByRole("button", { name: "笔记", exact: true });
    await notes.click();
    const books = page.getByRole("navigation", { name: "笔记本" });
    const stamp = Date.now();
    const book = `排序验收 ${stamp}`;
    const firstNote = `排序甲 ${stamp}`;
    const secondNote = `排序乙 ${stamp}`;
    await books.getByRole("button", { name: "新建笔记本" }).click();
    const createBook = page.getByRole("dialog", { name: "新建笔记本" });
    await createBook.getByRole("textbox", { name: "名称" }).fill(book);
    await createBook.getByRole("button", { name: "创建", exact: true }).click();
    const bookButton = books.getByRole("button", { name: book, exact: true });
    await expect(bookButton).toHaveAttribute("aria-pressed", "true");
    const list = page.getByRole("group", { name: `${book}条目`, exact: true });
    const reader = page.getByRole("region", { name: "笔记阅读区" });
    for (const title of [firstNote, secondNote]) {
      await list.getByRole("button", { name: "新建笔记" }).click();
      await page
        .getByRole("dialog", { name: "新建笔记" })
        .getByRole("button", { name: "开始编辑" })
        .click();
      await reader.getByRole("textbox", { name: "笔记标题" }).fill(title);
      await reader
        .locator('[contenteditable="true"][aria-label="笔记正文"]')
        .fill("测试正文");
      await reader.getByRole("button", { name: "保存", exact: true }).click();
      await expect(
        reader.getByRole("heading", { name: title, exact: true }),
      ).toBeVisible();
      await reader
        .getByRole("button", { name: `关闭笔记：${title}`, exact: true })
        .click();
    }
    const preview = page.locator("[data-reorder-preview]");
    const bookRows = books.locator("[data-reorder-id]");
    const firstBookButton = bookRows.locator("> button[aria-pressed]").first();
    const firstBookTitle = await firstBookButton.getAttribute("aria-label");
    if (!firstBookTitle) throw new Error("未找到第一个笔记本");
    const bookHandle = (name: string) =>
      books.getByRole("button", { name: `调整顺序：${name}`, exact: true });
    const noteButton = (name: string) =>
      list.getByRole("button", { name, exact: true });
    async function drag(
      source: import("@playwright/test").Locator,
      target: import("@playwright/test").Locator,
      edge?: "before" | "after",
    ) {
      const from = (await source.boundingBox())!;
      const to = (await target.boundingBox())!;
      await page.mouse.move(
        from.x + Math.min(70, from.width / 2),
        from.y + from.height / 2,
      );
      await page.mouse.down();
      await page.mouse.move(
        to.x + Math.min(70, to.width / 2),
        edge === "before"
          ? to.y + 2
          : edge === "after"
            ? to.y + to.height - 2
            : to.y + to.height / 2,
        { steps: 12 },
      );
      await expect(preview).toBeVisible();
      if (edge) await expect(target).toHaveAttribute("data-drop-edge", edge);
      else await expect(target).toHaveAttribute("data-move-active", "true");
      await page.mouse.up();
      await expect(preview).toHaveCount(0);
    }
    await drag(
      bookHandle(book),
      bookHandle(firstBookTitle).locator(".."),
      "before",
    );
    await expect(firstBookButton).toHaveAttribute("aria-label", book);
    await drag(
      noteButton(firstNote),
      noteButton(secondNote).locator(".."),
      "before",
    );
    const noteButtons = list.locator(
      "[data-reorder-id] > button[aria-pressed]",
    );
    await expect(noteButtons.first()).toHaveAttribute("aria-label", firstNote);
    await drag(
      noteButton(firstNote),
      noteButton(secondNote).locator(".."),
      "after",
    );
    await expect(noteButtons.first()).toHaveAttribute("aria-label", secondNote);
    await page.reload();
    await notes.click();
    await expect(firstBookButton).toHaveAttribute("aria-label", book);
    await expect(bookButton).toHaveAttribute("aria-pressed", "true");
    await expect(noteButtons.first()).toHaveAttribute("aria-label", secondNote);

    // 拖到其他笔记本是移动；重开后原列表和目标列表应同时保持正确归属。
    const destination = books
      .getByRole("button", { name: firstBookTitle, exact: true })
      .locator("..");
    await drag(noteButton(firstNote), destination);
    await expect(noteButtons).toHaveCount(1);
    await page.reload();
    await notes.click();
    await expect(noteButton(firstNote)).toHaveCount(0);
    await books
      .getByRole("button", { name: firstBookTitle, exact: true })
      .click();
    await expect(
      page
        .getByRole("group", { name: `${firstBookTitle}条目`, exact: true })
        .getByRole("button", { name: firstNote, exact: true }),
    ).toBeVisible();
  });
});

test.describe("笔记本名称校验与未分类保护", () => {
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

  test("笔记本名称校验，“未分类”不可改名或删除（NOTE-01~06）", async ({
    page,
  }) => {
    await page.goto("/");
    await openFeature(page, "笔记");
    const books = page.getByRole("navigation", { name: "笔记本" });
    const dialog = page.getByRole("dialog", { name: "新建笔记本" });
    const name = dialog.getByRole("textbox", { name: "名称" });
    const create = dialog.getByRole("button", { name: "创建", exact: true });
    const book = unique("校验本");

    await books.getByRole("button", { name: "新建笔记本" }).click();
    await expect(create).toBeDisabled();
    await name.fill("  ");
    await expect(create).toBeDisabled();
    await name.fill(book);
    await create.click();
    await expect(dialog).toHaveCount(0);
    const row = books.getByRole("button", { name: book, exact: true });
    await expect(row).toHaveAttribute("aria-pressed", "true");

    await books.getByRole("button", { name: "新建笔记本" }).click();
    await name.fill(book.toUpperCase());
    await create.click();
    await expect(dialog.getByRole("alert")).toHaveText(
      "已有同名笔记本，请使用其他名称。",
    );
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(dialog).toHaveCount(0);

    await books
      .getByRole("button", { name: "未分类", exact: true })
      .click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "重命名" }),
    ).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByRole("menuitem", { name: "删除" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await page.keyboard.press("Escape");

    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "删除" }).click();
    const remove = page.getByRole("alertdialog", { name: "删除笔记本" });
    await expect(remove).toBeVisible();
    await remove.getByRole("button", { name: "取消", exact: true }).click();
    await expect(row).toBeVisible();

    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "删除" }).click();
    await remove.getByRole("button", { name: /删除/ }).last().click();
    await expect(row).toHaveCount(0);
  });
});

test.describe("笔记本删除策略、笔记标签管理与多篇合并", () => {
  // 网页版与安装版共用；对象名称带唯一后缀，不依赖空数据目录。
  test.skip(!writableInstance, "需要 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据");

  const headers = {
    "X-SolveMate-Client": "web",
    Origin: origin,
  };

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
  }

  async function state(page: Page) {
    return (
      await (
        await page.request.get("/local-api/v1/user/state", { headers })
      ).json()
    ).value as AppData;
  }

  async function notes(page: Page) {
    const tag = randomUUID().slice(0, 8);
    let book!: NonNullable<AppData["noteLibrary"]>["notebooks"][number];
    let entries!: NonNullable<AppData["noteLibrary"]>["notes"];
    await seed(page, (next) => {
      book = {
        ...next.noteLibrary!.notebooks[0],
        id: randomUUID(),
        title: `桌面专用笔记本 ${tag}`,
      };
      const template = next.noteLibrary!.notes[0];
      entries = ["桌面笔记甲", "桌面笔记乙"].map((title) => ({
        ...template,
        id: randomUUID(),
        title: `${title} ${tag}`,
        notebookId: book.id,
        content: `${title} ${tag} 正文`,
        tagIds: [],
      }));
      next.noteLibrary!.notebooks.push(book);
      next.noteLibrary!.notes.push(...entries);
    });
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "笔记", exact: true })
      .click();
    const list = page.getByRole("region", { name: "笔记列表" });
    await list.getByRole("button", { name: book.title, exact: true }).click();
    return { book, entries, list, tag };
  }

  for (const removeNotes of [false, true])
    test(`DN-MAN-${removeNotes ? "02" : "01"} 删除有内容的笔记本，${removeNotes ? "一并删除" : "移入未分类"}后重开`, async ({
      page,
    }) => {
      const { book, entries, list } = await notes(page);
      await list
        .getByRole("button", { name: book.title, exact: true })
        .click({ button: "right" });
      await page.getByRole("menuitem", { name: "删除", exact: true }).click();
      const dialog = page.getByRole("alertdialog", {
        name: "删除笔记本",
        exact: true,
      });
      await dialog
        .getByRole("radio", {
          name: removeNotes
            ? "是，删除其中所有笔记"
            : "否，将笔记移入“未分类”笔记本",
          exact: true,
        })
        .check();
      await dialog
        .getByRole("button", { name: "确认删除", exact: true })
        .click();
      await expect(dialog).toBeHidden();
      const result = await state(page);
      expect(
        result.noteLibrary!.notebooks.some((value) => value.id === book.id),
      ).toBe(false);
      for (const original of entries) {
        const current = result.noteLibrary!.notes.find(
          (value) => value.id === original.id,
        );
        if (removeNotes) expect(current).toBeUndefined();
        else
          expect(current).toMatchObject({
            id: original.id,
            content: original.content,
            origins: original.origins,
            tagIds: original.tagIds,
            notebookId: "notebook-unclassified",
          });
      }
      await page.reload();
      expect((await state(page)).noteLibrary).toEqual(result.noteLibrary);
    });

  test("DN-MAN-03 笔记自定义标签添加移除、重命名、删除取消和确认", async ({
    page,
  }) => {
    const { entries, list, tag } = await notes(page);
    const label = `桌面标签 ${tag}`;
    const renamedTitle = `更名后的桌面笔记 ${tag}`;
    const row = list.getByRole("button", {
      name: entries[0].title,
      exact: true,
    });
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "添加标签", exact: true }).click();
    const tags = page.getByRole("dialog", { name: "笔记标签", exact: true });
    await tags.getByLabel("新标签", { exact: true }).fill(label);
    await tags.getByRole("button", { name: "添加", exact: true }).click();
    await tags.getByRole("button", { name: "保存", exact: true }).click();
    await expect(tags).toBeHidden();
    let saved = (await state(page)).noteLibrary!.notes.find(
      (value) => value.id === entries[0].id,
    )!;
    expect(saved.tagIds).toHaveLength(1);
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "添加标签", exact: true }).click();
    await tags.getByRole("checkbox", { name: label, exact: true }).uncheck();
    await tags.getByRole("button", { name: "保存", exact: true }).click();
    await expect(tags).toBeHidden();
    saved = (await state(page)).noteLibrary!.notes.find(
      (value) => value.id === entries[0].id,
    )!;
    expect(saved.tagIds).toEqual([]);
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "重命名", exact: true }).click();
    const rename = page.getByRole("dialog", {
      name: "重命名笔记",
      exact: true,
    });
    await rename.getByRole("textbox").fill(renamedTitle);
    await rename.getByRole("button", { name: "保存", exact: true }).click();
    const renamed = list.getByRole("button", {
      name: renamedTitle,
      exact: true,
    });
    await expect(renamed).toBeVisible();
    for (const action of ["取消", "确认删除"]) {
      await renamed.click({ button: "right" });
      await page.getByRole("menuitem", { name: "删除", exact: true }).click();
      await page
        .getByRole("alertdialog", { name: "删除笔记", exact: true })
        .getByRole("button", { name: action, exact: true })
        .click();
      await expect(renamed).toHaveCount(action === "取消" ? 1 : 0);
    }
  });

  test("DN-MAN-04 笔记多选至少两篇才可合并，正文和来源保留", async ({
    page,
  }) => {
    const { entries, list } = await notes(page);
    await list.getByRole("button", { name: /^多选/ }).click();
    const choices = list.getByRole("checkbox");
    await choices.first().check();
    await expect(
      list.getByRole("button", { name: "合并", exact: true }),
    ).toBeDisabled();
    await choices.nth(1).check();
    await list.getByRole("button", { name: "合并", exact: true }).click();
    const merge = page.getByRole("dialog", { name: "合并笔记", exact: true });
    await merge.getByRole("button", { name: "确认合并", exact: true }).click();
    await expect(merge).toBeHidden();
    const result = (await state(page)).noteLibrary!.notes.filter((value) =>
      entries.some((entry) => entry.id === value.id),
    );
    expect(result).toHaveLength(1);
    for (const entry of entries)
      expect(result[0].content).toContain(entry.content);
    expect(result[0].origins).toEqual(entries[0].origins);
  });
});

test.describe("笔记直接拖拽排序、跨本移动与自动滚动", () => {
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

  test("笔记直接拖动可排序和换笔记本，取消及失败保留原件，单击仍打开", async ({
    page,
  }) => {
    const t = await setup(page);
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "笔记", exact: true })
      .click();
    const library = page.getByRole("region", { name: "笔记列表" });
    await library
      .getByRole("button", { name: "拖动笔记本甲", exact: true })
      .click();
    const row = library.locator('[data-reorder-id="drag-note-a"]');
    const target = library.locator('[data-move-destination="drag-book-b"]');
    const original = structuredClone(
      t.state().noteLibrary!.notes.find((n) => n.id === "drag-note-a")!,
    );
    await lift(
      page,
      row.getByRole("button", { name: "拖动笔记一", exact: true }),
    );
    await destination(page, target);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(page.locator("[data-reorder-preview]")).toHaveCount(0);
    expect(
      t.state().noteLibrary!.notes.find((n) => n.id === original.id),
    ).toEqual(original);

    // 在列表内部拖到另一条之前，只排序，不打开阅读页。
    await lift(
      page,
      row.getByRole("button", { name: "拖动笔记一", exact: true }),
    );
    const other = library.locator('[data-reorder-id="drag-note-b"]');
    const box = (await other.boundingBox())!;
    await page.mouse.move(box.x + 70, box.y + 2, { steps: 10 });
    await expect(other).toHaveAttribute("data-drop-edge", "before");
    await page.mouse.up();
    await expect(library).toBeVisible();
    await expect(
      library
        .locator('[data-reorder-scope="drag-book-a"] > [data-reorder-id]')
        .first(),
    ).toHaveAttribute("data-reorder-id", original.id);

    t.reject(true);
    await lift(
      page,
      row.getByRole("button", { name: "拖动笔记一", exact: true }),
    );
    await destination(page, target);
    await page.mouse.up();
    await expect(library.getByRole("alert")).toContainText("移动失败");
    await expect(row).toBeVisible();
    t.reject(false);
    await lift(
      page,
      row.getByRole("button", { name: "拖动笔记一", exact: true }),
    );
    await destination(page, target);
    await page.screenshot({ path: test.info().outputPath("note-moving.png") });
    await page.mouse.up();
    await expect(row).toHaveCount(0);
    await library
      .getByRole("button", { name: "拖动笔记本乙", exact: true })
      .click();
    await expect(row).toBeVisible();
    const moved = t
      .state()
      .noteLibrary!.notes.find((n) => n.id === original.id)!;
    expect(moved.content).toBe(original.content);
    expect(moved.origins).toEqual(original.origins);
    expect(moved.notebookId).toBe("drag-book-b");
    // 只有一篇笔记也可直接拖入未分类。
    await lift(
      page,
      row.getByRole("button", { name: "拖动笔记一", exact: true }),
    );
    await destination(
      page,
      library.locator(`[data-move-destination="${unclassifiedNotebookId}"]`),
    );
    await page.mouse.up();
    await library.getByRole("button", { name: "未分类", exact: true }).click();
    await row.getByRole("button", { name: "拖动笔记一", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "编辑笔记", exact: true }),
    ).toBeVisible();
  });

  test("小窗口拖动时分类栏自动滚动，移到空白处取消而不丢失笔记", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 650 });
    const t = await setup(page, 25);
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "笔记", exact: true })
      .click();
    const library = page.getByRole("region", { name: "笔记列表" });
    await library
      .getByRole("button", { name: "拖动笔记本甲", exact: true })
      .click();
    const row = library.locator('[data-reorder-id="drag-note-a"]');
    await lift(
      page,
      row.getByRole("button", { name: "拖动笔记一", exact: true }),
    );
    await page.mouse.move(1090, 10);
    await page.mouse.up();
    await expect(row).toBeVisible();
    expect(t.moves()).toBe(0);
    await lift(
      page,
      row.getByRole("button", { name: "拖动笔记一", exact: true }),
    );
    const sidebar = library.locator(
      '[aria-label="笔记本"][data-reorder-scroll]',
    );
    const rect = (await sidebar.boundingBox())!;
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height - 8, {
      steps: 10,
    });
    await expect
      .poll(() => sidebar.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(100);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect(t.moves()).toBe(0);
    await expect(row).toBeVisible();
    await expect(page.locator("[data-reorder-preview]")).toHaveCount(0);
  });
});

test.describe("笔记空正文保存、多窗口冲突保护与真实 PDF 导出", () => {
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

  async function unclassifiedNotes(page: Page) {
    await nav(page, "笔记");
    const list = page.getByRole("region", { name: "笔记列表" });
    await list.getByRole("button", { name: "未分类", exact: true }).click();
    return list;
  }

  async function openNote(page: Page, title: string, id?: string) {
    const list = await unclassifiedNotes(page);
    const entry = id ? list.locator(`[data-reorder-id="${id}"]`) : list;
    await entry.getByRole("button", { name: title, exact: true }).click();
  }

  async function nav(page: Page, name: string) {
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name, exact: true })
      .click();
  }

  test("DN-EXTRA-03 已有笔记清空正文后可以保存、重开并继续编辑", async ({
    page,
  }) => {
    const title = `空正文校验 ${tag()}`;
    await addNote(page, title, "待清空的笔记正文。");
    await page.goto("/");
    await openNote(page, title);
    const reader = page.getByRole("region", {
      name: "笔记阅读区",
      exact: true,
    });
    await reader.getByRole("button", { name: "编辑笔记", exact: true }).click();
    const body = reader.getByRole("textbox", { name: "笔记正文", exact: true });
    await body.locator("[data-slate-leaf]").first().click();
    await body.press("ControlOrMeta+A");
    await body.press("Backspace");
    await reader.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      reader.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    const snapshot = await fetchInitializedState(page, headers);
    expect(
      snapshot.value.noteLibrary.notes.find(
        (note: { title: string }) => note.title === title,
      ).content,
    ).toBe("");
    await page.reload();
    await openNote(page, title);
    await expect(
      reader.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    await reader.getByRole("button", { name: "编辑笔记", exact: true }).click();
    await body.fill("恢复后的正文");
    await reader.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      reader.getByRole("button", { name: "编辑笔记", exact: true }),
    ).toBeVisible();
    await expect(reader).toContainText("恢复后的正文");
  });

  test("NOTE-11 标题和正文均可留空，复用正文生成标题并保存离开", async ({
    page,
  }) => {
    await page.goto("/");
    const list = await unclassifiedNotes(page);
    await list.getByRole("button", { name: "新建笔记", exact: true }).click();
    await page
      .getByRole("dialog", { name: "新建笔记", exact: true })
      .getByRole("button", { name: "开始编辑" })
      .click();
    const reader = page.getByRole("region", {
      name: "笔记阅读区",
      exact: true,
    });
    const title = reader.getByRole("textbox", {
      name: "笔记标题",
      exact: true,
    });
    const name = `标题保存 ${tag()}`;
    const save = reader.getByRole("button", { name: "保存", exact: true });
    await title.fill(name);
    let rejectSave = true;
    await page.route("**/local-api/v1/user/records", async (route) => {
      if (
        rejectSave &&
        route.request().method() === "PUT" &&
        route.request().postData()?.includes(name)
      ) {
        rejectSave = false;
        await route.fulfill({
          status: 503,
          json: { detail: "暂时无法保存测试笔记" },
        });
      } else await route.continue();
    });
    await save.click();
    await expect(reader.getByRole("alert")).toBeVisible();
    await expect(title).toHaveValue(name);
    const failed = await fetchInitializedState(page, headers);
    expect(
      failed.value.noteLibrary.notes.some(
        (note: { title: string }) => note.title === name,
      ),
    ).toBe(false);
    await save.click();
    await expect(
      reader.getByRole("heading", { name, exact: true }),
    ).toBeVisible();
    let snapshot = await fetchInitializedState(page, headers);
    const created = snapshot.value.noteLibrary.notes.filter(
      (note: { title: string }) => note.title === name,
    );
    expect(created).toHaveLength(1);
    const original = created[0];
    expect(original.content).toBe("");
    await reader.getByRole("button", { name: "编辑笔记", exact: true }).click();
    const renamed = name + " 离开";
    await title.fill(renamed);
    await nav(page, "对话");
    const exit = page.getByRole("alertdialog", { name: "笔记有未保存的修改" });
    await exit.getByRole("button", { name: "保存并离开", exact: true }).click();
    await expect(exit).toBeHidden();
    await page.reload();
    await openNote(page, renamed);
    await expect(
      reader.getByRole("heading", { name: renamed, exact: true }),
    ).toBeVisible();
    await reader.getByRole("button", { name: "编辑笔记", exact: true }).click();
    await reader.getByRole("button", { name: "笔记显示选项" }).click();
    await page.getByRole("radio", { name: "Markdown", exact: true }).check();
    const source = reader.getByRole("textbox", {
      name: "Markdown 源码",
      exact: true,
    });
    await source.fill(" \n\t");
    await title.fill(" ");
    await save.click();
    await expect(
      reader.getByRole("heading", { name: "未命名笔记", exact: true }),
    ).toBeVisible();
    snapshot = await fetchInitializedState(page, headers);
    const saved = snapshot.value.noteLibrary.notes.filter(
      (note: { id: string }) => note.id === original.id,
    );
    expect(saved).toHaveLength(1);
    expect(saved[0].title).toBe("未命名笔记");
    expect(saved[0].content.trim()).toBe("");
    await reader.getByRole("button", { name: "编辑笔记", exact: true }).click();
    await reader.getByRole("button", { name: "笔记显示选项" }).click();
    await page.getByRole("radio", { name: "Markdown", exact: true }).check();
    await title.fill("");
    await source.fill("# 正文生成的标题\n\n正文继续保留。");
    await save.click();
    await expect(
      reader
        .locator("article > header")
        .getByRole("heading", { name: "正文生成的标题", exact: true }),
    ).toBeVisible();
    await page.reload();
    await openNote(page, "正文生成的标题", original.id);
    await expect(reader).toContainText("正文继续保留。");
    const beforeBlank = new Set(
      snapshot.value.noteLibrary.notes.map((note: { id: string }) => note.id),
    );
    await reader.getByRole("button", { name: "打开笔记", exact: true }).click();
    await page
      .getByRole("dialog", { name: "笔记选择", exact: true })
      .getByRole("button", { name: "新建笔记", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "新建笔记", exact: true })
      .getByRole("button", { name: "开始编辑", exact: true })
      .click();
    await save.click();
    await expect(
      reader.getByRole("heading", { name: "未命名笔记", exact: true }),
    ).toBeVisible();
    snapshot = await fetchInitializedState(page, headers);
    const blank = snapshot.value.noteLibrary.notes.find(
      (note: { title: string; id: string }) =>
        note.title === "未命名笔记" && !beforeBlank.has(note.id),
    );
    expect(blank).toMatchObject({ content: "", revision: 1 });
    await page.reload();
    await openNote(page, "未命名笔记", blank.id);
    await expect(
      reader.getByRole("heading", { name: "未命名笔记", exact: true }),
    ).toBeVisible();
    snapshot = await fetchInitializedState(page, headers);
    expect(
      snapshot.value.noteLibrary.notes.filter(
        (note: { id: string }) => note.id === blank.id,
      ),
    ).toHaveLength(1);
  });

  test("NOTE-30 连点保存并在写入期间切换和关闭，不丢草稿或重复创建", async ({
    page,
  }) => {
    await page.goto("/");
    const list = await unclassifiedNotes(page);
    await list.getByRole("button", { name: "新建笔记", exact: true }).click();
    await page
      .getByRole("dialog", { name: "新建笔记" })
      .getByRole("button", { name: "开始编辑" })
      .click();
    const reader = page.getByRole("region", {
      name: "笔记阅读区",
      exact: true,
    });
    const name = `保存连点 ${tag()}`;
    const title = reader.getByRole("textbox", {
      name: "笔记标题",
      exact: true,
    });
    await title.fill(name);
    await reader
      .getByRole("textbox", { name: "笔记正文", exact: true })
      .fill("保存前最后输入");
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let writes = 0;
    await page.route("**/local-api/v1/user/records", async (route) => {
      if (
        route.request().method() === "PUT" &&
        route.request().postData()?.includes(name)
      ) {
        writes++;
        await blocked;
      }
      await route.continue();
    });
    try {
      const bounds = (await reader
        .getByRole("button", { name: "保存", exact: true })
        .boundingBox())!;
      await page.mouse.dblclick(
        bounds.x + bounds.width / 2,
        bounds.y + bounds.height / 2,
      );
      await expect.poll(() => writes).toBe(1);
      await expect(
        reader.getByRole("button", { name: "保存中…", exact: true }),
      ).toBeDisabled();
      await nav(page, "对话");
      await reader
        .getByRole("button", { name: `关闭笔记：${name}`, exact: true })
        .click();
      await expect(title).toHaveValue(name);
      await expect(
        page.getByRole("alertdialog", { name: "笔记有未保存的修改" }),
      ).toHaveCount(0);
    } finally {
      release();
    }
    await expect(
      reader.getByRole("heading", { name, exact: true }),
    ).toBeVisible();
    const snapshot = await fetchInitializedState(page, headers);
    const saved = snapshot.value.noteLibrary.notes.filter(
      (note: { title: string }) => note.title === name,
    );
    expect(writes).toBe(1);
    expect(saved).toHaveLength(1);
    expect(saved[0].content.trim()).toBe("保存前最后输入");
    expect(saved[0].revision).toBe(1);
  });

  test("NOTE-31 清空后取消保留原文，保存失败后继续编辑只保存最新输入", async ({
    page,
  }) => {
    const name = `取消与重试 ${tag()}`;
    await addNote(page, name, "原始正文");
    await page.goto("/");
    await openNote(page, name);
    const reader = page.getByRole("region", {
      name: "笔记阅读区",
      exact: true,
    });
    const title = reader.getByRole("textbox", {
      name: "笔记标题",
      exact: true,
    });
    const body = reader.getByRole("textbox", { name: "笔记正文", exact: true });
    const edit = reader.getByRole("button", { name: "编辑笔记", exact: true });
    await edit.click();
    await title.fill("");
    await body.fill("");
    await reader.getByRole("button", { name: "取消", exact: true }).click();
    const exit = page.getByRole("alertdialog", { name: "笔记有未保存的修改" });
    await exit.getByRole("button", { name: "继续编辑", exact: true }).click();
    await expect(title).toHaveValue("");
    await expect(body).not.toContainText("原始正文");
    await reader.getByRole("button", { name: "取消", exact: true }).click();
    await exit.getByRole("button", { name: "放弃修改", exact: true }).click();
    await expect(reader).toContainText("原始正文");
    const before = await fetchInitializedState(page, headers);
    const original = before.value.noteLibrary.notes.find(
      (note: { title: string }) => note.title === name,
    );
    await edit.click();
    await body.fill("不应在重试时保存这段旧草稿");
    let reject = true;
    await page.route("**/local-api/v1/user/records", async (route) => {
      if (
        reject &&
        route.request().method() === "PUT" &&
        route.request().postData()?.includes(original.id)
      ) {
        reject = false;
        await route.fulfill({ status: 503, json: { detail: "测试写入失败" } });
      } else await route.continue();
    });
    await nav(page, "对话");
    await exit.getByRole("button", { name: "保存并离开", exact: true }).click();
    await expect(exit.getByRole("alert")).toBeVisible();
    await exit.getByRole("button", { name: "继续编辑", exact: true }).click();
    await title.fill("");
    await body.fill("重试前重新输入的正文");
    await nav(page, "对话");
    await exit.getByRole("button", { name: "保存并离开", exact: true }).click();
    await expect(exit).toBeHidden();
    await page.reload();
    await openNote(page, "重试前重新输入的正文", original.id);
    const after = await fetchInitializedState(page, headers);
    expect(
      after.value.noteLibrary.notes.find(
        (note: { id: string }) => note.id === original.id,
      ),
    ).toMatchObject({
      title: "重试前重新输入的正文",
      revision: original.revision + 1,
    });
    expect(
      after.value.noteLibrary.notes
        .find((note: { id: string }) => note.id === original.id)
        .content.trim(),
    ).toBe("重试前重新输入的正文");
  });

  for (const editing of [false, true]) {
    for (const changed of [false, true]) {
      test(`NOTE-32 ${editing ? "编辑" : "新建"}笔记丢失回执后${changed ? "清空草稿并在确认失败后重试" : "直接重试"}，确认结果且不重复写入`, async ({
        page,
      }, info) => {
        const name = `回执丢失 ${tag()}`;
        if (editing) await addNote(page, name, "修改前的正文");
        await page.goto("/");
        if (editing) await openNote(page, name);
        else {
          const list = await unclassifiedNotes(page);
          await list
            .getByRole("button", { name: "新建笔记", exact: true })
            .click();
          await page
            .getByRole("dialog", { name: "新建笔记" })
            .getByRole("button", { name: "开始编辑" })
            .click();
        }
        const reader = page.getByRole("region", {
          name: "笔记阅读区",
          exact: true,
        });
        if (editing) {
          await reader
            .getByRole("button", { name: "编辑笔记", exact: true })
            .click();
          await reader
            .getByRole("textbox", { name: "笔记正文", exact: true })
            .fill("修改后的正文");
        }
        await reader
          .getByRole("textbox", { name: "笔记标题", exact: true })
          .fill(name);
        let loseReply = true;
        const attempts: unknown[] = [];
        const windows: (string | null)[] = [];
        await page.route("**/local-api/v1/user/records", async (route) => {
          if (
            route.request().method() === "PUT" &&
            route.request().postData()?.includes(name)
          ) {
            windows.push(
              await route.request().headerValue("x-solvemate-window"),
            );
            attempts.push(
              route
                .request()
                .postDataJSON()
                .changes.filter(
                  (change: { kind: string }) => change.kind === "notes",
                ),
            );
          }
          if (
            loseReply &&
            route.request().method() === "PUT" &&
            route.request().postData()?.includes(name)
          ) {
            loseReply = false;
            const response = await route.fetch();
            expect(response.ok()).toBe(true);
            await route.abort("failed");
          } else await route.continue();
        });
        const save = reader.getByRole("button", { name: "保存", exact: true });
        await save.click();
        await expect(reader.getByRole("alert")).toBeVisible();
        const before = await fetchInitializedState(page, headers);
        const saved = before.value.noteLibrary.notes.filter(
          (note: { title: string }) => note.title === name,
        );
        expect(saved).toHaveLength(1);
        const expectedTitle = changed ? "未命名笔记" : name;
        if (changed) {
          await reader
            .getByRole("textbox", { name: "笔记标题", exact: true })
            .fill("");
          await reader
            .getByRole("textbox", { name: "笔记正文", exact: true })
            .fill("");
          let rejectRead = true;
          await page.route("**/local-api/v1/user/records?*", async (route) => {
            if (rejectRead) {
              rejectRead = false;
              await route.fulfill({
                status: 503,
                json: { detail: "测试确认失败" },
              });
            } else await route.continue();
          });
          await save.click();
          await expect(reader.getByRole("alert")).toContainText("测试确认失败");
          await expect(
            reader.getByRole("textbox", { name: "笔记标题", exact: true }),
          ).toHaveValue("");
          const retained = await fetchInitializedState(page, headers);
          expect(
            retained.value.noteLibrary.notes.find(
              (note: { id: string }) => note.id === saved[0].id,
            ),
          ).toEqual(saved[0]);
        }
        try {
          await save.click();
          await expect(
            reader.getByRole("heading", { name: expectedTitle, exact: true }),
          ).toBeVisible();
        } finally {
          await info.attach("note-save-attempts", {
            body: JSON.stringify(attempts, null, 2),
            contentType: "application/json",
          });
        }
        // 首次写入和回执丢失后的重试都必须由同一窗口持有编辑权。
        expect(windows[0]).toBeTruthy();
        expect(new Set(windows).size).toBe(1);
        await page.reload();
        await openNote(page, expectedTitle, saved[0].id);
        const after = await fetchInitializedState(page, headers);
        const reopened = after.value.noteLibrary.notes.filter(
          (note: { id: string }) => note.id === saved[0].id,
        );
        expect(reopened).toHaveLength(1);
        if (changed)
          expect(reopened[0]).toMatchObject({
            title: "未命名笔记",
            content: "",
            revision: saved[0].revision + 1,
            origins: saved[0].origins,
            createdAt: saved[0].createdAt,
          });
        else {
          expect(reopened).toEqual(saved);
          expect(attempts).toHaveLength(1);
        }
      });
    }
  }

  test("NOTE-32 从资料记录笔记丢失回执后重试，来源和笔记本不重复创建", async ({
    page,
  }) => {
    await page.goto("/");
    await nav(page, "学科");
    await page.getByRole("button", { name: /高等数学示例教材/ }).click();
    await page.getByRole("button", { name: "双向引用", exact: true }).click();
    await page.getByRole("button", { name: "记录笔记", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "记录笔记", exact: true });
    const name = `来源回执 ${tag()}`;
    const book = `回执笔记本 ${tag()}`;
    await dialog.getByLabel("标题", { exact: true }).fill(name);
    await dialog.getByRole("combobox", { name: "笔记本", exact: true }).click();
    await page.getByRole("option", { name: "新建笔记本", exact: true }).click();
    await dialog
      .getByRole("textbox", { name: "新笔记本名称", exact: true })
      .fill(book);
    let loseReply = true;
    let writes = 0;
    await page.route("**/local-api/v1/user/records", async (route) => {
      if (
        route.request().method() === "PUT" &&
        route.request().postData()?.includes(name)
      ) {
        writes++;
        if (loseReply) {
          loseReply = false;
          expect((await route.fetch()).ok()).toBe(true);
          await route.abort("failed");
          return;
        }
      }
      await route.continue();
    });
    const save = dialog.getByRole("button", { name: "保存笔记", exact: true });
    await save.click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    const before = await fetchInitializedState(page, headers);
    const original = before.value.noteLibrary.notes.find(
      (note: { title: string }) => note.title === name,
    );
    expect(original.origins).toHaveLength(1);
    await save.click();
    await expect(dialog).toBeHidden();
    const after = await fetchInitializedState(page, headers);
    expect(
      after.value.noteLibrary.notes.filter(
        (note: { title: string }) => note.title === name,
      ),
    ).toEqual([original]);
    expect(
      after.value.noteLibrary.notebooks.filter(
        (notebook: { title: string }) => notebook.title === book,
      ),
    ).toHaveLength(1);
    expect(writes).toBe(1);
  });

  test("DN-EXTRA-04 安装包生成含图、表格、中文及公式的 SVM 笔记 PDF", async ({
    page,
  }, info) => {
    test.setTimeout(120_000);
    // PDF 排版与生成走真实冻结服务。仅将最后的下载保存写入测试证据目录，
    // 不把验收文件放入用户的 Downloads；下载目录写入另由文件导出单测覆盖。
    let exported: Buffer | undefined;
    await page.route("**/local-api/v1/user/exports/save?*", async (route) => {
      exported = route.request().postDataBuffer()!;
      await writeFile(info.outputPath("SVM.pdf"), exported);
      await route.fulfill({
        json: { filename: "SVM.pdf", directory: info.outputDir },
      });
    });
    // 导出本例新建笔记本中的示例 SVM 笔记，网页版原示例笔记可能已被编辑。
    const book = `SVM 导出 ${tag()}`;
    await seed(page, (data) => {
      const notebookId = `notebook-${randomUUID()}`;
      const now = Date.now();
      data.noteLibrary!.notebooks.push({
        id: notebookId,
        title: book,
        revision: 1,
      });
      data.noteLibrary!.notes.push({
        id: `note-${randomUUID()}`,
        notebookId,
        title: "支持向量机：从间隔到分类",
        content: readFileSync("apps/web/src/data/svm-note.md", "utf8"),
        origins: [],
        tagIds: [],
        revision: 1,
        createdAt: now,
        updatedAt: now,
      });
    });
    await page.goto("/");
    await nav(page, "笔记");
    const list = page.getByRole("region", { name: "笔记列表" });
    await list
      .getByRole("button", { name: book, exact: true })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "导出 PDF", exact: true }).click();
    const dialog = page.getByRole("dialog", {
      name: "笔记本导出",
      exact: true,
    });
    await dialog.getByRole("button", { name: "确认", exact: true }).click();
    await expect
      .poll(() => exported?.subarray(0, 5).toString(), { timeout: 75_000 })
      .toBe("%PDF-");
    const inspected = JSON.parse(
      execFileSync(
        process.env.SOLVEMATE_TEST_PYTHON ?? "apps/server/.venv/bin/python",
        [
          "-c",
          "import json,sys; from pypdf import PdfReader; r=PdfReader(sys.argv[1]); print(json.dumps({'text':'\\n'.join(p.extract_text() for p in r.pages),'images':sum(len(p.images) for p in r.pages)}))",
          info.outputPath("SVM.pdf"),
        ],
        { encoding: "utf8" },
      ),
    );
    const text: string = inspected.text;
    expect(text).toContain("支持向量机");
    expect(text).toContain("核函数");
    expect(inspected.images).toBeGreaterThan(0);
    await info.attach("pdf-extracted-text", {
      body: text,
      contentType: "text/plain",
    });
  });

  for (const disconnect of [false, true]) {
    test(`DN-EXTRA-${disconnect ? "08" : "07"} 笔记跨窗口只读，${disconnect ? "断开窗口" : "确认关闭"}后接手最新内容`, async ({
      page,
      nativeApp,
    }) => {
      const title = `多窗口笔记 ${tag()}`;
      await addNote(page, title, "原来的内容。");
      await page.goto("/");
      await openNote(page, title);
      const edit = (target: Page) =>
        target.getByRole("button", { name: "编辑笔记", exact: true });
      await expect(edit(page)).toBeEnabled();
      const second = await openSecondWindow(page, nativeApp);
      try {
        await openNote(second, title);
        const reader = second.getByRole("region", { name: "笔记阅读区" });
        await expect(
          reader.getByText("已在其他窗口打开，当前只读。"),
        ).toBeVisible();
        await expect(edit(second)).toBeDisabled();
        const before = await fetchInitializedState(second, headers);
        const next: AppData = structuredClone(before.value);
        next.noteLibrary!.notes = next.noteLibrary!.notes.filter(
          (note) => note.title !== title,
        );
        const deletion = await second.request.put(
          "/local-api/v1/user/records",
          {
            headers,
            data: {
              storeId: before.storeId,
              changes: recordChanges(before.value, next),
            },
          },
        );
        expect((await deletion.json()).code).toBe("item_in_use");
        await edit(page).click();
        await page
          .getByRole("textbox", { name: "笔记正文", exact: true })
          .fill("交接后必须读到的正文");
        if (disconnect) {
          await page.getByRole("button", { name: "保存", exact: true }).click();
          await expect(edit(page)).toBeEnabled();
          await nav(page, "机器人");
          await expect(edit(second)).toBeDisabled();
          await page.goto("about:blank");
        } else {
          const close = page.getByRole("button", {
            name: `关闭笔记：${title}`,
            exact: true,
          });
          await close.click();
          await page.getByRole("button", { name: "继续编辑" }).click();
          await expect(edit(second)).toBeDisabled();
          await close.click();
          await page.getByRole("button", { name: "保存并关闭" }).click();
        }
        await expect(edit(second)).toBeEnabled();
        await edit(second).click();
        await expect(
          reader.getByRole("textbox", { name: "笔记正文", exact: true }),
        ).toContainText("交接后必须读到的正文");
      } finally {
        await second.close();
      }
    });
  }

  test("DN-EXTRA-16 笔记本名称输入限制与控制字符校验", async ({ page }) => {
    await page.goto("/");
    await nav(page, "笔记");
    await page
      .getByRole("navigation", { name: "笔记本", exact: true })
      .getByRole("button", { name: "新建笔记本", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "新建笔记本",
      exact: true,
    });
    const name = dialog.getByRole("textbox", { name: "名称", exact: true });
    await name.fill("长".repeat(81));
    await expect(name).toHaveValue("长".repeat(80));
    await name.fill("名称\u0001控制字符");
    await dialog.getByRole("button", { name: "创建", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText("1–80");
  });
});
