import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import {
  expect,
  type ElectronApplication,
  type Page,
} from "../desktop-fixture";

async function digest(path: string) {
  const hash = createHash("sha256");
  for await (const part of createReadStream(path)) hash.update(part);
  return hash.digest("hex");
}

/** 仅替换远端清单、安装包来源与保存对话框。实际下载仍经 Electron 下载管理器。 */
export async function downloadTestUpdate(
  app: ElectronApplication,
  page: Page,
  version: string,
  directory: string,
) {
  const name = `SolveMate-${version}-x64-Setup.exe`;
  const installer = join("apps", "desktop", "out", name);
  const destination = join(directory, name);
  const bytes = (await stat(installer)).size;
  const url = `https://github.com/HakuCasey/SolveMate/releases/download/v${version}/${name}`;
  let hold = true;
  const server = createServer((req, res) => {
    if (req.url === "/downloads.json") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ "win32-x64": version }));
    } else if (req.url === "/setup") {
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${name}"`,
        "Content-Length": bytes,
      });
      if (req.method === "HEAD") return res.end();
      // 第一次传输在中途等待用户取消，第二次发送完整安装包。
      const stream = createReadStream(
        installer,
        hold ? { end: Math.floor(bytes / 4) } : {},
      );
      res.once("close", () => stream.destroy());
      stream.on("error", () => res.destroy()).pipe(res, { end: !hold });
    } else res.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing test port");
    const local = `http://127.0.0.1:${address.port}`;
    await app.evaluate(
      ({ net, session }, { url, local, destination }) => {
        const original = net.request.bind(net);
        net.request = (input) => {
          if (typeof input !== "string") {
            if (
              input.url ===
              "https://hakucasey.github.io/SolveMate/downloads.json"
            )
              return original({ ...input, url: local + "/downloads.json" });
            if (input.url === url && input.method === "HEAD")
              return original({ ...input, url: local + "/setup" });
          }
          return original(input);
        };
        const downloads = session.defaultSession;
        downloads.webRequest.onBeforeRequest(
          { urls: ["https://github.com/*"] },
          (details, next) => {
            if (details.url.startsWith(url + "?solvemate-download="))
              next({ redirectURL: local + "/setup" });
            else next({ cancel: true });
          },
        );
        downloads.on("will-download", (_, item) => {
          if (item.getURLChain()[0]?.startsWith(url + "?solvemate-download="))
            item.setSavePath(destination);
        });
      },
      { url, local, destination },
    );
    const state = () =>
      page.evaluate(() => window.solvemateAppUpdate!.getState());
    await expect
      .poll(async () => (await state()).status, { timeout: 20000 })
      .not.toBe("checking");
    const available = await page.evaluate(() =>
      window.solvemateAppUpdate!.check(),
    );
    expect(available).toMatchObject({
      status: "available",
      installerVersion: version,
    });
    await page.evaluate(() => {
      void window.solvemateAppUpdate!.download();
    });
    await expect
      .poll(async () => (await state()).downloadPercent ?? 0, {
        timeout: 30000,
      })
      .toBeGreaterThan(0);
    await page.evaluate(() => window.solvemateAppUpdate!.cancelDownload());
    await expect.poll(async () => (await state()).status).toBe("available");
    hold = false;
    const downloaded = await page.evaluate(() =>
      window.solvemateAppUpdate!.download(),
    );
    expect(downloaded).toMatchObject({
      status: "downloaded",
      installerFile: { path: destination },
    });
    expect(await digest(destination)).toBe(await digest(installer));
    return destination;
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
