import { describe, expect, it } from "vitest";
import { retireQuestionLibrary } from "./retire-question-library";

describe("旧题目库缓存清理", () => {
  it("按关联删除题目对话，保留普通提问与笔记正文", () => {
    const normal = { id: "normal", messages: [{ content: "解释这道题目" }] };
    const saved = {
      conversations: [
        {
          id: "bank",
          material: { materialId: "calculus:questions", questionId: "M001" },
        },
        normal,
      ],
      robots: [{ skills: ["questions", "textbooks", "notes"] }],
      noteLibrary: {
        notes: [
          {
            id: "note",
            content: "原笔记",
            origins: [
              { kind: "question", materialId: "calculus:questions" },
              { kind: "conversation", conversationId: "bank" },
            ],
          },
        ],
      },
      reading: {
        references: {
          "question:calculus:M001": [],
          "conversation:bank": [],
          normal: [],
        },
      },
      drafts: {
        "conversation:bank": { text: "旧草稿" },
        normal: { text: "新草稿" },
      },
    };
    const original = structuredClone(saved);
    const result = retireQuestionLibrary(saved);
    expect(saved).toEqual(original);
    expect(result.conversations).toEqual([normal]);
    expect(result.noteLibrary).toEqual({
      notes: [{ id: "note", content: "原笔记", origins: [] }],
    });
    expect(result.reading).toEqual({ references: { normal: [] } });
    expect(result.drafts).toEqual({ normal: { text: "新草稿" } });
    expect(result.robots).toEqual([{ skills: ["textbooks", "notes"] }]);
    expect(retireQuestionLibrary(result)).toEqual(result);
  });
});
