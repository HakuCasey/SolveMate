import { test, expect, type Page } from "./desktop-fixture";
import { recordChanges } from "../apps/web/src/storage/application-records";
import { conversationFixture } from "./helpers/conversation";
import type { AppData, Conversation } from "@solvemate/contracts";
import { readFileSync } from "node:fs";
import { open, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { unzipSync, zipSync } from "fflate";

const maxRobots: number = JSON.parse(
  readFileSync("packages/contracts/robot-limits.json", "utf8"),
).maxCount;

const headers = {
  "X-SolveMate-Client": "web",
  Origin: "http://127.0.0.1:43127",
};
test.skip(process.env.SOLVEMATE_E2E_DESKTOP !== "1", "桌面补充边界");
async function seed(page: Page, change: (data: AppData) => void) {
  const before = await (
    await page.request.get("/local-api/v1/user/state", { headers })
  ).json();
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
// 读取本例实际社区地址，避免换端口后断网注入失效或请求 undefined 路径。
async function contentSource(page: Page): Promise<string> {
  const response = await page.request.get("/local-api/v1/user/state", {
    headers,
  });
  expect(response.ok()).toBe(true);
  const source = (await response.json()).value.settings.contentServiceUrl;
  expect(source, "本例需要可访问的社区目录地址").toBeTruthy();
  return source.replace(/\/$/, "");
}
async function nav(page: Page, name: string) {
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name, exact: true })
    .click();
}

test("DN-EXTRA-01 对话预置和自定义标签、取消及确认删除", async ({ page }) => {
  const data = await seed(page, (data) => {
    data.conversations = [
      { ...conversationFixture(data), title: "桌面对话标签验收" },
    ];
  });
  await page.goto("/");
  await nav(page, "对话");
  const row = page
    .getByRole("region", { name: "会话列表" })
    .getByRole("button", { name: data.conversations[0].title, exact: true });
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "标签", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "标签", exact: true });
  await dialog.getByRole("button", { name: "重要", exact: true }).click();
  await expect(dialog).toBeHidden();
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "标签", exact: true }).click();
  await dialog.getByRole("button", { name: "自定义标签", exact: true }).click();
  await dialog.getByLabel("标签名称", { exact: true }).fill("桌面验证");
  await dialog.getByRole("button", { name: "保存标签", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await nav(page, "对话");
  await expect(page.getByRole("region", { name: "会话列表" })).toContainText(
    "桌面验证",
  );
  for (const name of ["取消", "删除对话"]) {
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "删除", exact: true }).click();
    await page
      .getByRole("alertdialog", { name: "删除对话", exact: true })
      .getByRole("button", { name, exact: true })
      .click();
    await expect(row).toHaveCount(name === "取消" ? 1 : 0);
  }
});

test("DN-EXTRA-02 机器人满额后新建、复制和导入不可用", async ({ page }) => {
  await seed(page, (data) => {
    const base = data.robots[0];
    data.robots = Array.from({ length: maxRobots }, (_, i) => ({
      ...base,
      id: i ? crypto.randomUUID() : base.id,
      name: `桌面机器人 ${i + 1}`,
    }));
    data.defaultRobotId = base.id;
  });
  await page.goto("/");
  await nav(page, "机器人");
  const pane = page.getByRole("region", { name: "机器人配置", exact: true });
  await expect(
    pane.getByRole("button", { name: "新建机器人", exact: true }),
  ).toBeDisabled();
  await expect(
    pane.getByRole("button", { name: "导入机器人配置", exact: true }),
  ).toBeDisabled();
  await pane
    .getByLabel("机器人列表")
    .getByRole("button", { name: "桌面机器人 1", exact: true })
    .click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "复制", exact: true }),
  ).toHaveAttribute("aria-disabled", "true");
});

