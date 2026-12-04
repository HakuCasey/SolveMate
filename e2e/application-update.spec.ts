import { expect, test, type Page } from "./desktop-fixture";
import { recordChanges } from "../apps/web/src/storage/application-records";

const headers = { "X-SolveMate-Client": "web" };
let originalContentUrl: string | undefined;

test.beforeEach(async ({ request }) => {
  const response = await request.get("/local-api/v1/user/state", { headers });
  expect(response.ok()).toBe(true);
  originalContentUrl = (await response.json()).value.settings.contentServiceUrl;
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
  await update.popup.getByRole("button", { name: "关闭应用更新详情" }).click();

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
  const settings = page.getByRole("dialog", { name: "社区内容", exact: true });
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
