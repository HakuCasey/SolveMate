declare global {
  var desktopRecoveryPrompts: unknown[];
  var desktopOriginalRequest: typeof import("electron").net.request;
}

import { test, expect } from "./desktop-fixture";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

test.skip(process.env.SOLVEMATE_E2E_DESKTOP !== "1", "仅在打包桌面应用中执行");
const headers = {
  "X-SolveMate-Client": "web",
  Origin: "http://127.0.0.1:43127",
};
const names = ["学科", "对话", "笔记", "教研室", "机器人", "发现"];

for (const [index, size] of [
  [1024, 680],
  [1280, 760],
  [1600, 1000],
].entries()) {
  for (const mode of ["白天模式", "夜间模式"]) {
    for (const [section, name] of names.entries()) {
      const id = `DN-VIS-${String(index * 12 + (mode === "夜间模式" ? 6 : 0) + section + 1).padStart(2, "0")}`;
      test(`${id} ${name} × ${mode} × ${size.join("×")}`, async ({
        page,
        desktopApp,
      }, info) => {
        // 真正调整 BrowserWindow，不以手机视口模拟代替桌面窗口。
        await desktopApp.evaluate(
          ({ BrowserWindow }, size) =>
            BrowserWindow.getAllWindows()[0].setContentSize(size[0], size[1]),
          size,
        );
        await page.goto("/");
        await page
          .getByRole("button", { name: "系统设置", exact: true })
          .click();
        await page.getByText("显示设置", { exact: true }).click();
        const modeButton = page.getByRole("button", {
          name: mode,
          exact: true,
        });
        await modeButton.click();
        await expect(modeButton).toHaveAttribute("aria-pressed", "true");
        await page.keyboard.press("Escape");
        const nav = page.getByRole("navigation", { name: "功能菜单" });
        const target = nav.getByRole("button", { name, exact: true });
        await target.click();
        await expect(target).toHaveAttribute("aria-pressed", "true");
        await expect(target).toBeInViewport({ ratio: 1 });
        const geometry = await page.evaluate(() => ({
          width: innerWidth,
          height: innerHeight,
          scrollWidth: document.documentElement.scrollWidth,
          scrollHeight: document.documentElement.scrollHeight,
        }));
        expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width + 1);
        expect(geometry.scrollHeight).toBeLessThanOrEqual(geometry.height + 1);
        if (name === "发现")
          await expect(
            page.getByRole("region", { name: "聊天栏" }),
          ).toHaveCount(0);
        else
          await expect(
            page.getByRole("region", { name: "聊天栏" }),
          ).toBeVisible();
        await page.screenshot({ path: info.outputPath(`${id}.png`) });
      });
    }
  }
}

test("DN-SYS-01 打包运行、沙箱、桥接与隔离数据目录", async ({
  page,
  desktopApp,
}) => {
  const identity = await desktopApp.evaluate(({ app, BrowserWindow }) => ({
    packaged: app.isPackaged,
    version: app.getVersion(),
    preferences: (
      BrowserWindow.getAllWindows()[0].webContents as Electron.WebContents & {
        getLastWebPreferences(): Electron.WebPreferences;
      }
    ).getLastWebPreferences(),
  }));
  expect(identity.packaged).toBe(true);
  expect(identity.preferences.contextIsolation).toBe(true);
  expect(identity.preferences.nodeIntegration).toBe(false);
  expect(identity.preferences.sandbox).toBe(true);
  expect(await page.evaluate(() => typeof window.require)).toBe("undefined");
  expect(
    await page.evaluate(
      () => !!window.solvemateAppUpdate && !!window.solvemateUserData,
    ),
  ).toBe(true);
  const paths = await (
    await page.request.get("/local-api/v1/user/paths", { headers })
  ).json();
  expect(JSON.stringify(paths)).toContain("desktop-");
});

