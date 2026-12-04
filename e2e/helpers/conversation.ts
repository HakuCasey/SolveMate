import { randomUUID } from "node:crypto";
import type { AppData, Conversation } from "@solvemate/contracts";
import type { Page } from "@playwright/test";
import { aiSettings } from "../../apps/web/src/ai/fixtures.test-support";

/** 页面测试自行构造对话，不复制用户的第一条历史，也不要求预先调用模型。 */
export function conversationFixture(data: AppData): Conversation {
  const robot = data.robots.find((item) => item.id === data.defaultRobotId)!;
  if (!robot) throw new Error("The browser fixture requires a default robot.");
  return {
    schemaVersion: 3,
    revision: 1,
    id: randomUUID(),
    title: "测试对话",
    titleSource: "manual",
    label: null,
    status: "active",
    createdAt: 1,
    updatedAt: 1,
    lastActivityAt: null,
    archivedAt: null,
    deletedAt: null,
    origin: "local",
    creationReason: "new",
    sourceConversationId: null,
    createdWith: { appVersion: "test", buildId: null, clientKind: "web" },
    robotId: robot.id,
    robotIdentity: { id: robot.id, name: robot.name, icon: robot.icon },
    selection: null,
    aiConfig: {
      connectionId: "deepseek-local",
      modelId: "a",
      reasoningEffort: "",
    },
    binding: null,
    bindings: [],
    turns: [],
    messages: [],
    example: false,
  };
}

/** 仅返回内存配置；发送请求仍由各测试接管，不检测或调用本机 Harness。 */
export async function mockAiSettings(page: Page) {
  await page.route("**/local-api/v1/settings", (route) =>
    route.fulfill({ json: aiSettings() }),
  );
}

/** 模拟同一服务的配置预检；跨服务确认由专用用例覆盖。 */
export async function mockSameServicePlan(page: Page) {
  await page.route("**/local-api/v1/user/send-queue/*/service-plan", (route) =>
    route.fulfill({
      json: {
        selection: route.request().postDataJSON().selection ?? {
          connectionId: "deepseek-local",
          modelId: "a",
          reasoningEffort: "",
        },
        change: null,
        needsConfirmation: false,
        fromName: "",
        toName: "",
      },
    }),
  );
}
