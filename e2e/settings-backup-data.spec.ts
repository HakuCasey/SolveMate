import {
  test,
  expect,
  desktop,
  origin,
  writableInstance,
  fetchInitializedState,
  type Page,
} from "./desktop-fixture";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path, { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import {
  recordChanges,
  applyRecords,
} from "../apps/web/src/storage/application-records";
import { fileURLToPath } from "node:url";
import { conversationFixture, mockAiSettings } from "./helpers/conversation";
import type { AppData, StudySummary } from "@solvemate/contracts";
import pptSkill from "../packages/contracts/ppt-generation.json" with { type: "json" };
import { isolateStudyDays, startIsolatedWebServer } from "./helpers/study";

test.describe("备份与恢复弹窗导航、导出与诊断检查", () => {
  test("备份与恢复使用顶部导航和统一的操作行", async ({ page }) => {
    test.setTimeout(60_000);
    await page.goto("/");
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await page.getByRole("button", { name: /^备份与恢复(?: |$)/ }).click();

    const dialog = page.getByRole("dialog", {
      name: "备份与恢复",
      exact: true,
    });
    await expect(dialog).toBeInViewport({ ratio: 1 });
    await expect(
      dialog.getByRole("heading", { name: "导出备份" }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("heading", { name: "恢复备份" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "备份文件", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    const labels = ["备份文件", "用户数据", "诊断"];
    const positions = await Promise.all(
      labels.map(async (name) =>
        dialog.getByRole("button", { name, exact: true }).boundingBox(),
      ),
    );
    expect(positions.map((position) => position?.y)).toEqual(
      labels.map(() => positions[0]?.y),
    );
    await page.getByRole("button", { name: "用户数据", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "用户数据目录" }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "更改目录" }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "加载用户数据" }),
    ).toBeVisible();
    await expect(page.getByText("导出备份", { exact: true })).toBeHidden();
    await page.getByRole("button", { name: "诊断", exact: true }).click();
    const diagnostics = dialog.getByRole("region", {
      name: "诊断",
      exact: true,
    });
    const check = diagnostics.getByRole("button", { name: "检查本机数据" });
    const status = diagnostics.getByRole("status");
    await expect(status).toHaveCount(0);
    await page.route("**/local-api/v1/user/diagnostics", (route) =>
      route.fulfill({ status: 503, json: { detail: "Unavailable." } }),
    );
    await check.click();
    await expect(status).toContainText("无法取得本机检查结果");
    await page.unroute("**/local-api/v1/user/diagnostics");
    await check.click();
    await expect(status).toContainText("用户数据库和 AI 会话库检查通过。");
    await expect(
      diagnostics.getByRole("button", { name: "导出诊断日志" }),
    ).toBeVisible();
  });

  test("导出备份打开导出窗口", async ({ page }) => {
    test.setTimeout(60_000);
    await page.goto("/");
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await page.getByRole("button", { name: /^备份与恢复(?: |$)/ }).click();
    await page.getByRole("button", { name: "导出", exact: true }).click();

    await expect(page.getByText("保存位置")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "确认", exact: true }),
    ).toBeVisible();
  });

  test("选择备份后先显示确认信息，取消返回备份文件", async ({ page }) => {
    await page.route("**/local-api/v1/user/backups/inspect", (route) =>
      route.fulfill({
        json: {
          token: "backup-preview-test",
          createdAt: "2026-12-02T00:00:00Z",
          files: 3,
          bytes: 4096,
        },
      }),
    );
    await page.route(
      "**/local-api/v1/user/backups/backup-preview-test",
      (route) => route.fulfill({ status: 204 }),
    );
    await page.goto("/");
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await page.getByRole("button", { name: /^备份与恢复(?: |$)/ }).click();
    const dialog = page.getByRole("dialog", {
      name: "备份与恢复",
      exact: true,
    });
    const select = dialog.getByRole("button", {
      name: "选择文件",
      exact: true,
    });
    const chooser = page.waitForEvent("filechooser");
    await select.click();
    await (
      await chooser
    ).setFiles({
      name: "测试备份.zip",
      mimeType: "application/zip",
      buffer: Buffer.from("mock archive"),
    });
    await expect(
      dialog.getByText("测试备份.zip", { exact: true }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "确认恢复" }),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(select).toBeVisible();
    await expect(dialog.getByRole("button", { name: "确认恢复" })).toHaveCount(
      0,
    );
  });
});