test("DN-SYS-02 macOS 关闭隐藏、激活恢复、最小化恢复不丢草稿", async ({
  page,
  desktopApp,
}) => {
  await page.goto("/");
  await page
    .getByRole("region", { name: "会话列表" })
    .getByRole("button", { name: "新建对话", exact: true })
    .click();
  const input = page.getByRole("textbox", { name: "向阅读助手提问" });
  await input.fill("桌面窗口隐藏恢复验收");
  await desktopApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].close(),
  );
  expect(
    await desktopApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].isVisible(),
    ),
  ).toBe(false);
  expect((await page.request.get("/healthz")).ok()).toBe(true);
  await desktopApp.evaluate(({ app }) => app.emit("activate"));
  expect(
    await desktopApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].isVisible(),
    ),
  ).toBe(true);
  await expect(input).toHaveValue("桌面窗口隐藏恢复验收");
  await desktopApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].minimize(),
  );
  await desktopApp.evaluate(({ app }) => app.emit("activate"));
  await expect
    .poll(() =>
      desktopApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].isMinimized(),
      ),
    )
    .toBe(false);
  await expect(input).toHaveValue("桌面窗口隐藏恢复验收");
});

test("DN-SYS-03 第二实例退出并激活已有窗口", async ({ desktopApp }) => {
  const info = await desktopApp.evaluate(({ app, BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].hide();
    return { executable: app.getPath("exe"), profile: app.getPath("userData") };
  });
  const second = spawn(info.executable, [`--user-data-dir=${info.profile}`], {
    stdio: "ignore",
  });
  await expect.poll(() => second.exitCode, { timeout: 15_000 }).toBe(0);
  await expect
    .poll(() =>
      desktopApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].isVisible(),
      ),
    )
    .toBe(true);
  expect(
    await desktopApp.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows().length,
    ),
  ).toBe(1);
});

test("DN-SYS-04 本机服务异常退出后重新启动并恢复已保存数据", async ({
  page,
  desktopApp,
}) => {
  const before = await (
    await page.request.get("/local-api/v1/user/state", { headers })
  ).json();
  // 原生确认框的选择由测试提供；实际停止及重新拉起仍走打包主进程。
  await desktopApp.evaluate(({ dialog }) => {
    globalThis.desktopRecoveryPrompts = [];
    dialog.showMessageBox = async (...args: unknown[]) => {
      globalThis.desktopRecoveryPrompts.push(args.at(-1));
      return { response: 0, checkboxChecked: false };
    };
  });
  const pid = Number(
    execFileSync("lsof", ["-tiTCP:43127", "-sTCP:LISTEN"], {
      encoding: "utf8",
    }).trim(),
  );
  const command = execFileSync("ps", ["-p", String(pid), "-o", "command="], {
    encoding: "utf8",
  });
  expect(command).toContain(
    "SolveMate.app/Contents/Resources/local/solvemate-local/solvemate-local",
  );
  process.kill(pid, "SIGKILL");
  await expect
    .poll(() =>
      desktopApp.evaluate(() => globalThis.desktopRecoveryPrompts.length),
    )
    .toBe(1);
  await expect
    .poll(async () => {
      try {
        return Number(
          execFileSync("lsof", ["-tiTCP:43127", "-sTCP:LISTEN"], {
            encoding: "utf8",
          }).trim(),
        );
      } catch {
        return pid;
      }
    })
    .not.toBe(pid);
  await page.waitForURL("http://127.0.0.1:43127/**");
  await expect(
    page.getByRole("navigation", { name: "功能菜单" }),
  ).toBeVisible();
  const after = await (
    await page.request.get("/local-api/v1/user/state", { headers })
  ).json();
  expect(after.storeId).toBe(before.storeId);
  expect(after.value.robots).toEqual(before.value.robots);
  expect(after.value.noteLibrary).toEqual(before.value.noteLibrary);
});

for (const [index, filename] of [
  "中文 空格.txt",
  "百分%20号.txt",
  "a#b?.txt",
].entries()) {
  test(`DN-FILE-${String(index + 1).padStart(2, "0")} 本机文件解析和实际 Finder 定位 ${filename}`, async ({
    page,
  }, info) => {
    const path = resolve(info.outputPath(filename));
    await mkdir(resolve(info.outputDir), { recursive: true });
    await writeFile(path, "SolveMate desktop file acceptance\n");
    const target = pathToFileURL(path).href;
    const resolved = await page.request.post(
      "/local-api/v1/user/paths/resolve",
      { headers, data: { target } },
    );
    expect(resolved.ok()).toBe(true);
    expect((await resolved.json()).path).toBe(path);
    const opened = await page.request.post("/local-api/v1/user/open", {
      headers,
      data: { target },
    });
    expect(opened.ok()).toBe(true);
    // 向 Finder 查询实际选中项，不能仅凭接口 200 断定打开正确。
    await expect
      .poll(() =>
        execFileSync(
          "osascript",
          [
            "-e",
            'tell application "Finder" to get POSIX path of (item 1 of (get selection) as alias)',
          ],
          { encoding: "utf8" },
        ).trim(),
      )
      .toBe(path);
  });
}

