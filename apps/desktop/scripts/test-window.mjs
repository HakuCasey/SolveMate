import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin")
  throw new Error("Native window regression requires macOS and two displays.");
// 锁屏时 macOS 不完成全屏切换，直接说明运行前提，避免等待到超时。
if (
  /CGSSessionScreenIsLocked"=Yes/.test(
    execFileSync("ioreg", ["-l", "-n", "Root", "-d", "1"], {
      encoding: "utf8",
    }),
  )
)
  throw new Error(
    "Unlock macOS before running the native fullscreen regression.",
  );
const require = createRequire(import.meta.url);
const build = spawnSync(
  process.execPath,
  [require.resolve("node-gyp/bin/node-gyp.js"), "rebuild"],
  {
    cwd: fileURLToPath(
      new URL("../tests/fixtures/window-move/", import.meta.url),
    ),
    stdio: "inherit",
  },
);
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status ?? 1);
const profile = mkdtempSync(join(tmpdir(), "solvemate-window-regression-"));
try {
  const result = spawnSync(
    process.env.SOLVEMATE_WINDOW_TEST_ELECTRON || require("electron"),
    [
      fileURLToPath(new URL("../tests/window-regression.cjs", import.meta.url)),
      `--user-data-dir=${profile}`,
    ],
    { stdio: "inherit", timeout: 240_000 },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
} finally {
  rmSync(profile, { recursive: true, force: true });
}