test.describe("真实备份恢复、用户目录迁移与数据清理", () => {
  // DN-DATA-02/04 请求 desktopApp，只在安装版执行；其余网页版与安装版共用。
  test.skip(!writableInstance, "需要 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据");

  const headers = {
    "X-SolveMate-Client": "web",
    Origin: origin,
  };

  async function state(page: Page) {
    const result = await page.request.get("/local-api/v1/user/state", {
      headers,
    });
    expect(result.ok(), await result.text()).toBe(true);
    return result.json();
  }

  async function backupDialog(page: Page) {
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await page.getByRole("button", { name: /^备份与恢复(?: |$)/ }).click();
    const dialog = page.getByRole("dialog", {
      name: "备份与恢复",
      exact: true,
    });
    await dialog.getByRole("button", { name: "备份文件", exact: true }).click();
    return dialog;
  }

  test("DN-DATA-01 实际备份、预览取消、恢复及拒绝恢复前的陈旧写入", async ({
    page,
  }, info) => {
    test.setTimeout(120_000);
    await page.goto("/");
    const original = await state(page);
    const exported = await page.request.post(
      "/local-api/v1/user/backups/export",
      {
        headers,
        data: { filename: "桌面验收.zip", saveToDownloads: false },
      },
    );
    expect(exported.ok(), await exported.text()).toBe(true);
    const token = (await exported.json()).token;
    const archive = await page.request.get(
      `/local-api/v1/user/backups/${token}/download`,
      { headers },
    );
    expect(archive.ok()).toBe(true);
    const buffer = await archive.body();
    await writeFile(info.outputPath("桌面验收.zip"), buffer);
    const next = structuredClone(original.value);
    const changedTitle = `备份之后的修改 ${randomUUID().slice(0, 8)}`;
    next.noteLibrary.notes[0].title = changedTitle;
    next.noteLibrary.notes[0].revision += 1;
    const written = await page.request.put("/local-api/v1/user/records", {
      headers,
      data: {
        storeId: original.storeId,
        changes: recordChanges(original.value, next),
      },
    });
    expect(written.ok(), await written.text()).toBe(true);
    const changed = await state(page);
    const dialog = await backupDialog(page);
    async function inspect() {
      const chooser = page.waitForEvent("filechooser");
      await dialog
        .getByRole("button", { name: "选择文件", exact: true })
        .click();
      await (
        await chooser
      ).setFiles({ name: "桌面验收.zip", mimeType: "application/zip", buffer });
      await expect(
        dialog.getByRole("button", { name: "确认恢复", exact: true }),
      ).toBeVisible();
    }
    await inspect();
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    expect((await state(page)).value.noteLibrary.notes[0].title).toBe(
      changedTitle,
    );
    await inspect();
    const restored = page.waitForResponse(
      (r) => r.url().endsWith("/restore") && r.request().method() === "POST",
    );
    await dialog.getByRole("button", { name: "确认恢复", exact: true }).click();
    const response = await restored;
    expect(response.ok(), await response.text()).toBe(true);
    const receipt = await response.json();
    const after = await state(page);
    expect(after.value.noteLibrary.notes).toEqual(
      original.value.noteLibrary.notes,
    );
    expect(after.revision).toBeGreaterThan(changed.revision);
    const directory = await (
      await page.request.get("/local-api/v1/user/directory", { headers })
    ).json();
    expect(
      (await stat(join(directory.current, "backups", receipt.safetyBackup)))
        .size,
    ).toBeGreaterThan(0);
    const stale = await page.request.put("/local-api/v1/user/state", {
      headers,
      data: {
        value: next,
        expectedRevision: changed.revision,
        expectedStoreId: changed.storeId,
      },
    });
    expect(stale.status()).toBe(409);
    await info.attach("restore-receipt", {
      body: JSON.stringify(receipt),
      contentType: "application/json",
    });
  });

  test("DN-DATA-02 目录迁移重启生效、原件保留、无效和非空目录被拒绝", async ({
    page,
    desktopApp,
  }, info) => {
    test.setTimeout(150_000);
    await page.goto("/");
    const before = await state(page);
    const location = await (
      await page.request.get("/local-api/v1/user/directory", { headers })
    ).json();
    expect(location.current).toContain(".debug-instances/");
    const target = join(dirname(location.current), "迁移 空格");
    const busy = join(dirname(location.current), "非空");
    await mkdir(busy, { recursive: true });
    await writeFile(join(busy, "保留.txt"), "keep");
    for (const path of ["relative", busy, join(location.current, "nested")]) {
      const invalid = await page.request.put("/local-api/v1/user/directory", {
        headers,
        data: { path, migrate: true },
      });
      expect(invalid.status()).toBe(422);
    }
    const dialog = await backupDialog(page);
    await dialog.getByRole("button", { name: "用户数据", exact: true }).click();
    await dialog.getByRole("button", { name: "更改目录", exact: true }).click();
    const change = page.getByRole("dialog", { name: "更改用户数据目录" });
    await change.getByRole("textbox", { name: "数据文件夹" }).fill(target);
    await change.getByRole("button", { name: "保存路径" }).click();
    expect(
      (
        await page.request
          .get("/local-api/v1/user/directory", { headers })
          .then((r) => r.json())
      ).pending.path,
    ).toBe(target);
    await desktopApp.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({
        response: 0,
        checkboxChecked: false,
      });
    });
    const pid = Number(
      execFileSync("lsof", ["-tiTCP:43127", "-sTCP:LISTEN"], {
        encoding: "utf8",
      }).trim(),
    );
    expect(
      execFileSync("ps", ["-p", String(pid), "-o", "command="], {
        encoding: "utf8",
      }),
    ).toContain("SolveMate.app/Contents/Resources/local/");
    const loaded = page.waitForEvent("load", { timeout: 90_000 });
    process.kill(pid, "SIGKILL");
    await loaded;
    await expect(
      page.getByRole("navigation", { name: "功能菜单" }),
    ).toBeVisible();
    const current = await (
      await page.request.get("/local-api/v1/user/directory", { headers })
    ).json();
    expect(current.current).toBe(target);
    expect(current.pending).toBeNull();
    expect((await state(page)).value.noteLibrary).toEqual(
      before.value.noteLibrary,
    );
    expect(
      (await stat(join(location.current, "app.sqlite3"))).size,
    ).toBeGreaterThan(0);
    expect(await readFile(join(busy, "保留.txt"), "utf8")).toBe("keep");
    await info.attach("migration", {
      body: JSON.stringify(current),
      contentType: "application/json",
    });
  });

  test("DN-DATA-03 删除确认始终显示实际目录，取消保留，陈旧确认拒绝删除", async ({
    page,
  }) => {
    await page.goto("/");
    const before = await state(page);
    const plan = await (
      await page.request.get("/local-api/v1/user/directory/cleanup", {
        headers,
      })
    ).json();
    expect(plan.directory).toContain(".debug-instances/");
    const dialog = await backupDialog(page);
    await dialog.getByRole("button", { name: "用户数据", exact: true }).click();
    await dialog
      .getByRole("button", { name: "删除用户数据", exact: true })
      .click();
    const confirm = page.getByRole("alertdialog", {
      name: "删除用户数据",
      exact: true,
    });
    await expect(confirm).toContainText(plan.directory);
    // 安装版删除后退出应用，网页版只删除数据。
    await expect(
      confirm.getByRole("button", {
        name: desktop ? "删除并退出" : "删除用户数据",
        exact: true,
      }),
    ).toBeVisible();
    await confirm.getByRole("button", { name: "取消", exact: true }).click();
    expect((await state(page)).storeId).toBe(before.storeId);
    const stale = await page.request.delete(
      "/local-api/v1/user/directory/cleanup",
      { headers, data: { ...plan, storeId: "stale-test-id" } },
    );
    expect(stale.status()).toBe(422);
    expect((await stale.json()).detail).toContain("目录已变化");
    expect((await state(page)).value.noteLibrary).toEqual(
      before.value.noteLibrary,
    );
  });

  test("DN-DATA-04 实际删除专用用户目录并退出桌面，目录外文件保留", async ({
    page,
    desktopApp,
  }, info) => {
    await page.goto("/");
    const plan = await (
      await page.request.get("/local-api/v1/user/directory/cleanup", {
        headers,
      })
    ).json();
    expect(plan.directory).toContain(".debug-instances/");
    const managed = join(plan.directory, "uploads", "桌面删除验证.txt");
    await mkdir(dirname(managed), { recursive: true });
    await writeFile(managed, "仅本例的用户文件");
    const sentinel = join(dirname(plan.directory), "删除范围外.txt");
    await writeFile(sentinel, "保留");
    const dialog = await backupDialog(page);
    await dialog.getByRole("button", { name: "用户数据", exact: true }).click();
    await dialog
      .getByRole("button", { name: "删除用户数据", exact: true })
      .click();
    const confirm = page.getByRole("alertdialog", {
      name: "删除用户数据",
      exact: true,
    });
    await expect(confirm).toContainText(plan.directory);
    await info.attach("registered-cleanup-directory", {
      body: JSON.stringify(plan),
      contentType: "application/json",
    });
    const closed = desktopApp.waitForEvent("close");
    await confirm
      .getByRole("button", { name: "删除并退出", exact: true })
      .click();
    await closed;
    await expect
      .poll(async () => {
        try {
          await stat(managed);
          return true;
        } catch {
          return false;
        }
      })
      .toBe(false);
    expect(await readFile(sentinel, "utf8")).toBe("保留");
    const freshId = execFileSync(
      "python3",
      [
        "-c",
        "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); print(c.execute(\"SELECT value FROM metadata WHERE id='storeId'\").fetchone()[0])",
        join(plan.directory, "app.sqlite3"),
      ],
      { encoding: "utf8" },
    ).trim();
    expect(freshId).not.toBe(plan.storeId);
  });
});

