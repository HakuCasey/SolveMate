import { test, expect, type Locator, type Page } from "./desktop-fixture";
import type { AppData, Material } from "@solvemate/contracts";
import { applyRecords } from "../apps/web/src/storage/application-records";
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
    if (path.endsWith("/user/state")) return route.fulfill({ json: snapshot });
    if (path.endsWith("/materials")) return route.fulfill({ json: materials });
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
      const changes = req.method() === "PUT" ? req.postDataJSON().changes : [];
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
  const moved = t.state().noteLibrary!.notes.find((n) => n.id === original.id)!;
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
  await page.mouse.move(sourceBox.x + 50, sourceBox.y + sourceBox.height / 2, {
    steps: 10,
  });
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
  const sidebar = library.locator('[aria-label="笔记本"][data-reorder-scroll]');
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
