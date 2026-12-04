import { expect, type Page } from "@playwright/test";
import type { AppData } from "@solvemate/contracts";

// 输入框在生成期间仍可编辑，因此必须核对持久化终态及对应回复。
export async function expectCompletedReply(page: Page, question: string) {
  const tab = page
    .getByRole("region", { name: "聊天栏" })
    .getByRole("tab", { selected: true });
  const id = (await tab.getAttribute("id"))?.replace(/^chat-tab-/, "");
  expect(id).toBeTruthy();
  let completed:
    { status?: string; hasReply: boolean; error?: string } | undefined;
  await expect
    .poll(
      async () => {
        const response = await page.request.get("/local-api/v1/user/state", {
          headers: { "X-SolveMate-Client": "web" },
        });
        expect(response.ok()).toBe(true);
        const data: AppData = (await response.json()).value;
        const conversation = data.conversations.find((item) => item.id === id);
        const user = conversation?.messages.findLast(
          (message) => message.role === "user" && message.content === question,
        );
        const turn = conversation?.turns.find(
          (item) => item.id === user?.turnId,
        );
        const reply = conversation?.messages.find(
          (message) =>
            message.role === "assistant" && message.turnId === turn?.id,
        );
        completed = {
          status: turn?.status,
          hasReply: Boolean(reply?.content.trim()),
          error: turn?.error,
        };
        return !!turn && turn.status !== "running";
      },
      {
        timeout: 240_000,
        intervals: [500, 1000, 2000],
        message: "本机应保存本轮完整回复及 completed 状态",
      },
    )
    .toBe(true);
  expect(
    completed,
    completed?.error || "本轮应成功结束并保存正文",
  ).toMatchObject({
    status: "completed",
    hasReply: true,
  });
  await expect(
    page.getByRole("button", { name: "停止生成", exact: true }),
  ).toBeHidden();
}
