import {
  test,
  expect,
  fetchInitializedState,
  type Page,
} from "../desktop-fixture";
import type { AppData } from "@solvemate/contracts";
import {
  recordChanges,
  type RecordChange,
} from "../../apps/web/src/storage/application-records";

type RecordWrite = {
  changes?: RecordChange[];
};

function collectIds(body: RecordWrite | null | undefined, target: Set<string>) {
  for (const change of body?.changes ?? [])
    if (
      change.kind === "conversations" &&
      change.owner === "" &&
      change.before === null &&
      change.after !== null
    )
      target.add(change.id);
}

/**
 * 网页版共用实例长期保留用户数据。只记录本用例通过页面或请求写入的新对话编号，
 * 结束后仅归档这些对话以释放名额，不触碰同一实例上的其他对话；安装版每例为空目录，不需要整理。
 */
export function archiveCreatedConversations(origin: string, enabled: boolean) {
  if (!enabled) return;
  const headers = { "X-SolveMate-Client": "web", Origin: origin };
  const owned = new WeakMap<Page, Set<string>>();
  async function read(page: Page) {
    return fetchInitializedState(page, headers) as Promise<{
      storeId: string;
      value: AppData;
    }>;
  }
  test.beforeEach(async ({ page }) => {
    const { value } = await read(page);
    const baseline = new Set(value.conversations.map((item) => item.id));
    const created = new Set<string>();
    const track = (body: RecordWrite | null | undefined) => {
      const ids = new Set<string>();
      collectIds(body, ids);
      for (const id of ids) if (!baseline.has(id)) created.add(id);
    };
    owned.set(page, created);
    page.on("request", (request) => {
      if (
        request.method() === "PUT" &&
        request.url().includes("/local-api/v1/user/records")
      ) {
        try {
          track(request.postDataJSON() as RecordWrite);
        } catch {
          // 忽略非 JSON 请求体
        }
      }
    });
    const rawPut = page.request.put.bind(page.request);
    page.request.put = ((
      url: string,
      options?: Parameters<typeof rawPut>[1],
    ) => {
      if (url.includes("/local-api/v1/user/records") && options?.data)
        track(options.data as RecordWrite);
      return rawPut(url, options);
    }) as typeof page.request.put;
  });
  test.afterEach(async ({ page }) => {
    const created = owned.get(page);
    if (!created?.size) return;
    // 先关闭本例页面并释放对话，清理请求不冒用已关闭窗口的身份。
    await page.goto("about:blank");
    const state = await read(page);
    const next = structuredClone(state.value);
    let changed = false;
    for (const item of next.conversations)
      if (created.has(item.id) && item.status === "active") {
        item.status = "archived";
        item.archivedAt = Date.now();
        changed = true;
      }
    if (!changed) return;
    const response = await page.request.put("/local-api/v1/user/records", {
      headers,
      data: {
        storeId: state.storeId,
        changes: recordChanges(state.value, next),
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
  });
}