test("DN-FILE-04 缺失文件、无基准相对路径及脚本拒绝打开", async ({
  page,
}, info) => {
  const script = info.outputPath("禁止执行.command");
  await writeFile(script, "#!/bin/sh\nexit 99\n");
  for (const [target, code] of [
    [pathToFileURL(info.outputPath("不存在.txt")).href, "path_missing"],
    ["relative.txt", "workspace_unknown"],
    [pathToFileURL(script).href, "executable_open_blocked"],
  ]) {
    const result = await page.request.post("/local-api/v1/user/open", {
      headers,
      data: { target, action: "open" },
    });
    expect(result.ok()).toBe(false);
    expect(JSON.stringify(await result.json())).toContain(code);
  }
  const missing = await page.request.post("/local-api/v1/user/paths/resolve", {
    headers,
    data: { target: pathToFileURL(info.outputPath("不存在.txt")).href },
  });
  expect(missing.ok()).toBe(true);
});

test("DN-UPD-01 桌面更新真实桥接显示当前版本与查询失败恢复", async ({
  page,
  desktopApp,
}) => {
  const version = await desktopApp.evaluate(({ app }) => app.getVersion());
  await page.getByRole("button", { name: /^应用更新：/ }).click();
  await expect(
    page.getByRole("dialog", { name: "应用更新", exact: true }),
  ).toContainText(`当前版本 v${version}`);
  await page.keyboard.press("Escape");
  // 模拟远端断开，保留原生 IPC、控制器与 UI 更新流程。
  await desktopApp.evaluate(({ net }) => {
    globalThis.desktopOriginalRequest = net.request;
    net.request = () => {
      throw new Error("Desktop audit offline");
    };
  });
  await page.evaluate(() => window.solvemateAppUpdate!.check());
  const failed = await page.evaluate(() =>
    window.solvemateAppUpdate!.getState(),
  );
  expect(failed.status).toBe("error");
  expect(failed.error).toBeTruthy();
  await desktopApp.evaluate(({ net }) => {
    net.request = globalThis.desktopOriginalRequest;
  });
  await page.evaluate(() => window.solvemateAppUpdate!.check());
  const recovered = await page.evaluate(() =>
    window.solvemateAppUpdate!.getState(),
  );
  expect(["current", "available"]).toContain(recovered.status);
});

test("DN-STUDY-01 实际学习记录回退、休息统计、确认后重开不重复提醒", async ({
  page,
}, info) => {
  const { storeId } = await (
    await page.request.get("/local-api/v1/user/study", { headers })
  ).json();
  const start = new Date();
  start.setDate(start.getDate() - 9);
  start.setHours(8, 0, 0, 0);
  const response = await page.request.post("/local-api/v1/user/study", {
    headers,
    data: {
      expectedStoreId: storeId,
      intervals: [
        { startMs: start.getTime(), endMs: start.getTime() + 8 * 3_600_000 },
      ],
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const saved = await response.json();
  expect(saved.rank).toMatchObject({
    milliseconds: 7 * 3_600_000,
    restDays: 8,
  });
  await page.reload();
  const dialog = page.getByRole("alertdialog", {
    name: "逆水行舟",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("连续休息超过 7 天，累计学习段位已回退。");
  await page.screenshot({ path: info.outputPath("rank-decline.png") });
  await dialog.getByRole("button", { name: "好的", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await page
    .getByRole("button", { name: "炼气 · 已点亮", exact: true })
    .click();
  await expect(page.getByText("连续学习/休息", { exact: true })).toBeVisible();
  await expect(page.getByText("0/8", { exact: false })).toBeVisible();
  await expect(dialog).toBeHidden();
  const current = await (
    await page.request.get("/local-api/v1/user/study", { headers })
  ).json();
  expect(current.rank.acknowledged).toBe(saved.rank.decline.id);
  expect(current.days[0].milliseconds).toBe(8 * 3_600_000);
});