test.describe("网页版应用更新未保存保护与重试", () => {
  test.skip(desktop, "Service Worker 更新只属于 Web");

  const headers = { "X-SolveMate-Client": "web" };

  let originalContentUrl: string | undefined;

  test.beforeEach(async ({ page, request }) => {
    // 全新数据目录首次打开应用后才写入初始记录。
    await page.goto("/");
    let value: { settings: { contentServiceUrl?: string } } | null = null;
    await expect
      .poll(async () => {
        const response = await request.get("/local-api/v1/user/state", {
          headers,
        });
        value = response.ok() ? (await response.json()).value : null;
        return value !== null;
      })
      .toBe(true);
    originalContentUrl = value!.settings.contentServiceUrl;
  });

  test.afterEach(async ({ page, request, baseURL }) => {
    // 故障注入的地址不能留给后续用例；只恢复本用例修改的配置，保留测试产出。
    await page.close();
    const response = await request.get("/local-api/v1/user/state", { headers });
    expect(response.ok()).toBe(true);
    const snapshot = await response.json();
    const settings = { ...snapshot.value.settings };
    if (originalContentUrl === undefined) delete settings.contentServiceUrl;
    else settings.contentServiceUrl = originalContentUrl;
    const changes = recordChanges(snapshot.value, {
      ...snapshot.value,
      settings,
    });
    if (!changes.length) return;
    const restored = await request.put("/local-api/v1/user/records", {
      headers: { ...headers, Origin: new URL(baseURL!).origin },
      data: { storeId: snapshot.storeId, changes },
    });
    expect(restored.ok()).toBe(true);
    const verified = await request.get("/local-api/v1/user/state", { headers });
    expect((await verified.json()).value.settings.contentServiceUrl).toBe(
      originalContentUrl,
    );
  });

  async function waitingUpdate(page: Page) {
    await page.addInitScript(() => {
      const waiting = Object.assign(new EventTarget(), {
        state: "installed",
        postMessage: () => {
          document.documentElement.dataset.updateRequested = "true";
        },
      });
      const registration = Object.assign(new EventTarget(), {
        active: new EventTarget(),
        installing: null,
        waiting: waiting as typeof waiting | null,
      });
      const worker = Object.assign(new EventTarget(), {
        controller: registration.active,
        register: async () => registration,
        ready: Promise.resolve(registration),
      });
      Object.defineProperty(navigator, "serviceWorker", { value: worker });
      window.addEventListener("test:activate-update", () => {
        registration.waiting = null;
        registration.active = waiting;
        worker.controller = waiting;
        waiting.state = "activated";
        worker.dispatchEvent(new Event("controllerchange"));
      });
    });
    await page.goto("/");
    const entry = page.getByRole("button", {
      name: "应用更新：新版就绪",
      exact: true,
    });
    const popup = page.getByRole("dialog", { name: "应用更新", exact: true });
    return {
      entry,
      popup,
      apply: popup.getByRole("button", { name: "更新应用", exact: true }),
      unsaved: popup.getByText(
        "表单内容尚未保存，请先保存或取消修改，再更新应用。",
        { exact: true },
      ),
    };
  }

  test("表单保存成功后，更新提示清除，等待用户再次更新", async ({ page }) => {
    const update = await waitingUpdate(page);
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "笔记", exact: true })
      .click();
    await page.getByRole("button", { name: "新建笔记", exact: true }).click();
    await page.getByRole("button", { name: "开始编辑", exact: true }).click();
    const reader = page.getByRole("region", { name: "笔记阅读区" });
    await reader
      .getByRole("textbox", { name: "笔记标题" })
      .fill("更新前保存笔记");
    await reader
      .locator('[contenteditable="true"][aria-label="笔记正文"]')
      .fill("有修改的正文");
    await update.entry.click();
    await update.apply.click();
    await expect(update.unsaved).toBeVisible();
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-update-requested",
      "true",
    );
    await update.popup
      .getByRole("button", { name: "关闭应用更新详情" })
      .click();

    const commit = Promise.withResolvers<void>();
    await page.route("**/local-api/v1/user/records", async (route) => {
      if (
        route.request().method() === "PUT" &&
        route.request().postData()?.includes("更新前保存笔记")
      )
        await commit.promise;
      await route.continue();
    });
    await reader.getByRole("button", { name: "保存", exact: true }).click();
    await update.entry.click();
    try {
      await expect(
        update.popup.getByText("正在保存当前内容，请稍后再更新应用。", {
          exact: true,
        }),
      ).toBeVisible();
    } finally {
      commit.resolve();
    }
    await expect(
      reader.getByRole("button", { name: "编辑笔记", exact: true }),
    ).toBeVisible();
    await expect(update.popup.getByRole("alert")).toHaveCount(0);
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-update-requested",
      "true",
    );
    await update.apply.click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-update-requested",
      "true",
    );
  });

  test("新版接管时新开的表单仍受保护，取消后可重新更新", async ({ page }) => {
    const update = await waitingUpdate(page);
    await update.entry.click();
    await update.apply.click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-update-requested",
      "true",
    );
    await page.getByRole("button", { name: "用户菜单", exact: true }).click();
    await page.getByRole("button", { name: "账号设置", exact: true }).click();
    const profile = page.getByRole("dialog", { name: "账号设置", exact: true });
    const name = profile.getByRole("textbox", { name: "昵称", exact: true });
    const original = await name.inputValue();
    await name.fill(original === "保留的昵称" ? "不同的昵称" : "保留的昵称");
    await page.evaluate(() =>
      window.dispatchEvent(new Event("test:activate-update")),
    );
    await expect(profile).toBeVisible();
    await expect(
      page.locator('button[aria-label="应用更新：新版就绪"]'),
    ).toHaveCount(1);
    await profile.getByRole("button", { name: "取消", exact: true }).click();
    await update.entry.click();
    await expect(update.unsaved).toHaveCount(0);
    await expect(update.apply).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "应用更新：正在更新…", exact: true }),
    ).toHaveCount(0);
    const reloaded = page.waitForEvent("framenavigated", {
      predicate: (frame) => frame === page.mainFrame(),
    });
    await update.apply.click();
    await reloaded;
  });

  test("社区内容地址保存失败时保留输入，重试成功后解除更新拦截", async ({
    page,
  }) => {
    const update = await waitingUpdate(page);
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "发现", exact: true })
      .click();
    await page
      .getByRole("region", { name: "发现", exact: true })
      .getByRole("button", { name: "社区内容", exact: true })
      .click();
    await page.getByRole("button", { name: "社区设置", exact: true }).click();
    const settings = page.getByRole("dialog", {
      name: "社区内容",
      exact: true,
    });
    const address = settings.getByRole("textbox", { name: "服务地址" });
    const replacement = `http://127.0.0.1:8000/verify-${Date.now()}/api/v1`;
    await address.fill(replacement);
    let fail = true;
    await page.route("**/local-api/v1/user/records", async (route) => {
      if (
        fail &&
        route.request().method() === "PUT" &&
        route.request().postData()?.includes(replacement)
      ) {
        fail = false;
        await route.fulfill({
          status: 422,
          json: { detail: "专项验收：保存失败" },
        });
      } else {
        await route.continue();
      }
    });
    await settings.getByRole("button", { name: "保存", exact: true }).click();
    await expect(settings.getByRole("alert")).toBeVisible();
    await expect(address).toHaveValue(replacement);
    await settings.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      settings.getByRole("button", { name: "保存", exact: true }),
    ).toBeDisabled();
    await expect(settings.getByRole("alert")).toHaveCount(0);
    await settings
      .getByRole("button", { name: "关闭社区内容", exact: true })
      .click();
    await update.entry.click();
    await expect(update.unsaved).toHaveCount(0);
    await update.apply.click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-update-requested",
      "true",
    );
  });
});

