import {
  test,
  expect,
  _electron,
  type ElectronApplication,
} from "@playwright/test";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { join, resolve } from "node:path";

test.skip(
  process.env.SOLVEMATE_E2E_DESKTOP !== "1",
  "仅在实际打包应用执行启动故障测试",
);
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

for (const [index, kind] of ["future", "corrupt"].entries()) {
  test(`DN-LIFE-0${index + 1} ${kind} 数据启动失败保留原件，恢复文件后重新启动`, async ({}, info) => {
    test.setTimeout(120_000);
    const root = resolve(
      process.env.SOLVEMATE_DESKTOP_TEST_DIR ??
        ".debug-instances/desktop-lifecycle",
      createHash("sha256").update(info.testId).digest("hex").slice(0, 16),
    );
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
      expect(directory.current).toContain(".debug-instances/");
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
        (await app.firstWindow()).getByRole("navigation", { name: "功能菜单" }),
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
  const root = resolve(
    process.env.SOLVEMATE_DESKTOP_TEST_DIR ??
      ".debug-instances/desktop-lifecycle",
    "port-conflict",
  );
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
  const root = resolve(
    process.env.SOLVEMATE_DESKTOP_TEST_DIR ??
      ".debug-instances/desktop-lifecycle",
    "old-format",
  );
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
  const root = resolve(
    process.env.SOLVEMATE_DESKTOP_TEST_DIR ??
      ".debug-instances/desktop-lifecycle",
    createHash("sha256").update(info.testId).digest("hex").slice(0, 16),
  );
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
        reopened.getByRole("textbox", { name: "向阅读助手提问", exact: true }),
      ).toHaveValue(text, { timeout: 60000 });
    }
  } finally {
    await stop(app);
  }
});