test("DN-EXTRA-03 笔记空正文不可保存，恢复正文后可保存", async ({ page }) => {
  await page.goto("/");
  await nav(page, "笔记");
  const list = page.getByRole("region", { name: "笔记列表" });
  await list.getByRole("button", { name: "未分类", exact: true }).click();
  await list
    .getByRole("button", { name: "支持向量机：从间隔到分类", exact: true })
    .first()
    .click();
  const reader = page.getByRole("region", { name: "笔记阅读区", exact: true });
  await reader.getByRole("button", { name: "编辑笔记", exact: true }).click();
  const body = reader.getByRole("textbox", { name: "笔记正文", exact: true });
  // 定位正文文字，避免点击编辑器中心恰好选中图片；图片的全选作用域不同。
  await body.locator("[data-slate-leaf]").first().click();
  await body.press("ControlOrMeta+A");
  await body.press("Backspace");
  await expect(body.locator("[data-slate-string]")).toHaveCount(0);
  await expect(
    reader.getByRole("button", { name: "保存", exact: true }),
  ).toBeDisabled();
  await body.fill("恢复后的正文");
  await reader.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    reader.getByRole("button", { name: "编辑笔记", exact: true }),
  ).toBeVisible();
  await expect(reader).toContainText("恢复后的正文");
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
  await page.goto("/");
  await nav(page, "笔记");
  const list = page.getByRole("region", { name: "笔记列表" });
  await list
    .getByRole("button", { name: "未分类", exact: true })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "导出 PDF", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "笔记本导出", exact: true });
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

for (const kind of ["subject", "conversation"] as const) {
  test(`DN-EXTRA-${kind === "subject" ? "05" : "06"} ${kind === "subject" ? "学科新增" : "对话改名"}保存失败保留输入，重试持久化`, async ({
    page,
  }) => {
    if (kind === "conversation")
      await seed(page, (data) => {
        data.conversations = [
          { ...conversationFixture(data), title: "待修改对话" },
        ];
      });
    await page.goto("/");
    await nav(page, kind === "subject" ? "学科" : "对话");
    let dialog;
    if (kind === "subject") {
      await page
        .getByRole("navigation", { name: "学科", exact: true })
        .getByRole("button", { name: "新增学科", exact: true })
        .click();
      dialog = page.getByRole("dialog", { name: "新增学科", exact: true });
    } else {
      await page
        .getByRole("region", { name: "会话列表" })
        .getByRole("button", { name: "待修改对话", exact: true })
        .click({ button: "right" });
      await page.getByRole("menuitem", { name: "重命名", exact: true }).click();
      dialog = page.getByRole("dialog", { name: "重命名对话", exact: true });
    }
    const input = dialog.getByRole("textbox");
    const title = "桌面写入失败恢复";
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
    await nav(page, kind === "subject" ? "学科" : "对话");
    const scope =
      kind === "subject"
        ? page.getByRole("navigation", { name: "学科", exact: true })
        : page.getByRole("region", { name: "会话列表" });
    await expect(
      scope.getByRole("button", { name: title, exact: true }),
    ).toBeVisible();
  });
}