test.describe("备份文件格式校验与无效数据目录拦截", () => {
  // 对应 docs/testing/test-cases.md 中标记为 robustness-2.spec.ts 的用例。
  // 样本位于 e2e/fixtures，由 e2e/fixtures/generate.py 生成。

  const fixture = (name: string) =>
    path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", name);

  async function openBackup(page: Page) {
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await page.getByRole("button", { name: /^备份与恢复/ }).click();
    return page.getByRole("dialog", { name: "备份与恢复", exact: true });
  }

  test("恢复备份拒绝损坏、外来和不支持的文件（SYS-22）", async ({ page }) => {
    await page.goto("/");
    const dialog = await openBackup(page);
    const input = dialog.locator('input[type="file"]');
    const error = dialog.getByRole("alert");
    const broken = "备份文件无效或已损坏，请重新选择完整的 ZIP 备份。";

    for (const name of ["backup-invalid.zip", "backup-foreign.zip"]) {
      await input.setInputFiles(fixture(name));
      await expect(error).toHaveText(broken);
    }
    await input.setInputFiles({
      name: "empty.zip",
      mimeType: "application/zip",
      buffer: Buffer.alloc(0),
    });
    await expect(error).toHaveText(broken);
    await input.setInputFiles(fixture("backup-future-version.zip"));
    await expect(error).toHaveText(
      "当前版本不支持该备份格式，请使用对应版本恢复。",
    );
    await input.setInputFiles(fixture("not-material.txt"));
    await expect(error).toHaveText("请选择不超过 4 GiB 的 ZIP 备份。");
    await expect(page.getByRole("button", { name: "确认恢复" })).toHaveCount(0);

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test("更改数据路径校验无效目录，取消不改设置（SYS-24）", async ({ page }) => {
    await page.goto("/");
    const backup = await openBackup(page);
    await backup.getByRole("button", { name: "用户数据", exact: true }).click();
    const change = backup.getByRole("button", { name: "更改目录" });
    const configurable = await expect(change)
      .toBeEnabled({ timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    test.skip(!configurable, "当前环境不允许更改数据路径");
    await expect(backup.getByRole("button", { name: "撤销切换" })).toHaveCount(
      0,
    );
    await change.click();

    const dialog = page.getByRole("dialog", { name: "更改用户数据目录" });
    const folder = dialog.getByRole("textbox", { name: "数据文件夹" });
    const migrate = dialog.getByRole("checkbox", {
      name: "将现有数据复制到新目录",
    });
    const save = dialog.getByRole("button", { name: "保存路径" });
    const error = dialog.getByRole("alert");

    await folder.fill("");
    await expect(save).toBeDisabled();
    await folder.fill("relative/solvemate-data");
    await save.click();
    await expect(error).toHaveText("请输入完整的文件夹路径。");
    await folder.fill(path.resolve("package.json"));
    await save.click();
    await expect(error).toHaveText("请选择文件夹。");
    await migrate.check();
    await folder.fill(path.resolve("e2e"));
    await save.click();
    await expect(error).toHaveText(
      "迁移需要空文件夹。若要使用已有用户数据，请关闭迁移并选择其数据目录。",
    );

    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(backup.getByRole("button", { name: "撤销切换" })).toHaveCount(
      0,
    );
  });
});

test.describe("通用设置、输出路径与社区地址配置", () => {
  // 使用当前应用与本机快照，写入和模型请求在本用例内拦截，不调用真实模型。
  async function setup(page: Page) {
    const response = await page.request.get("/local-api/v1/user/state", {
      headers: { "X-SolveMate-Client": "web" },
    });
    expect(response.ok()).toBe(true);
    const snapshot = (await response.json()) as {
      storeId: string;
      revision: number;
      value: AppData;
    };
    const base = conversationFixture(snapshot.value);
    delete base.research;
    delete base.material;
    delete base.noteId;
    base.id = "ui-paths-validation";
    base.selection = null;
    base.title = "链接与普通对话验证";
    base.status = "active";
    base.example = false;
    base.messages = [
      { id: "ui-user", role: "user", content: "展示文件" },
      {
        id: "ui-assistant",
        role: "assistant",
        content:
          "[网页](https://example.org/report)\n\n[输出文件](file:///tmp/result.pdf)\n\n`./output/result.pdf`",
      },
    ];
    base.turns = [];
    base.binding = null;
    base.bindings = [];
    snapshot.value.conversations = [base];
    // 技能切换用固定夹具，不依赖个人技能是否已修改、重命名或删除。
    snapshot.value.skillDrafts = {};
    snapshot.value.questionResearch = {
      source: null,
      conversationId: null,
      skills: [{ ...pptSkill, source: "user" }],
      selectedSkillId: null,
    };
    const opened: Record<string, unknown>[] = [];
    const resolved: Record<string, unknown>[] = [];
    let path = "/tmp/default-output";
    let configured: string | null = null;
    let failOpen = false;
    await page.route("**/local-api/v1/user/**", async (route) => {
      const request = route.request(),
        url = new URL(request.url()).pathname;
      if (url.endsWith("/state")) return route.fulfill({ json: snapshot });
      if (url.endsWith("/records")) {
        const changes =
          request.method() === "PUT" ? request.postDataJSON().changes : [];
        if (request.method() === "PUT") {
          snapshot.value = applyRecords(snapshot.value, changes);
          snapshot.revision++;
        }
        return route.fulfill({
          json: {
            storeId: snapshot.storeId,
            revision: snapshot.revision,
            changes,
          },
        });
      }
      if (url.includes("/send-queue/"))
        return route.fulfill({
          json: {
            paused: true,
            items: [
              {
                id: "q1",
                revision: 1,
                submitted: 1,
                text: "第一条排队消息",
                references: [],
                readingContext: null,
              },
              {
                id: "q2",
                revision: 1,
                submitted: 2,
                text: "第二条排队消息",
                references: [],
                readingContext: null,
              },
            ],
          },
        });
      if (url.endsWith("/paths/choose")) {
        expect(request.headers()["content-type"]).toBe("application/json");
        return route.fulfill({ json: { path: "/tmp/中文 文件夹" } });
      }
      if (url.endsWith("/paths/resolve")) {
        resolved.push(request.postDataJSON());
        return route.fulfill({ json: { path: "/tmp/结果%20 文件.pptx" } });
      }
      if (url.endsWith("/paths")) {
        if (request.method() === "PUT") {
          configured = request.postDataJSON().path;
          path = configured ?? "/tmp/default-output";
        }
        return route.fulfill({
          json: {
            output: path,
            configured,
            default: "/tmp/default-output",
            workspace: "/tmp/original-workspace",
          },
        });
      }
      if (url.endsWith("/open")) {
        opened.push(request.postDataJSON());
        return route.fulfill(
          failOpen
            ? {
                status: 422,
                json: {
                  detail: "文件或文件夹已不存在，请确认是否移动或删除。",
                },
              }
            : { json: { opened: true } },
        );
      }
      if (request.method() !== "GET")
        return route.fulfill({
          status: 400,
          json: { detail: "该验证不提交真实用户修改" },
        });
      await route.continue();
    });
    await page.route("**/local-api/v1/turns", (route) =>
      route.fulfill({ status: 400, json: { detail: "该验证不调用模型" } }),
    );
    await mockAiSettings(page);
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "机器人", exact: true })
      .click();
    return {
      opened,
      resolved,
      fail: (value = true) => {
        failOpen = value;
      },
      chat: page.getByRole("region", { name: "聊天栏" }),
    };
  }

  test("设置弹窗保持一致，路径保存、重开、只读与社区页签", async ({ page }) => {
    test.setTimeout(60_000);
    const { opened } = await setup(page);
    async function open(name: string) {
      await page.getByRole("button", { name: "系统设置", exact: true }).click();
      await page.getByRole("button", { name, exact: true }).click();
    }
    await open("通用设置");
    let dialog = page.getByRole("dialog", { name: "通用设置", exact: true });
    await expect(dialog).toContainText("/tmp/default-output");
    await dialog
      .getByRole("button", { name: "选择文件夹", exact: true })
      .click();
    await expect(dialog).toContainText("/tmp/中文 文件夹");
    await dialog
      .getByRole("button", { name: "工作区路径", exact: true })
      .click();
    await expect(dialog).toContainText("/tmp/original-workspace");
    await expect(
      dialog.getByRole("button", { name: "选择文件夹", exact: true }),
    ).toHaveCount(0);
    await expect(dialog).toContainText("只读");
    await dialog
      .getByRole("button", { name: "关闭通用设置", exact: true })
      .click();
    await open("通用设置");
    dialog = page.getByRole("dialog", { name: "通用设置", exact: true });
    await expect(dialog).toContainText("/tmp/中文 文件夹");
    await page.screenshot({
      path: test.info().outputPath("general-settings.png"),
    });
    await dialog.getByRole("button", { name: "恢复默认", exact: true }).click();
    await expect(dialog).toContainText("/tmp/default-output");
    await dialog
      .getByRole("button", { name: "关闭通用设置", exact: true })
      .click();
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    const menu = page.getByRole("dialog", { name: "系统设置选项" });
    await expect(
      menu.getByRole("button", { name: "社区内容", exact: true }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "发现", exact: true })
      .click();
    const content = page.getByRole("region", { name: "社区内容", exact: true });
    await expect(
      content.getByRole("button", { name: "检查更新", exact: true }),
    ).toBeVisible();
    await content
      .getByRole("button", { name: "社区设置", exact: true })
      .click();
    const community = page.getByRole("dialog", {
      name: "社区内容",
      exact: true,
    });
    await expect(community.getByLabel("服务地址")).toBeVisible();
    await expect(
      community.getByRole("button", { name: "浏览社区内容" }),
    ).toHaveCount(0);
    const address = community.getByLabel("服务地址");
    const initial = await address.inputValue();
    const replacement = "http://localhost:8000/api/v1";
    await address.fill("invalid-url");
    await community.getByRole("button", { name: "保存", exact: true }).click();
    await expect(community.getByRole("alert")).toBeVisible();
    await address.fill(replacement);
    await page.route("**/local-api/v1/user/records", async (route) => {
      if (route.request().method() === "PUT")
        return route.fulfill({ status: 503, json: { detail: "验证保存失败" } });
      return route.fallback();
    });
    await community.getByRole("button", { name: "保存", exact: true }).click();
    await expect(community.getByRole("alert")).toBeVisible();
    await expect(address).toHaveValue(replacement);
    await page.unroute("**/local-api/v1/user/records");
    await community.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      community.getByRole("button", { name: "保存", exact: true }),
    ).toBeDisabled();
    await community
      .getByRole("button", { name: "关闭社区内容", exact: true })
      .click();
    await page.reload();
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name: "发现", exact: true })
      .click();
    await expect(content).not.toContainText("系统设置 → 社区内容");
    await content
      .getByRole("button", { name: "社区设置", exact: true })
      .click();
    await expect(address).toHaveValue(replacement);
    await community
      .getByRole("button", { name: "恢复默认", exact: true })
      .click();
    await expect(address).not.toHaveValue(replacement);
    await address.fill(initial);
    await community.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      community.getByRole("button", { name: "保存", exact: true }),
    ).toBeDisabled();
    await address.fill(replacement);
    page.once("dialog", (dialog) => dialog.dismiss());
    await community
      .getByRole("button", { name: "关闭社区内容", exact: true })
      .click();
    await expect(address).toHaveValue(replacement);
    page.once("dialog", (dialog) => dialog.accept());
    await community
      .getByRole("button", { name: "关闭社区内容", exact: true })
      .click();
    await content
      .getByRole("button", { name: "社区设置", exact: true })
      .click();
    await expect(address).toHaveValue(initial);
    await page.screenshot({
      path: test.info().outputPath("community-settings-address.png"),
    });
    await community
      .getByRole("button", { name: "软件官网", exact: true })
      .click();
    await community
      .getByRole("button", { name: "打开官网", exact: true })
      .click();
    expect(opened.at(-1)?.target).toBe(
      "https://hakucasey.github.io/SolveMate/",
    );
    await page.screenshot({
      path: test.info().outputPath("community-settings.png"),
    });
    await page.setViewportSize({ width: 900, height: 700 });
    await expect(
      community.getByRole("button", { name: "打开官网", exact: true }),
    ).toBeVisible();
    const bounds = await community.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(900);
    await page.screenshot({
      path: test.info().outputPath("community-settings-narrow.png"),
    });
  });
});

