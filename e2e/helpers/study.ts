import { spawn } from "node:child_process";
import { accessSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

async function openStudyDb(origin: string) {
  const response = await fetch(
    `${origin}/local-api/v1/user/directory/cleanup`,
    {
      headers: { "X-SolveMate-Client": "web" },
    },
  );
  if (!response.ok) throw new Error(`无法读取用户数据目录：${response.status}`);
  const { directory } = (await response.json()) as { directory: string };
  const db = new DatabaseSync(join(directory, "app.sqlite3"));
  db.exec("PRAGMA busy_timeout=10000");
  return db;
}

/**
 * 仅暂存并清理指定日期的学习记录，结束后按日期精确恢复，不清空整张 study_days 表。
 */
export async function isolateStudyDays(origin: string, targetDays: string[]) {
  const db = await openStudyDb(origin);
  const placeholders = targetDays.map(() => "?").join(", ");
  const saved = db
    .prepare(
      `SELECT day, intervals, milliseconds FROM study_days WHERE day IN (${placeholders})`,
    )
    .all(...targetDays);
  db.exec("BEGIN IMMEDIATE");
  db.prepare(`DELETE FROM study_days WHERE day IN (${placeholders})`).run(
    ...targetDays,
  );
  db.exec("COMMIT");
  return () => {
    try {
      db.exec("BEGIN IMMEDIATE");
      db.prepare(`DELETE FROM study_days WHERE day IN (${placeholders})`).run(
        ...targetDays,
      );
      const insert = db.prepare(
        "INSERT OR REPLACE INTO study_days VALUES (?, ?, ?)",
      );
      for (const row of saved)
        insert.run(
          row.day as string,
          row.intervals as string,
          row.milliseconds as number,
        );
      db.exec("COMMIT");
    } finally {
      db.close();
    }
  };
}

function existingPath(candidates: (string | undefined)[]): string | null {
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      accessSync(candidate);
      return candidate;
    } catch {
      // 继续尝试下一个候选路径。
    }
  }
  return null;
}

async function allocatePort(): Promise<number> {
  const server = createServer((socket) => socket.destroy());
  await new Promise<void>((accept, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port: 0, exclusive: true }, accept);
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise<void>((accept) => server.close(() => accept()));
  if (!port) throw new Error("无法分配临时端口");
  return port;
}

/**
 * 为需要全局空学习记录的网页用例单独启动带空用户数据目录的本机服务，
 * 结束后终止服务并删除临时目录，完全不触碰已有测试实例的数据。
 */
export async function startIsolatedWebServer(referenceOrigin: string) {
  const root = resolve(process.cwd());
  const referencePort = (() => {
    try {
      return new URL(referenceOrigin).port;
    } catch {
      return "";
    }
  })();
  const webDir = existingPath([
    process.env.SOLVEMATE_WEB_DIR,
    referencePort
      ? join(root, "apps/web/.debug-builds", referencePort, "dist")
      : undefined,
    join(root, "apps/web/dist"),
  ]);
  if (!webDir)
    throw new Error(
      "未找到已构建的网页产物目录（SOLVEMATE_WEB_DIR、apps/web/.debug-builds/<port>/dist 或 apps/web/dist）",
    );
  const pythonRel =
    process.platform === "win32" ? "Scripts/python.exe" : "bin/python";
  const python =
    existingPath([
      process.env.SOLVEMATE_E2E_PYTHON,
      join(root, "apps/server/.venv", pythonRel),
      join(root, "apps/local/.venv", pythonRel),
    ]) ?? (process.platform === "win32" ? "python" : "python3");

  const port = await allocatePort();
  const origin = `http://127.0.0.1:${port}`;
  const userDir = await mkdtemp(join(tmpdir(), "solvemate-e2e-study-"));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SOLVEMATE_USER_DIR: userDir,
    SOLVEMATE_WEB_DIR: webDir,
    SOLVEMATE_LOCAL_ORIGINS: origin,
  };
  delete env.SOLVEMATE_LOCAL_DATA;
  delete env.SOLVEMATE_MATERIALS_DIR;

  let logs = "";
  const child = spawn(
    python,
    [
      "-m",
      "uvicorn",
      "solvemate_local.main:create_app",
      "--factory",
      "--app-dir",
      join(root, "apps/local/src"),
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  const capture = (chunk: Buffer) => {
    logs = (logs + chunk.toString("utf8")).slice(-32_000);
  };
  child.stdout?.on("data", capture);
  child.stderr?.on("data", capture);

  const exited = new Promise<string>((accept) => {
    child.once("error", (error) => accept(error.message));
    child.once("exit", (code, signal) =>
      accept(`code=${code ?? "null"} signal=${signal ?? "null"}`),
    );
  });

  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const finished = await Promise.race([
        exited.then(() => true),
        delay(5_000).then(() => false),
      ]);
      if (!finished && child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await exited;
      }
    }
    await rm(userDir, { recursive: true, force: true });
  };

  try {
    const deadline = Date.now() + 30_000;
    let ready = false;
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null)
        throw new Error(`临时本机服务启动失败（${await exited}）：\n${logs}`);
      try {
        const res = await fetch(`${origin}/healthz`, {
          signal: AbortSignal.timeout(1_000),
        });
        await res.body?.cancel();
        if (res.ok) {
          ready = true;
          break;
        }
      } catch {
        // 等待服务就绪。
      }
      await delay(100);
    }
    if (!ready) throw new Error(`临时本机服务启动超时（${origin}）：\n${logs}`);
    return { origin, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
