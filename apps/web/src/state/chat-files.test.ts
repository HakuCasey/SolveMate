import { describe, expect, it } from "vitest";
import { createInitialData } from "../data/catalog";
import { createConversation } from "./conversations";
import { createQuestionMessage, recordQuestion } from "./questions";
import {
  consumeConversationDraft,
  hasConversationDraft,
  isConversationDraft,
} from "./conversation-drafts";
import { questionRequest } from "../ai/question-request";

const file = { id: "a".repeat(32), name: "测试 文件.txt", size: 12 };
const other = { ...file, id: "b".repeat(32) };
describe("文件附件生命周期", () => {
  it("仅附件的草稿有效，消费已发送副本时保留后来添加的附件", () => {
    const draft = { text: "", references: [], files: [file, other] };
    expect(hasConversationDraft(draft)).toBe(true);
    expect(isConversationDraft(draft)).toBe(true);
    expect(isConversationDraft({ ...draft, files: [file, file] })).toBe(false);
    expect(consumeConversationDraft(draft, "", new Set(), [], [file])).toEqual({
      text: "",
      references: [],
      files: [other],
    });
  });
  it("消息快照和补发历史保留附件，单附件发送不被判为空消息", () => {
    const data = createInitialData();
    const conversation = createConversation(data);
    const robot = data.robots.find((r) => r.id === conversation.robotId)!;
    const input = {
      conversation,
      robotId: robot.id,
      messageId: "question",
      turnId: "turn",
      text: "",
      files: [file],
      references: [],
      createdAt: 1,
      create: true,
    };
    const message = createQuestionMessage(input);
    const changed = recordQuestion(data, input, null);
    expect(
      changed.conversations
        .find((c) => c.id === conversation.id)
        ?.messages.at(-1)?.files,
    ).toEqual([file]);
    const request = questionRequest(
      { ...conversation, messages: [message] },
      robot,
      null,
      { ...message, id: "next" },
      "next-turn",
    );
    expect(request.files).toEqual([file]);
    expect(request.history[0].files).toEqual([file]);
    file.name = "已修改显示名称";
    expect(message.files?.[0].name).toBe("测试 文件.txt");
  });
});