for (const removed of [false, true]) {
  test(`DN-EXTRA-${removed ? "08" : "07"} 两个桌面窗口${removed ? "删除" : "修改"}同一笔记，旧窗口拒绝覆盖并保留输入`, async ({
    page,
    desktopApp,
  }) => {
    await page.goto("/");
    const ready = desktopApp.waitForEvent("window");
    await desktopApp.evaluate(async ({ BrowserWindow }) => {
      const second = new BrowserWindow({
        width: 1280,
        height: 800,
        webPreferences: { contextIsolation: true, sandbox: true },
      });
      await second.loadURL("http://127.0.0.1:43127/");
    });
    const second = await ready;
    try {
      for (const target of [page, second]) {
        await nav(target, "笔记");
        const list = target.getByRole("region", { name: "笔记列表" });
        await list.getByRole("button", { name: "未分类", exact: true }).click();
        await list
          .getByRole("button", {
            name: "支持向量机：从间隔到分类",
            exact: true,
          })
          .click();
        const reader = target.getByRole("region", { name: "笔记阅读区" });
        await reader
          .getByRole("button", { name: "编辑笔记", exact: true })
          .click();
        await reader
          .getByRole("textbox", { name: "笔记正文", exact: true })
          .fill(target === page ? "先保存窗口正文" : "旧窗口未保存正文");
      }
      if (removed) {
        await seed(page, (data) => {
          data.noteLibrary!.notes = data.noteLibrary!.notes.filter(
            (note) => note.title !== "支持向量机：从间隔到分类",
          );
        });
      } else {
        await page
          .getByRole("region", { name: "笔记阅读区" })
          .getByRole("button", { name: "保存", exact: true })
          .click();
        await expect(
          page.getByRole("button", { name: "编辑笔记", exact: true }),
        ).toBeVisible();
      }
      const reader = second.getByRole("region", { name: "笔记阅读区" });
      await reader.getByRole("button", { name: "保存", exact: true }).click();
      await expect(reader.getByRole("alert")).toContainText(
        "其他窗口已更新记录，本页更改尚未保存",
      );
      await expect(
        reader.getByRole("textbox", { name: "笔记正文", exact: true }),
      ).toContainText("旧窗口未保存正文");
      const data = await (
        await page.request.get("/local-api/v1/user/state", { headers })
      ).json();
      const note = data.value.noteLibrary!.notes.find(
        (n: { title: string }) => n.title === "支持向量机：从间隔到分类",
      );
      if (removed) expect(note).toBeUndefined();
      else expect(note.content).toContain("先保存窗口正文");
    } finally {
      await second.close();
    }
  });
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
  const number = page.getByLabel("资料页码", { exact: true });
  await number.fill("3");
  await number.press("Enter");
  const chat = page.getByRole("region", { name: "聊天栏" });
  await chat.getByRole("button", { name: /C 语言示例教材 · 第 3 页/ }).click();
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
  await note.getByLabel("标题", { exact: true }).fill("桌面来源笔记");
  await note.getByLabel("正文", { exact: true }).fill("记录第三页的理解。");
  await note.getByRole("button", { name: "保存笔记", exact: true }).click();
  await expect(note).toBeHidden();
  const snapshot = await (
    await page.request.get("/local-api/v1/user/state", { headers })
  ).json();
  const saved = snapshot.value.noteLibrary!.notes.find(
    (n: { title: string }) => n.title === "桌面来源笔记",
  );
  expect(saved.origins).toHaveLength(1);
  expect(saved.origins[0].pageNumber).toBe(3);
  await nav(page, "学科");
  await expect(number).toHaveValue("3");
  await reader.getByRole("button", { name: "双向引用", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "双向引用", exact: true }),
  ).toContainText("桌面来源笔记");
});

for (const kind of ["学科", "机器人"] as const) {
  test(`DN-EXTRA-${kind === "学科" ? "10" : "11"} ${kind}拖动排序后重开顺序不变`, async ({
    page,
  }) => {
    await page.goto("/");
    await nav(page, kind);
    const scope =
      kind === "学科"
        ? page.getByRole("navigation", { name: "学科", exact: true })
        : page
            .getByRole("region", { name: "机器人配置", exact: true })
            .getByLabel("机器人列表");
    const names =
      kind === "学科" ? ["高等数学", "C 语言"] : ["通用机器人", "高数教师"];
    const first = scope.getByRole("button", {
      name: `调整顺序：${names[0]}`,
      exact: true,
    });
    const second = scope.getByRole("button", {
      name: `调整顺序：${names[1]}`,
      exact: true,
    });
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
    const order = scope.getByRole("button", { name: /^调整顺序：/ });
    await expect(order.first()).toHaveAttribute(
      "aria-label",
      `调整顺序：${names[1]}`,
    );
    await page.reload();
    await nav(page, kind);
    await expect(order.first()).toHaveAttribute(
      "aria-label",
      `调整顺序：${names[1]}`,
    );
  });
}