test.describe("路径与数据目录异常恢复与冲突同步", () => {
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

  test("输出路径保存冲突后读取最新配置，再次操作能够保存", async ({ page }) => {
    await protectData(page);
    let current: string | null = "/tmp/原输出目录";
    let reads = 0;
    const info = () => ({
      output: current ?? "/tmp/默认目录",
      configured: current,
      default: "/tmp/默认目录",
      workspace: "/tmp/工作区",
    });
    await page.route("**/local-api/v1/user/paths", async (route) => {
      if (route.request().method() === "GET") {
        reads++;
        return route.fulfill({ json: info() });
      }
      const body = route.request().postDataJSON();
      if (body.expected !== current)
        return route.fulfill({
          status: 409,
          json: {
            detail: "输出路径已更新，请重新读取。",
            code: "revision_conflict",
          },
        });
      current = body.path;
      return route.fulfill({ json: info() });
    });
    await page.goto("/");
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await page.getByRole("button", { name: "通用设置", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "通用设置" });
    await expect(
      dialog.getByText("/tmp/原输出目录", { exact: true }),
    ).toBeVisible();
    const count = reads;
    current = "/tmp/另一窗口的输出目录";
    await dialog.getByRole("button", { name: "恢复默认", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText("输出路径已更新");
    await expect.poll(() => reads).toBeGreaterThan(count);
    await expect(dialog.getByText(current, { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "恢复默认", exact: true }).click();
    await expect(
      dialog.getByText("/tmp/默认目录", { exact: true }),
    ).toBeVisible();
    expect(current).toBeNull();
  });

  test("用户数据目录首次读取失败后能恢复，刷新不覆盖正在编辑的路径", async ({
    page,
  }) => {
    await protectData(page);
    let unavailable = true;
    let current = "/tmp/用户数据";
    let reads = 0;
    await page.route("**/local-api/v1/user/directory", async (route) => {
      reads++;
      return unavailable
        ? route.fulfill({ status: 503, json: { detail: "目录服务暂不可用" } })
        : route.fulfill({
            json: {
              current,
              default: current,
              pending: null,
              error: "",
              configurable: true,
            },
          });
    });
    await page.goto("/");
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await page.getByRole("button", { name: /^备份与恢复/ }).click();
    const dialog = page.getByRole("dialog", { name: "备份与恢复" });
    await dialog.getByRole("button", { name: "用户数据", exact: true }).click();
    await expect.poll(() => reads).toBeGreaterThan(0);
    unavailable = false;
    await page.waitForTimeout(1100);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(dialog.getByText(current, { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "更改目录", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "更改用户数据目录" });
    await editor.getByLabel("数据文件夹").fill("/tmp/尚未保存的目录");
    current = "/tmp/外部已更改的目录";
    await page.waitForTimeout(1100);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(editor.getByLabel("数据文件夹")).toHaveValue(
      "/tmp/尚未保存的目录",
    );
    await editor.getByRole("button", { name: "取消", exact: true }).click();
    await expect(dialog.getByText(current, { exact: true })).toBeVisible();
  });
});

test.describe("本机接口来源校验与跨站写入拦截", () => {
  // 网页版与安装版共用；网页版在已有用户数据上运行。
  test.skip(!writableInstance, "需要 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据");

  const headers = {
    "X-SolveMate-Client": "web",
    Origin: origin,
  };

  test("DN-FLOW-04 本机接口拒绝外部来源、缺少标识及跨站写入", async ({
    page,
  }) => {
    const before = await (
      await page.request.get("/local-api/v1/user/state", { headers })
    ).json();
    const rejectedHeaders: Record<string, string>[] = [
      { Origin: "https://example.org", "X-SolveMate-Client": "web" },
      { Origin: origin },
      { "X-SolveMate-Client": "web" },
    ];
    for (const extraHTTPHeaders of rejectedHeaders) {
      const response = await page.request.put("/local-api/v1/user/state", {
        headers: extraHTTPHeaders,
        data: { value: before.value, expectedRevision: before.revision },
      });
      expect(response.status()).toBe(403);
    }
    expect(
      (
        await (
          await page.request.get("/local-api/v1/user/state", { headers })
        ).json()
      ).value,
    ).toEqual(before.value);
  });
});

test.describe("诊断日志导出与桌面学习计时统计", () => {
  // 网页版与安装版共用；需要真实窗口的步骤通过 nativeApp 区分。网页版在长期使用的
  // 独立实例上运行，每例创建自己命名唯一的数据，结束后归档本例新建的进行中对话。
  test.skip(!writableInstance, "需要 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据");
  const headers = {
    "X-SolveMate-Client": "web",
    Origin: origin,
  };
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
  async function nav(page: Page, name: string) {
    await page
      .getByRole("navigation", { name: "功能菜单" })
      .getByRole("button", { name, exact: true })
      .click();
  }
  async function openNote(page: Page, title: string) {
    await nav(page, "笔记");
    const list = page.getByRole("region", { name: "笔记列表" });
    await list.getByRole("button", { name: "未分类", exact: true }).click();
    await list.getByRole("button", { name: title, exact: true }).click();
  }

  test("DN-EXTRA-15 桌面诊断日志导出包含实际数据", async ({
    page,
    nativeApp,
  }, info) => {
    let bytes: Buffer | undefined;
    await page.goto("/");
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    await page.getByRole("button", { name: /^备份与恢复(?: |$)/ }).click();
    await page.getByRole("button", { name: "诊断", exact: true }).click();
    // 安装版由窗口会话保存下载，网页版由浏览器下载。
    await nativeApp?.evaluate(({ BrowserWindow }, targetPath) => {
      BrowserWindow.getAllWindows()[0].webContents.session.once(
        "will-download",
        (_event, item) => item.setSavePath(targetPath),
      );
    }, info.outputPath("diagnostics.json"));
    const download = nativeApp ? null : page.waitForEvent("download");
    await page
      .getByRole("button", { name: "导出诊断日志", exact: true })
      .click();
    await (await download)?.saveAs(info.outputPath("diagnostics.json"));
    await expect
      .poll(async () => {
        bytes = await readFile(info.outputPath("diagnostics.json")).catch(
          () => undefined,
        );
        return bytes?.length ?? 0;
      })
      .toBeGreaterThan(20);
    const value = JSON.parse(bytes!.toString());
    expect(JSON.stringify(value)).toContain("learningDatabase");
  });

  test("DN-EXTRA-26 桌面学习计时跨日、五分钟空闲停止、重复时间段不累计", async ({
    page,
  }) => {
    // 仅隔离本例使用的历史跨日日期，不清空整张 study_days 表。
    const targetDays = ["2020-06-15", "2020-06-16"];
    const restore = desktop ? null : await isolateStudyDays(origin, targetDays);
    try {
      await studyTiming(page, targetDays);
    } finally {
      restore?.();
    }
  });

  async function studyTiming(page: Page, targetDays: string[]) {
    // 只控制窗口时钟，计时组件、事件与本机服务的落盘逻辑均实际执行。
    const start = new Date(2020, 5, 16, 0, -2, 0, 0);
    await page.clock.install({ time: start });
    const title = `学习计时笔记 ${tag()}`;
    await addNote(page, title, "学习计时用笔记。");
    await page.goto("/");
    await openNote(page, title);
    const posted: { startMs: number; endMs: number }[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/user/study"))
        posted.push(...request.postDataJSON().intervals);
    });
    for (let i = 0; i < 7; i++) await page.clock.runFor(60000);
    const summary = async () => {
      const data: StudySummary = await (
        await page.request.get("/local-api/v1/user/study", { headers })
      ).json();
      return {
        storeId: data.storeId,
        days: data.days.filter((d) => targetDays.includes(d.date)),
      };
    };
    await expect
      .poll(async () =>
        (await summary()).days.reduce((n, d) => n + d.milliseconds, 0),
      )
      .toBeGreaterThanOrEqual(299000);
    const before = await summary();
    expect(before.days).toHaveLength(2);
    const total = before.days.reduce((n, d) => n + d.milliseconds, 0);
    expect(total).toBeLessThan(301000);
    await page.clock.runFor(120000);
    expect((await summary()).days).toEqual(before.days);
    expect(posted.length).toBeGreaterThan(0);
    const repeat = await page.request.post("/local-api/v1/user/study", {
      headers,
      data: { expectedStoreId: before.storeId, intervals: posted },
    });
    expect(repeat.ok(), await repeat.text()).toBe(true);
    expect(
      ((await repeat.json()).days as StudySummary["days"]).filter((d) =>
        targetDays.includes(d.date),
      ),
    ).toEqual(before.days);
  }
});

test.describe("独立空库学习段位回退与休息提醒", () => {
  // 请求 desktopApp 的用例只在安装版执行；其余为网页版与安装版共用。
  test.skip(!writableInstance, "需要 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据");

  test("DN-STUDY-01 WB-01 学习段位回退、休息统计与提醒确认，重开不重复提醒", async ({
    page,
  }, info) => {
    // 网页版单独启动空数据目录的临时本机服务，完全不改动共用测试实例的 study_days。
    const isolated = desktop ? null : await startIsolatedWebServer(origin);
    const targetOrigin = isolated?.origin ?? origin;
    const targetHeaders = {
      "X-SolveMate-Client": "web",
      Origin: targetOrigin,
    };
    try {
      const start = new Date();
      start.setDate(start.getDate() - 9);
      start.setHours(8, 0, 0, 0);
      const { storeId } = await (
        await page.request.get(`${targetOrigin}/local-api/v1/user/study`, {
          headers: targetHeaders,
        })
      ).json();
      const response = await page.request.post(
        `${targetOrigin}/local-api/v1/user/study`,
        {
          headers: targetHeaders,
          data: {
            expectedStoreId: storeId,
            intervals: [
              {
                startMs: start.getTime(),
                endMs: start.getTime() + 8 * 3_600_000,
              },
            ],
          },
        },
      );
      expect(response.ok(), await response.text()).toBe(true);
      const saved = await response.json();
      expect(saved.rank).toMatchObject({
        milliseconds: 7 * 3_600_000,
        restDays: 8,
      });
      await page.goto(`${targetOrigin}/`);
      const dialog = page.getByRole("alertdialog", {
        name: "逆水行舟",
        exact: true,
      });
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText(
        "连续休息超过 7 天，累计学习段位已回退。",
      );
      await page.screenshot({ path: info.outputPath("rank-decline.png") });
      await dialog.getByRole("button", { name: "好的", exact: true }).click();
      await expect(dialog).toBeHidden();
      await page.reload();
      await page
        .getByRole("button", { name: "炼气 · 已点亮", exact: true })
        .click();
      await expect(
        page.getByText("连续学习/休息", { exact: true }),
      ).toBeVisible();
      await expect(page.getByText("0/8", { exact: false })).toBeVisible();
      await expect(dialog).toBeHidden();
      const current = await (
        await page.request.get(`${targetOrigin}/local-api/v1/user/study`, {
          headers: targetHeaders,
        })
      ).json();
      expect(current.rank.acknowledged).toBe(saved.rank.decline.id);
      expect(current.days[0].milliseconds).toBe(8 * 3_600_000);
    } finally {
      await isolated?.stop();
    }
  });
});

test.describe("嵌套弹窗键盘关闭待处理项（F-14）", () => {
  for (const focus of ["input", "button"]) {
    test.skip(`F-14 已知问题，用户暂不处理：嵌套弹窗 ${focus}`, async ({
      page,
    }) => {
      await page.route("**/local-api/**", (route) =>
        route.request().method() === "GET"
          ? route.continue()
          : route.fulfill({
              status: 503,
              json: { detail: "测试禁止真实写入" },
            }),
      );
      await page.route("**/local-api/v1/user/directory", (route) =>
        route.fulfill({
          json: { current: "/test/current", configurable: true, pending: null },
        }),
      );
      await page.goto("/");
      await page.getByRole("button", { name: "系统设置", exact: true }).click();
      await page.getByRole("button", { name: /^备份与恢复/ }).click();
      const parent = page.getByRole("dialog", {
        name: "备份与恢复",
        exact: true,
      });
      await parent
        .getByRole("button", { name: "用户数据", exact: true })
        .click();
      await parent
        .getByRole("button", { name: "更改目录", exact: true })
        .click();
      const child = page.getByRole("dialog", {
        name: "更改用户数据目录",
        exact: true,
      });
      await (
        focus === "input"
          ? child.getByLabel("数据文件夹")
          : child.getByRole("button", { name: "取消", exact: true })
      ).focus();
      await page.keyboard.press("Escape");
      await expect(child).toBeHidden();
      await expect(parent).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(parent).toBeHidden();
    });
  }
});
