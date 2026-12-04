import { expect, test, type Page } from "./desktop-fixture";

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
    (el as HTMLElement & { checkpoints: unknown[] }).checkpoints = checkpoints;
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

test("插入表格后可直接编辑表头，空单元格有可见光标的位置", async ({ page }) => {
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
