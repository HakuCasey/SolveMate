import { test, expect, type Page } from "./desktop-fixture";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { recordChanges } from "../apps/web/src/storage/application-records";

test.skip(process.env.SOLVEMATE_E2E_DESKTOP !== "1", "仅在打包桌面应用执行");
const headers = {
  "X-SolveMate-Client": "web",
  Origin: "http://127.0.0.1:43127",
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
  await page.getByRole("button", { name: "备份与恢复", exact: true }).click();
  return page.getByRole("dialog", { name: "备份与恢复", exact: true });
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
  next.noteLibrary.notes[0].title = "备份之后的修改";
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
    await dialog.getByRole("button", { name: "选择文件", exact: true }).click();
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
    "备份之后的修改",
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
    (await stat(join(directory.current, "backups", receipt.safetyBackup))).size,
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
    await page.request.get("/local-api/v1/user/directory/cleanup", { headers })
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
  await expect(
    confirm.getByRole("button", { name: "删除并退出" }),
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
    await page.request.get("/local-api/v1/user/directory/cleanup", { headers })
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
