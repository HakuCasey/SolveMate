import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { expect, test, type Page } from "./desktop-fixture";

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
  const matchingNotes = group.getByRole("button", { name: title, exact: true });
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
  const manifest = JSON.parse(strFromU8(exported["solvemate-notes.json"])) as {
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
  const visual = reader.getByRole("textbox", { name: "笔记正文", exact: true });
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
  await reopenedList.getByRole("button", { name: target, exact: true }).click();
  await reopenedList
    .getByRole("button", { name: title, exact: true })
    .first()
    .click();
  await expect(reader).toContainText("保存重开检查");
  await expect(reader.getByRole("img", { name: "大图" })).toBeVisible();
});