test("DN-EXTRA-12 社区资料移除、重新下载、断网重开仍可阅读", async ({
  page,
}) => {
  await page.goto("/");
  await nav(page, "发现");
  await page
    .getByRole("region", { name: "发现", exact: true })
    .getByRole("button", { name: "社区内容", exact: true })
    .click();
  const content = page.getByRole("region", { name: "社区内容", exact: true });
  const card = content.getByRole("article", {
    name: "C 语言示例教材",
    exact: true,
  });
  await expect(
    card.getByRole("button", { name: "打开资料", exact: true }),
  ).toBeVisible();
  await card.click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除", exact: true }).click();
  const dialog = page.getByRole("alertdialog", {
    name: "删除资料",
    exact: true,
  });
  await dialog.getByRole("button", { name: "移除资料", exact: true }).click();
  await expect(
    card.getByRole("button", { name: "下载资料", exact: true }),
  ).toBeVisible();
  await card.getByRole("button", { name: "下载资料", exact: true }).click();
  await expect(
    card.getByRole("button", { name: "打开资料", exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  // 仅断开远端社区，本机服务与已保存PDF照常访问。
  const source = await contentSource(page);
  await page.route(`${source}/**`, (route) => route.abort());
  await page.reload();
  await nav(page, "发现");
  await page
    .getByRole("region", { name: "发现", exact: true })
    .getByRole("button", { name: "社区内容", exact: true })
    .click();
  await card.getByRole("button", { name: "打开资料", exact: true }).click();
  await expect(page.getByLabel("资料页码")).toHaveValue("1");
  await expect(page.locator('[data-pdf-page="1"] img').first()).toBeVisible();
});

test("DN-EXTRA-13 用户菜单关闭、账号编辑取消保留原值", async ({ page }) => {
  await page.goto("/");
  const open = page.getByRole("button", { name: "用户菜单", exact: true });
  await open.click();
  await expect(
    page.getByRole("button", { name: "账号设置", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "账号设置", exact: true }),
  ).toBeHidden();
  await open.click();
  await page.getByRole("button", { name: "账号设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "账号设置", exact: true });
  const name = dialog.getByLabel("昵称", { exact: true });
  const old = await name.inputValue();
  await name.fill("仅用于取消的昵称");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await page.reload();
  await open.click();
  await page.getByRole("button", { name: "账号设置", exact: true }).click();
  await expect(name).toHaveValue(old);
});

for (const kind of ["robot", "diagnostics"] as const) {
  test(`DN-EXTRA-${kind === "robot" ? "14" : "15"} 桌面${kind === "robot" ? "机器人配置" : "诊断日志"}导出包含实际数据`, async ({
    page,
    desktopApp,
  }, info) => {
    let bytes: Buffer | undefined;
    await page.route("**/local-api/v1/user/exports/save?*", async (route) => {
      bytes = route.request().postDataBuffer()!;
      await writeFile(info.outputPath(`${kind}.json`), bytes);
      await route.fulfill({
        json: { filename: `${kind}.json`, directory: info.outputDir },
      });
    });
    await page.goto("/");
    if (kind === "robot") {
      await nav(page, "机器人");
      await page
        .getByLabel("机器人列表")
        .getByRole("button", { name: "通用机器人", exact: true })
        .click({ button: "right" });
      await page
        .getByRole("menuitem", { name: "导出配置", exact: true })
        .click();
    } else {
      await page.getByRole("button", { name: "系统设置", exact: true }).click();
      await page
        .getByRole("button", { name: "备份与恢复", exact: true })
        .click();
      await page.getByRole("button", { name: "诊断", exact: true }).click();
      await desktopApp.evaluate(({ BrowserWindow }, path) => {
        BrowserWindow.getAllWindows()[0].webContents.session.once(
          "will-download",
          (_event, item) => item.setSavePath(path),
        );
      }, info.outputPath("diagnostics.json"));
      await page
        .getByRole("button", { name: "导出诊断日志", exact: true })
        .click();
    }
    if (kind === "robot") {
      const dialog = page.getByRole("dialog", {
        name: "机器人导出",
        exact: true,
      });
      await dialog.getByRole("button", { name: "确认", exact: true }).click();
      await expect.poll(() => bytes?.length ?? 0).toBeGreaterThan(20);
    } else {
      await expect
        .poll(async () => {
          bytes = await readFile(info.outputPath("diagnostics.json")).catch(
            () => undefined,
          );
          return bytes?.length ?? 0;
        })
        .toBeGreaterThan(20);
    }
    const value = JSON.parse(bytes!.toString());
    expect(JSON.stringify(value)).toContain(
      kind === "robot" ? "通用机器人" : "learningDatabase",
    );
  });
}

test("DN-EXTRA-16 笔记本名称输入限制与控制字符校验", async ({ page }) => {
  await page.goto("/");
  await nav(page, "笔记");
  await page
    .getByRole("navigation", { name: "笔记本", exact: true })
    .getByRole("button", { name: "新建笔记本", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "新建笔记本", exact: true });
  const name = dialog.getByRole("textbox", { name: "名称", exact: true });
  await name.fill("长".repeat(81));
  await expect(name).toHaveValue("长".repeat(80));
  await name.fill("名称\u0001控制字符");
  await dialog.getByRole("button", { name: "创建", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("1–80");
});

test("DN-EXTRA-17 未配置 AI 时问题保留在对话并提供重试", async ({ page }) => {
  await page.goto("/");
  await nav(page, "对话");
  await page.getByRole("button", { name: "新建对话", exact: true }).click();
  const text = page.getByRole("textbox", { name: "向阅读助手提问" });
  await text.fill("没有连接时保留此问题");
  await page.getByRole("button", { name: "提问", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("配置 AI");
  await expect(page.getByRole("tabpanel")).toContainText(
    "没有连接时保留此问题",
  );
  await expect(
    page.getByRole("button", { name: "重试回复", exact: true }),
  ).toBeVisible();
  const data = await (
    await page.request.get("/local-api/v1/user/state", { headers })
  ).json();
  const conversation = data.value.conversations.find(
    (c: { messages: { content: string }[] }) =>
      c.messages.some((m) => m.content === "没有连接时保留此问题"),
  );
  expect(conversation.turns.at(-1).status).toBe("failed");
  expect(conversation.turns.at(-1).externalSessionId).toBeFalsy();
});

test("DN-EXTRA-18 超过 100 MiB 的资料在上传前拒绝", async ({ page }, info) => {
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

for (const kind of ["机器人", "技能"] as const) {
  test(`DN-EXTRA-${kind === "机器人" ? "19" : "20"} ${kind}长文本编辑、拖动高度和小窗口保持保存入口可达`, async ({
    page,
    desktopApp,
  }) => {
    await page.goto("/");
    await nav(page, "机器人");
    if (kind === "技能")
      await page.getByRole("button", { name: "技能", exact: true }).click();
    const pane = page.getByRole("region", {
      name: kind === "机器人" ? "机器人配置" : "技能管理",
      exact: true,
    });
    const label = kind === "机器人" ? "角色指令" : "技能指令";
    if (kind === "技能")
      await pane
        .locator("aside")
        .getByRole("button", { name: "PPT 生成", exact: true })
        .click();
    const text = pane.getByRole("textbox", { name: label, exact: true });
    const content = "长文本编辑边界，保留全部文字。\n".repeat(100).trim();
    await text.fill(content);
    const handle = pane.getByRole("separator", {
      name: `调整${label}高度`,
      exact: true,
    });
    await handle.scrollIntoViewIfNeeded();
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, 1500, { steps: 5 });
    await page.mouse.up();
    await expect(
      pane.getByRole("button", { name: "保存", exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await handle.scrollIntoViewIfNeeded();
    await handle.dblclick();
    await desktopApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setContentSize(1024, 680),
    );
    await expect(
      pane.getByRole("button", { name: "保存", exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await expect(text).toHaveValue(content);
    await pane.getByRole("button", { name: "保存", exact: true }).click();
    await page.reload();
    await nav(page, "机器人");
    if (kind === "技能") {
      await page.getByRole("button", { name: "技能", exact: true }).click();
      await pane
        .locator("aside")
        .getByRole("button", { name: "PPT 生成", exact: true })
        .click();
    }
    await expect(text).toHaveValue(content);
  });
}

test("DN-EXTRA-21 选段加入引用，第五条被拒绝且前四条保留", async ({ page }) => {
  await seed(page, (data) => {
    data.noteLibrary!.notes[0].content =
      "甲段独立内容，乙段独立内容，丙段独立内容，丁段独立内容，戊段独立内容。";
  });
  await page.goto("/");
  await nav(page, "笔记");
  await page
    .getByRole("button", { name: "支持向量机：从间隔到分类", exact: true })
    .click();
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
      return Object.values((state.value as AppData).drafts ?? {}).flatMap(
        (d) => d.references ?? [],
      ).length;
    })
    .toBe(4);
  await page.reload();
  await nav(page, "笔记");
  await expect(page.getByRole("region", { name: "聊天栏" })).toContainText(
    "丁段独立内容",
  );
});

for (const removeSubject of [false, true])
  test(`DN-EXTRA-${removeSubject ? "24" : "22"} 删除${removeSubject ? "学科" : "资料"}后对话与笔记来源保留，历史 PDF 尺寸不变`, async ({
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
    const number = page.getByLabel("资料页码", { exact: true });
    await number.fill("3");
    await number.press("Enter");
    const paper = page.locator('[data-pdf-page="3"] img').first();
    await expect(paper).toBeVisible();
    const before = (await paper.boundingBox())!;
    await page
      .getByRole("textbox", { name: "向阅读助手提问" })
      .fill("删除资料后的历史位置验收");
    await page.getByRole("button", { name: "提问", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "重试回复", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "双向引用", exact: true }).click();
    await page.getByRole("button", { name: "记录笔记", exact: true }).click();
    const note = page.getByRole("dialog", { name: "记录笔记", exact: true });
    await note.getByLabel("标题", { exact: true }).fill("历史来源笔记");
    await note
      .getByLabel("正文", { exact: true })
      .fill("资料移除后此笔记仍保留。");
    await note.getByRole("button", { name: "保存笔记", exact: true }).click();
    await expect(note).toBeHidden();
    await nav(page, "学科");
    await page
      .getByRole("button", { name: "关闭资料：C 语言示例教材", exact: true })
      .click();
    if (removeSubject) {
      await page
        .getByRole("navigation", { name: "学科", exact: true })
        .getByRole("button", { name: "C 语言", exact: true })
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
          .getByRole("button", { name: "C 语言", exact: true }),
      ).toHaveCount(0);
    } else {
      await page
        .getByRole("region", { name: "学习资料列表" })
        .getByRole("button", { name: /^C 语言示例教材/ })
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
        name: "返回阅读：删除资料后的历史位置验收",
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
      page.getByRole("heading", { name: "历史来源笔记", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("region", { name: "笔记阅读区" })
      .getByRole("button", { name: "双向引用", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "双向引用", exact: true })
      .getByRole("button", { name: /C 语言示例教材.*第 3 页/ })
      .click();
    await expect(number).toHaveValue("3");
  });

test("DN-EXTRA-23 社区更新校验失败、断网与重试，旧版本保持可读且不重复下载", async ({
  page,
}) => {
  const source = await contentSource(page);
  const catalog = await (
    await page.request.get(`${source}/catalog.json`)
  ).json();
  const entry = catalog.courses.find(
    (c: { course: { id: string } }) => c.course.id === "calculus",
  );
  const manifest = await (
    await page.request.get(
      `${source}/courses/calculus/${entry.latest_version}/manifest.json`,
    )
  ).json();
  const archive = await (
    await page.request.get(
      `${source}/courses/calculus/${entry.latest_version}/content.zip`,
    )
  ).body();
  const files = unzipSync(archive);
  const pdf = manifest.files.find(
    (file: { kind: string }) => file.kind === "textbook-pdf",
  );
  const pages = manifest.files.find(
    (file: { kind: string }) => file.kind === "textbook-pages",
  );
  files[pdf.path] = Buffer.concat([
    Buffer.from(files[pdf.path]),
    Buffer.from("\n% desktop update fixture\n"),
  ]);
  pdf.sha256 = createHash("sha256").update(files[pdf.path]).digest("hex");
  pdf.size_bytes = files[pdf.path].length;
  const index = JSON.parse(Buffer.from(files[pages.path]).toString());
  index.pdfSha256 = pdf.sha256;
  files[pages.path] = Buffer.from(JSON.stringify(index));
  pages.sha256 = createHash("sha256").update(files[pages.path]).digest("hex");
  pages.size_bytes = files[pages.path].length;
  const inside = JSON.parse(Buffer.from(files["course.json"]).toString());
  inside.files = manifest.files;
  files["course.json"] = Buffer.from(JSON.stringify(inside));
  const bytes = Buffer.from(
    zipSync(files, { level: 0, mtime: new Date(2020, 0, 1) }),
  );
  const version = createHash("sha256").update(bytes).digest("hex");
  const local = await (
    await page.request.get("/local-api/v1/user/content", { headers })
  ).json();
  entry.versions = [...new Set([...entry.versions, version])];
  entry.latest_version = version;
  manifest.version = version;
  manifest.download_url = `/api/v1/courses/calculus/versions/${version}/download`;
  manifest.sha256 = version;
  manifest.size_bytes = bytes.length;
  await page.route("**/api/v1/catalog.json", (route) =>
    route.fulfill({ json: catalog }),
  );
  await page.route(`**/courses/calculus/${version}/manifest.json`, (route) =>
    route.fulfill({ json: manifest }),
  );
  let attempt = 0;
  let release: (() => void) | undefined;
  await page.route(
    `**/courses/calculus/${version}/content.zip`,
    async (route) => {
      attempt++;
      if (attempt === 1) {
        await new Promise<void>((accept) => {
          release = accept;
        });
        return route.fulfill({
          contentType: "application/zip",
          body: Buffer.alloc(bytes.length),
        });
      }
      if (attempt === 2) return route.abort("connectionreset");
      return route.fulfill({ contentType: "application/zip", body: bytes });
    },
  );
  await page.goto("/");
  await nav(page, "发现");
  await page
    .getByRole("region", { name: "发现", exact: true })
    .getByRole("button", { name: "社区内容", exact: true })
    .click();
  const card = page.locator("article").filter({ hasText: "高等数学示例教材" });
  const update = card.getByRole("button", { name: "更新资料", exact: true });
  await update.click();
  await expect(
    card.getByRole("button", { name: "取消下载", exact: true }),
  ).toBeVisible();
  await expect(update).toHaveCount(0);
  await expect.poll(() => attempt).toBe(1);
  release!();
  await expect(
    page
      .getByRole("region", { name: "社区内容", exact: true })
      .getByRole("alert"),
  ).toContainText("校验失败");
  expect(
    (
      await (
        await page.request.get("/local-api/v1/user/content", { headers })
      ).json()
    ).heads,
  ).toEqual(local.heads);
  await update.click();
  await expect.poll(() => attempt).toBe(2);
  await expect(
    page
      .getByRole("region", { name: "社区内容", exact: true })
      .getByRole("alert"),
  ).toContainText("无法连接");
  expect(
    (
      await (
        await page.request.get("/local-api/v1/user/content", { headers })
      ).json()
    ).heads,
  ).toEqual(local.heads);
  await update.click();
  await expect
    .poll(
      async () =>
        (
          await (
            await page.request.get("/local-api/v1/user/content", { headers })
          ).json()
        ).heads.find((h: { courseId: string }) => h.courseId === "calculus")
          ?.version,
    )
    .toBe(version);
  expect(attempt).toBe(3);
  await card.getByRole("button", { name: "打开资料", exact: true }).click();
  await expect(page.locator('[data-pdf-page="1"] img').first()).toBeVisible();
});

test("DN-EXTRA-25 对话正文公式、表格和代码块使用统一 Markdown 渲染", async ({
  page,
}) => {
  await seed(page, (data) => {
    const chat = conversationFixture(data);
    chat.title = "桌面富文本回复验收";
    chat.messages = [
      { id: crypto.randomUUID(), role: "user", content: "展示数学公式与代码" },
      {
        id: crypto.randomUUID(),
        role: "assistant",
        content:
          "平方公式 $x^2+y^2$\n\n$$\\frac{1}{2}w^Tw$$\n\n```python\nprint('desktop')\n```\n\n| 方法 | 结果 |\n| --- | --- |\n| SVM | 分类 |",
      },
    ];
    data.conversations = [chat];
  });
  await page.goto("/");
  await nav(page, "对话");
  await page
    .getByRole("region", { name: "会话列表" })
    .getByRole("button", { name: "桌面富文本回复验收", exact: true })
    .click();
  const content = page.locator("[data-message-content]").last();
  await expect(content.locator(".katex")).toHaveCount(2);
  await expect(content.locator("pre code")).toHaveText("print('desktop')\n");
  await expect(content.getByRole("table")).toContainText("SVM");
});

test("DN-EXTRA-26 桌面学习计时跨日、五分钟空闲停止、重复时间段不累计", async ({
  page,
}) => {
  // 只控制安装包窗口的时钟，计时组件、事件与冻结服务的落盘逻辑均实际执行。
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setMinutes(-2);
  await page.clock.install({ time: start });
  await page.goto("/");
  await nav(page, "笔记");
  await page
    .getByRole("button", { name: "支持向量机：从间隔到分类", exact: true })
    .click();
  const posted: { startMs: number; endMs: number }[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/user/study"))
      posted.push(...request.postDataJSON().intervals);
  });
  for (let i = 0; i < 7; i++) await page.clock.runFor(60000);
  const summary = async () =>
    await (
      await page.request.get("/local-api/v1/user/study", { headers })
    ).json();
  await expect
    .poll(async () =>
      (await summary()).days.reduce(
        (n: number, d: { milliseconds: number }) => n + d.milliseconds,
        0,
      ),
    )
    .toBeGreaterThanOrEqual(299000);
  const before = await summary();
  expect(before.days).toHaveLength(2);
  const total = before.days.reduce(
    (n: number, d: { milliseconds: number }) => n + d.milliseconds,
    0,
  );
  expect(total).toBeLessThan(301000);
  await page.clock.runFor(120000);
  expect((await summary()).days).toEqual(before.days);
  expect(posted.length).toBeGreaterThan(0);
  const repeat = await page.request.post("/local-api/v1/user/study", {
    headers,
    data: { expectedStoreId: before.storeId, intervals: posted },
  });
  expect(repeat.ok(), await repeat.text()).toBe(true);
  expect((await repeat.json()).days).toEqual(before.days);
});

test("DN-EXTRA-27 PDF 实际拖选文字后加入对话和笔记，保留页码与原文", async ({
  page,
}) => {
  test.setTimeout(180000);
  await page.goto("/");
  await nav(page, "学科");
  await page.getByRole("button", { name: "上传资料", exact: true }).click();
  const upload = page.getByRole("dialog", { name: "上传资料", exact: true });
  await upload
    .locator('input[type="file"]')
    .setInputFiles("e2e/fixtures/pages-5.pdf");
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
          .noteLibrary!.notes.find((n) => n.content.includes("Fixture page 1"))
          ?.origins.find((origin) => origin.kind === "document")?.pageNumber,
    )
    .toBe(1);
});

for (const action of ["归档", "删除"] as const) {
  test(`DN-EXTRA-${action === "归档" ? "28" : "29"} 对话${action}写入失败不移除原条目，重试后持久化`, async ({
    page,
  }) => {
    const title = `桌面${action}失败保留`;
    const data = await seed(page, (data) => {
      data.conversations = [{ ...conversationFixture(data), title }];
    });
    const id = data.conversations[0].id;
    await page.goto("/");
    await nav(page, "对话");
    const row = page
      .getByRole("region", { name: "会话列表" })
      .getByRole("button", { name: title, exact: true });
    let fail = true;
    await page.route("**/local-api/v1/user/records", (route) =>
      route.request().method() === "PUT" && fail
        ? route.fulfill({
            status: 503,
            json: { detail: "Desktop audit save failure" },
          })
        : route.continue(),
    );
    async function act() {
      await row.click({ button: "right" });
      await page.getByRole("menuitem", { name: action, exact: true }).click();
      if (action === "删除")
        await page
          .getByRole("alertdialog", { name: "删除对话", exact: true })
          .getByRole("button", { name: "删除对话", exact: true })
          .click();
    }
    await act();
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: /Desktop audit save failure/ })
        .first(),
    ).toBeVisible();
    const stored = async () =>
      (
        await (
          await page.request.get("/local-api/v1/user/state", { headers })
        ).json()
      ).value.conversations.find((c: Conversation) => c.id === id);
    expect((await stored()).archivedAt).toBeFalsy();
    fail = false;
    if (action === "归档") await page.keyboard.press("Escape");
    if (action === "删除")
      await page
        .getByRole("alertdialog", { name: "删除对话", exact: true })
        .getByRole("button", { name: "删除对话", exact: true })
        .click();
    else await act();
    await expect
      .poll(
        async () =>
          (await stored())?.status ===
          (action === "删除" ? "deleted" : "archived"),
      )
      .toBe(true);
    await page.reload();
    expect(
      (await stored())?.status === (action === "删除" ? "deleted" : "archived"),
    ).toBe(true);
  });
}
