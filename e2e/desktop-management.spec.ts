import { test, expect, type Page } from "./desktop-fixture";
import { recordChanges } from "../apps/web/src/storage/application-records";
import type { AppData } from "@solvemate/contracts";
import { randomUUID } from "node:crypto";

test.skip(process.env.SOLVEMATE_E2E_DESKTOP !== "1", "安装包中的管理操作组合");
const headers = {
  "X-SolveMate-Client": "web",
  Origin: "http://127.0.0.1:43127",
};
async function state(page: Page) {
  return (
    await (
      await page.request.get("/local-api/v1/user/state", { headers })
    ).json()
  ).value as AppData;
}
async function notes(page: Page) {
  const before = await (
    await page.request.get("/local-api/v1/user/state", { headers })
  ).json();
  const next: AppData = structuredClone(before.value);
  const book = {
    ...next.noteLibrary!.notebooks[0],
    id: randomUUID(),
    title: "桌面专用笔记本",
  };
  const template = next.noteLibrary!.notes[0];
  const entries = ["桌面笔记甲", "桌面笔记乙"].map((title) => ({
    ...template,
    id: randomUUID(),
    title,
    notebookId: book.id,
    content: `${title} 正文`,
    tagIds: [],
  }));
  next.noteLibrary!.notebooks.push(book);
  next.noteLibrary!.notes.push(...entries);
  const response = await page.request.put("/local-api/v1/user/records", {
    headers,
    data: {
      storeId: before.storeId,
      changes: recordChanges(before.value, next),
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name: "笔记", exact: true })
    .click();
  const list = page.getByRole("region", { name: "笔记列表" });
  await list.getByRole("button", { name: book.title, exact: true }).click();
  return { book, entries, list };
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
    await dialog.getByRole("button", { name: "确认删除", exact: true }).click();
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
  const { entries, list } = await notes(page);
  const row = list.getByRole("button", { name: entries[0].title, exact: true });
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "添加标签", exact: true }).click();
  const tags = page.getByRole("dialog", { name: "笔记标签", exact: true });
  await tags.getByLabel("新标签", { exact: true }).fill("桌面标签");
  await tags.getByRole("button", { name: "添加", exact: true }).click();
  await tags.getByRole("button", { name: "保存", exact: true }).click();
  await expect(tags).toBeHidden();
  let saved = (await state(page)).noteLibrary!.notes.find(
    (value) => value.id === entries[0].id,
  )!;
  expect(saved.tagIds).toHaveLength(1);
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "添加标签", exact: true }).click();
  await tags.getByRole("checkbox", { name: "桌面标签", exact: true }).uncheck();
  await tags.getByRole("button", { name: "保存", exact: true }).click();
  await expect(tags).toBeHidden();
  saved = (await state(page)).noteLibrary!.notes.find(
    (value) => value.id === entries[0].id,
  )!;
  expect(saved.tagIds).toEqual([]);
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "重命名", exact: true }).click();
  const rename = page.getByRole("dialog", { name: "重命名笔记", exact: true });
  await rename.getByRole("textbox").fill("更名后的桌面笔记");
  await rename.getByRole("button", { name: "保存", exact: true }).click();
  const renamed = list.getByRole("button", {
    name: "更名后的桌面笔记",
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

test("DN-MAN-04 笔记多选至少两篇才可合并，正文和来源保留", async ({ page }) => {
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

test("DN-MAN-05 机器人修改、跨条目草稿、设默认、复制及删除默认对象", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name: "机器人", exact: true })
    .click();
  const pane = page.getByRole("region", { name: "机器人配置", exact: true });
  const list = pane.getByLabel("机器人列表");
  const name = pane.getByRole("textbox", { name: "名称", exact: true });
  await list.getByRole("button", { name: "通用机器人", exact: true }).click();
  await name.fill("桌面角色草稿");
  await list.getByRole("button", { name: "高数教师", exact: true }).click();
  await list.getByRole("button", { name: /^(通用机器人|桌面角色草稿)$/ }).click();
  await expect(name).toHaveValue("桌面角色草稿");
  const prompt = pane.getByRole("textbox", { name: "角色指令", exact: true });
  await prompt.fill("");
  await pane.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    pane.getByText("请填写角色指令。", { exact: true }),
  ).toBeVisible();
  await prompt.fill("回答清楚、简洁。桌面角色验收。");
  await pane.getByRole("button", { name: "保存", exact: true }).click();
  const row = list.getByRole("button", { name: "桌面角色草稿", exact: true });
  await expect(row).toBeVisible();
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "复制", exact: true }).click();
  const selected = list.locator('button[aria-pressed="true"]');
  await expect(name).not.toHaveValue("桌面角色草稿");
  const copied = (await selected.getAttribute("aria-label"))!;
  await selected.click({ button: "right" });
  await page.getByRole("menuitem", { name: "设为默认", exact: true }).click();
  const snapshot = await state(page);
  expect(
    snapshot.robots.find((value) => value.id === snapshot.defaultRobotId)?.name,
  ).toBe(copied);
  await selected.click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除", exact: true }).click();
  await page
    .getByRole("alertdialog", { name: "删除机器人", exact: true })
    .getByRole("button", { name: "删除机器人", exact: true })
    .click();
  const result = await state(page);
  expect(
    result.robots.some((value) => value.id === result.defaultRobotId),
  ).toBe(true);
  expect(result.robots.some((value) => value.name === copied)).toBe(false);
  await row.click();
  await pane.getByRole("button", { name: "开始对话", exact: true }).click();
  await expect(
    page
      .getByRole("region", { name: "聊天栏" })
      .getByRole("button", { name: "选择机器人", exact: true }),
  ).toContainText("桌面角色草稿");
});
