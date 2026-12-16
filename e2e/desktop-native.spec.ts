import {
  test,
  expect,
  _electron,
  type ElectronApplication,
  type Locator,
  resizeWindow,
  desktop,
  origin,
  writableInstance,
  createDesktopTestDirectory,
} from "./desktop-fixture";
import {
  expectExplorerDirectory,
  expectExplorerSelection,
} from "./helpers/windows-explorer";
import { downloadTestUpdate } from "./helpers/windows-update";
import { mockAiSettings } from "./helpers/conversation";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { execFileSync, spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

declare global {
  var desktopRecoveryPrompts: unknown[];
  var desktopOriginalRequest: typeof import("electron").net.request;
}

test.describe("桌面启动生命周期、端口占用与旧库升级恢复", () => {
  test.use({ launchDesktopApp: false });

  test.skip(!desktop, "仅在实际打包应用执行启动故障测试");

  const executable = resolve(
    process.env.SOLVEMATE_DESKTOP_EXECUTABLE ??
      "apps/desktop/out/mac-arm64/SolveMate.app/Contents/MacOS/SolveMate",
  );

  const origin = "http://127.0.0.1:43127";

  const closed = new WeakSet<ElectronApplication>();

  async function stop(app: ElectronApplication) {
    if (!closed.has(app)) {
      closed.add(app);
      await app.close();
    }
    await expect
      .poll(
        async () => {
          try {
            await fetch(`${origin}/healthz`, {
              signal: AbortSignal.timeout(500),
            });
            return true;
          } catch {
            return false;
          }
        },
        { timeout: 20_000 },
      )
      .toBe(false);
  }

  test("DESK-05 Windows 安装后取消下载、重试和覆盖升级保留草稿", async ({}, info) => {
    test.skip(
      process.platform !== "win32" ||
        process.env.GITHUB_ACTIONS !== "true" ||
        process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
        !process.env.SOLVEMATE_WINDOWS_INSTALL,
      "只允许在独立的 Windows 托管运行器上安装",
    );
    test.setTimeout(360_000);
    const directory = await createDesktopTestDirectory(info);
    const profile = join(directory, "profile");
    await mkdir(join(profile, "desktop-session"), { recursive: true });
    const installDir = process.env.SOLVEMATE_WINDOWS_INSTALL!;
    expect(installDir).toBe(join(process.env.RUNNER_TEMP!, "SolveMateInstall"));
    expect(executable).toBe(join(installDir, "SolveMate.exe"));
    const install = (path: string) =>
      execFileSync(path, ["/S", "/currentuser", `/D=${installDir}`], {
        timeout: 120000,
      });
    const launch = () =>
      _electron.launch({
        executablePath: executable,
        args: [
          `--user-data-dir=${profile}`,
          "--host-resolver-rules=MAP hakucasey.github.io ~NOTFOUND, MAP github.com ~NOTFOUND",
        ],
        env: {
          ...process.env,
          SOLVEMATE_DESKTOP_USER_DIR: join(directory, "application"),
        },
        timeout: 90000,
      });
    const headers = { "X-SolveMate-Client": "web", Origin: origin };
    const endpoint = `${origin}/local-api/v1/user/state`;
    const version = JSON.parse(
      await readFile("apps/desktop/package.json", "utf8"),
    ).version;
    const draft = { text: `升级前草稿 ${crypto.randomUUID()}`, references: [] };
    const ready = async (app: ElectronApplication, expected: string) => {
      const page = await app.firstWindow();
      await expect(
        page.getByRole("navigation", { name: "功能菜单" }),
      ).toBeVisible({ timeout: 60000 });
      expect(
        await app.evaluate(({ app }) => [app.isPackaged, app.getVersion()]),
      ).toEqual([true, expected]);
      return page;
    };
    await expect(stat(installDir)).rejects.toMatchObject({ code: "ENOENT" });
    install(resolve("apps/desktop/out/SolveMate-0.0.0-x64-Setup.exe"));
    const old = await launch();
    let installer: string;
    let storeId: string;
    try {
      const page = await ready(old, "0.0.0");
      const initial = await (
        await page.request.get(endpoint, { headers })
      ).json();
      storeId = initial.storeId;
      expect(storeId).toBeTruthy();
      const saved = await page.request.put(
        `${origin}/local-api/v1/user/records`,
        {
          headers,
          data: {
            storeId,
            draftWriteId: "upgrade-draft",
            changes: [
              {
                kind: "drafts",
                owner: "",
                id: "question-research",
                before: null,
                after: { position: 0, value: draft },
              },
            ],
          },
        },
      );
      expect(saved.ok(), await saved.text()).toBe(true);
      installer = await downloadTestUpdate(old, page, version, directory);
    } finally {
      await stop(old);
    }
    install(installer);
    const upgraded = await launch();
    try {
      const page = await ready(upgraded, version);
      const after = await (
        await page.request.get(endpoint, { headers })
      ).json();
      expect(after.storeId).toBe(storeId);
      expect(after.value.drafts["question-research"]).toEqual(draft);
    } finally {
      await stop(upgraded);
    }
  });

  for (const [index, kind] of ["future", "corrupt"].entries()) {
    test(`DN-LIFE-0${index + 1} ${kind} 数据启动失败保留原件，恢复文件后重新启动`, async ({}, info) => {
      test.setTimeout(120_000);
      const root = await createDesktopTestDirectory(info);
      const profile = join(root, "profile");
      const application = join(root, "application");
      await mkdir(join(profile, "desktop-session"), { recursive: true });
      const launch = () =>
        _electron.launch({
          executablePath: executable,
          args: [`--user-data-dir=${profile}`],
          env: { ...process.env, SOLVEMATE_DESKTOP_USER_DIR: application },
          timeout: 90_000,
        });
      let app = await launch();
      try {
        const page = await app.firstWindow();
        await expect(
          page.getByRole("navigation", { name: "功能菜单" }),
        ).toBeVisible({ timeout: 60_000 });
        const directory = await (
          await fetch(`${origin}/local-api/v1/user/directory`, {
            headers: { "X-SolveMate-Client": "web" },
          })
        ).json();
        expect(directory.current).toBe(join(application, "data"));
        const db = join(directory.current, "app.sqlite3");
        await stop(app);
        const original = await readFile(db);
        if (kind === "future")
          execFileSync("python3", [
            "-c",
            "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute('PRAGMA user_version=99'); c.close()",
            db,
          ]);
        else await writeFile(db, "desktop-corrupt-database");
        const damaged = await readFile(db);
        // 原生启动错误框可能阻塞调试协议；此处直接运行安装包并采集主进程错误。
        const child = spawn(executable, [`--user-data-dir=${profile}`], {
          env: { ...process.env, SOLVEMATE_DESKTOP_USER_DIR: application },
        });
        let output = "";
        child.stderr.on("data", (value) => {
          output += String(value);
        });
        try {
          await expect
            .poll(() => output, { timeout: 30_000 })
            .toContain("Desktop local service failed to start.");
          expect(await readFile(db)).toEqual(damaged);
          await info.attach("startup-error", {
            body: output,
            contentType: "text/plain",
          });
          expect
            .soft(output)
            .toContain(kind === "future" ? "较新版本" : "数据库");
        } finally {
          const exited = new Promise<void>((accept) =>
            child.once("exit", () => accept()),
          );
          child.kill("SIGKILL");
          await exited;
          await writeFile(db, original);
        }
        app = await launch();
        await expect(
          (await app.firstWindow()).getByRole("navigation", {
            name: "功能菜单",
          }),
        ).toBeVisible({ timeout: 60_000 });
      } finally {
        await stop(app);
      }
    });
  }

  test("DN-LIFE-03 端口被其他进程占用时说明原因，不接管该进程", async ({}, info) => {
    test.setTimeout(90_000);
    const server = createServer((socket) => socket.end("test-port-owner"));
    await new Promise<void>((accept, reject) => {
      server.once("error", reject);
      server.listen(43127, "127.0.0.1", accept);
    });
    const root = await createDesktopTestDirectory(info);
    const profile = join(root, "profile");
    await mkdir(join(profile, "desktop-session"), { recursive: true });
    const child = spawn(executable, [`--user-data-dir=${profile}`], {
      env: {
        ...process.env,
        SOLVEMATE_DESKTOP_USER_DIR: join(root, "application"),
      },
    });
    let output = "";
    child.stderr.on("data", (value) => {
      output += String(value);
    });
    try {
      await expect
        .poll(() => output, { timeout: 30_000 })
        .toContain("43127 已被占用");
      expect(server.listening).toBe(true);
      await info.attach("port-conflict", {
        body: output,
        contentType: "text/plain",
      });
    } finally {
      const exited = new Promise<void>((accept) =>
        child.once("exit", () => accept()),
      );
      child.kill("SIGKILL");
      await exited;
      await new Promise<void>((accept) => server.close(() => accept()));
    }
  });

  test("DN-LIFE-04 安装包包含交给 Hermes 解释器运行的三个适配脚本", async () => {
    const resources = resolve(
      executable,
      "../../Resources/local/solvemate-local/_internal/solvemate_local/adapters",
    );
    for (const name of [
      "hermes_acp.py",
      "hermes_gateway.py",
      "hermes_reasoning.py",
    ])
      expect(
        await stat(join(resources, name))
          .then((value) => value.size)
          .catch(() => 0),
        name,
      ).toBeGreaterThan(0);
  });

  test("DN-LIFE-05 旧格式桌面启动升级、保留 SVM 笔记并在第二次启动保持幂等", async ({}, info) => {
    test.setTimeout(120_000);
    const root = await createDesktopTestDirectory(info);
    const profile = join(root, "profile");
    await mkdir(join(profile, "desktop-session"), { recursive: true });
    const launch = () =>
      _electron.launch({
        executablePath: executable,
        args: [`--user-data-dir=${profile}`],
        env: {
          ...process.env,
          SOLVEMATE_DESKTOP_USER_DIR: join(root, "application"),
        },
        timeout: 90_000,
      });
    const headers = { "X-SolveMate-Client": "web" };
    let app = await launch();
    try {
      await expect(
        (await app.firstWindow()).getByRole("navigation", { name: "功能菜单" }),
      ).toBeVisible({ timeout: 60_000 });
      const before = await (
        await fetch(`${origin}/local-api/v1/user/state`, { headers })
      ).json();
      const directory = await (
        await fetch(`${origin}/local-api/v1/user/directory`, { headers })
      ).json();
      await stop(app);
      const db = join(directory.current, "app.sqlite3");
      // 只将此测试实例的记录格式退回 7，保留真实对象及关联，走安装包的正式升级路径。
      execFileSync("python3", [
        "-c",
        "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute(\"UPDATE application_records SET value='7' WHERE kind='root' AND id='schemaVersion'\"); c.commit(); c.close()",
        db,
      ]);
      app = await launch();
      const page = await app.firstWindow();
      await expect(
        page.getByRole("navigation", { name: "功能菜单" }),
      ).toBeVisible({ timeout: 60_000 });
      const upgraded = await (
        await fetch(`${origin}/local-api/v1/user/state`, { headers })
      ).json();
      expect(upgraded.value.schemaVersion).toBe(before.value.schemaVersion);
      expect(upgraded.value.noteLibrary).toEqual(before.value.noteLibrary);
      expect(
        await stat(
          join(
            directory.current,
            "backups/before-question-retirement/app.sqlite3",
          ),
        ),
      ).toBeTruthy();
      await info.attach("upgrade-records", {
        body: JSON.stringify({
          before: before.revision,
          after: upgraded.revision,
          notes: upgraded.value.noteLibrary.notes.map(
            (note: { id: string }) => note.id,
          ),
        }),
        contentType: "application/json",
      });
      await stop(app);
      app = await launch();
      await expect(
        (await app.firstWindow()).getByRole("navigation", { name: "功能菜单" }),
      ).toBeVisible({ timeout: 60_000 });
      const reopened = await (
        await fetch(`${origin}/local-api/v1/user/state`, { headers })
      ).json();
      expect(reopened.value.noteLibrary).toEqual(upgraded.value.noteLibrary);
      expect(reopened.revision).toBe(upgraded.revision);
    } finally {
      await stop(app);
    }
  });

  test("DN-LIFE-06 输入普通草稿后立即退出安装版，再次启动保留草稿", async ({}, info) => {
    test.setTimeout(180000);
    const root = await createDesktopTestDirectory(info);
    const profile = join(root, "profile");
    await mkdir(join(profile, "desktop-session"), { recursive: true });
    const launch = () =>
      _electron.launch({
        executablePath: executable,
        args: [`--user-data-dir=${profile}`],
        env: {
          ...process.env,
          SOLVEMATE_DESKTOP_USER_DIR: join(root, "application"),
        },
        timeout: 90000,
      });
    let app = await launch();
    try {
      for (let i = 0; i < 3; i++) {
        const page = await app.firstWindow();
        const input = page.getByRole("textbox", {
          name: "向阅读助手提问",
          exact: true,
        });
        await expect(input).toBeVisible({ timeout: 60000 });
        const text = `退出时尚未等待防抖保存的草稿 ${i}`;
        await input.fill(text);
        await stop(app);
        app = await launch();
        const reopened = await app.firstWindow();
        await expect(
          reopened.getByRole("textbox", {
            name: "向阅读助手提问",
            exact: true,
          }),
        ).toHaveValue(text, { timeout: 60000 });
      }
    } finally {
      await stop(app);
    }
  });
  test("DN-LIFE-07 首条草稿保存、缺失容器修复和重复启动保留内容", async ({}, info) => {
    test.setTimeout(120_000);
    const directory = await createDesktopTestDirectory(info);
    const profile = join(directory, "profile");
    await mkdir(join(profile, "desktop-session"), { recursive: true });
    const launch = async () => {
      const app = await _electron.launch({
        executablePath: executable,
        args: [`--user-data-dir=${profile}`],
        env: {
          ...process.env,
          SOLVEMATE_DESKTOP_USER_DIR: join(directory, "application"),
        },
        timeout: 90_000,
      });
      const page = await app.firstWindow();
      await expect(
        page.getByRole("navigation", { name: "功能菜单" }),
      ).toBeVisible({ timeout: 60_000 });
      return { app, page };
    };
    const headers = { "X-SolveMate-Client": "web", Origin: origin };
    const endpoint = `${origin}/local-api/v1/user/state`;
    const draft = { text: "首条草稿重启后保留", references: [] };
    let current = await launch();
    try {
      const response = await current.page.request.get(endpoint, { headers });
      const initial = await response.json();
      delete initial.value.drafts;
      const reset = await current.page.request.put(endpoint, {
        headers,
        data: { value: initial.value, expectedRevision: initial.revision },
      });
      expect(reset.ok(), await reset.text()).toBe(true);
      const saved = await current.page.request.put(
        `${origin}/local-api/v1/user/records`,
        {
          headers,
          data: {
            storeId: initial.storeId,
            draftWriteId: "desktop-first-draft",
            changes: [
              {
                kind: "drafts",
                owner: "",
                id: "question-research",
                before: null,
                after: { position: 0, value: draft },
              },
            ],
          },
        },
      );
      expect(saved.ok(), await saved.text()).toBe(true);
      const location = await (
        await current.page.request.get(
          `${origin}/local-api/v1/user/directory`,
          { headers },
        )
      ).json();
      await stop(current.app);
      current = await launch();
      expect(
        (await (await current.page.request.get(endpoint, { headers })).json())
          .value.drafts["question-research"],
      ).toEqual(draft);
      await stop(current.app);
      // 模拟已发布旧版本留下的精确结构；不修改正文或其他条目。
      const database = new DatabaseSync(join(location.current, "app.sqlite3"));
      database
        .prepare(
          "DELETE FROM application_records WHERE kind='root' AND id='drafts'",
        )
        .run();
      database.close();
      current = await launch();
      const repaired = await (
        await current.page.request.get(endpoint, { headers })
      ).json();
      expect(repaired.value.drafts["question-research"]).toEqual(draft);
      await stop(current.app);
      current = await launch();
      const repeated = await (
        await current.page.request.get(endpoint, { headers })
      ).json();
      expect(repeated.value.drafts["question-research"]).toEqual(draft);
      expect(repeated.revision).toBe(repaired.revision);
    } finally {
      await stop(current.app);
    }
  });
});

test.describe("桌面窗口管理、服务自愈、本机文件打开与原生更新桥接", () => {
  // 请求 desktopApp 的用例只在安装版执行；其余为网页版与安装版共用。
  test.skip(!writableInstance, "需要 SOLVEMATE_E2E_ISOLATED=1 的独立测试数据");

  const headers = {
    "X-SolveMate-Client": "web",
    Origin: origin,
  };

  test("DN-SYS-01 打包运行、沙箱、桥接、窗口标题与隔离数据目录", async ({
    page,
    desktopApp,
  }) => {
    const identity = await desktopApp.evaluate(({ app, BrowserWindow }) => ({
      packaged: app.isPackaged,
      version: app.getVersion(),
      dataRoot: process.env.SOLVEMATE_DESKTOP_USER_DIR,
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
    expect(identity.dataRoot).toBeTruthy();
    expect(paths.workspace).toBe(
      join(identity.dataRoot!, "data", "ai", "workspace"),
    );
    const checkTitle = async (title: string) => {
      await expect(page).toHaveTitle(title);
      await expect
        .poll(() =>
          desktopApp.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0].getTitle(),
          ),
        )
        .toBe(title);
      if (process.platform === "darwin")
        await expect(page.locator("#solvemate-window-titlebar")).toHaveText(
          title,
        );
    };
    await checkTitle("对话");
    for (const title of ["学科", "笔记", "教研室", "机器人", "发现", "对话"]) {
      await page
        .getByRole("navigation", { name: "功能菜单" })
        .getByRole("button", { name: title, exact: true })
        .click();
      await checkTitle(title);
      if (title === "学科") {
        await page
          .getByRole("navigation", { name: "学科", exact: true })
          .getByRole("button", { name: "C 语言", exact: true })
          .click();
        await page
          .getByRole("region", { name: "学习资料列表" })
          .getByRole("button", { name: /^C 语言示例教材/ })
          .click();
        await expect(page.locator('main[data-view="materials"]')).toBeVisible();
        await checkTitle("学科");
      }
      if (title === "机器人") {
        await page
          .getByRole("group", { name: "机器人页面" })
          .getByRole("button", { name: "技能", exact: true })
          .click();
        await checkTitle("机器人");
      }
    }
    await page.reload();
    await checkTitle("对话");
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
      return {
        executable: app.getPath("exe"),
        profile: app.getPath("userData"),
      };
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

  test("DN-SYS-05 各屏放大、还原、全屏与窗口隔离", async ({
    desktopApp,
    page,
  }) => {
    test.skip(
      process.platform === "darwin" &&
        /CGSSessionScreenIsLocked"=Yes/.test(
          execFileSync("ioreg", ["-l", "-n", "Root", "-d", "1"], {
            encoding: "utf8",
          }),
        ),
      "系统已锁屏，macOS 不会完成原生全屏切换；请解锁后运行此用例。",
    );
    if (process.platform === "darwin") {
      const titlebar = page.locator("#solvemate-window-titlebar");
      await expect(titlebar).toBeVisible();
      await expect(titlebar).toHaveCSS("-webkit-app-region", "drag");
      // 嵌入式标题栏保留完整内容区，防止重新出现独立原生黑条和两套拖动入口。
      const frame = await desktopApp.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        return { outer: win.getBounds(), content: win.getContentBounds() };
      });
      expect(frame.content).toEqual(frame.outer);
      expect(
        await page.evaluate(() => {
          const app = document.querySelector("main[data-view]");
          return (
            app &&
            Math.abs(app.getBoundingClientRect().bottom - innerHeight) <= 1
          );
        }),
      ).toBe(true);
    }
    // 此用例验证每块屏幕的窗口状态。真实跨屏拖动的回调另由 test:window 覆盖，
    // 不把 setPosition() 代替鼠标拖动，也不以它证明拖动时的鼠标跟踪正确。
    const checks = await desktopApp.evaluate(
      async ({ app, BrowserWindow, screen }) => {
        const nativePolicy =
          process.platform === "darwin"
            ? process
                .getBuiltinModule("node:module")
                .createRequire(`${app.getAppPath()}/package.json`)(
                "./native/build/Release/window.node",
              )
            : null;
        const checks = [];
        for (const display of screen.getAllDisplays())
          for (const managed of nativePolicy ? [true, false] : [false]) {
            const win = new BrowserWindow({
              x: display.workArea.x + 60,
              y: display.workArea.y + 60,
              width: 900,
              height: 620,
              ...(process.platform === "darwin"
                ? { titleBarStyle: "hiddenInset" as const }
                : {}),
            });
            if (managed)
              nativePolicy.attach(win.getNativeWindowHandle(), {
                width: 900,
                height: 620,
              });
            try {
              const settle = async () => {
                let previous = "";
                let stable = 0;
                for (let i = 0; i < 150; i++) {
                  await new Promise((resolve) => setTimeout(resolve, 40));
                  const current = JSON.stringify(win.getBounds());
                  stable = current === previous ? stable + 1 : 0;
                  if (stable >= 3) return;
                  previous = current;
                }
                throw new Error("Native window did not settle.");
              };
              await settle();
              const normal = win.getBounds();
              win.maximize();
              await settle();
              const enlarged = win.getBounds();
              win.unmaximize();
              await settle();
              const restored = win.getBounds();
              win.maximize();
              await settle();
              const enter = new Promise<void>((resolve) =>
                win.once("enter-full-screen", () => resolve()),
              );
              win.setFullScreen(true);
              await enter;
              const full = win.isFullScreen();
              const leave = new Promise<void>((resolve) =>
                win.once("leave-full-screen", () => resolve()),
              );
              win.setFullScreen(false);
              await leave;
              await settle();
              checks.push({
                expected: display.id,
                actual: screen.getDisplayMatching(win.getBounds()).id,
                normal,
                restored,
                enlarged,
                workArea: display.workArea,
                full,
                fullAfterExit: win.isFullScreen(),
                afterFull: win.getBounds(),
                managed,
              });
            } finally {
              win.destroy();
            }
          }
        return checks;
      },
    );
    for (const check of checks) {
      expect(check.actual).toBe(check.expected);
      expect(check.enlarged).toEqual(check.workArea);
      expect(check.restored).toEqual(check.normal);
      expect(check.full).toBe(true);
      expect(check.fullAfterExit).toBe(false);
      // 仅应用自身挂载的窗口使用还原策略；其他窗口保持框架原有行为。
      if (process.platform === "darwin")
        expect(check.afterFull).toEqual(
          check.managed ? check.normal : check.workArea,
        );
    }
  });

  test("DN-SYS-06 浮层开关不移动页面，鼠标打开菜单不误触操作", async ({
    page,
    desktopApp,
  }) => {
    test.setTimeout(120_000);
    if (process.platform === "darwin") {
      const startup = await desktopApp.evaluate(
        async ({ app, BrowserWindow }) => {
          const path = process.getBuiltinModule("node:path");
          const window = new BrowserWindow({
            show: false,
            width: 1024,
            height: 680,
            titleBarStyle: "hiddenInset",
            webPreferences: {
              preload: path.join(app.getAppPath(), "src/preload.cjs"),
            },
          });
          try {
            await window.loadFile(
              path.join(process.resourcesPath, "startup.html"),
            );
            return await window.webContents.executeJavaScript(`(() => {
            const main = document.querySelector('body > main').getBoundingClientRect();
            const bar = document.querySelector('#solvemate-window-titlebar').getBoundingClientRect();
            return {top: main.top, bottom: main.bottom, barBottom: bar.bottom, height: innerHeight};
          })()`);
          } finally {
            window.destroy();
          }
        },
      );
      expect(startup.top).toBe(startup.barBottom);
      expect(startup.bottom).toBe(startup.height);
    }
    await mockAiSettings(page);
    await page.route("**/local-api/v1/user/discovery", (route) =>
      route.fulfill({
        json: {
          storeId: "desktop-overlay-layout",
          entries: [
            {
              schemaVersion: 1,
              id: "desktop-overlay-course",
              revision: 1,
              category: "courses",
              title: "浮层布局验证课程",
              url: "https://example.org/course",
              publisher: "测试作者",
              description: "用于验证菜单定位",
              tags: [],
              registrationDeadline: null,
              startsAt: null,
              endsAt: null,
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        },
      }),
    );
    await page.reload();
    const nav = page.getByRole("navigation", { name: "功能菜单" });
    const geometry = () =>
      page.evaluate(() => {
        const root = document.querySelector("main[data-view]")!;
        const elements = [root, root.querySelector("header")!];
        return elements.map((element) => {
          const r = element.getBoundingClientRect();
          return [r.x, r.y, r.width, r.height].map(Math.round);
        });
      });
    const frame = () =>
      page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
    async function openStable(open: () => Promise<unknown>, overlay: Locator) {
      const before = await geometry();
      await open();
      await expect(overlay).toBeVisible();
      await frame();
      expect(await geometry()).toEqual(before);
      const boundary = await page.evaluate(() => ({
        top: document.querySelector("main[data-view]")!.getBoundingClientRect()
          .top,
        bottom: document
          .querySelector("main[data-view]")!
          .getBoundingClientRect().bottom,
        titlebarBottom:
          document
            .querySelector("#solvemate-window-titlebar")
            ?.getBoundingClientRect().bottom ?? 0,
        viewport: innerHeight,
      }));
      expect(boundary.top).toBe(boundary.titlebarBottom);
      expect(Math.abs(boundary.bottom - boundary.viewport)).toBeLessThanOrEqual(
        1,
      );
      return before;
    }
    async function closeStable(overlay: Locator, before: number[][]) {
      await page.keyboard.press("Escape");
      await expect(overlay).toBeHidden();
      await frame();
      expect(await geometry()).toEqual(before);
    }
    for (const size of [
      { width: 1440, height: 900 },
      { width: 1024, height: 680 },
    ]) {
      await resizeWindow(page, desktopApp, size.width, size.height);
      await nav.getByRole("button", { name: "机器人", exact: true }).click();
      const pane = page.getByRole("region", {
        name: "机器人配置",
        exact: true,
      });
      const robot = pane
        .getByLabel("机器人列表")
        .getByRole("button", { name: "通用机器人", exact: true });
      const menu = page.getByRole("menu");
      for (let repeat = 0; repeat < 2; repeat++) {
        const before = await openStable(
          () => robot.click({ button: "right" }),
          menu,
        );
        await closeStable(menu, before);
      }
      const beforeConfirm = await geometry();
      await robot.click({ button: "right" });
      const confirm = page.getByRole("alertdialog", {
        name: "删除机器人",
        exact: true,
      });
      await openStable(
        () => menu.getByRole("menuitem", { name: "删除", exact: true }).click(),
        confirm,
      );
      await closeStable(confirm, beforeConfirm);
      await pane.getByRole("tab", { name: "AI 选择", exact: true }).click();
      const options = page.getByRole("listbox");
      const beforeSelect = await openStable(
        () => pane.getByRole("combobox", { name: "模型", exact: true }).click(),
        options,
      );
      await closeStable(options, beforeSelect);

      const settings = page.getByRole("dialog", {
        name: "系统设置选项",
        exact: true,
      });
      const beforeSettings = await openStable(
        () =>
          page.getByRole("button", { name: "系统设置", exact: true }).click(),
        settings,
      );
      const general = page.getByRole("dialog", {
        name: "通用设置",
        exact: true,
      });
      await openStable(
        () =>
          settings
            .getByRole("button", { name: "通用设置", exact: true })
            .click(),
        general,
      );
      await closeStable(general, beforeSettings);
      if (await settings.isVisible())
        await closeStable(settings, beforeSettings);

      const robots = page.getByRole("dialog", {
        name: "机器人列表",
        exact: true,
      });
      const beforeRobots = await openStable(
        () =>
          page.getByRole("button", { name: "选择机器人", exact: true }).click(),
        robots,
      );
      const ai = page.getByRole("dialog", {
        name: "通用机器人 · AI 选择",
        exact: true,
      });
      await openStable(
        () =>
          robots
            .getByRole("button", { name: "配置通用机器人的 AI", exact: true })
            .click(),
        ai,
      );
      const beforeNested = await openStable(
        () => ai.getByRole("combobox", { name: "模型", exact: true }).click(),
        options,
      );
      await closeStable(options, beforeNested);
      await expect(ai).toBeVisible();
      await closeStable(ai, beforeRobots);
      if (await robots.isVisible()) await closeStable(robots, beforeRobots);

      await nav.getByRole("button", { name: "发现", exact: true }).click();
      const discovery = page.getByRole("region", { name: "发现", exact: true });
      await discovery
        .getByRole("button", { name: "课程", exact: true })
        .click();
      const card = discovery.getByRole("article", {
        name: "浮层布局验证课程",
        exact: true,
      });
      const beforeMenu = await openStable(
        () => card.getByRole("button", { name: "更多操作" }).click(),
        menu,
      );
      // 必须由用户第二次点击才进入编辑，不能在松开“更多操作”按钮时误触。
      const editor = page.getByRole("dialog", {
        name: "编辑课程",
        exact: true,
      });
      await expect(editor).toHaveCount(0);
      await openStable(
        () => menu.getByRole("menuitem", { name: "编辑", exact: true }).click(),
        editor,
      );
      await closeStable(editor, beforeMenu);
      await expect
        .poll(() => page.locator("body").getAttribute("data-scroll-locked"))
        .toBeNull();
    }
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
    await page.waitForURL(`${origin}/**`);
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

  test("DESK-07 Windows 窗口在当前显示器最大化和还原", async ({
    desktopApp,
  }, info) => {
    test.skip(process.platform !== "win32" || !desktop, "仅 Windows 桌面版");
    const displays = await desktopApp.evaluate(({ screen }) =>
      screen.getAllDisplays().map(({ id, workArea }) => ({ id, workArea })),
    );
    expect(displays.length).toBeGreaterThan(0);
    info.annotations.push({
      type: "displays",
      description: JSON.stringify(displays),
    });
    const windowState = () =>
      desktopApp.evaluate(({ BrowserWindow, screen }) => {
        const win = BrowserWindow.getAllWindows()[0];
        const bounds = win.getBounds();
        return {
          id: screen.getDisplayMatching(bounds).id,
          maximized: win.isMaximized(),
          bounds,
        };
      });
    for (const { id, workArea } of displays) {
      await desktopApp.evaluate(({ BrowserWindow }, area) => {
        const win = BrowserWindow.getAllWindows()[0];
        win.setBounds({
          x: area.x,
          y: area.y,
          width: Math.min(1100, area.width),
          height: Math.min(700, area.height),
        });
      }, workArea);
      await expect.poll(async () => (await windowState()).id).toBe(id);
      const before = await windowState();
      expect(before.maximized).toBe(false);
      await desktopApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].maximize(),
      );
      await expect.poll(windowState).toMatchObject({ id, maximized: true });
      await desktopApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].unmaximize(),
      );
      await expect.poll(windowState).toEqual(before);
    }
  });

  async function revealDocument(
    page: import("@playwright/test").Page,
    info: import("@playwright/test").TestInfo,
    filename: string,
  ) {
    const path = resolve(info.outputPath(filename));
    await mkdir(resolve(info.outputDir), { recursive: true });
    if (process.platform === "win32")
      await writeFile(info.outputPath("another.txt"), "unrelated file\n");
    await writeFile(path, "SolveMate desktop file acceptance\n");
    await locateFile(page, path);
    return path;
  }

  async function locateFile(
    page: import("@playwright/test").Page,
    path: string,
  ) {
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
    expect(opened.ok(), await opened.text()).toBe(true);
  }

  test("DN-FILE-05 Windows 打开文件所在目录，不能停在上一级目录", async ({
    page,
  }, info) => {
    test.skip(!desktop || process.platform !== "win32", "仅 Windows 安装版");
    const path = await revealDocument(page, info, "中文 空格.txt");
    await expectExplorerDirectory(path);
  });

  for (const [index, filename] of [
    "中文 空格.txt",
    "百分%20号.txt",
    process.platform === "win32" ? "a#b.txt" : "a#b?.txt",
  ].entries()) {
    test(`DN-FILE-${String(index + 1).padStart(2, "0")} 本机文件解析和系统文件定位 ${filename}`, async ({
      page,
    }, info) => {
      test.skip(!desktop, "仅安装版：系统文件定位");
      if (process.env.RUNNER_ENVIRONMENT === "github-hosted")
        test.setTimeout(90000);
      const path = await revealDocument(page, info, filename);
      if (process.platform === "win32") {
        await expectExplorerSelection(path);
        // 已打开的目录中再次定位，不能沿用之前的选中项。
        const other = info.outputPath("another.txt");
        await locateFile(page, other);
        await expectExplorerSelection(other);
        return;
      }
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
    const missing = await page.request.post(
      "/local-api/v1/user/paths/resolve",
      {
        headers,
        data: { target: pathToFileURL(info.outputPath("不存在.txt")).href },
      },
    );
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
});
