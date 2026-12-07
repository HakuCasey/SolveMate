import { expect, type Page } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { unzipSync, zipSync } from "fflate";

/** Web 与桌面共用真实社区更新流程，只注入损坏包、断网和激活延迟。 */
export async function verifyCommunityUpdate(page: Page) {
  await page.goto("/");
  const headers = {
    "X-SolveMate-Client": "web",
    Origin: new URL(page.url()).origin,
  };
  await expect
    .poll(async () => {
      const response = await page.request.get("/local-api/v1/user/state", {
        headers,
      });
      return response.ok() && !!(await response.json()).value;
    })
    .toBe(true);
  const catalogResponse = page.waitForResponse((response) =>
    response.url().endsWith("/catalog.json"),
  );
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name: "发现", exact: true })
    .click();
  await page
    .getByRole("region", { name: "发现", exact: true })
    .getByRole("button", { name: "社区内容", exact: true })
    .click();
  const source = (await catalogResponse).url().replace(/\/catalog\.json$/, "");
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
    Buffer.from(`\n% update regression ${randomUUID()}\n`),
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
  const installed = local.heads.find(
    (head: { courseId: string }) => head.courseId === "calculus",
  )?.version;
  entry.versions = [
    ...new Set([...entry.versions, installed, version].filter(Boolean)),
  ];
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
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name: "发现", exact: true })
    .click();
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
  let activating = false;
  let finishActivation!: () => void;
  const activationGate = new Promise<void>((resolve) => {
    finishActivation = resolve;
  });
  await page.route(
    "**/materials/calculus%3Atextbooks%3AB001/version",
    async (route) => {
      activating = true;
      await activationGate;
      await route.continue();
    },
  );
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
  // 下载完成不等于版本已激活。暂停真实激活请求，稳定覆盖原先的竞态窗口。
  const readerResponse = page.waitForResponse(
    (response) =>
      response.url().includes(`/${version}/reader`) && response.ok(),
  );
  const open = card.getByRole("button", { name: "打开资料", exact: true });
  try {
    await expect.poll(() => activating).toBe(true);
    await expect(
      card.getByRole("button", { name: "取消下载", exact: true }),
    ).toHaveCount(0);
    await open.click();
    await expect(page.locator('[data-pdf-page="1"] img')).toHaveCount(0);
  } finally {
    finishActivation();
  }

  await readerResponse;
  await expect(page.locator('[data-pdf-page="1"] img').first()).toBeVisible();
}
