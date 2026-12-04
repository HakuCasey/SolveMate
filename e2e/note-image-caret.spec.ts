import { fileURLToPath } from "node:url";
import { expect, test } from "./desktop-fixture";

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
  const paragraph = body
    .locator("p")
    .filter({ has: page.getByRole("img", { name: "icon-192", exact: true }) });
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
